#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { downloadMap, load, loadFor, regions, RouteError, toGPX } from '../src/index.js';
import { createApi, parsePoints } from '../src/server.js';

const USAGE = `Finds running routes with fewer hills, and shows you the hills that are left.

  runflat <lat,lng> <lat,lng> [more stops]     plan a run through these stops, in order
  runflat <lat,lng> --distance 4               flat 4 mile loops from here
  runflat serve [--port 8080] [--host ...]     run the HTTP API
  runflat build --bbox S,W,N,E --graph <file>  download streets and elevation for an offline map

Maps for planning and serving:
  (default)              offline in ${regions.map((r) => r.name).join(', ')}
  --graph <file>         use a local graph instead
  --online               download a local map for stops outside the bundled maps

Build a named map with decimal degrees in south,west,north,east order:
  runflat build --bbox 52.49,13.35,52.53,13.42 --name Berlin --graph berlin.graph.gz

Add a radius in meters to make a stop an area to pass through: 37.7694,-122.4862,500

  --distance <n>         plan loops this long, in miles (km with --metric), through any other stops
  --loop                 finish back at the start
  --avoid <lat,lng,r>    stay out of an area (repeatable)
  --stairs               stairs are fine
  --no-trails            stay on pavement
  --max-detour <n>       longest route to offer, as a multiple of the shortest (default 2)
  --climb-penalty <n>    one route at this tradeoff: meters of detour per meter of climbing avoided
  --metric               meters and kilometers
  --json                 full result as JSON
  --gpx <file>           save the suggested route (or --route <id>) for a watch
`;

try {
  const { values: v, positionals } = parseArgs({
    // Keep negative latitudes from being parsed as flags, including after --avoid and --bbox.
    args: process.argv.slice(2).map((arg) => /^-(?:\d+\.?\d*|\.\d+),/.test(arg) ? ' ' + arg : arg),
    allowPositionals: true,
    options: {
      loop: { type: 'boolean' }, distance: { type: 'string' }, avoid: { type: 'string', multiple: true }, stairs: { type: 'boolean' },
      'no-trails': { type: 'boolean' }, 'max-detour': { type: 'string' }, 'climb-penalty': { type: 'string' },
      metric: { type: 'boolean' }, json: { type: 'boolean' }, gpx: { type: 'string' }, route: { type: 'string' },
      graph: { type: 'string' }, online: { type: 'boolean' }, bbox: { type: 'string' }, name: { type: 'string' },
      port: { type: 'string' }, host: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command] = positionals;
  const source = v.graph === undefined ? undefined : pathToFileURL(v.graph);
  const online = v.online ?? false;
  if (v.help) {
    console.log(USAGE);
  } else if (online && source) {
    throw new RouteError('Choose either --online or --graph.');
  } else if (command === 'build') {
    if (positionals.length !== 1 || !v.bbox || !v.graph) throw new RouteError('Use runflat build --bbox south,west,north,east --graph <file>.');
    const bounds = v.bbox.split(',').map((n) => n.trim() ? Number(n) : NaN);
    if (bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new RouteError('--bbox needs four numbers in south,west,north,east order.');
    if (existsSync(v.graph)) throw new RouteError(`Map already exists at ${v.graph}. Choose another filename.`);
    const map = await downloadMap(bounds, { name: v.name });
    writeFileSync(v.graph, gzipSync(map), { flag: 'wx' });
    console.error(`Saved map to ${v.graph}`);
  } else if (v.bbox !== undefined || v.name !== undefined) {
    throw new RouteError('Use --bbox and --name with runflat build.');
  } else if (command === 'serve') {
    const server = await createApi(source, { online });
    const port = Number(v.port ?? process.env.PORT ?? 8080), host = v.host ?? '127.0.0.1';
    server.on('error', (err) => { console.error(err.message); process.exit(1); });
    server.listen(port, host, () => console.log(`Runflat is listening on http://${host}:${server.address().port}`));
  } else if (!positionals.length) {
    console.log(USAGE);
  } else {
    const options = {
      stops: positionals.flatMap(parsePoints), avoid: v.avoid?.flatMap(parsePoints), loop: v.loop,
      distance: v.distance && Number(v.distance) * (v.metric ? 1000 : 1609.344),
      stairs: v.stairs ? 'allow' : 'avoid', trails: v['no-trails'] ? 'avoid' : 'allow',
      maxDetour: v['max-detour'] && Number(v['max-detour']), climbPenalty: v['climb-penalty'] && Number(v['climb-penalty']),
    };
    const planner = source ? await load(source) : await loadFor(options, { online });
    const result = planner.plan(options);
    if (v.json) console.log(JSON.stringify(result));
    else print(result, v.metric);
    if (v.gpx) {
      const route = v.route ? result.routes.find((r) => r.id === v.route) : result.routes.find((r) => r.recommended) ?? result.routes[0];
      if (!route) throw new RouteError(`No "${v.route}" route. Try: ${result.routes.map((r) => r.id).join(', ')}`);
      writeFileSync(v.gpx, toGPX(route));
      console.error(`Saved the ${route.id} route to ${v.gpx}`);
    }
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}

function print({ routes, notes }, metric) {
  const far = (m) => (metric ? `${(m / 1000).toFixed(2)} km` : `${(m / 1609.344).toFixed(2)} mi`);
  const tall = (m) => (metric ? `${Math.round(m)} m` : `${Math.round(m * 3.28084)} ft`);
  const pct = (g) => `${Math.round(g * 100)}%`;
  for (const r of routes) {
    console.log(`\n${r.id.toUpperCase()}${r.recommended ? '  (suggested)' : ''}`);
    console.log(`  ${far(r.distance)}, ${tall(r.gain)} up, steepest ${pct(r.maxGrade)}, feels like ${far(r.flatEquivalent)} on flat ground`);
    const streets = r.streets.filter((s) => s.distance > 60).map((s) => s.name).filter((s, i, a) => s !== a[i - 1]);
    console.log(`  via ${streets.join(' > ')}`);
    if (r.repeated > 100) console.log(`  ${far(r.repeated)} of it repeats streets you've already run.`);
    if (!r.climbs.length) console.log('  No real hills.');
    for (const c of r.climbs) {
      const skip = c.bypass ? `; skip it: ${far(Math.max(0, c.bypass.extraDistance))} longer, ${tall(c.bypass.gainSaved)} less climbing` : '';
      console.log(`  - at ${far(c.start)}: ${tall(c.gain)} up over ${far(c.length)}, ${c.rating} (average ${pct(c.grade)}, max ${pct(c.maxGrade)}), ${c.streets.join(' / ')}${skip}`);
    }
  }
  if (notes.length) console.log(`\n${notes.join('\n')}`);
}
