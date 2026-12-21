// Fingerprints: hash of ROUNDED facts per intent. Pure functions, unit-tested.
// Rule: anything that changes what a careful reader would conclude must change the fingerprint;
// noise (31.2% → 31.4%, a few wei of ETH) must not.
import { sha256 } from './hex.mjs';

export const TTL_SECONDS = {
  contract_risk: 3 * 86400,
  holder_concentration: 6 * 3600,
  deployer: 365 * 86400, // creation never changes; TTL only guards against our own bugs
  wallet_history: 86400,
  renounce_status: 3 * 86400,
};

/** 3 significant digits: 1,000,000,000 and 1,000,400,000 match; a mint of 0.5% does not. */
export function bucketSupply(raw) {
  if (raw == null) return null;
  const s = BigInt(raw).toString();
  if (s.length <= 3) return s;
  return s.slice(0, 3) + 'e' + (s.length - 3);
}
/** 5-point share buckets: 31.2 and 31.4 → "30-35". */
export function bucketShare(pct) {
  if (pct == null) return null;
  const lo = Math.min(95, Math.floor(pct / 5) * 5);
  return `${lo}-${lo + 5}`;
}
/** ETH balance bucket on a log2 scale of wei (0 stays 0). */
export function bucketBalance(wei) {
  if (wei == null) return null;
  const v = BigInt(wei);
  if (v === 0n) return '0';
  return 'log2:' + (v.toString(2).length - 1);
}
const low = (a) => (a ? a.toLowerCase() : null);

function canon(obj) {
  // stable key order so the same facts always hash the same
  if (Array.isArray(obj)) return obj.map(canon);
  if (obj && typeof obj === 'object') return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, canon(obj[k])]));
  return obj;
}
export const hashFacts = (intent, parts) => intent.slice(0, 2) + '_' + sha256(JSON.stringify(canon({ v: 1, intent, ...parts }))).slice(0, 24);

export function fingerprintParts(intent, f) {
  const p = f.proxy || {};
  const controllers = {
    owner: low(f.owner), owner_call: f.owner_call || null,
    proxy_type: p.type || null, impl: low(p.implementation), admin: low(p.admin), admin_owner: low(p.admin_owner),
    beacon: low(p.beacon), beacon_owner: low(p.beacon_owner), admin_roles: (f.admin_roles || []).map(low).sort(),
    beacon_roles: p.beacon_roles ? (p.beacon_roles.complete ? p.beacon_roles.members.map((m) => `${low(m.address)}:${m.roles.join('+')}:${m.can_upgrade ? 'U' : ''}`).sort() : `incomplete:${p.beacon_roles.grants_hash || ''}`) : null,
    default_admin: low(f.default_admin), pending_owner: low(f.pending_owner), pending_admin: low(f.pending_admin),
    renounce_disabled: f.renounce_disabled || false,
  };
  switch (intent) {
    case 'contract_risk':
      return {
        codehash: f.codehash, impl_codehash: f.impl_codehash || null, ...controllers,
        supply: bucketSupply(f.token?.total_supply), paused: f.paused ?? null,
        // source verification is NOT in the fingerprint: it comes from an outside index and can flap
        // on timeouts; the contract_risk TTL (3 days) bounds how stale it can get.
        powers: Object.keys(f.powers || {}).sort(),
        ui_multiplier: f.ui_multiplier ? bucketSupply(f.ui_multiplier) : null,
      };
    case 'renounce_status':
      return { ...controllers, codehash: f.codehash, impl_codehash: f.impl_codehash || null };
    case 'holder_concentration': {
      const h = f.holders || {};
      if (!h.complete) return { incomplete: true, reason: h.reason || null, supply: bucketSupply(f.token?.total_supply) };
      return {
        top1: bucketShare(h.top1), top3: bucketShare(h.top3), top10: bucketShare(h.top10),
        // who sits at the top matters, not their exact balance
        top3_who: (h.top || []).slice(0, 3).map((x) => [low(x.address), bucketShare(x.share)]),
        supply: bucketSupply(f.token?.total_supply),
      };
    }
    case 'deployer':
      return { tx: low(f.creation?.tx), deployer: low(f.creation?.deployer), via: low(f.creation?.via) };
    case 'wallet_history':
      return { kind: f.kind, nonce: f.nonce, balance: bucketBalance(f.balance_wei), delegate: low(f.delegate_to) };
    default:
      throw new Error('bad intent');
  }
}

export const fingerprint = (intent, facts) => hashFacts(intent, fingerprintParts(intent, facts));
