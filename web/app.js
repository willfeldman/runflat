import { FAVORITES_KEY, favoriteStop, findFavorite, readFavorites, updateFavorites } from './favorites.js';
import { toGPX } from '../src/gpx.js';
import { regions } from '../src/regions.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

/** Small element builder. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'style') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}
const s = (tag, attrs, text) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text) el.textContent = text;
  return el;
};

const miles = (m) => `${(m / 1609.344).toFixed(m < 16093 ? 2 : 1)} mi`;
const near = (m) => (m < 300 ? `${Math.round((m * 3.28084) / 10) * 10} ft` : miles(m));
const feet = (m) => `${Math.round(m * 3.28084).toLocaleString('en-US')} ft`;
const pct = (g) => `${Math.round(g * 100)}%`;

// Uphill grade bands. Downhill gets its own quiet color.
const BANDS = [[0.03, '#2a9d8f', 'Flat'], [0.06, '#e0b03a', '3%+'], [0.1, '#ea7a2f', '6%+'], [0.15, '#cf2b3a', '10%+'], [Infinity, '#6d1a4f', '15%+']];
const DOWN = '#8ba3ad';
const colorOf = (g) => (g < -0.03 ? DOWN : BANDS.find(([max]) => g < max)[1]);
const NAMES = { direct: 'Most direct', balanced: 'Balanced', flattest: 'Flattest', best: 'Best route', 'option-1': 'In between', 'option-2': 'In between' };

const loopMiles = () => { const n = Number($('distance').value); return n >= 0.5 && n <= 30 ? n : null; };
const enough = () => state.stops.length > 1 || (state.stops.length === 1 && loopMiles());

// One runnable example per bundled map. The same fragment works as a shared link.
const EXAMPLES = {
  sf: 's=37.76790,-122.42910~Church and Market|37.77270,-122.45450~The Panhandle',
  seattle: 's=47.60960,-122.34220~Pike Place Market|47.62310,-122.31650~Capitol Hill',
  nyc: 's=40.75800,-73.98550~Times Square|40.77940,-73.96310~The Met',
  lisbon: 's=38.70760,-9.13660~Praça do Comércio|38.71600,-9.13550~Mouraria',
  sydney: 's=-33.85780,151.21530~Opera House|-33.86420,151.21650~Royal Botanic Garden',
};

const state = { stops: [], avoid: [], result: null, route: null, avoiding: false };

// ---------- map ----------
const map = new maplibregl.Map({
  container: 'map', style: 'https://tiles.openfreemap.org/styles/positron',
  center: [...regions[0].center].reverse(), zoom: 11.8, attributionControl: false,
});
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Elevation: USGS 3DEP · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>' }));
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), 'top-right');
const empty = { type: 'FeatureCollection', features: [] };
const mapReady = new Promise((ok) => map.on('load', () => {
  for (const id of ['areas', 'others', 'route']) map.addSource(id, { type: 'geojson', data: empty });
  map.addLayer({ id: 'areas', type: 'fill', source: 'areas', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'areas-line', type: 'line', source: 'areas', paint: { 'line-color': ['get', 'color'], 'line-width': 1.5, 'line-dasharray': [2, 2] } });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'others', type: 'line', source: 'others', layout: round, paint: { 'line-color': '#93a19d', 'line-width': 4 } });
  map.addLayer({ id: 'casing', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#fff', 'line-width': 9 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': ['get', 'color'], 'line-width': 5.5 } });
  ok();
}));
map.getCanvas().style.cursor = 'crosshair';

map.on('click', (e) => {
  const { lat, lng } = e.lngLat.wrap();
  if (state.avoiding) { state.avoid.push({ lat, lng, radius: 200 }); setAvoiding(false); return changed(); }
  const hit = map.getLayer('others') && map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['others'] })[0];
  const alternative = hit && state.result?.routes[hit.properties.index];
  if (alternative) return select(alternative);
  addStop({ lat, lng });
});

const circle = ({ lat, lng, radius }, color) => ({
  type: 'Feature', properties: { color },
  geometry: { type: 'Polygon', coordinates: [Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI;
    return [lng + (radius / (111320 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a), lat + (radius / 111320) * Math.sin(a)];
  })] },
});

let markers = [];
async function drawStops() {
  markers.forEach((m) => m.remove());
  const pin = (p, el) => {
    const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
    m.on('dragend', () => { const { lat, lng } = m.getLngLat().wrap(); Object.assign(p, { lat, lng, label: undefined, street: undefined }); changed(); });
    el.addEventListener('click', (e) => e.stopPropagation());
    return m;
  };
  markers = [
    ...state.stops.map((p, i) => pin(p, h('div', { className: 'pin' }, String(i + 1)))),
    ...state.avoid.map((p) => pin(p, h('div', { className: 'pin no' }, '✕'))),
  ];
  await mapReady;
  map.getSource('areas').setData({ type: 'FeatureCollection', features: [
    ...state.stops.filter((p) => p.radius).map((p) => circle(p, '#17211f')), ...state.avoid.map((p) => circle(p, '#b3261e')),
  ] });
}

/** Splits a route into runs of one color, with grade averaged over ~50 m so it reads cleanly. */
function gradeRuns(profile) {
  const runs = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[Math.max(0, i - 2)], b = profile[Math.min(profile.length - 1, i + 3)];
    const color = colorOf((b[1] - a[1]) / (b[0] - a[0] || 1)), last = runs.at(-1);
    if (last?.color === color) last.to = i + 1; else runs.push({ color, from: i, to: i + 1 });
  }
  return runs;
}

async function drawRoutes() {
  await mapReady;
  const { result, route } = state;
  const line = (coordinates, properties) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
  map.getSource('others').setData({ type: 'FeatureCollection', features: (result?.routes ?? []).flatMap((r, index) => (r === route ? [] : [line(r.coordinates, { index })])) });
  map.getSource('route').setData({ type: 'FeatureCollection', features: route ? gradeRuns(route.profile).map((r) => line(route.profile.slice(r.from, r.to + 1).map((p) => [p[2], p[3]]), { color: r.color })) : [] });
}

const cursor = new maplibregl.Marker({ element: h('div', { className: 'dot' }) });

function fit(coords, options = {}) {
  const b = new maplibregl.LngLatBounds();
  coords.forEach((c) => b.extend(c));
  map.fitBounds(b, { padding: 60, maxZoom: 16, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500, ...options });
}

// ---------- planning ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let latest = 0, online = false;
worker.onerror = () => status('The route planner could not start. Try a current version of your browser.', true);
worker.onmessage = ({ data }) => {
  if (data.id !== latest) return; // an older request finished late
  if (data.error) {
    state.result = state.route = null;
    render();
    if (data.code === 'MAP_REQUIRED') {
      status('Download streets and elevation for this route? Overpass and Terrain Tiles receive the surrounding map area. Editing stops may load more data.');
      $('status').append(h('button', { type: 'button', className: 'download', onclick: () => { online = true; changed(); } }, 'Download local map'));
    } else {
      status(data.error, true);
      if (online) $('status').append(h('button', { type: 'button', className: 'chip', onclick: changed }, 'Try again'));
    }
    return;
  }
  const chosen = data.refined && state.route?.id;
  if (chosen === 'detour') return;
  state.result = data.result;
  data.result.stops.forEach((p, i) => { state.stops[i].street = p.street; });
  status(data.result.notes.join(' '));
  $('area').textContent = data.result.region;
  state.route = data.result.routes.find((r) => (chosen ? r.id === chosen : r.recommended)) ?? data.result.routes[0];
  if (data.refined) return drawCards(), drawRoutes(), drawDetail();
  drawStopList(); render();
  fit(data.result.routes.flatMap((r) => r.coordinates));
};

function changed() {
  drawStops(); drawStopList(); save();
  latest++;
  $('clear').hidden = !state.stops.length && !state.avoid.length;
  $('area').textContent = '';
  if (!state.stops.length) online = false;
  state.result = state.route = null;
  render();
  if (!enough()) {
    worker.postMessage({ id: latest });
    return invite();
  }
  status(online ? 'Loading streets and elevation…' : 'Finding routes…');
  worker.postMessage({ id: latest, online, options: {
    stops: state.stops.map(({ lat, lng, radius }) => ({ lat, lng, radius })), avoid: state.avoid,
    loop: $('loop').checked, distance: loopMiles() && loopMiles() * 1609.344, stairs: $('stairs').checked ? 'allow' : 'avoid', trails: $('trails').checked ? 'allow' : 'avoid',
  } });
}

function status(text, error = false) { $('status').className = error ? 'error' : ''; $('status').replaceChildren(text); }
function invite() {
  if (state.stops.length) {
    status('Add one more place, or run a loop from here: ');
    return $('status').append(...[3, 4, 6, 8].map((n) => h('button', { type: 'button', className: 'chip', onclick: () => { $('distance').value = n; changed(); } }, `${n} mi`)));
  }
  status('Choose two stops, or one place and a loop length. You can download a local map outside the included areas.');
  $('status').append(h('strong', { className: 'try' }, 'Try a route'));
  for (const { id, name } of regions) {
    const hash = EXAMPLES[id];
    if (!hash) continue;
    const places = hash.split('|').map(p => p.split('~')[1]).join(' → ');
    $('status').append(h('button', { type: 'button', className: 'example', onclick: () => openPlan(hash) },
      h('b', {}, name), h('small', {}, places)));
  }
}

function addStop(stop) {
  state.stops.push(stop);
  if (state.stops.length === 1) fit([[stop.lng, stop.lat]], { maxZoom: 14 });
  changed();
}
$('clear').onclick = () => {
  setAvoiding(false);
  openPlan('');
};
function setAvoiding(on) {
  state.avoiding = on; $('avoid').setAttribute('aria-pressed', on);
  $('avoid').textContent = on ? 'Tap the map to place it' : 'Avoid an area';
}
$('avoid').onclick = () => setAvoiding(!state.avoiding);
for (const id of ['loop', 'distance', 'stairs', 'trails']) $(id).onchange = changed;

// ---------- favorite places ----------
const editor = $('favorite-editor'), nameField = $('favorite-name');
let favorites = [], editing;
function refreshFavorites() {
  try { favorites = readFavorites(); } catch { favorites = []; }
  drawFavorites();
}

function star(filled) {
  const icon = s('svg', { viewBox: '0 0 24 24', width: 19, height: 19, 'aria-hidden': true });
  icon.append(s('path', { d: 'M12 2.6 15 9l7 .9-5.1 4.8 1.3 6.8-6.2-3.3-6.2 3.3 1.3-6.8L2 9.9 9 9Z',
    fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }));
  return icon;
}

function starButton(point, name) {
  const saved = findFavorite(favorites, point);
  const title = saved ? `Edit favorite ${saved.name}` : `Add ${name} to favorites`;
  return h('button', { type: 'button', className: 'icon star', title, ariaLabel: title,
    onclick: () => editFavorite(saved ?? point) }, star(!!saved));
}

function drawFavorites() {
  $('favorites').hidden = !favorites.length;
  $('favorites').replaceChildren(...favorites.map(place => {
    const use = h('button', { type: 'button', title: place.name, ariaLabel: `Use ${place.name} as a stop`, onclick: () => {
      resetSearch();
      setAvoiding(false);
      addStop(favoriteStop(place));
    } }, star(true), h('span', {}, place.name));
    const title = `Edit favorite ${place.name}`;
    const edit = h('button', { type: 'button', title, ariaLabel: title, onclick: () => editFavorite(place) }, '•••');
    return h('div', { className: 'favorite' }, use, edit);
  }));
}

function editFavorite(place) {
  editing = place;
  $('favorite-title').textContent = place.name ? 'Edit favorite' : 'New favorite';
  $('favorite-coordinates').textContent = `${place.lat.toFixed(5)}, ${place.lng.toFixed(5)}`;
  $('favorite-remove').hidden = !place.name;
  $('favorite-error').textContent = '';
  nameField.value = (place.name ?? place.label ?? place.street ?? '').slice(0, nameField.maxLength);
  editor.showModal();
  nameField.select();
}

function storeFavorite(name) {
  if (name === '') {
    $('favorite-error').textContent = 'Give this place a name.';
    return nameField.focus();
  }
  try { favorites = updateFavorites(editing, name); }
  catch {
    $('favorite-error').textContent = 'Couldn’t update favorites. Make sure this browser allows site storage.';
    return;
  }
  editor.close();
  resetSearch();
  drawFavorites();
  drawStopList();
  const index = favorites.indexOf(findFavorite(favorites, editing));
  const chip = $('favorites').children[index];
  (chip?.firstElementChild ?? $('query')).focus();
}

$('favorite-form').onsubmit = e => { e.preventDefault(); storeFavorite(nameField.value.trim()); };
$('favorite-cancel').onclick = () => editor.close();
$('favorite-remove').onclick = () => storeFavorite(null);
$('favorite-host').textContent = location.host;
for (const button of editor.querySelectorAll('.chip')) {
  button.onclick = () => { nameField.value = button.textContent; nameField.focus(); };
}
window.addEventListener('storage', e => {
  if (e.key === FAVORITES_KEY || e.key === null) { refreshFavorites(); drawStopList(); $('results').hidden = true; }
});
refreshFavorites();

// ---------- stops ----------
const SIZES = [['', 'Exact spot'], ['200', 'Within 0.1 mi'], ['500', 'Within 0.3 mi'], ['1000', 'Within 0.6 mi']];
const AVOID_SIZES = [['100', '0.1 mi wide'], ['200', '0.25 mi wide'], ['500', '0.6 mi wide'], ['1000', '1.2 mi wide']];

function drawStopList() {
  const row = (list, p, i, badge, name, sizes) => h('li', {},
    badge, h('span', { className: 'name', title: name }, name),
    h('select', { ariaLabel: `Size of ${name}`, onchange: (e) => { p.radius = Number(e.target.value) || undefined; changed(); } },
      ...sizes.map(([value, text]) => h('option', { value, selected: value === String(p.radius ?? '') }, text))),
    list === state.stops && starButton(p, name),
    list === state.stops && i > 0 && h('button', { type: 'button', className: 'icon', ariaLabel: `Move ${name} earlier`, title: 'Move earlier', onclick: () => { list.splice(i - 1, 0, ...list.splice(i, 1)); changed(); } }, '↑'),
    h('button', { type: 'button', className: 'icon', ariaLabel: `Remove ${name}`, title: 'Remove', onclick: () => { list.splice(i, 1); changed(); } }, '✕'));
  $('stops').replaceChildren(
    ...state.stops.map((p, i) => row(state.stops, p, i, h('span', { className: 'pin' }, String(i + 1)), findFavorite(favorites, p)?.name ?? p.label ?? p.street ?? 'Dropped pin', SIZES)),
    ...state.avoid.map((p, i) => row(state.avoid, p, i, h('span', { className: 'pin no' }, '✕'), 'Stay out of here', AVOID_SIZES)));
}

let timer, lookup = 0;
function resetSearch() {
  clearTimeout(timer); lookup++;
  $('query').value = ''; $('results').hidden = true;
}

function resultRow(point, detail, label = point.label) {
  const choose = h('button', { type: 'button', onclick: () => {
    resetSearch();
    addStop(point);
  } }, label, detail && h('small', {}, detail));
  return h('li', {}, choose, starButton(point, label));
}

$('query').oninput = () => {
  clearTimeout(timer); lookup++;
  $('results').hidden = true;
  timer = setTimeout(search, 350);
};
$('search').onsubmit = (e) => { e.preventDefault(); clearTimeout(timer); const first = $('results').querySelector('button'); if (first && !$('results').hidden) first.click(); else search(); };
document.addEventListener('click', (e) => { if (!$('search').contains(e.target) && !editor.contains(e.target)) $('results').hidden = true; });
$('search').onkeydown = (e) => { if (e.key === 'Escape') $('results').hidden = true; };

async function search() {
  const q = $('query').value.trim(), id = ++lookup;
  // Resolve a saved name locally, even offline. Typing beyond it resumes street search.
  const matches = q ? favorites.filter(p => p.name.toLocaleLowerCase().startsWith(q.toLocaleLowerCase())) : [];
  if (matches.length) {
    $('results').hidden = false;
    $('results').replaceChildren(...matches.slice(0, 6).map(p => resultRow(favoriteStop(p), 'Favorite', p.name)));
    return;
  }
  if (q.length < 3) { $('results').hidden = true; return; }
  const coords = q.split(',').map(t => t.trim() ? Number(t) : NaN);
  if (coords.length === 2 && Math.abs(coords[0]) <= 85 && Math.abs(coords[1]) <= 180) {
    $('results').hidden = false;
    $('results').replaceChildren(resultRow({ lat: coords[0], lng: coords[1], label: q }));
    return;
  }
  // A partially typed coordinate is not a place-name query.
  if (/^[\d.\s,+-]+$/.test(q)) { $('results').hidden = true; return; }
  let items;
  try {
    const { lat, lng } = map.getCenter().wrap();
    const res = await fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q, limit: 6, lat: lat.toFixed(2), lon: lng.toFixed(2) })}`);
    if (!res.ok) throw new Error();
    items = (await res.json()).features;
  } catch { items = null; }
  if (id !== lookup || q !== $('query').value.trim()) return;
  $('results').hidden = false;
  if (!items?.length) return $('results').replaceChildren(h('li', { className: 'soft', style: 'padding:8px' }, items ? 'No matching places. You can tap the map instead.' : 'Search is not responding. You can tap the map instead.'));
  const seen = new Set();
  items = items.filter(({ properties: p }) => { const k = `${p.name}|${p.housenumber}|${p.street}|${p.city}|${p.country}`; return !seen.has(k) && seen.add(k); });
  $('results').replaceChildren(...items.map(({ properties: p, geometry }) => {
    const street = [p.housenumber, p.street].filter(Boolean).join(' '), label = p.name ?? (street || 'Place');
    const detail = [street !== label && street, p.city !== label && p.city, p.country].filter(Boolean).join(', ');
    return resultRow({ lat: geometry.coordinates[1], lng: geometry.coordinates[0], label }, detail);
  }));
}

// ---------- results ----------
function select(route) { state.route = route; render(); }

function render() {
  cursor.remove();
  drawRoutes(); drawCards(); drawDetail();
}

function drawCards() {
  $('routes').replaceChildren(...(state.result?.routes ?? []).map((r, i) => {
    if (r.repeated !== undefined) return h('button', { type: 'button', className: 'route', ariaPressed: String(r === state.route), onclick: () => select(r) },
      h('b', {}, `Loop ${i + 1}${r.recommended ? ' (suggested)' : ''}`), h('b', { className: 'num' }, `${miles(r.distance)}, ${feet(r.gain)} up`),
      h('small', {}, mainStreets(r)), h('small', { className: 'num' }, `steepest ${pct(r.maxGrade)}`));
    const shorter = state.result.routes[0], extra = r.distance - shorter.distance, less = shorter.gain - r.gain;
    return h('button', { type: 'button', className: 'route', ariaPressed: String(r === state.route), onclick: () => select(r) },
      h('b', {}, (NAMES[r.id] ?? 'In between') + (r.recommended && r.id !== 'best' && r.id !== 'balanced' ? ' (suggested)' : '')), h('b', { className: 'num' }, `${miles(r.distance)}, ${feet(r.gain)} up`),
      h('small', {}, r === shorter ? 'Shortest way' : `${near(extra)} longer, ${Math.abs(less) < 3 ? 'less steep' : `${feet(Math.abs(less))} ${less > 0 ? 'less' : 'more'} climbing`}`), h('small', { className: 'num' }, `steepest ${pct(r.maxGrade)}`));
  }));
}

/** The few streets that best tell one loop from another. */
function mainStreets(r) {
  const total = {};
  for (const { name, distance } of r.streets) if (!/^(Path|Trail|Alley|Sidewalk|Stairs)$/.test(name)) total[name] = (total[name] ?? 0) + distance;
  return Object.entries(total).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name).join(', ');
}

function drawDetail() {
  const r = state.route;
  if (!r) return $('detail').replaceChildren();
  const isDetour = !state.result.routes.includes(r);
  const hills = r.climbs.map((c) => h('li', {},
    h('div', { className: 'top' },
      h('button', { type: 'button', className: 'where', onclick: () => fit(r.profile.filter((p) => p[0] >= c.start && p[0] <= c.end).map((p) => [p[2], p[3]])) }, c.streets.join(', ')),
      h('span', { className: 'num' }, `${feet(c.gain)} up`)),
    h('div', { className: 'soft' }, `${c.rating[0].toUpperCase() + c.rating.slice(1)}. ${near(c.length)} long, averages ${pct(c.grade)}, up to ${pct(c.maxGrade)}. Starts at ${miles(c.start)}.`),
    c.bypass && h('button', { type: 'button', className: 'plain', onclick: () => select({ ...c.bypass.route, id: 'detour' }) },
      `Go around: ${c.bypass.extraDistance > 15 ? `${near(c.bypass.extraDistance)} longer` : 'about the same distance'}, ${feet(c.bypass.gainSaved)} less climbing`),
    c.bypass === null && h('div', { className: 'soft' }, 'No flatter way around this one.')));
  const streets = r.streets.filter((x) => x.distance > 60).map((x) => x.name).filter((x, i, a) => x !== a[i - 1]);
  $('detail').replaceChildren(
    h('h2', {}, isDetour ? `Going around: ${miles(r.distance)}, ${feet(r.gain)} up` : 'What you’re signing up for'),
    isDetour ? h('button', { type: 'button', className: 'plain', onclick: () => select(state.result.routes.find((x) => x.recommended) ?? state.result.routes[0]) }, 'Back to the route choices') : '',
    h('p', { className: 'soft' }, `Takes about as much energy as ${miles(r.flatEquivalent)} on flat ground.${r.steepDistance > 30 ? ` ${near(r.steepDistance)} of it is steep uphill (8% or more).` : ''}${r.stairs > 10 ? ` Includes ${near(r.stairs)} of stairs.` : ''}${r.repeated > 100 ? ` ${near(r.repeated)} of it repeats streets you’ve already run.` : ''}`),
    chart(r), h('div', { id: 'readout' }),
    state.result.region !== regions[0].name && h('small', { className: 'soft' }, 'Terrain estimates can include buildings and trees, especially on short climbs.'),
    h('div', { className: 'legend' }, ...BANDS.map(([, color, name]) => h('span', {}, h('i', { style: `background:${color}` }), name)), h('span', {}, h('i', { style: `background:${DOWN}` }), 'Downhill')),
    h('h2', {}, r.climbs.length ? `${r.climbs.length} ${r.climbs.length === 1 ? 'hill' : 'hills'}` : 'No real hills'),
    h('ul', { className: 'hills' }, ...hills),
    h('h2', {}, 'Streets'), h('p', { className: 'soft' }, streets.join(', ')),
    h('div', { className: 'actions' },
      h('button', { type: 'button', className: 'main', onclick: () => {
        const url = URL.createObjectURL(new Blob([toGPX(r, `Runflat ${miles(r.distance)}`)], { type: 'application/gpx+xml' }));
        h('a', { href: url, download: 'runflat.gpx' }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      } }, 'Download GPX'),
      h('button', { type: 'button', onclick: async (e) => {
        const b = e.currentTarget;
        try { await navigator.clipboard.writeText(location.href); b.textContent = 'Copied'; } catch { b.textContent = 'Copy it from the address bar'; }
        setTimeout(() => { b.textContent = 'Copy link'; }, 1800);
      } }, 'Copy link')));
}

function chart(r) {
  const W = 360, H = 130, L = 34, B = 18, T = 8, p = r.profile, total = p.at(-1)[0] || 1;
  const hs = p.map((x) => x[1]), low = Math.min(...hs);
  const span = Math.max(Math.max(...hs) - low, 30); // at least ~100 ft tall, so flat routes look flat
  const x = (d) => L + (d / total) * (W - L - 4), y = (e) => H - B - ((e - low) / span) * (H - B - T);
  const svg = s('svg', { id: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Elevation profile: ${feet(r.gain)} of climbing over ${miles(r.distance)}` });
  for (const run of gradeRuns(p)) {
    const pts = p.slice(run.from, run.to + 1);
    svg.append(s('path', { d: `M${x(pts[0][0])},${H - B} ${pts.map((q) => `L${x(q[0]).toFixed(1)},${y(q[1]).toFixed(1)}`).join('')} L${x(pts.at(-1)[0])},${H - B}Z`, fill: run.color, stroke: run.color, 'stroke-width': 0.4 }));
  }
  svg.append(s('text', { x: L - 4, y: y(low + span) + 8, 'text-anchor': 'end' }, feet(low + span).replace(' ft', '')), s('text', { x: L - 4, y: H - B, 'text-anchor': 'end' }, feet(low)));
  const mi = total / 1609.344, every = [0.25, 0.5, 1, 2, 5, 10].find((k) => mi / k <= 6) ?? 20;
  for (let m = 0; m <= mi - every * 0.3; m += every) svg.append(s('text', { x: x(m * 1609.344), y: H - 4, 'text-anchor': m ? 'middle' : 'start' }, m ? String(m) : '0 mi'));
  const rule = s('line', { y1: T, y2: H - B, stroke: '#17211f', 'stroke-width': 1, visibility: 'hidden' });
  svg.append(rule);
  svg.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect(), d = Math.max(0, Math.min(1, (((e.clientX - box.left) / box.width) * W - L) / (W - L - 4))) * total;
    const i = Math.min(p.length - 1, Math.round((d / total) * (p.length - 1))), a = p[Math.max(0, i - 2)], b = p[Math.min(p.length - 1, i + 2)];
    const grade = (b[1] - a[1]) / (b[0] - a[0] || 1);
    rule.setAttribute('x1', x(p[i][0])); rule.setAttribute('x2', x(p[i][0])); rule.setAttribute('visibility', 'visible');
    cursor.setLngLat([p[i][2], p[i][3]]).addTo(map);
    $('readout').textContent = `${miles(p[i][0])}: ${feet(p[i][1])} elevation, ${Math.abs(grade) < 0.01 ? 'flat' : `${pct(Math.abs(grade))} ${grade > 0 ? 'uphill' : 'downhill'}`}`;
  });
  svg.addEventListener('pointerleave', () => { rule.setAttribute('visibility', 'hidden'); cursor.remove(); $('readout').textContent = ''; });
  return svg;
}

// ---------- the address bar holds the plan, so a link is all you need to share one ----------
function save() {
  const point = (p) => [p.lat.toFixed(5), p.lng.toFixed(5), ...(p.radius ? [p.radius] : [])].join(',') + (p.label ? `~${encodeURIComponent(p.label.replace(/[|~]/g, ' '))}` : '');
  const parts = [];
  if (state.stops.length) parts.push(`s=${state.stops.map(point).join('|')}`);
  if (state.avoid.length) parts.push(`avoid=${state.avoid.map(point).join('|')}`);
  if ($('loop').checked) parts.push('loop=1');
  if (loopMiles()) parts.push(`miles=${loopMiles()}`);
  if ($('stairs').checked) parts.push('stairs=1');
  if (!$('trails').checked) parts.push('trails=0');
  history.replaceState(null, '', parts.length ? `#${parts.join('&')}` : location.pathname);
}
function restore(hash) {
  const q = Object.fromEntries(hash.split('&').map((part) => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]));
  const decode = (t) => { try { return decodeURIComponent(t); } catch { return t; } };
  const points = (text = '') => text.split(/\||%7C/i).filter(Boolean).map((part) => { // some apps escape pasted links
    const [where, label] = part.split(/~|%7E/i), [lat, lng, radius] = decode(where).split(',').map(Number);
    return { lat, lng, radius: radius || undefined, label: label && decode(label) };
  }).filter((p) => Math.abs(p.lat) <= 85 && Math.abs(p.lng) <= 180);
  state.stops = points(q.s); state.avoid = points(q.avoid).map((p) => ({ ...p, radius: p.radius ?? 200 }));
  $('loop').checked = q.loop === '1'; $('distance').value = q.miles ?? ''; $('stairs').checked = q.stairs === '1'; $('trails').checked = q.trails !== '0';
}
function openPlan(hash) {
  resetSearch();
  online = false;
  restore(hash);
  if (state.stops.length) fit(state.stops.map(p => [p.lng, p.lat]), { maxZoom: 14 });
  changed();
}
addEventListener('hashchange', () => openPlan(location.hash.slice(1)));
openPlan(location.hash.slice(1));
