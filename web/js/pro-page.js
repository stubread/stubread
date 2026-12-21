// Stubread Pro page: connect (EIP-6963), free sign-in signature, one ETH transfer, dashboard.
// The wallet is asked for exactly three things: accounts, personal_sign of our sign-in text, and the
// transfer the visitor presses "Pay" for (plus a network switch so it lands on Robinhood Chain).
import { toast, esc, short } from '/js/receipt.js';

const $ = (s) => document.querySelector(s);
const api = async (path, body) => {
  const res = await fetch('/api/pro/' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({ error: 'bad_response' }));
  return { status: res.status, ...j };
};
const ERR = {
  bad_signature: 'That signature did not match the wallet. Try signing in again.',
  expired: 'The sign-in request expired. Press the button again.',
  payments_closed: 'Payments on this network are not open yet.',
  wrong_sender: 'Pay from the same wallet you signed in with.',
  wrong_recipient: 'That transfer went to a different address.',
  too_little: 'That transfer is below the price of one month.',
  tx_failed: 'That transaction failed on-chain. Nothing was charged.',
  already_claimed: 'That transaction was already counted.',
  pro_required: 'This needs an active Pro plan.',
  unsupported_hook: 'Use a Discord or Slack webhook, or a Telegram bot sendMessage URL with chat_id.',
  limit: 'You are guarding the maximum of 3 wallets.',
  bad_address: 'That is not a 0x… address.',
  rate_limited: 'Too many tries in a minute. Wait a moment.',
};
const say = (t, err = false) => { const s = $('#status'); s.textContent = t; s.classList.toggle('err', err); };
const eth = (wei) => { const w = BigInt(wei); const whole = w / 10n ** 18n, frac = (w % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, ''); return whole + (frac ? '.' + frac.slice(0, 6) : ''); };

let cfg = null, me = null, provider = null, account = null, payNet = 'mainnet';

// ---------- wallets (EIP-6963, with window.ethereum as a fallback) ----------
const providers = new Map();
addEventListener('eip6963:announceProvider', (e) => { const d = e.detail; if (d?.info?.uuid && d.provider) providers.set(d.info.uuid, d); });
dispatchEvent(new Event('eip6963:requestProvider'));
function pickWallet() {
  return new Promise((resolve) => {
    const list = [...providers.values()];
    if (!list.length && window.ethereum) list.push({ info: { name: 'Browser wallet', icon: '' }, provider: window.ethereum });
    if (!list.length) { say('No wallet found in this browser. Install one (for example Rabby or MetaMask) and reload.', true); return resolve(null); }
    if (list.length === 1) return resolve(list[0].provider);
    const box = $('#wallets'); box.replaceChildren(); box.hidden = false;
    for (const d of list) {
      const b = document.createElement('button'); b.type = 'button';
      if (d.info.icon && /^data:image\/(png|svg\+xml|webp);/.test(d.info.icon)) { const i = document.createElement('img'); i.src = d.info.icon; i.alt = ''; b.append(i); }
      b.append(document.createTextNode(d.info.name || 'Wallet'));
      b.onclick = () => { box.hidden = true; resolve(d.provider); };
      box.append(b);
    }
    box.querySelector('button').focus();
  });
}
async function connect() {
  provider = provider || await pickWallet();
  if (!provider) return null;
  const accs = await provider.request({ method: 'eth_requestAccounts' });
  account = accs?.[0] || null;
  if (account) $('#s1').classList.add('done');
  return account;
}

// ---------- sign-in ----------
async function signIn() {
  const n = await api('nonce', { address: account });
  if (n.error) throw new Error(ERR[n.error] || n.error);
  say('Check your wallet: sign the Stubread sign-in text (free, no gas).');
  const signature = await provider.request({ method: 'personal_sign', params: [n.message, account] });
  const r = await api('verify', { nonce: n.nonce, signature });
  if (r.error) throw new Error(ERR[r.error] || r.error);
  me = r; $('#s2').classList.add('done');
}

// ---------- payment ----------
const hex = (n) => '0x' + BigInt(n).toString(16);
async function onRightChain(net) {
  const c = cfg.networks[net];
  const chainId = hex(c.chain_id);
  try { await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] }); }
  catch (e) {
    if (e?.code !== 4902 && !/unrecognized|not added|unknown chain/i.test(e?.message || '')) throw e;
    await provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId, chainName: net === 'testnet' ? 'Robinhood Chain Testnet' : 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer] }] });
  }
}
async function pay() {
  const c = cfg.networks[payNet];
  if (!c.pay_to) { say(ERR.payments_closed, true); return; }
  if (account.toLowerCase() !== me.address.toLowerCase()) { say(`Switch your wallet to ${short(me.address)}, the account you signed in with.`, true); return; }
  await onRightChain(payNet);
  say(`Check your wallet: send ${eth(c.price_wei)} ETH to Stubread (${short(c.pay_to)}).`);
  const tx = await provider.request({ method: 'eth_sendTransaction', params: [{ from: account, to: c.pay_to, value: hex(c.price_wei) }] });
  say('Sent. Waiting for the transfer to be confirmed on-chain…');
  for (let i = 0; i < 60; i++) {
    const r = await api('claim', { tx, net: payNet });
    if (r.ok) { me = r.account; $('#s3').classList.add('done'); say(`Pro is on until ${new Date(r.until * 1000).toLocaleDateString()}. Add a wallet to guard below.`); render(); toast('Pro is on'); return; }
    if (!['not_found_yet', 'not_confirmed', 'rate_limited'].includes(r.error)) { say(ERR[r.error] || 'Could not confirm that payment.', true); return; }
    await new Promise((res) => setTimeout(res, (r.retry_after_s || 3) * 1000));
  }
  say(`Still waiting for confirmation. Your transfer is ${tx.slice(0, 12)}…; reload this page in a minute and it will be counted.`, true);
}

// ---------- main button ----------
async function go() {
  const b = $('#cta'); b.disabled = true; b.setAttribute('aria-busy', 'true');
  try {
    if (!account) { say('Connecting…'); if (!await connect()) return; }
    if (!me) await signIn();
    if (!me.active || me.until * 1000 - Date.now() < 7 * 86400_000) await pay(); else say('Pro is active. Manage it below.');
  } catch (e) {
    say(e?.code === 4001 ? 'Cancelled in your wallet. Nothing was sent.' : (e?.message || 'Something went wrong.'), true);
  } finally { b.disabled = false; b.removeAttribute('aria-busy'); render(); }
}

// ---------- dashboard ----------
function render() {
  const signed = !!me;
  $('#dash').hidden = !signed;
  if (signed) { $('#s2').classList.add('done'); $('#s1').classList.add('done'); }
  if (me?.active) $('#s3').classList.add('done');
  $('#cta').textContent = !account && !signed ? 'Connect wallet' : !signed ? 'Sign in' : !me.active ? `Pay ${cfg ? eth(cfg.networks[payNet].price_wei) : ''} ETH` : me.until * 1000 - Date.now() < 7 * 86400_000 ? 'Add 30 days' : 'Pro is active';
  if (!signed) return;
  $('#who').textContent = me.address;
  const pill = $('#plan-pill');
  pill.className = 'pill' + (me.active ? '' : ' off');
  pill.textContent = me.active ? `Pro until ${new Date(me.until * 1000).toLocaleDateString()}${me.testnet ? ' · testnet' : ''}` : 'Not active';
  $('#watchlist').replaceChildren(...(me.watch || []).map((w) => {
    const li = document.createElement('li');
    li.innerHTML = `<span>${esc(w.wallet)}${w.net === 'testnet' ? ' · testnet' : ''}</span>`;
    const x = document.createElement('button'); x.className = 'x'; x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', `Stop guarding ${short(w.wallet)}`);
    x.onclick = async () => { const r = await api('watch', { wallet: w.wallet, net: w.net, remove: true }); if (!r.error) { me = { ...me, ...r }; render(); } };
    li.append(x); return li;
  }));
  if (!(me.watch || []).length) $('#watchlist').innerHTML = '<li>No wallet guarded yet.</li>';
  $('#hookstate').textContent = me.hook ? `Alerts go to ${me.hook.kind}: ${me.hook.hint}` : 'No destination yet: changes still show in the list on this page.';
  const al = me.alerts || [];
  $('#alerts').innerHTML = al.length ? al.map((a) => `<li class="alert"><span><span class="sym">${esc(a.symbol || short(a.token))}</span>${a.net === 'testnet' ? ' · testnet' : ''} · block ${Number(a.block || 0).toLocaleString('en-US')}<br><span class="v ${a.verdict?.tone === 'flag' ? 'flag' : ''}">${esc(a.verdict?.text || 'changed')}</span></span><a class="link" href="/r/${esc(a.report_id || '')}">Receipt <i>→</i></a></li>`).join('') : '<li>Nothing has changed yet.</li>';
}

$('#cta').onclick = go;
$('#logout').onclick = async () => { await api('logout', {}); me = null; account = null; provider = null; ['#s1', '#s2', '#s3'].forEach((s) => $(s).classList.remove('done')); say('Signed out.'); render(); };
$('#watchform').onsubmit = async (e) => {
  e.preventDefault();
  const r = await api('watch', { wallet: $('#watchaddr').value.trim(), net: $('#watchnet').value });
  if (r.error) return toast(ERR[r.error] || 'Could not add that wallet');
  me = { ...me, ...r }; $('#watchaddr').value = ''; render(); toast('Guarding — first read within 5 minutes');
};
$('#hookform').onsubmit = async (e) => {
  e.preventDefault();
  const r = await api('hook', { url: $('#hookurl').value.trim() });
  if (r.error) return toast(ERR[r.error] || 'Could not save that');
  me.hook = r.hook; $('#hookurl').value = ''; render(); toast(r.hook ? 'Saved' : 'Removed');
};
$('#hooktest').onclick = async () => { const r = await api('hook-test', {}); toast(r.ok ? 'Test message sent' : ERR[r.error] || 'The webhook did not accept it'); };
$('#newkey').onclick = async () => {
  const r = await api('key', {});
  if (r.error) return toast(ERR[r.error] || 'Could not create a key');
  const out = $('#keyout'); out.hidden = false; out.textContent = r.key;
  navigator.clipboard?.writeText(r.key).then(() => toast('Key copied. It is shown only once.'), () => toast('Copy it now: it is shown only once.'));
};
document.querySelectorAll('#netpick button').forEach((b) => (b.onclick = () => {
  payNet = b.dataset.net;
  document.querySelectorAll('#netpick button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  $('#price').textContent = eth(cfg.networks[payNet].price_wei); render();
}));

(async () => {
  cfg = await api('config');
  const m = cfg.networks?.mainnet, t = cfg.networks?.testnet;
  $('#price').textContent = m ? eth(m.price_wei) : '—';
  if (t?.pay_to) { $('#netpick').hidden = false; }
  if (!m?.pay_to && t?.pay_to) { payNet = 'testnet'; document.querySelectorAll('#netpick button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.net === 'testnet'))); $('#netpick [data-net=mainnet]').disabled = true; $('#price').textContent = eth(t.price_wei); }
  if (!m?.pay_to && !t?.pay_to) { $('#pricenote').textContent = 'Payments open soon. Everything on this page is ready; the payment address is not set yet.'; }
  const r = await api('me');
  if (!r.error) me = r;
  render();
})();
