// Landing page logic (moved out of index.html so a strict CSP can forbid inline scripts).
import { GlassScene } from '/js/glass.js';
import { glassify } from '/js/glass-ui.js';
import { flowRibbons } from '/js/flow.js';
import { interact } from '/js/interact.js';
import { smoothWheel } from '/js/smooth.js';
import { receiptLines, printInto, toast, askApi, ERRORS, esc, short, num, track, meaning, NET, setNet, rpcUrlOf, RPC_URL } from '/js/receipt.js';
import { mountWatch, syncWatch, onPush } from '/js/watch.js';
// visit / return_visit: one per day per browser, decided locally (only the event name is sent).
try {
  const today = new Date().toISOString().slice(0, 10), last = localStorage.getItem('rb_day');
  if (last !== today) { track(last ? 'return_visit' : 'visit'); localStorage.setItem('rb_day', today); }
} catch {}
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s) => document.querySelector(s);
const wide = () => innerWidth > 900;

glassify();
flowRibbons({ reduced });
interact({ reduced });
smoothWheel({ reduced });
// Hero: the glass flower sits behind the receipt slip (desktop) or above it (phone); the lens bends the headline.
const heroEl = $('#hero');
const scene = new GlassScene($('#gl'), {
  src: wide() ? '/img/flower-1400.webp' : '/img/flower-800.webp', lens: matchMedia('(hover: hover) and (pointer: fine)').matches, text: $('#h'), reduced, dprMax: wide() ? 1.25 : 1.1,
  box: (w, h) => {
    const hr = heroEl.getBoundingClientRect();
    if (w > 900) { const st = $('.stage').getBoundingClientRect(); return [st.left - hr.left + st.width * 0.34, h * 0.47, Math.min(st.width * 1.2, h * 1.1)]; }
    const sl = $('#slot').getBoundingClientRect();
    return [w * 0.5, sl.top - hr.top - 150, Math.min(w * 1.15, 560)];
  },
});
if (!scene.ok) heroEl.classList.add('nogl');
scene.followText(1800);
// Light that follows the pointer across any glass pane.
addEventListener('pointermove', (e) => {
  const g = e.target?.closest?.('.glass');
  if (!g) return;
  const r = g.getBoundingClientRect();
  g.style.setProperty('--mx', `${e.clientX - r.left}px`); g.style.setProperty('--my', `${e.clientY - r.top}px`);
}, { passive: true });
// Samples only seed the examples; if they fail to load the page still works (form, wallet, live reads).
const samples = await fetch('/samples.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
const K = {
  WETH: '0x0bd7d308f8e1639fab988df18a8011f41eacad73:renounce_status',
  NVDA: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec:renounce_status',
  USDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168:renounce_status',
  TIBBIR: '0x4db7374e966097be94c6680d49156d580f097bbf:renounce_status',
  AI: '0x2e8c31162b855a2ffa90f6f8634643ad6f111e18:contract_risk',
};
const EXAMPLES = Object.entries(K).filter(([, k]) => samples[k]);
let current = null;
let liveSeq = 0, userActed = false; // newest request wins; the intro never overwrites a visitor's own pick

// Watch the token on screen: a notification on this device when its control changes.
let heroWatch = null;
queueMicrotask(() => {
  heroWatch = mountWatch($('#watch'), $('#watchmsg'), () => (current?.address && (current.facts ? current.facts.kind === 'contract' : !!current.symbol) ? { address: current.address, net: current.network?.key || NET.key, symbol: current.symbol } : null), { track: () => track('alert_subscribe') });
  syncWatch().then(() => heroWatch.paint());
  onPush((m) => { toast(m.title); if (chgLoaded) loadChanges(); });
});
async function show(r, note) {
  current = r;
  $('#slot').classList.remove('stale');
  $('#open').href = `/r/${r.id}`;
  $('#means').textContent = meaning(r);
  $('#watchmsg').textContent = '';
  heroWatch?.paint();
  scene.setReport(r);
  if (!reduced) await new Promise((res) => setTimeout(res, 260));
  document.title = `${r.symbol || 'Token'}: ${r.verdict.text} — Stubread`;
  $('#slot').classList.add('printing');
  const done = await printInto($('#sheet'), receiptLines(r, { note, maxFindings: 2, compact: true }), { reduced, rowMs: 45 });
  if (done !== false) $('#slot').classList.remove('printing');
}
function setStatus(html, err = false) { const s = $('#status'); s.classList.toggle('err', err); s.innerHTML = html; $('#ask').classList.toggle('bad', err); }

function remember(r) {
  try {
    const seen = JSON.parse(localStorage.getItem('rb_seen') || '{}');
    seen[`${r.address}:${r.intent}`] = { fp: r.fingerprint, sym: r.symbol, at: Date.now() };
    const keys = Object.keys(seen).sort((a, b) => seen[b].at - seen[a].at).slice(0, 12);
    localStorage.setItem('rb_seen', JSON.stringify(Object.fromEntries(keys.map((k) => [k, seen[k]]))));
  } catch {}
}

async function live(q, intent) {
  const seq = ++liveSeq; userActed = true;
  const btn = $('#go');
  btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
  setStatus('Reading code, proxy slots and controllers at the newest block…');
  try {
    const r = await askApi(q, intent);
    if (seq !== liveSeq) return; // a newer pick is already on its way
    if (r.error) {
      setStatus(esc(ERRORS[r.error] || r.message || 'Could not read that address.'), true);
      if (['no_address', 'multiple_addresses', 'bad_request'].includes(r.error)) $('#slot').classList.add('stale');
      return;
    }
    const same = current && current.address === r.address && current.fingerprint === r.fingerprint;
    remember(r);
    track('result_shown');
    if (same) {
      current = r; $('#open').href = `/r/${r.id}`; heroWatch?.paint();
      setStatus(`<b>Same fingerprint, re-checked</b> at block ${num(r.last_validated_block || r.block)} · just now`);
    } else {
      setStatus(`<b>${r.cache === 'hit' ? 'Receipt re-checked' : 'New receipt'}</b> at block ${num(r.last_validated_block || r.block)} · just now`);
      await show(r, r.cache === 'hit' ? 'RE-CHECKED' : 'NEW READ');
    }
  } catch { if (seq === liveSeq) setStatus('The server did not answer. The receipt shown is the last one.', true); }
  finally { if (seq === liveSeq) { btn.removeAttribute('aria-busy'); btn.disabled = false; } }
}

// Testnet examples are read live (no saved receipt): stock tokens and WETH on chain 46630.
const TESTNET_EXAMPLES = [['AMZN', '0x5884aD2f920c162CFBbACc88C9C51AA75eC09E02'], ['TSLA', '0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E'], ['WETH', '0x33e4191705c386532ba27cBF171Db86919200B94']];
const tnTry = document.createElement('span'); tnTry.className = 'tntry'; tnTry.hidden = true;
for (const [label, addr] of TESTNET_EXAMPLES) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', 'false');
  b.onclick = () => { track('aha_action'); document.querySelectorAll('#try button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); $('#q').value = addr; live(addr); };
  tnTry.append(b);
}
const mnTry = document.createElement('span'); mnTry.className = 'mntry';
for (const [label, key] of EXAMPLES) {
  const b = document.createElement('button');
  const sr = samples[key];
  b.type = 'button'; b.textContent = sr.symbol && sr.symbol.length <= 2 ? sr.name : label; b.setAttribute('aria-pressed', 'false');
  b.onclick = () => {
    track('aha_action');
    document.querySelectorAll('#try button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const r = samples[key];
    $('#q').value = r.address;
    show(r, 'SAVED');
    live(r.address, r.intent);
  };
  mnTry.append(b);
}
$('#try').append(mnTry, tnTry);
// Network switch: mainnet by default; testnet is for checking a token before it launches.
function applyNet() {
  document.querySelectorAll('#netsw button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.net === NET.key)));
  mnTry.hidden = NET.key === 'testnet'; tnTry.hidden = NET.key !== 'testnet';
  $('#q').placeholder = NET.key === 'testnet' ? 'Paste a testnet token address (0x…)' : 'Paste a token address (0x…)';
}
document.querySelectorAll('#netsw button').forEach((b) => (b.onclick = () => { setNet(b.dataset.net); applyNet(); if (chgLoaded) loadChanges(); $('#q').focus(); }));
applyNet();

// What changed: control changes the server caught, newest first. Loaded when the section comes near the screen.
const ago = (t) => { const s = Math.max(1, Math.floor(Date.now() / 1000 - t)); return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
let chgLoaded = false;
let chgView = 'changes', chgData = null, chgAll = false;
const rowWatch = (address, symbol) => `<button class="link wbtn" type="button" data-a="${esc(address)}" data-s="${esc(symbol || '')}" aria-pressed="false">Watch</button>`;
function renderChanges() {
  const list = $('#chglist'), d = chgData, net = NET.key === 'testnet' ? ' on testnet' : '';
  document.querySelectorAll('#chgseg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === chgView)));
  if (!d) return;
  let rows = chgView === 'listed' ? d.listed || [] : d.changes;
  if (!rows.length) {
    list.innerHTML = chgView === 'listed'
      ? `<li class="chgempty">${net ? 'New pools are tracked on mainnet only.' : 'No new pools read yet this week. Each new token is read once, a few minutes after its first pool appears.'}</li>`
      : `<li class="chgempty">No control changes${net} in the last 30 days among the tokens we watch. When an owner moves, code is replaced or a power is granted, it shows up here with its receipt.</li>`;
    return;
  }
  const more = rows.length > 8 && !chgAll;
  if (more) rows = rows.slice(0, 8);
  list.innerHTML = (chgView === 'listed'
    ? rows.map((c) => `<li><i class="dot ${c.verdict?.tone === 'flag' ? 'flag' : ''}" aria-hidden="true"></i>
      <span class="sym">${esc(c.symbol || short(c.address))}</span>
      <span class="what"><b>${esc(c.verdict?.text || '')}</b><br>${esc(c.pair || '')}${c.dex ? ' · ' + esc(c.dex) : ''}${c.liq != null ? ` · $${num(Math.round(c.liq))} liquidity` : ''}</span>
      <span class="meta">pool ${ago(c.at)} · block ${num(c.block)}<br><a href="/r/${esc(c.id)}">Receipt →</a>${rowWatch(c.address, c.symbol)}</span></li>`).join('')
    : rows.map((c) => `<li><i class="dot ${c.verdict?.tone === 'flag' ? 'flag' : ''}" aria-hidden="true"></i>
      <span class="sym">${esc(c.symbol || short(c.address))}</span>
      <span class="what">${c.what.map((w, k) => (k ? esc(w) : `<b>${esc(w)}</b>`)).join('<br>')}</span>
      <span class="meta">${ago(c.at)} · block ${num(c.block)}<br><a href="/r/${esc(c.id)}">Receipt →</a>${rowWatch(c.address, c.symbol)}</span></li>`).join(''))
    + (more ? `<li class="chgmore"><button class="link" type="button" id="chgmore">Show all ${num((chgView === 'listed' ? d.listed : d.changes).length)}</button></li>` : '');
  if (more) $('#chgmore').onclick = () => { chgAll = true; renderChanges(); };
  const say = { set textContent(t) { toast(t); } };
  list.querySelectorAll('.wbtn').forEach((b) => mountWatch(b, say, () => ({ address: b.dataset.a, net: NET.key, symbol: b.dataset.s }), { idle: 'Watch', on: 'Watching', track: () => track('alert_subscribe') }));
}
document.querySelectorAll('#chgseg button').forEach((b) => (b.onclick = () => { chgView = b.dataset.v; chgAll = false; renderChanges(); }));
async function loadChanges() {
  chgLoaded = true;
  const list = $('#chglist'), meta = $('#chgmeta');
  $('#chgrss').href = NET.key === 'testnet' ? '/changes.xml?net=testnet' : '/changes.xml';
  let d;
  try { d = await (await fetch('/api/changes' + (NET.key === 'testnet' ? '?net=testnet' : ''))).json(); } catch { d = null; }
  if (!d || d.error) { chgData = null; list.innerHTML = '<li class="chgempty">Couldn’t load the change list just now. It will be here on your next visit.</li>'; return; }
  const net = NET.key === 'testnet' ? ' testnet' : '';
  meta.textContent = d.last_pass_at ? `Re-reading ${num(d.watching)}${net} tokens every 30 min · last check ${ago(d.last_pass_at)}${d.block ? ` at block ${num(d.block)}` : ''}` : `Re-reading the most-checked${net} tokens · first check runs shortly`;
  chgData = d;
  // an empty change list but fresh listings: open on what has something to show
  if (chgView === 'changes' && !d.changes.length && d.listed?.length) chgView = 'listed';
  renderChanges();
}
// Official contract strip: hidden until web/token.json names an address. The address is shown in full (never
// shortened), and the link reads it here like any other token, so the receipt says who can still change it.
fetch('/token.json', { cache: 'no-cache' }).then((r) => r.ok ? r.json() : null).then((t) => {
  const a = t?.address;
  if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) return;
  const tick = typeof t.ticker === 'string' ? t.ticker.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) : '';
  if (tick) $('#castrip .k').textContent = `Official contract · $${tick}`;
  $('#caAddr').textContent = a;
  $('#caRead').href = '/?q=' + a;
  $('#caCopy').onclick = () => navigator.clipboard?.writeText(a).then(() => toast('Contract address copied'), () => toast(a));
  $('#castrip').hidden = false;
}).catch(() => {});

// Live strip: the chain head ticks while the strip is on screen; counts come from the same server, nothing made up.
{
  let on = false, timer = 0;
  const put = (id, v) => { const e = $(id); if (e.textContent !== v) { e.textContent = v; e.classList.remove('tick'); void e.offsetWidth; e.classList.add('tick'); } };
  const pull = async () => {
    clearTimeout(timer);
    const d = await fetch('/api/pulse').then((r) => r.json()).catch(() => null);
    if (d && !d.error) {
      if (d.block) put('#pBlock', num(d.block));
      put('#pRead', d.rereading ? num(d.rereading) : '—');
      put('#pNew', num(d.listed_week || 0));
      put('#pHit', d.hit_rate != null ? Math.round(d.hit_rate * 100) + '%' : '—');
    }
    if (on && !document.hidden) timer = setTimeout(pull, 10_000);
  };
  new IntersectionObserver(([e]) => { on = e.isIntersecting; if (on) pull(); else clearTimeout(timer); }).observe($('.pulse'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && on) pull(); });
}
// Load the feed early (idle after first paint) so its height settles while it is still off-screen: nothing below it jumps.
const chgObs = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { chgObs.disconnect(); if (!chgLoaded) loadChanges(); } }, { rootMargin: '400px 0px' });
chgObs.observe($('#changes'));
(window.requestIdleCallback || ((f) => setTimeout(f, 1200)))(() => { if (!chgLoaded) { chgObs.disconnect(); loadChanges(); } }, { timeout: 2500 });
$('#ask').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  document.querySelectorAll('#try button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
  if (/0x[0-9a-fA-F]{40}/.test(q)) track('aha_action');
  if (!/0x[0-9a-fA-F]{40}/.test(q)) { setStatus(esc(q ? 'That isn’t a token address. Paste one that starts with 0x (42 characters).' : ERRORS.no_address), true); $('#slot').classList.add('stale'); $('#q').focus(); return; }
  live(q);
};
$('#q').addEventListener('input', () => { if ($('#ask').classList.contains('bad')) { setStatus(''); $('#slot').classList.remove('stale'); } });

// Paper: tilts toward the pointer; pull it down to tear off the link (the bloom flinches).
const paper = $('#paper');
let drag = null;
addEventListener('pointermove', (e) => {
  if (reduced || !wide()) return;
  if (drag) { const dy = Math.max(0, e.clientY - drag.y); drag.dy = dy; paper.style.transform = `translateY(${dy * 0.5}px) rotate(${Math.min(4, dy / 45)}deg)`; return; }
  const r = paper.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) return;
  paper.style.transform = `rotateX(${((e.clientY - (r.top + r.height / 2)) / innerHeight) * -4}deg) rotateY(${((e.clientX - (r.left + r.width / 2)) / innerWidth) * 6}deg)`;
}, { passive: true });
paper.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; drag = { y: e.clientY, dy: 0 }; paper.setPointerCapture(e.pointerId); paper.style.transition = 'none'; });
addEventListener('pointerup', () => {
  if (!drag) return;
  const torn = drag.dy > 80; drag = null;
  paper.style.transition = 'transform 480ms cubic-bezier(.23,1,.32,1)'; paper.style.transform = '';
  if (torn) { copyLink(); scene.pulse(); }
});
$('#copy').onclick = copyLink;
function copyLink() {
  if (!current) return;
  const url = `${location.origin}/r/${current.id}`;
  track('share_click');
  navigator.clipboard?.writeText(url).then(() => toast('Receipt link copied'), () => toast(url));
}

// ---------- How it reads: tabs with the real calls and raw answers behind the WETH receipt ----------
const W = samples[K.WETH];
if (W) {
const blkHex = '0x' + Number(W.block).toString(16);
const rep = W.evidence.reproduce;
const hiWord = (a) => `0x${'0'.repeat(24)}<b>${esc(a.slice(2).toLowerCase())}</b>`;
const ctl = W.controllers.find((c) => c.role === 'proxy admin') || W.controllers[0];
const STEPS = [
  { t: 'Code', s: 'eth_getCode', icon: 'i-code', h: 'Is there a contract, and what kind?', p: 'The runtime bytecode tells a plain token from a proxy, a minimal clone or a wallet with an EIP-7702 delegation. Its hash goes into the fingerprint.',
    rows: [['call', `eth_getCode(${short(W.address)}, ${blkHex})`], ['raw', `<span class="raw">${W.code_size ?? '—'} bytes · keccak <b>${esc((W.codehash || '—').slice(0, 18))}…</b></span>`], ['reads as', `<span class="ans">${esc(W.proxy.type)} proxy</span>`]], r: 0 },
  { t: 'Proxy slots', s: 'eth_getStorageAt', icon: 'i-slots', h: 'Where does the logic really live?', p: 'Three standard storage slots point to the implementation, the proxy admin and the beacon. Most “renounced” checks never look here.',
    rows: [['call', `eth_getStorageAt(${short(W.address)}, 0x3608…2bbc, ${blkHex})`], ['raw', `<span class="raw">${hiWord(W.proxy.implementation)}</span>`], ['reads as', `<span class="ans">implementation ${short(W.proxy.implementation)} · admin ${short(W.proxy.admin)}</span>`]], r: 1 },
  { t: 'Controllers', s: 'eth_call owner()', icon: 'i-ctrl', h: 'Who can act on it today?', p: 'owner() on the token, owner() on the proxy admin, and on stock tokens the role holders of the beacon — every upgrade right confirmed by simulating upgradeTo at the same block.',
    rows: [['call', `owner() on ${short(W.proxy.admin)} @ ${blkHex}`], ['raw', `<span class="raw">${hiWord(ctl.who)}</span>`], ['reads as', `<span class="ans">${short(ctl.who)} can upgrade WETH</span>`]], r: 4 },
  { t: 'Fingerprint', s: 'sha256(facts)', icon: 'i-fp', h: 'Same facts, same receipt.', p: 'The facts are rounded and hashed. The next person who asks gets this receipt instantly — after the facts are re-read and the hash still matches.',
    rows: [['input', 'controllers · code hashes · slots · powers'], ['hash', `<span class="ok">${esc(W.fingerprint)}</span>`], ['block', num(W.block)]], r: 1 },
];
const steps = $('#steps');
let auto = null, userPicked = false, cur = -1;
STEPS.forEach((st, i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.setAttribute('role', 'tab'); b.id = `tab${i}`; b.setAttribute('aria-controls', 'panel');
  b.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#${st.icon}"/></svg><span>${esc(st.t)}<small>${esc(st.s)}</small></span><span class="bar" aria-hidden="true"></span>`;
  b.onclick = () => { userPicked = true; stopAuto(); pick(i); };
  b.onkeydown = (e) => { const n = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 0; if (n) { e.preventDefault(); userPicked = true; stopAuto(); pick((i + n + STEPS.length) % STEPS.length, true); } };
  steps.append(b);
});
function pick(i, focus) {
  cur = i;
  [...steps.children].forEach((b, j) => { b.setAttribute('aria-selected', String(i === j)); b.tabIndex = i === j ? 0 : -1; });
  if (focus) steps.children[i].focus();
  const st = STEPS[i];
  $('#panel').setAttribute('aria-labelledby', `tab${i}`);
  $('#panel').innerHTML = `<div class="in"><h3>${esc(st.h)}</h3><p>${esc(st.p)}</p>
    <dl class="call">${st.rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <button class="link" type="button" id="curl">Copy as curl <i>→</i></button></div>`;
  $('#curl').onclick = () => {
    const r = rep[Math.min(st.r, rep.length - 1)];
    navigator.clipboard?.writeText(`curl -s ${rpcUrlOf(current)} -H 'content-type: application/json' -d '${JSON.stringify({ jsonrpc: '2.0', id: 1, method: r.method, params: r.params })}'`).then(() => toast('curl copied — run it anywhere'), () => toast('Copy failed'));
  };
  steps.querySelectorAll('.bar').forEach((x) => x.getAnimations().forEach((a) => a.cancel()));
  if (auto && !reduced) steps.children[i].querySelector('.bar').animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], { duration: 3600, easing: 'linear', fill: 'forwards' });
}
function stopAuto() { clearInterval(auto); auto = null; steps.querySelectorAll('.bar').forEach((x) => x.getAnimations().forEach((a) => a.cancel())); }
pick(0);
// Walk through the four reads once when the section comes into view (stops on any interaction).
new IntersectionObserver(([e], io) => {
  if (!e.isIntersecting || userPicked || reduced) return;
  io.disconnect();
  auto = setInterval(() => { if (cur === STEPS.length - 1) return stopAuto(); pick(cur + 1); }, 3600);
  pick(0);
}, { threshold: 0.5 }).observe($('#how .reads'));
['pointerdown', 'focusin'].forEach((ev) => $('#how .reads').addEventListener(ev, () => { userPicked = true; stopAuto(); }));

// ---------- Same facts, same shape: two blooms, real fork states, fingerprint diff ----------
const fork = samples._fork;
const up = fork.scenarios.find((s) => /upgrades the proxy/.test(s.name));
const hand = fork.scenarios.find((s) => /ownership transferred/.test(s.name));
const NEW = '0x000000000000000000000000000000000000bEEF';
const STATES = [
  { label: 'The admin upgrades the proxy', call: up.calls?.[0], a: up.before.renounce_status, b: up.after.renounce_status, ctrl: W.controllers, hl: null, what: 'Implementation swapped. Same controller, new code: a new shape.' },
  { label: 'The admin hands over control', call: hand.calls?.[0], a: hand.before.renounce_status, b: hand.after.renounce_status, ctrl: [{ role: 'proxy admin', who: NEW }], hl: 0, what: `ProxyAdmin owner moved to ${short(NEW)}. The amber tendril now points at a new account.` },
  { label: 'Nothing happens, blocks pass', a: W.fingerprint, b: W.fingerprint, ctrl: W.controllers, hl: null, what: 'New blocks, no state change. Noise never moves the shape.' },
];
const pairBox = (w, h) => [w * 0.5, h * 0.56, Math.min(w * 0.95, h * 1.15)];
const bA = new GlassScene($('#ca'), { src: '/img/flower-800.webp', reduced, box: pairBox, dprMax: 1 });
const bB = new GlassScene($('#cb'), { src: '/img/flower-800.webp', reduced, box: pairBox, dprMax: 1 });
// the closing flower: a bud while it scrolls in, open by the time the last call to action is centred
const cf = new GlassScene($('#cf'), { src: '/img/flower-800.webp', reduced, box: (w, h) => [w * 0.5, h * 0.5, Math.min(w * 0.9, h * 1.15)], dprMax: 1 });
bA.setReport(W, { instant: true });
cf.setReport(W, { instant: true });
$('#capA').textContent = `WETH · fork of block ${num(fork.fork_block)}`;
const seg = $('#seg');
STATES.forEach((st, i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.setAttribute('role', 'radio');
  b.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-chev"/></svg><span>${esc(st.label)}</span>`;
  b.onclick = () => setState(i);
  b.onkeydown = (e) => { const n = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 0; if (n) { e.preventDefault(); setState((i + n + STATES.length) % STATES.length, true); } };
  seg.append(b);
});
const diffFp = (a, b) => [...b].map((ch, k) => (a[k] !== ch ? `<i>${esc(ch)}</i>` : esc(ch))).join('');
function setState(i, focus) {
  [...seg.querySelectorAll('button')].forEach((b, j) => { b.setAttribute('aria-checked', String(i === j)); b.tabIndex = i === j ? 0 : -1; });
  if (focus) seg.querySelectorAll('button')[i].focus();
  const st = STATES[i];
  bB.setReport({ ...W, fingerprint: st.b, controllers: st.ctrl }, { ghostFp: st.a !== st.b ? st.a : null });
  $('#capBt').textContent = i === 2 ? 'Blocks later' : 'After, on the fork';
  $('#capB').textContent = st.a !== st.b ? 'faint glass = the shape before' : 'shape unchanged';
  const same = st.a === st.b;
  $('#diff').innerHTML = `<div><span>before</span><span class="fp">${esc(st.a)}</span></div><div><span>after</span><span class="fp">${diffFp(st.a, st.b)}</span></div>
    <span class="verdict ${same ? 'same' : ''}">${same ? 'Same fingerprint. ' : ''}${esc(st.what)}</span>`;
  // the exact transaction, so the demo can be replayed on anyone's own fork
  const c = st.call, fb = fork.fork_block;
  $('#proof').innerHTML = !c
    ? `No transaction: two empty blocks were mined on the fork of block ${num(fb)}, and every read gave the same fingerprint.`
    : `Sent on a local fork of mainnet at block ${num(fb)}, as the real account <code>${esc(short(c.from))}</code> (impersonated): <code>${esc(c.fn)}</code> on <code>${esc(short(c.to))}</code>. Fork transaction <code>${esc(short(c.tx))}</code>, mined in fork block ${num(c.block)}. The fork is private; nothing was sent to the real chain.
    <details><summary>Replay it yourself</summary><pre>anvil --fork-url ${esc(RPC_URL.mainnet)} --fork-block-number ${fb}
cast rpc anvil_impersonateAccount ${esc(c.from)}
cast send ${esc(c.to)} ${esc(c.data)} --from ${esc(c.from)} --unlocked
${c.fn.startsWith('transferOwnership') ? `cast call ${esc(c.to)} "owner()(address)"   # now the new owner` : `cast storage ${esc(W.address)} 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc   # implementation slot: the new code`}</pre></details>`;
}
setState(0);

$('#mockrows').innerHTML = [['Implementation', W.proxy.implementation], ['Proxy admin', W.proxy.admin], ['Admin owner', ctl.who]].map(([k, v]) => `<div><span>${k}</span><span>${short(v)}</span></div>`).join('');
// ---------- Extension preview: the panel docks once when the frame scrolls into view; draggable ----------
const xp = document.createElement('div');
xp.className = 'xpanel';
const flagsW = W.findings.filter((f) => f.level === 'flag').slice(0, 2);
xp.innerHTML = `<div class="top"><img src="/img/mark.svg" width="18" height="18" alt=""><span>STUBREAD · WETH</span></div>
  <p class="v">${esc(W.verdict.text)}</p>
  <ul>${flagsW.map((f) => `<li><svg viewBox="0 0 12 12" aria-hidden="true"><use href="#i-held"/></svg><span>${esc(f.text)}</span></li>`).join('')}</ul>
  <p class="blk">block ${num(W.block)} · ${esc(W.fingerprint)}</p>
  <a class="link" href="/r/${esc(W.id)}">Full receipt <i>→</i></a>`;
const browser = $('.browser');
browser.removeAttribute('role');
browser.append(xp);
xp.style.visibility = 'hidden';
new IntersectionObserver(([e], io) => { if (!e.isIntersecting) return; io.disconnect(); xp.style.visibility = ''; if (!reduced) xp.classList.add('enter'); }, { threshold: 0.45 }).observe(browser);
let xd = null;
xp.addEventListener('pointerdown', (e) => { if (e.target.closest('a')) return; const r = xp.getBoundingClientRect(), pr = browser.getBoundingClientRect(); xd = { dx: e.clientX - r.left, dy: e.clientY - r.top, pr }; xp.setPointerCapture(e.pointerId); xp.classList.remove('enter'); });
xp.addEventListener('pointermove', (e) => {
  if (!xd) return;
  const x = Math.max(0, Math.min(xd.pr.width - xp.offsetWidth, e.clientX - xd.pr.left - xd.dx));
  const y = Math.max(42, Math.min(xd.pr.height - xp.offsetHeight, e.clientY - xd.pr.top - xd.dy));
  Object.assign(xp.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
});
xp.addEventListener('pointerup', () => { xd = null; });

} // end if (W): the demo sections need the saved WETH sample; the form and wallet below never do
// ---------- Wallet: read-only. We ask the wallet for its address (eth_requestAccounts) and nothing else. ----------
const providers = new Map(); // EIP-6963: every injected wallet announces itself
addEventListener('eip6963:announceProvider', (e) => { const d = e.detail; if (d?.info?.uuid && d.provider) providers.set(d.info.uuid, d); });
dispatchEvent(new Event('eip6963:requestProvider'));
const dlg = $('#wdlg');
let walletAddr = null, walletJob = 0, activeProvider = null;

function openWallet() {
  $('#wdlg-err').textContent = '';
  const box = $('#wprov');
  box.replaceChildren();
  const list = [...providers.values()];
  if (!list.length && window.ethereum) list.push({ info: { name: 'Browser wallet', icon: '' }, provider: window.ethereum });
  if (!list.length) { const p = document.createElement('p'); p.className = 'none'; p.textContent = 'No wallet extension found in this browser. Paste an address below — it works the same.'; box.append(p); }
  for (const d of list) {
    const b = document.createElement('button');
    b.type = 'button';
    if (/^data:image\/(png|svg\+xml|webp|jpeg);/.test(d.info.icon || '')) { const img = document.createElement('img'); img.src = d.info.icon; img.alt = ''; b.append(img); }
    else b.insertAdjacentHTML('beforeend', '<svg class="ico" style="width:28px;height:28px;color:#8052ff" aria-hidden="true"><use href="#i-wallet"/></svg>');
    b.append(document.createTextNode(String(d.info.name || 'Wallet').slice(0, 40)));
    b.onclick = () => connect(d.provider, b);
    box.append(b);
  }
  dlg.showModal();
  (box.querySelector('button') || $('#wpaste')).focus();
}
async function connect(provider, btn) {
  btn.setAttribute('aria-busy', 'true');
  try {
    const accs = await provider.request({ method: 'eth_requestAccounts' });
    if (!accs?.[0]) throw new Error('no account');
    activeProvider = provider;
    // One listener per provider, ever: reconnecting must not add a second scan per account change.
    if (!provider.__rbListen) { provider.__rbListen = true; provider.on?.('accountsChanged', (a) => { if (activeProvider === provider) a?.[0] ? scanWallet(a[0], 'wallet') : forgetWallet(); }); }
    dlg.close();
    scanWallet(accs[0], 'wallet');
  } catch (e) {
    $('#wdlg-err').textContent = e?.code === 4001 ? 'The wallet declined. Nothing was shared.' : 'The wallet did not answer. Try again, or paste the address.';
  } finally { btn.removeAttribute('aria-busy'); }
}
$('#walbtn').onclick = () => (walletAddr ? $('#wallet').scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) : openWallet());
$('#wpaste-go').onclick = () => {
  const m = $('#wpaste').value.match(/0x[0-9a-fA-F]{40}/);
  if (!m) { $('#wdlg-err').textContent = 'That isn’t an address. It starts with 0x and has 42 characters.'; return; }
  dlg.close(); scanWallet(m[0], 'pasted');
};
$('#wpaste').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#wpaste-go').click(); } });
$('#wforget').onclick = forgetWallet;
$('#getbeta').addEventListener('click', () => track('beta_click'));
$('#toask').addEventListener('click', (e) => { e.preventDefault(); scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); setTimeout(() => $('#q').focus({ preventScroll: true }), reduced ? 0 : 600); });
function forgetWallet() {
  walletAddr = null; walletJob++; activeProvider = null;
  try { localStorage.removeItem('rb_wallet'); } catch {}
  $('#wallet').hidden = true; $('#walbtn-t').textContent = 'Check the tokens in my wallet';
  toast('Wallet forgotten on this device');
}
const HELD = '<svg viewBox="0 0 12 12" aria-hidden="true"><use href="#i-held"/></svg>';
const CLEAR = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.8 10.4 9.8H1.6Z" fill="none" stroke="#1fae92" stroke-width="1.3"/></svg>';
async function scanWallet(addr, via) {
  const job = ++walletJob;
  if (via !== 'restored') track(via === 'wallet' ? 'wallet_connect' : 'aha_action');
  walletAddr = addr;
  try { localStorage.setItem('rb_wallet', JSON.stringify({ address: addr, via })); } catch {}
  $('#walbtn-t').textContent = `Wallet ${short(addr)}`;
  const box = $('#wallet'); box.hidden = false;
  $('#wtitle').innerHTML = `Reading the tokens in <b>${esc(short(addr))}</b>…`;
  $('#wlist').replaceChildren(); $('#wnote').textContent = ''; $('#wsum').textContent = '';
  let w;
  try { w = await (await fetch('/api/wallet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: addr, net: NET.key }) })).json(); } catch { w = { error: 'offline' }; }
  if (job !== walletJob) return;
  if (w.error) { $('#wtitle').textContent = w.error === 'rate_limited' ? 'Too many reads this minute. Try again shortly.' : w.error === 'chain_busy' ? 'The chain RPC is busy. Try again in a minute.' : 'Could not read that wallet.'; return; }
  $('#wtitle').innerHTML = `<b>${esc(short(w.owner))}</b> holds ${w.tokens.length} of the tokens we checked · block ${num(w.block)}`;
  $('#wnote').textContent = `Checked ${w.checked} tokens: everything with a trading pool on Robinhood Chain, plus every token read here. Anything else won’t show — paste it in the box above.${via === 'wallet' ? ' Read-only: nothing was signed.' : ''}`;
  const rows = w.tokens.map((t) => {
    const li = document.createElement('li');
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = `<span>${esc(t.symbol || short(t.address))}</span><span class="amt">${esc(t.amount)}</span><span class="st">${t.symbol ? '' : esc(short(t.address))}reading…</span>`;
    li.append(b); $('#wlist').append(li);
    // no pool and never read here (often an unasked airdrop): not read automatically, one tap reads it
    if (t.unlisted) { b.querySelector('.st').textContent = 'no pool · tap to read'; b.onclick = () => { $('#q').value = t.address; live(t.address, 'renounce_status'); }; }
    return { t, b };
  });
  // One receipt per token, in order; repeat questions are served from cache after a re-check.
  for (const { t, b } of rows.filter((x) => !x.t.unlisted).slice(0, 12)) {
    if (job !== walletJob) return;
    let r = await askApi(t.address, 'renounce_status').catch(() => ({ error: 'offline' }));
    // Busy minute: say so, wait, try once more instead of leaving the row on "reading…".
    if (r.error === 'rate_limited') { b.querySelector('.st').textContent = 'waiting a few seconds (rate limit)…'; await new Promise((res) => setTimeout(res, 1000 * Math.min(20, r.retry_after_s || 10))); if (job !== walletJob) return; r = await askApi(t.address, 'renounce_status').catch(() => ({ error: 'offline' })); }
    const st = b.querySelector('.st');
    if (r.error) { st.textContent = r.error === 'rate_limited' ? 'paused — tap to read' : 'tap to read'; b.onclick = () => { $('#q').value = t.address; live(t.address, 'renounce_status'); }; continue; }
    const flag = r.verdict.tone === 'flag';
    st.className = `st ${flag ? 'flag' : 'clear'}`;
    st.innerHTML = `${flag ? HELD : CLEAR}<span>${esc(r.verdict.text)}</span>`;
    b.onclick = () => { $('#wlist').querySelectorAll('button').forEach((x) => x.removeAttribute('aria-current')); b.setAttribute('aria-current', 'true'); $('#q').value = r.address; remember(r); show(r, 'YOUR WALLET'); if (!wide()) $('#slot').scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' }); };
  }
  // The answer a holder wants first: how many of their tokens someone can still change.
  const read = rows.slice(0, 12).map(({ b }) => b.querySelector('.st')).filter((s) => s.classList.contains('flag') || s.classList.contains('clear'));
  const held = read.filter((s) => s.classList.contains('flag')).length;
  if (read.length) $('#wsum').innerHTML = `<b>${held} of ${read.length}</b> ${read.length === 1 ? 'token' : 'tokens'} read can still be changed by someone.`;
  for (const { t, b } of rows.slice(12)) { b.querySelector('.st').textContent = 'tap to read'; b.onclick = () => { $('#q').value = t.address; live(t.address, 'renounce_status'); }; }
}
try { const sw = JSON.parse(localStorage.getItem('rb_wallet') || 'null'); if (sw?.address && /^0x[0-9a-fA-F]{40}$/.test(sw.address)) scanWallet(sw.address, 'restored'); } catch {}

// ---------- Since your last visit ----------
(async () => {
  // Once a day, after the page is idle: three re-reads must not land on every visit.
  let seen; try { seen = JSON.parse(localStorage.getItem('rb_seen') || '{}'); } catch { return; }
  const today = new Date().toISOString().slice(0, 10);
  if (localStorage.getItem('rb_since_day') === today) return;
  localStorage.setItem('rb_since_day', today);
  await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 4000 }) : setTimeout(r, 2500)));
  const keys = Object.keys(seen).slice(0, 3);
  if (!keys.length) return;
  const moved = [];
  for (const k of keys) {
    const [addr, intent] = k.split(':');
    const r = await askApi(addr, intent).catch(() => null);
    if (r && !r.error && r.fingerprint !== seen[k].fp) moved.push(r);
  }
  if (!moved.length) return;
  const el = $('#since');
  el.innerHTML = `Since your last visit: ${moved.map((r, i) => `<button type="button" data-i="${i}">${esc(r.symbol || short(r.address))} changed</button>`).join(', ')}`;
  el.classList.add('on');
  el.querySelectorAll('button').forEach((b) => { b.onclick = () => { const r = moved[+b.dataset.i]; remember(r); show(r, 'CHANGED'); }; });
})();

// Live usage line only once it means something.
fetch('/api/stats').then((r) => r.json()).then((s) => {
  const asks = (s.all?.cache_hit || 0) + (s.all?.cache_miss || 0) + (s.all?.cache_refresh || 0);
  if (asks >= 20 && s.hit_rate != null) $('#live').textContent = `${Math.round(s.hit_rate * 100)}% of asks answered from a re-checked receipt · Built on Robinhood Chain`;
}).catch(() => {});

// ---------- Intro ≤ 1.5 s: words rise, the bloom gathers under a read line, the WETH receipt prints ----------
const words = [...document.querySelectorAll('h1 .w > span')];
function finishIntro() { document.body.classList.remove('intro'); words.forEach((w) => w.getAnimations().forEach((a) => a.finish())); }
document.querySelector('#try button').setAttribute('aria-pressed', 'true');
const qp = new URLSearchParams(location.search).get('q');
if (qp) { $('#q').value = qp.slice(0, 200); setTimeout(() => live(qp.slice(0, 200)), 800); }
if (reduced) { finishIntro(); if (W) show(W, 'SAVED'); }
else {
  setTimeout(() => { if (!userActed && W) show(W, 'SAVED'); }, 240);
  setTimeout(finishIntro, 720);
  addEventListener('keydown', finishIntro, { once: true });
  addEventListener('pointerdown', finishIntro, { once: true });
}
