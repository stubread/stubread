// Drives scene.html in Chrome (GPU): `node tools/promo/render.cjs stills` → preview PNGs,
// `node tools/promo/render.cjs check` → camera-path smoothness check at 30 fps,
// `node tools/promo/render.cjs video [fps]` → dist/promo/stubread-flythrough.mp4 (H.264).
const { chromium } = require('C:/Users/egi02/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const serve = require('./serve.cjs');
const OUT = path.resolve(__dirname, '../../dist/promo');
const mode = process.argv[2] || 'stills';

(async () => {
  const server = await serve(5599);
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
  const p = await b.newPage({ viewport: { width: 1440, height: 1152 } });
  p.on('pageerror', (e) => console.error('page error:', e.message));
  p.on('console', (m) => { if (m.type() === 'error') console.error('console:', m.text()); });
  await p.goto('http://127.0.0.1:5599/tools/promo/scene.html');
  await p.waitForFunction(() => window.ready === true, null, { timeout: 180000 });
  console.log('GPU:', await p.evaluate(() => window.renderer));
  fs.mkdirSync(OUT, { recursive: true });

  if (mode === 'stills') {
    const times = (process.argv[3] || '0,1.6,2.5,5,6.5,9.3,11').split(',').map(Number);
    for (const t of times) {
      const url = await p.evaluate((t) => window.still(t), t);
      const f = path.join(OUT, `still-${String(t).replace('.', '_')}s.png`);
      fs.writeFileSync(f, Buffer.from(url.split(',')[1], 'base64'));
      console.log(f);
    }
  } else if (mode === 'check') {
    // "optical flow" of the camera path: per-frame screen motion and zoom of the point the camera looks at
    const rows = await p.evaluate(() => {
      const out = []; let prev = null;
      for (let i = 0; i <= 14.5 * 30; i++) { const t = i / 30; const c = window.camAt(t);
        const a = window.projectAt(t, 720, 0, c.z - 200), b = window.projectAt(t, 720, 0, c.z + 200);
        const scale = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const r = { t, z: c.z, d: c.d, p: c.p, scale };
        if (prev) { r.vz = (c.z - prev.z) * 30; r.zoom = Math.log(c.d / prev.d) * 30; }
        out.push(r); prev = r; }
      return out; });
    let jumps = 0;
    for (let i = 2; i < rows.length; i++) { const a = rows[i - 1], c = rows[i]; const dv = Math.abs(c.vz - a.vz), dz = Math.abs(c.zoom - a.zoom); if (dv > 450 || dz > 0.9) { jumps++; console.log(`t=${c.t.toFixed(2)} speed ${a.vz.toFixed(0)}→${c.vz.toFixed(0)} px/s, zoom ${a.zoom.toFixed(2)}→${c.zoom.toFixed(2)}`); } }
    console.log(`checked ${rows.length} frames at 30 fps; sudden changes: ${jumps}`);
    fs.writeFileSync(path.join(OUT, 'camera-check.json'), JSON.stringify(rows));
  } else if (mode === 'video') {
    const fps = Number(process.argv[3] || 60);
    const parts = [];
    await p.exposeFunction('__chunk', (b64) => { parts.push(Buffer.from(b64, 'base64')); });
    await p.exposeFunction('__progress', (i, n, ms) => console.log(`frame ${i}/${n}  ${(ms / 1000).toFixed(0)} s`));
    const r = await p.evaluate((fps) => window.video(fps), fps);
    const f = path.join(OUT, fps === 60 ? 'stubread-flythrough.mp4' : `stubread-flythrough-${fps}fps.mp4`);
    fs.writeFileSync(f, Buffer.concat(parts));
    console.log(f, r);
  }
  await b.close(); server.close();
})().catch((e) => { console.error(e); process.exit(1); });
