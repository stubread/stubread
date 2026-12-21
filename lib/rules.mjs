// Deterministic rule engine: facts → findings + one verdict line. Pure, unit-tested.
// Wording rule: findings describe what the chain shows. Never "safe", "scam", "rug", "legit".
import { ZERO } from './hex.mjs';

const isNull = (a) => !a || a.toLowerCase() === ZERO || /^0x0{36}dead$/i.test(a);
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '—');

const POWER_TEXT = {
  mint: 'can create new supply (mint)',
  burn_others: "can burn tokens from other holders' balances",
  blacklist: 'can block specific wallets from transferring',
  pause: 'can pause or gate trading',
  fees: 'can change transfer taxes',
  limits: 'can change max transaction / wallet limits',
  rename: 'can change the token name and symbol',
  multiplier: 'can change the balance display multiplier',
};

/** Who can still act on this contract, as a list of {role, who}. */
export function controllers(f) {
  const out = [];
  if (f.owner && !isNull(f.owner)) out.push({ role: 'owner()', who: f.owner });
  const p = f.proxy;
  if (p) {
    if (p.type === 'transparent') out.push({ role: 'proxy admin', who: p.admin_owner && !isNull(p.admin_owner) ? p.admin_owner : p.admin, via: p.admin_owner ? p.admin : null });
    const upgraders = p.beacon_roles?.members?.filter((m) => m.can_upgrade) || [];
    if (p.type === 'beacon' && upgraders.length) {
      for (const m of upgraders) out.push({ role: 'beacon upgrader role', who: m.address, via: p.beacon });
      for (const m of p.beacon_roles.members.filter((m) => m.roles.includes('DEFAULT_ADMIN') && !m.can_upgrade)) out.push({ role: 'beacon admin (can grant roles)', who: m.address, via: p.beacon });
    } else if (p.type === 'beacon') out.push({ role: 'beacon', who: p.beacon_owner && !isNull(p.beacon_owner) ? p.beacon_owner : p.beacon, via: p.beacon_owner ? p.beacon : null });
    if (p.type === 'eip1967' || p.type === 'legacy_zos') out.push({ role: 'upgrade via upgradeTo (UUPS/1967)', who: f.owner && !isNull(f.owner) ? f.owner : 'role-based or unknown caller' });
  }
  if (f.default_admin && !out.some((o) => o.who === f.default_admin)) out.push({ role: 'defaultAdmin()', who: f.default_admin });
  for (const r of f.admin_roles || []) if (!out.some((o) => o.who === r)) out.push({ role: 'DEFAULT_ADMIN_ROLE', who: r });
  if (f.access_control && !out.length) out.push({ role: 'role-based access control', who: 'role holders (not enumerable via RPC)' });
  return out;
}

export function evaluate(intent, f) {
  const findings = [];
  const add = (level, code, text, evidence) => findings.push({ level, code, text, evidence: evidence || null });
  const ctrl = controllers(f);
  const upgradeable = !!f.proxy && f.proxy.type !== 'clone';

  if (f.kind !== 'contract' && intent !== 'wallet_history') {
    add('note', 'not_contract', `This address has no contract code (${f.kind === 'eoa_7702' ? 'wallet with EIP-7702 delegation' : 'plain wallet'}).`);
  }

  if (intent === 'contract_risk' && f.kind === 'contract') {
    if (f.proxy?.beacon_roles && !f.proxy.beacon_roles.complete) add('note', 'beacon_roles_incomplete', `The beacon's role holders could not all be checked${f.proxy.beacon_roles.grants ? ` (${f.proxy.beacon_roles.grants} grants)` : ''}; the beacon is listed as the controller, and who holds its upgrade role is unknown.`);
    if (upgradeable) add('flag', 'upgradeable', `Contract logic can be replaced: ${f.proxy.type} proxy, controlled by ${ctrl.filter((c) => c.role !== 'owner()').map((c) => short(c.who)).join(', ') || 'an unknown caller'}.`, { slot: f.proxy });
    if (f.proxy?.type === 'clone') add('note', 'clone', `Minimal clone of ${short(f.proxy.implementation)}; the logic itself cannot be swapped.`);
    const active = ctrl.length > 0;
    for (const [k, text] of Object.entries(POWER_TEXT)) {
      if (!f.powers?.[k]) continue;
      const fns = f.powers[k];
      const bridgeOnly = fns.every((x) => x.startsWith('bridge'));
      if (bridgeOnly) { add('note', `power_${k}_bridge`, `Has ${fns.map((x) => x.split('(')[0]).join(', ')}: standard bridged-token hook, normally callable only by the bridge gateway.`, { functions: fns }); continue; }
      if (active) add('flag', `power_${k}`, `A privileged account ${text}.`, { functions: f.powers[k] });
      else add('note', `power_${k}_dormant`, `Code has a function that ${text}, but no active owner was found.`, { functions: f.powers[k] });
    }
    if (f.paused === true) add('flag', 'paused', 'Transfers are paused right now.');
    if (f.verified === false) add('note', 'unverified', 'Source code is not verified on Sourcify.');
    if (f.is_stock_token) add('note', 'stock_token', 'Issuer-managed stock token: the issuer can pause, burn from holders, rename and adjust the multiplier. Not available to US persons.');
    if (f.owner && !isNull(f.owner)) add('note', 'owner_active', `owner() is ${short(f.owner)}.`);
  }

  if (intent === 'renounce_status' && f.kind === 'contract') {
    const ownerZero = f.owner_call === 'ok' && isNull(f.owner);
    if (ownerZero && upgradeable) add('flag', 'renounce_partial', `owner() is zero, but the contract can still be upgraded by ${ctrl.filter((c) => c.role !== 'owner()').map((c) => short(c.who)).join(', ')}.`, { slot: f.proxy });
    else if (ownerZero && !ctrl.length) add('note', 'renounced', 'owner() is zero and no proxy admin, beacon or admin role was found in standard checks.');
    else if (!ownerZero && f.owner && !isNull(f.owner)) add('flag', 'owned', `Not renounced: owner() is ${short(f.owner)}.`);
    if (f.renounce_disabled) add('flag', 'renounce_disabled', 'renounceOwnership() is disabled in this contract: a call from the owner reverts, so ownership can only be handed over, never dropped.');
    if (f.pending_owner) add('flag', 'pending_owner', `Ownership transfer started to ${short(f.pending_owner)} (not accepted yet).`);
    if (f.pending_admin) add('flag', 'pending_admin', `Default-admin transfer pending to ${short(f.pending_admin)}.`);
    if (f.owner_call === 'reverts') add('note', 'no_owner_fn', 'No owner() function; control (if any) is role-based or via proxy.');
    for (const c of ctrl.filter((c) => c.role !== 'owner()')) add('flag', 'controller', `${c.role}: ${short(c.who)}${c.via ? ` (via ${short(c.via)})` : ''}.`);
  }

  if (intent === 'holder_concentration') {
    const h = f.holders || {};
    if (!h.complete) add('note', 'holders_incomplete', 'Holder list could not be rebuilt from logs (too many transfers); needs an indexer.');
    else {
      const top = h.top?.[0];
      if (top && top.share >= 20 && top.label !== 'burn') add('flag', 'top1', `Largest holder ${short(top.address)} has ${top.share.toFixed(1)}% of supply${top.is_contract ? ' (a contract: pool, locker or vault — check which)' : ''}.`);
      if (h.top10 >= 50) add('flag', 'top10', `Top 10 wallets hold ${h.top10.toFixed(1)}% of supply.`);
      else add('note', 'top10', `Top 10 wallets hold ${h.top10.toFixed(1)}% of supply.`);
      const owner = h.top?.find((x) => x.label === 'owner');
      if (owner) add('flag', 'owner_holds', `The owner wallet holds ${owner.share.toFixed(1)}%.`);
      const burn = h.top?.find((x) => x.label === 'burn');
      if (burn) add('note', 'burned', `${burn.share.toFixed(1)}% sits at a burn address (excluded from the totals).`);
      if (h.coverage === 'index_top_verified') add('note', 'holders_source', `Top-holder list from ${h.source.startsWith('blockscout') ? 'Blockscout' : 'the GoPlus index'}; every balance re-read on-chain at block ${f.block}.`);
    }
  }

  if (intent === 'deployer') {
    const c = f.creation || {};
    if (!c.deployer) add('note', 'deployer_unknown', 'Creator not found from Sourcify or the first mint.');
    else if (!c.tx) add('note', 'deployer', `Creator ${short(c.deployer)} (from an index; the creation transaction was not located on-chain).`);
    else add('note', 'deployer', `Created by ${short(c.deployer)}${c.via ? ` through contract ${short(c.via)}` : ''} in block ${c.block ?? '—'}.`, { tx: c.tx });
    if (c.deployer && f.owner && c.deployer.toLowerCase() === f.owner.toLowerCase()) add('note', 'deployer_is_owner', 'The creator is still owner().');
  }

  if (intent === 'wallet_history') {
    if (f.kind === 'contract') add('note', 'is_contract', `This address is a contract${f.token?.symbol ? ` (${f.token.symbol})` : ''}, not a personal wallet.`);
    if (f.kind === 'eoa_7702') add('flag', 'delegated', `Wallet code is delegated (EIP-7702) to ${short(f.delegate_to)}; that contract can act for it.`);
    add('note', 'activity', `${f.nonce ?? '—'} outgoing transactions; ETH balance ${f.balance_wei ? (Number(BigInt(f.balance_wei) / 10n ** 12n) / 1e6).toFixed(4) : '—'}.`);
    if (f.nonce === 0) add('note', 'fresh', 'This wallet has never sent a transaction.');
  }

  const flags = findings.filter((x) => x.level === 'flag');
  const verdict = verdictLine(intent, f, flags);
  return { findings, verdict, flags: flags.length };
}

function verdictLine(intent, f, flags) {
  if (intent === 'renounce_status') {
    if (flags.some((x) => x.code === 'renounce_partial')) return { tone: 'flag', text: 'Renounced on paper, still upgradeable' };
    if (flags.length) return { tone: 'flag', text: 'Control is still held' };
    return { tone: 'clear', text: 'No active controller found in standard checks' };
  }
  if (intent === 'holder_concentration') {
    if (!f.holders?.complete) return { tone: 'unknown', text: 'Holder data incomplete' };
    return flags.length ? { tone: 'flag', text: 'Supply is concentrated' } : { tone: 'clear', text: 'No single holder above 20%' };
  }
  if (intent === 'deployer') return { tone: 'info', text: f.creation?.deployer ? 'Creator found' : 'Creator not found' };
  if (intent === 'wallet_history') {
    if (f.kind === 'contract') return { tone: 'info', text: 'This is a contract, not a wallet' };
    return flags.length ? { tone: 'flag', text: 'Wallet is delegated to a contract' } : { tone: 'info', text: f.nonce === 0 ? 'Unused wallet' : 'Plain wallet' };
  }
  if (f.kind !== 'contract') return { tone: 'info', text: 'Not a contract' };
  return flags.length
    ? { tone: 'flag', text: `${flags.length} privileged power${flags.length > 1 ? 's' : ''} found` }
    : { tone: 'clear', text: 'No privileged powers found in standard checks' };
}

export const BANNED_WORDS = /\b(safe|scam|rug ?pull|legit|guaranteed|aman|penipuan)\b/i;
