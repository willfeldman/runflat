// The area to build. Change this (and the output name) to build another city.
export const region = {
  name: 'San Francisco',
  file: 'sf.graph.gz',
  south: 37.685, west: -122.525, north: 37.835, east: -122.35,
  center: [37.7649, -122.4394],
  // Elevation grid, roughly 3 m pixels, fetched as cols x rows tiles. Pixels must be square in
  // degrees: the USGS server silently stretches the area of any request where they aren't.
  grid: { cols: 5, rows: 6, tileWidth: 1120, tileHeight: 800 },
};
