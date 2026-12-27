// Turns the raw downloads in .cache/ into one compact graph file in data/.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildGraph } from '../src/build.js';
import { open } from '../src/format.js';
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

const meta = {
  name: r.name, center: r.center, bounds: [r.south, r.west, r.north, r.east],
  built: osm.osm3s.timestamp_osm_base.slice(0, 10),
  attribution: 'Streets © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP.',
};
// The original SF map keeps whole ways crossing the boundary. Its DEM clamps at the edges.
const graph = buildGraph(osm, ground, meta, { clip: false });
const file = gzipSync(graph, { level: 9 });
writeFileSync(new URL(`../data/${r.file}`, import.meta.url), file);
const { nodeCount, edgeCount, names } = open(graph).header;
console.log(`${nodeCount} nodes, ${edgeCount} edges, ${names.length} names, ${(file.length / 1e6).toFixed(2)} MB`);
