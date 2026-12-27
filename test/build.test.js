import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGraph } from '../src/build.js';
import { load } from '../src/index.js';
import { Graph } from '../src/graph.js';
import { KIND } from '../src/format.js';

const meta = {
  name: 'Test map', center: [-34, 18], bounds: [-34.01, 17.99, -33.99, 18.01],
  built: '2026-01-01', attribution: 'Synthetic streets and elevation',
};
const way = (name, points, tags = {}) => ({
  type: 'way', tags: { highway: 'residential', name, ...tags },
  nodes: points.map(([id]) => id), geometry: points.map(([, lat, lon]) => ({ lat, lon })),
});
const A = [10000000001, -34, 18], B = [2, -34, 18.001], C = [3, -34, 18.002], D = [4, -34, 18.003];

test('a custom graph preserves its region, street names and elevations below sea level', async () => {
  const osm = { elements: [way('Straße', [A, B]), way('道', [B, C]), way('Private', [A, C], { access: 'private' })] };
  const raw = buildGraph(osm, (_, lon) => (lon - 18) * 5000 - 4, meta);
  assert.ok(raw instanceof Uint8Array);
  const planner = await load(raw);
  assert.deepEqual(planner.region, meta);
  const result = planner.plan({ stops: [{ lat: -34, lng: 18 }, { lat: -34, lng: 18.002 }] });
  assert.equal(result.attribution, meta.attribution);
  const [r] = result.routes;
  assert.deepEqual(r.streets.map(s => s.name), ['Straße', '道']);
  assert.equal(r.profile[0][1], -4);
  assert.equal(r.profile.at(-1)[1], 6);
  assert.ok(r.distance > 180 && r.distance < 190);
});

test('a road leaving the map and reentering never creates an artificial shortcut', () => {
  const osm = { elements: [
    way('Outside', [A, B, [9, -34, -179.99], C, D]),
    way('Detour', [B, [5, -33.999, 18.001], C]),
  ] };
  const graph = new Graph(buildGraph(osm, (lat, lon) => {
    assert.ok(lat >= -34.01 && lat <= -33.99 && lon >= 17.99 && lon <= 18.01);
    return 4;
  }, meta));
  assert.equal(graph.edgeCount, 3);
  assert.equal(graph.nodeCount, 4);
  assert.equal(graph.lines.filter(line => line.shape.length > 2).length, 1);
  assert.throws(() => buildGraph(osm, () => 0, { ...meta, bounds: [-35, 179, -32, -179] }), /bounds/);
});

test('bridge heights interpolate between ground anchors, ignoring the river below', () => {
  const osm = { elements: [
    way('West', [A, B]), way('Bridge', [B, [5, -34, 18.0015], C], { bridge: 'yes' }), way('East', [C, D]),
  ] };
  const graph = new Graph(buildGraph(osm, (_, lon) => lon === 18.0015 ? -30 : 10, meta));
  const i = graph.meta.names.indexOf('Bridge');
  const bridge = graph.lines[graph.name.indexOf(i)];
  assert.deepEqual(bridge.knots, [[0, 10], [1, 10]]);
});

test('a high-latitude sidewalk inherits its parallel street name across longitude cells', () => {
  const a = [1, 75, 22], b = [2, 75.001, 22], c = [3, 75, 22.001], d = [4, 75.001, 22.001];
  const osm = { elements: [
    way('North Road', [a, b]), way('', [c, d], { highway: 'footway', footway: 'sidewalk' }),
    way('', [a, c]), way('', [b, d]),
  ] };
  const graph = new Graph(buildGraph(osm, () => 10, { ...meta, center: [75, 22], bounds: [74.99, 21.99, 75.01, 22.01] }));
  const i = graph.kind.indexOf(KIND.sidewalk);
  assert.equal(graph.meta.names[graph.name[i]], 'North Road');
});

test('invalid or incomplete input never produces an empty or falsely flat map', () => {
  const road = way('Road', [A, B]);
  const build = (elements, extra) => buildGraph({ elements, ...extra }, () => 1, meta);
  assert.throws(() => build([]), /No runnable/);
  assert.throws(() => build([way('Closed', [A, B], { foot: 'no' })]), /No runnable/);
  assert.throws(() => build([road], { remark: 'timeout' }), /Incomplete/);
  assert.throws(() => build([{ ...road, geometry: [] }]), /geometry/);
  assert.throws(() => build([{ ...road, geometry: [null, null] }]), /node/);
  assert.throws(() => buildGraph({ elements: [road] }, () => NaN, meta), /elevation/);
});

test('only cycleways with explicit pedestrian access are included', () => {
  const elements = [
    way('Bikes only', [A, B], { highway: 'cycleway' }),
    way('Shared', [B, C], { highway: 'cycleway', foot: 'designated' }),
  ];
  const graph = new Graph(buildGraph({ elements }, () => 0, meta));
  assert.equal(graph.edgeCount, 1);
  assert.deepEqual(graph.meta.names, ['', 'Shared']);
});
