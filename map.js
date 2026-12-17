'use strict';
// Live map (MapLibre + OpenFreeMap vector tiles) and offline area downloads.

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const TILE_CACHE = 'ofm-tiles';                 // must match sw.js
const OFFLINE_LIMITS = { tiles: 3000, bytes: 50 * 1024 * 1024, parallel: 4 }; // OpenFreeMap terms
// Glyph ranges to keep offline: Latin, Latin extended, Cyrillic, punctuation.
const GLYPH_RANGES = ['0-255', '256-511', '1024-1279', '8192-8447'];

const LiveMap = (() => {
  let map = null, marker = null, markerEl = null, follow = true, ready = false;
  let pendingPos = null;

  function init() {
    if (!window.maplibregl) {
      document.getElementById('map').innerHTML =
        '<p class="map-msg">Map could not load. Speed and trip stats still work.</p>';
      return;
    }
    map = new maplibregl.Map({
      container: 'map',
      style: MAP_STYLE,
      center: [23.32, 42.70],
      zoom: 2,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    map.on('dragstart', () => setFollow(false));
    map.on('load', () => {
      ready = true;
      if (pendingPos) update(pendingPos.pos, pendingPos.heading);
    });

    markerEl = document.createElement('div');
    markerEl.className = 'pos-marker';
    markerEl.innerHTML = '<div class="arrow"></div><div class="dot"></div>';

    document.getElementById('recenterBtn').addEventListener('click', () => {
      setFollow(true);
      if (lastPos) map.easeTo({ center: [lastPos.lon, lastPos.lat], zoom: Math.max(map.getZoom(), 15) });
    });
    setFollow(true);
  }

  function setFollow(on) {
    follow = on;
    document.getElementById('recenterBtn').classList.toggle('following', on);
  }

  function update(pos, heading) {
    if (!map) return;
    if (!ready) { pendingPos = { pos, heading }; return; }
    const ll = [pos.lon, pos.lat];
    markerEl.classList.toggle('has-heading', heading != null);
    if (!marker) {
      marker = new maplibregl.Marker({ element: markerEl, rotationAlignment: 'map' }).setLngLat(ll).addTo(map);
      map.jumpTo({ center: ll, zoom: 15 });
    } else {
      marker.setLngLat(ll);
      if (follow) map.easeTo({ center: ll, duration: 500 });
    }
    marker.setRotation(heading ?? 0);
  }

  // The map lives on its own screen: fix its size and jump to the current position when shown.
  function shown() {
    if (!map) return;
    map.resize();
    if (follow && lastPos) map.jumpTo({ center: [lastPos.lon, lastPos.lat] });
  }

  return { init, update, shown, get map() { return map; } };
})();

// ---- Route map for a saved trip ---------------------------------------------
function showRouteMap(container, points) {
  if (!window.maplibregl || !points.length) {
    container.innerHTML = '<p class="map-msg">No route recorded.</p>';
    return null;
  }
  const coords = points.map((p) => [p.lon, p.lat]);
  // Credits are shown as text under this map, so the map keeps only the small ⓘ button.
  const m = new maplibregl.Map({ container, style: MAP_STYLE, center: coords[0], zoom: 13, attributionControl: false });
  m.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  m.once('idle', () => container.querySelectorAll('.maplibregl-compact-show').forEach((el) => el.classList.remove('maplibregl-compact-show')));
  m.on('load', () => {
    m.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } } });
    m.addLayer({ id: 'route-casing', type: 'line', source: 'route', paint: { 'line-color': '#ffffff', 'line-width': 7 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
    m.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#1f7ae0', 'line-width': 4 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
    const b = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    m.resize();
    m.fitBounds(b, { padding: { top: 40, bottom: 40, left: 30, right: 40 }, maxZoom: 16, duration: 0 });
    new maplibregl.Marker({ color: '#1f9d55' }).setLngLat(coords[0]).addTo(m);
    new maplibregl.Marker({ color: '#e5484d' }).setLngLat(coords[coords.length - 1]).addTo(m);
  });
  return m;
}

// ---- Offline map download ---------------------------------------------------
const OfflineMaps = (() => {
  const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
  const lat2y = (lat, z) => {
    const r = (Math.max(Math.min(lat, 85.05), -85.05) * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
  };

  function tileUrlsFor(bounds, template, minZ, maxZ) {
    const urls = [];
    for (let z = minZ; z <= maxZ; z++) {
      const x1 = lon2x(bounds.getWest(), z), x2 = lon2x(bounds.getEast(), z);
      const y1 = lat2y(bounds.getNorth(), z), y2 = lat2y(bounds.getSouth(), z);
      for (let x = x1; x <= x2; x++) {
        for (let y = y1; y <= y2; y++) {
          urls.push(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
        }
      }
    }
    return urls;
  }

  // Every URL the map needs to draw the visible area at all zoom levels.
  function plan() {
    const map = LiveMap.map;
    if (!map || !map.isStyleLoaded()) return null;
    const style = map.getStyle();
    const bounds = map.getBounds();
    const urls = [];
    for (const [id, src] of Object.entries(style.sources)) {
      const s = map.getSource(id);
      const tiles = (s && s.tiles) || src.tiles;
      if (!tiles || !tiles.length) continue;
      const maxZ = Math.min(s.maxzoom ?? src.maxzoom ?? 14, 14);
      urls.push(...tileUrlsFor(bounds, tiles[0], 0, maxZ));
    }
    const tileCount = urls.length;
    // Fonts for labels, so names still show offline.
    const fonts = new Set();
    for (const l of style.layers) {
      const f = l.layout && l.layout['text-font'];
      if (Array.isArray(f) && f.every((x) => typeof x === 'string')) fonts.add(f.join(','));
    }
    if (style.glyphs) {
      for (const f of fonts) for (const r of GLYPH_RANGES) {
        urls.push(style.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', r));
      }
    }
    return { urls, tileCount, bounds: bounds.toArray(), zoom: map.getZoom() };
  }

  let abortCtl = null;

  async function download(p, onProgress) {
    abortCtl = new AbortController();
    const cache = await caches.open(TILE_CACHE);
    let done = 0, bytes = 0, failed = 0, i = 0;
    let stopReason = null;

    async function worker() {
      while (i < p.urls.length && !stopReason) {
        const url = p.urls[i++];
        try {
          if (!(await cache.match(url, { ignoreVary: true }))) {
            const res = await fetch(url, { signal: abortCtl.signal, mode: 'cors' });
            if (res.ok) {
              const blob = await res.clone().blob();
              bytes += blob.size;
              await cache.put(url, res);
              if (bytes > OFFLINE_LIMITS.bytes) stopReason = 'size';
            } else if (res.status !== 204 && res.status !== 404) failed++;
          }
        } catch (e) {
          if (e.name === 'AbortError') { stopReason = 'cancelled'; break; }
          failed++;
        }
        done++;
        onProgress(done, p.urls.length, bytes);
      }
    }
    await Promise.all(Array.from({ length: OFFLINE_LIMITS.parallel }, worker));
    abortCtl = null;

    if (stopReason !== 'cancelled') {
      const areas = savedAreas();
      areas.push({ date: Date.now(), bounds: p.bounds, tiles: p.tileCount, bytes, complete: !stopReason && failed === 0 });
      localStorage.setItem('offlineAreas', JSON.stringify(areas));
    }
    return { done, bytes, failed, stopReason };
  }

  function cancel() { if (abortCtl) abortCtl.abort(); }

  function savedAreas() {
    try { return JSON.parse(localStorage.getItem('offlineAreas')) || []; } catch (_) { return []; }
  }

  async function clearAll() {
    await caches.delete(TILE_CACHE);
    localStorage.removeItem('offlineAreas');
  }

  async function storageUsed() {
    try {
      const cache = await caches.open(TILE_CACHE);
      const keys = await cache.keys();
      return keys.length;
    } catch (_) { return 0; }
  }

  return { plan, download, cancel, savedAreas, clearAll, storageUsed };
})();
