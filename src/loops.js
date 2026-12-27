// Loops of a chosen length: "a flat 4 miles from here".
//
// Look at everywhere reachable from the start, take the easiest far point in each direction, and
// build loops that go out through one or two of them and come home on other streets. Each loop is
// stretched or shrunk until its length is right, then the flattest different-looking ones win.
import { describe } from './describe.js';
import { distance } from './geo.js';
import { explore, minimumFactor, solve } from './search.js';

const SECTORS = 12;
const CLOSE_ENOUGH = 0.04; // of the requested length

const CELL = 0.0004; // ~40 m, so the far sidewalk of the same street counts as the same street
const cell = (graph, lat, lng) => Math.round(lat / CELL) * 1e6 + Math.round((lng * graph.longitudeScale) / CELL);

function markUsed(graph, arcs, used = new Set()) {
  for (const arc of arcs) {
    const { shape } = graph.lines[arc >> 1];
    for (let i = 1; i < shape.length; i++) {
      const [a, b] = [shape[i - 1], shape[i]], n = Math.ceil(distance(...a, ...b) / 20) || 1;
      for (let k = 0; k <= n; k++) used.add(cell(graph, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
    }
  }
  return used;
}
const wasUsed = (graph, e, used) => used.has(cell(graph, ...graph.middle(e)));

const indexes = new WeakMap(); // graph -> which permanent edges have their middle in each cell
function edgesByCell(graph) {
  let index = indexes.get(graph);
  if (!index) {
    indexes.set(graph, (index = new Map()));
    for (let e = 0; e < graph.base.edges; e++) {
      const c = cell(graph, ...graph.middle(e)), list = index.get(c);
      if (list) list.push(e); else index.set(c, [e]);
    }
  }
  return index;
}

/** Terrain factors that steer away from streets already run. */
export function avoidUsed(graph, arcs, factor) {
  const used = markUsed(graph, arcs), index = edgesByCell(graph), out = factor.slice();
  for (const c of used) for (const e of index.get(c) ?? []) out[e] = factor[e] * 2.5;
  for (let e = graph.base.edges; e < graph.edgeCount; e++) if (wasUsed(graph, e, used)) out[e] = factor[e] * 2.5;
  return out;
}

const lengthOf = (graph, arcs) => arcs.reduce((sum, a) => sum + graph.length[a >> 1], 0);
const hillOf = (graph, arcs) => arcs.reduce((sum, a) => sum + graph.hill[a], 0);

/** Joins legs, dropping any stub where a turning point was up a side street. */
function join(legs, free) {
  const out = [...legs[0]];
  legs.slice(1).forEach((leg, i) => {
    let k = 0;
    if (free[i]) while (out.length && k < leg.length && out.at(-1) === (leg[k] ^ 1)) { out.pop(); k++; }
    for (; k < leg.length; k++) out.push(leg[k]);
  });
  return out;
}

export function planLoops(graph, sets, factor, o, notes) {
  const goal = o.distance, penalty = o.climbPenalty ?? 16;
  // Avoiding used streets only raises costs, so this lower bound works for every leg.
  const minFactor = minimumFactor(factor);
  const lead = sets.length > 1 ? solve(graph, sets, factor, penalty, minFactor)?.arcs : [];
  if (!lead) return [];
  const home = lead.length ? graph.tail(lead[0]) : sets[0][0];
  const from = lead.length ? graph.head[lead.at(-1)] : home;
  const spare = goal - lengthOf(graph, lead);

  const go = (a, b, legs) => {
    const arcs = legs.flat();
    return solve(graph, [[a], [b]], arcs.length ? avoidUsed(graph, arcs, factor) : factor, penalty, minFactor)?.arcs;
  };
  const straightHome = lead.length ? go(from, home, [lead]) : null;
  if (lead.length && (!straightHome || lengthOf(graph, straightHome) > spare * 1.1)) {
    if (!straightHome) return [];
    const r = finish(graph, [...lead, ...straightHome]);
    notes.push(`Running through those stops takes at least ${(r.distance / 1609.344).toFixed(1)} mi (${(r.distance / 1000).toFixed(1)} km), so that is what this loop is.`);
    return [Object.assign(r, { id: 'flattest', recommended: true })];
  }

  const out = explore(graph, from, factor, penalty, spare * 0.75);
  const back = from === home ? out : explore(graph, home, factor, penalty, spare * 0.75);
  const east = Math.cos(graph.lat[from] * Math.PI / 180);
  const sector = (n) => Math.floor(((Math.atan2(graph.lat[n] - graph.lat[from], (graph.lng[n] - graph.lng[from]) * east) / (2 * Math.PI) + 1) % 1) * SECTORS);

  const seen = new Map();
  /** In each direction, the easiest place whose estimated round trip is about `size` meters. */
  const farPoints = (size, share) => {
    const key = `${share}:${Math.round(size)}`;
    if (!seen.has(key)) seen.set(key, findFarPoints(size, share));
    return seen.get(key);
  };
  const findFarPoints = (size, share) => {
    const best = new Array(SECTORS).fill(null);
    for (const n of out.nodes) {
      const est = share === 1 ? out.run[n] + back.run[n] * 1.08 : out.run[n];
      const want = share === 1 ? size : size * share;
      if (!(Math.abs(est / want - 1) < 0.07)) continue;
      const score = out.climb[n] + back.climb[n] + (Math.abs(est - want) / want) * 20;
      const s = sector(n);
      if (!best[s] || score < best[s].score) best[s] = { n, score };
    }
    return best;
  };
  const pathTo = (n) => {
    const arcs = [];
    for (let arc = out.via[n]; arc !== -1; arc = out.via[n]) { arcs.push(arc); n = graph.tail(arc); }
    return arcs.reverse();
  };

  const shapes = [];
  for (let s = 0; s < SECTORS; s++) {
    shapes.push((size) => { // out to one far point and home another way
      const a = farPoints(size, 1)[s];
      if (!a) return null;
      const first = pathTo(a.n), last = go(a.n, home, [lead, first]);
      return last && join([lead, first, last], [false, true]);
    });
    for (const turn of [2, 3]) shapes.push((size) => { // a triangle through two of them
      const p = farPoints(size, 0.31), a = p[s], b = p[(s + turn) % SECTORS];
      if (!a || !b) return null;
      const first = pathTo(a.n), across = go(a.n, b.n, [lead, first]);
      const last = across && go(b.n, home, [lead, first, across]);
      return last && join([lead, first, across, last], [false, true, true]);
    });
  }

  const found = [];
  for (const shape of shapes) {
    let size = spare, best = null;
    for (let i = 0; i < 4; i++) {
      const arcs = shape(size);
      if (!arcs?.length) break;
      const length = lengthOf(graph, arcs), off = Math.abs(length / goal - 1);
      if (!best || off < best.off) best = { arcs, off, length };
      if (off <= CLOSE_ENOUGH) break;
      size *= Math.max(0.6, Math.min(1.5, (spare - (length - goal)) / spare));
    }
    if (!best || best.off > 0.12) continue;
    best.repeated = repeated(graph, best.arcs);
    // Meters of climbing matter most; running the same street twice and missing the length count too.
    best.score = hillOf(graph, best.arcs) * 12 + best.repeated * 0.6 + best.off * goal;
    best.cells = markUsed(graph, best.arcs);
    found.push(best);
  }
  found.sort((a, b) => a.score - b.score);

  const chosen = [];
  for (const loop of found) {
    const same = chosen.some((c) => { let n = 0; for (const x of loop.cells) if (c.cells.has(x)) n++; return n / Math.min(loop.cells.size, c.cells.size) > 0.65; });
    if (!same) chosen.push(loop);
    if (chosen.length === (o.climbPenalty === null ? o.maxRoutes : 1)) break;
  }
  const routes = chosen.map((loop) => finish(graph, loop.arcs));
  const flattest = routes.reduce((a, b) => (b.gain < a.gain ? b : a), routes[0]);
  routes.forEach((r, i) => { r.recommended = i === 0; r.id = r === flattest ? 'flattest' : `loop-${i + 1}`; });
  return routes;
}

/** Meters run on a street this route has already used. */
function repeated(graph, arcs) {
  const used = new Set(), recent = [];
  let sum = 0;
  for (const arc of arcs) {
    if (wasUsed(graph, arc >> 1, used)) sum += graph.length[arc >> 1];
    recent.push(arc); // wait a few blocks, so a corner doesn't count as repeating itself
    if (recent.length > 6) markUsed(graph, [recent.shift()], used);
  }
  return sum;
}

const finish = (graph, arcs) => ({ ...describe(graph, arcs), repeated: Math.round(repeated(graph, arcs)) });
