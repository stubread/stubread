// Content script: finds the token address on the page, asks the service worker, shows a small receipt
// in a closed Shadow DOM (page styles and scripts cannot reach into it). Text only, never innerHTML from data.
(() => {
  if (window.__stubread) return;
  window.__stubread = true;
  const ADDR = /0x[0-9a-fA-F]{40}/;

  function findToken() {
    const host = location.hostname;
    const path = location.pathname;
    if (host === 'robinhoodchain.blockscout.com') { const m = path.match(/\/(token|address)\/(0x[0-9a-fA-F]{40})/); return m ? m[2] : null; }
    // GeckoTerminal / DexScreener: only the address in the URL counts (never links in page content, which anyone
    // can put there). It is usually a pool; the service worker turns it into the pool's base token.
    const m = path.match(/^\/robinhood\/(?:pools\/)?(0x[0-9a-fA-F]{40})(?:\/|$)/);
    return m ? { pool: m[1] } : null;
  }

  const el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.className = css; if (text != null) e.textContent = text; return e; };
  let hostEl = null;

  function render(r, address) {
    hostEl?.remove();
    hostEl = document.createElement('stubread-panel');
    Object.assign(hostEl.style, { position: 'fixed', right: '18px', bottom: '18px', zIndex: 2147483646 });
    const root = hostEl.attachShadow({ mode: 'closed' });
    const st = el('style');
    st.textContent = `
      :host { all: initial; }
      .p { width: 320px; box-sizing: border-box; background: #000; color: #fff; border: 1px solid #2a2a2a; border-radius: 24px; padding: 16px 18px 14px;
        font: 400 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; cursor: grab; touch-action: none; box-shadow: 0 12px 40px rgba(0,0,0,.5); }
      .top { display: flex; justify-content: space-between; align-items: center; font: 400 11px ui-monospace, monospace; color: #9a9a9a; gap: 8px; }
      .x { background: none; border: 0; color: #9a9a9a; font: 400 18px/1 system-ui; cursor: pointer; width: 32px; height: 32px; border-radius: 16px; }
      .x:hover { color: #fff; } .x:focus-visible, a:focus-visible, .w:focus-visible { outline: 2px solid #ffb829; outline-offset: 2px; }
      .v { margin: 10px 0 0; font-size: 18px; line-height: 1.25; color: #ffb829; } .v.clear { color: #1fae92; }
      ul { list-style: none; padding: 0; margin: 10px 0 0; display: grid; gap: 7px; }
      li { display: grid; grid-template-columns: 14px 1fr; gap: 8px; color: #e6e6e6; }
      li i { font-style: normal; color: #ffb829; } li.note { color: #9a9a9a; } li.note i { color: #767676; }
      .b { margin-top: 10px; font: 400 11px/1.6 ui-monospace, monospace; color: #8a8a8a; word-break: break-all; }
      .row { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; gap: 10px; }
      a { color: #ececec; text-decoration: underline; text-decoration-color: #555; text-underline-offset: 4px; } a:hover { text-decoration-color: #8052ff; }
      .w { background: none; border: 1px solid #2a2a2a; color: #bdbdbd; border-radius: 24px; padding: 6px 12px; font: 400 12px system-ui; cursor: pointer; }
      .w[aria-pressed="true"] { border-color: #8052ff; color: #fff; }
      .f { margin-top: 8px; font-size: 10.5px; color: #767676; }`;
    const p = el('div', 'p');
    p.setAttribute('role', 'complementary'); p.setAttribute('aria-label', 'Stubread receipt');
    const top = el('div', 'top');
    top.append(el('span', null, `STUBREAD · ${r?.symbol ? String(r.symbol).slice(0, 20) + ' ' : ''}${address.slice(0, 6)}…${address.slice(-4)}`));
    const x = el('button', 'x', '×'); x.setAttribute('aria-label', 'Close Stubread panel'); x.onclick = () => hostEl.remove();
    top.append(x); p.append(top);
    if (!r || r.error) {
      p.append(el('p', 'v', r?.error === 'chain_busy' ? 'The chain RPC is busy — nothing guessed.' : r?.error === 'offline' ? 'Stubread server not reachable.' : r?.error === 'unknown_pool' ? 'Could not tell which token this page is about, so nothing was read.' : 'Could not read this address.'));
    } else {
      p.append(el('p', `v ${r.verdict.tone === 'flag' ? '' : 'clear'}`, r.verdict.text));
      const ul = el('ul');
      for (const f of r.findings.filter((f) => f.level === 'flag').concat(r.findings.filter((f) => f.level !== 'flag')).slice(0, 3)) {
        const li = el('li', f.level === 'flag' ? '' : 'note'); li.append(el('i', null, f.level === 'flag' ? '▲' : '△'), el('span', null, f.text)); ul.append(li);
      }
      p.append(ul, el('div', 'b', `block ${r.block.toLocaleString('en-US')} · ${r.fingerprint}${r.cache === 'hit' ? ' · re-checked' : ''}`));
      const row = el('div', 'row');
      const a = el('a', null, 'Full receipt →'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      const w = el('button', 'w', 'Watch'); w.setAttribute('aria-pressed', 'false');
      chrome.storage.local.get('watch').then(({ watch = {} }) => { if (watch[`${r.address}:${r.intent}`]) { w.setAttribute('aria-pressed', 'true'); w.textContent = 'Watching'; } });
      w.onclick = () => {
        const on = w.getAttribute('aria-pressed') !== 'true';
        chrome.runtime.sendMessage({ type: 'watch', on, address: r.address, intent: r.intent, fingerprint: r.fingerprint, symbol: r.symbol }).then(() => { w.setAttribute('aria-pressed', String(on)); w.textContent = on ? 'Watching' : 'Watch'; });
      };
      row.append(a, w); p.append(row);
    }
    p.append(el('div', 'f', 'Heuristic read of on-chain data. Not financial advice. Not an audit.'));
    root.append(st, p);
    // drag
    let d = null;
    p.addEventListener('pointerdown', (e) => { if (e.target.closest('a,button')) return; const rc = hostEl.getBoundingClientRect(); d = { x: e.clientX - rc.left, y: e.clientY - rc.top }; p.setPointerCapture(e.pointerId); });
    p.addEventListener('pointermove', (e) => { if (!d) return; Object.assign(hostEl.style, { left: Math.max(0, Math.min(innerWidth - 330, e.clientX - d.x)) + 'px', top: Math.max(0, Math.min(innerHeight - 80, e.clientY - d.y)) + 'px', right: 'auto', bottom: 'auto' }); });
    p.addEventListener('pointerup', () => { d = null; });
    document.documentElement.append(hostEl);
  }

  let last = null;
  async function run() {
    const found = findToken();
    const key = typeof found === 'string' ? found : found?.pool;
    if (!key || !ADDR.test(key) || key === last) return;
    last = key;
    const pool = typeof found === 'string' ? null : await chrome.runtime.sendMessage({ type: 'pool', address: key }).catch(() => ({ error: 'offline' }));
    const address = pool ? pool.token : found;
    if (!address || !ADDR.test(address)) { if (key === last) render({ error: pool?.error || 'unknown_pool' }, key); return; }
    const r = await chrome.runtime.sendMessage({ type: 'ask', address, intent: 'renounce_status' }).catch(() => ({ error: 'offline' }));
    if (key === last) render(r, address);
  }
  run();
  // Single-page apps change the URL without reloading.
  let href = location.href;
  setInterval(() => { if (location.href !== href) { href = location.href; last = null; hostEl?.remove(); run(); } else if (!last) run(); }, 1200);
})();
