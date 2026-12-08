// The instruments the charting page lists for one-click opening. Any other symbol can be typed in.
// Symbols are the price sources' own: Yahoo Finance tickers for stocks, forex pairs and commodities, Binance pairs for crypto.

export const MARKETS = [
  { key: 'equity', label: 'Stocks' },
  { key: 'forex', label: 'Forex' },
  { key: 'commodity', label: 'Commodities' },
  { key: 'crypto', label: 'Crypto' },
];

export const INSTRUMENTS = {
  equity: [
    ['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['NVDA', 'Nvidia'], ['GOOGL', 'Alphabet'], ['AMZN', 'Amazon'], ['TSLA', 'Tesla'],
    ['META', 'Meta'], ['SPY', 'S&P 500 fund'], ['QQQ', 'Nasdaq 100 fund'], ['^GSPC', 'S&P 500 index'], ['^DJI', 'Dow Jones index'],
    ['NPN.JO', 'Naspers (JSE)'], ['SBK.JO', 'Standard Bank (JSE)'], ['MTN.JO', 'MTN Group (JSE)'], ['SOL.JO', 'Sasol (JSE)'],
  ],
  forex: [
    ['EURUSD=X', 'Euro / US dollar'], ['GBPUSD=X', 'Pound / US dollar'], ['USDJPY=X', 'US dollar / Yen'], ['USDZAR=X', 'US dollar / Rand'],
    ['EURZAR=X', 'Euro / Rand'], ['GBPZAR=X', 'Pound / Rand'], ['AUDUSD=X', 'Australian dollar / US dollar'], ['USDCHF=X', 'US dollar / Swiss franc'],
  ],
  commodity: [
    ['GC=F', 'Gold'], ['SI=F', 'Silver'], ['PL=F', 'Platinum'], ['HG=F', 'Copper'], ['CL=F', 'Crude oil (WTI)'], ['BZ=F', 'Crude oil (Brent)'],
    ['NG=F', 'Natural gas'], ['ZC=F', 'Maize (corn)'],
  ],
  crypto: [
    ['BTC/USDT', 'Bitcoin'], ['ETH/USDT', 'Ethereum'], ['SOL/USDT', 'Solana'], ['BNB/USDT', 'BNB'], ['XRP/USDT', 'XRP'],
    ['DOGE/USDT', 'Dogecoin'], ['ADA/USDT', 'Cardano'],
  ],
};

export const TIMEFRAMES = [
  { key: '1m', label: '1m', name: '1 minute' },
  { key: '5m', label: '5m', name: '5 minutes' },
  { key: '15m', label: '15m', name: '15 minutes' },
  { key: '1h', label: '1h', name: '1 hour' },
  { key: '4h', label: '4h', name: '4 hours' },
  { key: '1d', label: '1D', name: '1 day' },
  { key: '1w', label: '1W', name: '1 week' },
];

export const INDICATORS = [
  { key: 'sma20', label: 'SMA 20', name: 'Simple moving average, 20 bars' },
  { key: 'sma50', label: 'SMA 50', name: 'Simple moving average, 50 bars' },
  { key: 'ema21', label: 'EMA 21', name: 'Exponential moving average, 21 bars' },
  { key: 'bb', label: 'Bollinger', name: 'Bollinger bands, 20 bars, 2 deviations' },
  { key: 'rsi', label: 'RSI', name: 'Relative strength index, 14 bars' },
  { key: 'macd', label: 'MACD', name: 'MACD 12, 26, 9' },
];

export function instrumentName(assetClass, symbol) {
  const row = (INSTRUMENTS[assetClass] || []).find(([s]) => s === symbol);
  return row ? row[1] : '';
}

// How often the page asks for fresh bars, in milliseconds.
export function refreshEvery(assetClass, timeframe) {
  if (assetClass === 'crypto') return 5000;
  return timeframe === '1d' || timeframe === '1w' ? 60000 : 15000;
}
