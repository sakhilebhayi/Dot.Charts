"""Recent candles for the charting page.

Unlike fetch.py (date ranges for backtests, cached in SQLite for good), this
answers "the last N bars of this instrument at this timeframe, as fresh as the
free sources allow". Crypto comes from Binance's public market data through
ccxt and is live to the second. Stocks, forex pairs and commodities come from
Yahoo Finance through yfinance, whose intraday bars can run up to about 15
minutes behind the exchange. Every answer says which it is, so the page can
tell the reader how fresh the chart is.

Answers are held in memory for a few seconds: many people watching the same
instrument cost one upstream call, not one each.
"""

import re
import threading
import time
from typing import Callable, Optional

import ccxt
import pandas as pd
import yfinance as yf

from .fetch import DataFetchError

INTERVALS = ("1m", "5m", "15m", "1h", "4h", "1d", "1w")
MAX_LIMIT = 1000
DEFAULT_LIMIT = 500

_SYMBOL = re.compile(r"^[A-Za-z0-9^=.\-/]{1,20}$")

# interval -> (yfinance interval, look-back period, pandas resample rule or None).
# Yahoo has no four-hour bar, so that one is built from hourly bars.
_YAHOO = {
    "1m": ("1m", "5d", None),
    "5m": ("5m", "1mo", None),
    "15m": ("15m", "1mo", None),
    "1h": ("60m", "6mo", None),
    "4h": ("60m", "1y", "4h"),
    "1d": ("1d", "5y", None),
    "1w": ("1wk", "10y", None),
}

# How long an answer is reused, in seconds.
_TTL_CRYPTO = 3
_TTL_YAHOO_INTRADAY = 20
_TTL_YAHOO_DAILY = 120

_CACHE_MAX = 400
_cache: dict[tuple, tuple[float, dict]] = {}
_lock = threading.Lock()
_exchange: Optional[ccxt.Exchange] = None


def normalise_symbol(symbol: str, asset_class: str) -> str:
    symbol = (symbol or "").strip().upper()
    if not _SYMBOL.match(symbol):
        raise DataFetchError("That symbol is not valid. Use letters, digits and . - / = ^ only.")
    if asset_class == "crypto":
        # People type BTC-USDT, BTCUSDT or BTC/USDT; the exchange wants BTC/USDT.
        symbol = symbol.replace("-", "/")
        if "/" not in symbol:
            for quote in ("USDT", "USDC", "BTC", "ETH", "EUR", "USD"):
                if symbol.endswith(quote) and len(symbol) > len(quote):
                    symbol = f"{symbol[:-len(quote)]}/{quote}"
                    break
        if "/" not in symbol:
            symbol = f"{symbol}/USDT"
    return symbol


def recent_candles(
    symbol: str,
    asset_class: str,
    interval: str = "1d",
    limit: int = DEFAULT_LIMIT,
    now: Callable[[], float] = time.time,
) -> dict:
    if interval not in INTERVALS:
        raise DataFetchError(f"Unsupported interval: {interval}")
    if asset_class not in ("equity", "commodity", "forex", "crypto"):
        raise DataFetchError(f"Unsupported asset_class: {asset_class}")
    limit = max(1, min(int(limit), MAX_LIMIT))
    symbol = normalise_symbol(symbol, asset_class)

    key = (symbol, asset_class, interval)
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] > now():
            return _trim(hit[1], limit)

    if asset_class == "crypto":
        rows = _crypto_rows(symbol, interval)
        ttl = _TTL_CRYPTO
        source, delayed = "Binance", False
    else:
        rows = _yahoo_rows(symbol, interval)
        ttl = _TTL_YAHOO_DAILY if interval in ("1d", "1w") else _TTL_YAHOO_INTRADAY
        source, delayed = "Yahoo Finance", True

    if not rows:
        raise DataFetchError(f"No market data for '{symbol}' at {interval}.")

    payload = {
        "symbol": symbol,
        "asset_class": asset_class,
        "interval": interval,
        "source": source,
        "delayed": delayed,
        "as_of": int(now()),
        "candles": rows,
    }
    with _lock:
        if len(_cache) >= _CACHE_MAX:
            stamp = now()
            for stale in [k for k, v in _cache.items() if v[0] <= stamp]:
                del _cache[stale]
            if len(_cache) >= _CACHE_MAX:
                _cache.clear()
        _cache[key] = (now() + ttl, payload)
    return _trim(payload, limit)


def clear_cache() -> None:
    with _lock:
        _cache.clear()


def _trim(payload: dict, limit: int) -> dict:
    return {**payload, "candles": payload["candles"][-limit:]}


def _crypto_rows(symbol: str, interval: str) -> list[dict]:
    global _exchange
    if _exchange is None:
        _exchange = ccxt.binance({"enableRateLimit": True})
    try:
        batch = _exchange.fetch_ohlcv(symbol, timeframe=interval, limit=MAX_LIMIT)
    except ccxt.BadSymbol:
        raise DataFetchError(f"Binance does not list '{symbol}'.")
    except ccxt.BaseError as exc:
        raise DataFetchError(f"Could not reach the crypto price source: {type(exc).__name__}")
    return [
        {"time": int(ts // 1000), "open": float(o), "high": float(h), "low": float(l), "close": float(c), "volume": float(v or 0)}
        for ts, o, h, l, c, v in batch
        if None not in (o, h, l, c)
    ]


def _yahoo_rows(symbol: str, interval: str) -> list[dict]:
    yf_interval, period, resample = _YAHOO[interval]
    try:
        df = yf.download(symbol, period=period, interval=yf_interval, progress=False, auto_adjust=True)
    except Exception as exc:  # yfinance raises many unrelated types
        raise DataFetchError(f"Could not reach the price source: {type(exc).__name__}")
    if df is None or df.empty:
        raise DataFetchError(f"No market data for '{symbol}' at {interval}.")
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df.rename(columns=str.lower)[["open", "high", "low", "close", "volume"]]
    if interval in ("1d", "1w") and df.index.tz is not None:
        # A daily bar is a calendar date on its own exchange. Converting an exchange-midnight stamp to UTC would move
        # markets east of Greenwich (the JSE, for one) onto the previous day, so the date is kept as written.
        df.index = df.index.tz_localize(None)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    else:
        df.index = df.index.tz_convert("UTC")
    if resample:
        df = df.resample(resample).agg(
            {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
        )
    df = df.dropna(subset=["open", "high", "low", "close"])
    df = df[~df.index.duplicated(keep="last")].sort_index().tail(MAX_LIMIT)
    return [
        {
            "time": int(ts.timestamp()),
            "open": float(row.open),
            "high": float(row.high),
            "low": float(row.low),
            "close": float(row.close),
            "volume": float(row.volume) if pd.notna(row.volume) else 0.0,
        }
        for ts, row in zip(df.index, df.itertuples(index=False))
    ]
