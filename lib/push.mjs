// Watch a token, get a notification on this device when its control changes. No account, no extension.
// Standard Web Push, no vendor and no dependency: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291),
// all with node:crypto. What we keep: the browser's push endpoint + its public keys, and which tokens it watches.
// No IP, no wallet, nothing else. The endpoint is the only key: whoever holds it can list or stop its watches.
import { createECDH, createPrivateKey, createHash, generateKeyPairSync, hkdfSync, randomBytes, createCipheriv, sign } from 'node:crypto';
import { isAddress } from './hex.mjs';
import { changes } from './feed.mjs';

export const WATCH_MAX = 10; // tokens per browser
const SUBS_MAX = 50_000;
const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');
// Push services of the browsers people use. Anything else is refused, so the server never posts to an address a visitor picked.
const PUSH_HOST = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|web\.push\.apple\.com|api\.push\.apple\.com)$/;

let db = null, vapid = null, contact = 'https://stubread.cloud';

export function initPush(store, origin) {
  db = store.raw;
  if (origin) contact = origin;
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subs (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS push_watch (sub TEXT NOT NULL, chain_id INTEGER NOT NULL, address TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sub, chain_id, address));
    CREATE INDEX IF NOT EXISTS push_watch_token ON push_watch (chain_id, address);
  `);
  let jwk = db.prepare("SELECT v FROM kv WHERE k='vapid'").get()?.v;
  if (!jwk) {
    jwk = JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }));
    db.prepare("INSERT INTO kv (k,v) VALUES ('vapid',?)").run(jwk);
  }
  const j = JSON.parse(jwk);
  vapid = { priv: createPrivateKey({ key: j, format: 'jwk' }), pub: Buffer.concat([Buffer.from([4]), unb64u(j.x), unb64u(j.y)]) };
}
export const vapidKey = () => b64u(vapid.pub);

/** A browser PushSubscription as JSON, checked: https endpoint at a known push service, a P-256 key, a 16-byte secret. */
export function parseSub(s) {
  try {
    const u = new URL(String(s?.endpoint || ''));
    if (u.protocol !== 'https:' || !PUSH_HOST.test(u.hostname) || u.port || u.username || u.href.length > 1000) return null;
    const p = unb64u(s.keys?.p256dh), a = unb64u(s.keys?.auth);
    if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return null;
    return { id: createHash('sha256').update(u.href).digest('hex').slice(0, 32), endpoint: u.href, p256dh: b64u(p), auth: b64u(a) };
  } catch { return null; }
}

const listOf = (id) => db.prepare('SELECT chain_id, address FROM push_watch WHERE sub = ? ORDER BY at').all(id)
  .map((r) => ({ net: r.chain_id === 46630 ? 'testnet' : 'mainnet', address: r.address }));

/**
 * add / remove / list for one browser. Returns { watching } or { error }.
 * A token can be watched only once it has a contract receipt here (isToken), so nobody can point the sentinel at
 * arbitrary addresses. A new browser counts only after a confirmation push its push service accepts (a made-up
 * endpoint can't), and allowNew() caps how many new browsers one client adds per day.
 */
export async function watchOp(sub, op, address, chainId, { fetchImpl, isToken = () => true, allowNew = () => true } = {}) {
  if (op === 'list') return { watching: listOf(sub.id) };
  if (!isAddress(address)) return { error: 'bad_address' };
  const a = address.toLowerCase();
  if (op === 'remove') {
    db.prepare('DELETE FROM push_watch WHERE sub = ? AND chain_id = ? AND address = ?').run(sub.id, chainId, a);
    if (!db.prepare('SELECT 1 FROM push_watch WHERE sub = ? LIMIT 1').get(sub.id)) db.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id);
    return { watching: listOf(sub.id) };
  }
  if (op !== 'add') return { error: 'bad_request' };
  if (!isToken(a, chainId)) return { error: 'read_first' };
  const have = db.prepare('SELECT COUNT(*) n FROM push_watch WHERE sub = ?').get(sub.id).n;
  const already = db.prepare('SELECT 1 FROM push_watch WHERE sub = ? AND chain_id = ? AND address = ?').get(sub.id, chainId, a);
  if (!already && have >= WATCH_MAX) return { error: 'watch_full', max: WATCH_MAX };
  if (!db.prepare('SELECT 1 FROM push_subs WHERE id = ?').get(sub.id)) {
    if (db.prepare('SELECT COUNT(*) n FROM push_subs').get().n >= SUBS_MAX) return { error: 'busy' };
    if (!allowNew()) return { error: 'rate_limited' };
    const st = await sendPush(sub, { title: 'Stubread: alerts are on', body: 'You’ll get a notification here when a token you watch changes its code, owner or powers.', url: '/#changes', tag: 'stubread:on' }, { fetchImpl });
    if (st < 200 || st >= 300) return { error: 'push_unreachable' };
    db.prepare('INSERT INTO push_subs (id, endpoint, p256dh, auth, created, sent) VALUES (?,?,?,?,?,1)').run(sub.id, sub.endpoint, sub.p256dh, sub.auth, Math.floor(Date.now() / 1000));
  } else db.prepare('UPDATE push_subs SET p256dh = ?, auth = ? WHERE id = ?').run(sub.p256dh, sub.auth, sub.id);
  db.prepare('INSERT OR IGNORE INTO push_watch (sub, chain_id, address, at) VALUES (?,?,?,?)').run(sub.id, chainId, a, Math.floor(Date.now() / 1000));
  return { watching: listOf(sub.id) };
}

/** Tokens someone watches on this chain, most-watched first: the sentinel reads these before anything else. */
export function watchedTokens(chainId, cap = 60) {
  if (!db) return [];
  return db.prepare(`SELECT w.address, COUNT(*) n FROM push_watch w JOIN push_subs s ON s.id = w.sub WHERE w.chain_id = ? AND s.sent > 0
    GROUP BY w.address ORDER BY n DESC, MIN(w.at) LIMIT ?`).all(chainId, cap).map((r) => r.address);
}

// ---------- RFC 8291: encrypt one record for one browser ----------
export function encrypt(payload, p256dh, auth) {
  const ua = unb64u(p256dh), secret = unb64u(auth);
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const ikm = Buffer.from(hkdfSync('sha256', shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, body]);
}

// ---------- RFC 8292: who is sending ----------
export function vapidHeader(endpoint, now = Math.floor(Date.now() / 1000)) {
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const p = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: contact }));
  const sig = sign('sha256', Buffer.from(`${h}.${p}`), { key: vapid.priv, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${b64u(vapid.pub)}`;
}

export async function sendPush(sub, payload, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: vapidHeader(sub.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
      body: encrypt(JSON.stringify(payload), sub.p256dh, sub.auth),
    });
    return res.status;
  } catch { return 0; }
}

/** Every control change since the last run, sent to the browsers watching that token. */
export async function notifyChanges({ fetchImpl, log = () => {} } = {}) {
  if (!db) return 0;
  let sent = 0;
  for (const chainId of [4663, 46630]) {
    const key = 'push_cursor:' + chainId;
    const now = Math.floor(Date.now() / 1000);
    const cur = Number(db.prepare('SELECT v FROM kv WHERE k = ?').get(key)?.v || 0);
    if (!cur) { db.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run(key, String(now)); continue; } // first run: no backlog
    let top = cur;
    for (const c of changes({ raw: db }, chainId, { days: 3, limit: 200 }).filter((x) => x.at > cur).reverse()) {
      top = Math.max(top, c.at);
      const subs = db.prepare('SELECT s.* FROM push_watch w JOIN push_subs s ON s.id = w.sub WHERE w.chain_id = ? AND w.address = ?').all(chainId, c.address.toLowerCase());
      const name = c.symbol || c.address.slice(0, 8) + '…';
      const payload = { title: `${name}: control changed${chainId === 46630 ? ' (testnet)' : ''}`, body: `${c.what.join('. ')}. Read at block ${c.block}.`.slice(0, 220), url: `/r/${c.id}`, tag: `${chainId}:${c.address.toLowerCase()}` };
      for (const s of subs) {
        const st = await sendPush(s, payload, { fetchImpl });
        if (st === 404 || st === 410) { db.prepare('DELETE FROM push_watch WHERE sub = ?').run(s.id); db.prepare('DELETE FROM push_subs WHERE id = ?').run(s.id); }
        else if (st >= 200 && st < 300) { sent++; db.prepare('UPDATE push_subs SET sent = sent + 1 WHERE id = ?').run(s.id); }
        else log(`push ${st} for ${name}`);
      }
    }
    db.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run(key, String(top));
  }
  if (sent) log(`push: ${sent} notifications sent`);
  return sent;
}
