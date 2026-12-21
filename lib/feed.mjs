// "What changed": receipts whose control fingerprint moved, newest first, plus a sentinel that re-reads
// the tokens people care about so changes are caught even when nobody happens to ask that hour.
// Only control intents count (contract_risk, renounce_status): a holder list moves every block.
import { controllers } from './rules.mjs';
import { fingerprintParts } from './fingerprint.mjs';
import { BY_ID } from './net.mjs';

const CONTROL = "('contract_risk','renounce_status')";
const short = (a) => (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? a.slice(0, 6) + '…' + a.slice(-4) : String(a || ''));
const low = (a) => String(a || '').toLowerCase();

/** The control part of a fact set: who can act, the code they act through, which powers exist, paused or not. Supply and holders are left out. */
export const controlKey = (f) => JSON.stringify({ ...fingerprintParts('renounce_status', f || {}), powers: Object.keys(f?.powers || {}).sort(), paused: f?.paused ?? null });

/** Plain-English differences between two fact sets, most important first. */
export function describe(oldF, newF) {
  const out = [];
  const oi = oldF?.proxy?.implementation, ni = newF?.proxy?.implementation;
  if (oi && ni && low(oi) !== low(ni)) out.push(`Code replaced: new implementation ${short(ni)}`);
  if (!oldF?.proxy && newF?.proxy) out.push('Became upgradeable (proxy)');
  // one entry per account, keeping its first (most direct) role
  const set = (f) => { const m = new Map(); for (const c of controllers(f || {})) if (/^0x[0-9a-fA-F]{40}$/.test(c.who) && !m.has(low(c.who))) m.set(low(c.who), c); return m; };
  const a = set(oldF), b = set(newF);
  for (const [k, c] of b) if (!a.has(k)) out.push(`New controller ${short(c.who)} (${c.role})`);
  for (const [k, c] of a) if (!b.has(k)) out.push(c.role === 'owner()' && newF && !newF.owner ? `Owner renounced (was ${short(c.who)})` : `Controller removed ${short(c.who)} (${c.role})`);
  if (!oldF?.pending_owner && newF?.pending_owner) out.push(`Ownership transfer started to ${short(newF.pending_owner)}`);
  if (!oldF?.pending_admin && newF?.pending_admin) out.push(`Admin transfer started to ${short(newF.pending_admin)}`);
  if (!oldF?.paused && newF?.paused) out.push('Paused: transfers stopped');
  if (oldF?.paused && newF && !newF.paused) out.push('Unpaused');
  if (oldF && newF && oldF.codehash && newF.codehash && oldF.codehash !== newF.codehash && !newF.proxy) out.push('Contract code changed');
  const op = new Set(Object.keys(oldF?.powers || {}));
  for (const k of Object.keys(newF?.powers || {})) if (oldF && !op.has(k)) out.push(`New power in the code: ${k}`);
  if (!out.length) out.push('Control details changed');
  return out.slice(0, 4);
}

// A control state that lasted less than this and then went back to what it was before is treated as a misread
// (a refused or lagging node), not as two changes: A -> B -> A within FLIP_S shows nothing.
export const FLIP_S = Number(process.env.FEED_FLIP_S || 6 * 3600);

/** Recent control changes on one chain. */
export function changes(db, chainId, { days = 30, limit = 25 } = {}) {
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const before = db.raw.prepare('SELECT facts FROM reports WHERE superseded_by = ? LIMIT 1');
  const rows = db.raw.prepare(`SELECT n.id, n.address, n.intent, n.block, n.created_at, n.verdict, n.facts, o.id AS prev_id, o.verdict AS prev_verdict, o.facts AS prev_facts, o.block AS prev_block, o.created_at AS prev_at
    FROM reports o JOIN reports n ON o.superseded_by = n.id
    WHERE n.chain_id = ? AND n.intent IN ${CONTROL} AND o.fingerprint <> n.fingerprint AND n.created_at > ?
    ORDER BY n.created_at DESC LIMIT ?`).all(chainId, since, limit * 3);
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (seen.has(r.address)) continue; // one row per token: its newest change
    const nf = JSON.parse(r.facts), of = JSON.parse(r.prev_facts);
    if (controlKey(of) === controlKey(nf)) continue; // e.g. only the supply moved: not a control change
    // a blip: the state before `o` is the state now, and `o` lasted under FLIP_S -> the token did not really change
    if (r.created_at - r.prev_at < FLIP_S) {
      const pp = before.get(r.prev_id);
      if (pp && controlKey(JSON.parse(pp.facts)) === controlKey(nf)) { seen.add(r.address); continue; }
    }
    seen.add(r.address);
    out.push({
      id: r.id, prev_id: r.prev_id, address: r.address, symbol: nf.token?.symbol ?? null, name: nf.token?.name ?? null, control: controlKey(nf),
      block: r.block, prev_block: r.prev_block, at: r.created_at,
      verdict: JSON.parse(r.verdict), prev_verdict: JSON.parse(r.prev_verdict), what: describe(of, nf),
    });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------- sentinel ----------
export const sentinel = { at: 0, watching: { 4663: 0, 46630: 0 }, block: {}, running: false };

/** Tokens worth re-reading: every token someone watches, then the most asked here lately, then pool tokens (capped). */
export function watchList(db, chainId, pools, watched = [], cap = 40) {
  const asked = db.raw.prepare(`SELECT address, COUNT(*) n FROM reports WHERE chain_id = ? AND intent IN ${CONTROL}
    AND json_extract(facts, '$.token.symbol') IS NOT NULL AND created_at > ? GROUP BY address ORDER BY n DESC LIMIT ?`)
    .all(chainId, Math.floor(Date.now() / 1000) - 14 * 86400, cap).map((r) => r.address);
  const seen = new Set(), pick = (list) => list.filter((a) => !seen.has(low(a)) && seen.add(low(a)));
  const w = pick(watched);
  return [...w, ...pick([...asked, ...pools]).slice(0, cap)];
}

// ---------- just listed ----------
// Tokens that got their first trading pool this week, each read once when it appears.
export function initListed(db) {
  db.raw.exec(`CREATE TABLE IF NOT EXISTS listed (chain_id INTEGER NOT NULL, address TEXT NOT NULL, pair TEXT, dex TEXT,
    pool_at INTEGER NOT NULL, liq REAL, report_id TEXT, PRIMARY KEY (chain_id, address))`);
}

// pools under this much liquidity are mostly spam copies: not read, not shown
export const LISTED_MIN_LIQ = Number(process.env.LISTED_MIN_LIQ_USD || 1000);

export function listed(db, chainId, { days = 7, limit = 25 } = {}) {
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  return db.raw.prepare(`SELECT l.address, l.pair, l.dex, l.pool_at, l.liq, l.report_id, r.block, r.verdict, r.facts, r.findings, r.created_at AS read_at FROM listed l
    JOIN reports r ON r.id = l.report_id WHERE l.chain_id = ? AND l.pool_at > ? AND l.liq >= ? ORDER BY l.pool_at DESC LIMIT ?`).all(chainId, since, LISTED_MIN_LIQ, limit)
    .map((r) => {
      const f = JSON.parse(r.facts || '{}');
      return { id: r.report_id, address: r.address, symbol: f.token?.symbol ?? null, name: f.token?.name ?? null, pair: r.pair, dex: r.dex,
        at: r.pool_at, read_at: r.read_at, liq: r.liq, block: r.block, verdict: JSON.parse(r.verdict || '{}'), controllers: controllers(f).length,
        who: controllers(f).filter((c) => /^0x[0-9a-fA-F]{40}$/.test(c.who)).map((c) => ({ role: c.role, who: c.who })),
        flags: (() => { try { return JSON.parse(r.findings || '[]').filter((x) => x.level === 'flag').map((x) => x.text); } catch { return []; } })() };
    });
}

/** New pools on the mainnet (one GeckoTerminal call), base tokens read once each, newest first. */
export async function readNewPools({ ask, store, getJson, pauseMs = 3000, max = 20 }) {
  let j = null;
  for (let tryNo = 0; tryNo < 2 && !j; tryNo++) {
    if (tryNo) await new Promise((r) => setTimeout(r, 15_000));
    j = await getJson('https://api.geckoterminal.com/api/v2/networks/robinhood/new_pools?page=1');
  }
  const db = store().raw;
  const has = db.prepare('SELECT 1 FROM listed WHERE chain_id = 4663 AND address = ?');
  const put = db.prepare('INSERT OR IGNORE INTO listed (chain_id, address, pair, dex, pool_at, liq, report_id) VALUES (4663,?,?,?,?,?,?)');
  let n = 0;
  for (const p of j?.data || []) {
    if (n >= max) break;
    const a = String(p.relationships?.base_token?.data?.id || '').split('_')[1];
    if (!/^0x[0-9a-fA-F]{40}$/.test(a || '') || has.get(low(a))) continue;
    const at = Math.floor(Date.parse(p.attributes?.pool_created_at || '') / 1000);
    if (!at || !(Number(p.attributes?.reserve_in_usd) >= LISTED_MIN_LIQ)) continue;
    const r = await ask({ intent: 'contract_risk', address: a }, { net: 'mainnet', quiet: true }).catch(() => null);
    if (r?.id && !r.error) {
      const liq = Number(p.attributes?.reserve_in_usd);
      put.run(low(a), String(p.attributes?.name || '').slice(0, 60), String(p.relationships?.dex?.data?.id || '').slice(0, 40), at, Number.isFinite(liq) ? liq : null, r.id);
      n++;
    }
    await new Promise((res) => setTimeout(res, pauseMs));
  }
  return n;
}

/** One pass over both networks, one read at a time with a pause between, so the RPC never sees a burst. */
export async function sentinelPass({ ask, store, candidateTokens, watched = () => [], getJson = null, log = () => {}, pauseMs = 3000 }) {
  if (sentinel.running) return;
  sentinel.running = true;
  try {
    for (const net of ['mainnet', 'testnet']) {
      const chainId = net === 'mainnet' ? 4663 : 46630;
      let pools = [];
      if (net === 'mainnet') { try { pools = (await candidateTokens(store(), 'mainnet')).list.slice(0, 25); } catch {} }
      const list = watchList(store(), chainId, pools, watched(chainId));
      sentinel.watching[chainId] = list.length;
      try { store().raw.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run(`sentinel_n:${chainId}`, String(list.length)); } catch {} // survives a restart
      let changed = 0;
      for (const address of list) {
        const r = await ask({ intent: 'contract_risk', address }, { net, quiet: true }).catch(() => null);
        if (r?.cache === 'changed') changed++;
        if (r?.block) sentinel.block[chainId] = r.block;
        await new Promise((res) => setTimeout(res, pauseMs));
      }
      log(`sentinel ${net}: ${list.length} tokens, ${changed} changed`);
    }
    if (getJson) { const n = await readNewPools({ ask, store, getJson, pauseMs }).catch(() => 0); log(`listed: ${n} new tokens read`); }
    sentinel.at = Math.floor(Date.now() / 1000);
  } finally { sentinel.running = false; }
}

export const networkKey = (chainId) => BY_ID[chainId]?.key || 'mainnet';
