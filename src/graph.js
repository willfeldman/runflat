import { distance, project } from './geo.js';
import { KIND, open } from './format.js';

const SPARE_NODES = 64;   // room for the points a request adds mid-block
const SPARE_EDGES = 256;
const CELL = 0.002;       // ~200 m lookup grid
const CELL_METERS = distance(0, 0, CELL, 0);

/**
 * How hard a slope is, beyond plain climbing: 0 up to a 6% grade, then rising
 * steadily to 3 at 24%. A foot gained at 12% counts double.
 */
export const steepness = (grade) => Math.max(0, Math.min(3, (grade - 0.06) / 0.06));

/** Climb-equivalent meters for one stretch. Steep descents count a little: they hurt too. */
function hillCost(rise, length) {
  const grade = rise / Math.max(length, 1);
  return rise >= 0 ? rise * (1 + steepness(grade)) : -rise * 0.4 * steepness(-grade - 0.02);
}

/** The street network. Edges run both ways; edge `e` is walked forward as 2e and backward as 2e+1. */
export class Graph {
  constructor(buffer) {
    const { header, u, s } = open(buffer);
    this.meta = header;
    const N = header.nodeCount, E = header.edgeCount;
    this.nodeCount = N; this.edgeCount = E;
    this.lat = new Float64Array(N + SPARE_NODES);
    this.lng = new Float64Array(N + SPARE_NODES);
    this.ele = new Float32Array(N + SPARE_NODES);
    this.first = new Int32Array(N + SPARE_NODES).fill(-1); // linked list of arcs leaving each node
    this.next = new Int32Array(2 * (E + SPARE_EDGES)).fill(-1);
    this.head = new Int32Array(2 * (E + SPARE_EDGES));     // node each arc leads to
    this.hill = new Float32Array(2 * (E + SPARE_EDGES));   // hill cost of each arc
    this.length = new Float32Array(E + SPARE_EDGES);
    this.kind = new Uint8Array(E + SPARE_EDGES);
    this.name = new Uint16Array(E + SPARE_EDGES);
    this.lines = new Array(E + SPARE_EDGES);               // per edge: { shape, knots }

    let lat = 0, lng = 0, ele = 0, maxLatitude = 0;
    for (let i = 0; i < N; i++) {
      this.lat[i] = (lat += s()) / 1e6; this.lng[i] = (lng += s()) / 1e6; this.ele[i] = (ele += s()) / 10;
      maxLatitude = Math.max(maxLatitude, Math.abs(this.lat[i]));
    }
    let from = 0;
    for (let e = 0; e < E; e++) {
      from += s();
      const to = from + s(), kind = u(), name = u();
      const shape = [[this.lat[from], this.lng[from]]];
      let y = Math.round(shape[0][0] * 1e6), x = Math.round(shape[0][1] * 1e6);
      for (let n = u(); n > 0; n--) {
        shape.push([(y += s()) / 1e6, (x += s()) / 1e6]);
        maxLatitude = Math.max(maxLatitude, Math.abs(y / 1e6));
      }
      shape.push([this.lat[to], this.lng[to]]);
      const knots = [[0, this.ele[from]]];
      let at = 0, h = Math.round(this.ele[from] * 10);
      for (let n = u(); n > 0; n--) knots.push([(at += u()) / 255, (h += s()) / 10]);
      knots.push([1, this.ele[to]]);
      this.#setEdge(e, from, to, kind, name, shape, knots);
    }
    this.base = { nodes: N, edges: E };
    // A degree of longitude is shortest at the poleward edge of the map.
    this.longitudeScale = Math.cos(maxLatitude * Math.PI / 180);
    this.#buildIndex();
  }

  #setEdge(e, from, to, kind, name, shape, knots) {
    let length = 0;
    for (let i = 1; i < shape.length; i++) length += distance(...shape[i - 1], ...shape[i]);
    let up = 0, down = 0;
    for (let i = 1; i < knots.length; i++) {
      const rise = knots[i][1] - knots[i - 1][1], run = (knots[i][0] - knots[i - 1][0]) * length;
      up += hillCost(rise, run); down += hillCost(-rise, run);
    }
    this.length[e] = length; this.kind[e] = kind; this.name[e] = name;
    this.lines[e] = { shape, knots };
    this.hill[2 * e] = up; this.hill[2 * e + 1] = down;
    this.head[2 * e] = to; this.head[2 * e + 1] = from;
    this.next[2 * e] = this.first[from]; this.first[from] = 2 * e;
    this.next[2 * e + 1] = this.first[to]; this.first[to] = 2 * e + 1;
  }

  #buildIndex() {
    this.cells = new Map();
    this.minCol = Infinity; this.maxCol = -Infinity;
    for (let e = 0; e < this.edgeCount; e++) {
      const seen = new Set(), { shape } = this.lines[e];
      for (let i = 1; i < shape.length; i++) {
        const [a, b] = [shape[i - 1], shape[i]];
        const dx = (b[1] - a[1]) * this.longitudeScale, dy = b[0] - a[0];
        const n = Math.ceil(Math.max(Math.abs(dy), Math.abs(dx)) / (CELL / 2)) || 1;
        for (let k = 0; k <= n; k++) {
          const col = Math.floor((a[1] * this.longitudeScale + dx * k / n) / CELL);
          const row = Math.floor((a[0] + dy * k / n) / CELL);
          this.minCol = Math.min(this.minCol, col); this.maxCol = Math.max(this.maxCol, col);
          seen.add(row * 1e6 + col);
        }
      }
      for (const c of seen) { const list = this.cells.get(c); if (list) list.push(e); else this.cells.set(c, [e]); }
    }
  }

  /** Closest spot on the network: which edge, how far along it, and how far away. */
  nearest(lat, lng, maxMeters = 400) {
    let best = null;
    const checkCell = (row, col) => {
      for (const e of this.cells.get(row * 1e6 + col) ?? []) {
        const hit = this.#locate(e, lat, lng);
        if (hit.meters > maxMeters) continue;
        // Prefer real streets and paths over a sidewalk or staircase that is only just closer.
        const score = hit.meters + (this.kind[e] === KIND.sidewalk ? 10 : this.kind[e] === KIND.stairs ? 25 : 0);
        if (!best || score < best.score) best = { edge: e, score, ...hit };
      }
    };
    // Start with the stop's own cell to bound the search by the best match so far.
    const y = lat / CELL, x = lng * this.longitudeScale / CELL;
    const row0 = Math.floor(y), col0 = Math.floor(x);
    checkCell(row0, col0);
    // Samples are at most half a cell apart. Pad by a quarter cell to include
    // streets that cut across a corner. Clip to indexed columns even at a pole.
    const radius = Math.min(maxMeters, best?.score ?? Infinity) / CELL_METERS;
    const width = radius * this.longitudeScale / Math.cos(lat * Math.PI / 180) + 0.25;
    const left = Math.max(this.minCol, Math.floor(x - width)), right = Math.min(this.maxCol, Math.floor(x + width));
    for (let row = Math.floor(y - radius - 0.25); row <= Math.floor(y + radius + 0.25); row++) {
      for (let col = left; col <= right; col++) if (row !== row0 || col !== col0) checkCell(row, col);
    }
    return best;
  }

  #locate(e, lat, lng) {
    const { shape } = this.lines[e];
    let best = { meters: Infinity }, along = 0;
    for (let i = 1; i < shape.length; i++) {
      const [a, b] = [shape[i - 1], shape[i]], d = distance(...a, ...b);
      const p = project(lat, lng, ...a, ...b);
      if (p.meters < best.meters) best = { meters: p.meters, along: along + p.t * d };
      along += d;
    }
    return { meters: best.meters, t: Math.min(1, best.along / (along || 1)) };
  }

  /** Adds a temporary node partway along an edge, so a stop can sit mid-block. */
  addStop(lat, lng, maxMeters) {
    const hit = this.nearest(lat, lng, maxMeters);
    if (!hit) return null;
    // If an earlier stop already split this edge, continue in the piece that holds this point.
    let e = hit.edge;
    while (this.splits?.has(e)) {
      const [a, b] = this.splits.get(e);
      e = this.#locate(a, lat, lng).meters <= this.#locate(b, lat, lng).meters ? a : b;
    }
    const { t } = this.#locate(e, lat, lng);
    const from = this.head[2 * e + 1], to = this.head[2 * e], length = this.length[e];
    if (t * length < 3) return { node: from, meters: hit.meters, edge: e };
    if ((1 - t) * length < 3) return { node: to, meters: hit.meters, edge: e };

    const { shape, knots } = this.lines[e];
    let i = 1, along = 0, d;
    while (along + (d = distance(...shape[i - 1], ...shape[i])) < t * length && i < shape.length - 1) { along += d; i++; }
    const f = (t * length - along) / (d || 1);
    const mid = [0, 1].map((k) => shape[i - 1][k] + (shape[i][k] - shape[i - 1][k]) * f);
    let j = 1;
    while (knots[j][0] < t && j < knots.length - 1) j++;
    const h = knots[j - 1][1] + ((knots[j][1] - knots[j - 1][1]) * (t - knots[j - 1][0])) / (knots[j][0] - knots[j - 1][0] || 1);

    const node = this.nodeCount++;
    [this.lat[node], this.lng[node]] = mid; this.ele[node] = h; this.first[node] = -1;
    const a = this.edgeCount++, b = this.edgeCount++;
    this.#setEdge(a, from, node, this.kind[e], this.name[e], [...shape.slice(0, i), mid],
      [...knots.slice(0, j).map(([k, v]) => [k / t, v]), [1, h]]);
    this.#setEdge(b, node, to, this.kind[e], this.name[e], [mid, ...shape.slice(i)],
      [[0, h], ...knots.slice(j).map(([k, v]) => [(k - t) / (1 - t), v])]);
    (this.splits ??= new Map()).set(e, [a, b]);
    return { node, meters: hit.meters, edge: e };
  }

  /** Removes everything addStop() added. */
  reset() {
    for (let e = this.edgeCount - 1; e >= this.base.edges; e--) {
      // Arcs were pushed onto the front of each list, so undoing in reverse order restores it.
      this.first[this.head[2 * e]] = this.next[2 * e + 1];
      this.first[this.head[2 * e + 1]] = this.next[2 * e];
    }
    this.nodeCount = this.base.nodes; this.edgeCount = this.base.edges; this.splits = null;
  }

  nodesWithin(lat, lng, radius) {
    const out = [];
    for (let n = 0; n < this.nodeCount; n++) {
      if (Math.abs(this.lat[n] - lat) * 111000 <= radius && distance(lat, lng, this.lat[n], this.lng[n]) <= radius) out.push(n);
    }
    return out;
  }

  middle(e) { const { shape } = this.lines[e]; return shape.length === 2 ? [(shape[0][0] + shape[1][0]) / 2, (shape[0][1] + shape[1][1]) / 2] : shape[shape.length >> 1]; }
  tail(arc) { return this.head[arc ^ 1]; }
}
