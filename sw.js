// Keeps the app working offline.
//  - App files: network first, cached copy when offline.
//  - Map data from OpenFreeMap: map tiles, fonts and icons are cached the first time
//    they load (cache first), so areas you have viewed or downloaded work offline.
//    Vector tiles are kept independent of the weekly map version (see tilecache.js):
//    offline, a tile from an older map version is used instead of a blank map.
//    Map style files are network first, so map updates still arrive when online.
importScripts('tilecache.js');
const SHELL_CACHE = 'trip-speed-v10';
const TILE_CACHE = TileCache.NAME;
const MAP_HOST = 'tiles.openfreemap.org';
const SHELL = [
  './', 'index.html', 'style.css', 'tilecache.js', 'store.js', 'map.js', 'app.js', 'charts.js', 'history.js',
  'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => k !== SHELL_CACHE && k !== TILE_CACHE)
        .map((k) => caches.delete(k))))
      .then(() => caches.open(TILE_CACHE).then((c) => TileCache.migrate(c)))
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

async function networkFirst(req, cacheName) {
  try {
    const res = await fetch(req);
    if (res.ok) {
      const copy = res.clone();
      caches.open(cacheName).then((c) => c.put(req, copy));
    }
    return res;
  } catch (err) {
    const hit = await caches.match(req, { ignoreVary: true });
    if (hit) return hit;
    throw err;
  }
}

// Mark where a response came from, so the page can count only new downloads.
function tagged(res, how) {
  const headers = new Headers(res.headers);
  headers.set('x-sw-cache', how);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Map tiles, fonts, icons: stored copy first. For tiles, a stored copy of an older map
// version is refreshed when online, and used as-is when the network is not reachable.
async function mapAsset(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await TileCache.lookup(cache, req.url);
  if (hit && hit.current) return tagged(hit.res, 'hit');
  try {
    const res = await fetch(req);
    if (res.ok) {
      await TileCache.store(cache, req.url, res.clone());
      return tagged(res, 'stored');
    }
    if (hit) return tagged(hit.res, 'older-version');
    return res;
  } catch (err) {
    if (hit) return tagged(hit.res, 'older-version');
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname === MAP_HOST) {
    // Tiles (.pbf/.png), fonts and sprites never change at the same URL.
    const isAsset = /\.(pbf|png|json)$/.test(url.pathname) && !url.pathname.startsWith('/styles/') && url.pathname !== '/planet';
    e.respondWith(isAsset ? mapAsset(e.request) : networkFirst(e.request, TILE_CACHE));
    return;
  }
  e.respondWith(networkFirst(e.request, SHELL_CACHE));
});
