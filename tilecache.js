'use strict';
// Shared by the page and the service worker (sw.js loads it with importScripts).
//
// OpenFreeMap publishes a new map version about once a week, and the version is part of
// every tile address: .../planet/20261214_190122_pt/14/9300/6010.pbf
// If tiles were stored under that full address, a tile saved last week could not be
// found once the app has learned this week's version, and the map would go blank offline.
// So vector tiles are stored under a version-free key (.../planet/_/14/9300/6010.pbf),
// with the version they came from in an "x-tile-version" header:
//   - online: a tile of an older version is replaced by the current one;
//   - offline: whatever version is stored is used.

const TileCache = {
  NAME: 'ofm-tiles',
  TILE_RE: /^https:\/\/tiles\.openfreemap\.org\/planet\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\.pbf$/,

  // {version, key} for a versioned vector tile address, null for anything else.
  parse(url) {
    const m = this.TILE_RE.exec(url);
    if (!m || m[1] === '_') return null;
    return { version: m[1], key: `https://tiles.openfreemap.org/planet/_/${m[2]}/${m[3]}/${m[4]}.pbf` };
  },

  // Store a fetched response; returns the number of bytes stored.
  async store(cache, url, res) {
    const p = this.parse(url);
    const body = await res.blob();
    if (!p) {
      await cache.put(url, new Response(body, { status: 200, headers: res.headers }));
      return body.size;
    }
    const headers = new Headers(res.headers);
    headers.set('x-tile-version', p.version);
    await cache.put(p.key, new Response(body, { status: 200, headers }));
    return body.size;
  },

  // Find a stored copy. current: true when it is exactly what was asked for.
  async lookup(cache, url) {
    const p = this.parse(url);
    if (!p) {
      const r = await cache.match(url, { ignoreVary: true });
      return r ? { res: r, current: true } : null;
    }
    let r = await cache.match(p.key, { ignoreVary: true });
    if (r) return { res: r, current: r.headers.get('x-tile-version') === p.version };
    r = await cache.match(url, { ignoreVary: true });   // stored by an older app version
    return r ? { res: r, current: true } : null;
  },

  // Is there any stored copy of this tile (any map version)?
  async has(cache, url) {
    return !!(await this.lookup(cache, url));
  },

  // Move tiles saved by older app versions (under full versioned addresses) to version-free keys.
  async migrate(cache) {
    const reqs = await cache.keys();
    let moved = 0;
    for (const req of reqs) {
      const p = this.parse(req.url);
      if (!p) continue;
      const res = await cache.match(req);
      if (res) {
        const have = await cache.match(p.key);
        if (!have) { await this.store(cache, req.url, res); moved++; }
      }
      await cache.delete(req);
    }
    return moved;
  },
};

if (typeof self !== 'undefined') self.TileCache = TileCache;
