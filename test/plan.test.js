import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { load, RouteError, toGPX } from '../src/index.js';
import { Graph } from '../src/graph.js';
import { effort } from '../src/describe.js';
import { KIND, KINDS, encode } from '../src/format.js';
import { distance } from '../src/geo.js';

const sf = await load();
const at = (lat, lng, radius) => (radius ? { lat, lng, radius } : { lat, lng });
const CHURCH = at(37.7679, -122.4291), PANHANDLE = at(37.7727, -122.4545);
const UNION = at(37.7879, -122.4075), WHARF = at(37.808, -122.4177), FERRY = at(37.7955, -122.3937);
const names = (r) => r.streets.map((s) => s.name);
const find = (result, id) => result.routes.find((r) => r.id === id);

test('finds the Wiggle, the flat way west that every SF cyclist knows', () => {
  const flat = find(sf.plan({ stops: [CHURCH, PANHANDLE] }), 'flattest');
  const walk = names(flat).filter((n) => ['Duboce Avenue', 'Steiner Street', 'Waller Street', 'Pierce Street', 'Haight Street', 'Scott Street'].includes(n));
  assert.deepEqual([...new Set(walk)], ['Duboce Avenue', 'Steiner Street', 'Waller Street', 'Pierce Street', 'Haight Street', 'Scott Street']);
  assert.ok(flat.maxGrade < 0.07, `steepest ${flat.maxGrade}`);
  assert.ok(flat.recommended);
});

test('routes trade distance for climbing, in order', () => {
  for (const stops of [[CHURCH, PANHANDLE], [UNION, WHARF], [FERRY, at(37.7596, -122.4269)]]) {
    const { routes } = sf.plan({ stops, bypasses: false });
    assert.equal(routes.filter((r) => r.recommended).length, 1);
    for (let i = 1; i < routes.length; i++) {
      assert.ok(routes[i].distance >= routes[i - 1].distance);
      assert.ok(routes[i].gain + routes[i].steepDistance * 0.05 < routes[i - 1].gain + routes[i - 1].steepDistance * 0.05);
    }
  }
});

test('elevation matches known San Francisco heights and grades', () => {
  const heightNear = (p) => sf.plan({ stops: [p, at(p.lat + 0.001, p.lng)], bypasses: false, climbPenalty: 0 }).routes[0].profile[0][1];
  const near = (p, want, slack) => { const h = heightNear(p); assert.ok(Math.abs(h - want) <= slack, `${p.lat},${p.lng}: ${h} m, expected about ${want}`); };
  // Heights from the USGS point query service (epqs.nationalmap.gov), a separate path to the
  // same survey, so a shifted or stretched elevation grid shows up here.
  near(at(37.795412, -122.393627), 3.2, 1.5);   // Ferry Building
  near(at(37.793025, -122.416095), 101.2, 1.5); // Nob Hill
  near(at(37.792425, -122.434984), 75.3, 1.5);  // Pacific Heights
  near(at(37.724646, -122.427311), 104.9, 1.5); // Excelsior
  near(at(37.759995, -122.400074), 48.9, 2.5);  // Potrero Hill, on a steep block
  // Filbert between Hyde and Leavenworth is posted at 31.5%.
  const filbert = sf.plan({ stops: [at(37.80045, -122.41695), at(37.80025, -122.4186)], climbPenalty: 0, bypasses: false }).routes[0];
  assert.ok(filbert.maxGrade > 0.26 && filbert.maxGrade < 0.35, `Filbert ${filbert.maxGrade}`);
});

test('no paved street in the map is impossibly steep for long', () => {
  const g = new Graph(new Uint8Array(gunzipSync(readFileSync(new URL('../data/sf.graph.gz', import.meta.url)))));
  let bad = 0;
  for (let e = 0; e < g.edgeCount; e++) {
    if (![KIND.street, KIND.busy].includes(g.kind[e])) continue;
    const { knots } = g.lines[e];
    for (let i = 1; i < knots.length; i++) {
      const run = (knots[i][0] - knots[i - 1][0]) * g.length[e];
      if (run > 15 && Math.abs(knots[i][1] - knots[i - 1][1]) / run > 0.42) bad++;
    }
  }
  assert.ok(bad <= 3, `${bad} impossible stretches`);
});

test('an area stop is entered wherever is easiest, never worse than its center', () => {
  const area = at(37.7694, -122.4862, 700);
  const viaArea = sf.plan({ stops: [CHURCH, area, WHARF], bypasses: false, climbPenalty: 10 }).routes[0];
  const viaCenter = sf.plan({ stops: [CHURCH, at(area.lat, area.lng), WHARF], bypasses: false, climbPenalty: 10 }).routes[0];
  assert.ok(viaArea.coordinates.some(([lng, lat]) => distance(lat, lng, area.lat, area.lng) <= 700));
  assert.ok(viaArea.distance + 10 * viaArea.gain <= (viaCenter.distance + 10 * viaCenter.gain) * 1.02);
});

test('avoided areas are avoided', () => {
  const [before] = sf.plan({ stops: [UNION, WHARF], climbPenalty: 10, bypasses: false }).routes;
  const [lng, lat] = before.coordinates[before.coordinates.length >> 1];
  const [after] = sf.plan({ stops: [UNION, WHARF], avoid: [at(lat, lng, 150)], climbPenalty: 10, bypasses: false }).routes;
  assert.ok(after.coordinates.every(([x, y]) => distance(y, x, lat, lng) > 100));
});

test('a loop comes home mostly on different streets', () => {
  const [r] = sf.plan({ stops: [FERRY, at(37.7596, -122.4269)], loop: true, climbPenalty: 10, bypasses: false }).routes;
  assert.deepEqual(r.coordinates[0], r.coordinates.at(-1));
  const seen = new Set(); let repeat = 0;
  for (const c of r.coordinates) { const k = c.join(); if (seen.has(k)) repeat++; seen.add(k); }
  assert.ok(repeat / r.coordinates.length < 0.3, `${repeat} of ${r.coordinates.length} points repeat`);
});

test('loops by distance: right length, back at the start, little repeated, and different from each other', () => {
  const NOE = at(37.7502, -122.4337);
  for (const [start, miles] of [[FERRY, 4], [NOE, 4], [at(37.7535, -122.49), 5], [at(37.76, -122.4), 13.1]]) {
    const goal = miles * 1609.344, { routes } = sf.plan({ stops: [start], distance: goal });
    assert.ok(routes.length >= 2, `${routes.length} loops`);
    if (start === FERRY) assert.ok(routes[0].gain < 20, 'the waterfront is flat');
    assert.equal(routes.filter((r) => r.recommended).length, 1);
    assert.equal(new Set(routes.map((r) => r.id)).size, routes.length);
    assert.ok(routes.every((r) => r.gain >= routes.find((x) => x.id === 'flattest').gain));
    for (const r of routes) {
      assert.deepEqual(r.coordinates[0], r.coordinates.at(-1));
      assert.ok(Math.abs(r.distance / goal - 1) <= 0.12, `${r.distance} m for ${goal}`);
      assert.ok(r.repeated < r.distance * 0.25, `${r.repeated} m repeated`);
    }
  }
});

test('a loop by distance still goes through the other stops, or says why it is longer', () => {
  const { routes, notes } = sf.plan({ stops: [CHURCH, PANHANDLE], distance: 9656 });
  assert.equal(notes.length, 0);
  for (const r of routes) assert.ok(r.coordinates.some(([lng, lat]) => distance(lat, lng, PANHANDLE.lat, PANHANDLE.lng) < 60));
  const far = sf.plan({ stops: [CHURCH, at(37.7694, -122.51)], distance: 4000 });
  assert.equal(far.routes.length, 1); assert.match(far.notes[0], /at least/); assert.ok(far.routes[0].distance > 8000);
});

test('climbs add up, and going around one really is less climbing', () => {
  const { routes } = sf.plan({ stops: [UNION, WHARF] });
  let checked = 0;
  for (const r of routes) {
    assert.ok(r.climbs.reduce((sum, c) => sum + c.gain, 0) <= r.gain + 3);
    for (const c of r.climbs) {
      assert.ok(c.end > c.start && c.maxGrade >= c.grade * 0.95 && c.streets.length);
      if (!c.bypass) continue;
      checked++;
      assert.ok(Math.abs(r.gain - c.bypass.route.gain - c.bypass.gainSaved) < 0.2);
      assert.equal(c.bypass.route.distance - r.distance, c.bypass.extraDistance);
    }
  }
  assert.ok(checked > 0);
});

test('two stops on one block stay on that block', () => {
  const [r] = sf.plan({ stops: [at(37.7640, -122.4800), at(37.7636, -122.47998)], climbPenalty: 0 }).routes;
  assert.ok(r.distance < 80, `${r.distance} m`);
});

test('planning leaves no trace: same question, same answer', () => {
  const ask = () => JSON.stringify(sf.plan({ stops: [FERRY, WHARF, UNION], loop: true }));
  const first = ask();
  sf.plan({ stops: [FERRY, PANHANDLE] });
  assert.throws(() => sf.plan({ stops: [FERRY, at(37.7, -122.9)] }), RouteError);
  sf.plan({ stops: [FERRY], distance: 5000 });
  assert.equal(ask(), first);
});

test('stairs are skipped unless allowed', () => {
  const stops = [at(37.8019, -122.4015), at(37.8024, -122.4058)]; // Levi's Plaza to Coit Tower
  const [no] = sf.plan({ stops, climbPenalty: 0 }).routes, [yes] = sf.plan({ stops, climbPenalty: 0, stairs: 'allow' }).routes;
  assert.ok(yes.stairs > 50 && no.stairs < yes.stairs / 2, `${no.stairs} vs ${yes.stairs}`);
});

test('bad input gets a clear message', () => {
  const bad = (options, pattern) => assert.throws(() => sf.plan(options), (e) => e instanceof RouteError && pattern.test(e.message));
  bad({}, /list/); bad({ stops: [FERRY] }, /two stops/); bad({ stops: [FERRY, { lat: 'x', lng: 1 }] }, /Stop 2/);
  bad({ stops: [FERRY, at(40, -74)] }, /isn't near/); bad({ stops: [FERRY, FERRY] }, /same place/);
  bad({ stops: [FERRY], distance: 100 }, /800/); bad({ stops: [], distance: 5000 }, /two stops/);
  bad({ stops: [FERRY, WHARF], stairs: 'maybe' }, /stairs/); bad({ stops: [FERRY, WHARF], maxDetour: 0 }, /maxDetour/);
});

test('hills are found exactly on a made-up street', async () => {
  // 1 km due north in ten blocks: flat, then 30 m up over blocks 4 to 6, then flat.
  const rise = [0, 0, 0, 0, 100, 200, 300, 300, 300, 300, 300];
  const nodes = rise.map((e, i) => ({ lat: 37700000 + i * 900, lng: -122400000, ele: 100 + e }));
  const edges = nodes.slice(1).map((_, i) => ({ from: i, to: i + 1, kind: KIND.street, name: 1, shape: [], knots: [] }));
  const { plan } = await load(encode({ meta: { name: 'Test', bounds: [], center: [] }, names: ['', 'Main'], nodes, edges }));
  const [r] = plan({ stops: [at(37.7, -122.4), at(37.709, -122.4)] }).routes;
  assert.equal(r.gain, 30); assert.equal(r.loss, 0); assert.equal(r.climbs.length, 1);
  assert.ok(Math.abs(r.climbs[0].length - 300) <= 40 && Math.abs(r.climbs[0].grade - 0.1) < 0.012, JSON.stringify(r.climbs[0]));
  assert.equal(r.climbs[0].bypass, null);
  const [down] = plan({ stops: [at(37.709, -122.4), at(37.7, -122.4)] }).routes;
  assert.equal(down.gain, 0); assert.equal(down.loss, 30); assert.equal(down.climbs.length, 0); assert.equal(down.descents.length, 1);
});

test('effort: flat is 1, uphill costs more, a gentle downhill costs less', () => {
  assert.equal(effort(0), 1); assert.ok(effort(0.1) > 1.5); assert.ok(effort(-0.05) < 1);
  assert.equal(KINDS[KIND.stairs], 'stairs');
});

test('GPX has every point and escapes names', () => {
  const r = { profile: [[0, 15, -122.4, 37.7], [10, 16, -122.4, 37.7001], [20, 14, -122.4, 37.7002]] };
  const gpx = toGPX(r, 'A & <B>');
  assert.equal(gpx.match(/<trkpt/g).length, r.profile.length);
  assert.ok(gpx.includes('<trkpt lat="37.7001" lon="-122.4"><ele>16</ele></trkpt>'));
  assert.ok(gpx.includes('<name>A &#38; &#60;B&#62;</name>'));
});
