// Receipt rendering shared by the landing page and /r/{id}. Pure DOM, no framework.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const short = (a) => (/^0x[0-9a-f]{40}$/i.test(a || '') ? a.slice(0, 6) + '…' + a.slice(-4) : a || '—');
export const num = (n) => Number(n).toLocaleString('en-US');
const QUESTION = { contract_risk: 'contract powers', holder_concentration: 'holder concentration', deployer: 'who deployed it', wallet_history: 'wallet', renounce_status: 'who can change it?' };

/** Barcode drawn from the fingerprint hash itself: same facts, same bars. */
export function bars(fp) {
  const hex = String(fp || '').split('_').pop() || '0';
  let x = 0; const rects = [];
  for (const ch of hex) {
    const v = parseInt(ch, 16);
    const w = 1 + (v & 3), gap = 1 + ((v >> 2) & 3);
    rects.push(`<rect x="${x}" y="0" width="${w}" height="34"/>`);
    x += w + gap;
  }
  return `<svg class="bars" viewBox="0 0 ${x} 34" preserveAspectRatio="none" role="img" aria-label="Barcode of fingerprint ${esc(fp)}"><g fill="currentColor">${rects.join('')}</g></svg>`;
}

export function receiptLines(r, { note = '', maxFindings = 4, full = false, compact = false } = {}) {
  const ctr = r.controllers || [];
  const p = r.proxy || r.facts?.proxy || {};
  const flag = r.verdict?.tone === 'flag';
  const seen = new Set();
  const ctrRows = ctr.filter((c) => { const k = c.role + c.who; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, full ? 20 : 4);
  // With named controllers, "control (if any)" contradicts the verdict: say where control sits instead.
  const fixText = (f) => (f.code === 'no_owner_fn' && ctrRows.length ? { ...f, text: 'No owner() function. Control sits with the accounts listed below.' } : f);
  const ranked = compact ? [...r.findings].sort((a, b) => (a.level === 'flag' ? 0 : 1) - (b.level === 'flag' ? 0 : 1)) : r.findings;
  const finds = (full ? ranked : ranked.slice(0, maxFindings)).map(fixText);
  return [
    `<div class="hdr"><span>STUBREAD${r.chain_id === 46630 ? ' · <b class="tn">TESTNET</b>' : ''}</span><span>CHAIN ${r.chain_id || 4663}</span></div>`,
    `<div class="rule"></div>`,
    `<div class="big">${esc(r.symbol || (r.intent === 'wallet_history' ? 'Wallet' : 'Contract'))}</div>`,
    compact ? `<div class="kv"><span>TOKEN</span><span>${esc(short(r.address))}</span></div>` : `<div class="dim">${esc(r.address)}</div>`,
    `<div class="kv"><span>BLOCK</span><span>${num(r.block)}</span></div>`,
    `<div class="kv"><span>QUESTION</span><span>${esc(QUESTION[r.intent] || r.intent)}</span></div>`,
    `<div class="rule"></div>`,
    `<div class="vd ${flag ? 'flag' : ''}">${esc(r.verdict?.text)}</div>`,
    ...finds.map((f) => `<div class="f ${f.level}"><i aria-hidden="true">${f.level === 'flag' ? '▲' : '△'}</i><span><span class="sr">${f.level === 'flag' ? 'Flag: ' : 'Note: '}</span>${esc(f.text)}</span></div>`),
    `<div class="rule"></div>`,
    ...(ctrRows.length ? ctrRows.map((c) => `<div class="kv"><span>${esc((compact ? plainRole(c.role).replace('can replace the code', 'replaces code').replace('can hand out powers', 'grants powers') : `${plainRole(c.role)} · ${c.role}`).toUpperCase())}</span><span>${esc(short(c.who))}</span></div>`) : ['<div class="kv"><span>CONTROLLERS</span><span>none found</span></div>']),
    compact && ctrRows.length ? '' : `<div class="kv"><span>PROXY</span><span>${esc(p.type || 'none')}</span></div>`,
    `<div class="kv"><span>FINGERPRINT</span><span>${esc(compact ? String(r.fingerprint).slice(0, 15) + '…' : r.fingerprint)}</span></div>`,
    bars(r.fingerprint),
    compact ? '' : `<div class="code">eth_getStorageAt(${esc(short(r.address))}, 0x3608…2bbc, ${esc('0x' + Number(r.block).toString(16))})</div>`,
    `<div class="rule"></div>`,
    `<div class="foot"><span>${esc(note)}</span><span>NOT AN AUDIT</span></div>`,
  ].filter(Boolean);
}

let printing = 0;
/** Print line by line out of the printer mouth. Interruptible: a new print cancels the old one. */
export async function printInto(sheet, lines, { reduced = false, rowMs = 70 } = {}) {
  const job = ++printing;
  // Keep the paper at its old length while the new one feeds in: nothing below it jumps.
  const prevH = sheet.offsetHeight;
  if (!reduced && prevH) sheet.style.minHeight = prevH + 'px';
  sheet.innerHTML = lines.map((l) => `<div class="ln"><div>${l}</div></div>`).join('');
  if (reduced) return true;
  // ...and reserve the full new length before the rows feed in, so a first print doesn't push the page down either
  const fullH = sheet.offsetHeight;
  if (fullH > prevH) sheet.style.minHeight = fullH + 'px';
  const rows = [...sheet.querySelectorAll('.ln')];
  const step = rows.length > 14 ? Math.max(30, rowMs * 14 / rows.length) : rowMs;
  // Each row already sits at its final place; it is printed top-down by a clip, so nothing ever moves (no layout shift).
  rows.forEach((row) => { row.style.clipPath = 'inset(0 0 100% 0)'; });
  for (const row of rows) {
    if (job !== printing) return false;
    row.animate([{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 110, easing: 'linear', fill: 'forwards' });
    await new Promise((res) => setTimeout(res, step));
  }
  if (job !== printing) return false;
  rows.forEach((row) => { row.style.clipPath = ''; row.getAnimations().forEach((a) => a.cancel()); });
  if (sheet.style.minHeight) {
    const to = sheet.scrollHeight;
    sheet.animate([{ minHeight: sheet.style.minHeight }, { minHeight: to + 'px' }], { duration: 240, easing: 'cubic-bezier(.23,1,.32,1)' });
    sheet.style.minHeight = '';
  }
  return true;
}

/** Count a product event (name only). sendBeacon survives page unloads; failures are ignored on purpose. */
export function track(e) {
  try { navigator.sendBeacon?.(`/api/e?e=${encodeURIComponent(e)}`) || fetch(`/api/e?e=${encodeURIComponent(e)}`, { method: 'POST', keepalive: true }); } catch {}
}

/** Plain words for a controller's power (the technical name stays on the full receipt). */
export function plainRole(role) {
  const r = String(role || '');
  if (/grant roles/i.test(r)) return 'can hand out powers';
  if (/proxy admin|upgrader|upgradeTo|^beacon$/i.test(r)) return 'can replace the code';
  if (/^owner\(\)$/.test(r)) return 'owner';
  if (/defaultAdmin|DEFAULT_ADMIN/.test(r)) return 'admin';
  return r;
}

/** One plain sentence on what a verdict means for a holder. Never "safe"; it says what can happen. */
export function meaning(r) {
  if (!r || !r.verdict) return '';
  if (r.verdict.tone === 'flag') {
    const n = new Set((r.controllers || []).map((c) => String(c.who).toLowerCase())).size;
    return `${n ? (n === 1 ? 'One account' : `${n} accounts`) : 'Someone'} can still change this token — its code or its rules. Common for big tokens like WETH or stock tokens; worth a hard look on a fresh coin.`;
  }
  return 'No account holds a switch on this token right now. Holders and liquidity are a separate question.';
}

let tt;
export function toast(msg) {
  const t = document.querySelector('#toast');
  if (!t) return;
  t.textContent = msg; t.classList.add('on');
  clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2400);
}

/** Anonymous per-browser id for the daily limit (random, never tied to an address or IP). */
export function installId() {
  try {
    let id = localStorage.getItem('rb_install');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('rb_install', id); }
    return id;
  } catch { return 'web'; }
}

// Which network the visitor reads (remembered per browser). Receipts carry their own network.
export const NET = { key: (() => { try { return localStorage.getItem('sr_net') === 'testnet' ? 'testnet' : 'mainnet'; } catch { return 'mainnet'; } })() };
export function setNet(key) { NET.key = key === 'testnet' ? 'testnet' : 'mainnet'; try { localStorage.setItem('sr_net', NET.key); } catch {} }
export const RPC_URL = { mainnet: 'https://rpc.mainnet.chain.robinhood.com', testnet: 'https://rpc.testnet.chain.robinhood.com' };
export const rpcUrlOf = (r) => RPC_URL[r?.network?.key || (r?.chain_id === 46630 ? 'testnet' : 'mainnet')];

export async function askApi(q, intent) {
  const n = NET.key === 'testnet' ? '&net=testnet' : '';
  const url = (intent ? `/api/ask?intent=${encodeURIComponent(intent)}&q=${encodeURIComponent(q)}` : `/api/ask?q=${encodeURIComponent(q)}`) + n;
  const go = async () => { const res = await fetch(url, { headers: { 'x-install-id': installId() } }); return res.json().catch(() => ({ error: 'bad_response' })); };
  let body = await go();
  // retry_after_s ≤ 5 = this browser already has 3 reads in flight: wait and try once more.
  if (body.error === 'rate_limited' && (body.retry_after_s || 60) <= 5) { await new Promise((r) => setTimeout(r, 1500)); body = await go(); }
  return body;
}

export const ERRORS = {
  no_address: 'Paste a 0x… address (42 characters). You can add a question around it.',
  multiple_addresses: 'One address at a time, please.',
  chain_busy: 'The chain RPC is rate-limiting right now. Nothing was guessed — try again in a minute.',
  daily_limit: 'Daily limit reached for this browser. Saved receipts still open.',
  rate_limited: 'Busy minute — too many reads from this connection. Try again in about a minute.',
  cross_site: 'This request has to come from the Stubread page itself.',
  bad_request: 'That did not look like a token address.',
};
