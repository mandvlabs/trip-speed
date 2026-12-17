// Keeps the app working offline.
//  - App files: network first, cached copy when offline.
//  - Map data from OpenFreeMap: map tiles, fonts and icons are cached the first time
//    they load (cache first), so areas you have viewed or downloaded work offline.
//    Map style files are network first, so map updates still arrive when online.
const SHELL_CACHE = 'trip-speed-v9';
const TILE_CACHE = 'ofm-tiles';   // must match map.js
const MAP_HOST = 'tiles.openfreemap.org';
const SHELL = [
  './', 'index.html', 'style.css', 'store.js', 'map.js', 'app.js', 'charts.js', 'history.js',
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

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname === MAP_HOST) {
    // Tiles (.pbf/.png), fonts and sprites never change at the same URL.
    const isAsset = /\.(pbf|png|json)$/.test(url.pathname) && !url.pathname.startsWith('/styles/') && url.pathname !== '/planet';
    e.respondWith(isAsset ? cacheFirst(e.request, TILE_CACHE) : networkFirst(e.request, TILE_CACHE));
    return;
  }
  e.respondWith(networkFirst(e.request, SHELL_CACHE));
});
