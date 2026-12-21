// /r/{id} page logic.
import { GlassScene } from '/js/glass.js';
import { receiptLines, printInto, toast, esc, short, num, ERRORS, track, meaning, plainRole, rpcUrlOf } from '/js/receipt.js';
import { mountWatch, syncWatch, onPush } from '/js/watch.js';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s) => document.querySelector(s);
const id = location.pathname.split('/').pop();
const ago = (s) => { const d = Math.max(0, Date.now() / 1000 - s); return d < 90 ? `${Math.round(d)} s ago` : d < 5400 ? `${Math.round(d / 60)} min ago` : d < 172800 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} days ago`; };
const rpcBody = (c) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: c.method, params: c.params });

const res = await fetch(`/api/r/${encodeURIComponent(id)}`).catch(() => null);
const r = res && res.ok ? await res.json() : null;
const wrap = $('#wrap');

if (!r) {
  wrap.innerHTML = `<section class="empty col"><h1>This receipt isn’t on this server.</h1><p>Receipt ids are local to the server that printed them. Paste the token and a fresh one prints in about a second.</p>
    <form class="ask glass" action="/" method="get"><label class="sr" for="q">Token address</label><input id="q" name="q" placeholder="0x…" spellcheck="false"><button class="btn" type="submit">Read it</button></form></section>`;
  document.title = 'Receipt not found — Stubread';
} else {
  // the token's own glass flower sits behind the receipt slip, so the slip bends it
  const bg = new GlassScene($('#bg'), { src: innerWidth > 900 ? '/img/flower-1400.webp' : '/img/flower-800.webp', reduced, dprMax: 1.25,
    box: (w, h) => (w > 900 ? [Math.max(320, (w - 1240) / 2 + 300), h * 0.5, Math.min(700, h * 0.95)] : [w * 0.5, h * 0.42, w * 1.1]) });
  bg.setReport(r, { instant: true });
  const tone = r.verdict.tone === 'flag' ? '' : 'clear';
  const superseded = r.superseded_by;
  // The line someone would paste into a group: who can change it, in plain words, with the block.
  const accounts = [...new Map((r.controllers || []).map((c) => [String(c.who).toLowerCase(), c])).values()];
  const shareText = r.verdict.tone === 'flag' && accounts.length
    ? `${r.symbol || short(r.address)} on Robinhood Chain: ${accounts.length === 1 ? 'one account' : accounts.length + ' accounts'} can still change it (${accounts.slice(0, 2).map((c) => `${short(c.who)} ${plainRole(c.role)}`).join('; ')}). Read at block ${num(r.block)}. Check it yourself:`
    : `${r.symbol || short(r.address)} on Robinhood Chain: ${r.verdict.text}. Read at block ${num(r.block)}. Check it yourself:`;
  document.title = `${r.symbol || short(r.address)}: ${r.verdict.text} — Stubread receipt`;
  wrap.innerHTML = `
    <section class="col">
      <div class="slot"><div class="mouth" aria-hidden="true"></div><div class="paper"><div class="sheet" id="sheet" aria-label="Receipt"></div></div></div>
      <div class="acts"><button class="link" type="button" id="copy">Copy link</button><a class="link" id="sx" target="_blank" rel="noopener noreferrer">Share on X</a><a class="link" id="stg" target="_blank" rel="noopener noreferrer">Telegram</a><button class="link" type="button" id="copyjson">Copy JSON</button></div>
    </section>
    <section class="col main">
      <h1>${esc(r.symbol || 'This address')} · <span class="tone ${tone}">${esc(r.verdict.text)}</span></h1>
      <p class="meta">read at block <b>${num(r.block)}</b> · ${ago(r.created_at)}<br>last re-checked at block <b>${num(r.last_validated_block || r.block)}</b> · ${ago(r.last_validated_at || r.created_at)}<br>fingerprint <b>${esc(r.fingerprint)}</b>${superseded ? `<br><span style="color:var(--saffron)">superseded — the facts changed after this receipt: <a href="/r/${esc(superseded)}">newer receipt →</a></span>` : ''}</p>
      <p class="means">${esc(meaning(r))}</p>
      <p class="narr">${esc(r.narrative)}</p>
      <div class="challenge"><button class="btn" type="button" id="chal">Challenge it</button><small>Re-reads every fact from scratch at the newest block, ignoring the cache, and compares.</small></div>
      <div class="verdictbox" id="vb" aria-live="polite"></div>
      ${r.facts?.kind === 'contract' ? `<div class="challenge"><button class="btn ghost" type="button" id="watch" aria-pressed="false">Watch for changes</button><small id="watchmsg" aria-live="polite">Get a notification on this device if its code, owner or powers change. No account, no wallet, up to 10 tokens.</small></div>` : ''}
      <h2>Check it yourself</h2>
      <details class="raw" open><summary>The reads behind this receipt (block ${num(r.block)})</summary>
        <div class="calls">${(r.evidence?.reproduce || []).map((c, i) => `<div class="c"><span>${esc(c.method)}(${esc(c.params.map((p) => typeof p === 'object' ? (p.data || '') + ' → ' + short(p.to) : short(p)).join(', '))})<small>${esc(c.note || '')}</small></span><button class="link" type="button" data-i="${i}">Copy curl</button></div>`).join('')}</div>
      </details>
      <details class="raw"><summary>Explorer links</summary><ul class="links">${(r.evidence?.links || []).map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a></li>`).join('')}</ul></details>
      <details class="raw"><summary>All facts (JSON)</summary><pre id="facts"></pre></details>
      <h2>History of this question</h2>
      <ul class="hist">${(r.history || []).map((h) => `<li class="${h.id === r.id ? 'cur' : ''}"><span>${num(h.block)}</span><a href="/r/${esc(h.id)}">${esc(h.verdict.text)} · ${esc(h.fingerprint)}${h.superseded_by ? ' <span class="old">(superseded)</span>' : ''}</a></li>`).join('')}</ul>
      <p class="fine">${esc(r.disclaimer || 'Heuristic read of on-chain data. Not financial advice. Not an audit.')} Built on Robinhood Chain.</p>
    </section>`;
  $('#facts').textContent = JSON.stringify(r.facts, null, 2);
  printInto($('#sheet'), receiptLines(r, { full: true, note: superseded ? 'SUPERSEDED' : 'RECEIPT ' + r.id.toUpperCase() }), { reduced, rowMs: 45 });
  const url = `${location.origin}/r/${r.id}`;
  $('#copy').onclick = () => { track('share_click'); navigator.clipboard?.writeText(`${shareText} ${url}`).then(() => toast('Link + one-line summary copied'), () => toast(url)); };
  $('#sx').href = `https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(url)}`;
  $('#stg').href = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(shareText)}`;
  for (const a of [$('#sx'), $('#stg')]) a.addEventListener('click', () => track('share_click'));
  if ($('#watch')) {
    const w = mountWatch($('#watch'), $('#watchmsg'), () => ({ address: r.address, net: r.network?.key || 'mainnet', symbol: r.symbol }), { track: () => track('alert_subscribe') });
    syncWatch().then(w.paint);
    onPush((m) => toast(`${m.title}. Open the newest receipt from the history below.`));
  }
  $('#copyjson').onclick = () => navigator.clipboard?.writeText(JSON.stringify(r, null, 2)).then(() => toast('JSON copied'), () => toast('Copy failed'));
  document.querySelectorAll('.calls button').forEach((b) => {
    b.onclick = () => navigator.clipboard?.writeText(`curl -s ${rpcUrlOf(r)} -H 'content-type: application/json' -d '${rpcBody(r.evidence.reproduce[+b.dataset.i])}'`).then(() => toast('curl copied — run it anywhere'), () => toast('Copy failed'));
  });
  $('#chal').onclick = async () => {
    track('challenge_click');
    const btn = $('#chal'), vb = $('#vb');
    btn.setAttribute('aria-busy', 'true');
    vb.classList.add('on'); vb.innerHTML = 'reading every fact again at the newest block, cache off…';
    try {
      const c = await (await fetch(`/api/r/${r.id}/challenge`, { method: 'POST' })).json();
      if (c.error) { vb.textContent = ERRORS[c.error] || c.message || 'Challenge failed.'; return; }
      vb.innerHTML = c.outcome === 'confirmed'
        ? `<span class="ok">Confirmed.</span> Fresh read at block <b>${num(c.fresh.block)}</b> gives the same fingerprint and the same verdict. (${c.timings?.total_ms ?? '—'} ms)`
        : c.outcome === 'facts_changed_new_receipt'
          ? `<span class="chg">The facts changed.</span> Block <b>${num(c.fresh.block)}</b>: “${esc(c.fresh.verdict.text)}”. <a href="/r/${esc(c.fresh.id)}">New receipt →</a>`
          : `<span class="chg">Same fingerprint, different verdict</span> — logged for review. Thank you.`;
    } catch { vb.textContent = 'The server did not answer. Try again in a minute.'; }
    finally { btn.removeAttribute('aria-busy'); }
  };
}
