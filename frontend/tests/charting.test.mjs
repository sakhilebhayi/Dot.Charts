// The charting page's maths and drawing rules (run: npm test). No browser, no dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sma, ema, bollinger, rsi, macd } from '../src/indicators.js';
import { makeLevel, makeTrend, isDrawing, load, save, snapTime, placeTrend, instrumentKey, STORE_KEY, MAX_PER_INSTRUMENT } from '../src/drawings.js';
import { INSTRUMENTS, MARKETS, TIMEFRAMES, refreshEvery, instrumentName } from '../src/instruments.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const bars = (values) => values.map((close, i) => ({ time: 1000 + i * 60, open: close, high: close, low: close, close, volume: 1 }));
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('simple and exponential averages', () => {
  const c = bars([1, 2, 3, 4, 5, 6]);
  assert.deepEqual(sma(c, 3).map((p) => p.value), [2, 3, 4, 5]);
  assert.equal(sma(c, 3)[0].time, c[2].time);
  assert.deepEqual(sma(bars([1, 2]), 3), []);
  // seed = average of the first 3 (2), then k = 0.5: 4*.5+2*.5 = 3, 5*.5+3*.5 = 4, 6*.5+4*.5 = 5
  assert.deepEqual(ema(c, 3).map((p) => p.value), [2, 3, 4, 5]);
});

test('Bollinger bands sit two deviations either side of the average', () => {
  const b = bollinger(bars([2, 4, 4, 4, 5, 5, 7, 9]), 8, 2);
  assert.equal(b.middle.length, 1);
  near(b.middle[0].value, 5);
  near(b.upper[0].value, 9); // population deviation of that list is exactly 2
  near(b.lower[0].value, 1);
});

test('RSI is 100 on a straight rise, 0 on a straight fall, and stays between', () => {
  assert.equal(rsi(bars(Array.from({ length: 20 }, (_, i) => i + 1)), 14).at(-1).value, 100);
  near(rsi(bars(Array.from({ length: 20 }, (_, i) => 50 - i)), 14).at(-1).value, 0);
  const mixed = rsi(bars([44, 44.3, 44.1, 44.2, 43.6, 44.3, 44.8, 45.1, 45.4, 45.8, 46.1, 45.9, 46, 45.6, 46.3, 46.3, 46, 46, 46.4, 46.2]), 14);
  assert.equal(mixed.length, 6);
  for (const p of mixed) assert.ok(p.value > 0 && p.value < 100);
  assert.deepEqual(rsi(bars([1, 2, 3]), 14), []);
});

test('MACD is zero on a flat series and its histogram is the gap to the signal', () => {
  const flat = macd(bars(new Array(60).fill(10)));
  assert.equal(flat.macd.length, 60 - 25);
  assert.equal(flat.signal.length, flat.macd.length - 8);
  for (const p of flat.macd) near(p.value, 0);
  const rising = macd(bars(Array.from({ length: 80 }, (_, i) => 10 + i * i * 0.01)));
  const last = rising.macd.at(-1).value;
  assert.ok(last > 0);
  near(rising.histogram.at(-1).value, last - rising.signal.at(-1).value);
});

test('drawings are validated, ordered and capped', () => {
  assert.ok(isDrawing(makeLevel('a', 12.5)));
  const t = makeTrend('b', { time: 200, price: 5 }, { time: 100, price: 3 });
  assert.deepEqual([t.a.time, t.b.time], [100, 200]);
  assert.ok(isDrawing(t));
  assert.equal(isDrawing({ id: 'x', type: 'level', price: NaN }), false);
  assert.equal(isDrawing({ id: 'x', type: 'trend', a: { time: 1, price: 1 }, b: { time: 1, price: 2 } }), false);
  assert.equal(isDrawing({ id: 'x', type: 'circle' }), false);
});

test('drawings are kept per instrument and survive bad stored data', () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const key = instrumentKey('crypto', 'BTC/USDT');
  assert.ok(save(storage, key, [makeLevel('a', 1), { id: 'bad', type: 'level', price: 'x' }]));
  assert.deepEqual(load(storage, key), [makeLevel('a', 1)]);
  assert.deepEqual(load(storage, instrumentKey('equity', 'AAPL')), []);
  save(storage, key, Array.from({ length: 40 }, (_, i) => makeLevel(`l${i}`, i)));
  assert.equal(load(storage, key).length, MAX_PER_INSTRUMENT);
  save(storage, key, []);
  assert.equal(JSON.parse(data.get(STORE_KEY))[key], undefined);
  data.set(STORE_KEY, '{not json');
  assert.deepEqual(load(storage, key), []);
  assert.equal(save({ getItem: () => null, setItem: () => { throw new Error('full'); } }, key, [makeLevel('a', 1)]), false);
});

test('a trend line is placed on the bars on screen, whatever the timeframe', () => {
  const times = [100, 200, 300, 400];
  assert.equal(snapTime(times, 240), 200);
  assert.equal(snapTime(times, 260), 300);
  assert.equal(snapTime(times, 5), 100);
  assert.equal(snapTime(times, 999), 400);
  assert.equal(snapTime([], 1), null);

  const line = makeTrend('t', { time: 120, price: 10 }, { time: 320, price: 30 });
  const placed = placeTrend(line, times);
  assert.deepEqual(placed.map((p) => p.time), [100, 300]);
  near(placed[0].value, 8); // the line continued back to the bar at 100
  near(placed[1].value, 28);
  assert.equal(placeTrend(makeTrend('t', { time: 110, price: 1 }, { time: 130, price: 2 }), times), null); // both ends on one bar
  assert.equal(placeTrend(makeTrend('t', { time: 900, price: 1 }, { time: 950, price: 2 }), times), null); // outside the bars
  // an end outside the loaded bars is clipped to the first or last bar
  assert.deepEqual(placeTrend(makeTrend('t', { time: 0, price: 0 }, { time: 800, price: 8 }), times).map((p) => p.time), [100, 400]);
});

test('the instrument list covers four markets and refresh is paced by source', () => {
  assert.deepEqual(MARKETS.map((m) => m.key), ['equity', 'forex', 'commodity', 'crypto']);
  for (const m of MARKETS) {
    assert.ok(INSTRUMENTS[m.key].length >= 5, m.key);
    for (const [symbol, name] of INSTRUMENTS[m.key]) {
      assert.match(symbol, /^[A-Za-z0-9^=.\-/]{1,20}$/, symbol);
      assert.ok(name.length > 1);
    }
  }
  assert.equal(TIMEFRAMES.length, 7);
  assert.equal(refreshEvery('crypto', '1d'), 5000);
  assert.equal(refreshEvery('equity', '5m'), 15000);
  assert.equal(refreshEvery('forex', '1w'), 60000);
  assert.equal(instrumentName('commodity', 'GC=F'), 'Gold');
  assert.equal(instrumentName('equity', 'ZZZZ'), '');
});

test('the page is for signed-in people, names its data sources and credits the chart library', () => {
  const html = read('charting.html');
  const js = read('src/charting.js');
  assert.match(html, /id="app-header" data-page="charting"/);
  assert.match(js, /isLoggedIn\(\)/);
  assert.match(js, /signInUrl\('login'\)/);
  assert.match(html, /Binance/);
  assert.match(html, /Yahoo Finance/);
  assert.match(html, /15 minutes/);
  assert.match(html, /not financial advice/i);
  assert.match(html, /href="https:\/\/www\.tradingview\.com\/"/);
  assert.match(read('src/auth.js'), /\|charting\)\\\.html/);
  assert.match(read('vite.config.js'), /resolve\(__dirname, 'charting\.html'\)/);
});
