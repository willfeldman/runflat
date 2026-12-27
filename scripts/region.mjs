// The high-resolution SF rebuild uses USGS 3DEP. For other areas use runflat build --bbox.
import { regions } from '../src/regions.js';

const { id, name, bounds: [south, west, north, east], center } = regions.find(r => r.id === 'sf');
export const region = {
  name, file: `${id}.graph.gz`, south, west, north, east, center,
  // Elevation grid, roughly 3 m pixels, fetched as cols x rows tiles. Pixels must be square in
  // degrees: the USGS server silently stretches the area of any request where they aren't.
  grid: { cols: 5, rows: 6, tileWidth: 1120, tileHeight: 800 },
};
