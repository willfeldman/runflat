import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { loadFor, downloadMap, load } from '../src/index.js';
import { loadTerrain } from '../src/terrain.js';

// Solid-color Terrarium tiles. Each row uses a different PNG filter.
function tile(meters) {
  const channels = [(meters + 32768) >> 8, Math.floor(meters) & 255, (meters * 256) & 255];
  const stride = 1 + 256 * 3, pixels = Buffer.alloc(256 * stride);
  for (let y = 0; y < 256; y++) {
    const filter = y % 5;
    pixels[y * stride] = filter;
    if (filter === 0) pixels.fill(Buffer.from(channels), y * stride + 1, (y + 1) * stride);
    // Every pixel has the same neighbors except in the first column.
    if (filter === 1) pixels.set(channels, y * stride + 1);
    if (filter === 3) pixels.set(channels.map((v) => Math.ceil(v / 2)), y * stride + 1);
  }
  function chunk(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length);
    out.write(type, 4);
    data.copy(out, 8);
    let crc = -1;
    for (const b of out.subarray(4, -4)) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    out.writeUInt32BE(~crc >>> 0, out.length - 4);
    return out;
  }
  const compressed = deflateSync(pixels);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000100000001000802000000', 'hex')),
    chunk('IDAT', compressed.subarray(0, 32)), chunk('IDAT', compressed.subarray(32)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('terrain interpolates meters across both tile seams and preserves heights below sea level', async () => {
  const samples = [[-20.25, 10], [100, 1200.5]], requests = [];
  const ground = await loadTerrain([-0.005, -0.005, 0.005, 0.005], { fetch: async (url) => {
    requests.push(url);
    const [, x, y] = url.match(/\/terrarium\/14\/(\d+)\/(\d+)\.png$/);
    return new Response(tile(samples[y - 8191][x - 8191]));
  } });
  assert.equal(new Set(requests).size, 4);
  assert.equal(ground(0.002, -0.002), -20.25);
  assert.equal(ground(-0.002, 0.002), 1200.5);
  assert.equal(ground(0.002, 0), (-20.25 + 10) / 2);
  assert.equal(ground(0, 0), (-20.25 + 10 + 100 + 1200.5) / 4);
});

test('terrain coarsens larger requests, limiting concurrency and total tile count', async () => {
  const png = tile(25.5);
  let busy = 0, peak = 0, count = 0;
  const ground = await loadTerrain([-0.08, -0.08, 0.08, 0.08], { fetch: async (url) => {
    assert.match(url, /\/terrarium\/13\//);
    ++count;
    peak = Math.max(peak, ++busy);
    await Promise.resolve();
    --busy;
    return new Response(png);
  } });
  assert.equal(ground(0, 0), 25.5);
  assert.equal(count, 16);
  assert.equal(peak, 4);
});

test('terrain rejects invalid, oversized, aborted, missing and corrupt input instead of fabricating a flat map', async () => {
  const bounds = [5, 5, 5.002, 5.002];
  const fetch = () => assert.fail('unexpected request');
  await assert.rejects(loadTerrain([88, 0, 89, 1], { fetch }), /Invalid elevation bounds/);
  await assert.rejects(loadTerrain([-30, -30, 30, 30], { fetch }), /smaller area/);
  await assert.rejects(loadTerrain(bounds, { fetch, signal: AbortSignal.abort() }), { name: 'AbortError' });
  await assert.rejects(loadTerrain(bounds, { fetch: async () => new Response(null, { status: 503 }) }), /503/);
  await assert.rejects(loadTerrain(bounds, { fetch: async () => new Response('not a PNG') }), /elevation tile/);
});

test('downloaded maps route locally, share a build and survive export and reload', async t => {
  const stops = [{ lat: -22.9123, lng: -43.1729 }, { lat: -22.9091, lng: -43.1689 }];
  const osm = { elements: [{ nodes: [1, 2], tags: { highway: 'residential', name: 'Rua' },
    geometry: stops.map(({ lat, lng }) => ({ lat, lon: lng })) }] };
  let requests = 0;
  const png = tile(42.5);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'POST') {
      requests++;
      return Response.json(osm);
    }
    assert.match(url, /terrarium/);
    return new Response(png);
  });
  const get = () => loadFor({ stops }, { online: true });
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a, b);
  assert.equal(await get(), a);
  assert.equal(requests, 1);
  await assert.rejects(loadFor({ stops }), { code: 'MAP_REQUIRED' });
  const [route] = a.plan({ stops }).routes;
  assert.equal(route.profile[0][1], 42.5);
  assert.equal(route.streets[0].name, 'Rua');
  const saved = await downloadMap(a.region.bounds, { name: 'Rio' });
  const restored = await load(saved);
  assert.equal(restored.region.name, 'Rio');
  assert.deepEqual(restored.plan({ stops }).routes[0], route);
});
