import { Graph } from './graph.js';
import { plan } from './plan.js';

export { toGPX } from './gpx.js';
export { RouteError } from './plan.js';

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
