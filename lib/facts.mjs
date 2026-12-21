// Fact gatherers. Every function returns plain JSON facts stamped with the block they were read at.
// No interpretation here: verdicts live in rules.mjs, hashing in fingerprint.mjs.
import { rpc, batch, ethCall, session } from './rpc.mjs';
import { sourcify } from './sourcify.mjs';
import { goplusToken, blockscoutHolders, blockscoutAddress } from './sources.mjs';
import { net } from './net.mjs';
import { createHash } from 'node:crypto';
import {
  checksum, keccakHex, keccakText, selector, wordToAddress, wordToBigInt, decodeString, pad32, ZERO,
} from './hex.mjs';

/** Chain id of the network this read runs in (mainnet 4663, testnet 46630). */
export const chainId = () => net().id;
export const SLOTS = {
  impl: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103',
  beacon: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50',
  legacyImpl: '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3',
};
export const STOCK_BEACON = '0xE10B6F6b275De231345C20d14AB812DB62151B00'.toLowerCase();
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const SEL = {
  name: selector('name()'), symbol: selector('symbol()'), decimals: selector('decimals()'),
  totalSupply: selector('totalSupply()'), owner: selector('owner()'), paused: selector('paused()'),
  getOwner: selector('getOwner()'), uiMultiplier: selector('uiMultiplier()'),
  implementation: selector('implementation()'), hasRole: selector('hasRole(bytes32,address)'),
  defaultAdmin: selector('defaultAdmin()'), pendingOwner: selector('pendingOwner()'),
  pendingDefaultAdmin: selector('pendingDefaultAdmin()'), renounceOwnership: selector('renounceOwnership()'),
  upgradeTo: selector('upgradeTo(address)'),
};

// Privileged functions we look for in the (resolved) runtime bytecode. Grouped by what they let someone do.
export const POWERS = {
  mint: ['mint(address,uint256)', 'mint(uint256)', 'mintTo(address,uint256)', 'bridgeMint(address,uint256)'],
  burn_others: ['adminBurn(address,uint256)', 'burn(address,uint256)', 'bridgeBurn(address,uint256)'],
  blacklist: ['blacklist(address)', 'addToBlacklist(address)', 'setBlacklist(address,bool)', 'blacklistAddress(address,bool)',
    'setBots(address[],bool)', 'setBot(address,bool)', 'addBots(address[])', 'freeze(address)'],
  pause: ['pause()', 'setPaused(bool)', 'enableTrading()', 'setTradingEnabled(bool)', 'openTrading()'],
  fees: ['setFees(uint256,uint256)', 'setTaxes(uint256,uint256)', 'setBuyTax(uint256)', 'setSellTax(uint256)',
    'setFee(uint256)', 'updateFees(uint256,uint256)', 'setTax(uint256)'],
  limits: ['setMaxTxAmount(uint256)', 'setMaxWallet(uint256)', 'setMaxWalletSize(uint256)', 'removeLimits()'],
  rename: ['setMetadata(string,string)', 'setName(string)', 'setSymbol(string)'],
  upgrade: ['upgradeTo(address)', 'upgradeToAndCall(address,bytes)'],
  ownable: ['transferOwnership(address)', 'renounceOwnership()'],
  roles: ['grantRole(bytes32,address)'],
  multiplier: ['updateMultiplier(uint256)', 'updateMultiplier(uint256,uint256)'],
};
const POWER_SEL = Object.fromEntries(
  Object.entries(POWERS).map(([k, sigs]) => [k, sigs.map((s) => [selector(s).slice(2), s])]),
);

/** PUSH4 operands in runtime bytecode (the dispatcher's selector table). */
export function pushedSelectors(code) {
  const out = new Set();
  const h = code.slice(2);
  for (let i = 0; i < h.length; i += 2) {
    const op = parseInt(h.substr(i, 2), 16);
    if (op === 0x63) out.add(h.substr(i + 2, 8));
    if (op >= 0x60 && op <= 0x7f) i += (op - 0x5f) * 2; // skip PUSH data
  }
  return out;
}

export function scanPowers(code) {
  const sels = pushedSelectors(code);
  const found = {};
  for (const [k, list] of Object.entries(POWER_SEL)) {
    const hits = list.filter(([s]) => sels.has(s)).map(([, sig]) => sig);
    if (hits.length) found[k] = hits;
  }
  return found;
}

/** EIP-1167 minimal proxy and the 0x3d3d3d3d variant seen on 4663. */
export function cloneTarget(code) {
  const m = code.match(/^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i)
    || code.match(/^0x3d3d3d3d363d3d37363d73([0-9a-f]{40})5af43d3d93803e602a57fd5bf3$/i);
  return m ? checksum('0x' + m[1]) : null;
}

export function delegation7702(code) {
  const m = code.match(/^0xef0100([0-9a-f]{40})$/i);
  return m ? checksum('0x' + m[1]) : null;
}

const ok = (r) => (r && !r.error && r.result && r.result !== '0x' ? r.result : null);
const codehash = (code) => (code && code !== '0x' ? keccakHex(code) : null);

/** Base read: code, proxy resolution, token metadata, owner, roles. One block for all of it. */
export async function readContract(address) {
  const a = checksum(address);
  const S = session(); // one endpoint for the block number and every read pinned to it
  const blockHex = await S.rpc('eth_blockNumber');
  const block = blockHex; // pin every read to the same block
  const r = await S.batch([
    ['eth_getCode', [a, block]],
    ['eth_getStorageAt', [a, SLOTS.impl, block]],
    ['eth_getStorageAt', [a, SLOTS.admin, block]],
    ['eth_getStorageAt', [a, SLOTS.beacon, block]],
    ['eth_getStorageAt', [a, SLOTS.legacyImpl, block]],
    ethCall(a, SEL.name, block), ethCall(a, SEL.symbol, block), ethCall(a, SEL.decimals, block),
    ethCall(a, SEL.totalSupply, block), ethCall(a, SEL.owner, block), ethCall(a, SEL.paused, block),
    ethCall(a, SEL.uiMultiplier, block), ethCall(a, SEL.getOwner, block),
    ['eth_getBalance', [a, block]], ['eth_getTransactionCount', [a, block]],
    ethCall(a, SEL.defaultAdmin, block), ethCall(a, SEL.pendingOwner, block), ethCall(a, SEL.pendingDefaultAdmin, block),
  ]);
  // A failed read must never look like "no code" (that would turn a token into a wallet).
  for (const i of [0, 1, 2, 3, 13, 14]) if (r[i].error) throw Object.assign(new Error(`chain read failed: ${r[i].error.message}`), { retryable: true });
  const code = r[0].result;
  const f = {
    chain_id: chainId(), address: a, block: Number(BigInt(blockHex)),
    kind: 'contract', code_size: (code.length - 2) / 2, codehash: codehash(code),
    balance_wei: r[13].result ? BigInt(r[13].result).toString() : null,
    nonce: r[14].result ? Number(BigInt(r[14].result)) : null,
  };
  const deleg = delegation7702(code);
  if (code === '0x') { f.kind = 'eoa'; return f; }
  if (deleg) { f.kind = 'eoa_7702'; f.delegate_to = deleg; return f; }

  f.token = {
    name: decodeString(ok(r[5])), symbol: decodeString(ok(r[6])),
    decimals: ok(r[7]) ? Number(wordToBigInt(r[7].result)) : null,
    total_supply: ok(r[8]) ? wordToBigInt(r[8].result).toString() : null,
  };
  f.owner = ok(r[9]) ? wordToAddress(r[9].result) : ok(r[12]) ? wordToAddress(r[12].result) : null;
  f.owner_call = ok(r[9]) || ok(r[12]) ? 'ok' : 'reverts';
  f.paused = ok(r[10]) ? wordToBigInt(r[10].result) === 1n : null;
  f.ui_multiplier = ok(r[11]) ? wordToBigInt(r[11].result).toString() : null;
  const nzAddr = (x) => { const w = ok(x) ? wordToAddress(x.result.slice(0, 66)) : null; return w && w !== ZERO ? w : null; };
  f.default_admin = nzAddr(r[15]); // OpenZeppelin AccessControlDefaultAdminRules (e.g. Paxos USDG)
  f.pending_owner = nzAddr(r[16]); // Ownable2Step: transfer started, not accepted yet
  f.pending_admin = nzAddr(r[17]);

  // Proxy resolution
  const implSlot = wordToAddress(r[1].result);
  const adminSlot = wordToAddress(r[2].result);
  const beaconSlot = wordToAddress(r[3].result);
  const legacy = wordToAddress(r[4].result);
  const nz = (x) => (x && x !== ZERO ? x : null);
  const proxy = { type: null, implementation: null, admin: nz(adminSlot), beacon: nz(beaconSlot), admin_owner: null, beacon_owner: null };
  if (nz(beaconSlot)) {
    proxy.type = 'beacon';
    const br = await S.batch([ethCall(beaconSlot, SEL.implementation, block), ethCall(beaconSlot, SEL.owner, block)]);
    proxy.implementation = ok(br[0]) ? wordToAddress(br[0].result) : null;
    proxy.beacon_owner = ok(br[1]) ? wordToAddress(br[1].result) : null;
  } else if (nz(implSlot)) {
    proxy.type = nz(adminSlot) ? 'transparent' : 'eip1967';
    proxy.implementation = implSlot;
  } else if (nz(legacy)) {
    proxy.type = 'legacy_zos'; proxy.implementation = legacy;
  } else if (cloneTarget(code)) {
    proxy.type = 'clone'; proxy.implementation = cloneTarget(code);
  }
  if (proxy.admin) {
    const ar = await S.batch([['eth_getCode', [proxy.admin, block]], ethCall(proxy.admin, SEL.owner, block)]);
    proxy.admin_is_contract = (ar[0].result || '0x') !== '0x';
    proxy.admin_owner = ok(ar[1]) ? wordToAddress(ar[1].result) : null;
  }
  f.proxy = proxy.type ? proxy : null;
  // Beacon without owner(): find who holds roles on it and who can actually call upgradeTo.
  if (proxy.type === 'beacon' && !proxy.beacon_owner && proxy.implementation) {
    const bcode = await S.rpc('eth_getCode', [proxy.beacon, block]);
    if (pushedSelectors(bcode).has(SEL.hasRole.slice(2))) proxy.beacon_roles = await roleMembers(proxy.beacon, Number(BigInt(blockHex)), { upgradeImpl: proxy.implementation });
  }

  // Powers: scan resolved implementation code (plus proxy code itself).
  let implCode = null;
  if (proxy.implementation) implCode = await S.rpc('eth_getCode', [proxy.implementation, block]);
  f.impl_codehash = codehash(implCode);
  f.powers = scanPowers(implCode && implCode !== '0x' ? implCode : code);
  if (f.proxy) Object.assign(f.powers, Object.fromEntries(Object.entries(scanPowers(code)).filter(([k]) => !f.powers[k])));
  f.access_control = !!(f.powers.roles);
  // Some tokens refuse renounceOwnership() outright. Simulate it from the owner at this block.
  if (f.owner && f.owner !== ZERO && f.powers.ownable?.includes('renounceOwnership()')) {
    const [sim] = await S.batch([['eth_call', [{ from: f.owner, to: a, data: SEL.renounceOwnership }, block]]]);
    f.renounce_disabled = !!sim.error && /revert/i.test(sim.error.message || '');
  }
  f.is_stock_token = (proxy.beacon || '').toLowerCase() === STOCK_BEACON;
  return f;
}

const ROLE_GRANTED = keccakText('RoleGranted(bytes32,address,address)');
const ROLE_REVOKED = keccakText('RoleRevoked(bytes32,address,address)');
const ROLE_NAMES = Object.fromEntries(['MINTER_ROLE', 'BURNER_ROLE', 'PAUSER_ROLE', 'UPGRADER_ROLE', 'BEACON_UPGRADER_ROLE', 'OPERATOR_ROLE',
  'ADMIN_ROLE', 'ADMIN_BURNER_ROLE', 'METADATA_UPDATER_ROLE', 'MULTIPLIER_UPDATER_ROLE', 'FREEZER_ROLE', 'BLACKLISTER_ROLE',
  'ASSET_PROTECTION_ROLE', 'SUPPLY_CONTROLLER_ROLE', 'RESCUER_ROLE', 'BRIDGE_ROLE'].map((n) => [keccakText(n), n]));
const roleName = (h) => (/^0x0{64}$/.test(h) ? 'DEFAULT_ADMIN' : ROLE_NAMES[h] || h.slice(0, 10));
const roleCache = new Map(); // 'chainId:contract' → {scannedTo, state: Map 'role|acct' → granted?}
// Optional persistence (the server wires it to SQLite): a restart then catches up from the saved block
// instead of replaying every role log from block 0, which takes minutes while the official RPC rate-limits.
let rolePersist = null;
export function setRolePersistence(p) { rolePersist = p; }
const roleLocks = new Map();
function loadRoles(key) {
  if (roleCache.has(key) || !rolePersist) return roleCache.get(key);
  try {
    const o = rolePersist.load(key);
    if (o && Number.isInteger(o.scannedTo) && Array.isArray(o.state)) {
      const c = { scannedTo: o.scannedTo, state: new Map(o.state), members: null, upgradeImpl: null }; // members are re-verified
      roleCache.set(key, c); return c;
    }
  } catch {}
  return undefined;
}
function tooMany(key, pairs) {
  const grants_hash = createHash('sha256').update(pairs.map((x) => x.join('|')).sort().join(',')).digest('hex').slice(0, 16);
  roleCache.delete(key);
  try { rolePersist?.drop?.(key); } catch {}
  return { complete: false, members: [], reason: 'too_many_role_grants', grants: pairs.length, grants_hash };
}
function saveRoles(key, c) { try { rolePersist?.save(key, { scannedTo: c.scannedTo, state: [...c.state.entries()] }); } catch {} }

/**
 * Current role holders of an AccessControl contract: replay RoleGranted/RoleRevoked logs (incremental,
 * cached per contract), then confirm every candidate with hasRole() at our block. With upgradeImpl, each
 * holder's upgradeTo(currentImpl) is simulated: success = that account can swap the logic.
 */
export async function roleMembers(contract, block, opts = {}) {
  // keyed per network: the same address can be a different contract on mainnet and testnet
  const key = `${chainId()}:${contract.toLowerCase()}`;
  // One reader per contract at a time: during a cold start every stock-token question used to replay the same
  // role logs in parallel, multiplying the calls that the rate-limited official RPC then refuses.
  const prev = roleLocks.get(key) || Promise.resolve();
  let release; const mine = new Promise((r) => { release = r; });
  const tail = prev.then(() => mine); roleLocks.set(key, tail);
  await prev;
  try { return await roleMembersLocked(key, contract, block, opts); } finally { release(); if (roleLocks.get(key) === tail) roleLocks.delete(key); }
}
async function roleMembersLocked(key, contract, block, { upgradeImpl, budget = 25 } = {}) {
  const cached = loadRoles(key);
  // A read at an OLDER block than the cache has seen (a fallback node a few blocks behind): the cache already holds
  // every role|account pair ever granted up to a later block, so hasRole() on all of them AT OUR BLOCK gives the
  // exact membership there — grants made after our block answer false, revokes made after it still answer true.
  // No logs needed, so a cooling official RPC can't stall it. (This used to rescan from block 0: ~30 eth_getLogs.)
  if (cached && block < cached.scannedTo && cached.state.size <= 300) {
    return { ...(await verifyPairs(contract, [...cached.state.keys()].map((k) => k.split('|')), block, upgradeImpl)), logs_checked_to: block };
  }
  const older = cached && block < cached.scannedTo;
  const c = (!older && cached) || { scannedTo: -1, state: new Map(), members: null, upgradeImpl: null };
  let changed = !c.members || c.upgradeImpl !== (upgradeImpl || null);
  if (c.scannedTo < block) {
    // One topic value per query: the RPC allows 10M-block ranges only without OR-lists.
    // a short catch-up (the usual case once warm) goes out now even while the official RPC is cooling down
    const urgent = c.scannedTo >= 0 && block - c.scannedTo < 1_000_000;
    const g = await scanLogs(contract, c.scannedTo + 1, block, [ROLE_GRANTED], { budget, urgent });
    const v = g.truncated ? g : await scanLogs(contract, c.scannedTo + 1, block, [ROLE_REVOKED], { budget, urgent });
    // a warm map that could not catch up this time is a failed read, not an incomplete answer: an "incomplete"
    // receipt here would replace a complete one and show up as a control change that never happened
    if ((g.truncated || v.truncated) && c.scannedTo >= 0) throw Object.assign(new Error('role log catch-up did not finish'), { retryable: true });
    if (g.truncated || v.truncated) return { complete: false, members: [] };
    const pos = (l) => BigInt(l.blockNumber) * 100000n + BigInt(l.logIndex);
    const logs = g.logs.concat(v.logs).sort((x, y) => (pos(x) < pos(y) ? -1 : 1));
    for (const l of logs) c.state.set(`${l.topics[1]}|${'0x' + l.topics[2].slice(26)}`, l.topics[0] === ROLE_GRANTED);
    if (logs.length) changed = true;
    c.scannedTo = block;
    // too many grants to verify one by one: say so, and keep the map out of memory and out of the database
    const granted = [...c.state.values()].filter(Boolean).length;
    if (granted > 300) return tooMany(key, [...c.state.entries()].filter(([, g]) => g).map(([k]) => k.split('|')));
    if (!older) { roleCache.delete(key); roleCache.set(key, c); if (roleCache.size > 500) roleCache.delete(roleCache.keys().next().value); saveRoles(key, c); }
  }
  // No RoleGranted/RoleRevoked since the last check → membership is unchanged; skip re-verification.
  if (!changed) return { complete: true, members: c.members, verified_block: c.verifiedAt, logs_checked_to: block };
  const pairs = [...c.state.entries()].filter(([, g]) => g).map(([k]) => k.split('|'));
  if (!pairs.length) return { complete: true, members: [] };
  // anyone can deploy a contract that emits thousands of grants: past this many, say so instead of verifying each
  // Fails closed: the beacon itself stays listed as the controller, the receipt says the list is incomplete,
  // and the grant set is hashed into the fingerprint so any new grant or revoke still changes it.
  if (pairs.length > 300) return tooMany(key, pairs);
  let members;
  // a failed verification must not leave the new log state paired with the old member list
  try { ({ members } = await verifyPairs(contract, pairs, block, upgradeImpl)); } catch (e) { c.members = null; throw e; }
  Object.assign(c, { members, verifiedAt: block, upgradeImpl: upgradeImpl || null });
  return { complete: true, members, verified_block: block, logs_checked_to: block };
}

/** hasRole() for each role|account pair at `block`; with upgradeImpl, simulate each holder's upgradeTo(). */
async function verifyPairs(contract, pairs, block, upgradeImpl) {
  const blk = '0x' + block.toString(16);
  const r = await batch(pairs.map(([role, acct]) => ethCall(contract, SEL.hasRole + role.slice(2) + pad32(acct).slice(2), blk)));
  // a failed call must not read as "no role": that would drop a controller from the receipt
  const reverted = (e) => e.code === 3 || /revert/i.test(e.message || '');
  if (r.some((x) => x.error && !reverted(x.error))) throw Object.assign(new Error('hasRole read failed'), { retryable: true });
  const byAcct = new Map();
  pairs.forEach(([role, acct], i) => {
    if (!(ok(r[i]) && wordToBigInt(r[i].result) === 1n)) return;
    const k = checksum(acct);
    byAcct.set(k, [...(byAcct.get(k) || []), roleName(role)]);
  });
  const members = [...byAcct.entries()].map(([address, roles]) => ({ address, roles: roles.sort() })).sort((x, y) => (x.address < y.address ? -1 : 1));
  if (upgradeImpl && members.length) {
    const sims = await batch(members.map((m) => ['eth_call', [{ from: m.address, to: contract, data: SEL.upgradeTo + pad32(upgradeImpl).slice(2) }, blk]]));
    members.forEach((m, i) => { m.can_upgrade = !sims[i].error; });
  }
  return { complete: true, members, verified_block: block };
}

/** hasRole(DEFAULT_ADMIN_ROLE, x) for the given candidates. */
export async function adminRoleHolders(contract, candidates, block = 'latest') {
  const uniq = [...new Set(candidates.filter(Boolean))];
  if (!uniq.length) return [];
  const r = await batch(uniq.map((c) => ethCall(contract, SEL.hasRole + '0'.repeat(64) + pad32(c).slice(2), block)));
  return uniq.filter((c, i) => ok(r[i]) && wordToBigInt(r[i].result) === 1n);
}

// ---------- logs ----------
const CHUNK = 10_000_000;

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const OVER_CAP = /exceeds limit of 10000/; // official RPC caps one eth_getLogs answer at 10k logs

/**
 * Transfer logs for a token, oldest range first (so a mint-only scan stops at the FIRST mint).
 * Lite mode: sequential, paced, with a hard call budget. Busy tokens blow the budget and come back
 * `truncated` — the honest answer is then "needs an indexer", not a hammered RPC.
 */
export async function transferLogs(token, toBlock, { budget = 30, onlyMints = false } = {}) {
  const topics = onlyMints ? [TRANSFER, pad32(ZERO)] : [TRANSFER];
  return scanLogs(token, 0, toBlock, topics, { budget, stopAtFirst: onlyMints });
}

export async function scanLogs(address, fromBlock, toBlock, topics, { budget = 30, stopAtFirst = false, urgent = false } = {}) {
  const token = address, onlyMints = stopAtFirst;
  const queue = [];
  for (let from = fromBlock; from <= toBlock; from += CHUNK) queue.push([from, Math.min(from + CHUNK - 1, toBlock)]);
  const out = [];
  let calls = 0;
  while (queue.length) {
    if (calls >= budget) return { logs: out, truncated: true, calls };
    const [a, b] = queue.shift();
    calls++;
    try {
      const logs = await rpc('eth_getLogs', [{ address: token, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), topics }], { timeoutMs: 25000, urgent });
      for (const l of logs) out.push(l);
      if (onlyMints && out.length) break;
      if (out.length > 50000) return { logs: out, truncated: true, calls }; // memory guard: too busy to replay here
    } catch (e) {
      if (!OVER_CAP.test(e.message) || b - a < 1000) throw e;
      const mid = Math.floor((a + b) / 2);
      queue.unshift([a, mid], [mid + 1, b]); // keep ascending order
    }
    await sleepMs(250);
  }
  return { logs: out, truncated: false, calls };
}

function labelHolders(top, base, codes) {
  top.forEach((h, i) => {
    const c = codes[i]?.result || '0x';
    h.is_contract = c !== '0x' && !delegation7702(c);
    if (/^0x0{36}dead$/i.test(h.address) || /^0x0{40}$/i.test(h.address)) h.label = 'burn';
    else if (h.address.toLowerCase() === base.address.toLowerCase()) h.label = 'token_contract';
    else if (h.address.toLowerCase() === (base.owner || '').toLowerCase()) h.label = 'owner';
  });
}
const summarize = (top) => {
  const sumTop = (n) => top.slice(0, n).filter((h) => h.label !== 'burn').reduce((s, h) => s + (h.share || 0), 0);
  return { top1: sumTop(1), top3: sumTop(3), top10: sumTop(10) };
};
const shareOf = (v, supply) => (supply ? Number((v * 1_000_000n) / supply) / 10_000 : null);

/**
 * Top holders. Candidates come from an index (Blockscout with a key, else GoPlus), but every balance is
 * re-read with balanceOf() at OUR block, so the shares are on-chain facts. Small tokens without an index
 * entry are rebuilt from Transfer logs.
 */
export async function readHolders(base) {
  const supply = BigInt(base.token?.total_supply || 0);
  const blockHex = '0x' + base.block.toString(16);
  let cand = null, source = null, holderCount = null;
  const bs = await blockscoutHolders(chainId(), base.address);
  if (bs.holders?.length) { cand = bs.holders; source = 'blockscout+onchain'; }
  else {
    const gp = await goplusToken(chainId(), base.address);
    if (gp.holders?.length) { cand = gp.holders; source = 'goplus+onchain'; holderCount = gp.holder_count; }
  }
  if (cand) {
    const addrs = [...new Set(cand.map((c) => c.address && c.address.toLowerCase()).filter(Boolean))].map(checksum);
    const r = await batch([
      ...addrs.map((a) => ethCall(base.address, '0x70a08231' + pad32(a).slice(2), blockHex)),
      ...addrs.map((a) => ['eth_getCode', [a, blockHex]]),
    ]);
    const top = addrs.map((a, i) => {
      const v = ok(r[i]) ? wordToBigInt(r[i].result) : 0n;
      return { address: a, raw: v.toString(), share: shareOf(v, supply) };
    }).filter((h) => BigInt(h.raw) > 0n).sort((x, y) => (BigInt(y.raw) > BigInt(x.raw) ? 1 : -1)).slice(0, 10);
    labelHolders(top, base, top.map((h) => r[addrs.length + addrs.indexOf(h.address)]));
    return { source, complete: true, coverage: 'index_top_verified', holders_count: holderCount, top, ...summarize(top) };
  }
  const { logs, truncated, calls } = await transferLogs(base.address, base.block);
  if (truncated) return { source: 'logs', complete: false, reason: 'needs_indexer', transfers_seen: logs.length, log_calls: calls };
  const bal = new Map();
  const add = (k, v) => bal.set(k, (bal.get(k) || 0n) + v);
  for (const l of logs) {
    if (l.topics.length < 3 || !l.data || l.data === '0x') continue; // ERC-721 or odd
    const v = BigInt(l.data.slice(0, 66));
    add('0x' + l.topics[1].slice(26), -v);
    add('0x' + l.topics[2].slice(26), v);
  }
  bal.delete('0x' + '0'.repeat(40));
  const sorted = [...bal.entries()].filter(([, v]) => v > 0n).sort((x, y) => (y[1] > x[1] ? 1 : -1));
  const top = sorted.slice(0, 10).map(([addr, v]) => ({ address: checksum(addr), raw: v.toString(), share: shareOf(v, supply) }));
  labelHolders(top, base, await batch(top.map((h) => ['eth_getCode', [h.address, blockHex]])));
  return { source: 'logs', complete: true, coverage: 'full_history', transfers: logs.length, holders_count: sorted.length, top, ...summarize(top) };
}

/** Creator: Blockscout (key) → Sourcify deployment → first mint transaction → GoPlus creator (label only). */
export async function readDeployer(base) {
  const sf = await sourcify(chainId(), base.address);
  const bs = await blockscoutAddress(chainId(), base.address);
  if (bs.creator && bs.creation_tx) {
    const rc = await rpc('eth_getTransactionReceipt', [bs.creation_tx]).catch(() => null);
    return { source: 'blockscout', tx: bs.creation_tx, block: rc ? Number(BigInt(rc.blockNumber)) : null, deployer: checksum(bs.creator), via: rc?.to ? checksum(rc.to) : null, verified: sf };
  }
  if (sf.deployment?.deployer) {
    return { source: 'sourcify', tx: sf.deployment.tx, block: sf.deployment.block, deployer: checksum(sf.deployment.deployer), via: null, verified: sf };
  }
  const { logs, truncated } = await transferLogs(base.address, base.block, { onlyMints: true });
  if (logs.length) {
    logs.sort((x, y) => Number(BigInt(x.blockNumber) - BigInt(y.blockNumber)));
    const first = logs[0];
    const [tx, rc] = await batch([['eth_getTransactionByHash', [first.transactionHash]], ['eth_getTransactionReceipt', [first.transactionHash]]]);
    const t = tx.result, rcpt = rc.result;
    const created = rcpt?.contractAddress && rcpt.contractAddress.toLowerCase() === base.address.toLowerCase();
    return {
      source: 'first_mint', tx: first.transactionHash, block: Number(BigInt(first.blockNumber)),
      deployer: t ? checksum(t.from) : null,
      via: created ? null : t?.to ? checksum(t.to) : null, // factory / launchpad when not a direct deploy
      direct_deploy: !!created, verified: sf,
    };
  }
  const gp = await goplusToken(chainId(), base.address);
  if (gp.creator) return { source: 'goplus', tx: null, block: null, deployer: checksum(gp.creator), via: null, verified: sf, note: 'creator from index, creation tx not located' };
  return { source: null, tx: null, deployer: null, verified: sf, note: truncated ? 'scan_budget_exceeded' : 'no_mint_found' };
}
