// Indicator maths for the charting page. Pure functions over the candle list ({ time, open, high, low, close, volume });
// each returns points the chart can draw ({ time, value }), starting at the first bar where the indicator exists.

const closes = (candles) => candles.map((c) => c.close);

export function sma(candles, length) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < candles.length; i += 1) {
    sum += candles[i].close;
    if (i >= length) sum -= candles[i - length].close;
    if (i >= length - 1) out.push({ time: candles[i].time, value: sum / length });
  }
  return out;
}

// Exponential average seeded with the simple average of the first `length` values (the usual convention).
function emaValues(values, length) {
  const out = new Array(values.length).fill(null);
  if (values.length < length) return out;
  const k = 2 / (length + 1);
  let prev = 0;
  for (let i = 0; i < length; i += 1) prev += values[i];
  prev /= length;
  out[length - 1] = prev;
  for (let i = length; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function ema(candles, length) {
  const values = emaValues(closes(candles), length);
  return candles.flatMap((c, i) => (values[i] === null ? [] : [{ time: c.time, value: values[i] }]));
}

// Bollinger bands: the simple average and `width` population standard deviations either side.
export function bollinger(candles, length = 20, width = 2) {
  const upper = [];
  const middle = [];
  const lower = [];
  for (let i = length - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let j = i - length + 1; j <= i; j += 1) sum += candles[j].close;
    const mean = sum / length;
    let sq = 0;
    for (let j = i - length + 1; j <= i; j += 1) sq += (candles[j].close - mean) ** 2;
    const dev = Math.sqrt(sq / length) * width;
    const { time } = candles[i];
    upper.push({ time, value: mean + dev });
    middle.push({ time, value: mean });
    lower.push({ time, value: mean - dev });
  }
  return { upper, middle, lower };
}

// RSI with Wilder's smoothing.
export function rsi(candles, length = 14) {
  const out = [];
  if (candles.length <= length) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= length; i += 1) {
    const d = candles[i].close - candles[i - 1].close;
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= length;
  loss /= length;
  const value = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out.push({ time: candles[length].time, value: value() });
  for (let i = length + 1; i < candles.length; i += 1) {
    const d = candles[i].close - candles[i - 1].close;
    gain = (gain * (length - 1) + Math.max(d, 0)) / length;
    loss = (loss * (length - 1) + Math.max(-d, 0)) / length;
    out.push({ time: candles[i].time, value: value() });
  }
  return out;
}

// MACD: fast average minus slow average, its signal average, and the gap between the two.
export function macd(candles, fast = 12, slow = 26, signalLength = 9) {
  const values = closes(candles);
  const f = emaValues(values, fast);
  const s = emaValues(values, slow);
  const start = slow - 1;
  const line = [];
  for (let i = start; i < candles.length; i += 1) line.push(f[i] - s[i]);
  const sig = emaValues(line, signalLength);
  const out = { macd: [], signal: [], histogram: [] };
  for (let i = 0; i < line.length; i += 1) {
    const { time } = candles[start + i];
    out.macd.push({ time, value: line[i] });
    if (sig[i] !== null) {
      out.signal.push({ time, value: sig[i] });
      out.histogram.push({ time, value: line[i] - sig[i] });
    }
  }
  return out;
}
