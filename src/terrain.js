// Mapzen Terrain Tiles, in Terrarium format. All coordinates here use Web Mercator.
export const TERRAIN_CREDIT = 'Elevation: Mapzen Terrain Tiles (https://github.com/tilezen/joerd/blob/master/docs/attribution.md).';
const SIZE = 256;
const tileX = (lng) => (lng + 180) / 360;
const tileY = (lat) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;

// Include half a pixel on every side so bilinear samples straddling tile seams are complete.
function coverage([south, west, north, east]) {
  if (![south, west, north, east].every(Number.isFinite) || south >= north || west >= east ||
      south < -85.05112878 || north > 85.05112878 || west < -180 || east > 180) {
    throw new Error('Invalid elevation bounds. Choose a local area within the map.');
  }
  for (let z = 14; z >= 12; z--) {
    const n = 2 ** z, pad = 0.5 / SIZE;
    const tile = (t) => Math.max(0, Math.min(n - 1, Math.floor(t)));
    const left = tile(tileX(west) * n - pad), top = tile(tileY(north) * n - pad);
    const cols = tile(tileX(east) * n + pad) - left + 1, rows = tile(tileY(south) * n + pad) - top + 1;
    if (cols * rows <= 40) return { z, left, top, cols, rows };
  }
  throw new Error('Too many elevation tiles. Choose a smaller area.');
}

/** Returns a local height sampler in meters for [south, west, north, east]. */
export async function loadTerrain(bounds, { fetch = globalThis.fetch, signal } = {}) {
  const { z, left, top, cols, rows } = coverage(bounds);
  const width = cols * SIZE, height = rows * SIZE, world = SIZE * 2 ** z;
  const heights = new Float32Array(width * height);
  let next = 0;
  async function worker() {
    while (next < cols * rows) {
      signal?.throwIfAborted();
      const i = next++, col = i % cols, row = Math.floor(i / cols);
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${left + col}/${top + row}.png`;
      // A separate timeout per tile also avoids stacking fetch listeners on the parent signal.
      const timeout = AbortSignal.timeout(30000);
      const request = signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
      const response = await fetch(url, { signal: request });
      if (!response.ok) throw new Error(`Could not load elevation (HTTP ${response.status}).`);
      const pixels = await decode(await response.arrayBuffer());
      for (let y = 0; y < SIZE; y++) {
        let pos = (row * SIZE + y) * width + col * SIZE;
        let k = y * (3 * SIZE + 1) + 1;
        for (let x = 0; x < SIZE; x++, k += 3) {
          heights[pos++] = pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768;
        }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(cols * rows, 4) }, worker));
  } finally {
    next = cols * rows; // Stop scheduling work if a tile failed.
  }
  signal?.throwIfAborted();

  return (lat, lng) => {
    // Pixel centers are offset half a sample. Clamp way ends outside the downloaded area.
    const x = Math.min(width - 1, Math.max(0, tileX(lng) * world - left * SIZE - 0.5));
    const y = Math.min(height - 1, Math.max(0, tileY(lat) * world - top * SIZE - 0.5));
    const x0 = Math.min(width - 2, Math.floor(x)), y0 = Math.min(height - 2, Math.floor(y));
    const fx = x - x0, fy = y - y0, i = y0 * width + x0;
    return (heights[i] * (1 - fx) + heights[i + 1] * fx) * (1 - fy)
      + (heights[i + width] * (1 - fx) + heights[i + width + 1] * fx) * fy;
  };
}

// The S3 tiles are non-interlaced, 8-bit RGB PNGs. Read the original channel values
// in Node and workers alike, without canvas color management altering the heights.
async function decode(buffer) {
  const data = new DataView(buffer);
  const invalid = () => { throw new Error('Invalid or unsupported elevation tile.'); };
  if (buffer.byteLength < 45 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
      data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452 || data.getUint32(16) !== SIZE ||
      data.getUint32(20) !== SIZE || data.getUint32(24) !== 0x08020000 || data.getUint8(28) !== 0) invalid();
  const chunks = [];
  let pos = 33; // after IHDR
  while (pos + 12 <= buffer.byteLength) {
    const length = data.getUint32(pos), type = data.getUint32(pos + 4);
    if (pos + 12 + length > buffer.byteLength) invalid();
    if (type === 0x49454e44) break; // IEND
    if (type === 0x49444154) chunks.push(new Uint8Array(buffer, pos + 8, length)); // IDAT
    pos += length + 12;
  }
  if (!chunks.length || pos + 12 !== buffer.byteLength) invalid();
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const stride = SIZE * 3 + 1;
  if (bytes.length !== stride * SIZE) invalid();
  for (let row = 0; row < bytes.length; row += stride) {
    const filter = bytes[row];
    if (filter > 4) invalid();
    if (filter === 0) continue;
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + 3 ? bytes[i - 3] : 0, up = row ? bytes[i - stride] : 0;
      if (filter === 1) bytes[i] += left;
      if (filter === 2) bytes[i] += up;
      if (filter === 3) bytes[i] += (left + up) >> 1;
      if (filter === 4) bytes[i] += paeth(left, up, row && i > row + 3 ? bytes[i - stride - 3] : 0);
    }
  }
  return bytes;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}
