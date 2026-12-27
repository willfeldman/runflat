// Shortest path over the graph, where each arc costs
//   length x terrain factor + climbPenalty x hill cost.

/** Binary min-heap of [cost, node] on flat arrays. */
class Heap {
  constructor() { this.cost = []; this.node = []; }
  get size() { return this.node.length; }
  push(cost, node) {
    let i = this.node.length;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cost[p] <= cost) break;
      this.cost[i] = this.cost[p]; this.node[i] = this.node[p]; i = p;
    }
    this.cost[i] = cost; this.node[i] = node;
  }
  pop() {
    const cost = this.cost[0], node = this.node[0];
    const c = this.cost.pop(), n = this.node.pop(), size = this.node.length;
    if (size) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= size) break;
        if (k + 1 < size && this.cost[k + 1] < this.cost[k]) k++;
        if (this.cost[k] >= c) break;
        this.cost[i] = this.cost[k]; this.node[i] = this.node[k]; i = k;
      }
      this.cost[i] = c; this.node[i] = n;
    }
    return [cost, node];
  }
}

/**
 * Cheapest way from any seed to every target.
 * @param seeds   Map of node -> cost already spent getting there
 * @param targets nodes to reach
 * @returns { costs: Map(target -> total cost), via: arc used to enter each node (-1 at a seed) }
 */
function spread(graph, seeds, targets, factor, climbPenalty, minFactor) {
  const { first, next, head, hill, length } = graph;
  const best = new Float64Array(graph.nodeCount).fill(Infinity);
  const via = new Int32Array(graph.nodeCount).fill(-1);
  // A* for a single destination. Even the cheapest street can't beat a straight
  // line at the map's smallest longitude scale. Round down for Float32 lengths.
  // For an area, use Dijkstra so all entry points carry their cost into the next leg.
  const target = targets[0], scale = targets.length === 1 ? 111194 * minFactor : 0;
  const remaining = (n) => {
    if (!scale) return 0;
    const x = (graph.lng[n] - graph.lng[target]) * graph.longitudeScale, y = graph.lat[n] - graph.lat[target];
    return Math.sqrt(x * x + y * y) * scale;
  };
  const waiting = new Set(targets), costs = new Map(), heap = new Heap();
  for (const [node, cost] of seeds) { best[node] = cost; heap.push(cost + remaining(node), node); }
  while (heap.size && waiting.size) {
    const [priority, node] = heap.pop(), cost = best[node];
    if (priority > cost + remaining(node)) continue;
    if (waiting.delete(node)) costs.set(node, cost);
    for (let arc = first[node]; arc !== -1; arc = next[arc]) {
      const e = arc >> 1, to = head[arc];
      const total = cost + length[e] * factor[e] + climbPenalty * hill[arc];
      if (total < best[to]) { best[to] = total; via[to] = arc; heap.push(total + remaining(to), to); }
    }
  }
  return { costs, via };
}

/** Lower bound on cost per meter, across all types of terrain. */
export function minimumFactor(factor) {
  let min = factor[0] ?? 0;
  for (let e = 1; e < factor.length; e++) min = Math.min(min, factor[e]);
  return min;
}

/**
 * Best path through a sequence of stops, each a set of acceptable nodes. An area stop has
 * many, and costs carry through all of them, so the result is optimal across the whole route
 * and not just leg by leg.
 * @returns { arcs, cost, legEnds } or null when the stops aren't connected
 */
export function solve(graph, stops, factor, climbPenalty, minFactor = minimumFactor(factor)) {
  let costs = new Map(stops[0].map((n) => [n, 0]));
  const legs = [];
  for (const targets of stops.slice(1)) {
    const leg = spread(graph, costs, targets, factor, climbPenalty, minFactor);
    if (!leg.costs.size) return null;
    legs.push(leg.via);
    costs = leg.costs;
  }
  let [node, cost] = [...costs].reduce((a, b) => (b[1] < a[1] ? b : a));
  const arcs = [], legEnds = [];
  for (let i = legs.length - 1; i >= 0; i--) {
    legEnds.unshift(arcs.length);
    for (let arc = legs[i][node]; arc !== -1; arc = legs[i][node]) { arcs.push(arc); node = graph.tail(arc); }
  }
  arcs.reverse();
  return { arcs, cost, legEnds: legEnds.map((n) => arcs.length - n) };
}

/**
 * Everywhere you can get to within `reach` meters of running, the easy way.
 * @returns per node: length run, hill cost collected, and the arc used to arrive
 */
export function explore(graph, start, factor, climbPenalty, reach) {
  const { first, next, head, hill, length } = graph;
  const best = new Float64Array(graph.nodeCount).fill(Infinity);
  const via = new Int32Array(graph.nodeCount).fill(-1);
  const run = new Float32Array(graph.nodeCount).fill(Infinity), climb = new Float32Array(graph.nodeCount);
  const heap = new Heap(), nodes = [];
  best[start] = 0; run[start] = 0; heap.push(0, start);
  while (heap.size) {
    const [cost, node] = heap.pop();
    if (cost > best[node]) continue;
    nodes.push(node);
    for (let arc = first[node]; arc !== -1; arc = next[arc]) {
      const e = arc >> 1, to = head[arc], far = run[node] + length[e];
      const total = cost + length[e] * factor[e] + climbPenalty * hill[arc];
      if (far > reach || total >= best[to]) continue;
      best[to] = total; via[to] = arc; run[to] = far; climb[to] = climb[node] + hill[arc]; heap.push(total, to);
    }
  }
  return { nodes, run, climb, via };
}
