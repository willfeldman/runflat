// Turns a list of arcs into numbers a runner can use: profile, climbs, streets.
import { KINDS } from './format.js';
import { distance } from './geo.js';

const STEP = 10; // meters between profile samples

/** Energy to run 1 m at a given slope, relative to flat ground (Minetti et al., 2002). */
export function effort(grade) {
  const i = Math.max(-0.45, Math.min(0.45, grade));
  return (155.4 * i ** 5 - 30.4 * i ** 4 - 43.3 * i ** 3 + 46.3 * i ** 2 + 19.5 * i + 3.6) / 3.6;
}

/** Every point the route passes, with distance so far, plus height as a function of distance. */
function trace(graph, arcs) {
  const points = [], heights = [], sections = [];
  let total = 0;
  for (const arc of arcs) {
    const e = arc >> 1, back = arc & 1, { shape, knots } = graph.lines[e], length = graph.length[e];
    const line = back ? [...shape].reverse() : shape;
    const start = total;
    line.forEach((p, i) => {
      if (i) total += distance(...line[i - 1], ...p);
      if (i || !points.length) points.push({ d: total, lat: p[0], lng: p[1] });
    });
    const k = back ? knots.map(([t, h]) => [1 - t, h]).reverse() : knots;
    for (const [t, h] of k) if (t > 0 || !heights.length) heights.push({ d: start + t * length, h });
    sections.push({ start, end: total, edge: e });
  }
  return { points, heights, sections, total };
}

function interpolator(list, value) {
  let j = 1;
  return (d) => { // called with increasing d
    if (list.length < 2) return value(list[0], list[0], 0);
    while (j < list.length - 1 && list[j].d < d) j++;
    const a = list[j - 1], b = list[j];
    return value(a, b, Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d || 1))));
  };
}

/** Total gain and loss, ignoring wiggles under 1.5 m that nobody would call a hill. */
function gainAndLoss(h) {
  let gain = 0, loss = 0, low = h[0], high = h[0], dir = 0;
  for (const v of h) {
    if (dir >= 0) {
      if (v > high) high = v;
      else if (high - v >= 1.5) { if (dir > 0) gain += high - low; low = v; dir = -1; }
    }
    if (dir <= 0) {
      if (v < low) low = v;
      else if (v - low >= 1.5) { if (dir < 0) loss += high - low; high = v; dir = 1; }
    }
  }
  if (dir > 0) gain += high - low;
  if (dir < 0) loss += high - low;
  return { gain, loss };
}

/** Steepest average grade over any ~30 m stretch: what you feel, not a single bump. */
function steepest(h, step, from = 0, to = h.length - 1) {
  const w = Math.min(Math.round(30 / step) || 1, to - from);
  let max = 0;
  for (let i = from; i + w <= to; i++) max = Math.max(max, (h[i + w] - h[i]) / (w * step));
  return max;
}

const rate = (avg, max) => (avg >= 0.1 || max >= 0.17 ? 'very steep' : avg >= 0.06 || max >= 0.11 ? 'steep' : avg >= 0.035 || max >= 0.07 ? 'moderate' : 'gentle');

/** Splits a height series into climbs worth knowing about, as [from, to] sample indexes. */
function findClimbs(h, step) {
  const found = [];
  let low = 0, high = 0;
  const close = () => {
    let a = low, b = high;
    const w = Math.max(1, Math.round(30 / step));
    // Trim the nearly flat run-in and run-out so the grade describes the hill itself.
    const slight = Math.max(0.015, (0.4 * (h[b] - h[a])) / ((b - a) * step || 1));
    while (b - a > w && (h[a + w] - h[a]) / (w * step) < slight) a++;
    while (b - a > w && (h[b] - h[b - w]) / (w * step) < slight) b--;
    while (b - a > w && h[a + 1] - h[a] < slight * step) a++;
    while (b - a > w && h[b] - h[b - 1] < slight * step) b--;
    const gain = h[b] - h[a];
    if (gain >= 6 && gain / ((b - a) * step) >= 0.015) found.push([a, b]);
  };
  for (let i = 1; i < h.length; i++) {
    if (h[i] >= h[high]) high = i;
    const drop = h[high] - h[i], gain = h[high] - h[low];
    // The hill is over after a real dip, or a long flat stretch.
    const flat = (i - high) * step > 250;
    if (gain > 0 && (drop > Math.max(3, gain * 0.2) || flat)) { close(); low = high = i; }
    if (h[i] < h[low]) low = high = i;
  }
  close();
  return found;
}

const FALLBACK = { stairs: 'Stairs', trail: 'Trail', path: 'Path', sidewalk: 'Sidewalk', alley: 'Alley' };
const GENERIC = new Set([...Object.values(FALLBACK), 'Unnamed street']);
const label = (graph, e) => graph.meta.names[graph.name[e]] || FALLBACK[KINDS[graph.kind[e]]] || 'Unnamed street';

const round = (v, places = 0) => { const k = 10 ** places; return Math.round(v * k) / k; };

export function describe(graph, arcs) {
  const { points, heights, sections, total } = trace(graph, arcs);
  const n = Math.max(1, Math.round(total / STEP)), step = total / n;
  const heightAt = interpolator(heights, (a, b, f) => a.h + (b.h - a.h) * f);
  const placeAt = interpolator(points, (a, b, f) => [a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f]);
  const h = [], place = [];
  for (let i = 0; i <= n; i++) { h.push(heightAt(i * step)); place.push(placeAt(i * step)); }
  const { gain, loss } = gainAndLoss(h);
  const down = h.map((v) => -v);

  let energy = 0, steepMeters = 0;
  for (let i = 1; i <= n; i++) energy += effort((h[i] - h[i - 1]) / (step || 1)) * step;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n, i + 2);
    if ((h[b] - h[a]) / ((b - a) * step || 1) >= 0.08) steepMeters += step;
  }

  /** Up to three streets between two distances, longest first. Real names win over "Path". */
  const streetsBetween = (from, to) => {
    const sums = new Map();
    for (const s of sections) {
      const overlap = Math.min(s.end, to) - Math.max(s.start, from);
      if (overlap > 0) { const l = label(graph, s.edge); sums.set(l, (sums.get(l) ?? 0) + overlap); }
    }
    const list = [...sums].sort((a, b) => b[1] - a[1]);
    const named = list.filter(([s, d]) => !GENERIC.has(s) && d > (to - from) * 0.08);
    return (named.length ? named : list.slice(0, 1)).slice(0, 3).map(([s]) => s);
  };
  const hill = (series) => ([a, b]) => {
    const rise = series[b] - series[a], length = (b - a) * step, max = steepest(series, step, a, b);
    return {
      start: round(a * step), end: round(b * step), length: round(length), gain: round(rise, 1),
      grade: round(rise / length, 3), maxGrade: round(max, 3), rating: rate(rise / length, max),
      streets: streetsBetween(a * step, b * step),
      from: place[a].map((v) => round(v, 6)), to: place[b].map((v) => round(v, 6)),
    };
  };

  // Turn-by-turn street list. Short unnamed links (a crossing, a curb ramp) fold into the street before.
  const streets = [];
  for (const s of sections) {
    const name = label(graph, s.edge), last = streets.at(-1), length = s.end - s.start;
    if (last && (last.name === name || (!graph.name[s.edge] && length < 40 && KINDS[graph.kind[s.edge]] !== 'stairs'))) last.distance += length;
    else streets.push({ name, distance: length });
  }

  const stairs = sections.filter((s) => KINDS[graph.kind[s.edge]] === 'stairs').reduce((sum, s) => sum + s.end - s.start, 0);
  return {
    distance: round(total), gain: round(gain, 1), loss: round(loss, 1),
    maxGrade: round(steepest(h, step), 3), steepDistance: round(steepMeters),
    flatEquivalent: round(energy), stairs: round(stairs),
    climbs: findClimbs(h, step).map(hill(h)),
    descents: findClimbs(down, step).map(hill(down)),
    streets: streets.map((s) => ({ name: s.name, distance: round(s.distance) })).filter((s) => s.distance > 0),
    coordinates: points.map((p) => [round(p.lng, 6), round(p.lat, 6)]),
    profile: h.map((v, i) => [round(i * step), round(v, 1), round(place[i][1], 6), round(place[i][0], 6)]),
  };
}
