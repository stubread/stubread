// Service worker: the only place that talks to the Stubread API. Content scripts and the popup send messages.
const DEFAULT_API = 'https://stubread.cloud'; // local dev: set storage 'api' to http://localhost:5530
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const INTENTS = ['contract_risk', 'renounce_status', 'holder_concentration', 'deployer', 'wallet_history'];

async function settings() {
  const s = await chrome.storage.local.get(['api', 'install', 'watch']);
  if (!s.install) { s.install = crypto.randomUUID(); await chrome.storage.local.set({ install: s.install }); }
  return { api: s.api || DEFAULT_API, install: s.install, watch: s.watch || {} };
}

// A pool page's URL holds the pool address: its base token comes from GeckoTerminal's pool record, not from the page.
// No pool there means the URL already named a token.
// GeckoTerminal's API answers any origin (CORS *), so this needs no extra host permission.
const poolCache = new Map();
async function poolToken(address) {
  if (!ADDR.test(address)) return { error: 'bad_request' };
  if (poolCache.has(address)) return { token: poolCache.get(address) };
  const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/robinhood/pools/${address}`, { headers: { accept: 'application/json' } });
  let token = address;
  if (res.ok) {
    const id = (await res.json().catch(() => null))?.data?.relationships?.base_token?.data?.id || '';
    const m = /^robinhood_(0x[0-9a-fA-F]{40})$/.exec(id);
    if (!m) return { error: 'bad_response' };
    token = m[1];
  } else if (res.status !== 404) return { error: 'offline' };
  if (poolCache.size > 200) poolCache.clear();
  poolCache.set(address, token);
  return { token };
}

async function ask(address, intent = 'renounce_status') {
  if (!ADDR.test(address) || !INTENTS.includes(intent)) return { error: 'bad_request' };
  const { api, install } = await settings();
  const res = await fetch(`${api}/api/ask?intent=${intent}&q=${address}`, { headers: { 'x-install-id': install } });
  const r = await res.json().catch(() => ({ error: 'bad_response' }));
  if (r.error) return { error: r.error };
  // Only what the panel needs leaves the worker.
  return {
    id: r.id, address: r.address, intent: r.intent, block: r.block, fingerprint: r.fingerprint, verdict: r.verdict,
    findings: (r.findings || []).slice(0, 6).map((f) => ({ level: f.level, text: f.text })), symbol: r.symbol, cache: r.cache,
    controllers: (r.controllers || []).slice(0, 4), url: `${api}/r/${r.id}`,
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== 'string') return false;
  if (msg.type === 'pool') { poolToken(msg.address).then(sendResponse, () => sendResponse({ error: 'offline' })); return true; }
  if (msg.type === 'ask') { ask(msg.address, msg.intent).then(sendResponse, () => sendResponse({ error: 'offline' })); return true; }
  if (msg.type === 'watch') {
    const intent = msg.intent || 'renounce_status';
    if (!ADDR.test(String(msg.address || '')) || !INTENTS.includes(intent)) { sendResponse({ error: 'bad_request' }); return false; }
    (async () => {
      const { watch } = await settings();
      const k = `${msg.address}:${intent}`;
      if (msg.on && !watch[k] && Object.keys(watch).length >= 100) { sendResponse({ error: 'watch_full', count: 100 }); return; }
      if (msg.on) { watch[k] = { fp: String(msg.fingerprint || '').slice(0, 80), sym: msg.symbol ? String(msg.symbol).slice(0, 20) : null, at: Date.now() }; const { api } = await settings(); fetch(`${api}/api/e?e=alert_subscribe`, { method: 'POST' }).catch(() => {}); }
      else delete watch[k];
      await chrome.storage.local.set({ watch });
      sendResponse({ ok: true, count: Object.keys(watch).length });
    })();
    return true;
  }
  return false;
});

// Watchlist: re-check every 30 minutes; notify only when a fingerprint actually changed.
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('recheck', { periodInMinutes: 30 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('recheck', { periodInMinutes: 30 }));
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'recheck') return;
  const { watch } = await settings();
  let changed = 0;
  for (const [k, v] of Object.entries(watch)) {
    const [address, intent] = k.split(':');
    const r = await ask(address, intent).catch(() => null);
    if (!r || r.error) continue;
    if (r.fingerprint !== v.fp) {
      changed++;
      watch[k] = { ...v, fp: r.fingerprint, changed_at: Date.now(), last_url: r.url, verdict: r.verdict.text };
      chrome.notifications.create(`rb-${k}-${Date.now()}`, { type: 'basic', iconUrl: 'icons/128.png', title: `${r.symbol || address.slice(0, 8)}: facts changed`, message: `${r.verdict.text} · block ${r.block.toLocaleString('en-US')}`, priority: 1 });
    }
    await new Promise((res) => setTimeout(res, 1500)); // gentle on the API
  }
  await chrome.storage.local.set({ watch });
  if (changed) chrome.action.setBadgeText({ text: String(changed) }), chrome.action.setBadgeBackgroundColor({ color: '#ffb829' });
});
