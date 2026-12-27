# Routing maps

Each `.graph.gz` file contains a walkable street network, street names and elevation profiles. The bounds are in decimal degrees, in south, west, north, east order. Coverage is limited to the connected network inside each area.

| File | Area | Bounds | Elevation |
| --- | --- | --- | --- |
| [sf.graph.gz](sf.graph.gz) | San Francisco | 37.685, -122.525, 37.835, -122.35 | USGS 3DEP |
| [seattle.graph.gz](seattle.graph.gz) | Central Seattle | 47.58, -122.383, 47.658, -122.29 | Terrain Tiles |
| [nyc.graph.gz](nyc.graph.gz) | Lower Manhattan to Central Park, plus nearby parts of Brooklyn and Queens | 40.695, -74.024, 40.783, -73.945 | Terrain Tiles |
| [lisbon.graph.gz](lisbon.graph.gz) | Central Lisbon | 38.694, -9.215, 38.758, -9.096 | Terrain Tiles |
| [sydney.graph.gz](sydney.graph.gz) | Central Sydney | -33.903, 151.166, -33.83, 151.249 | Terrain Tiles |

The graph header includes the map’s name, bounds, center, street data date and attribution. See [the catalog](../src/regions.js) and [binary format](../src/format.js).

## Build a map

From the project root with Node 20 or newer, run the following command with your own bounds and a new output filename.

```sh
node bin/runflat.js build --bbox 38.694,-9.215,38.758,-9.096 --name Lisbon --graph lisbon.graph.gz
```

The builder uses OpenStreetMap ways from Overpass and Terrarium PNG tiles from [Mapzen Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/). It clips ways at the map edge, filters streets by access, interpolates bridges and tunnels, smooths the terrain samples and keeps the largest connected network. A 120 km² area limit and a 16 km side limit keep the work local. Up to 40 tiles are fetched at zoom 12–14. To rebuild San Francisco with its original high-resolution USGS source instead, run `npm run build:data`.

## License and attribution

Street data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The derived routing databases are available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). Keep the attribution and license when redistributing the data. The MIT license covers the software.

San Francisco uses public-domain [USGS 3DEP](https://www.usgs.gov/3d-elevation-program) elevation data. The other bundled maps use Mapzen Terrain Tiles, accessed December 27, 2026 via the [AWS Open Data Registry](https://registry.opendata.aws/terrain-tiles/).

- Seattle and New York use elevation data from the U.S. Geological Survey.
- Lisbon uses EU-DEM layers produced using Copernicus data and information funded by the European Union.
- Sydney uses terrain data © Commonwealth of Australia (Geoscience Australia) 2017.

For worldwide downloads, see the [full Terrain Tiles data provider credits and licensing terms](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) and retain the applicable attributions.
