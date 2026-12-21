const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

chrome.action.setBadgeText({ text: '' });

$('#f').onsubmit = async (e) => {
  e.preventDefault();
  const m = $('#a').value.match(/0x[0-9a-fA-F]{40}/);
  const out = $('#out');
  out.replaceChildren(el('p', 'b', m ? 'reading at the newest block…' : 'Paste a 0x… address (42 characters).'));
  if (!m) return;
  const r = await chrome.runtime.sendMessage({ type: 'ask', address: m[0], intent: 'renounce_status' }).catch(() => ({ error: 'offline' }));
  if (!r || r.error) { out.replaceChildren(el('p', 'v', r?.error === 'offline' ? 'Stubread server not reachable.' : r?.error === 'chain_busy' ? 'Chain RPC busy — try again in a minute.' : 'Could not read that address.')); return; }
  const a = el('a', null, 'Full receipt →'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  const w = el('button', 'w', 'Watch');
  w.onclick = async () => { await chrome.runtime.sendMessage({ type: 'watch', on: true, address: r.address, intent: r.intent, fingerprint: r.fingerprint, symbol: r.symbol }); w.textContent = 'Watching'; w.disabled = true; list(); };
  const row = el('p', 'b'); row.append(a, w);
  out.replaceChildren(el('p', `v ${r.verdict.tone === 'flag' ? '' : 'clear'}`, `${r.symbol || short(r.address)} · ${r.verdict.text}`), el('p', 'b', `block ${r.block.toLocaleString('en-US')} · ${r.fingerprint}`), row);
};

async function list() {
  const { watch = {} } = await chrome.storage.local.get('watch');
  const ul = $('#list');
  const items = Object.entries(watch);
  if (!items.length) { ul.replaceChildren(el('li', 'empty', 'Nothing yet. Press Watch on a receipt; you get a notice when its facts change.')); return; }
  ul.replaceChildren(...items.map(([k, v]) => {
    const [addr, intent] = k.split(':');
    const li = el('li');
    const left = el('span', v.changed_at ? 'chg' : null, `${v.sym || short(addr)}${v.changed_at ? ' · changed' : ''}`);
    const rm = el('button', null, 'Remove'); rm.setAttribute('aria-label', `Stop watching ${v.sym || addr}`);
    rm.onclick = async () => { await chrome.runtime.sendMessage({ type: 'watch', on: false, address: addr, intent }); list(); };
    li.append(left, rm);
    return li;
  }));
}
list();
