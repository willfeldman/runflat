import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApi, parsePoints } from '../src/server.js';

const server = await createApi();
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
const cli = fileURLToPath(new URL('../bin/runflat.js', import.meta.url));
const SYDNEY = ['-33.8578,151.2153', '-33.8642,151.2165'];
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
  const out = execFileSync(process.execPath, [cli, ...STOPS.split('|')], { encoding: 'utf8' });
  assert.match(out, /FLATTEST {2}\(suggested\)/); assert.match(out, /Steiner Street/);
  assert.match(execFileSync(process.execPath, [cli, '37.7955,-122.3937', '--distance', '4'], { encoding: 'utf8' }), /3\.\d+ mi|4\.\d+ mi/);
  const bad = spawnSync(process.execPath, [cli, '37.7,-122.4'], { encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.match(bad.stderr, /two stops/);
});

test('offline API lists bundled maps and selects by stop coordinates', async () => {
  const info = await (await fetch(base + '/region')).json();
  assert.equal(info.online, false);
  assert.match(info.name, /San Francisco/);
  assert.ok(info.regions.some((r) => /Sydney/.test(r.name)));
  const result = await (await fetch(`${base}/route?stops=${SYDNEY.join('|')}`)).json();
  assert.match(result.region, /Sydney/);
  assert.ok(result.routes.length);
});

test('server map selection is controlled by the operator', async (t) => {
  const sf = new URL('../data/sf.graph.gz', import.meta.url);
  await assert.rejects(createApi(sf, { online: true }), /fixed graph/);
  const pinned = await createApi(sf);
  t.after(() => pinned.close());
  await new Promise((ok) => pinned.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${pinned.address().port}`;
  const info = await (await fetch(url + '/region')).json();
  assert.match(info.name, /San Francisco/);
  assert.equal(info.regions, undefined);
  const response = await fetch(url + '/route', {
    method: 'POST', body: JSON.stringify({ stops: SYDNEY.flatMap(parsePoints), graph: 'sydney.graph.gz', online: true }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /San Francisco/);
});

test('only the server can opt in to downloads, with upstream failures reported as 502', async (t) => {
  const request = globalThis.fetch;
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const query = '/route?stops=52.52,13.40|52.53,13.41&online=true';
  assert.equal((await request(base + query)).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const online = await createApi(undefined, { online: true });
  t.after(() => online.close());
  await new Promise((ok) => online.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${online.address().port}`;
  assert.equal((await (await request(url + '/region')).json()).online, true);
  const response = await request(url + query);
  assert.equal(response.status, 502);
  assert.ok((await response.json()).error);
  assert.ok(upstream.mock.callCount() > 0);
});

test('CLI handles southern latitudes and loads graphs relative to the working directory', () => {
  const result = execFileSync(process.execPath, [cli, ...SYDNEY, '--avoid', '-33.86,151.20,100', '--json']);
  assert.match(JSON.parse(result).region, /Sydney/);
  const cwd = fileURLToPath(new URL('../data/', import.meta.url));
  const pinned = spawnSync(process.execPath, [cli, '--graph', 'sf.graph.gz', ...SYDNEY], { cwd, encoding: 'utf8' });
  assert.equal(pinned.status, 1);
  assert.match(pinned.stderr, /San Francisco/);
});

test('CLI checks build arguments and protects existing files before fetching', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'runflat-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const fails = (args, pattern) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, pattern);
  };
  fails(['build', '--bbox', '-33.9,,1,2', '--graph', 'test.gz'], /four numbers/);
  fails(['--online', '--graph', 'test.gz', ...SYDNEY], /either/);
  const file = join(cwd, 'test.gz');
  writeFileSync(file, 'keep');
  fails(['build', '--bbox', '-33.88,151.2,-33.85,151.23', '--graph', 'test.gz'], /already exists/);
  assert.equal(readFileSync(file, 'utf8'), 'keep');
});
