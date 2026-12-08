// The charting page: one instrument on a candle chart, refreshed every few seconds, with indicators, two drawing tools and
// the signed-in person's watchlist. Bars come from this application's own API (/api/market/candles); the chart is drawn by
// TradingView's open-source Lightweight Charts, bundled with the page (nothing is loaded from another site).
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, LineStyle, CrosshairMode } from 'lightweight-charts';
import { refreshHeader } from './app-header.js';
import { clearToken, isLoggedIn, apiFetch, signInUrl } from './auth.js';
import { API_BASE } from './api-base.js';
import { sma, ema, bollinger, rsi, macd } from './indicators.js';
import * as draw from './drawings.js';
import { MARKETS, INSTRUMENTS, TIMEFRAMES, INDICATORS, instrumentName, refreshEvery } from './instruments.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const SYMBOL_OK = /^[A-Za-z0-9^=.\-/]{1,20}$/;
const PREFS_KEY = 'charts.charting.prefs.v1';
const LOAD_BARS = 600;
const POLL_BARS = 3;

const noticeEl = $('loginNotice');
const workspaceEl = $('workspace');
const stageEl = $('stage');
const stateEl = $('chartState');
const stateTextEl = $('chartStateText');
const retryButton = $('retryButton');
const readoutEl = $('readout');
const freshEl = $('freshness');
const hintEl = $('drawHint');
const drawingListEl = $('drawingList');
const watchToggle = $('watchToggle');
const watchlistEl = $('watchlist');
const watchEmptyEl = $('watchEmpty');
const watchErrorEl = $('watchError');
const openErrorEl = $('openError');
const symbolInput = $('symbolInput');
const marketSelect = $('marketSelect');
const toolButtons = { trend: $('toolTrend'), level: $('toolLevel') };
const clearButton = $('toolClear');

// ---- State ---------------------------------------------------------------------------------------------------------------

function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; }
}
function writePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      symbol: state.symbol, asset: state.asset, tf: state.tf, indicators: [...state.indicators], market: state.market,
    }));
  } catch { /* storage blocked: the page still works, it just starts from the defaults next time */ }
}

const prefs = readPrefs();
const query = new URLSearchParams(window.location.search);
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const marketKeys = MARKETS.map((m) => m.key);
const tfKeys = TIMEFRAMES.map((t) => t.key);

const startAsset = pick(query.get('asset') || prefs.asset, marketKeys, 'equity');
const startSymbol = [query.get('symbol'), prefs.symbol].find((s) => typeof s === 'string' && SYMBOL_OK.test(s));

const state = {
  asset: startSymbol ? startAsset : 'equity',
  symbol: (startSymbol || 'AAPL').toUpperCase(),
  tf: pick(query.get('tf') || prefs.tf, tfKeys, '1d'),
  market: startSymbol ? startAsset : 'equity',
  indicators: new Set((Array.isArray(prefs.indicators) ? prefs.indicators : ['sma20']).filter((k) => INDICATORS.some((i) => i.key === k))),
  candles: [],          // real bar times (seconds, UTC)
  source: '',
  delayed: false,
  fetchedAt: 0,
  failing: false,
  watch: [],
  drawings: [],
  tool: null,
  pending: null,        // first point of a trend line being drawn
  loadId: 0,
};

// ---- Formatting -----------------------------------------------------------------------------------------------------------

const intraday = () => state.tf !== '1d' && state.tf !== '1w';

// The chart library draws times as UTC. Intraday bars are moved by the browser's own offset so the axis reads in local time;
// daily and weekly bars are dates and stay as they are.
const toChartTime = (t) => (intraday() ? t - new Date(t * 1000).getTimezoneOffset() * 60 : t);

function decimals(price) {
  const p = Math.abs(price);
  if (p >= 100) return 2;
  if (p >= 10) return 3;
  if (p >= 1) return 4;
  if (p >= 0.01) return 5;
  return 8;
}
const money = (n, d = decimals(n)) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
function compact(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
function when(t) {
  const options = intraday()
    ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(undefined, options).format(new Date(t * 1000));
}

// ---- Chart ----------------------------------------------------------------------------------------------------------------

let chart = null;
let candleSeries = null;
let volumeSeries = null;
let indicatorSeries = [];           // { series, data(candles) }
const drawn = new Map();            // drawing id -> { priceLine } | { series }
let chartTimes = [];                // chart time of each bar, parallel to state.candles
let realByChart = new Map();

function buildChart() {
  const ink = { text: token('--muted'), line: token('--line'), bg: token('--bg'), up: token('--green'), down: token('--red') };
  chart = createChart($('chart'), {
    autoSize: true,
    layout: { background: { color: ink.bg }, textColor: ink.text, fontFamily: token('--dot-font-sans') || 'Roboto, sans-serif', fontSize: 12, attributionLogo: true,
      panes: { separatorColor: ink.line, separatorHoverColor: token('--hover') } },
    grid: { vertLines: { color: 'rgba(148,163,184,.06)' }, horzLines: { color: 'rgba(148,163,184,.06)' } },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: ink.line },
    timeScale: { borderColor: ink.line, timeVisible: true, secondsVisible: false, rightOffset: 6 },
  });
  candleSeries = chart.addSeries(CandlestickSeries, {
    upColor: ink.up, downColor: ink.down, wickUpColor: ink.up, wickDownColor: ink.down, borderVisible: false,
  });
  candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.24 } });
  volumeSeries = chart.addSeries(HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

  chart.subscribeCrosshairMove((param) => {
    const real = param && param.time !== undefined ? realByChart.get(param.time) : undefined;
    const bar = real !== undefined ? state.candles.find((c) => c.time === real) : null;
    showReadout(bar || state.candles.at(-1) || null);
  });
  chart.subscribeClick(onChartClick);
}

const lineOptions = (color, extra = {}) => ({
  color, lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, ...extra,
});

function rebuildIndicators() {
  for (const { series } of indicatorSeries) chart.removeSeries(series);
  indicatorSeries = [];
  const on = (key) => state.indicators.has(key);
  const add = (definition, options, pane, data) => {
    const series = chart.addSeries(definition, options, pane);
    indicatorSeries.push({ series, data });
    return series;
  };
  const shift = (points) => points.map((p) => ({ ...p, time: toChartTime(p.time) }));

  if (on('sma20')) add(LineSeries, lineOptions(token('--ind-a')), 0, (c) => shift(sma(c, 20)));
  if (on('sma50')) add(LineSeries, lineOptions(token('--ind-b')), 0, (c) => shift(sma(c, 50)));
  if (on('ema21')) add(LineSeries, lineOptions(token('--ind-c')), 0, (c) => shift(ema(c, 21)));
  if (on('bb')) {
    const band = token('--ind-band');
    let bands = null;
    const of = (c) => { bands = bollinger(c, 20, 2); return bands; };
    add(LineSeries, lineOptions(band), 0, (c) => shift(of(c).upper));
    add(LineSeries, lineOptions(band, { lineStyle: LineStyle.Dashed }), 0, () => shift(bands.middle));
    add(LineSeries, lineOptions(band), 0, () => shift(bands.lower));
  }
  let pane = 1;
  if (on('rsi')) {
    const series = add(LineSeries, lineOptions(token('--ind-b'), { lastValueVisible: true, priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }), pane, (c) => shift(rsi(c, 14)));
    for (const price of [70, 30]) series.createPriceLine({ price, color: token('--ghost'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' });
    pane += 1;
  }
  if (on('macd')) {
    let parts = null;
    const of = (c) => { parts = macd(c); return parts; };
    const up = token('--green');
    const down = token('--red');
    add(HistogramSeries, { lastValueVisible: false, priceLineVisible: false }, pane, (c) => shift(of(c).histogram).map((p) => ({ ...p, color: p.value >= 0 ? up : down })));
    add(LineSeries, lineOptions(token('--ind-b')), pane, () => shift(parts.macd));
    add(LineSeries, lineOptions(token('--ind-a')), pane, () => shift(parts.signal));
  }
  const panes = chart.panes();
  panes.forEach((p, i) => p.setStretchFactor(i === 0 ? 4 : 1));
  fillIndicators();
}

function fillIndicators() {
  for (const { series, data } of indicatorSeries) series.setData(dedupe(data(state.candles)));
}

// The chart needs strictly rising times. A clock change can make two local hours share a time: keep the later bar.
function dedupe(points) {
  const out = [];
  for (const p of points) {
    if (out.length && p.time <= out[out.length - 1].time) out[out.length - 1] = p; else out.push(p);
  }
  return out;
}

function renderBars() {
  const up = 'rgba(47,208,109,.35)';
  const down = 'rgba(255,77,85,.35)';
  chartTimes = state.candles.map((c) => toChartTime(c.time));
  realByChart = new Map(state.candles.map((c, i) => [chartTimes[i], c.time]));
  candleSeries.setData(dedupe(state.candles.map((c, i) => ({ time: chartTimes[i], open: c.open, high: c.high, low: c.low, close: c.close }))));
  volumeSeries.setData(dedupe(state.candles.map((c, i) => ({ time: chartTimes[i], value: c.volume, color: c.close >= c.open ? up : down }))));
  fillIndicators();
  showPrice();
  showReadout(state.candles.at(-1) || null);
}

function showPrice() {
  const last = state.candles.at(-1);
  const prev = state.candles.at(-2);
  const priceEl = $('lastPrice');
  const changeEl = $('lastChange');
  if (!last) { priceEl.textContent = ''; changeEl.textContent = ''; return; }
  priceEl.textContent = money(last.close);
  changeEl.className = 'cw-change';
  if (prev && prev.close) {
    const diff = last.close - prev.close;
    const pct = (diff / prev.close) * 100;
    changeEl.textContent = `${diff >= 0 ? '+' : '−'}${money(Math.abs(diff), decimals(last.close))} (${diff >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%) on the previous bar`;
    changeEl.classList.add(diff >= 0 ? 'up' : 'down');
  } else {
    changeEl.textContent = '';
  }
}

function showReadout(bar) {
  if (!bar) { readoutEl.replaceChildren(); return; }
  const cell = (label, value) => el('span', {}, `${label} `, el('b', {}, value));
  readoutEl.replaceChildren(
    el('span', {}, when(bar.time)),
    cell('O', money(bar.open)), cell('H', money(bar.high)), cell('L', money(bar.low)), cell('C', money(bar.close)),
    cell('Vol', compact(bar.volume)),
  );
}

// ---- Loading bars -----------------------------------------------------------------------------------------------------------

class SignedOut extends Error {}

async function fetchBars(limit) {
  const params = new URLSearchParams({ symbol: state.symbol, asset_class: state.asset, interval: state.tf, limit: String(limit) });
  const response = await apiFetch(`${API_BASE}/market/candles?${params}`);
  if (response.status === 401) throw new SignedOut();
  let body = null;
  try { body = await response.json(); } catch { /* not JSON: handled below */ }
  if (response.status === 429) throw new Error('Too many requests for now. The chart will catch up in a minute.');
  if (!response.ok || !body || body.success === false) {
    throw new Error((body && (body.error || body.message)) || 'The price data could not be loaded.');
  }
  return body.result;
}

function setState(text, { retry = false, over = false } = {}) {
  stateEl.hidden = !text;
  stateEl.classList.toggle('over', over);
  stateTextEl.textContent = text || '';
  retryButton.hidden = !retry;
}

let pollTimer = null;
function schedulePoll(delay = refreshEvery(state.asset, state.tf)) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, delay);
}

async function loadInstrument() {
  const id = ++state.loadId;
  clearTimeout(pollTimer);
  cancelTool();
  $('instSymbol').textContent = state.symbol;
  $('instName').textContent = instrumentName(state.asset, state.symbol) || MARKETS.find((m) => m.key === state.asset).label;
  document.title = `${state.symbol} — Dot.Charts`;
  syncUrl();
  writePrefs();
  paintControls();
  setState(`Loading ${state.symbol}…`, { over: state.candles.length > 0 });

  try {
    const result = await fetchBars(LOAD_BARS);
    if (id !== state.loadId) return;
    // The price service may tidy the symbol (btc-usdt becomes BTC/USDT): show and keep its spelling.
    if (result.symbol && result.symbol !== state.symbol) {
      state.symbol = result.symbol;
      $('instSymbol').textContent = state.symbol;
      syncUrl();
      writePrefs();
      paintControls();
    }
    state.candles = result.candles;
    state.source = result.source;
    state.delayed = Boolean(result.delayed);
    state.fetchedAt = Date.now();
    state.failing = false;
    candleSeries.applyOptions({ priceFormat: priceFormat() });
    rebuildIndicators();
    renderBars();
    state.drawings = draw.load(localStorage, draw.instrumentKey(state.asset, state.symbol));
    renderDrawings();
    chart.timeScale().scrollToRealTime();
    setState('');
    showFreshness();
    schedulePoll();
  } catch (error) {
    if (id !== state.loadId) return;
    if (error instanceof SignedOut) { signedOut(true); return; }
    state.candles = [];
    renderBars();
    renderDrawings();
    freshEl.textContent = '';
    setState(`${error.message} Check the symbol and the market, then try again.`, { retry: true });
  }
}

function priceFormat() {
  const last = state.candles.at(-1);
  const precision = last ? decimals(last.close) : 2;
  return { type: 'price', precision, minMove: 1 / 10 ** precision };
}

async function poll() {
  if (document.hidden) return;             // picked up again by the visibility listener
  const id = state.loadId;
  try {
    const result = await fetchBars(POLL_BARS);
    if (id !== state.loadId) return;
    const lastKnown = state.candles.at(-1)?.time ?? 0;
    let changed = false;
    for (const bar of result.candles) {
      if (bar.time > lastKnown) { state.candles.push(bar); changed = true; }
      else {
        const i = state.candles.findLastIndex((c) => c.time === bar.time);
        if (i >= 0 && (state.candles[i].close !== bar.close || state.candles[i].volume !== bar.volume || state.candles[i].high !== bar.high || state.candles[i].low !== bar.low)) {
          state.candles[i] = bar;
          changed = true;
        }
      }
    }
    state.fetchedAt = Date.now();
    state.failing = false;
    if (changed) renderBars();
    schedulePoll();
  } catch (error) {
    if (id !== state.loadId) return;
    if (error instanceof SignedOut) { signedOut(true); return; }
    state.failing = true;
    schedulePoll(Math.max(30000, refreshEvery(state.asset, state.tf) * 2));
  }
  showFreshness();
}

function showFreshness() {
  if (!state.fetchedAt || !state.candles.length) return;
  const seconds = Math.max(0, Math.round((Date.now() - state.fetchedAt) / 1000));
  const ago = seconds < 5 ? 'just now' : seconds < 90 ? `${seconds} seconds ago` : `${Math.round(seconds / 60)} minutes ago`;
  const source = state.delayed
    ? `${state.source}, which can be up to 15 minutes behind the exchange`
    : `${state.source}, live`;
  freshEl.classList.toggle('warn', state.failing);
  freshEl.textContent = state.failing
    ? `The last refresh did not go through. Showing prices from ${ago}; trying again shortly.`
    : `Prices from ${source}. Checked ${ago}.`;
}

// ---- Drawing tools ------------------------------------------------------------------------------------------------------------

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function setTool(tool) {
  state.tool = state.tool === tool ? null : tool;
  state.pending = null;
  for (const [key, button] of Object.entries(toolButtons)) button.setAttribute('aria-pressed', String(state.tool === key));
  stageEl.classList.toggle('drawing', Boolean(state.tool));
  const hint = { trend: 'Click the first point of the line on the chart. Press Escape to cancel.', level: 'Click the price for the level on the chart. Press Escape to cancel.' }[state.tool];
  hintEl.hidden = !hint;
  hintEl.textContent = hint || '';
}
function cancelTool() { if (state.tool) setTool(state.tool); }

function onChartClick(param) {
  if (!state.tool || !param || !param.point) return;
  if ((param.paneIndex ?? 0) !== 0) { hintEl.textContent = 'Click on the price chart, not on an indicator panel.'; return; }
  const price = candleSeries.coordinateToPrice(param.point.y);
  if (price === null || !Number.isFinite(price)) return;

  if (state.tool === 'level') {
    addDrawing(draw.makeLevel(newId(), price));
    cancelTool();
    return;
  }
  const real = param.time !== undefined ? realByChart.get(param.time) : undefined;
  if (real === undefined) { hintEl.textContent = 'Click on a bar: a line needs a point in time.'; return; }
  if (!state.pending) {
    state.pending = { time: real, price };
    hintEl.textContent = 'Now click the second point.';
    return;
  }
  if (state.pending.time === real) { hintEl.textContent = 'Pick a different bar for the second point.'; return; }
  addDrawing(draw.makeTrend(newId(), state.pending, { time: real, price }));
  cancelTool();
}

function addDrawing(drawing) {
  if (state.drawings.length >= draw.MAX_PER_INSTRUMENT) {
    hintEl.hidden = false;
    hintEl.textContent = `This instrument already has ${draw.MAX_PER_INSTRUMENT} drawings. Remove one to add another.`;
    return;
  }
  state.drawings.push(drawing);
  persistDrawings();
  renderDrawings();
}
function persistDrawings() {
  draw.save(localStorage, draw.instrumentKey(state.asset, state.symbol), state.drawings);
}

function renderDrawings() {
  for (const item of drawn.values()) {
    if (item.priceLine) candleSeries.removePriceLine(item.priceLine);
    if (item.series) chart.removeSeries(item.series);
  }
  drawn.clear();
  const color = token('--signal');
  const times = state.candles.map((c) => c.time);
  const rows = [];

  for (const d of state.drawings) {
    let label;
    let visible = true;
    if (d.type === 'level') {
      drawn.set(d.id, { priceLine: candleSeries.createPriceLine({ price: d.price, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: '' }) });
      label = `Level ${money(d.price)}`;
    } else {
      const placed = draw.placeTrend(d, times);
      if (placed) {
        const series = chart.addSeries(LineSeries, lineOptions(color, { lineWidth: 2, autoscaleInfoProvider: () => null }), 0);
        series.setData(dedupe(placed.map((p) => ({ time: toChartTime(p.time), value: p.value }))));
        drawn.set(d.id, { series });
      } else {
        visible = false;
      }
      label = `Line ${money(d.a.price)} to ${money(d.b.price)}${visible ? '' : ' (outside these bars)'}`;
    }
    const remove = el('button', { type: 'button', className: 'cw-x', textContent: '×' });
    remove.setAttribute('aria-label', `Remove ${label}`);
    remove.addEventListener('click', () => {
      state.drawings = state.drawings.filter((x) => x.id !== d.id);
      persistDrawings();
      renderDrawings();
    });
    rows.push(el('li', { className: visible ? '' : 'off' }, label, remove));
  }
  drawingListEl.replaceChildren(...rows);
  clearButton.hidden = state.drawings.length === 0;
}

// ---- Controls -----------------------------------------------------------------------------------------------------------------

function syncUrl() {
  const params = new URLSearchParams({ symbol: state.symbol, asset: state.asset, tf: state.tf });
  window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
}

function open(symbol, asset) {
  state.symbol = symbol.toUpperCase();
  state.asset = asset;
  state.market = asset;
  state.candles = [];
  loadInstrument();
}

function buildControls() {
  $('tfRow').replaceChildren(...TIMEFRAMES.map((t) => {
    const b = el('button', { type: 'button', className: 'cw-btn', textContent: t.label, title: t.name });
    b.dataset.tf = t.key;
    b.setAttribute('aria-label', t.name);
    b.addEventListener('click', () => { if (state.tf !== t.key) { state.tf = t.key; state.candles = []; loadInstrument(); } });
    return b;
  }));
  $('indRow').replaceChildren(...INDICATORS.map((i) => {
    const b = el('button', { type: 'button', className: 'cw-btn', textContent: i.label, title: i.name });
    b.dataset.ind = i.key;
    b.addEventListener('click', () => {
      if (state.indicators.has(i.key)) state.indicators.delete(i.key); else state.indicators.add(i.key);
      writePrefs();
      paintControls();
      rebuildIndicators();
    });
    return b;
  }));
  marketSelect.replaceChildren(...MARKETS.map((m) => el('option', { value: m.key, textContent: m.label })));
  $('marketTabs').replaceChildren(...MARKETS.map((m) => {
    const b = el('button', { type: 'button', className: 'cw-btn', textContent: m.label });
    b.dataset.market = m.key;
    b.addEventListener('click', () => { state.market = m.key; writePrefs(); paintControls(); });
    return b;
  }));

  toolButtons.trend.addEventListener('click', () => setTool('trend'));
  toolButtons.level.addEventListener('click', () => setTool('level'));
  clearButton.addEventListener('click', () => {
    if (!window.confirm(`Remove all ${state.drawings.length} drawings on ${state.symbol}?`)) return;
    state.drawings = [];
    persistDrawings();
    renderDrawings();
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') cancelTool(); });
  retryButton.addEventListener('click', loadInstrument);

  $('openForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const symbol = symbolInput.value.trim();
    if (!SYMBOL_OK.test(symbol)) {
      openErrorEl.hidden = false;
      openErrorEl.textContent = 'Enter a symbol, for example AAPL, EURUSD=X, GC=F or BTC/USDT.';
      symbolInput.focus();
      return;
    }
    openErrorEl.hidden = true;
    open(symbol, marketSelect.value);
    symbolInput.value = '';
  });
  watchToggle.addEventListener('click', toggleWatch);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.candles.length) schedulePoll(0); });
  setInterval(showFreshness, 5000);
}

const isCurrent = (symbol, asset) => symbol === state.symbol && asset === state.asset;

function instrumentRow(symbol, asset, name, removeId = null) {
  const button = el('button', { type: 'button', className: 'cw-row' }, el('span', { className: 'sym', textContent: symbol }), el('span', { className: 'nm', textContent: name }));
  if (isCurrent(symbol, asset)) button.setAttribute('aria-current', 'true');
  button.addEventListener('click', () => open(symbol, asset));
  const row = el('li', {}, button);
  if (removeId !== null) {
    const remove = el('button', { type: 'button', className: 'cw-x', textContent: '×' });
    remove.setAttribute('aria-label', `Remove ${symbol} from your watchlist`);
    remove.addEventListener('click', () => removeWatch(removeId));
    row.append(remove);
  }
  return row;
}

function paintControls() {
  for (const b of $('tfRow').children) b.setAttribute('aria-pressed', String(b.dataset.tf === state.tf));
  for (const b of $('indRow').children) b.setAttribute('aria-pressed', String(state.indicators.has(b.dataset.ind)));
  for (const b of $('marketTabs').children) b.setAttribute('aria-pressed', String(b.dataset.market === state.market));
  marketSelect.value = state.asset;
  $('marketList').replaceChildren(...INSTRUMENTS[state.market].map(([symbol, name]) => instrumentRow(symbol, state.market, name)));
  paintWatch();
}

// ---- Watchlist ----------------------------------------------------------------------------------------------------------------

const marketLabel = (asset) => MARKETS.find((m) => m.key === asset)?.label || '';

function paintWatch() {
  watchlistEl.replaceChildren(...state.watch.map((w) => instrumentRow(w.symbol, w.asset_class, instrumentName(w.asset_class, w.symbol) || marketLabel(w.asset_class), w.id)));
  watchEmptyEl.hidden = state.watch.length > 0 || !watchErrorEl.hidden;
  const saved = state.watch.some((w) => isCurrent(w.symbol, w.asset_class));
  watchToggle.setAttribute('aria-pressed', String(saved));
  watchToggle.textContent = saved ? 'On your watchlist' : 'Save to watchlist';
}

function watchFailed(message) {
  watchErrorEl.hidden = false;
  watchErrorEl.textContent = message;
  paintWatch();
}

async function watchCall(path, options) {
  const response = await apiFetch(`${API_BASE}${path}`, options);
  if (response.status === 401) throw new SignedOut();
  let body = null;
  try { body = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new Error((body && (body.error || body.message)) || 'Your watchlist could not be updated. Try again.');
  return body;
}

async function loadWatch() {
  try {
    state.watch = (await watchCall('/watchlist')).items || [];
    watchErrorEl.hidden = true;
    paintWatch();
  } catch (error) {
    if (error instanceof SignedOut) { signedOut(true); return; }
    watchFailed('Your watchlist could not be loaded. Reload the page to try again.');
  }
}

async function toggleWatch() {
  const existing = state.watch.find((w) => isCurrent(w.symbol, w.asset_class));
  if (existing) { removeWatch(existing.id); return; }
  watchToggle.disabled = true;
  try {
    const item = await watchCall('/watchlist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: state.symbol, asset_class: state.asset }),
    });
    if (!state.watch.some((w) => w.id === item.id)) state.watch.push(item);
    watchErrorEl.hidden = true;
    paintWatch();
  } catch (error) {
    if (error instanceof SignedOut) { signedOut(true); return; }
    watchFailed(error.message);
  } finally {
    watchToggle.disabled = false;
  }
}

async function removeWatch(id) {
  try {
    await watchCall(`/watchlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.watch = state.watch.filter((w) => w.id !== id);
    watchErrorEl.hidden = true;
    paintWatch();
  } catch (error) {
    if (error instanceof SignedOut) { signedOut(true); return; }
    watchFailed(error.message);
  }
}

// ---- Signed in or not -------------------------------------------------------------------------------------------------------------

function signedOut(expired = false) {
  clearTimeout(pollTimer);
  if (expired) { clearToken(); refreshHeader(); }
  workspaceEl.hidden = true;
  $('dataNote').hidden = true;
  noticeEl.replaceChildren(
    expired ? 'Your session has expired. ' : '',
    el('a', { href: signInUrl('login'), textContent: 'Sign in' }),
    expired ? ' again to carry on charting.' : ' to open the charts. You sign in with your InfoDot account.',
  );
  noticeEl.classList.add('shown');
}

if (!isLoggedIn()) {
  signedOut();
} else {
  workspaceEl.hidden = false;
  buildChart();
  buildControls();
  paintControls();
  loadInstrument();
  loadWatch();
}
