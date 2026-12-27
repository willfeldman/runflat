// [south, west, north, east] extents of the local graphs shipped in data/.
// The centers, like stops, are [latitude, longitude].
export const regions = [
  { id: 'sf', name: 'San Francisco', bounds: [37.685, -122.525, 37.835, -122.35], center: [37.7649, -122.4394] },
  { id: 'seattle', name: 'Seattle', bounds: [47.58, -122.383, 47.658, -122.29], center: [47.619, -122.3365] },
  { id: 'nyc', name: 'New York', bounds: [40.695, -74.024, 40.783, -73.945], center: [40.739, -73.9845] },
  { id: 'lisbon', name: 'Lisbon', bounds: [38.694, -9.215, 38.758, -9.096], center: [38.726, -9.1555] },
  { id: 'sydney', name: 'Sydney', bounds: [-33.903, 151.166, -33.83, 151.249], center: [-33.8665, 151.2075] },
];
