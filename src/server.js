import { createServer } from 'node:http';
import { load, loadFor, regions, RouteError, toGPX } from './index.js';

const HELP = {
  name: 'Runflat',
  usage: {
    'GET /route?stops=lat,lng|lat,lng': 'Plan a run. Add a radius in meters to make a stop an area: lat,lng,radius',
    'POST /route': 'The same, with a JSON body: { "stops": [{ "lat", "lng", "radius"? }], ...options }',
    'GET /region': 'The selected map, or the default map with bundled regions and online status',
  },
  options: 'distance (loops of that many meters from the first stop), loop, stairs, trails, avoid, maxDetour, maxRoutes, climbPenalty, bypasses; format=gpx with route=<id>',
  docs: 'https://github.com/willfeldman/runflat-sf',
};
const MAX_BODY = 64 * 1024;

export function parsePoints(text) {
  return text.split('|').filter(Boolean).map((part) => {
    const [lat, lng, radius] = part.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
    return radius === undefined ? { lat, lng } : { lat, lng, radius };
  });
}

function fromQuery(q) {
  const flag = (k) => (q.has(k) ? !/^(0|false|no)$/i.test(q.get(k)) : undefined);
  const number = (k) => (q.has(k) ? Number(q.get(k)) : undefined);
  return {
    stops: parsePoints(q.get('stops') ?? ''), avoid: q.has('avoid') ? parsePoints(q.get('avoid')) : undefined,
    loop: flag('loop'), bypasses: flag('bypasses'),
    stairs: q.get('stairs') ?? undefined, trails: q.get('trails') ?? undefined,
    distance: number('distance'), maxDetour: number('maxDetour'), maxRoutes: number('maxRoutes'), climbPenalty: number('climbPenalty'),
  };
}

async function readBody(req) {
  let size = 0; const parts = [];
  for await (const part of req) {
    if ((size += part.length) > MAX_BODY) throw new RouteError('Request body is too large.');
    parts.push(part);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(parts).toString()); } catch { throw new RouteError('The body is not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RouteError('The body must be a JSON object.');
  return body;
}

/** Pin the API to a graph, or select a bundled map per request. Only the operator can enable downloads. */
export async function createApi(source, { online = false } = {}) {
  if (source !== undefined && online) throw new RouteError('Choose either a fixed graph or online maps.');
  const fixed = source === undefined ? null : await load(source);
  let region = fixed?.region;
  return createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'OPTIONS') return send(204, '');
      if (url.pathname === '/') return send(200, HELP);
      if (url.pathname === '/region') {
        region ??= { ...(await load()).region, regions, online };
        return send(200, region);
      }
      if (url.pathname !== '/route') return send(404, { error: 'Not found. See / for usage.' });
      if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: 'Use GET or POST.' });
      const options = req.method === 'POST' ? await readBody(req) : fromQuery(url.searchParams);
      let planner = fixed;
      if (!planner) {
        try { planner = await loadFor(options, { online }); }
        catch (err) {
          if (err instanceof RouteError || !online) throw err;
          return send(502, { error: err.message });
        }
      }
      const result = planner.plan(options);
      if (url.searchParams.get('format') !== 'gpx') return send(200, result);
      const id = url.searchParams.get('route');
      const route = result.routes.find((r) => (id ? r.id === id : r.recommended)) ?? (id ? null : result.routes[0]);
      if (!route) return send(404, { error: `No "${id}" route. Try: ${result.routes.map((r) => r.id).join(', ')}` });
      return send(200, toGPX(route), 'application/gpx+xml');
    } catch (err) {
      if (err instanceof RouteError) {
        const message = err.code === 'MAP_REQUIRED' ? 'Outside the bundled maps. Start the server with --online or --graph <file>.' : err.message;
        return send(400, { error: message });
      }
      console.error(err);
      return send(500, { error: 'Something went wrong planning that route.' });
    }
  });
}
