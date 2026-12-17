'use strict';
// Speed / altitude chart for a saved trip: one chart, two y-axes
// (speed on the left, altitude on the right), elapsed trip time along the bottom.
// Touching / hovering moves a crosshair, shows the values, and reports the point
// so the route map can show where it was.

const TripCharts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const H = 180;                                   // plot height (px)
  const PAD = { top: 12, right: 46, bottom: 24, left: 36 };
  const STOP_GAP_MS = 10000;                       // longer gaps between points = standing still

  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  // Nice round axis ticks.
  function ticks(min, max, count) {
    const span = max - min || 1;
    const step0 = span / count;
    const mag = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
    const out = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
    return { values: out, step };
  }

  // Resample onto fixed time slots, so the x-axis is true time and long trips stay light.
  // Points are only stored after moving 5 m, so a slot with no points inside a long gap
  // (> STOP_GAP_MS between neighbours) means standing still.
  function resample(points, x0, x1, bins, valueOf, whenStopped) {
    const src = points.map((p, i) => ({ t: p.t, v: valueOf(p), i })).filter((p) => p.v != null);
    if (src.length < 2) return [];
    const out = [], dt = (x1 - x0) / bins;
    let j = 0;
    for (let b = 0; b < bins; b++) {
      const a = x0 + b * dt, z = a + dt, mid = a + dt / 2;
      while (j < src.length && src[j].t < a) j++;
      let k = j, sum = 0, n = 0;
      while (k < src.length && src[k].t < z) { sum += src[k].v; n++; k++; }
      const prev = src[j - 1], next = src[j];
      let v, i;
      if (n) { v = sum / n; i = src[j + Math.floor(n / 2)].i; }
      else if (!prev && !next) continue;
      else {
        const stopped = !prev || !next || next.t - prev.t > STOP_GAP_MS;
        v = stopped && whenStopped != null ? whenStopped : (prev || next).v;
        i = (prev || next).i;
      }
      out.push({ t: mid, v, i });
    }
    return out;
  }

  // Elapsed time since the trip started, e.g. 00:00:17 or 01:09:10.
  const fmtElapsed = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const p = (n) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  };
  const fmtClock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  // Axis range with round ticks; at least `minSpan` wide so a flat line is not blown up.
  function axis(vals, fixedMin, minSpan) {
    let lo = fixedMin ?? Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = fixedMin ?? mid - minSpan / 2; hi = lo + minSpan; }
    const t = ticks(lo, hi, 5);
    lo = Math.min(lo, t.values[0]);
    const last = t.values[t.values.length - 1];
    hi = last < hi ? last + t.step : last;
    const values = [];
    for (let v = Math.ceil(lo / t.step) * t.step; v <= hi + 1e-9; v += t.step) values.push(+v.toFixed(6));
    return { lo, hi, values, step: t.step };
  }
  const tickText = (v, step) => (step < 1 ? v.toFixed(step < 0.1 ? 2 : 1) : String(Math.round(v)));

  function draw(host, readout, trip, onPoint) {
    host.innerHTML = '';
    const pts = trip.points;
    if (pts.length < 2) { host.innerHTML = '<p class="muted small">Not enough data for a chart.</p>'; readout.textContent = ''; return; }
    const width = Math.max(260, host.clientWidth - 2);
    const x0 = trip.startedAt || pts[0].t;
    const x1 = Math.max(trip.endedAt || pts[pts.length - 1].t, pts[pts.length - 1].t);
    const bins = Math.min(300, Math.max(30, Math.round((x1 - x0) / 1000)));
    const speed = resample(pts, x0, x1, bins, (p) => p.kmh ?? 0, 0);
    const alt = resample(pts, x0, x1, bins, (p) => p.alt, null);
    const hasAlt = alt.length > 1;

    const sAx = axis(speed.map((p) => p.v), 0, 1);
    const aAx = hasAlt ? axis(alt.map((p) => p.v), null, 0.1) : null;

    const pw = width - PAD.left - PAD.right;
    const X = (t) => PAD.left + ((t - x0) / (x1 - x0 || 1)) * pw;
    const Ys = (v) => PAD.top + (1 - (v - sAx.lo) / (sAx.hi - sAx.lo || 1)) * H;
    const Ya = (v) => PAD.top + (1 - (v - aAx.lo) / (aAx.hi - aAx.lo || 1)) * H;

    const wrap = document.createElement('div');
    wrap.className = 'chart dual';
    const svgH = H + PAD.top + PAD.bottom;
    const svg = el('svg', { width, height: svgH, viewBox: `0 0 ${width} ${svgH}`, role: 'img', 'aria-label': 'Speed and altitude over the trip' }, wrap);

    // Grid follows the speed ticks; altitude labels sit on the same lines' heights.
    sAx.values.forEach((v) => {
      el('line', { x1: PAD.left, x2: width - PAD.right, y1: Ys(v), y2: Ys(v), class: 'grid' }, svg);
      el('text', { x: PAD.left - 6, y: Ys(v), class: 'axis-label speed', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, svg).textContent = tickText(v, sAx.step);
    });
    if (hasAlt) {
      aAx.values.forEach((v) => {
        el('text', { x: width - PAD.right + 6, y: Ya(v), class: 'axis-label alt', 'text-anchor': 'start', 'dominant-baseline': 'middle' }, svg).textContent = tickText(v, aAx.step);
      });
    }
    // X labels: elapsed time
    const n = width < 420 ? 3 : 6;   // ~55 px per label
    for (let k = 0; k <= n; k++) {
      const t = x0 + ((x1 - x0) * k) / n;
      el('text', { x: X(t), y: svgH - 6, class: 'axis-label', 'text-anchor': k === 0 ? 'start' : k === n ? 'end' : 'middle' }, svg).textContent = fmtElapsed(t - x0);
    }
    el('line', { x1: PAD.left, x2: width - PAD.right, y1: PAD.top + H, y2: PAD.top + H, class: 'baseline' }, svg);

    const path = (series, Y) => 'M' + series.map((p) => `${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' L');
    if (hasAlt) el('path', { d: path(alt, Ya), class: 'line alt' }, svg);
    el('path', { d: path(speed, Ys), class: 'line speed' }, svg);

    const hair = el('line', { y1: PAD.top, y2: PAD.top + H, class: 'hair', visibility: 'hidden' }, svg);
    const dotS = el('circle', { r: 4.5, class: 'hair-dot speed', visibility: 'hidden' }, svg);
    const dotA = el('circle', { r: 4.5, class: 'hair-dot alt', visibility: 'hidden' }, svg);

    // Legend: series ranges, like "0.0 ~ 131.0 km/h" and "159.0 ~ 828.0 m".
    // Ranges come from the recorded values (not the smoothed line), so they match the trip stats.
    const rng = (vals, d) => `${Math.min(...vals).toFixed(d)} ~ ${Math.max(...vals).toFixed(d)}`;
    const rawAlt = pts.map((p) => p.alt).filter((v) => v != null);
    const legend = document.createElement('div');
    legend.className = 'chart-legend';
    legend.innerHTML = `<span><i class="sw speed"></i>${rng([0, trip.maxKmh ?? 0, ...speed.map((p) => p.v)], 1)} km/h</span>` +
      (hasAlt ? `<span><i class="sw alt"></i>${rng(rawAlt, 1)} m</span>` : '<span class="muted">No altitude recorded</span>');
    wrap.appendChild(legend);
    host.appendChild(wrap);

    const idle = 'Touch the chart to see the values.';
    readout.textContent = idle;
    const nearest = (series, t) => series.reduce((b, p) => (Math.abs(p.t - t) < Math.abs(b.t - t) ? p : b), series[0]);

    const move = (e) => {
      const r = svg.getBoundingClientRect();
      const t = x0 + Math.min(Math.max((e.clientX - r.left - PAD.left) / pw, 0), 1) * (x1 - x0);
      const sp = nearest(speed, t);
      const x = X(sp.t);
      hair.setAttribute('x1', x); hair.setAttribute('x2', x); hair.setAttribute('visibility', 'visible');
      dotS.setAttribute('cx', x); dotS.setAttribute('cy', Ys(sp.v)); dotS.setAttribute('visibility', 'visible');
      let al = null;
      if (hasAlt) {
        al = nearest(alt, t);
        dotA.setAttribute('cx', x); dotA.setAttribute('cy', Ya(al.v)); dotA.setAttribute('visibility', 'visible');
      }
      readout.innerHTML = `<b>${fmtElapsed(sp.t - x0)}</b> (${fmtClock(sp.t)}) · ${sp.v.toFixed(0)} km/h` + (al ? ` · ${Math.round(al.v)} m` : '');
      onPoint && onPoint(pts[Math.min(sp.i, pts.length - 1)]);
    };
    const leave = () => {
      [hair, dotS, dotA].forEach((n2) => n2.setAttribute('visibility', 'hidden'));
      readout.textContent = idle;
      onPoint && onPoint(null);
    };
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerleave', leave);
    svg.addEventListener('pointercancel', leave);
  }

  return { draw };
})();
