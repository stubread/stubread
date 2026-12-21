// Engine: question → facts → fingerprint → cache hit/miss → findings → narrative → stored receipt.
import { parseQuestion, validateKey } from './intent.mjs';
import { readContract, readHolders, readDeployer, adminRoleHolders, chainId } from './facts.mjs';
import { net, withNet, BY_ID } from './net.mjs';
import { inBackground } from './rpc.mjs';
import { sourcify } from './sourcify.mjs';
import { fingerprint, TTL_SECONDS } from './fingerprint.mjs';
import { evaluate } from './rules.mjs';
import { templateNarrative, sanitizeLabel } from './narrate.mjs';
import { sha256 } from './hex.mjs';
import { openDb } from './db.mjs';

export const DISCLAIMER = 'Heuristic read of on-chain data. Not financial advice. Not an audit.';
let db = null;
export const store = () => (db ||= openDb());
export function useDb(instance) { db = instance; }

export const VALIDATE_WINDOW_S = Number(process.env.VALIDATE_WINDOW_S || 60);
const inflight = new Map(); // single-flight: one generation per (chain,intent,address)
const sfCache = new Map(); // Sourcify answers change rarely: 1 day (keyed per chain)
async function sourcifyCached(address) {
  const k = `${chainId()}:${address}`;
  const hit = sfCache.get(k);
  if (hit && Date.now() - hit.at < 86_400_000 && hit.v.verified !== null) return hit.v;
  const v = await sourcify(chainId(), address);
  sfCache.delete(k); sfCache.set(k, { at: Date.now(), v });
  if (sfCache.size > 5000) sfCache.delete(sfCache.keys().next().value); // LRU cap
  return v;
}

export async function gatherFacts(intent, address, timings = {}) {
  const t0 = Date.now();
  const readWithRetry = () => readContract(address).catch(async (e) => {
    if (!e.retryable) throw e;
    await new Promise((r) => setTimeout(r, 900));
    return readContract(address); // one retry, fresh block
  });
  const [base, sf] = await Promise.all([readWithRetry(), intent === 'wallet_history' ? null : sourcifyCached(address)]);
  timings.base_ms = Date.now() - t0;
  const f = { ...base };
  if (sf) f.verified = sf.verified;
  if (f.kind === 'contract' && (intent === 'contract_risk' || intent === 'renounce_status') && f.access_control) {
    const p = f.proxy || {};
    f.admin_roles = await adminRoleHolders(f.address, [f.owner, p.admin_owner, p.beacon_owner, sf?.deployment?.deployer], '0x' + f.block.toString(16));
  }
  const t1 = Date.now();
  if (intent === 'holder_concentration' && f.kind === 'contract' && f.token?.total_supply) f.holders = await readHolders(f);
  if (intent === 'deployer' && f.kind === 'contract') f.creation = await readDeployer(f);
  timings.extra_ms = Date.now() - t1;
  if (f.token) f.token = { ...f.token, name: sanitizeLabel(f.token.name, 60), symbol: sanitizeLabel(f.token.symbol, 20) };
  return f;
}

function evidence(f) {
  const EXPLORER = (BY_ID[f.chain_id] || net()).explorer;
  const links = [{ label: 'Address on explorer', url: `${EXPLORER}/address/${f.address}` }];
  if (f.proxy?.implementation) links.push({ label: 'Implementation', url: `${EXPLORER}/address/${f.proxy.implementation}` });
  if (f.proxy?.admin) links.push({ label: 'Proxy admin', url: `${EXPLORER}/address/${f.proxy.admin}` });
  if (f.proxy?.beacon) links.push({ label: 'Beacon', url: `${EXPLORER}/address/${f.proxy.beacon}` });
  if (f.creation?.tx) links.push({ label: 'Creation transaction', url: `${EXPLORER}/tx/${f.creation.tx}` });
  // The exact reads anyone can repeat against any RPC at this block.
  const blk = '0x' + f.block.toString(16);
  const reproduce = [
    { method: 'eth_getCode', params: [f.address, blk] },
    { method: 'eth_getStorageAt', params: [f.address, '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', blk], note: 'EIP-1967 implementation slot' },
    { method: 'eth_getStorageAt', params: [f.address, '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103', blk], note: 'EIP-1967 admin slot' },
    { method: 'eth_getStorageAt', params: [f.address, '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50', blk], note: 'EIP-1967 beacon slot' },
    { method: 'eth_call', params: [{ to: f.address, data: '0x8da5cb5b' }, blk], note: 'owner()' },
  ];
  return { links, reproduce };
}

export const getReport = (id) => store().get(id);
export const history = (intent, address, chain = 4663) => store().history(chain, intent, address);

function buildReport(intent, address, facts, fp, now) {
  const evaluation = evaluate(intent, facts);
  return {
    id: sha256(`${chainId()}:${intent}:${address}:${fp}:${now}`).slice(0, 12),
    chain_id: chainId(), intent, address, block: facts.block, fingerprint: fp,
    verdict: evaluation.verdict, findings: evaluation.findings,
    narrative: templateNarrative(intent, facts, evaluation), model: 'template-v1',
    facts, evidence: evidence(facts), created_at: now, last_validated_at: now, last_validated_block: facts.block,
  };
}

/**
 * ask("can the owner of 0x.. mint?") or ask({intent, address}). opts.force skips the cache (challenge).
 * opts.net = 'mainnet' | 'testnet': every read, cache key and receipt belongs to that network.
 */
export function ask(input, opts = {}) {
  // quiet = background work (change feed, wallet guard): its chain reads queue behind visitors' reads
  return withNet(opts.net || 'mainnet', () => (opts.quiet ? inBackground(() => askIn(input, opts)) : askIn(input, opts)));
}
async function askIn(input, opts) {
  // background re-reads (wallet guard, change feed) must not move the visitor cache-hit numbers
  const stat = (k) => { if (!opts.quiet) store().stat(k); };
  const CHAIN_ID = chainId();
  const timings = {};
  const started = Date.now();
  let intent, address;
  if (typeof input === 'string') {
    const q = parseQuestion(input);
    if (q.error) return { error: q.error, addresses: q.addresses };
    ({ intent, address } = q);
  } else ({ intent, address } = validateKey(input.intent, input.address));
  const explicitIntent = !!intent;
  if (!intent) intent = 'contract_risk';

  const key = `${CHAIN_ID}:${intent}:${address}:${opts.force ? 'f' : ''}`;
  if (inflight.has(key)) { const r = await inflight.get(key); return { ...r, joined: true }; }
  const job = (async () => {
    const s = store();
    const now = Math.floor(Date.now() / 1000);
    // Creation never changes: a stored deployer receipt is served without touching the chain.
    const storedDeployer = intent === 'deployer' && !opts.force && s.latest(CHAIN_ID, intent, address);
    if (storedDeployer?.facts?.creation?.deployer && now - storedDeployer.created_at < TTL_SECONDS.deployer) {
      stat('cache_hit');
      return { ...storedDeployer, cache: 'hit', disclaimer: DISCLAIMER, timings: { immutable: true, total_ms: Date.now() - started } };
    }
    // Freshness window: a receipt re-validated on-chain in the last VALIDATE_WINDOW_S seconds is served as is.
    // Bounds RPC load when many people ask about the same token in the same minute (a launch, a rumour).
    if (!opts.force && intent !== 'deployer') {
      const recent = s.latest(CHAIN_ID, intent, address);
      if (recent && now - recent.last_validated_at < VALIDATE_WINDOW_S && now - recent.created_at < TTL_SECONDS[intent]) {
        stat('cache_hit');
        return { ...recent, cache: 'hit', disclaimer: DISCLAIMER, timings: { window: true, total_ms: Date.now() - started } };
      }
    }
    const facts = await gatherFacts(intent, address, timings);
    if (facts.kind !== 'contract' && intent === 'contract_risk' && !explicitIntent) intent = 'wallet_history';
    const fp = fingerprint(intent, facts);
    const prev = s.latest(CHAIN_ID, intent, address);
    // a lagging node answered from an older block than the stored receipt: the stored one is newer, keep serving it.
    // Saving this read would supersede newer facts with older ones and show up as a change that never happened.
    if (!opts.force && prev && prev.fingerprint !== fp && Number(facts.block) < Number(prev.block)) {
      stat('stale_node');
      return { ...prev, cache: 'hit', disclaimer: DISCLAIMER, timings: { ...timings, stale_node: true, total_ms: Date.now() - started } };
    }
    if (!opts.force && prev && prev.fingerprint === fp && now - prev.created_at < TTL_SECONDS[intent]) {
      s.validate(prev.id, now, facts.block);
      stat('cache_hit');
      return { ...prev, last_validated_at: now, last_validated_block: facts.block, cache: 'hit', disclaimer: DISCLAIMER, timings: { ...timings, total_ms: Date.now() - started } };
    }
    const report = buildReport(intent, address, facts, fp, now);
    if (opts.force && prev) return { report, prev, timings: { ...timings, total_ms: Date.now() - started } };
    s.save(report, prev?.id);
    stat(prev ? 'cache_refresh' : 'cache_miss');
    return { ...report, cache: prev ? (prev.fingerprint === fp ? 'expired' : 'changed') : 'fresh', previous: prev ? { id: prev.id, fingerprint: prev.fingerprint, block: prev.block, verdict: prev.verdict } : null, disclaimer: DISCLAIMER, timings: { ...timings, total_ms: Date.now() - started } };
  })();
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}

/**
 * Challenge: re-read everything now, ignoring the cache, and compare with the stored receipt.
 * Same fingerprint + different verdict = our fingerprint missed something (logged for review).
 */
export async function challenge(id) {
  const s = store();
  const old = s.get(id);
  if (!old) return { error: 'not_found' };
  const r = await ask({ intent: old.intent, address: old.address }, { force: true, net: BY_ID[old.chain_id]?.key });
  const fresh = r.report || r;
  const sameFp = fresh.fingerprint === old.fingerprint;
  const sameVerdict = fresh.verdict.text === old.verdict.text;
  s.challenge({ report_id: id, created_at: Math.floor(Date.now() / 1000), new_fingerprint: fresh.fingerprint, new_verdict: fresh.verdict, same_fingerprint: sameFp, same_verdict: sameVerdict });
  s.stat(sameFp && !sameVerdict ? 'fingerprint_gap' : 'challenge');
  if (!sameFp) { s.save(fresh, id); }
  return {
    original: { id: old.id, block: old.block, fingerprint: old.fingerprint, verdict: old.verdict },
    fresh: { id: sameFp ? old.id : fresh.id, block: fresh.block, fingerprint: fresh.fingerprint, verdict: fresh.verdict, findings: fresh.findings },
    same_fingerprint: sameFp, same_verdict: sameVerdict,
    outcome: sameFp && sameVerdict ? 'confirmed' : !sameFp ? 'facts_changed_new_receipt' : 'fingerprint_gap_logged',
    timings: r.timings,
  };
}
