// Pointer physics for the landing page, all on springs so nothing snaps:
//  - glass panels lean toward the pointer (CSS `rotate` with an axis, so it composes with the
//    scroll-reveal transform instead of fighting it), and their highlight follows the tilt;
//  - buttons are magnetic within a small radius (CSS `translate`, separate from :active scale).
// Fine pointers only; nothing runs under reduced motion.
export function interact({ reduced = false } = {}) {
  if (reduced || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const items = [];
  const spring = (el, kind, k, d, max) => ({ el, kind, k, d, max, x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 });
  document.querySelectorAll('.pane, .diff, .browser, .faq, .close, .pair figure').forEach((el) => {
    el.parentElement.style.perspective = '1600px';
    items.push(spring(el, 'tilt', 0.06, 0.78, 3.2));
  });
  document.querySelectorAll('.btn, .nav .cta, #try button').forEach((el) => items.push(spring(el, 'mag', 0.12, 0.72, 0)));

  let px = -1e4, py = -1e4, running = false;
  const target = () => {
    for (const s of items) {
      const r = s.el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (s.kind === 'tilt') {
        const inside = px > r.left - 40 && px < r.right + 40 && py > r.top - 40 && py < r.bottom + 40;
        s.tx = inside ? ((px - cx) / r.width) * 2 : 0; s.ty = inside ? ((py - cy) / r.height) * 2 : 0;
      } else {
        const dx = px - cx, dy = py - cy, reach = Math.max(r.width, r.height) * 0.5 + 36;
        const near = Math.hypot(dx, dy) < reach;
        s.tx = near ? dx * 0.22 : 0; s.ty = near ? dy * 0.3 : 0;
      }
    }
  };
  const tick = () => {
    let moving = false;
    for (const s of items) {
      s.vx = (s.vx + (s.tx - s.x) * s.k) * s.d; s.vy = (s.vy + (s.ty - s.y) * s.k) * s.d;
      s.x += s.vx; s.y += s.vy;
      const still = Math.abs(s.vx) < 1e-3 && Math.abs(s.vy) < 1e-3 && Math.abs(s.tx - s.x) < 1e-3 && Math.abs(s.ty - s.y) < 1e-3;
      if (!still) moving = true;
      if (s.kind === 'tilt') {
        const ang = Math.hypot(s.x, s.y) * s.max;
        s.el.style.rotate = ang < 0.01 ? '' : `${-s.y} ${s.x} 0 ${ang.toFixed(3)}deg`;
        s.el.style.setProperty('--tx', s.x.toFixed(3)); s.el.style.setProperty('--ty', s.y.toFixed(3));
      } else {
        s.el.style.translate = Math.abs(s.x) + Math.abs(s.y) < 0.05 ? '' : `${s.x.toFixed(2)}px ${s.y.toFixed(2)}px`;
      }
    }
    if (moving) requestAnimationFrame(tick); else running = false;
  };
  const go = () => { target(); if (!running) { running = true; requestAnimationFrame(tick); } };
  addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; go(); }, { passive: true });
  addEventListener('scroll', go, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { px = py = -1e4; go(); });
}
