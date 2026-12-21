// Promo video, step 1: capture stubread.cloud at 1440 px for the 3D fly-through.
// - locks the layout (reveal/intro animations off, nav taken out of the fixed layer; the viewport never resizes,
//   so 100vh sections keep their height)
// - shoots the page in viewport tiles (no full-page resize, so 100vh sections and WebGL canvases keep their size)
//   with the floating elements hidden, so they leave their slot for the lifted copies
// - shoots every floating element alone on a transparent background, and writes their page positions to JSON
// Run: node tools/promo/capture.cjs [url]   → dist/promo/cap/
const { chromium } = require('C:/Users/egi02/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const URL = process.argv[2] || 'https://stubread.cloud/';
const OUT = path.resolve(__dirname, '../../dist/promo/cap');
const W = 1440, H = 1152, DSF = 1.5;
// [selector, lift in px above the page, children that float on their own (hidden in this capture)]
const FLOAT = [
  ['p.chip.glass', 30],
  ['form#ask', 36],
  ['#slot', 40],
  ['div.pane.pulse-in', 22],
  ['div.pane.chg', 24],
  ['#panel', 34],
  ['#shape figcaption.glass >> nth=0', 30],
  ['#shape figcaption.glass >> nth=1', 30],
  ['#diff', 32],
  ['div.browser.glass', 24, ['div.xpanel']],
  ['div.xpanel', 40],
  ['div.faq.glass', 26],
  ['div.close.glass', 22],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: DSF, reducedMotion: 'no-preference' });
  await p.goto(URL, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  // let lazy parts (live strip, feed, flower scenes) load by passing through the page once
  const docH0 = await p.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < docH0; y += 600) { await p.evaluate((y) => scrollTo(0, y), y); await p.waitForTimeout(250); }
  await p.evaluate(() => scrollTo(0, 0));
  await p.waitForTimeout(2500);

  // lock layout
  await p.addStyleTag({ content: `
    *, *::before, *::after { animation-delay: 0s !important; animation-duration: 0s !important; animation-timeline: auto !important; transition: none !important; scroll-behavior: auto !important; }
    header.nav { position: absolute !important; }
    #toast, .scrollcue, .skip, .prog { display: none !important; }
    .rv { opacity: 1 !important; transform: none !important; filter: none !important; }` });
  // the glass title is drawn on a canvas from the DOM layout: lay it out again now that the layout is final
  await p.evaluate(() => { window.dispatchEvent(new Event('resize')); document.fonts.ready.then(() => window.dispatchEvent(new Event('resize'))); });
  await p.waitForTimeout(2000);
  const docH = await p.evaluate(() => document.documentElement.scrollHeight);

  // positions (page coordinates, CSS px) and stable ids for each floating element
  const items = [];
  for (const [sel, lift, kids] of FLOAT) {
    const loc = p.locator(sel).first();
    if (!(await loc.count())) { console.log('missing', sel); continue; }
    const box = await loc.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; });
    const id = 'f' + items.length;
    await loc.evaluate((e, id) => e.setAttribute('data-promo', id), id);
    items.push({ id, sel, lift, kids: kids || [], ...box });
  }

  // 1) element captures: everything else invisible, transparent page
  for (const it of items) {
    const hideKids = it.kids.map((k) => `[data-promo="${it.id}"] ${k}`).join(',');
    const st = await p.addStyleTag({ content: `
      html, body { background: transparent !important; } html::before, html::after, body::before, body::after { display: none !important; }
      body * { visibility: hidden !important; }
      [data-promo="${it.id}"], [data-promo="${it.id}"] * { visibility: visible !important; }
      ${hideKids ? hideKids + ', ' + it.kids.map((k) => `[data-promo="${it.id}"] ${k} *`).join(',') + ' { visibility: hidden !important; }' : ''}` });
    await p.waitForTimeout(150);
    const pad = 24; // room for the element's own shadow / glow
    await p.evaluate((y) => scrollTo(0, Math.max(0, y)), it.y - 100);
    await p.waitForTimeout(200);
    const sy = await p.evaluate(() => scrollY);
    const clip = { x: Math.max(0, it.x - pad), y: Math.max(0, it.y - sy - pad), width: it.w + pad * 2, height: it.h + pad * 2 };
    clip.width = Math.min(clip.width, W - clip.x); clip.height = Math.min(clip.height, H - clip.y);
    await p.screenshot({ path: path.join(OUT, it.id + '.png'), clip, omitBackground: true });
    it.img = { x: clip.x, y: clip.y + sy, w: clip.width, h: clip.height };
    await st.evaluate((n) => n.remove());
  }

  // 2) page tiles with the floating elements hidden
  const hideAll = await p.addStyleTag({ content: items.map((it) => `[data-promo="${it.id}"]`).join(',') + ' { visibility: hidden !important; }' });
  const tiles = [];
  for (let y = 0; y < docH; y += H) {
    const ty = Math.min(y, docH - H);
    await p.evaluate((y) => scrollTo(0, y), ty);
    await p.waitForTimeout(900); // WebGL scenes settle at this scroll
    const f = `tile-${tiles.length}.png`;
    await p.screenshot({ path: path.join(OUT, f) });
    tiles.push({ f, y: ty });
  }
  await hideAll.evaluate((n) => n.remove());

  fs.writeFileSync(path.join(OUT, 'layout.json'), JSON.stringify({ url: URL, width: W, height: docH, dsf: DSF, tiles, items }, null, 1));
  console.log(`page ${W}x${docH}, ${tiles.length} tiles, ${items.length} floating`);
  await b.close();
})();
