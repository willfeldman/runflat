import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadMap, loadFor, regions, RouteError, toGPX } from '../src/index.js';
import { localBounds } from '../src/download.js';
import { distance } from '../src/geo.js';

const examples = {
  sf: [[37.7679, -122.4291], [37.7727, -122.4545]],
  seattle: [[47.6096, -122.3422], [47.6231, -122.3165]],
  nyc: [[40.758, -73.9855], [40.7794, -73.9631]],
  lisbon: [[38.7076, -9.1366], [38.716, -9.1355]],
  sydney: [[-33.8578, 151.2153], [-33.8642, 151.2165]],
};
const points = pairs => pairs.map(([lat, lng]) => ({ lat, lng }));
const berlin = { stops: points([[52.5163, 13.3777], [52.5201, 13.405]]) };

for (const { id, name, bounds } of regions) {
  test(`${name} selects the correct local map, plans alternatives and closes a loop offline`, async t => {
    const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'));
    const stops = points(examples[id]);
    const planner = await loadFor({ stops }, { online: true });
    assert.deepEqual(planner.region.bounds, bounds);
    assert.equal(planner.region.name, name);
    const result = planner.plan({ stops });
    assert.equal(result.region, name);
    assert.match(result.attribution, /OpenStreetMap/);
    assert.match(result.attribution, id === 'sf' ? /USGS/ : /Terrain Tiles/);
    const direct = result.routes[0], flat = result.routes.at(-1);
    assert.ok(flat.gain < direct.gain && flat.distance >= direct.distance);
    assert.ok(direct.profile.every(row => row.every(Number.isFinite)));
    for (const i of [0, -1]) {
      const [lng, lat] = direct.coordinates.at(i), stop = stops.at(i);
      assert.ok(distance(lat, lng, stop.lat, stop.lng) < 100);
    }
    assert.match(toGPX(direct), /<trkpt/);
    const options = { stops: stops.slice(0, 1), distance: 4800 };
    const [loop] = (await loadFor(options)).plan(options).routes;
    assert.ok(Math.abs(loop.distance / options.distance - 1) <= 0.12);
    assert.deepEqual(loop.coordinates[0], loop.coordinates.at(-1));
    assert.equal(network.mock.callCount(), 0);
  });
}

test('outside bundles, validate before network access and round the requested area outwards', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(loadFor(berlin), { code: 'MAP_REQUIRED' });
  await assert.rejects(loadFor({ stops: points([examples.sf[0], examples.seattle[1]]) }, { online: true }), RouteError);
  await assert.rejects(loadFor({ stops: points(examples.sf) }, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  await assert.rejects(loadFor({ ...berlin, distance: -1 }, { online: true }), RouteError);
  for (const bounds of [[0, 0, 0, 1], [0, 0, 1, 1], [86, 0, 86.01, 0.01], [0, 179.99, 0.01, -179.99], [1, 2, NaN, 3]]) {
    await assert.rejects(downloadMap(bounds), RouteError);
  }
  assert.equal(mock.mock.callCount(), 0);
  const [s, w, n, e] = localBounds(berlin);
  for (const { lat, lng } of berlin.stops) assert.ok(s < lat && lat < n && w < lng && lng < e);
  for (let i = 0; i < 2; i++) await assert.rejects(loadFor(berlin, { online: true }), /503/);
  assert.equal(mock.mock.callCount(), 2, 'a failed download is not cached');
  const query = mock.mock.calls[0].arguments[1].body.get('data');
  assert.ok(query.includes(`(${s},${w},${n},${e})`));
  assert.ok(!query.includes('52.5163') && !query.includes('13.3777'));
});
