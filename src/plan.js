import { KIND } from './format.js';
import { distance } from './geo.js';
import { describe } from './describe.js';
import { planLoops, avoidUsed } from './loops.js';
import { minimumFactor, solve } from './search.js';

/** Meters of detour worth taking to avoid one meter of climbing, from "ignore hills" to "anything but hills". */
const LADDER = [0, 3, 6, 10, 16, 25, 40, 65, 110];

const DEFAULTS = {
  loop: false, distance: null, stairs: 'avoid', trails: 'allow', avoid: [],
  maxDetour: 2, maxRoutes: 4, climbPenalty: null, bypasses: true,
};

export class RouteError extends Error {}

export function check(options) {
  if (!options || typeof options !== 'object') throw new RouteError('Give route options with stops.');
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  const bad = (m) => { throw new RouteError(m); };
  const place = (p, what) => {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) bad(`${what} needs a numeric lat and lng.`);
    if (p.radius !== undefined && !(p.radius >= 0 && p.radius <= 5000)) bad(`${what}: radius must be 0 to 5000 meters.`);
  };
  if (!Array.isArray(o.stops)) bad('stops must be a list of { lat, lng } points.');
  if (o.distance !== null && !(o.distance >= 800 && o.distance <= 50000)) bad('distance must be 800 to 50000 meters.');
  if (o.stops.length < 2 && !(o.distance && o.stops.length)) bad('Give at least two stops, or one stop and a distance.');
  if (o.stops.length > 25) bad('Give at most 25 stops.');
  o.stops.forEach((p, i) => place(p, `Stop ${i + 1}`));
  if (!Array.isArray(o.avoid) || o.avoid.length > 50) bad('avoid must be a list of at most 50 { lat, lng, radius } areas.');
  o.avoid.forEach((p, i) => place(p, `Avoid area ${i + 1}`));
  for (const k of ['stairs', 'trails']) if (!['avoid', 'allow'].includes(o[k])) bad(`${k} must be "avoid" or "allow".`);
  if (!(o.maxDetour >= 1)) bad('maxDetour must be 1 or more.');
  if (!(Number.isInteger(o.maxRoutes) && o.maxRoutes >= 1 && o.maxRoutes <= 9)) bad('maxRoutes must be 1 to 9.');
  if (o.climbPenalty !== null && !(o.climbPenalty >= 0 && o.climbPenalty <= 1000)) bad('climbPenalty must be 0 to 1000.');
  return o;
}

/** How much longer each edge feels than it is, before hills. Applied to distance only. */
function terrain(graph, o) {
  const byKind = [];
  byKind[KIND.street] = 1; byKind[KIND.busy] = 1.08; byKind[KIND.path] = 1;
  byKind[KIND.sidewalk] = 1.08; // mapped beside the street; prefer the street's own line and name
  byKind[KIND.alley] = 1.2;
  byKind[KIND.trail] = o.trails === 'avoid' ? 6 : 1.05;
  byKind[KIND.stairs] = o.stairs === 'avoid' ? 25 : 1.3;
  const factor = new Float32Array(graph.edgeCount);
  for (let e = 0; e < factor.length; e++) {
    factor[e] = byKind[graph.kind[e]];
    if (o.avoid.length) {
      const [lat, lng] = graph.middle(e);
      if (o.avoid.some((a) => distance(lat, lng, a.lat, a.lng) <= (a.radius ?? 100))) factor[e] *= 30;
    }
  }
  return factor;
}

/** One route. For a loop, the last leg is steered away from streets already used. */
function find(graph, stops, factor, climbPenalty, loop, minFactor) {
  const out = solve(graph, stops, factor, climbPenalty, minFactor);
  if (!loop) return out?.arcs ?? null;
  if (!out) return null;
  const fresh = avoidUsed(graph, out.arcs, factor);
  const last = out.arcs.length ? graph.head[out.arcs.at(-1)] : stops[0][0];
  const first = out.arcs.length ? graph.tail(out.arcs[0]) : stops[0][0];
  const home = solve(graph, [[last], [first]], fresh, climbPenalty, minFactor);
  return home && [...out.arcs, ...home.arcs];
}

/** One number for how hilly a route is: gain, plus extra for steep ground. */
const hilliness = (r) => r.gain + r.steepDistance * 0.05;

/** Keep routes where no other route is both shorter and less hilly, and drop near twins. */
function frontier(routes) {
  const kept = [];
  let best = Infinity;
  for (const r of routes.sort((a, b) => a.distance - b.distance || hilliness(a) - hilliness(b))) {
    const saved = best - hilliness(r);
    if (kept.length && saved < Math.max(3, best * 0.04)) continue;
    kept.push(r); best = hilliness(r);
  }
  return kept;
}

/**
 * The route we'd suggest: shortest once each meter of climbing counts as 12 m of running.
 * That is a bit more than climbing costs in energy (about 8), since you came here to avoid it.
 */
const recommend = (routes) => routes.reduce((a, b) => (b.distance + 12 * hilliness(b) < a.distance + 12 * hilliness(a) ? b : a));

/** Choose up to `max` that differ the most: both ends, the suggestion, then whatever fills the biggest gap. */
function pick(routes, max) {
  const best = recommend(routes);
  if (routes.length <= max) return routes;
  const a = routes[0], z = routes.at(-1), chosen = new Set([best]);
  const at = (r) => [(r.distance - a.distance) / (z.distance - a.distance || 1), (hilliness(a) - hilliness(r)) / (hilliness(a) - hilliness(z) || 1)];
  for (const r of [z, a]) if (chosen.size < max) chosen.add(r);
  while (chosen.size < max) {
    const gap = (r) => Math.min(...[...chosen].map((c) => Math.hypot(at(r)[0] - at(c)[0], at(r)[1] - at(c)[1])));
    chosen.add(routes.filter((r) => !chosen.has(r)).reduce((x, y) => (gap(y) > gap(x) ? y : x)));
  }
  return routes.filter((r) => chosen.has(r));
}

/** For each big climb: what would it take to go around it? */
function addBypasses(graph, route, arcs, search) {
  const biggest = [...route.climbs].sort((a, b) => b.gain - a.gain).slice(0, 4).filter((c) => c.gain >= 10);
  for (const climb of biggest) {
    const blocked = new Set();
    let at = 0;
    for (const arc of arcs) {
      const mid = at + graph.length[arc >> 1] / 2;
      if (mid >= climb.start && mid <= climb.end) blocked.add(arc >> 1);
      at += graph.length[arc >> 1];
    }
    let best = null;
    for (const penalty of new Set([route.climbPenalty, 10, 30, 80])) {
      if (penalty < route.climbPenalty) continue;
      const other = search(penalty, blocked);
      if (!other) continue;
      const r = describe(graph, other), saved = route.gain - r.gain;
      if (saved < Math.max(5, climb.gain * 0.3) || hilliness(r) >= hilliness(route) || r.stairs > route.stairs + 20) continue;
      best = { r, saved }; // penalties rise, so the first that helps is the smallest detour
      break;
    }
    climb.bypass = best && {
      extraDistance: best.r.distance - route.distance,
      gainSaved: Math.round(best.saved * 10) / 10,
      route: best.r,
    };
  }
}

/**
 * Plan a run.
 *
 * @param {object} options
 * @param {{lat:number,lng:number,radius?:number}[]} options.stops in running order. A stop with a
 *   radius (meters) is an area: the route passes through it wherever is easiest.
 * @param {boolean} [options.loop] finish back at the start, on different streets where possible
 * @param {number|null} [options.distance] meters. Plans loops of about this length that start and
 *   finish at the first stop and pass through any others. One stop is enough.
 * @param {{lat:number,lng:number,radius?:number}[]} [options.avoid] areas to stay out of
 * @param {'avoid'|'allow'} [options.stairs]
 * @param {'avoid'|'allow'} [options.trails] unpaved paths
 * @param {number} [options.maxDetour] longest route to offer, as a multiple of the shortest
 * @param {number} [options.maxRoutes]
 * @param {number|null} [options.climbPenalty] set this to get exactly one route, at that tradeoff:
 *   the meters of detour worth taking to avoid one meter of climbing
 * @param {boolean} [options.bypasses] work out what skipping each big climb would cost
 */
export function plan(graph, options) {
  const o = check(options);
  graph.reset();
  try {
    const notes = [];
    const stops = o.stops.map((s, i) => {
      if (s.radius) {
        const nodes = graph.nodesWithin(s.lat, s.lng, s.radius);
        if (nodes.length) return { nodes, place: { lat: s.lat, lng: s.lng, radius: s.radius } };
      }
      const hit = graph.addStop(s.lat, s.lng, 400);
      if (!hit) throw new RouteError(`Stop ${i + 1} isn't near a street or path in the ${graph.meta.name} map.`);
      if (hit.meters > 75) notes.push(`Stop ${i + 1} was moved ${Math.round(hit.meters)} m to the nearest street or path.`);
      return { nodes: [hit.node], place: { lat: graph.lat[hit.node], lng: graph.lng[hit.node], street: graph.meta.names[graph.name[hit.edge]] || null, moved: Math.round(hit.meters) } };
    });
    const sets = stops.map((s) => s.nodes);
    const factor = terrain(graph, o);
    const answer = (routes) => ({ region: graph.meta.name, stops: stops.map((s) => s.place), routes, notes, attribution: graph.meta.attribution });
    if (o.distance) {
      const routes = planLoops(graph, sets, factor, o, notes);
      if (!routes.length) throw new RouteError('No loop starts there. Try a spot on a through street.');
      return answer(routes);
    }
    const baseMin = minimumFactor(factor);
    const search = (penalty, blocked) => {
      const f = blocked ? factor.slice() : factor;
      if (blocked) for (const e of blocked) f[e] *= 30;
      return find(graph, sets, f, penalty, o.loop, baseMin);
    };

    const seen = new Map(), found = [];
    for (const penalty of o.climbPenalty === null ? LADDER : new Set([0, o.climbPenalty])) {
      const arcs = search(penalty);
      if (!arcs) throw new RouteError('Those stops are not connected by runnable streets.');
      if (!arcs.length) throw new RouteError('Those stops are all in the same place.');
      const id = arcs.join();
      if (seen.has(id)) { seen.get(id).climbPenalty = penalty; continue; }
      const route = { ...describe(graph, arcs), climbPenalty: penalty };
      seen.set(id, route); found.push({ route, arcs });
    }
    const arcsOf = new Map(found.map((f) => [f.route, f.arcs]));
    const all = found.map((f) => f.route);
    const base = all[0]; // penalty 0: the direct route

    let routes;
    if (o.climbPenalty !== null) routes = [all.find((r) => r.climbPenalty === o.climbPenalty)];
    else {
      const front = frontier(all.filter((r) => r.distance <= base.distance * o.maxDetour));
      routes = pick(front, o.maxRoutes);
      const best = recommend(front), direct = front[0], flattest = front.at(-1);
      let n = 0;
      for (const r of routes) {
        r.recommended = r === best;
        r.id = front.length === 1 ? 'best' : r === direct ? 'direct' : r === flattest ? 'flattest' : r === best ? 'balanced' : `option-${++n}`;
      }
    }
    for (const r of routes) {
      r.id ??= 'custom';
      r.vsDirect = { distance: r.distance - base.distance, gain: Math.round((r.gain - base.gain) * 10) / 10 };
      if (o.bypasses) addBypasses(graph, r, arcsOf.get(r), search);
      if (o.stairs === 'avoid' && r.stairs > 10) notes.push(`The ${r.id} route still has ${r.stairs} m of stairs.`);
    }
    return answer(routes);
  } finally {
    graph.reset();
  }
}
