// Turns the raw downloads in .cache/ into one compact graph file in data/.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { distance, project } from '../src/geo.js';
import { KIND, encode } from '../src/format.js';
import { region as r } from './region.mjs';

const CACHE = new URL('../.cache/', import.meta.url);
const osm = JSON.parse(readFileSync(new URL('osm.json', CACHE)));

// ---------- elevation ----------
const { cols, rows, tileWidth, tileHeight } = r.grid;
const W = cols * tileWidth, H = rows * tileHeight;
const SEA = 2.5; // Lowest dry street level. Keeps piers and shoreline paths from dipping to the water.
const dem = new Float32Array(W * H);
for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
  const b = readFileSync(new URL(`dem-${col}-${row}.f32`, CACHE));
  const tile = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  for (let y = 0; y < tileHeight; y++) {
    dem.set(tile.subarray(y * tileWidth, (y + 1) * tileWidth), (row * tileHeight + y) * W + col * tileWidth);
  }
}
for (let i = 0; i < dem.length; i++) if (!(dem[i] > SEA && dem[i] < 5000)) dem[i] = SEA;

/** Ground height: bilinear samples averaged over a ~6 m cross, so a curb or wall can't skew it. */
function ground(lat, lng) {
  const x = ((lng - r.west) / (r.east - r.west)) * W - 0.5;
  const y = ((r.north - lat) / (r.north - r.south)) * H - 0.5;
  const at = (px, py) => {
    const cx = Math.max(0, Math.min(W - 1.001, px)), cy = Math.max(0, Math.min(H - 1.001, py));
    const x0 = Math.floor(cx), y0 = Math.floor(cy), fx = cx - x0, fy = cy - y0, i = y0 * W + x0;
    return (dem[i] * (1 - fx) + dem[i + 1] * fx) * (1 - fy) + (dem[i + W] * (1 - fx) + dem[i + W + 1] * fx) * fy;
  };
  return (at(x, y) * 2 + at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1)) / 6;
}

// ---------- which ways can you run on? ----------
const PAVED = /paved|asphalt|concrete|paving|brick|cobble|sett|wood|metal|tartan|rubber/;
const ROADS = new Set(['residential', 'unclassified', 'tertiary', 'tertiary_link', 'living_street', 'secondary', 'secondary_link', 'primary', 'primary_link', 'trunk', 'trunk_link']);

function classify(t) {
  const h = t.highway;
  const walkOk = /^(yes|designated|permissive)$/.test(t.foot ?? '');
  if (/^(no|private|use_sidepath)$/.test(t.foot ?? '')) return null;
  if (/^(no|private|customers)$/.test(t.access ?? '') && !walkOk) return null;
  if (t.indoor === 'yes' || (t.level ?? '').split(';').some((l) => Number(l) < 0)) return null; // stations, sunken plazas
  if (h === 'steps') return t.tunnel === 'yes' ? null : KIND.stairs;
  if (h === 'footway' || h === 'pedestrian') {
    if (/sidewalk|crossing|traffic_island|link|access_aisle/.test(t.footway ?? '')) return KIND.sidewalk;
    return t.surface && !/^unpaved/.test(t.surface) && PAVED.test(t.surface) || !t.surface ? KIND.path : KIND.trail;
  }
  if (h === 'cycleway') return KIND.path;
  if (h === 'path' || h === 'track' || h === 'bridleway') {
    return t.surface && !/^unpaved/.test(t.surface) && PAVED.test(t.surface) ? KIND.path : KIND.trail;
  }
  if (h === 'service') return /driveway|parking_aisle|drive-through|emergency_access/.test(t.service ?? '') ? null : KIND.alley;
  if (!ROADS.has(h)) return null;
  const sides = [t.sidewalk, t['sidewalk:both'], t['sidewalk:left'], t['sidewalk:right']].filter(Boolean);
  const hasSidewalk = sides.some((v) => !/^(no|none)$/.test(v));
  if (/^(trunk|primary_link|trunk_link)/.test(h) && !hasSidewalk && !walkOk) return null;
  if (/^(primary|secondary)/.test(h)) {
    if (sides.length && !hasSidewalk && !walkOk) return null;
    return KIND.busy;
  }
  return h.startsWith('trunk') ? KIND.busy : KIND.street;
}

const ways = [];
for (const el of osm.elements) {
  const kind = classify(el.tags);
  if (kind === null || !el.nodes || el.nodes.length < 2) continue;
  // bridge:name catches short pieces, like the Golden Gate's pylons, that miss the bridge tag.
  const deck = (el.tags.bridge && el.tags.bridge !== 'no') || el.tags['bridge:name'] || el.tags.tunnel === 'yes';
  ways.push({ kind, deck: Boolean(deck), name: el.tags.name ?? '', nodes: el.nodes, geom: el.geometry });
}
console.log(`${ways.length} runnable ways of ${osm.elements.length}`);

// ---------- node heights; bridge decks and tunnels are interpolated between their ends ----------
const pts = new Map();
for (const w of ways) w.nodes.forEach((id, i) => {
  let p = pts.get(id);
  if (!p) pts.set(id, p = { lat: w.geom[i].lat, lng: w.geom[i].lon, uses: 0, onGround: false, near: [] });
  p.uses += i === 0 || i === w.nodes.length - 1 ? 2 : 1; // way ends always split
  if (!w.deck) p.onGround = true;
});
for (const w of ways) if (w.deck) for (let i = 1; i < w.nodes.length; i++) {
  const a = pts.get(w.nodes[i - 1]), b = pts.get(w.nodes[i]);
  const k = 1 / Math.max(0.5, distance(a.lat, a.lng, b.lat, b.lng));
  a.near.push([b, k]); b.near.push([a, k]);
}
for (const p of pts.values()) p.ele = ground(p.lat, p.lng);
const floating = [...pts.values()].filter((p) => !p.onGround);
for (let pass = 0; pass < 3000; pass++) for (const p of floating) {
  let sum = 0, weight = 0;
  for (const [q, k] of p.near) { sum += q.ele * k; weight += k; }
  if (weight) p.ele = sum / weight;
}

// ---------- split ways into edges at junctions ----------
let edges = [];
for (const w of ways) {
  let start = 0;
  for (let i = 1; i < w.nodes.length; i++) {
    if (pts.get(w.nodes[i]).uses < 2 && i < w.nodes.length - 1) continue;
    const ids = w.nodes.slice(start, i + 1);
    start = i;
    if (ids[0] === ids.at(-1) && ids.length < 4) continue;
    edges.push({ from: ids[0], to: ids.at(-1), kind: w.kind, name: w.name, line: profile(ids.map((id) => pts.get(id)), w.deck) });
  }
}

/** Points along an edge with heights, at most ~10 m apart. */
function profile(points, deck) {
  const out = [{ lat: points[0].lat, lng: points[0].lng, ele: points[0].ele, bend: true }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const n = deck ? 1 : Math.ceil(distance(a.lat, a.lng, b.lat, b.lng) / 10) || 1;
    for (let k = 1; k < n; k++) {
      const lat = a.lat + ((b.lat - a.lat) * k) / n, lng = a.lng + ((b.lng - a.lng) * k) / n;
      out.push({ lat, lng, ele: ground(lat, lng) });
    }
    out.push({ lat: b.lat, lng: b.lng, ele: b.ele, bend: true });
  }
  return out;
}

// ---------- give unnamed sidewalks and crossings the name of the street they follow ----------
{
  const CELL = 0.0005, cells = new Map();
  const key = (lat, lng) => `${Math.floor(lat / CELL)},${Math.floor(lng / CELL)}`;
  const heading = (a, b) => Math.atan2(b.lat - a.lat, (b.lng - a.lng) * 0.79);
  for (const e of edges) if (e.name && e.kind !== KIND.sidewalk) for (let i = 1; i < e.line.length; i++) {
    const a = e.line[i - 1], b = e.line[i], k = key((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push({ a, b, name: e.name, dir: heading(a, b) });
  }
  for (const e of edges) if (!e.name && e.kind === KIND.sidewalk) {
    const m = e.line[e.line.length >> 1], dir = heading(e.line[0], e.line.at(-1));
    let best = 30;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const s of cells.get(key(m.lat + dy * CELL, m.lng + dx * CELL)) ?? []) {
        if (Math.abs(Math.sin(s.dir - dir)) > 0.5) continue;
        const d = project(m.lat, m.lng, s.a.lat, s.a.lng, s.b.lat, s.b.lng).meters;
        if (d < best) { best = d; e.name = s.name; }
      }
    }
  }
}

// ---------- simplify: drop stubs, join edges that meet end to end, keep the connected network ----------
function incidence() {
  const at = new Map();
  for (const e of edges) for (const id of new Set([e.from, e.to])) {
    if (!at.has(id)) at.set(id, []);
    at.get(id).push(e);
  }
  return at;
}
for (let pass = 0; pass < 4; pass++) {
  const at = incidence();
  edges = edges.filter((e) => e.kind !== KIND.sidewalk || (e.from !== e.to && at.get(e.from).length > 1 && at.get(e.to).length > 1));
}
{
  const at = incidence(), gone = new Set();
  for (const [id, list] of at) {
    if (list.length !== 2) continue;
    const [a, b] = list;
    if (a.from === a.to || b.from === b.to || a.kind !== b.kind || a.name !== b.name) continue;
    if (a.to !== id) { [a.from, a.to] = [a.to, a.from]; a.line.reverse(); }
    if (b.from !== id) { [b.from, b.to] = [b.to, b.from]; b.line.reverse(); }
    if (a.from === b.to) continue;
    a.to = b.to; a.line = a.line.concat(b.line.slice(1)); gone.add(b);
    const next = at.get(b.to); next[next.indexOf(b)] = a;
  }
  edges = edges.filter((e) => !gone.has(e));
}
{
  const at = incidence(), group = new Map(), sizes = [];
  for (const id of at.keys()) if (!group.has(id)) {
    const stack = [id]; let size = 0; group.set(id, sizes.length);
    while (stack.length) {
      const n = stack.pop(); size++;
      for (const e of at.get(n)) for (const m of [e.from, e.to]) if (!group.has(m)) { group.set(m, sizes.length); stack.push(m); }
    }
    sizes.push(size);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  edges = edges.filter((e) => group.get(e.from) === main);
}

// ---------- compact ----------
const micro = (v) => Math.round(v * 1e6);

/** Douglas-Peucker: keep the points `error` says matter by more than `limit`. */
function simplify(points, limit, error) {
  const keep = new Set([0, points.length - 1]), stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = limit, at = -1;
    for (let i = a + 1; i < b; i++) { const d = error(points[a], points[b], points[i]); if (d > worst) { worst = d; at = i; } }
    if (at > 0) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep.has(i));
}

/**
 * Lidar sees an embankment or overpass where a street runs beneath one, which reads as a wall up
 * and a wall down (or the reverse). No street does that within 120 m, so level it out.
 */
let leveled = 0;
function levelBumps(samples, step) {
  const wall = 0.27 * step;
  for (let i = 1; i < samples.length; i++) {
    const first = samples[i] - samples[i - 1];
    if (Math.abs(first) < wall) continue;
    let end = -1;
    for (let k = i + 1; k < samples.length && (k - i) * step <= 120; k++) {
      const next = samples[k] - samples[k - 1];
      if (Math.abs(next) >= wall && Math.sign(next) !== Math.sign(first)) end = k;
    }
    if (end < 0) continue;
    const from = Math.max(0, i - 2), to = Math.min(samples.length - 1, end + 1), a = samples[from], b = samples[to];
    for (let k = from; k <= to; k++) samples[k] = a + ((b - a) * (k - from)) / (to - from);
    leveled++;
    i = to;
  }
}

function knots(line, kind) {
  // Height every ~10 m, lightly smoothed, then only the points where the slope really changes.
  const along = [0];
  for (let i = 1; i < line.length; i++) along.push(along[i - 1] + distance(line[i - 1].lat, line[i - 1].lng, line[i].lat, line[i].lng));
  const total = along.at(-1), n = Math.max(1, Math.min(255, Math.round(total / 10)));
  let samples = [], j = 1;
  for (let i = 0; i <= n; i++) {
    const d = (total * i) / n;
    while (j < line.length - 1 && along[j] < d) j++;
    const f = (d - along[j - 1]) / (along[j] - along[j - 1] || 1);
    samples.push(line[j - 1].ele + (line[j].ele - line[j - 1].ele) * f);
  }
  if (kind !== KIND.stairs && kind !== KIND.trail && total > 30) levelBumps(samples, total / n);
  for (let pass = 0; pass < 2; pass++) samples = samples.map((v, i) => (i === 0 || i === n ? v : (samples[i - 1] + 2 * v + samples[i + 1]) / 4));
  return simplify(samples.map((ele, i) => ({ at: Math.round((i / n) * 255), ele })), 0.4,
    (a, b, p) => Math.abs(a.ele + ((b.ele - a.ele) * (p.at - a.at)) / (b.at - a.at) - p.ele),
  ).slice(1, -1).map((k) => ({ at: k.at, ele: Math.round(k.ele * 10) }));
}

const order = [...incidence().keys()].sort((a, b) => {
  const cell = (id) => Math.floor(pts.get(id).lat / 0.002) * 1e6 + Math.floor((pts.get(id).lng + 180) / 0.002);
  return cell(a) - cell(b) || pts.get(a).lat - pts.get(b).lat;
});
const index = new Map(order.map((id, i) => [id, i]));
const nodes = order.map((id) => { const p = pts.get(id); return { lat: micro(p.lat), lng: micro(p.lng), ele: Math.round(p.ele * 10) }; });
const names = ['', ...new Set(edges.map((e) => e.name).filter(Boolean))];
const nameIndex = new Map(names.map((n, i) => [n, i]));
const packed = edges.map((e) => ({
  from: index.get(e.from), to: index.get(e.to), kind: e.kind, name: nameIndex.get(e.name),
  shape: simplify(e.line.filter((p) => p.bend), 1, (a, b, p) => project(p.lat, p.lng, a.lat, a.lng, b.lat, b.lng).meters)
    .slice(1, -1).map((p) => ({ lat: micro(p.lat), lng: micro(p.lng) })),
  knots: knots(e.line, e.kind),
})).sort((a, b) => a.from - b.from || a.to - b.to);

const meta = {
  name: r.name, center: r.center, bounds: [r.south, r.west, r.north, r.east],
  built: osm.osm3s.timestamp_osm_base.slice(0, 10),
  attribution: 'Streets © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP.',
};
const file = gzipSync(encode({ meta, names, nodes, edges: packed }), { level: 9 });
writeFileSync(new URL(`../data/${r.file}`, import.meta.url), file);
console.log(`${nodes.length} nodes, ${packed.length} edges, ${names.length} names, ${(file.length / 1e6).toFixed(2)} MB; leveled ${leveled} false bumps`);
