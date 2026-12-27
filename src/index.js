import { Graph } from './graph.js';
import { check, plan, RouteError } from './plan.js';
import { regions } from './regions.js';
import { downloadMap, localBounds } from './download.js';

export { toGPX } from './gpx.js';
export { RouteError, regions, downloadMap };

const SF = new URL('../data/sf.graph.gz', import.meta.url);

/**
 * Loads a map and returns a planner. Works in browsers, workers, Node, Bun and Deno.
 * @param {URL|string|Uint8Array} [source] a graph file; defaults to San Francisco
 */
export async function load(source = SF) {
  const bytes = source instanceof Uint8Array ? source : await read(new URL(source, import.meta.url));
  const graph = new Graph(bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes) : bytes);
  const { name, bounds, center, built, attribution } = graph.meta;
  return { region: { name, bounds, center, built, attribution }, plan: (options) => plan(graph, options) };
}

async function read(url) {
  if (url.protocol === 'file:') return new Uint8Array(await (await import('node:fs/promises')).readFile(url));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load the map (HTTP ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const covers = ([s, w, n, e], stops) =>
  stops.every(({ lat, lng }) => lat >= s && lat <= n && lng >= w && lng <= e);

// Keep one bundled graph and one downloaded graph. Reuse in-flight downloads, but
// never serve a dynamic map to callers that requested bundled-only coverage.
let bundled, local;

/** Return the planner for a route. Only fetch third-party data when explicitly enabled. */
export async function loadFor(options, { online = false, signal } = {}) {
  signal?.throwIfAborted();
  const request = check(options);
  const region = regions.find(r => covers(r.bounds, request.stops));
  if (region) {
    if (bundled?.id !== region.id) {
      const url = new URL(`../data/${region.id}.graph.gz`, import.meta.url);
      const planner = load(url);
      bundled = { id: region.id, planner };
      planner.catch(() => { if (bundled?.planner === planner) bundled = null; });
    }
    const planner = await bundled.planner;
    signal?.throwIfAborted();
    return planner;
  }

  const bounds = localBounds(request);
  if (!online) {
    const error = new RouteError('Outside the included maps. Use --online to download a local map, or supply a graph with --graph.');
    error.code = 'MAP_REQUIRED';
    throw error;
  }
  const [s, w, n, e] = bounds;
  // Cancellable callers must not be able to abort another caller's in-flight build.
  if (local && (local.ready || local.signal === signal) &&
      covers(local.bounds, [{ lat: s, lng: w }, { lat: n, lng: e }])) return local.planner;
  const entry = { bounds, planner: downloadMap(bounds, { signal }).then(load), signal };
  local = entry;
  try {
    const planner = await entry.planner;
    signal?.throwIfAborted();
    entry.ready = true;
    entry.signal = undefined;
    return planner;
  } catch (error) {
    if (local === entry) local = null;
    throw error;
  }
}
