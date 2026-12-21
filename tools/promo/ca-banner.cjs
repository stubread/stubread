// Renders the contract-address banners in the Stubread look (glass flower, violet, Mona Sans + Martian Mono).
//   node tools/promo/ca-banner.cjs <0x address> [TICKER]
//   node tools/promo/ca-banner.cjs --preview          (placeholder address, to check the layout)
// Writes dist/x/ca-post-1600x900.png (for a post) and dist/x/ca-header-1500x500.png (profile header).
// The address is checked (40 hex digits) and printed in its EIP-55 checksum form, in full: never shortened,
// so nobody has to trust a "0x12…ab".
const { chromium } = require('C:/Users/egi02/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'dist', 'x');
const arg = process.argv[2];
const PREVIEW = arg === '--preview';
const ticker = (process.argv[3] || '').replace(/[^A-Za-z0-9$]/g, '').slice(0, 12);
if (!PREVIEW && !/^0x[0-9a-fA-F]{40}$/.test(arg || '')) {
  console.error('Give a contract address: node tools/promo/ca-banner.cjs 0x<40 hex digits> [TICKER]');
  process.exit(1);
}

(async () => {
  const { checksum } = await import(pathToFileURL(path.join(ROOT, 'lib', 'hex.mjs')).href);
  const ca = PREVIEW ? '0x0000000000000000000000000000000000000000' : checksum(arg);
  const url = (p) => pathToFileURL(path.join(ROOT, 'web', p)).href;
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // split the address in two halves on the post banner so it stays large and readable
  const half = (s) => `${esc(s.slice(0, 22))}<br>${esc(s.slice(22))}`;

  const css = `
    @font-face { font-family: Mona; src: url(${url('fonts/mona-sans.woff2')}) format('woff2'); font-weight: 200 900; font-stretch: 75% 125%; }
    @font-face { font-family: Martian; src: url(${url('fonts/martian-mono.woff2')}) format('woff2'); font-weight: 300 500; }
    * { margin: 0; box-sizing: border-box; }
    body { background: #050309; color: #fff; font-family: Mona, sans-serif; overflow: hidden; }
    .stage { position: relative; overflow: hidden; background:
      radial-gradient(60% 80% at 78% 45%, rgba(128,82,255,.30), transparent 70%),
      radial-gradient(40% 60% at 10% 110%, rgba(128,82,255,.18), transparent 70%), #050309; }
    .flower { position: absolute; object-fit: contain; mix-blend-mode: screen; -webkit-mask-image: radial-gradient(closest-side, #000 72%, transparent 100%); mask-image: radial-gradient(closest-side, #000 72%, transparent 100%); }
    .brand { display: flex; align-items: center; gap: 14px; font-weight: 600; letter-spacing: -.01em; }
    .brand img { border-radius: 12px; }
    .label { font-family: Martian, monospace; color: #c9b8ff; letter-spacing: .12em; text-transform: uppercase; }
    .glass { background: linear-gradient(180deg, rgba(255,255,255,.09), rgba(255,255,255,.03)); border: 1px solid rgba(201,184,255,.28);
      box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 24px 60px rgba(0,0,0,.45); border-radius: 22px; backdrop-filter: blur(14px); }
    .ca { font-family: Martian, monospace; font-weight: 400; color: #fff; letter-spacing: .01em; }
    .muted { color: #a59cc2; }
    .ticker { font-weight: 700; letter-spacing: -.02em; }
  `;
  const post = `<div class="stage" style="width:1600px;height:900px">
      <img class="flower" src="${url('img/flower-1400.webp')}" style="right:-120px;top:40px;width:900px;height:900px;opacity:.95">
      <div style="position:absolute;left:96px;top:84px" class="brand"><img src="${url('img/logo-glass-192.png')}" width="64" height="64"><span style="font-size:40px">Stubread</span></div>
      <div style="position:absolute;left:96px;top:236px;width:1010px">
        ${ticker ? `<div class="ticker" style="font-size:96px;line-height:1">${esc(ticker.startsWith('$') ? ticker : '$' + ticker)}</div>` : `<div class="ticker" style="font-size:80px;line-height:1.02">Contract address</div>`}
        <div class="glass" style="margin-top:44px;padding:34px 40px">
          <div class="label" style="font-size:22px">CA · Robinhood Chain</div>
          <div class="ca" style="font-size:52px;line-height:1.3;margin-top:16px">${half(ca)}</div>
        </div>
        <div style="margin-top:34px;font-size:30px" class="muted">Check who can still change it: <span style="color:#fff;font-weight:600">stubread.cloud</span></div>
      </div>
      <div style="position:absolute;left:96px;bottom:48px;font-size:20px" class="muted">Built on Robinhood Chain · Not financial advice. Not an audit.</div>
    </div>`;
  const header = `<div class="stage" style="width:1500px;height:500px">
      <img class="flower" src="${url('img/flower-800.webp')}" style="right:-60px;top:-50px;width:600px;height:600px;opacity:.95">
      <div style="position:absolute;left:280px;top:92px;width:760px">
        ${ticker ? `<div class="ticker" style="font-size:64px;line-height:1">${esc(ticker.startsWith('$') ? ticker : '$' + ticker)}</div>` : ''}
        <div class="glass" style="margin-top:${ticker ? 26 : 40}px;padding:24px 30px">
          <div class="label" style="font-size:16px">CA · Robinhood Chain</div>
          <div class="ca" style="font-size:24px;margin-top:10px;white-space:nowrap">${esc(ca)}</div>
        </div>
        <div style="margin-top:20px;font-size:21px" class="muted">Check who can still change it: <span style="color:#fff;font-weight:600">stubread.cloud</span></div>
      </div>
    </div>`;

  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ channel: 'chrome' });
  const page = await b.newPage({ deviceScaleFactor: 1 });
  for (const [name, html, w, h] of [['ca-post-1600x900', post, 1600, 900], ['ca-header-1500x500', header, 1500, 500]]) {
    const file = path.join(OUT, `${name}.html`);
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${css}</style>${html}`);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const png = path.join(OUT, `${PREVIEW ? 'preview-' : ''}${name}.png`);
    await page.screenshot({ path: png });
    fs.unlinkSync(file);
    console.log(png);
  }
  await b.close();
  if (!PREVIEW) console.log('address on the banners:', ca);
})().catch((e) => { console.error(e); process.exit(1); });
