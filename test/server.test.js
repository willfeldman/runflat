import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApi } from '../src/server.js';

const server = await createApi();
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
const STOPS = '37.7679,-122.4291|37.7727,-122.4545';

test('GET and POST give the same plan', async () => {
  const get = await (await fetch(`${base}/route?stops=${encodeURIComponent(STOPS)}&loop=true`)).json();
  const post = await (await fetch(`${base}/route`, { method: 'POST', body: JSON.stringify({ stops: [{ lat: 37.7679, lng: -122.4291 }, { lat: 37.7727, lng: -122.4545 }], loop: true }) })).json();
  assert.ok(get.routes.length); assert.deepEqual(get, post);
});

test('loops by distance', async () => {
  const { routes } = await (await fetch(`${base}/route?stops=37.7955,-122.3937&distance=6437`)).json();
  assert.ok(routes.length && routes[0].distance > 5600 && routes[0].distance < 7300);
});

test('GPX download', async () => {
  const res = await fetch(`${base}/route?stops=${STOPS}&format=gpx&route=flattest`);
  assert.match(res.headers.get('content-type'), /gpx/); assert.match(await res.text(), /^<\?xml/);
  assert.equal((await fetch(`${base}/route?stops=${STOPS}&format=gpx&route=nope`)).status, 404);
});

test('mistakes are 4xx with a message, never a crash', async () => {
  const status = async (path, init) => { const r = await fetch(base + path, init); assert.ok((await r.json()).error); return r.status; };
  assert.equal(await status('/route'), 400);
  assert.equal(await status('/route?stops=,|,'), 400);
  assert.equal(await status(`/route?stops=${STOPS}&maxRoutes=x`), 400);
  assert.equal(await status('/route', { method: 'POST', body: '{' }), 400);
  assert.equal(await status('/route', { method: 'POST', body: 'null' }), 400);
  assert.equal(await status('/route', { method: 'POST', body: '{"stops":[null,null],"avoid":3}' }), 400);
  assert.equal(await status('/nope'), 404);
  assert.equal(await status('/route', { method: 'DELETE' }), 405);
});

test('command line', () => {
  const cli = fileURLToPath(new URL('../bin/runflat.js', import.meta.url));
  const out = execFileSync(process.execPath, [cli, ...STOPS.split('|')], { encoding: 'utf8' });
  assert.match(out, /FLATTEST {2}\(suggested\)/); assert.match(out, /Steiner Street/);
  assert.match(execFileSync(process.execPath, [cli, '37.7955,-122.3937', '--distance', '4'], { encoding: 'utf8' }), /3\.\d+ mi|4\.\d+ mi/);
  const bad = spawnSync(process.execPath, [cli, '37.7,-122.4'], { encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.match(bad.stderr, /two stops/);
});
