import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KIND, encode } from '../src/format.js';
import { Graph } from '../src/graph.js';
import { avoidUsed } from '../src/loops.js';

// North-south streets. Each pair is [meters east of 0°, meters north of lat].
function streets(lat, offsets) {
  const nodes = [], edges = [];
  for (const [meters, north = 0] of offsets) {
    const lng = Math.round(meters * 1e6 / (111195 * Math.cos(lat * Math.PI / 180)));
    const from = nodes.length;
    for (const dy of [-500, 500]) nodes.push({ lat: lat * 1e6 + Math.round(north * 1e6 / 111195) + dy, lng, ele: 20 });
    edges.push({ from, to: from + 1, kind: KIND.street, name: 0, shape: [], knots: [] });
  }
  return new Graph(encode({ meta: {}, names: [''], nodes, edges }));
}

test('snapping uses the same distance limit north and south of the equator', () => {
  for (const lat of [0, 70, -70, 84, -84]) {
    const map = streets(lat, [[350]]);
    const hit = map.nearest(lat, 0);
    assert.ok(hit && Math.abs(hit.meters - 350) < 1, `missing street at ${lat}°`);
    assert.equal(map.nearest(lat, 0, 340), null);
  }
});

test('snapping considers an eastward street before settling for a farther one to the north', () => {
  const map = streets(80, [[0, 166], [90]]);
  // The first street lies ~110 m to the north. The other is closer to the query.
  const hit = map.nearest(80, 0);
  assert.equal(hit.edge, 1);
  assert.equal(map.nearest(90, 0), null);
});

test('a parallel path 12 m away counts as overlapping, one 60 m away does not', () => {
  for (const lat of [0, 70, -70, 84, -84]) {
    const map = streets(lat, [[0], [12], [60]]);
    const costs = avoidUsed(map, [0], new Float32Array(3).fill(1));
    assert.deepEqual([...costs], [2.5, 2.5, 1], `overlap at ${lat}°`);
  }
});
