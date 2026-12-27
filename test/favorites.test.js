import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAVORITES_KEY, favoriteStop, findFavorite, readFavorites, updateFavorites } from '../web/favorites.js';

const home = { lat: -33.8578, lng: 151.2153 };
const work = { lat: -33.8642, lng: 151.2165 };
function memory() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('only saved coordinates and a trimmed name persist, and only coordinates enter routes', () => {
  const storage = memory();
  assert.deepEqual(readFavorites(storage), []);
  updateFavorites({ ...home, label: 'Street', radius: 200 }, '  Home  ', storage);
  const [item] = readFavorites(storage);
  assert.deepEqual(item, { ...home, name: 'Home' });
  const stop = favoriteStop(item);
  assert.deepEqual(stop, home);
  stop.lng = 1;
  assert.equal(item.lng, home.lng);
});

test('nearby pins rename the original point without duplicating it or changing other places', () => {
  const storage = memory();
  const near = { ...home, lat: home.lat + 0.00006 };
  updateFavorites(home, 'Home', storage);
  updateFavorites(work, 'Work', storage);
  const items = updateFavorites(near, 'Start', storage);
  assert.deepEqual(items, [{ ...home, name: 'Start' }, { ...work, name: 'Work' }]);
  assert.equal(findFavorite(items, near), items[0]);
  assert.equal(findFavorite(items, { ...home, lat: home.lat + 0.00009 }), undefined);
  updateFavorites(near, null, storage);
  assert.deepEqual(readFavorites(storage), [items[1]]);
  assert.deepEqual(updateFavorites(work, null, storage), []);
});

test('invalid edits and unreadable storage never overwrite existing data', () => {
  const storage = memory();
  const existing = updateFavorites(home, 'Home', storage);
  for (const name of ['  ', 'a'.repeat(65), 1]) assert.throws(() => updateFavorites(home, name, storage));
  for (const lat of [NaN, '4', 91]) assert.throws(() => updateFavorites({ ...work, lat }, 'Work', storage));
  assert.deepEqual(readFavorites(storage), existing);
  for (const value of ['{', 'null', '[{}]']) {
    storage.setItem(FAVORITES_KEY, value);
    assert.throws(() => updateFavorites(home, 'Home', storage));
    assert.equal(storage.getItem(FAVORITES_KEY), value);
  }
  assert.throws(() => readFavorites({ getItem() { throw Error('blocked'); } }), /blocked/);
  assert.throws(() => updateFavorites(home, 'Home', { ...memory(), setItem() { throw Error('full'); } }), /full/);
});
