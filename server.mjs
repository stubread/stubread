// Stubread server: static web/ + JSON API over the engine.
// Hardened in stage 6 (security audit): per-bucket limits keyed on the real client IP, cross-site request refusal,
// challenge cooldown, wallet lookups by POST (no address in access logs), security headers, bounded memory.
import { isIP } from 'node:net';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ask, getReport, challenge, history, store } from './lib/engine.mjs';
import { sha256, isAddress } from './lib/hex.mjs';
import { INTENTS } from './lib/intent.mjs';
import { controllers } from './lib/rules.mjs';
import { walletTokens, candidateTokens, getJson } from './lib/wallet.mjs';
import { netKey, BY_ID, NETWORKS } from './lib/net.mjs';
import * as pro from './lib/pro.mjs';
import { changes, listed, initListed, sentinel, sentinelPass } from './lib/feed.mjs';
import * as push from './lib/push.mjs';
import { postChannel, channelOn } from './lib/channel.mjs';
import { rpc } from './lib/rpc.mjs';
import { LISTED_MIN_LIQ } from './lib/feed.mjs';

const PORT = Number(process.env.PORT || 5530);
const ROOT = join(import.meta.dirname, 'web');
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 200); // asks per install per day (soft: the IP limits below are the hard ones)
const ASK_DEADLINE_MS = Number(process.env.ASK_DEADLINE_MS || 75_000);
const deadline = (p, ms) => { let t; p.catch(() => {}); return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error('read deadline'), { retryable: true })), ms); })]).finally(() => clearTimeout(t)); };
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // set behind nginx/Caddy so limits see the visitor, not 127.0.0.1
const CHALLENGE_COOLDOWN_MS = 5 * 60_000;
const EVENTS = new Set(['visit', 'return_visit', 'aha_action', 'result_shown', 'share_click', 'alert_subscribe', 'challenge_click', 'wallet_connect', 'beta_click']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const PRIVATE_STATIC = /^(proto|404\.html)([/\\]|$)/; // prototypes stay local
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || `http://localhost:${process.env.PORT || 5530}`).replace(/\/$/, '');
const COMPRESS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.xml', '.webmanifest']);
const attr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortA = (a) => (/^0x[0-9a-f]{40}$/i.test(a || '') ? a.slice(0, 6) + '…' + a.slice(-4) : a);
const PLAIN_ROLE = (role) => (/upgrade|proxy admin|beacon$/i.test(role) ? 'can replace its code' : /grant/i.test(role) ? 'can hand out powers' : /owner|admin/i.test(role) ? 'owns it' : role);

/** Share preview for /r/{id}: title, description and canonical rendered on the server, so link unfurls read the receipt. */
function receiptMeta(id) {
  const r = getReport(id);
  if (!r) return '<meta name="robots" content="noindex">';
  const p = present(r);
  const seen = new Set();
  const ctr = (p.controllers || []).filter((c) => !seen.has(c.who) && seen.add(c.who)).slice(0, 2);
  const who = ctr.map((c) => `${shortA(c.who)} ${PLAIN_ROLE(c.role)}`).join('; ');
  const title = `${p.symbol || shortA(p.address)}: ${p.verdict?.text || 'receipt'}`;
  const desc = `${who ? who.charAt(0).toUpperCase() + who.slice(1) + '. ' : ''}Read at block ${Number(p.block).toLocaleString('en-US')} on Robinhood Chain. Re-check it yourself. Not financial advice.`;
  const url = `${PUBLIC_ORIGIN}/r/${id}`;
  return [
    `<meta name="description" content="${attr(desc)}">`, `<link rel="canonical" href="${attr(url)}">`,
    `<meta property="og:type" content="article">`, `<meta property="og:site_name" content="Stubread">`,
    `<meta property="og:title" content="${attr(title)}">`, `<meta property="og:description" content="${attr(desc)}">`,
    `<meta property="og:url" content="${attr(url)}">`, `<meta property="og:image" content="${attr(PUBLIC_ORIGIN)}/og.png?v=3">`,
    `<meta name="twitter:card" content="summary_large_image">`, `<meta name="twitter:title" content="${attr(title)}">`, `<meta name="twitter:description" content="${attr(desc)}">`,
  ].join('\n').replace('</title>', '');
}
const titleFor = (id) => { const r = getReport(id); if (!r) return null; const p = present(r); return `${p.symbol || shortA(p.address)}: ${p.verdict?.text} — Stubread receipt`; };

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'";

// What the UI needs on top of the stored receipt: the controller list from the rule engine (one source of truth).
const networkOf = (r) => { const n = BY_ID[r.chain_id] || BY_ID[4663]; return { key: n.key, name: n.name, explorer: n.explorer }; };
const present = (r) => (r && r.facts ? { ...r, network: networkOf(r), symbol: r.facts.token?.symbol ?? null, name: r.facts.token?.name ?? null, controllers: controllers(r.facts) } : r);

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY, ...(body?.retry_after_s ? { 'retry-after': String(body.retry_after_s) } : {}) });
  res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
};

// Client IP: the socket, or (behind our own proxy only) the right-most X-Forwarded-For hop the proxy appended.
// Held in memory for rate limits only, never written anywhere, never next to an address.
function clientIp(req) {
  if (TRUST_PROXY) {
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length) return ipKey(hops[hops.length - 1]);
  }
  return ipKey(req.socket.remoteAddress || '?');
}
// IPv6 clients get a whole /64: rotating addresses inside it must not reset the limits.
function ipKey(ip) {
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6) return String(ip).slice(0, 64); // never throw on odd input
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7);
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail != null ? (tail ? tail.split(':') : []) : null;
  const full = t ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.slice(0, 4).map((x) => (parseInt(x || '0', 16) || 0).toString(16)).join(':') + '::/64';
}

// Sliding-window limits per bucket and IP; the map is swept every minute so it can't grow without bound.
// new push browsers per client per day (memory only, no address kept with it; cleared daily)
const newSubs = new Map();
const head = { at: 0, block: null, p: null };
const pulseCache = { at: 0, body: null };
setInterval(() => newSubs.clear(), 24 * 3600_000).unref();
// wallet addresses live in memory 60 s at most, as the privacy page says
setInterval(() => { const now = Date.now(); for (const [k, v] of walletCache) if (now - v.at > 60_000) walletCache.delete(k); }, 30_000).unref();
const LIMITS = { ask: 40, wallet: 6, challenge: 6, event: 60, pro: 30, claim: 10, watch: 20, pulse: 30 };
const hits = new Map();
function limited(bucket, ip) {
  const k = bucket + '|' + ip, now = Date.now();
  const recent = (hits.get(k) || []).filter((t) => now - t < 60_000);
  recent.push(now); hits.set(k, recent);
  return recent.length > LIMITS[bucket];
}
setInterval(() => { const now = Date.now(); for (const [k, w] of hits) if (!w.length || now - w[w.length - 1] > 60_000) hits.delete(k); }, 60_000).unref();

// At most 3 asks in flight per IP: one visitor can't park dozens of fresh chain reads in the queue.
const inflightByIp = new Map();
async function withSlot(ip, fn) {
  const n = inflightByIp.get(ip) || 0;
  if (n >= 3) return { busy: true };
  inflightByIp.set(ip, n + 1);
  try { return { value: await fn() }; } finally { const m = (inflightByIp.get(ip) || 1) - 1; m ? inflightByIp.set(ip, m) : inflightByIp.delete(ip); }
}

// Other websites may not make a visitor's browser spend our RPC budget. The extension (chrome-extension://) and
// same-origin pages pass; plain server-to-server calls carry no Sec-Fetch-Site and pass too.
function crossSite(req) {
  const site = req.headers['sec-fetch-site'];
  const origin = String(req.headers.origin || '');
  if (origin.startsWith('chrome-extension://')) return false;
  if (site === 'cross-site') return true;
  // browsers that don't send Sec-Fetch-Site still send Origin on a cross-site POST
  return !!origin && origin !== 'null' && origin !== PUBLIC_ORIGIN;
}

async function readBody(req, max = 2048) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- Stubread Pro ----------
const SECURE_COOKIE = PUBLIC_ORIGIN.startsWith('https://');
const cookie = (v, maxAge) => `sr_s=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`;
const priceOut = () => Object.fromEntries(Object.keys(NETWORKS).map((n) => [n, { chain_id: NETWORKS[n].id, price_wei: pro.PLAN.price[n].toString(), pay_to: pro.payable(n) ? pro.PLAN.payTo[n] : null, explorer: NETWORKS[n].explorer, rpc: NETWORKS[n].rpc }]));
async function proRoute(req, res, url, ip) {
  if (limited('pro', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 30 });
  const route = url.pathname.slice('/api/pro/'.length);
  if (route === 'config') return json(res, 200, { plan: { days: pro.PLAN.days, wallets: pro.PLAN.wallets, tokens_per_wallet: pro.PLAN.tokensPerWallet, api_daily: pro.PLAN.apiDaily, free_daily: DAILY_LIMIT }, networks: priceOut(), confirmations: pro.PLAN.confirmations });
  if (req.method !== 'POST' && route !== 'me') return json(res, 405, { error: 'post_only' });
  let body = {};
  if (req.method === 'POST') { try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return json(res, e.status || 400, { error: 'bad_request' }); } }
  if (route === 'nonce') return json(res, 200, pro.signInMessage(String(body.address || ''), PUBLIC_ORIGIN));
  if (route === 'verify') {
    const r = pro.verifySignIn(body.nonce, body.signature, PUBLIC_ORIGIN);
    if (r.error) return json(res, 401, r);
    res.setHeader('set-cookie', cookie(r.token, 30 * 86400));
    return json(res, 200, pro.account(r.address));
  }
  if (route === 'logout') { const w = pro.sessionFrom(req.headers.cookie); if (w) pro.endSessions(w); res.setHeader('set-cookie', cookie('', 0)); return json(res, 200, { ok: true }); }
  const who = pro.sessionFrom(req.headers.cookie);
  // signed out is a normal state for /me (200, no console noise); every action still needs a session
  if (!who) return json(res, route === 'me' ? 200 : 401, { error: 'signed_out' });
  if (route === 'me') return json(res, 200, { ...pro.account(who), has_key: pro.hasKey(who) });
  if (route === 'claim') {
    if (limited('claim', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 30 });
    const r = await pro.claimPayment(who, body.tx, netKey(body.net));
    return json(res, r.error ? 400 : 200, r.error ? r : { ...r, account: pro.account(who) });
  }
  if (!pro.isPro(who)) return json(res, 402, { error: 'pro_required' });
  if (route === 'watch') { const r = pro.setWatch(who, String(body.wallet || ''), netKey(body.net), !!body.remove); return json(res, r.error ? 400 : 200, r.error ? r : pro.account(who)); }
  if (route === 'hook') { const r = pro.setHook(who, body.url); return json(res, r.error ? 400 : 200, r); }
  if (route === 'hook-test') return json(res, 200, await pro.testHook(who, PUBLIC_ORIGIN));
  if (route === 'key') return json(res, 200, pro.newApiKey(who));
  return json(res, 404, { error: 'not_found' });
}

const walletCache = new Map(); // owner -> { at, body } for 60 s, capped
const lastChallenge = new Map(); // receipt id -> { at, result }, capped

const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'bad_request' }); }
  let ip = '?';
  try {
    ip = clientIp(req);
    if (url.pathname === '/health') return json(res, 200, { ok: true });

    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/stats' && !/^\/api\/r\/[0-9a-f]{12}$/.test(url.pathname) && crossSite(req)) {
      return json(res, 403, { error: 'cross_site' });
    }

    if (url.pathname === '/api/ask') {
      if (limited('ask', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 60 });
      // A Pro API key gets its own, larger daily budget; everyone else counts per anonymous install id.
      const keyOwner = pro.keyOwner(req.headers['x-api-key']);
      // a key that is sent but not valid (typo, revoked, Pro ended) is an error, not a silent drop to the free tier
      if (req.headers['x-api-key'] && !keyOwner) return json(res, 401, { error: 'bad_api_key' });
      const install = keyOwner ? 'key:' + sha256('a:' + keyOwner).slice(0, 20) : sha256('i:' + String(req.headers['x-install-id'] || 'web').slice(0, 64)).slice(0, 24);
      const cap = keyOwner ? pro.PLAN.apiDaily : DAILY_LIMIT;
      if (store().usage(install) >= cap) return json(res, 429, { error: 'daily_limit', limit: cap });
      const q = (url.searchParams.get('q') || '').slice(0, 500);
      const intent = url.searchParams.get('intent');
      if (intent && (!INTENTS.includes(intent) || !isAddress(q.trim()))) return json(res, 400, { error: 'bad_request' });
      const nk = netKey(url.searchParams.get('net'));
      // A read slower than ASK_DEADLINE_MS answers 503 chain_busy instead of outliving the proxy timeout (90 s).
      // The read itself keeps going in the background and lands in the cache, so the retry is usually instant.
      const run = () => { const p = intent ? ask({ intent, address: q.trim() }, { net: nk }) : ask(q, { net: nk }); return deadline(p, ASK_DEADLINE_MS); };
      const out = await withSlot(ip, run);
      if (out.busy) return json(res, 429, { error: 'rate_limited', retry_after_s: 5 });
      const r = out.value;
      if (!r.error) store().bumpUsage(install);
      return json(res, r.error ? 400 : 200, present(r));
    }

    if (url.pathname === '/api/e') {
      // Product events: a counter per day and name. No IP, no address, no id — nothing that points back to a person.
      if (req.method !== 'POST') return json(res, 405, { error: 'post_only' });
      if (limited('event', ip)) return json(res, 429, { error: 'rate_limited' });
      const e = url.searchParams.get('e') || '';
      if (!EVENTS.has(e)) return json(res, 400, { error: 'unknown_event' });
      store().stat('ev:' + e);
      res.writeHead(204, { 'cache-control': 'no-store', ...SECURITY }); return res.end();
    }

    if (url.pathname === '/api/wallet') {
      // Read-only: an address in (POST body, so it never lands in an access log next to an IP), known tokens out.
      if (req.method !== 'POST') return json(res, 405, { error: 'post_only' });
      if (limited('wallet', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 60 });
      let a = '', nk = 'mainnet';
      try { const b = JSON.parse(await readBody(req)); a = String(b.address || '').trim(); nk = netKey(b.net); } catch (e) { return json(res, e.status || 400, { error: 'bad_request' }); }
      if (!isAddress(a)) return json(res, 400, { error: 'bad_address' });
      const k = nk + ':' + a.toLowerCase(), c = walletCache.get(k);
      if (c && Date.now() - c.at < 60_000) return json(res, 200, c.body);
      const body = await walletTokens(a, store(), nk);
      if (!body.error) { walletCache.set(k, { at: Date.now(), body }); if (walletCache.size > 500) walletCache.delete(walletCache.keys().next().value); }
      return json(res, body.error ? 400 : 200, body);
    }

    if (url.pathname.startsWith('/api/pro/')) return proRoute(req, res, url, ip);

    // Watch: this browser's push subscription + a token. The subscription is the only identity: no account, no IP kept.
    if (url.pathname === '/api/push/key') return json(res, 200, { key: push.vapidKey() });
    if (url.pathname === '/api/watch') {
      if (req.method !== 'POST') return json(res, 405, { error: 'post_only' });
      if (limited('watch', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 60 });
      let b;
      try { b = JSON.parse(await readBody(req)); } catch (e) { return json(res, e.status || 400, { error: 'bad_request' }); }
      const sub = push.parseSub(b?.sub);
      if (!sub) return json(res, 400, { error: 'bad_subscription' });
      const out = await push.watchOp(sub, String(b.op || ''), String(b.address || '').trim(), NETWORKS[netKey(b.net)].id, {
        isToken: (a, chainId) => !!store().raw.prepare("SELECT 1 FROM reports WHERE chain_id = ? AND lower(address) = ? AND json_extract(facts, '$.kind') = 'contract' LIMIT 1").get(chainId, a),
        allowNew: () => { const d = new Date().toISOString().slice(0, 10), c = newSubs.get(ip); if (c?.d === d && c.n >= 5) return false; newSubs.set(ip, { d, n: c?.d === d ? c.n + 1 : 1 }); return true; },
      });
      return json(res, out.error ? (out.error === 'busy' || out.error === 'push_unreachable' ? 503 : out.error === 'rate_limited' ? 429 : 400) : 200, out);
    }

    let m = url.pathname.match(/^\/api\/r\/([0-9a-f]{12})$/);
    if (m) {
      const r = getReport(m[1]);
      return r ? json(res, 200, { ...present(r), history: history(r.intent, r.address, r.chain_id).map((h) => ({ id: h.id, block: h.block, fingerprint: h.fingerprint, verdict: h.verdict, created_at: h.created_at, superseded_by: h.superseded_by })) }) : json(res, 404, { error: 'not_found' });
    }

    m = url.pathname.match(/^\/api\/r\/([0-9a-f]{12})\/challenge$/);
    if (m) {
      if (req.method !== 'POST') return json(res, 405, { error: 'post_only' });
      if (limited('challenge', ip)) return json(res, 429, { error: 'rate_limited' });
      // One full re-read per receipt every 5 minutes; anyone pressing it again in that window sees that result.
      const prev = lastChallenge.get(m[1]);
      if (prev && Date.now() - prev.at < CHALLENGE_COOLDOWN_MS) return json(res, 200, { ...prev.result, cooldown_s: Math.ceil((CHALLENGE_COOLDOWN_MS - (Date.now() - prev.at)) / 1000) });
      const r = await challenge(m[1]);
      if (!r.error) { lastChallenge.set(m[1], { at: Date.now(), result: r }); if (lastChallenge.size > 2000) lastChallenge.delete(lastChallenge.keys().next().value); }
      return json(res, r.error ? 404 : 200, r);
    }

    if (url.pathname === '/api/changes') {
      if (limited('event', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 30 });
      const n = NETWORKS[netKey(url.searchParams.get('net'))];
      return json(res, 200, { chain_id: n.id, network: n.key, watching: sentinel.watching[n.id] || 0, last_pass_at: sentinel.at || null,
        block: sentinel.block[n.id] || null, every_s: SENTINEL_MS / 1000, changes: changes(store(), n.id), listed: listed(store(), n.id) });
    }
    if (url.pathname === '/changes.xml') {
      if (limited('event', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 30 });
      const n = NETWORKS[netKey(url.searchParams.get('net'))];
      const x = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
      const items = changes(store(), n.id).map((c) => `<item><title>${x((c.symbol || c.address) + ': ' + c.what[0])}</title><link>${PUBLIC_ORIGIN}/r/${c.id}</link><guid isPermaLink="true">${PUBLIC_ORIGIN}/r/${c.id}</guid><pubDate>${new Date(c.at * 1000).toUTCString()}</pubDate><description>${x(c.what.join('. ') + `. Read at block ${c.block}. Was: ${c.prev_verdict?.text || ''}. Now: ${c.verdict?.text || ''}. Not financial advice. Not an audit.`)}</description></item>`).join('');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Stubread: what changed${n.key === 'testnet' ? ' (testnet)' : ''}</title><link>${PUBLIC_ORIGIN}/#changes</link><description>Robinhood Chain tokens whose code, owner or powers changed, each with the receipt read at that block.</description>${items}</channel></rss>`;
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=300', ...SECURITY });
      return res.end(req.method === 'HEAD' ? undefined : xml);
    }
    if (url.pathname === '/api/pulse') {
      // The live strip under the hero: the chain head (one RPC call per 4 s at most, whoever asks) and real counts.
      if (limited('pulse', ip)) return json(res, 429, { error: 'rate_limited', retry_after_s: 30 });
      // the counts are built once per 5 s for everyone, so traffic never turns into database scans
      if (pulseCache.body && Date.now() - pulseCache.at < 5000) return json(res, 200, pulseCache.body);
      if (Date.now() - head.at > 4000 && !head.p) {
        head.p = rpc('eth_blockNumber').then((h) => { head.block = parseInt(h, 16); head.at = Date.now(); }).catch(() => {}).finally(() => { head.p = null; });
      }
      if (head.p && !head.block) await head.p;
      const db = store().raw;
      const all = Object.fromEntries(db.prepare("SELECT kind, SUM(n) n FROM stats WHERE kind IN ('cache_hit','cache_miss','cache_refresh') GROUP BY kind").all().map((r) => [r.kind, Number(r.n)]));
      const h = all.cache_hit || 0, total = h + (all.cache_miss || 0) + (all.cache_refresh || 0);
      const week = Math.floor(Date.now() / 1000) - 7 * 86400;
      pulseCache.at = Date.now();
      return json(res, 200, pulseCache.body = {
        block: head.block, block_at: head.at ? Math.floor(head.at / 1000) : null,
        rereading: sentinel.watching[4663] || Number(db.prepare("SELECT v FROM kv WHERE k = 'sentinel_n:4663'").get()?.v || 0), every_s: SENTINEL_MS / 1000,
        listed_week: db.prepare('SELECT COUNT(*) n FROM listed WHERE chain_id = 4663 AND pool_at > ? AND liq >= ?').get(week, LISTED_MIN_LIQ).n,
        watched: db.prepare('SELECT COUNT(DISTINCT address) n FROM push_watch').get().n,
        hit_rate: total >= 20 ? +(h / total).toFixed(3) : null,
      });
    }
    if (url.pathname === '/api/stats') {
      const st = store().stats();
      const h = st.all.cache_hit || 0, total = h + (st.all.cache_miss || 0) + (st.all.cache_refresh || 0);
      return json(res, 200, { ...st, hit_rate: total ? +(h / total).toFixed(3) : null });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not_found' });

    // static
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
    let decoded;
    try { decoded = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'bad_request' }); }
    if (decoded.includes('\0')) return json(res, 400, { error: 'bad_request' });
    let p = normalize(decoded).replace(/^([/\\])+/, '');
    let receiptId = null;
    if (/^r[/\\][0-9a-f]{12}$/.test(p)) { receiptId = p.slice(2); p = 'receipt.html'; }
    if (p === 'pro' || p === 'pro/') p = 'pro.html';
    if (p === 'privacy' || p === 'privacy/') p = 'privacy.html';
    if (PRIVATE_STATIC.test(p)) return json(res, 404, { error: 'not_found' });
    let file = join(ROOT, p || 'index.html');
    if (file !== ROOT && !file.startsWith(ROOT + sep)) return json(res, 403, { error: 'forbidden' });
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    const st = await stat(file);
    const ext = extname(file);
    let body = await readFile(file);
    let status = 200;
    if (receiptId) {
      const t = titleFor(receiptId);
      if (!t) status = 404; // same page, honest status
      body = Buffer.from(body.toString('utf8').replace('<!--OG-->', () => receiptMeta(receiptId)).replace('<title>Receipt — Stubread</title>', () => `<title>${attr(t || 'Receipt not found — Stubread')}</title>`));
    }
    // Validators: size+mtime (+ receipt id, whose head is rendered per receipt). A match answers 304 with no body.
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${receiptId ? '-' + receiptId + '-' + (getReport(receiptId)?.last_validated_block || 0) : ''}"`;
    const fonts = ext === '.woff2';
    const headers = {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': fonts ? 'public, max-age=31536000, immutable' : ext === '.png' || ext === '.webp' ? 'public, max-age=86400' : 'no-cache',
      etag, vary: 'accept-encoding', ...SECURITY,
      ...(ext === '.html' ? { 'content-security-policy': CSP } : {}),
    };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    if (COMPRESS.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && body.length > 1024) { body = gzipSync(body); headers['content-encoding'] = 'gzip'; }
    headers['content-length'] = body.length;
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (e) {
    if (e.code === 'ENOENT') {
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not_found' });
      const page = await readFile(join(ROOT, '404.html')).catch(() => Buffer.from('Not found'));
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...SECURITY, 'content-security-policy': CSP });
      return res.end(req.method === 'HEAD' ? undefined : page);
    }
    if (e.retryable) return json(res, 503, { error: 'chain_busy', message: 'The chain RPC is busy. Nothing was guessed; try again in a minute.', retry_after_s: 60 });
    console.error('[err]', url.pathname, e.message);
    json(res, 500, { error: 'internal' });
  }
});
pro.initPro(store());
push.initPush(store(), PUBLIC_ORIGIN);
initListed(store());
// Wallet Guard: one pass every GUARD_INTERVAL_S (default 5 min), never two at once.
const GUARD_MS = Number(process.env.GUARD_INTERVAL_S || 300) * 1000;
let guarding = false;
setInterval(async () => {
  if (guarding) return; guarding = true;
  try { await pro.guardPass({ ask, walletTokens, store: store(), origin: PUBLIC_ORIGIN, log: (m) => console.log('[pro]', m) }); }
  catch (e) { console.error('[pro] guard', e.message); } finally { guarding = false; }
}, GUARD_MS).unref();

// Change feed sentinel: re-reads the most-asked and pool tokens on both networks every SENTINEL_INTERVAL_S (30 min).
const SENTINEL_MS = Number(process.env.SENTINEL_INTERVAL_S || 1800) * 1000;
// Watched tokens are read first; then new pools are read once each ("Just listed"); then watchers are notified.
const notify = () => push.notifyChanges({ log: (m) => console.log('[push]', m) }).catch((e) => console.error('[push]', e.message));
// A control change goes to the public channel only after a second read straight from the chain (cache bypassed, not
// saved) shows the same control state at the same or a later block.
const confirmChange = async (c) => {
  const r = await ask({ intent: 'contract_risk', address: c.address }, { net: 'mainnet', quiet: true, force: true });
  const rep = r?.report || (r?.facts ? r : null);
  if (!rep?.facts || r.error) throw new Error(r?.error || 'unread');
  return { facts: rep.facts, block: rep.block };
};
let tgRunning = false;
const postTg = () => {
  if (tgRunning) return;
  tgRunning = true;
  postChannel({ db: store(), origin: PUBLIC_ORIGIN, confirm: confirmChange, log: (m) => console.log('[channel]', m) })
    .catch((e) => console.error('[channel]', e.message)).finally(() => { tgRunning = false; });
};
const runSentinel = () => sentinelPass({ ask, store, candidateTokens, watched: (id) => push.watchedTokens(id), getJson, log: (m) => console.log('[feed]', m) })
  .catch((e) => console.error('[feed]', e.message)).then(notify);
if (SENTINEL_MS > 0) { setTimeout(runSentinel, 90_000).unref(); setInterval(runSentinel, SENTINEL_MS).unref(); }
// a change anyone finds by asking (not only the sentinel) reaches watchers within 5 minutes
setInterval(notify, 5 * 60_000).unref();
if (channelOn()) { setInterval(postTg, 5 * 60_000).unref(); console.log('[channel] Telegram channel posting on'); }

// HOST=127.0.0.1 in production: only the local nginx reaches the app
server.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`stubread → http://localhost:${PORT}`);
  candidateTokens(store()).catch(() => {}); // warm the wallet token list (GeckoTerminal pools)
  // Role maps survive restarts in kv ('roles:<chain>:<contract>'), so the warm-up below is a short catch-up,
  // not a full role-log replay. Then warm the stock-token beacon so the first stock question is fast.
  Promise.all([import('./lib/facts.mjs'), import('./lib/rpc.mjs')]).then(([f, rpcLib]) => {
    const db = store().raw;
    db.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    f.setRolePersistence({
      load: (key) => { const v = db.prepare('SELECT v FROM kv WHERE k = ?').get('roles:' + key)?.v; return v ? JSON.parse(v) : null; },
      save: (key, o) => db.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run('roles:' + key, JSON.stringify(o)),
      drop: (key) => db.prepare('DELETE FROM kv WHERE k = ?').run('roles:' + key),
    });
    // a rate-limited official RPC refuses the first replay often: keep trying every minute until the map is saved
    const warm = (n = 1) => rpcLib.inBackground(() => f.readContract('0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec'))
      .then(() => console.log(`[roles] stock beacon role map ready (try ${n})`))
      .catch((e) => { console.error(`[roles] warm-up try ${n}: ${e.message}`); if (n < 30) setTimeout(() => warm(n + 1), 60_000).unref(); });
    warm();
  }).catch((e) => console.error('[roles] setup:', e.message));
});

// Clean stop for systemd/pm2: finish in-flight requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(() => { try { store().raw.close(); } catch {} process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); });
