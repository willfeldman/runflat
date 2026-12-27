import { distance, project } from './geo.js';
import { KIND, encode } from './format.js';

/**
 * Build an uncompressed map from Overpass "out body geom" ways. The caller supplies
 * ground(lat, lng) in meters and map metadata with [south, west, north, east] bounds.
 */
export function buildGraph(osm, ground, meta, { clip = true } = {}) {
  if (!Array.isArray(osm?.elements) || osm.remark) throw new Error('Incomplete OpenStreetMap response.');
  const [south, west, north, east] = meta.bounds;
  if (!meta.bounds.every(Number.isFinite) || south < -90 || north > 90 || west < -180 || east > 180 ||
      !(north > south && east > west && east - west < 180)) throw new Error('Invalid map bounds.');
  const height = (lat, lng) => {
    const value = ground(lat, lng);
    if (!Number.isFinite(value)) throw new Error('Missing elevation data for this area.');
    return value;
  };
  const ways = runnableWays(osm.elements, meta.bounds, clip);
  const pts = junctions(ways, height);
  const edges = splitWays(ways, pts, height);
  nameSidewalks(edges, Math.cos((south + north) * Math.PI / 360));
  const network = connectedNetwork(edges);
  if (!network.length) throw new Error('No runnable streets or paths found in this area.');
  return pack(network, pts, meta);
}

// ---------- which ways can you run on? ----------
const PAVED = /paved|asphalt|concrete|paving|brick|cobble|sett|wood|metal|tartan|rubber/;
const ROADS = new Set(['residential', 'unclassified', 'tertiary', 'tertiary_link', 'living_street', 'secondary', 'secondary_link', 'primary', 'primary_link', 'trunk', 'trunk_link']);

function classify(t) {
  const h = t.highway;
  const walkOk = /^(yes|designated|permissive)$/.test(t.foot ?? '');
  if (/^(no|private|customers|use_sidepath)$/.test(t.foot ?? '')) return null;
  if (/^(no|private|customers)$/.test(t.access ?? '') && !walkOk) return null;
  if (t.indoor === 'yes' || (t.level ?? '').split(';').some((l) => Number(l) < 0)) return null; // stations, sunken plazas
  if (h === 'steps') return t.tunnel === 'yes' ? null : KIND.stairs;
  if (h === 'footway' || h === 'pedestrian') {
    if (/sidewalk|crossing|traffic_island|link|access_aisle/.test(t.footway ?? '')) return KIND.sidewalk;
    return t.surface && !/^unpaved/.test(t.surface) && PAVED.test(t.surface) || !t.surface ? KIND.path : KIND.trail;
  }
  // A dedicated cycleway is not necessarily open to people on foot.
  if (h === 'cycleway') return walkOk ? KIND.path : null;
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

function runnableWays(elements, [south, west, north, east], clip) {
  const ways = [];
  for (const { tags, nodes, geometry } of elements) {
    const kind = classify(tags ?? {});
    if (kind === null) continue;
    if (!Array.isArray(nodes) || !Array.isArray(geometry) || nodes.length !== geometry.length) {
      throw new Error('Incomplete OpenStreetMap way geometry.');
    }
    // bridge:name catches short pieces, like the Golden Gate's pylons, that miss the bridge tag.
    const deck = (tags.bridge && tags.bridge !== 'no') || tags['bridge:name'] || tags.tunnel === 'yes';
    // Overpass returns the entire way, which may leave and reenter the area.
    // Keep each contiguous run separately so that no shortcut crosses the gap.
    let start = 0;
    for (let i = 0; i <= nodes.length; i++) {
      if (i < nodes.length) {
        const p = geometry[i];
        if (!Number.isSafeInteger(nodes[i]) || !Number.isFinite(p?.lat) || !Number.isFinite(p?.lon) ||
            Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) throw new Error('Invalid OpenStreetMap node.');
        if (!clip || (p.lat >= south && p.lat <= north && p.lon >= west && p.lon <= east)) continue;
      }
      if (i - start >= 2) {
        const whole = start === 0 && i === nodes.length;
        ways.push({ kind, deck: Boolean(deck), name: tags.name ?? '',
          nodes: whole ? nodes : nodes.slice(start, i), geom: whole ? geometry : geometry.slice(start, i) });
      }
      start = i + 1;
    }
  }
  return ways;
}

// Interpolate bridge decks and tunnels between grounded ends.
function junctions(ways, ground) {
  const pts = new Map();
  for (const w of ways) w.nodes.forEach((id, i) => {
    let p = pts.get(id);
    if (!p) pts.set(id, p = { lat: w.geom[i].lat, lng: w.geom[i].lon, uses: 0, onGround: false, near: null });
    else if (p.lat !== w.geom[i].lat || p.lng !== w.geom[i].lon) throw new Error('Conflicting OpenStreetMap node coordinates.');
    p.uses += i === 0 || i === w.nodes.length - 1 ? 2 : 1; // way ends always split
    if (!w.deck) p.onGround = true;
  });
  for (const w of ways) if (w.deck) for (let i = 1; i < w.nodes.length; i++) {
    const a = pts.get(w.nodes[i - 1]), b = pts.get(w.nodes[i]);
    const k = 1 / Math.max(0.5, distance(a.lat, a.lng, b.lat, b.lng));
    (a.near ??= []).push([b, k]); (b.near ??= []).push([a, k]);
  }
  for (const p of pts.values()) p.ele = ground(p.lat, p.lng);
  const floating = [...pts.values()].filter((p) => !p.onGround);
  for (let pass = 0; pass < 3000; pass++) {
    let change = 0;
    for (const p of floating) {
      let sum = 0, weight = 0;
      for (const [q, k] of p.near) { sum += q.ele * k; weight += k; }
      change = Math.max(change, Math.abs(p.ele - sum / weight));
      p.ele = sum / weight;
    }
    if (change < 0.0001) break;
  }
  return pts;
}

function splitWays(ways, pts, ground) {
  const edges = [];
  for (const w of ways) {
    let start = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      if (pts.get(w.nodes[i]).uses < 2 && i < w.nodes.length - 1) continue;
      const ids = w.nodes.slice(start, i + 1);
      start = i;
      if (ids[0] === ids.at(-1) && ids.length < 4) continue;
      edges.push({ from: ids[0], to: ids.at(-1), kind: w.kind, name: w.name, line: profile(ids.map((id) => pts.get(id)), w.deck, ground) });
    }
  }
  return edges;
}

/** Points along an edge with heights, at most ~10 m apart. */
function profile(points, deck, ground) {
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

// Give unnamed sidewalks and crossings the name of the street they follow.
function nameSidewalks(edges, scale) {
  const dyCell = 0.0005, dxCell = dyCell / scale, cells = new Map();
  const key = (lat, lng) => `${Math.floor(lat / dyCell)},${Math.floor(lng / dxCell)}`;
  const heading = (a, b) => Math.atan2(b.lat - a.lat, (b.lng - a.lng) * scale);
  for (const e of edges) if (e.name && e.kind !== KIND.sidewalk) for (let i = 1; i < e.line.length; i++) {
    const a = e.line[i - 1], b = e.line[i], k = key((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push({ a, b, name: e.name, dir: heading(a, b) });
  }
  for (const e of edges) if (!e.name && e.kind === KIND.sidewalk) {
    const m = e.line[e.line.length >> 1], dir = heading(e.line[0], e.line.at(-1));
    let best = 30;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const s of cells.get(key(m.lat + dy * dyCell, m.lng + dx * dxCell)) ?? []) {
        if (Math.abs(Math.sin(s.dir - dir)) > 0.5) continue;
        const d = project(m.lat, m.lng, s.a.lat, s.a.lng, s.b.lat, s.b.lng).meters;
        if (d < best) { best = d; e.name = s.name; }
      }
    }
  }
}

function incidence(edges) {
  const at = new Map();
  for (const e of edges) for (const id of new Set([e.from, e.to])) {
    if (!at.has(id)) at.set(id, []);
    at.get(id).push(e);
  }
  return at;
}

// Drop sidewalk stubs, merge adjoining edges, keep the largest connected network.
function connectedNetwork(edges) {
  for (let pass = 0; pass < 4; pass++) {
    const at = incidence(edges);
    const count = edges.length;
    edges = edges.filter((e) => e.kind !== KIND.sidewalk || (e.from !== e.to && at.get(e.from).length > 1 && at.get(e.to).length > 1));
    if (edges.length === count) break;
  }
  {
    const at = incidence(edges), gone = new Set();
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
    const at = incidence(edges), group = new Map(), sizes = [];
    for (const id of at.keys()) if (!group.has(id)) {
      const stack = [id]; let size = 0; group.set(id, sizes.length);
      while (stack.length) {
        const n = stack.pop(); size++;
        for (const e of at.get(n)) for (const m of [e.from, e.to]) if (!group.has(m)) { group.set(m, sizes.length); stack.push(m); }
      }
      sizes.push(size);
    }
    let main = 0;
    for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[main]) main = i;
    edges = edges.filter((e) => group.get(e.from) === main);
  }
  return edges;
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

function pack(edges, pts, meta) {
  const order = [...incidence(edges).keys()].sort((a, b) => {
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
  return encode({ meta, names, nodes, edges: packed });
}
