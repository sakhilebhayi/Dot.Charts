import pandas as pd
import pytest
from fastapi.testclient import TestClient

import data.candles as candles
from data.fetch import DataFetchError
from main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def _fresh_cache():
    candles.clear_cache()
    yield
    candles.clear_cache()


def _yahoo_frame(rows=6, freq="1h"):
    index = pd.date_range("2026-12-01 14:00", periods=rows, freq=freq, tz="UTC")
    return pd.DataFrame(
        {"Open": [10.0 + i for i in range(rows)], "High": [11.0 + i for i in range(rows)],
         "Low": [9.0 + i for i in range(rows)], "Close": [10.5 + i for i in range(rows)],
         "Volume": [100 * (i + 1) for i in range(rows)]},
        index=index,
    )


def test_symbols_are_normalised_per_market():
    assert candles.normalise_symbol(" aapl ", "equity") == "AAPL"
    assert candles.normalise_symbol("btc-usdt", "crypto") == "BTC/USDT"
    assert candles.normalise_symbol("ETHUSDT", "crypto") == "ETH/USDT"
    assert candles.normalise_symbol("sol", "crypto") == "SOL/USDT"
    assert candles.normalise_symbol("EURUSD=X", "forex") == "EURUSD=X"
    with pytest.raises(DataFetchError):
        candles.normalise_symbol("AAPL; DROP", "equity")
    with pytest.raises(DataFetchError):
        candles.normalise_symbol("", "equity")


def test_yahoo_bars_come_back_as_plain_rows_marked_delayed(mocker):
    download = mocker.patch("data.candles.yf.download", return_value=_yahoo_frame())
    out = candles.recent_candles("AAPL", "equity", "1h", limit=4)

    assert out["source"] == "Yahoo Finance" and out["delayed"] is True
    assert len(out["candles"]) == 4
    last = out["candles"][-1]
    assert last == {"time": int(pd.Timestamp("2026-12-01 19:00", tz="UTC").timestamp()),
                    "open": 15.0, "high": 16.0, "low": 14.0, "close": 15.5, "volume": 600.0}
    assert download.call_args.kwargs["interval"] == "60m"


def test_four_hour_bars_are_built_from_hourly_ones(mocker):
    mocker.patch("data.candles.yf.download", return_value=_yahoo_frame(rows=8))
    out = candles.recent_candles("GC=F", "commodity", "4h")

    # 14:00-21:00 hourly falls into the 12:00, 16:00 and 20:00 four-hour bars.
    assert [c["open"] for c in out["candles"]] == [10.0, 12.0, 16.0]
    assert out["candles"][1]["high"] == 16.0 and out["candles"][1]["volume"] == 300.0 + 400.0 + 500.0 + 600.0


def test_crypto_bars_come_from_the_exchange_and_are_live(mocker):
    exchange = mocker.Mock()
    exchange.fetch_ohlcv.return_value = [[1765000000000, 1, 2, 0.5, 1.5, 10], [1765000060000, 1.5, 3, 1, 2.5, 20]]
    mocker.patch.object(candles, "_exchange", exchange)
    out = candles.recent_candles("btc-usdt", "crypto", "1m")

    assert out["symbol"] == "BTC/USDT" and out["source"] == "Binance" and out["delayed"] is False
    assert out["candles"][1] == {"time": 1765000060, "open": 1.5, "high": 3.0, "low": 1.0, "close": 2.5, "volume": 20.0}
    exchange.fetch_ohlcv.assert_called_once_with("BTC/USDT", timeframe="1m", limit=candles.MAX_LIMIT)


def test_an_answer_is_reused_for_a_few_seconds_then_fetched_again(mocker):
    download = mocker.patch("data.candles.yf.download", return_value=_yahoo_frame())
    clock = {"t": 1000.0}
    candles.recent_candles("AAPL", "equity", "1h", now=lambda: clock["t"])
    candles.recent_candles("AAPL", "equity", "1h", limit=2, now=lambda: clock["t"] + 5)
    assert download.call_count == 1
    candles.recent_candles("AAPL", "equity", "1h", now=lambda: clock["t"] + 60)
    assert download.call_count == 2


def test_no_data_and_bad_input_are_refused(mocker):
    mocker.patch("data.candles.yf.download", return_value=pd.DataFrame())
    with pytest.raises(DataFetchError):
        candles.recent_candles("NOPE", "equity", "1d")
    with pytest.raises(DataFetchError):
        candles.recent_candles("AAPL", "equity", "3m")


def test_the_endpoint_answers_and_maps_failures_to_422(mocker):
    mocker.patch("main.recent_candles", return_value={"symbol": "AAPL", "candles": []})
    assert client.get("/candles", params={"symbol": "AAPL", "interval": "1h"}).json()["symbol"] == "AAPL"

    mocker.patch("main.recent_candles", side_effect=DataFetchError("No market data for 'X' at 1d."))
    bad = client.get("/candles", params={"symbol": "X"})
    assert bad.status_code == 422 and "No market data" in bad.json()["detail"]
    assert client.get("/candles", params={"symbol": "AAPL", "limit": 5000}).status_code == 422


def test_a_daily_bar_keeps_its_own_exchange_date(mocker):
    frame = _yahoo_frame(rows=2, freq="1D")
    frame.index = pd.date_range("2026-12-01", periods=2, freq="1D", tz="Africa/Johannesburg")
    mocker.patch("data.candles.yf.download", return_value=frame)
    out = candles.recent_candles("NPN.JO", "equity", "1d")

    assert out["candles"][0]["time"] == int(pd.Timestamp("2026-12-01", tz="UTC").timestamp())
