// Drawings for the charting page: horizontal levels and trend lines, kept in this browser per instrument.
// Nothing here touches the chart: these are the rules for storing, validating and placing drawings, so they can be tested.

export const STORE_KEY = 'charts.drawings.v1';
export const MAX_PER_INSTRUMENT = 30;

export const instrumentKey = (assetClass, symbol) => `${assetClass}:${symbol}`;

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const point = (p) => p && finite(p.time) && finite(p.price);

export function isDrawing(d) {
  if (!d || typeof d.id !== 'string') return false;
  if (d.type === 'level') return finite(d.price);
  if (d.type === 'trend') return point(d.a) && point(d.b) && d.a.time !== d.b.time;
  return false;
}

// A trend line always runs left to right, whichever end was clicked first.
export function makeTrend(id, first, second) {
  const [a, b] = first.time <= second.time ? [first, second] : [second, first];
  return { id, type: 'trend', a: { time: a.time, price: a.price }, b: { time: b.time, price: b.price } };
}

export const makeLevel = (id, price) => ({ id, type: 'level', price });

export function load(storage, key) {
  try {
    const all = JSON.parse(storage.getItem(STORE_KEY) || '{}');
    return Array.isArray(all[key]) ? all[key].filter(isDrawing).slice(0, MAX_PER_INSTRUMENT) : [];
  } catch {
    return [];
  }
}

export function save(storage, key, drawings) {
  try {
    let all = {};
    try { all = JSON.parse(storage.getItem(STORE_KEY) || '{}') || {}; } catch { all = {}; }
    const kept = drawings.filter(isDrawing).slice(0, MAX_PER_INSTRUMENT);
    if (kept.length) all[key] = kept; else delete all[key];
    storage.setItem(STORE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false; // storage full or blocked: the drawing still shows until the page is left
  }
}

// The bar time nearest to `time` in an ascending list of bar times, or null when the list is empty.
export function snapTime(times, time) {
  if (!times.length) return null;
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < time) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && time - times[lo - 1] <= times[lo] - time) return times[lo - 1];
  return times[lo];
}

// Where a stored trend line sits on the bars now on screen. A line drawn on one timeframe is shown on another by moving
// each end to the nearest bar and reading the price off the original line there. Null when it cannot be shown (both ends
// land on one bar, or the line lies wholly outside the loaded bars).
export function placeTrend(drawing, times) {
  if (!times.length) return null;
  const first = times[0];
  const last = times[times.length - 1];
  if (drawing.b.time < first || drawing.a.time > last) return null;
  const from = snapTime(times, Math.max(drawing.a.time, first));
  const to = snapTime(times, Math.min(drawing.b.time, last));
  if (from === null || to === null || from >= to) return null;
  const slope = (drawing.b.price - drawing.a.price) / (drawing.b.time - drawing.a.time);
  const at = (t) => drawing.a.price + slope * (t - drawing.a.time);
  return [{ time: from, value: at(from) }, { time: to, value: at(to) }];
}
