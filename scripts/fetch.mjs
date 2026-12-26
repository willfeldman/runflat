// Downloads the raw inputs into .cache/: OpenStreetMap ways and USGS 3DEP elevation.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { region as r } from './region.mjs';

const CACHE = new URL('../.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });
const headers = { 'User-Agent': 'runflat-build/1.0' };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function retry(label, fn, tries = 20) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (err) {
      if (i === tries) throw new Error(`${label}: ${err.message}`);
      await sleep(Math.min(8000, 1500 * i));
    }
  }
}

async function fetchStreets() {
  const file = new URL('osm.json', CACHE);
  if (existsSync(file)) return;
  const query = `[out:json][timeout:180];way["highway"](${r.south},${r.west},${r.north},${r.east});out body geom;`;
  const text = await retry('OpenStreetMap', async () => {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', headers, body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    if (JSON.parse(body).remark) throw new Error('incomplete response');
    return body;
  });
  writeFileSync(file, text);
  console.log('streets: done');
}

async function fetchTile(col, row) {
  const file = new URL(`dem-${col}-${row}.f32`, CACHE);
  if (existsSync(file)) return;
  const { cols, rows, tileWidth: w, tileHeight: h } = r.grid;
  const dx = (r.east - r.west) / cols, dy = (r.north - r.south) / rows;
  const west = r.west + col * dx, north = r.north - row * dy; // row 0 is the north edge
  const params = new URLSearchParams({
    bbox: [west, north - dy, west + dx, north].join(','), bboxSR: '4326', imageSR: '4326',
    size: `${w},${h}`, format: 'bsq', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation', f: 'image',
  });
  const url = `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?${params}`;
  const buf = await retry(`elevation ${col},${row}`, async () => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const b = Buffer.from(await res.arrayBuffer());
    if (b.length < w * h * 4) throw new Error(`short response (${b.length} bytes)`);
    return b.subarray(0, w * h * 4); // a validity mask follows the samples
  });
  writeFileSync(file, buf);
  console.log(`elevation: tile ${col},${row}`);
}

{
  const { cols, rows, tileWidth, tileHeight } = r.grid;
  const px = (r.east - r.west) / (cols * tileWidth), py = (r.north - r.south) / (rows * tileHeight);
  if (Math.abs(px / py - 1) > 1e-6) throw new Error(`Elevation pixels must be square: ${px} x ${py} degrees.`);
}

const tiles = [];
for (let row = 0; row < r.grid.rows; row++) for (let col = 0; col < r.grid.cols; col++) tiles.push([col, row]);
const worker = async () => { while (tiles.length) await fetchTile(...tiles.shift()); };
await Promise.all([fetchStreets(), ...Array.from({ length: 4 }, worker)]);
