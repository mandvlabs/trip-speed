'use strict';

// ---- Settings ---------------------------------------------------------------
const MOVING_THRESHOLD_KMH = 2;   // below this the device counts as stopped
const MAX_ACCURACY_M = 35;        // fixes worse than this are not used for distance
const GAUGE_SCALES = [40, 80, 160, 240, 320];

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
};

let lastPos = null;        // last fix of any kind (for display / bearing fallback)
let currentKmh = 0;
let lastHeading = null;

// ---- Gauge ------------------------------------------------------------------
const G = { cx: 150, cy: 150, r: 112, start: -135, sweep: 270 };
let gaugeMax = 0;

function polar(angleDeg, r) {
  const a = toRad(angleDeg);
  return [G.cx + r * Math.sin(a), G.cy - r * Math.cos(a)];
}

function arcPath(fromDeg, toDegAngle, r) {
  const [x1, y1] = polar(fromDeg, r);
  const [x2, y2] = polar(toDegAngle, r);
  const large = toDegAngle - fromDeg > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function buildGauge(max) {
  gaugeMax = max;
  $('gaugeTrack').setAttribute('d', arcPath(G.start, G.start + G.sweep, G.r));
  const ticks = $('gaugeTicks');
  ticks.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';
  const minorCount = 40;
  for (let i = 0; i <= minorCount; i++) {
    const major = i % 5 === 0;
    const ang = G.start + (G.sweep * i) / minorCount;
    const [x1, y1] = polar(ang, G.r - 14);
    const [x2, y2] = polar(ang, G.r - (major ? 28 : 21));
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', x1); line.setAttribute('y1', y1);
    line.setAttribute('x2', x2); line.setAttribute('y2', y2);
    line.setAttribute('class', major ? 'tick major' : 'tick');
    ticks.appendChild(line);
    if (major) {
      const [lx, ly] = polar(ang, G.r - 42);
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', lx); t.setAttribute('y', ly);
      t.setAttribute('class', 'tick-label');
      t.textContent = Math.round((max * i) / minorCount);
      ticks.appendChild(t);
    }
  }
}

function renderGauge(kmh) {
  const needed = Math.max(kmh, trip.maxKmh) * 1.05;
  const scale = GAUGE_SCALES.find((s) => s >= needed) || GAUGE_SCALES[GAUGE_SCALES.length - 1];
  if (scale !== gaugeMax) buildGauge(scale);
  const frac = Math.min(kmh / gaugeMax, 1);
  const ang = G.start + G.sweep * frac;
  $('gaugeFill').setAttribute('d', frac > 0.002 ? arcPath(G.start, ang, G.r) : '');
  $('needle').style.transform = `rotate(${ang}deg)`;
  $('speedValue').textContent = kmh < 10 ? kmh.toFixed(1) : Math.round(kmh);
}

// ---- Map --------------------------------------------------------------------
let map = null, marker = null, accuracyCircle = null, follow = true;

function initMap() {
  if (!window.L) {
    $('map').innerHTML = '<p style="padding:16px;color:var(--muted)">Map could not load (offline?). Stats still work.</p>';
    return;
  }
  map = L.map('map', { zoomControl: true, attributionControl: true }).setView([0, 0], 2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  map.on('dragstart', () => setFollow(false));
  $('recenterBtn').addEventListener('click', () => {
    setFollow(true);
    if (lastPos) map.setView([lastPos.lat, lastPos.lon], Math.max(map.getZoom(), 16));
  });
  setFollow(true);
}

function setFollow(on) {
  follow = on;
  $('recenterBtn').classList.toggle('following', on);
}

function updateMap(pos, heading) {
  if (!map) return;
  const ll = [pos.lat, pos.lon];
  const html = `<div class="pos-marker" style="transform:rotate(${heading ?? 0}deg)">` +
    (heading != null ? '<div class="arrow"></div>' : '') + '<div class="dot"></div></div>';
  const icon = L.divIcon({ className: '', html, iconSize: [28, 28], iconAnchor: [14, 14] });
  if (!marker) {
    marker = L.marker(ll, { icon, interactive: false }).addTo(map);
    accuracyCircle = L.circle(ll, { radius: pos.acc || 0, weight: 1, fillOpacity: 0.1 }).addTo(map);
    map.setView(ll, 16);
  } else {
    marker.setLatLng(ll).setIcon(icon);
    accuracyCircle.setLatLng(ll).setRadius(pos.acc || 0);
    if (follow) map.panTo(ll, { animate: true });
  }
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
  updateMap(pos, lastHeading);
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
    trip.segmentStart = Date.now();
    trip.status = 'running';
    trip.lastFix = null;   // do not count distance travelled while paused
    keepAwake(true);
  }
  render();
}

function resetTrip() {
  if (trip.status === 'running' && !confirm('Reset the current trip?')) return;
  Object.assign(trip, {
    status: 'idle', segmentStart: 0, elapsedBefore: 0, movingMs: 0,
    distanceM: 0, maxKmh: 0, lastFix: null,
  });
  keepAwake(false);
  render();
}

// ---- Rendering --------------------------------------------------------------
function render() {
  renderGauge(currentKmh);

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
  $('resetBtn').disabled = trip.status === 'idle';
}

// ---- Boot -------------------------------------------------------------------
$('startBtn').addEventListener('click', startOrPause);
$('resetBtn').addEventListener('click', resetTrip);
setInterval(() => { if (trip.status === 'running') $('totalTime').textContent = fmtDuration(totalMs()); }, 1000);

buildGauge(GAUGE_SCALES[1]);
initMap();
render();
startWatching();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
