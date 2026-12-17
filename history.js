'use strict';
// Trip history panel, trip details, GPX export, and the offline map panel.

const fmtDate = (ms) => new Date(ms).toLocaleString(undefined, {
  weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const fmtTime = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
// Short title for the detail screen, e.g. "Wed, 16 Dec · 08:12".
const fmtTitle = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + fmtTime(ms);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function openPanel(id) {
  document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== id; });
  document.body.classList.add('panel-open');
}
function closePanels() {
  document.querySelectorAll('.panel').forEach((p) => { p.hidden = true; });
  document.body.classList.remove('panel-open');
  if (detailMap) { detailMap.remove(); detailMap = null; }
}

// ---- Trip list ----------------------------------------------------------------
async function showTrips() {
  openPanel('tripsPanel');
  const list = document.getElementById('tripList');
  list.innerHTML = '<p class="muted">Loading…</p>';
  const trips = (await DB.getAll('trips')).sort((a, b) => b.startedAt - a.startedAt);
  if (!trips.length) {
    list.innerHTML = '<p class="muted">No saved trips yet. Press Start, and Finish when you arrive: the trip is saved here.</p>';
    return;
  }
  list.innerHTML = trips.map((t) => `
    <button class="trip-row" data-id="${t.id}" type="button">
      <span class="trip-date">${esc(fmtDate(t.startedAt))}</span>
      <span class="trip-sum">
        <b>${(t.distanceM / 1000).toFixed(2)} km</b>
        <span>${fmtDuration(t.movingMs)} moving</span>
      </span>
      <span class="trip-speeds">avg ${t.avgKmh.toFixed(1)} km/h · max ${t.maxKmh.toFixed(1)} km/h</span>
    </button>`).join('');
  list.querySelectorAll('.trip-row').forEach((b) => b.addEventListener('click', () => showTrip(Number(b.dataset.id))));
}

// ---- Trip details -------------------------------------------------------------
let detailMap = null, detailTrip = null;

async function showTrip(id) {
  const t = await DB.get('trips', id);
  if (!t) return;
  detailTrip = t;
  openPanel('tripDetail');
  document.getElementById('detailTitle').textContent = fmtTitle(t.startedAt);
  const alts = t.points.map((p) => p.alt).filter((a) => a != null);
  const rows = [
    ['Distance', `${(t.distanceM / 1000).toFixed(2)} km`],
    ['Average speed', `${t.avgKmh.toFixed(1)} km/h`],
    ['Max speed', `${t.maxKmh.toFixed(1)} km/h`],
    ['Moving time', fmtDuration(t.movingMs)],
    ['Total time', fmtDuration(t.totalMs)],
    ['Stopped time', fmtDuration(Math.max(0, t.totalMs - t.movingMs))],
    ['Ended', sameDay(t.startedAt, t.endedAt) ? fmtTime(t.endedAt) : fmtTitle(t.endedAt)],
    ['Altitude', alts.length ? `${Math.round(Math.min(...alts))}–${Math.round(Math.max(...alts))} m` : '—'],
  ];
  document.getElementById('detailStats').innerHTML =
    rows.map(([k, v]) => `<div class="stat card"><span class="label">${k}</span><span class="value small">${esc(v)}</span></div>`).join('');
  if (detailMap) detailMap.remove();
  const mapEl = document.getElementById('detailMap');
  mapEl.innerHTML = '';
  detailMap = showRouteMap(mapEl, t.points);
  const m = detailMap;
  let spot = null;
  TripCharts.draw(document.getElementById('detailCharts'), document.getElementById('chartReadout'), t, (p) => {
    // Show where on the route the touched moment was.
    if (!m || !window.maplibregl) return;
    if (!p) { if (spot) { spot.remove(); spot = null; } return; }
    if (!spot) {
      const dotEl = document.createElement('div');
      dotEl.className = 'route-spot';
      spot = new maplibregl.Marker({ element: dotEl }).setLngLat([p.lon, p.lat]).addTo(m);
    } else spot.setLngLat([p.lon, p.lat]);
  });
}

function tripToGpx(t) {
  const iso = (ms) => new Date(ms).toISOString();
  const pts = t.points.map((p) =>
    `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">` +
    (p.alt != null ? `<ele>${p.alt.toFixed(1)}</ele>` : '') +
    `<time>${iso(p.t)}</time></trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Trip Speed" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Trip ${iso(t.startedAt)}</name><time>${iso(t.startedAt)}</time></metadata>
  <trk>
    <name>Trip ${esc(fmtDate(t.startedAt))}</name>
    <trkseg>
${pts}
    </trkseg>
  </trk>
</gpx>
`;
}

function gpxFileName(t) {
  const d = new Date(t.startedAt);
  const p = (n) => String(n).padStart(2, '0');
  return `trip-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.gpx`;
}

async function exportGpx() {
  if (!detailTrip) return;
  const name = gpxFileName(detailTrip);
  const file = new File([tripToGpx(detailTrip)], name, { type: 'application/gpx+xml' });
  // Prefer the phone's share sheet (save to Files, send to another app); fall back to a download.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function deleteTrip() {
  if (!detailTrip || !confirm('Delete this trip? This cannot be undone.')) return;
  await DB.delete('trips', detailTrip.id);
  detailTrip = null;
  if (detailMap) { detailMap.remove(); detailMap = null; }
  showTrips();
}

// ---- Live map screen ----------------------------------------------------------
function showMap() {
  openPanel('mapPanel');
  LiveMap.shown();
}

// ---- Offline maps panel -------------------------------------------------------
let offlinePlan = null;

async function showOffline() {
  openPanel('offlinePanel');
  const info = document.getElementById('offlineInfo');
  const btn = document.getElementById('offlineDownloadBtn');
  document.getElementById('offlineProgress').hidden = true;
  offlinePlan = OfflineMaps.plan();
  if (!offlinePlan) {
    info.textContent = 'The map has not loaded yet. Connect to the internet and try again.';
    btn.disabled = true;
  } else if (offlinePlan.tileCount > OFFLINE_LIMITS.tiles) {
    info.innerHTML = `The area on the map needs <b>${offlinePlan.tileCount.toLocaleString()}</b> map tiles; one download can have at most ${OFFLINE_LIMITS.tiles.toLocaleString()}. Close this, zoom the map in, and try again. You can download several areas one after another.`;
    btn.disabled = true;
  } else {
    info.innerHTML = `Download the area now visible on the map, at all zoom levels: <b>${offlinePlan.tileCount.toLocaleString()}</b> map tiles (at most 50 MB). You need an internet connection for the download.`;
    btn.disabled = false;
  }
  renderAreas();
  updateOfflineStatus();
}

// Is the area on the map stored for offline use? Checks all zoom levels when the area
// is small enough to download in one go, otherwise only what is drawn at the current zoom.
async function updateOfflineStatus() {
  const el = document.getElementById('offlineStatus');
  el.dataset.state = 'checking';
  el.textContent = 'Checking what is stored…';
  const full = offlinePlan && offlinePlan.tileCount <= OFFLINE_LIMITS.tiles;
  const urls = full ? offlinePlan.urls.slice(0, offlinePlan.tileCount) : OfflineMaps.viewTileUrls();
  if (!urls || !urls.length) { el.textContent = ''; return; }
  const { stored, total } = await OfflineMaps.coverage(urls);
  const where = full ? 'at all zoom levels' : 'at the current zoom';
  if (stored === total) {
    el.dataset.state = 'full';
    el.textContent = `✓ This area is available offline ${where}.`;
  } else if (stored) {
    el.dataset.state = 'part';
    el.textContent = `Partly available offline ${where}: ${stored.toLocaleString()} of ${total.toLocaleString()} map tiles stored.`;
  } else {
    el.dataset.state = 'none';
    el.textContent = `This area is not stored for offline use yet.`;
  }
  if (full && stored === total) document.getElementById('offlineDownloadBtn').disabled = true;
}

async function renderAreas() {
  const areas = OfflineMaps.savedAreas();
  const cached = await OfflineMaps.storageUsed();
  const el = document.getElementById('offlineAreas');
  el.innerHTML = (areas.length
    ? areas.map((a) => `<li>${esc(fmtDate(a.date))} — ${a.tiles.toLocaleString()} tiles, ${(a.bytes / 1048576).toFixed(1)} MB${a.complete ? '' : ' (incomplete)'}</li>`).join('')
    : '<li class="muted">No areas downloaded yet.</li>') +
    `<li class="muted">${cached.toLocaleString()} map files stored on this phone (includes areas you have viewed).</li>`;
}

async function startOfflineDownload() {
  if (!offlinePlan) return;
  const btn = document.getElementById('offlineDownloadBtn');
  const prog = document.getElementById('offlineProgress');
  const bar = prog.querySelector('progress');
  const txt = prog.querySelector('span');
  const cancelBtn = document.getElementById('offlineCancelBtn');
  btn.disabled = true;
  prog.hidden = false;
  cancelBtn.hidden = false;
  requestPersistentStorage();
  const r = await OfflineMaps.download(offlinePlan, (done, total, bytes) => {
    bar.max = total; bar.value = done;
    txt.textContent = `${done} / ${total} · ${(bytes / 1048576).toFixed(1)} MB`;
  });
  txt.textContent =
    r.stopReason === 'cancelled' ? 'Download cancelled.' :
    r.stopReason === 'size' ? 'Stopped at the 50 MB limit. Zoom in and download the rest as a separate area.' :
    r.failed ? `Done, but ${r.failed} files failed. Run the download again to fill the gaps.` :
    `Done: ${(r.bytes / 1048576).toFixed(1)} MB downloaded. This area works offline.`;
  cancelBtn.hidden = true;
  renderAreas();
  updateOfflineStatus();
}

async function clearOfflineMaps() {
  if (!confirm('Delete all downloaded and cached map data from this phone?')) return;
  await OfflineMaps.clearAll();
  renderAreas();
  updateOfflineStatus();
  document.getElementById('offlineDownloadBtn').disabled = !offlinePlan || offlinePlan.tileCount > OFFLINE_LIMITS.tiles;
}

// ---- Wiring -------------------------------------------------------------------
document.getElementById('tripsBtn').addEventListener('click', showTrips);
document.getElementById('offlineBtn').addEventListener('click', showOffline);
document.getElementById('mapBtn').addEventListener('click', showMap);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
  // The offline panel is opened from the map, so closing it goes back to the map.
  if (!document.getElementById('offlinePanel').hidden) showMap(); else closePanels();
}));
document.getElementById('detailBack').addEventListener('click', showTrips);
document.getElementById('gpxBtn').addEventListener('click', exportGpx);
document.getElementById('deleteTripBtn').addEventListener('click', deleteTrip);
document.getElementById('offlineDownloadBtn').addEventListener('click', startOfflineDownload);
document.getElementById('offlineCancelBtn').addEventListener('click', () => OfflineMaps.cancel());
document.getElementById('offlineClearBtn').addEventListener('click', clearOfflineMaps);
