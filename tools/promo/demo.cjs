// Records a product demo of the live site: a visible cursor pastes a token with no privileged powers, then a stock
// token that can still be changed, opens the full receipt (history, then the calls anyone can repeat), then the
// "What changed" feed and its Watch button. Frames come from the CDP screencast with timestamps; encode_demo.py
// resamples them, adds the hook, the captions logged here and the end card.
// Usage: node tools/promo/demo.cjs [wide|square] [origin]
const { chromium } = require('C:/Users/egi02/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const MODE = process.argv[2] === 'square' ? 'square' : 'wide';
const ORIGIN = process.argv[3] || 'https://stubread.cloud';
const OUT = path.resolve(__dirname, `../../dist/promo/demo-${MODE}`);
const VIEW = MODE === 'square' ? { width: 960, height: 860, dsf: 1.125 } : { width: 1280, height: 720, dsf: 1.5 };
const CLEAN = '0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18'; // Artificial Inu: minimal clone, no privileged powers found
const HELD = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC';  // NVDA stock token: beacon proxy, several powers held

const CURSOR = `(() => {
  if (window.__cur) return; window.__cur = true;
  const mk = () => {
    const c = document.createElement('div');
    c.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24"><path d="M4 2.5v17.2l4.6-4.3 3 6.6 3-1.4-3-6.4h6.3z" fill="#fff" stroke="#0b0717" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-100px,-100px)', filter: 'drop-shadow(0 3px 6px rgba(0,0,0,.45))', transition: 'scale .12s' });
    document.documentElement.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + (e.clientX - 5) + 'px,' + (e.clientY - 3) + 'px)'; }, true);
    addEventListener('mousedown', (e) => {
      c.style.scale = '0.86';
      const r = document.createElement('div');
      Object.assign(r.style, { position: 'fixed', left: e.clientX - 18 + 'px', top: e.clientY - 18 + 'px', width: '36px', height: '36px', borderRadius: '50%', border: '2px solid rgba(201,184,255,.9)', zIndex: 2147483646, pointerEvents: 'none', transition: 'transform .45s ease-out, opacity .45s ease-out' });
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(1.8)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 500);
    }, true);
    addEventListener('mouseup', () => { c.style.scale = '1'; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mk); else mk();
})();`;

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu', '--hide-scrollbars'] });
  const ctx = await b.newContext({ viewport: { width: VIEW.width, height: VIEW.height }, deviceScaleFactor: VIEW.dsf, bypassCSP: true, colorScheme: 'dark' });
  await ctx.route('**/api/e?**', (r) => r.fulfill({ status: 204, body: '' }));   // keep the recording out of the site's stats
  await ctx.addInitScript(CURSOR);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));

  const cdp = await ctx.newCDPSession(p);
  const frames = []; let t0 = null, wall0 = 0;
  cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (t0 === null) t0 = metadata.timestamp;
    const f = `f${String(frames.length).padStart(5, '0')}.jpg`;
    fs.writeFileSync(path.join(OUT, f), Buffer.from(data, 'base64'));
    frames.push({ f, t: metadata.timestamp - t0 });
  });
  const caps = []; const now = () => (wall0 ? Date.now() / 1000 - wall0 : 0);
  const cap = (text) => { caps.push({ t: now(), text }); console.log(now().toFixed(1), text); };
  const wait = (ms) => p.waitForTimeout(ms);
  const H = VIEW.height;

  let mx = VIEW.width * 0.45, my = H * 0.55;
  // clock-driven: the move takes `ms` however slow each mouse event is under the screencast
  async function moveTo(x, y, ms = 700) {
    const sx = mx, sy = my, start = Date.now();
    for (;;) {
      const k = Math.min(1, (Date.now() - start) / ms), e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      await p.mouse.move(sx + (x - sx) * e, sy + (y - sy) * e);
      if (k >= 1) break;
    }
    mx = x; my = y;
  }
  async function moveToEl(loc, ms, dx = 0.5, dy = 0.5) { const bb = await loc.boundingBox(); await moveTo(bb.x + bb.width * dx, Math.min(bb.y + bb.height * dy, H - 20), ms); }
  async function click(loc, ms = 750) { await moveToEl(loc, ms); await wait(120); await p.mouse.down(); await wait(90); await p.mouse.up(); }
  async function wheel(total, step = 100, gap = 40) { const n = Math.round(Math.abs(total) / step); for (let i = 0; i < n; i++) { const t = Date.now(); await p.mouse.wheel(0, Math.sign(total) * step); const left = gap - (Date.now() - t); if (left > 0) await wait(left); } }
  async function smoothTo(y, ms = 1200) { // eased page scroll to an absolute offset
    await p.evaluate(({ y, ms }) => new Promise((ok) => { const s = scrollY, t = performance.now(); const f = (n) => { const k = Math.min(1, (n - t) / ms), e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; scrollTo(0, s + (y - s) * e); k < 1 ? requestAnimationFrame(f) : ok(); }; requestAnimationFrame(f); }), { y, ms });
  }
  async function scrollToEl(loc, top = 90, ms = 1200) { const y = await loc.evaluate((el, top) => el.getBoundingClientRect().top + scrollY - top, top); await smoothTo(y, ms); }

  const q = p.locator('#q');
  const sheet = p.locator('#sheet');
  // paste a token and read it: a paste, not typing (that is how people use it)
  async function readToken(addr) {
    await click(q, 800); await wait(200);
    await q.fill(addr); await wait(450);
    const asked = p.waitForRequest((r) => r.url().includes('/api/ask'), { timeout: 2500 }).catch(() => null);
    await click(p.locator('#ask button[type=submit]'), 550);
    if (!(await asked)) { console.log('click missed the moving button; pressing Enter'); await q.press('Enter'); }
    // innerText keeps the gaps between cells (textContent glues "4663" and the symbol together)
    await p.waitForFunction((a) => (document.querySelector('#sheet')?.innerText || '').includes(a), addr.slice(0, 6), { timeout: 60000 })
      .catch(async (e) => { console.log('status:', await p.locator('#status').innerText().catch(() => '?')); throw e; });
  }

  await p.goto(ORIGIN + '/', { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  await p.mouse.move(mx, my);
  await wait(1800);
  // warm both reads so the recording shows the usual answer time, not a cold first read
  await p.evaluate(async (a) => { for (const x of a) await fetch('/api/ask?q=' + x).catch(() => {}); }, [CLEAN, HELD]);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: Math.round(VIEW.width * VIEW.dsf), maxHeight: Math.round(H * VIEW.dsf), everyNthFrame: 1 });
  wall0 = Date.now() / 1000;

  // 1. a token nobody can change
  cap('Paste any Robinhood Chain token.');
  await readToken(CLEAN);
  cap('This one: no privileged powers found.');
  await wait(500);
  await moveToEl(sheet, 900, 0.5, 0.42);
  await wait(2400);

  // 2. a token that can still be changed
  cap('Now a stock token: NVDA.');
  await readToken(HELD);
  cap('This one: 2 accounts can still change it.');
  await wait(400);
  await moveToEl(sheet, 900, 0.5, 0.45);
  await wait(1300);
  cap('Swap its code. Mint more. Burn from holders.');
  await moveToEl(sheet, 900, 0.5, 0.62);
  await wait(2200);

  // 3. the full receipt: history, then the calls anyone can repeat
  const open = p.locator('#open');
  for (let i = 0; i < 8; i++) { const bb = await open.boundingBox(); if (bb && bb.y + bb.height < H - 30) break; await wheel(200); await wait(350); }
  cap('Every receipt keeps its block, fingerprint and history.');
  await click(open, 800);
  await p.waitForURL(/\/r\//, { timeout: 30000 });
  await p.evaluate(() => document.fonts.ready);
  await wait(2300);
  await moveTo(VIEW.width * 0.55, H * 0.6, 700);
  const hist = p.getByRole('heading', { name: /history/i }).first();
  if (await hist.count()) { await scrollToEl(hist, 120, 1400); await wait(1600); }
  cap('Re-run every call yourself. Same block, same answer.');
  await scrollToEl(p.getByRole('heading', { name: /check it yourself/i }).first(), 100, 1400);
  await moveToEl(p.locator('.calls').first(), 900, 0.4, 0.3);
  await wait(2600);

  // 4. what changed: whichever list has rows (the page opens "Just listed" when no control changed lately)
  cap('Re-read every 30 minutes. Changes and new pools land here.');
  await p.goto(ORIGIN + '/#changes', { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  await p.evaluate(() => { const el = document.getElementById('changes'); scrollTo(0, el.getBoundingClientRect().top + scrollY + (innerWidth < 1100 ? 230 : 150)); });
  await wait(1700);
  const rows = p.locator('#changes li:visible');
  const n = await rows.count();
  for (let i = 0; i < Math.min(n, 3); i++) { const bb = await rows.nth(i).boundingBox(); if (bb && bb.y + bb.height < H - 20) { await moveTo(bb.x + bb.width * 0.32, bb.y + bb.height / 2, i ? 550 : 850); await wait(750); } }
  const watch = p.locator('#changes li:visible').first().getByRole('button', { name: /watch/i });
  if (await watch.count()) { cap('Watch any token: a ping when its control changes.'); await moveToEl(watch, 800); await wait(2300); }
  await cdp.send('Page.stopScreencast');
  await wait(300);
  fs.writeFileSync(path.join(OUT, 'frames.json'), JSON.stringify({ mode: MODE, frames, caps, dur: now() }));
  console.log('frames', frames.length, 'dur', now().toFixed(1), 's');
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
