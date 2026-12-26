const RAD = Math.PI / 180;
const EARTH = 6371008.8;

/** Meters between two points. Equirectangular: well under 0.1% error at city scale. */
export function distance(lat1, lng1, lat2, lng2) {
  const x = (lng2 - lng1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  const y = (lat2 - lat1) * RAD;
  return Math.sqrt(x * x + y * y) * EARTH;
}

/** Closest point to P on segment AB: how far along (0..1) and how far away (meters). */
export function project(lat, lng, aLat, aLng, bLat, bLng) {
  const k = Math.cos(lat * RAD);
  const ax = (aLng - lng) * k, ay = aLat - lat;
  const dx = (bLng - aLng) * k, dy = bLat - aLat;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  const x = ax + t * dx, y = ay + t * dy;
  return { t, meters: Math.sqrt(x * x + y * y) * RAD * EARTH };
}
