# Runflat

Finds running routes through the places you pick with fewer hills, and shows you every hill that's left. Built for San Francisco.

**Try it:** https://willfeldman.github.io/runflat-sf/

![Three routes from Union Square to Fisherman's Wharf, with the elevation profile and hills of the balanced one](docs/screenshot.jpg)

Ask for Church & Market to the Panhandle and it works out [the Wiggle](https://en.wikipedia.org/wiki/The_Wiggle) by itself: 181 ft of climbing instead of 337, for 450 ft of extra running.

- **Choices, not one answer.** You get up to four routes, from most direct to flattest, with what each one costs in distance and saves in climbing.
- **Every hill spelled out.** Where it starts, how long, how much climbing, average and steepest grade, and what it would take to go around it. Sometimes the hill is worth it.
- **Your path.** Run through exact spots or whole areas ("anywhere in this part of the park"), stay out of others, loop home on different streets, skip stairs or dirt.
- **Or just a distance.** Ask for 4 miles from your door and it finds the flattest loops of about that length.
- **Small.** No dependencies, no API keys, no routing server. The whole city, streets and elevation, is one 0.85 MB file, and most plans take well under a second. It runs in a browser tab, in Node, from the command line or as an HTTP API.

## Use it

Needs Node 20 or newer. There is nothing to install.

```bash
git clone https://github.com/willfeldman/runflat-sf && cd runflat-sf
```

### Command line

```bash
node bin/runflat.js 37.7879,-122.4075 37.8080,-122.4177
```

```
DIRECT
  1.61 mi, 162 ft up, steepest 16%, feels like 1.62 mi on flat ground
  via Path > Powell Street > Columbus Avenue > Jones Street
  - at 0.03 mi: 161 ft up over 0.31 mi, steep (average 10%, max 16%), Powell Street; skip it: 0.04 mi longer, 95 ft less climbing

BALANCED  (suggested)
  1.65 mi, 66 ft up, steepest 9%, feels like 1.60 mi on flat ground
  via Path > Stockton Street > Stockton Tunnel > Stockton Street > Columbus Avenue > Jones Street
  ...
```

For a loop, give one place and a distance in miles:

```bash
node bin/runflat.js 37.7955,-122.3937 --distance 4
```

Add `--loop`, `--stairs`, `--no-trails`, `--avoid lat,lng,radius`, `--gpx run.gpx` for your watch, or `--json`. `--help` lists the rest.

### HTTP API

```bash
node bin/runflat.js serve --port 8080
```

```bash
curl 'http://localhost:8080/route?stops=37.7679,-122.4291%7C37.7727,-122.4545'
```

`POST /route` takes the same options as JSON. `?format=gpx&route=flattest` returns a GPX file. GitHub Pages only hosts files, so the public site runs the engine in your browser; the API is for running yourself. It has no rate limiting, so put it behind something that does before opening it to the internet.

### JavaScript

The engine is plain ES modules, so a web page can import it straight from the public site:

```js
import { load } from 'https://willfeldman.github.io/runflat-sf/src/index.js';

const { plan } = await load();
const { routes } = plan({
  stops: [
    { lat: 37.7955, lng: -122.3937 },               // Ferry Building
    { lat: 37.7700, lng: -122.4680, radius: 500 },  // anywhere in this part of Golden Gate Park
  ],
  loop: true,
});
```

## Options

| Option | Default | |
| --- | --- | --- |
| `stops` | | Two or more `{ lat, lng }`, in running order. One is enough with `distance`. Add `radius` (meters) to make one an area to pass through. |
| `loop` | `false` | Finish at the start, on different streets where possible. |
| `distance` | | Meters. Plans loops of about this length (800 to 50,000) that start and finish at the first stop and pass through any others. |
| `avoid` | `[]` | `{ lat, lng, radius }` areas to stay out of. |
| `stairs` | `"avoid"` | Or `"allow"`. |
| `trails` | `"allow"` | Unpaved paths. Or `"avoid"`. |
| `maxDetour` | `2` | Longest route to offer, as a multiple of the shortest. |
| `maxRoutes` | `4` | |
| `climbPenalty` | | Get exactly one route at this tradeoff: meters of detour worth taking to avoid one meter of climbing. |
| `bypasses` | `true` | Work out what going around each big climb would cost. Turn off for speed. |

Loops usually land within 5% of the `distance` you ask for, and 12% at worst. If the stops alone need more than that, you get the shortest loop through them and a line in `notes`. Loops also have `repeated`, the meters run on a street already used, and don't have bypasses.

`avoid`, `stairs` and `trails` are strong preferences, not walls: if the only way to a stop breaks one, you still get a route.

Each route has `distance`, `gain`, `loss`, `maxGrade` (over 30 m), `steepDistance` (uphill at 8% or more), `flatEquivalent`, `stairs`, `streets`, `climbs`, `descents`, `coordinates` (`[lng, lat]`) and `profile` (`[distance, elevation, lng, lat]`). Everything is in meters, and grades are fractions.

## How it works

1. **Streets** come from OpenStreetMap: about 85,000 junctions and 134,000 stretches of street, path, trail and stairs.
2. **Elevation** comes from the USGS lidar survey, sampled every 10 m along every street. Bridges and tunnels are interpolated between their ends, so the Golden Gate Bridge is a bridge and the Stockton Tunnel is flat.
3. **Search** uses A* to reach a point and Dijkstra’s algorithm to reach every possible entrance to an area. A stretch costs its length adjusted for terrain plus a penalty for climbing. Steep climbing counts for more: past 6% the penalty grows, and at 12% each foot counts double. Running it at nine penalty levels gives the range from direct to flattest. Routes that are both longer and hillier than another are dropped.
4. **The suggestion** is the route that's shortest if each foot of climbing counts as 12 ft of running.
5. **Loops** go out through the easiest far points in each of twelve directions and come home on other streets, stretched or shrunk until the length is right. The flattest ones that don't mostly overlap are the ones you see.
6. **"Feels like"** distance uses [Minetti's measurements](https://doi.org/10.1152/japplphysiol.01177.2001) of the energy cost of running on slopes.

## Limits

- Routes follow the middle of the street. Use the sidewalk, and check for closures.
- It knows whether a street is flat, not whether it's pleasant, well lit or safe.
- Elevation can be off by a few feet, most noticeably under freeways and at retaining walls.
- Stops are visited in the order you give them.

## Another city

Edit `scripts/region.mjs` and run `npm run build:data`. Elevation is US only. The download takes a few minutes, and the USGS server is often busy, so it retries; run it again and it picks up where it left off.

## Development

```bash
npm test
```

```bash
python3 -m http.server 4173
```

`src/` is the engine, `web/` the map page, `scripts/` builds the data.

## Credits

Code is [MIT](LICENSE). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [ODbL](data/README.md). Elevation from [USGS 3DEP](https://www.usgs.gov/3d-elevation-program). The map page uses [MapLibre](https://maplibre.org), [OpenFreeMap](https://openfreemap.org) tiles and [Photon](https://photon.komoot.io) search; what you type in the search box is sent to Photon, and nothing else about your route leaves your browser except map tile requests.
