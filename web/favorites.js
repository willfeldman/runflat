import { distance } from '../src/geo.js';

export const FAVORITES_KEY = 'runflat.favorites.v1';

// Project only the fixed coordinates into a route. A nickname stays in storage.
export function favoriteStop({ lat, lng }) {
  if (!Number.isFinite(lat) || Math.abs(lat) > 85 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
    throw new Error('Choose a point on the map.');
  }
  return { lat, lng };
}

export function findFavorite(items, { lat, lng }) {
  let closest, limit = 8;
  for (const item of items) {
    const meters = distance(lat, lng, item.lat, item.lng);
    if (meters <= limit) { closest = item; limit = meters; }
  }
  return closest;
}

function record(point, name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 64) {
    throw new Error('Give this place a name of up to 64 characters.');
  }
  return { ...favoriteStop(point), name: name.trim() };
}

export function readFavorites(storage = window.localStorage) {
  const value = storage.getItem(FAVORITES_KEY);
  if (value === null) return [];
  const items = JSON.parse(value);
  if (!Array.isArray(items)) throw new Error('Favorites could not be read.');
  return items.map(item => record(item, item.name));
}

export function updateFavorites(point, name, storage = window.localStorage) {
  // Re-read before editing to preserve changes made in another tab.
  const items = readFavorites(storage);
  const match = findFavorite(items, favoriteStop(point));
  if (name === null) {
    if (!match) return items;
    items.splice(items.indexOf(match), 1);
  } else if (match) {
    items[items.indexOf(match)] = record(match, name);
  } else {
    items.push(record(point, name));
  }
  storage.setItem(FAVORITES_KEY, JSON.stringify(items));
  return items;
}
