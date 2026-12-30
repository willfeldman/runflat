# Runflat

Find a flatter way to run or walk. Compare distance, climbing and the steepest grade before you head out.

**[Open the map](https://willfeldman.github.io/runflat/)** · **[App Store](https://apps.apple.com/us/app/runflat-low-hill-routes/id6852584254)** · [iPhone and Apple Watch](https://runflat.willfeldman.com/) · [New York](https://willfeldman.github.io/runflat/#s=40.758,-73.9855~Times%20Square%7C40.7794,-73.9631~The%20Met) · [Seattle](https://willfeldman.github.io/runflat/#s=47.6096,-122.3422~Pike%20Place%20Market%7C47.6231,-122.3165~Capitol%20Hill) · [Lisbon](https://willfeldman.github.io/runflat/#s=38.7076,-9.1366%7C38.716,-9.1355) · [Sydney](https://willfeldman.github.io/runflat/#s=-33.8578,151.2153%7C-33.8642,151.2165)

The planner includes San Francisco and central areas of Seattle, New York, Lisbon and Sydney. **For another place**, search for a landmark and city, paste coordinates or tap the map. Add a second stop or choose a loop distance, then choose **Download local map**. Runflat gets streets and elevation for the surrounding area and plans the route in your browser.

![Three routes from Union Square to Fisherman's Wharf, with the elevation profile and hills of the balanced one](docs/screenshot.jpg)

In San Francisco, ask for Church & Market to the Panhandle and it works out [the Wiggle](https://en.wikipedia.org/wiki/The_Wiggle) by itself: 181 ft of climbing instead of 337, for 450 ft of extra running.

- **Choices, not one answer.** You get up to four routes, from most direct to flattest, with what each one costs in distance and saves in climbing.
- **Every hill spelled out.** Where it starts, how long, how much climbing, average and steepest grade, and what it would take to go around it. Sometimes the hill is worth it.
- **Your path.** Run through exact spots or whole areas ("anywhere in this part of the park"), stay out of others, loop home on different streets, skip stairs or dirt.
- **Or just a distance.** Ask for 4 miles from your door and it finds the flattest loops of about that length.
- **Small.** No package dependencies, API keys or routing server. Each included graph is under 1 MB compressed. Only the matching map loads. The same engine works in a browser, Node, a command line or a self-hosted HTTP API.

## Use it

Needs Node 20 or newer. There is nothing to install.

```bash
git clone https://github.com/willfeldman/runflat && cd runflat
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

### Use another map

The CLI picks the included map that contains your stops. It works offline by default. To fetch data for another area, add `--online`.

```bash
# Times Square to The Met, using the included New York map
node bin/runflat.js 40.758,-73.9855 40.7794,-73.9631

# Download streets and elevation near the Brandenburg Gate and plan in kilometers
node bin/runflat.js --online --metric 52.5163,13.3777 52.5201,13.405

# Save a reusable map of downtown Portland, Oregon. Bounds are south,west,north,east.
node bin/runflat.js build --bbox 45.505,-122.69,45.535,-122.65 --name Portland --graph portland.graph.gz
node bin/runflat.js --graph portland.graph.gz 45.519,-122.6793 45.523,-122.671
```

A saved graph contains streets, street names and elevations. You can move it between machines. Choose a box with room for detours. [See the data sources, map extents and rebuild instructions](data/README.md).

### HTTP API

```bash
node bin/runflat.js serve --port 8080
```

```bash
curl 'http://localhost:8080/route?stops=37.7679,-122.4291%7C37.7727,-122.4545'
```

Use `GET /region` to inspect the included maps and download setting. Start with `serve --graph portland.graph.gz` to use a single file, or `serve --online` to allow local downloads outside the bundled areas. Clients cannot select arbitrary files or enable downloads.

`POST /route` takes the same options as JSON. `?format=gpx&route=flattest` returns a GPX file. GitHub Pages only hosts files, so the public site runs the engine in your browser; the API is for running yourself. It has no rate limiting, so put it behind something that does before opening it to the internet.

### JavaScript

The engine is plain ES modules, so a web page can import it straight from the public site:

```js
import { load } from 'https://willfeldman.github.io/runflat/src/index.js';

const { plan } = await load();
const { routes } = plan({
  stops: [
    { lat: 37.7955, lng: -122.3937 },               // Ferry Building
    { lat: 37.7700, lng: -122.4680, radius: 500 },  // anywhere in this part of Golden Gate Park
  ],
  loop: true,
});
```

For automatic selection, pass the same route options to `loadFor` and `plan`. The default uses only the five bundled maps. Pass `{ online: true }` to allow downloads for other areas. Each process or worker keeps the most recent bundled map and the most recent downloaded map in memory.

```js
import { loadFor } from './src/index.js';

const options = {
  stops: [{ lat: -33.8578, lng: 151.2153 }],
  distance: 4800,
};
const planner = await loadFor(options, { online: true });
console.log(planner.region.name, planner.plan(options).routes);
```

`load()` still opens San Francisco. `load(url)` opens a specific graph. `downloadMap([south, west, north, east], { name })` returns uncompressed graph bytes you can pass to `load(bytes)`. Both `loadFor` and `downloadMap` accept an optional abort `signal`.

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

1. **Streets** come from OpenStreetMap. The builder connects paths and streets at junctions and keeps the largest connected network in the area.
2. **Elevation** comes from USGS 3DEP in San Francisco and Mapzen Terrain Tiles elsewhere. The builder samples the ground along streets and interpolates bridge and tunnel heights between their ends.
3. **Search** uses A* to reach a point and Dijkstra’s algorithm to reach every possible entrance to an area. A stretch costs its length adjusted for terrain plus a penalty for climbing. Steep climbing counts for more: past 6% the penalty grows, and at 12% each foot counts double. Running it at nine penalty levels gives the range from direct to flattest. Routes that are both longer and hillier than another are dropped.
4. **The suggestion** is the route that's shortest if each foot of climbing counts as 12 ft of running.
5. **Loops** go out through the easiest far points in each of twelve directions and come home on other streets, stretched or shrunk until the length is right. The flattest ones that don't mostly overlap are the ones you see.
6. **"Feels like"** distance uses [Minetti's measurements](https://doi.org/10.1152/japplphysiol.01177.2001) of the energy cost of running on slopes.

## Limits

- Routes follow the middle of the street. Use the sidewalk, and check for closures.
- It knows whether a street is flat, not whether it's pleasant, well lit or safe.
- Elevation is an estimate. Trees, buildings, retaining walls and stacked roads can distort the terrain model, especially on short hills. Coverage and accuracy vary by area.
- Each route uses one connected map. Disconnected islands can be missing even within [a map’s bounds](src/regions.js). Build a smaller graph around an island to route there.
- New downloads cover up to 120 km² and 16 km per side, within 85° north or south and on one side of the date line. Automatic downloads include extra room around the stops. Long loops and widely spaced stops may exceed these limits.
- Stops are visited in the order you give them.

## Map requests and privacy

Choose the star beside a search result or stop to save a favorite. Tap its shortcut to add it to a route, or use the three dots to rename or remove it. Names and coordinates stay in this browser’s local storage on the planner’s host. Shared route links include the stop coordinates and omit your private nicknames.

The map page uses [MapLibre](https://maplibre.org) and requests visible tiles from [OpenFreeMap](https://openfreemap.org). Place searches send the search text and a rounded map center to [Photon](https://photon.komoot.io). Numeric coordinate pairs are handled locally. A shared link contains your stops and route settings.

Downloading a local map sends a bounding box to [Overpass](https://overpass-api.de/) and tile coordinates to [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/). Automatic requests round the box outwards. Providers can see your IP address and the general area. Changing stops can trigger another download until you clear the route.

Public services can be busy. For repeated use, save a graph once. For a public deployment, prebuild the areas you serve or run your own [Overpass instance](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html). You can pass its URL as `overpass` to `downloadMap`.

## Development

```bash
npm test
```

```bash
python3 -m http.server 4173
```

`src/` is the engine, `web/` the map page, `scripts/` builds the data.

## Credits

Code is [MIT](LICENSE). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the ODbL. See [map data and terrain credits](data/README.md) for attribution and reuse.
