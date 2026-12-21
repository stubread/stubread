// Inertial wheel scrolling. A mouse wheel moves the page in ~100 px jumps, which makes every
// scroll-linked effect (bloom, reveals, ribbons) step instead of glide. This eases the page toward
// the wheel's target with a frame-rate independent exponential, so 60/120/144 Hz all feel the same.
// Only the wheel is touched: keyboard, scrollbar, anchors, find-in-page and touch stay native, and
// any native scroll re-syncs the target. Off for reduced motion, ctrl+wheel (zoom), open dialogs
// and anything inside its own scrollable box.
export function smoothWheel({ reduced = false } = {}) {
  if (reduced || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const root = document.scrollingElement || document.documentElement;
  let target = scrollY, cur = scrollY, running = false, last = 0, ours = false;
  const max = () => root.scrollHeight - innerHeight;
  const scrollsItself = (path) => {
    for (const el of path) {
      if (!(el instanceof Element) || el === root || el === document.body) continue;
      if (el.scrollHeight > el.clientHeight + 1) {
        const o = getComputedStyle(el).overflowY;
        if (o === 'auto' || o === 'scroll') return true;
      }
    }
    return false;
  };
  const loop = (now) => {
    const dt = Math.min(64, now - last || 16.7); last = now;
    cur += (target - cur) * (1 - Math.exp(-dt / 95));
    if (Math.abs(target - cur) < 0.4) cur = target;
    ours = true; scrollTo(0, cur);
    if (cur !== target) requestAnimationFrame(loop); else running = false;
  };
  addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.defaultPrevented || document.querySelector('dialog[open]') || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (scrollsItself(e.composedPath())) return;
    e.preventDefault();
    if (!running) { target = cur = scrollY; }
    const d = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
    target = Math.max(0, Math.min(max(), target + d));
    if (!running) { running = true; last = performance.now(); requestAnimationFrame(loop); }
  }, { passive: false });
  // anything else that scrolls the page (keys, scrollbar, anchors, focus) wins and resets the glide
  addEventListener('scroll', () => {
    if (ours) { ours = false; return; }
    if (Math.abs(scrollY - cur) > 2) { target = cur = scrollY; }
  }, { passive: true });
}
