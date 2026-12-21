// Fingerprint Bloom: a field of outlined triangles whose shape is seeded by a report fingerprint.
// Colour carries meaning, nothing else:
//   violet tints = the contract itself (shape = fingerprint)
//   amber        = a tendril + node for every account that can still change it
//   teal sparks  = no controller found in standard checks
// Motion carries meaning too:
//   a "read line" sweeps down when a new receipt arrives — particles re-home as the line passes (a block being read)
//   signals travel along each amber tendril into the bloom (control flowing in)
// Canvas 2D, batched strokes per colour, paused off-screen, one still frame under reduced motion.

import { plainRole } from '/js/receipt.js';
const BODY = ['#8052ff', '#6d5bff', '#a78bfa', '#4b3a99'];
const AMBER = '#ffb829';
const TEAL = '#1fae92';
const DIM_AMBER = '#7a5a1c';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seedFrom(hex) {
  const h = (hex || '').replace(/[^0-9a-f]/gi, '').padEnd(8, '7');
  let s = 0;
  for (let i = 0; i < h.length; i += 8) s ^= parseInt(h.slice(i, i + 8), 16);
  return s >>> 0;
}

/** Shape parameters from a fingerprint: low-order harmonics → an organic, lobed outline. */
function shapeFrom(fp) {
  const rnd = mulberry32(seedFrom(fp));
  const harm = [];
  for (let k = 2; k <= 7; k++) harm.push({ k, a: (k === 2 ? 0.12 : 0.03) + rnd() * (k === 2 ? 0.12 : 0.08), p: rnd() * Math.PI * 2 });
  return { harm, tilt: rnd() * Math.PI, squash: 0.8 + rnd() * 0.15, rnd };
}
const radiusAt = (s, th) => 1 + s.harm.reduce((acc, h) => acc + h.a * Math.cos(h.k * th + h.p), 0);
const tri = (ctx, x, y, s, rot) => { for (let v = 0; v < 3; v++) { const a = rot + v * 2.094; const px = x + Math.cos(a) * s, py = y + Math.sin(a) * s; v ? ctx.lineTo(px, py) : ctx.moveTo(px, py); } ctx.closePath(); };

export class Bloom {
  /** opts.labels: true = draw controller labels on canvas; false = caller renders them (mobile list). */
  constructor(canvas, { count = 2600, reduced = false, labels = true, hull = false } = {}) {
    this.c = canvas; this.ctx = canvas.getContext('2d');
    this.count = count; this.reduced = reduced; this.labels = labels; this.hull = hull;
    this.ps = []; this.nodes = []; this.mouse = { x: -1e4, y: -1e4 };
    this.t0 = performance.now(); this.running = false; this.visible = true; this.highlight = null;
    this.resize();
    const rnd = mulberry32(7);
    for (let i = 0; i < count; i++) {
      this.ps.push({
        x: rnd() * this.w, y: rnd() * this.h, vx: 0, vy: 0, hx: this.w / 2, hy: this.h / 2, delay: 0,
        size: 1.5 + rnd() ** 3 * 4, rot: rnd() * 6.28, spin: (rnd() - 0.5) * 0.6,
        col: BODY[(rnd() * BODY.length) | 0], role: 'body', phase: rnd() * 6.28, a: rnd(),
      });
    }
    new ResizeObserver(() => { const w = this.w, h = this.h; this.resize(); if (this.report && (Math.abs(w - this.w) > 2 || Math.abs(h - this.h) > 2)) this.layout(this.report, true); else if (this.reduced && this.report) this.frame(performance.now(), true); }).observe(canvas);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.start(); });
    // Labels are measured in Martian Mono: lay out again once the font is in, so they never clip.
    document.fonts?.ready.then(() => { if (this.report) this.layout(this.report, true); });
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; if (this.visible) { this.start(); if (this.reduced && this.report) this.frame(performance.now(), true); } }).observe(canvas);
    canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.mouse.x = e.clientX - r.left; this.mouse.y = e.clientY - r.top; });
    canvas.addEventListener('pointerleave', () => { this.mouse.x = this.mouse.y = -1e4; });
    canvas.addEventListener('pointerdown', () => { this.pulse = performance.now(); });
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.c.getBoundingClientRect();
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.c.width = Math.round(this.w * dpr); this.c.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Lay particles out for a report. instant = no read-line sweep (resize). */
  layout(report, instant = false) {
    this.report = report;
    const s = shapeFrom(report.fingerprint);
    const cx = this.w * (this.cxRatio ?? 0.5), cy = this.h * (this.cyRatio ?? 0.5);
    const R = Math.min(this.w, this.h) * (this.rRatio || 0.34);
    const ctrls = controllersOf(report);
    const ctx = this.ctx;
    ctx.font = '500 11px "Martian Mono", ui-monospace, monospace';
    // Controller nodes sit outside the bloom; labels are kept fully inside the canvas.
    this.nodes = ctrls.map((c, i) => {
      const th = (this.nodeAngle ?? s.tilt + Math.PI * 0.9) + (i - (ctrls.length - 1) / 2) * 0.75;
      const rr = R * (radiusAt(s, th) + 0.55);
      let x = cx + Math.cos(th) * rr, y = cy + Math.sin(th) * rr * s.squash;
      const right = x > cx;
      const lw = this.labels ? Math.max(ctx.measureText(c.role).width, ctx.measureText(c.short).width) + 22 : 12;
      x = right ? Math.min(x, this.w - 16 - lw) : Math.max(x, 16 + lw);
      x = Math.max(16, Math.min(this.w - 16, x));
      y = Math.max(28, Math.min(this.h - 28, y));
      return { ...c, x, y, th, right, i };
    });
    // de-overlap labels vertically
    const sorted = [...this.nodes].sort((a, b) => a.y - b.y);
    for (let j = 1; j < sorted.length; j++) if (sorted[j].right === sorted[j - 1].right && sorted[j].y - sorted[j - 1].y < 34) sorted[j].y = sorted[j - 1].y + 34;
    const threadN = this.nodes.length ? Math.round(Math.min(90, this.count * 0.03)) : 0;
    const rnd = s.rnd;
    const none = !this.nodes.length;
    let i = 0, minY = Infinity, maxY = -Infinity;
    for (const p of this.ps) {
      if (i < this.nodes.length * threadN) {
        const n = this.nodes[Math.floor(i / threadN)];
        const u = (i % threadN) / threadN;
        const ex = cx + Math.cos(n.th) * R * radiusAt(s, n.th) * 0.85, ey = cy + Math.sin(n.th) * R * radiusAt(s, n.th) * 0.85 * s.squash;
        const bend = Math.sin(u * Math.PI) * 22;
        p.hx = n.x + (ex - n.x) * u + Math.cos(n.th + 1.57) * bend + (rnd() - 0.5) * 4;
        p.hy = n.y + (ey - n.y) * u + Math.sin(n.th + 1.57) * bend + (rnd() - 0.5) * 4;
        p.role = 'thread'; p.node = n.i; p.col = AMBER;
      } else {
        const th = rnd() * Math.PI * 2;
        const d = Math.pow(rnd(), 0.62) * R * radiusAt(s, th);
        const x = Math.cos(th) * d, y = Math.sin(th) * d * s.squash;
        const ct = Math.cos(s.tilt * 0.15), st = Math.sin(s.tilt * 0.15);
        p.hx = cx + x * ct - y * st; p.hy = cy + x * st + y * ct;
        p.role = 'body'; p.node = -1;
        p.col = none && rnd() < 0.14 ? TEAL : BODY[(rnd() * BODY.length) | 0];
      }
      if (p.hy < minY) minY = p.hy; if (p.hy > maxY) maxY = p.hy;
      if (instant) { p.x = p.hx; p.y = p.hy; }
      else if (!this.laidOut) { const a = Math.random() * 6.28, d = Math.random() * R * 0.5; p.x = cx + Math.cos(a) * d; p.y = cy + Math.sin(a) * d; p.vx = p.vy = 0; }
      i++;
    }
    // Read line: each particle starts moving when the sweep reaches its home row.
    const span = Math.max(1, maxY - minY);
    // tendrils reach in first (node → bloom), then the body re-forms under the read line
    for (const p of this.ps) p.delay = instant ? 0 : p.role === 'thread' ? 0 : 0.18 + ((p.hy - minY) / span) * 0.7;
    this.sweep = instant ? null : { at: performance.now(), minY, maxY };
    this.morphAt = performance.now();
    this.geo = { cx, cy, R }; this.laidOut = true;
    this.ghostShape = this.ghost ? shapeFrom(this.ghost) : null;
    this.shape = s;
    this.ex = this.nodes.map((n) => ({ x: cx + Math.cos(n.th) * R * radiusAt(s, n.th) * 0.85, y: cy + Math.sin(n.th) * R * radiusAt(s, n.th) * 0.85 * s.squash }));
    this.start();
    if (this.reduced) this.frame(performance.now(), true);
  }

  start() {
    if (this.running || this.reduced || !this.visible) return;
    this.running = true;
    let odd = false;
    const loop = (t) => {
      if (!this.visible || document.hidden) { this.running = false; return; }
      // Settled, pointer away, no pulse: half rate is enough for the slow drift.
      const settled = t - (this.morphAt || 0) > 3000 && this.mouse.x < -1e3 && !(this.pulse && t - this.pulse < 800);
      odd = !odd;
      if (!settled || odd) this.frame(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  frame(t, still = false) {
    // Fixed 60 Hz physics from the real frame time, so a 144 Hz screen doesn't run the motion 2.4× faster.
    const steps = still ? 0 : Math.min(4, Math.max(1, Math.round(((t - (this.lastT ?? t - 16.7)) || 16.7) / 16.7)));
    this.lastT = t;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    const time = (t - this.t0) / 1000;
    const since = (t - (this.morphAt || 0)) / 1000;
    const pulse = this.pulse ? Math.max(0, 1 - (t - this.pulse) / 700) : 0;
    const mx = this.mouse.x, my = this.mouse.y;
    const cx = this.w * (this.cxRatio ?? 0.5), cy = this.h * (this.cyRatio ?? 0.5);
    const hl = this.highlight; // index of a controller to emphasise (others dim)
    const batches = new Map();
    for (const p of this.ps) {
      if (still) { p.x = p.hx; p.y = p.hy; }
      else {
        const local = since - p.delay;
        const k = local < 0 ? 0.004 : Math.min(0.09, 0.025 + local * 0.06);
        const drift = p.role === 'thread' ? 1.2 : 2;
        const tx = p.hx + Math.sin(time * 0.6 + p.phase) * drift, ty = p.hy + Math.cos(time * 0.5 + p.phase * 1.3) * drift;
        p.vx += (tx - p.x) * k; p.vy += (ty - p.y) * k;
        const dx = p.x - mx, dy = p.y - my, d2 = dx * dx + dy * dy;
        if (d2 < 9000) { const f = (1 - d2 / 9000) * 2.4; const d = Math.sqrt(d2) || 1; p.vx += (dx / d) * f; p.vy += (dy / d) * f; }
        if (pulse) { const ox = p.x - cx, oy = p.y - cy, d = Math.hypot(ox, oy) || 1; p.vx += (ox / d) * pulse * 1.6; p.vy += (oy / d) * pulse * 1.6; }
        for (let s = 0; s < steps; s++) { p.vx *= 0.82; p.vy *= 0.82; p.x += p.vx; p.y += p.vy; if (s < steps - 1) { p.vx += (tx - p.x) * k; p.vy += (ty - p.y) * k; } }
        p.rot += p.spin * 0.016 * steps;
      }
      let col = p.col;
      if (p.role === 'thread' && hl != null && p.node !== hl) col = DIM_AMBER;
      const key = col + (p.role === 'body' ? (p.a > 0.55 ? 'h' : 'l') : 'h');
      let b = batches.get(key); if (!b) batches.set(key, (b = []));
      b.push(p);
    }
    ctx.lineWidth = 1;
    for (const [key, list] of batches) {
      ctx.strokeStyle = key.slice(0, 7);
      ctx.globalAlpha = key.endsWith('h') ? 0.9 : 0.42;
      ctx.beginPath();
      for (const p of list) tri(ctx, p.x, p.y, p.role === 'thread' ? p.size * 0.9 : p.size, p.rot);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // Read line sweep (0.9 s after a new receipt)
    if (this.sweep && !still) {
      const u = (t - this.sweep.at) / 900;
      if (u >= 0 && u <= 1) {
        const y = this.sweep.minY - 20 + (this.sweep.maxY - this.sweep.minY + 40) * (1 - (1 - u) ** 3);
        const g = ctx.createLinearGradient(cx - 260, 0, cx + 260, 0);
        g.addColorStop(0, 'rgba(128,82,255,0)'); g.addColorStop(0.5, `rgba(167,139,250,${0.85 * (1 - u)})`); g.addColorStop(1, 'rgba(128,82,255,0)');
        ctx.fillStyle = g; ctx.fillRect(cx - 260, y, 520, 1.2);
      } else if (u > 1) this.sweep = null;
    }
    // Signals: a bright triangle travels along each tendril into the bloom (control flowing in).
    if (!still) {
      for (const n of this.nodes) {
        if (hl != null && n.i !== hl) continue;
        const e = this.ex[n.i];
        const u = ((time * 0.22 + n.i * 0.37) % 1);
        const bend = Math.sin(u * Math.PI) * 22;
        const x = n.x + (e.x - n.x) * u + Math.cos(n.th + 1.57) * bend, y = n.y + (e.y - n.y) * u + Math.sin(n.th + 1.57) * bend;
        ctx.globalAlpha = Math.sin(u * Math.PI);
        ctx.fillStyle = '#ffe1a0'; ctx.beginPath(); tri(ctx, x, y, 3.2, time * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    // Hull: the fingerprint's outline drawn solid, so the shape reads even at a glance.
    const outline = (g, scale) => {
      const { cx: gx, cy: gy, R } = this.geo;
      ctx.beginPath();
      for (let k = 0; k <= 96; k++) {
        const th = (k / 96) * Math.PI * 2, rr = R * radiusAt(g, th) * scale;
        const x = Math.cos(th) * rr, y = Math.sin(th) * rr * g.squash;
        const ct = Math.cos(g.tilt * 0.15), st = Math.sin(g.tilt * 0.15);
        k ? ctx.lineTo(gx + x * ct - y * st, gy + x * st + y * ct) : ctx.moveTo(gx + x * ct - y * st, gy + x * st + y * ct);
      }
      ctx.stroke();
    };
    if (this.hull && this.shape && this.geo) { ctx.strokeStyle = 'rgba(167,139,250,.85)'; ctx.lineWidth = 1.5; outline(this.shape, 1.04); ctx.lineWidth = 1; }
    // Ghost: the previous fingerprint's outline, so a change is visible at a glance.
    if (this.ghostShape && this.geo) {
      const g = this.ghostShape, { cx: gx, cy: gy, R } = this.geo;
      ctx.strokeStyle = 'rgba(196,181,253,.62)'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 5]); ctx.beginPath();
      for (let k = 0; k <= 96; k++) {
        const th = (k / 96) * Math.PI * 2, rr = R * radiusAt(g, th) * 1.02;
        const x = Math.cos(th) * rr, y = Math.sin(th) * rr * g.squash;
        const ct = Math.cos(g.tilt * 0.15), st = Math.sin(g.tilt * 0.15);
        k ? ctx.lineTo(gx + x * ct - y * st, gy + x * st + y * ct) : ctx.moveTo(gx + x * ct - y * st, gy + x * st + y * ct);
      }
      ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
    }
    // Controller nodes: filled amber triangle with a ring; labels kept inside the canvas.
    ctx.font = '500 11px "Martian Mono", ui-monospace, monospace';
    for (const n of this.nodes) {
      const dimmed = hl != null && n.i !== hl;
      ctx.fillStyle = dimmed ? DIM_AMBER : AMBER;
      ctx.beginPath(); tri(ctx, n.x, n.y, 7, -1.57); ctx.fill();
      ctx.strokeStyle = dimmed ? '#3a2c10' : 'rgba(255,184,41,.45)';
      ctx.beginPath(); tri(ctx, n.x, n.y, 12 + (still ? 0 : Math.sin(time * 2 + n.i) * 1.5), -1.57); ctx.stroke();
      if (!this.labels) continue;
      ctx.textAlign = n.right ? 'left' : 'right';
      ctx.fillStyle = dimmed ? '#6f6f6f' : '#ededed';
      ctx.fillText(n.role, n.x + (n.right ? 18 : -18), n.y - 3);
      ctx.fillStyle = dimmed ? '#555' : '#a8a8a8';
      ctx.fillText(n.short, n.x + (n.right ? 18 : -18), n.y + 12);
    }
  }
}

export function controllersOf(r) {
  const out = [];
  const short = (a) => (/^0x[0-9a-f]{40}$/i.test(a) ? a.slice(0, 6) + '…' + a.slice(-4) : a);
  if (Array.isArray(r.controllers)) {
    // One node per account; an account holding several powers gets one label "a · b".
    const by = new Map();
    for (const c of r.controllers) {
      const role = plainRole(c.role);
      const k = String(c.who).toLowerCase();
      if (!by.has(k)) by.set(k, { roles: [], short: short(c.who), who: c.who });
      if (!by.get(k).roles.includes(role)) by.get(k).roles.push(role);
    }
    for (const v of by.values()) out.push({ role: v.roles.join(' · '), short: v.short, who: v.who });
    return out.slice(0, 4);
  }
  const p = r.proxy || {};
  const zero = (a) => !a || /^0x0{40}$/i.test(a);
  if (r.owner && !zero(r.owner)) out.push({ role: 'owner', short: short(r.owner), who: r.owner });
  if (p.type === 'transparent' && p.admin) out.push({ role: 'can replace the code', short: short(p.admin_owner || p.admin), who: p.admin_owner || p.admin });
  if (p.type === 'beacon' && p.beacon) out.push({ role: 'can replace the code', short: short(p.beacon_owner || p.beacon), who: p.beacon_owner || p.beacon });
  return out;
}
