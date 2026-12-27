import { RouteError } from './plan.js';
import { buildGraph } from './build.js';
import { loadTerrain, TERRAIN_CREDIT } from './terrain.js';

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const KM_PER_DEGREE = 111.2;

function validate(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) {
    throw new RouteError('Give four bounds in degrees: south, west, north, east.');
  }
  const [s, w, n, e] = bounds;
  if (!(s < n && w < e) || s < -85 || n > 85 || w < -180 || e > 180) {
    throw new RouteError('Choose one area between 85° S and 85° N that does not cross the date line.');
  }
  const width = (e - w) * KM_PER_DEGREE * Math.cos((s + n) * Math.PI / 360);
  const height = (n - s) * KM_PER_DEGREE;
  if (width > 16 || height > 16 || width * height > 120) {
    throw new RouteError('Choose closer stops or a shorter loop. One download covers up to 120 km², at most 16 km per side.');
  }
}

/** Round outwards to a grid. Never send the exact stops or the planned route to a map service. */
export function localBounds({ stops, distance }) {
  const lats = stops.map(p => p.lat), lngs = stops.map(p => p.lng);
  const mid = (Math.min(...lats) + Math.max(...lats)) / 2;
  const scale = Math.max(0.08, Math.cos(mid * Math.PI / 180));
  const padding = Math.max(1.6, (distance ?? 0) / 5000, ...stops.map(p => (p.radius ?? 0) / 1000 + 0.5));
  const grid = (v, sign, k) => {
    const step = Math.round(1 / k) / 100;
    const outward = Math.ceil((sign * v + padding / (KM_PER_DEGREE * k)) / step);
    return Number((sign * step * outward).toFixed(2));
  };
  const bounds = [grid(Math.min(...lats), -1, 1), grid(Math.min(...lngs), -1, scale),
    grid(Math.max(...lats), 1, 1), grid(Math.max(...lngs), 1, scale)];
  validate(bounds);
  return bounds;
}

async function streets(bounds, endpoint, fetch, signal) {
  const data = `[out:json][timeout:60];way["highway"](${bounds.join(',')});out body geom;`;
  const response = await fetch(endpoint, {
    method: 'POST', body: new URLSearchParams({ data }), signal,
    headers: typeof process !== 'undefined' && process.versions?.node ? { 'User-Agent': 'Runflat/1.0 (https://github.com/willfeldman/runflat-sf)' } : {},
  });
  if (!response.ok) throw new Error(`Could not load streets (HTTP ${response.status}). Try again later.`);
  const osm = await response.json();
  if (osm?.remark || !Array.isArray(osm?.elements)) throw new Error('Incomplete street map. Try a smaller area or try again later.');
  if (!osm.elements.length) throw new RouteError('No streets found. Choose a point closer to a town or path.');
  return osm;
}

/** Create a portable, uncompressed Runflat graph using OSM ways and Terrain Tiles. */
export async function downloadMap(bounds, { name = 'Local area', fetch = globalThis.fetch, overpass = OVERPASS, signal } = {}) {
  validate(bounds);
  const [s, w, n, e] = bounds;
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Map download timed out. Try a smaller area.')), 90000);
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const osm = await streets(bounds, overpass, fetch, controller.signal);
    const sample = await loadTerrain(bounds, { fetch, signal: controller.signal });
    // Smooth short spikes in the terrain surface (trees, buildings) before splitting
    // roads into blocks. All adjoining edges then agree on each junction's height.
    const dy = 0.00014, dx = dy / Math.cos((s + n) * Math.PI / 360);
    const ground = (lat, lng) => (
      4 * sample(lat, lng)
      + 2 * (sample(lat - dy, lng) + sample(lat + dy, lng) + sample(lat, lng - dx) + sample(lat, lng + dx))
      + sample(lat - dy, lng - dx) + sample(lat - dy, lng + dx)
      + sample(lat + dy, lng - dx) + sample(lat + dy, lng + dx)
    ) / 16;
    controller.signal.throwIfAborted();
    return buildGraph(osm, ground, {
      name, bounds, center: [(s + n) / 2, (w + e) / 2],
      built: (osm.osm3s?.timestamp_osm_base ?? new Date().toISOString()).slice(0, 10),
      attribution: `Streets © OpenStreetMap contributors (ODbL). ${TERRAIN_CREDIT}`,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    controller.abort();
  }
}
