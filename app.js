'use strict';

// ---- Settings ---------------------------------------------------------------
const MOVING_THRESHOLD_KMH = 2;   // below this the device counts as stopped
const MAX_ACCURACY_M = 35;        // fixes worse than this are not used for distance
const ROUTE_POINT_MIN_M = 5;      // store a route point once you have moved this far
const SAVE_EVERY_MS = 5000;       // how often the running trip is saved to the phone

// ---- Helpers ----------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

function haversine(a, b) {
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function bearing(a, b) {
  const y = Math.sin(toRad(b.lon - a.lon)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lon - a.lon));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function compass(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

// ---- State ------------------------------------------------------------------
const trip = {
  status: 'idle',          // idle | running | paused
  segmentStart: 0,         // when the current running segment began
  elapsedBefore: 0,        // total running time of earlier segments
  movingMs: 0,
  distanceM: 0,
  maxKmh: 0,
  lastFix: null,           // last fix used for trip accounting
  startedAt: 0,            // wall-clock time of the first Start
  points: [],              // recorded route: {lat, lon, alt, t, kmh}
};

let lastPos = null;        // last fix of any kind (for display / bearing fallback)
let currentKmh = 0;
let lastHeading = null;

// ---- Speed readout ---------------------------------------------------------
function renderSpeed(kmh) {
  $('speedValue').textContent = kmh < 10 ? kmh.toFixed(1) : Math.round(kmh);
}

// ---- Location handling ------------------------------------------------------
function onPosition(p) {
  const c = p.coords;
  const pos = {
    lat: c.latitude, lon: c.longitude, acc: c.accuracy,
    alt: c.altitude, t: p.timestamp || Date.now(),
  };

  // Current speed: prefer the device's own reading, fall back to distance / time.
  let kmh = null;
  if (c.speed != null && !Number.isNaN(c.speed)) kmh = c.speed * 3.6;
  else if (lastPos && pos.t > lastPos.t) kmh = (haversine(lastPos, pos) / ((pos.t - lastPos.t) / 1000)) * 3.6;
  if (kmh == null || !Number.isFinite(kmh) || kmh < 0) kmh = 0;
  currentKmh = kmh;
  const moving = kmh >= MOVING_THRESHOLD_KMH;

  // Heading: device heading when moving, otherwise bearing between fixes, otherwise keep last.
  if (moving) {
    if (c.heading != null && !Number.isNaN(c.heading)) lastHeading = c.heading;
    else if (lastPos && haversine(lastPos, pos) > 3) lastHeading = bearing(lastPos, pos);
  }

  if (trip.status === 'running') accountTrip(pos, kmh, moving);
  lastPos = pos;

  setGps(pos.acc <= MAX_ACCURACY_M ? 'ok' : 'weak',
    pos.acc <= MAX_ACCURACY_M ? 'GPS OK' : 'GPS weak');
  render();
  LiveMap.update(pos, lastHeading);
}

function accountTrip(pos, kmh, moving) {
  const prev = trip.lastFix;
  if (prev) {
    const dt = pos.t - prev.t;
    if (dt > 0 && moving) trip.movingMs += dt;
    if (moving && pos.acc <= MAX_ACCURACY_M) trip.distanceM += haversine(prev, pos);
  }
  if (pos.acc <= MAX_ACCURACY_M && kmh > trip.maxKmh) trip.maxKmh = kmh;
  trip.lastFix = pos;

  const lastPt = trip.points[trip.points.length - 1];
  if (pos.acc <= MAX_ACCURACY_M && (!lastPt || haversine(lastPt, pos) >= ROUTE_POINT_MIN_M)) {
    trip.points.push({ lat: pos.lat, lon: pos.lon, alt: pos.alt, t: pos.t, kmh: Math.round(kmh * 10) / 10 });
  }
  saveActiveTrip();
}

// ---- Saving on the phone ----------------------------------------------------
let lastSave = 0;
function saveActiveTrip(force) {
  if (trip.status === 'idle') return;
  const now = Date.now();
  if (!force && now - lastSave < SAVE_EVERY_MS) return;
  lastSave = now;
  DB.put('state', {
    key: 'activeTrip',
    savedAt: now,
    elapsedMs: totalMs(),
    movingMs: trip.movingMs,
    distanceM: trip.distanceM,
    maxKmh: trip.maxKmh,
    startedAt: trip.startedAt,
    points: trip.points,
  }).catch(() => {});
}

// If the app was closed or killed during a trip, bring the trip back (paused).
async function restoreActiveTrip() {
  try {
    const s = await DB.get('state', 'activeTrip');
    if (!s || trip.status !== 'idle') return;
    Object.assign(trip, {
      status: 'paused', elapsedBefore: s.elapsedMs, movingMs: s.movingMs,
      distanceM: s.distanceM, maxKmh: s.maxKmh, startedAt: s.startedAt,
      points: s.points || [], lastFix: null,
    });
    render();
    toast('Your unfinished trip was restored. Press Resume to continue.');
  } catch (_) { /* ignore */ }
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

function onPositionError(err) {
  const msg = {
    1: 'Location permission denied',
    2: 'Position unavailable',
    3: 'GPS timeout',
  }[err.code] || 'GPS error';
  setGps('error', msg);
}

function setGps(state, text) {
  const el = $('gpsStatus');
  el.dataset.state = state;
  el.textContent = text;
}

function startWatching() {
  if (!('geolocation' in navigator)) {
    setGps('error', 'No GPS in this browser');
    return;
  }
  navigator.geolocation.watchPosition(onPosition, onPositionError, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 20000,
  });
}

// ---- Trip controls ----------------------------------------------------------
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (_) { /* not supported or refused: ignore */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && trip.status === 'running') keepAwake(true);
  if (document.visibilityState === 'hidden') saveActiveTrip(true);
});

function totalMs() {
  return trip.elapsedBefore + (trip.status === 'running' ? Date.now() - trip.segmentStart : 0);
}

function startOrPause() {
  if (trip.status === 'running') {
    trip.elapsedBefore = totalMs();
    trip.status = 'paused';
    trip.lastFix = null;
    keepAwake(false);
  } else {
    if (trip.status === 'idle') { trip.startedAt = Date.now(); requestPersistentStorage(); }
    trip.segmentStart = Date.now();
    trip.status = 'running';
    trip.lastFix = null;   // do not count distance travelled while paused
    keepAwake(true);
  }
  render();
  saveActiveTrip(true);
}

async function finishTrip() {
  const hasData = trip.distanceM > 0 || trip.movingMs > 0;
  if (!confirm(hasData ? 'Finish and save this trip?' : 'Nothing was recorded. Clear this trip?')) return;
  const total = totalMs();
  if (hasData) {
    const movingH = trip.movingMs / 3600000;
    try {
      await DB.put('trips', {
        id: trip.startedAt,
        startedAt: trip.startedAt,
        endedAt: Date.now(),
        distanceM: trip.distanceM,
        movingMs: trip.movingMs,
        totalMs: total,
        maxKmh: trip.maxKmh,
        avgKmh: movingH > 0 ? trip.distanceM / 1000 / movingH : 0,
        points: trip.points,
      });
    } catch (e) {
      alert('The trip could not be saved: ' + e.message);
      return;
    }
  }
  await DB.delete('state', 'activeTrip').catch(() => {});
  Object.assign(trip, {
    status: 'idle', segmentStart: 0, elapsedBefore: 0, movingMs: 0,
    distanceM: 0, maxKmh: 0, lastFix: null, startedAt: 0, points: [],
  });
  keepAwake(false);
  render();
  if (hasData) toast('Trip saved. Open Trips to see it.');
}

// ---- Rendering --------------------------------------------------------------
function render() {
  renderSpeed(currentKmh);

  const movingH = trip.movingMs / 3600000;
  const avg = movingH > 0 ? trip.distanceM / 1000 / movingH : 0;
  $('avgSpeed').textContent = avg.toFixed(1);
  $('maxSpeed').textContent = trip.maxKmh.toFixed(1);
  $('movingTime').textContent = fmtDuration(trip.movingMs);
  $('totalTime').textContent = fmtDuration(totalMs());
  $('distance').textContent = (trip.distanceM / 1000).toFixed(2);

  if (lastPos) {
    $('lonlat').textContent = `${lastPos.lon.toFixed(6)};${lastPos.lat.toFixed(6)}`;
    $('altitude').textContent = lastPos.alt != null ? Math.round(lastPos.alt) : '—';
    $('accuracy').textContent = Math.round(lastPos.acc);
  }
  const arrow = $('headingArrow');
  if (lastHeading != null) {
    $('heading').textContent = `${Math.round(lastHeading)}° ${compass(lastHeading)}`;
    // the ➤ glyph points east, so rotate by heading − 90°
    arrow.style.transform = `rotate(${lastHeading - 90}deg)`;
    arrow.classList.remove('hidden');
  } else {
    arrow.classList.add('hidden');
  }

  const btn = $('startBtn');
  const stateEl = $('tripState');
  stateEl.dataset.state = trip.status;
  if (trip.status === 'running') {
    btn.textContent = 'Pause'; btn.classList.add('pause');
    stateEl.textContent = 'Trip running';
  } else {
    btn.textContent = trip.status === 'paused' ? 'Resume' : 'Start';
    btn.classList.remove('pause');
    stateEl.textContent = trip.status === 'paused' ? 'Trip paused' : 'Trip not started';
  }
  $('finishBtn').disabled = trip.status === 'idle';
}

// ---- Boot -------------------------------------------------------------------
$('startBtn').addEventListener('click', startOrPause);
$('finishBtn').addEventListener('click', finishTrip);
setInterval(() => { if (trip.status === 'running') $('totalTime').textContent = fmtDuration(totalMs()); }, 1000);

LiveMap.init();
render();
startWatching();
restoreActiveTrip();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
