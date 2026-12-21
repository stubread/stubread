// Stubread Pro: wallet sign-in, on-chain payment check, server-side Wallet Guard, alert delivery, API keys.
//
// Money rules:
//  - No contract. A payment is a plain ETH transfer to PAY_TO on Robinhood Chain; we verify it from the
//    chain itself (receipt status, recipient, value, sender = the signed-in wallet, confirmations) and each
//    transaction hash can be claimed once.
//  - Sign-in is a free personal_sign of a message we write (EIP-4361 style). It cannot move funds.
//  - Testnet payments only count when PRO_ACCEPT_TESTNET=1 (staging): faucet ETH must not buy real Pro.
// Privacy: we keep the wallet address of a Pro account (needed to serve it) and never the IP next to it.
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { isAddress, checksum, bytesToHex, hexToBytes, sha256 } from './hex.mjs';
import { NETWORKS, withNet } from './net.mjs';
import { rpc } from './rpc.mjs';

const DAY = 86_400;
export const PLAN = {
  days: 30,
  // 0.003 ETH a month on mainnet by default; override with PRO_PRICE_WEI_MAINNET / _TESTNET.
  price: { mainnet: BigInt(process.env.PRO_PRICE_WEI_MAINNET || '3000000000000000'), testnet: BigInt(process.env.PRO_PRICE_WEI_TESTNET || '1000000000000000') },
  payTo: { mainnet: process.env.PAY_TO_MAINNET || '', testnet: process.env.PAY_TO_TESTNET || '' },
  acceptTestnet: process.env.PRO_ACCEPT_TESTNET === '1',
  confirmations: Number(process.env.PRO_CONFIRMATIONS || 2),
  maxTxAge: Number(process.env.PRO_MAX_TX_AGE_S || 86400), // a payment must be claimed within a day
  wallets: 3, // wallets a Pro account can guard
  tokensPerWallet: 40,
  apiDaily: Number(process.env.PRO_API_DAILY || 5000),
};
export const payable = (net) => isAddress(PLAN.payTo[net]) && (net === 'mainnet' || PLAN.acceptTestnet);

let db = null;
export function initPro(store) {
  db = store.raw;
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pro_accounts (address TEXT PRIMARY KEY, until INTEGER NOT NULL, testnet INTEGER NOT NULL DEFAULT 0, hook TEXT);
    CREATE TABLE IF NOT EXISTS pro_payments (tx TEXT PRIMARY KEY, chain_id INTEGER NOT NULL, address TEXT NOT NULL, value TEXT NOT NULL, days INTEGER NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pro_watch (address TEXT NOT NULL, wallet TEXT NOT NULL, net TEXT NOT NULL, PRIMARY KEY (address, wallet, net));
    CREATE TABLE IF NOT EXISTS pro_seen (address TEXT NOT NULL, net TEXT NOT NULL, token TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY (address, net, token));
    CREATE TABLE IF NOT EXISTS pro_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL, net TEXT NOT NULL, token TEXT NOT NULL, symbol TEXT,
      old_fp TEXT, new_fp TEXT NOT NULL, verdict TEXT, report_id TEXT, block INTEGER, at INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS api_keys (hash TEXT PRIMARY KEY, address TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pro_sessions (address TEXT PRIMARY KEY, ver INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pro_used (r TEXT PRIMARY KEY, exp INTEGER NOT NULL);
  `);
  let s = db.prepare("SELECT v FROM kv WHERE k='session_secret'").get()?.v;
  if (!s) { s = randomBytes(32).toString('hex'); db.prepare("INSERT INTO kv (k,v) VALUES ('session_secret',?)").run(s); }
  secret = process.env.SESSION_SECRET || s;
}
let secret = '';
const now = () => Math.floor(Date.now() / 1000);

// ---------- sign-in ----------
// Stateless challenge: the server keeps no table of open sign-ins that someone could fill or flush.
// The opaque `nonce` handed to the browser carries address + issue time + random, HMAC-signed; the
// message is rebuilt from it at verify time. Only nonces that completed a valid sign-in are remembered
// (until they would have expired anyway), so each can be used once.
const TTL = 600;
// redeemed nonces live in SQLite (table pro_used) so a restart can't reopen a replay window
setInterval(() => { try { db?.prepare('DELETE FROM pro_used WHERE exp < ?').run(now()); } catch {} }, 60_000).unref();
const messageFor = (origin, a, rand, issued) => `${new URL(origin).host} wants you to sign in with your Ethereum account:\n${a}\n\nSign in to Stubread Pro. This signature is free and cannot move any funds.\n\nURI: ${origin}\nVersion: 1\nChain ID: ${NETWORKS.mainnet.id}\nNonce: ${rand}\nIssued At: ${issued}\nExpiration Time: ${new Date((Date.parse(issued) / 1000 + TTL) * 1000).toISOString()}`;

export function signInMessage(address, origin) {
  if (!isAddress(address)) return { error: 'bad_address' };
  const a = checksum(address), rand = randomBytes(12).toString('hex'), issued = new Date().toISOString();
  const body = b64(JSON.stringify({ a, r: rand, i: issued }));
  return { message: messageFor(origin, a, rand, issued), nonce: body + '.' + mac('n:' + body) };
}

/** Address that produced a personal_sign signature over `message`. */
export function recoverSigner(message, signature) {
  const sig = hexToBytes(signature);
  if (sig.length !== 65) throw new Error('bad_signature');
  const msg = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msg.length}`);
  const hash = keccak_256(new Uint8Array([...prefix, ...msg]));
  let v = sig[64]; if (v >= 27) v -= 27;
  const pub = secp256k1.Signature.fromCompact(sig.slice(0, 64)).addRecoveryBit(v).recoverPublicKey(hash).toRawBytes(false);
  return checksum('0x' + bytesToHex(keccak_256(pub.slice(1))).slice(-40));
}

export function verifySignIn(nonce, signature, origin) {
  const [body, sig] = String(nonce || '').split('.');
  if (!body || !sig) return { error: 'expired' };
  const want = Buffer.from(mac('n:' + body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { error: 'expired' };
  let n;
  try { n = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { return { error: 'expired' }; }
  const exp = Math.floor(Date.parse(n.i) / 1000) + TTL;
  if (!(exp > now()) || !isAddress(n.a) || typeof n.r !== 'string') return { error: 'expired' };
  let who;
  try { who = recoverSigner(messageFor(origin, n.a, n.r, n.i), String(signature || '')); } catch { return { error: 'bad_signature' }; }
  if (who !== n.a) return { error: 'bad_signature' };
  // one use: the insert is the check, so two racing requests can't both pass
  if (db.prepare('INSERT OR IGNORE INTO pro_used (r, exp) VALUES (?, ?)').run(n.r, exp).changes !== 1) return { error: 'expired' };
  return { address: who, token: sessionToken(who) };
}

// Session: address + expiry + version, HMAC-signed. Logout bumps the version, so an old cookie stops working.
const b64 = (s) => Buffer.from(s).toString('base64url');
const mac = (s) => createHmac('sha256', secret).update(s).digest('base64url');
const sessVer = (a) => db.prepare('SELECT ver FROM pro_sessions WHERE address=?').get(a)?.ver || 0;
export function sessionToken(address) { const body = b64(JSON.stringify({ a: address, e: now() + 30 * DAY, v: sessVer(address) })); return body + '.' + mac(body); }
export function endSessions(address) { db.prepare('INSERT INTO pro_sessions (address, ver) VALUES (?, 1) ON CONFLICT(address) DO UPDATE SET ver = ver + 1').run(address); }
export function sessionFrom(cookieHeader) {
  const m = String(cookieHeader || '').match(/(?:^|;\s*)sr_s=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  const want = Buffer.from(mac(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try { const j = JSON.parse(Buffer.from(body, 'base64url').toString()); return j.e > now() && isAddress(j.a) && (j.v || 0) === sessVer(j.a) ? j.a : null; } catch { return null; }
}

// ---------- account ----------
export function account(address) {
  const a = db.prepare('SELECT * FROM pro_accounts WHERE address=?').get(address);
  const active = !!a && a.until > now();
  return {
    address, active, until: a?.until || null, testnet: !!a?.testnet,
    hook: a?.hook ? hookLabel(a.hook) : null,
    watch: db.prepare('SELECT wallet, net FROM pro_watch WHERE address=? ORDER BY wallet').all(address),
    alerts: db.prepare('SELECT id, net, token, symbol, old_fp, new_fp, verdict, report_id, block, at, delivered FROM pro_alerts WHERE address=? ORDER BY id DESC LIMIT 30').all(address)
      .map((r) => ({ ...r, verdict: r.verdict ? JSON.parse(r.verdict) : null })),
    payments: db.prepare('SELECT tx, chain_id, value, days, at FROM pro_payments WHERE address=? ORDER BY at DESC LIMIT 10').all(address),
  };
}
export const isPro = (address) => (db.prepare('SELECT until FROM pro_accounts WHERE address=?').get(address)?.until || 0) > now();

// ---------- payment ----------
/** Verify an ETH transfer on chain and extend Pro. Each tx counts once; 1 month per PLAN.price paid, max 12. */
export async function claimPayment(address, tx, net) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(tx || ''))) return { error: 'bad_tx' };
  if (!payable(net)) return { error: 'payments_closed', net };
  tx = tx.toLowerCase();
  if (db.prepare('SELECT 1 FROM pro_payments WHERE tx=?').get(tx)) return { error: 'already_claimed' };
  const [t, rc, head] = await withNet(net, () => Promise.all([
    rpc('eth_getTransactionByHash', [tx], { official: true }), rpc('eth_getTransactionReceipt', [tx], { official: true }), rpc('eth_blockNumber', [], { official: true }),
  ]));
  if (!t || !rc) return { error: 'not_found_yet', retry_after_s: 5 };
  if (rc.status !== '0x1') return { error: 'tx_failed' };
  const conf = Number(BigInt(head) - BigInt(rc.blockNumber)) + 1;
  if (conf < PLAN.confirmations) return { error: 'not_confirmed', confirmations: conf, need: PLAN.confirmations, retry_after_s: 3 };
  if (!t.to || checksum(t.to) !== checksum(PLAN.payTo[net])) return { error: 'wrong_recipient' };
  if (checksum(t.from) !== address) return { error: 'wrong_sender' }; // pay from the wallet you signed in with
  // only fresh payments: an old, unrelated transfer to the same address does not buy Pro
  const blk = await withNet(net, () => rpc('eth_getBlockByNumber', [rc.blockNumber, false], { official: true }));
  if (!blk || now() - Number(BigInt(blk.timestamp)) > PLAN.maxTxAge) return { error: 'tx_too_old', max_age_s: PLAN.maxTxAge };
  const value = BigInt(t.value);
  const months = Number(value / PLAN.price[net]);
  if (months < 1) return { error: 'too_little', need_wei: PLAN.price[net].toString() };
  const days = Math.min(12, months) * PLAN.days;
  const cur = db.prepare('SELECT until FROM pro_accounts WHERE address=?').get(address)?.until || 0;
  const until = Math.max(cur, now()) + days * DAY;
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO pro_payments (tx,chain_id,address,value,days,at) VALUES (?,?,?,?,?,?)').run(tx, NETWORKS[net].id, address, value.toString(), days, now());
    db.prepare('INSERT INTO pro_accounts (address,until,testnet) VALUES (?,?,?) ON CONFLICT(address) DO UPDATE SET until=excluded.until, testnet=excluded.testnet')
      .run(address, until, net === 'testnet' ? 1 : 0);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); if (/UNIQUE/.test(e.message)) return { error: 'already_claimed' }; throw e; }
  return { ok: true, days, until, block: Number(BigInt(rc.blockNumber)) };
}

// ---------- Wallet Guard ----------
export function setWatch(address, wallet, net, remove) {
  if (!isAddress(wallet)) return { error: 'bad_address' };
  wallet = checksum(wallet);
  if (remove) { db.prepare('DELETE FROM pro_watch WHERE address=? AND wallet=? AND net=?').run(address, wallet, net); return { ok: true }; }
  const n = db.prepare('SELECT COUNT(*) n FROM pro_watch WHERE address=?').get(address).n;
  if (n >= PLAN.wallets) return { error: 'limit', max: PLAN.wallets };
  db.prepare('INSERT OR IGNORE INTO pro_watch (address,wallet,net) VALUES (?,?,?)').run(address, wallet, net);
  return { ok: true };
}

// Alerts go only to well-known chat webhooks: a free-form URL would let anyone point our server at internal hosts.
const HOOKS = [
  { re: /^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/, kind: 'discord' },
  { re: /^https:\/\/hooks\.slack\.com\/services\/[\w/]+$/, kind: 'slack' },
  { re: /^https:\/\/api\.telegram\.org\/bot\d+:[\w-]+\/sendMessage\?chat_id=-?[\w@]+$/, kind: 'telegram' },
];
const hookKind = (url) => HOOKS.find((h) => h.re.test(url))?.kind || null;
const hookLabel = (url) => ({ kind: hookKind(url), hint: url.slice(0, 32) + '…' });
export function setHook(address, url) {
  url = String(url || '').trim();
  if (url && !hookKind(url)) return { error: 'unsupported_hook' };
  db.prepare('UPDATE pro_accounts SET hook=? WHERE address=?').run(url || null, address);
  return { ok: true, hook: url ? hookLabel(url) : null };
}
export async function deliver(url, text) {
  const kind = hookKind(url);
  if (!kind) return false;
  // token symbols come from the token contract: never let them ping @everyone, inject links or Slack controls
  const body = kind === 'discord' ? { content: text.replace(/[\\*_~`|>\[\]()@#<]/g, '\\$&'), allowed_mentions: { parse: [] } }
    : kind === 'slack' ? { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
    : { text, disable_web_page_preview: true }; // telegram: no parse_mode = plain text, no link previews
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal, redirect: 'error' });
    return r.ok;
  } catch { return false; } finally { clearTimeout(t); }
}
export async function testHook(address, origin) {
  const url = db.prepare('SELECT hook FROM pro_accounts WHERE address=?').get(address)?.hook;
  if (!url) return { error: 'no_hook' };
  return { ok: await deliver(url, `Stubread Pro is connected. You will get a message here when a token in a guarded wallet changes who controls it. ${origin}/pro`) };
}

/**
 * One guard pass: every active account's watched wallets → their tokens → a fresh read of each token
 * (cache-aware, so a token many people guard is read once). A changed fingerprint becomes an alert.
 */
export async function guardPass({ ask, walletTokens, store, origin, log = () => {} }) {
  const rows = db.prepare('SELECT w.address, w.wallet, w.net, a.hook FROM pro_watch w JOIN pro_accounts a ON a.address=w.address WHERE a.until > ?').all(now());
  let checked = 0, alerts = 0;
  for (const row of rows) {
    const wt = await walletTokens(row.wallet, store, row.net).catch(() => null);
    for (const tok of (wt?.tokens || []).slice(0, PLAN.tokensPerWallet)) {
      const r = await ask({ intent: 'contract_risk', address: tok.address }, { net: row.net, quiet: true }).catch(() => null);
      if (!r || r.error || !r.fingerprint) continue;
      checked++;
      const seen = db.prepare('SELECT fingerprint FROM pro_seen WHERE address=? AND net=? AND token=?').get(row.address, row.net, tok.address);
      db.prepare('INSERT INTO pro_seen (address,net,token,fingerprint) VALUES (?,?,?,?) ON CONFLICT(address,net,token) DO UPDATE SET fingerprint=excluded.fingerprint')
        .run(row.address, row.net, tok.address, r.fingerprint);
      if (!seen || seen.fingerprint === r.fingerprint) continue;
      alerts++;
      const info = db.prepare('INSERT INTO pro_alerts (address,net,token,symbol,old_fp,new_fp,verdict,report_id,block,at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(row.address, row.net, tok.address, tok.symbol, seen.fingerprint, r.fingerprint, JSON.stringify(r.verdict), r.id, r.block, now());
      // a token that keeps flipping can't grow the table without bound: keep the newest 200 per account
      db.prepare('DELETE FROM pro_alerts WHERE address=? AND id NOT IN (SELECT id FROM pro_alerts WHERE address=? ORDER BY id DESC LIMIT 200)').run(row.address, row.address);
      if (row.hook) {
        // the symbol is chosen by whoever deployed the token: no dots, slashes or markup, so it can't become a link in chat
        const label = String(tok.symbol || '').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 20) || tok.address;
        const text = `Stubread: ${label} changed${row.net === 'testnet' ? ' (testnet)' : ''}. ${r.verdict?.text || ''}. Read at block ${r.block}. ${origin}/r/${r.id}`;
        if (await deliver(row.hook, text)) db.prepare('UPDATE pro_alerts SET delivered=1 WHERE id=?').run(info.lastInsertRowid);
      }
    }
  }
  log(`guard: ${rows.length} wallets, ${checked} tokens, ${alerts} alerts`);
  return { wallets: rows.length, checked, alerts };
}

// ---------- API keys ----------
export function newApiKey(address) {
  const key = 'sr_' + randomBytes(20).toString('base64url');
  db.prepare('DELETE FROM api_keys WHERE address=?').run(address); // one live key per account; a new one revokes the old
  db.prepare('INSERT INTO api_keys (hash,address,created) VALUES (?,?,?)').run(sha256('k:' + key), address, now());
  return { key };
}
/** Pro account behind an API key, if it is active. */
export function keyOwner(key) {
  if (!/^sr_[\w-]{20,40}$/.test(String(key || ''))) return null;
  const row = db.prepare('SELECT address FROM api_keys WHERE hash=?').get(sha256('k:' + key));
  return row && isPro(row.address) ? row.address : null;
}
export const hasKey = (address) => !!db.prepare('SELECT 1 FROM api_keys WHERE address=?').get(address);
