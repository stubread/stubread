// Real fork test: anvil forks Robinhood Chain mainnet, we impersonate the REAL controllers and send
// real transactions. Each state change must change the fingerprint of the intent it affects.
// Run: npm run fork   (needs anvil: ANVIL_BIN or ~/.foundry/bin/anvil.exe)
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PORT = 8547;
const LOCAL = `http://127.0.0.1:${PORT}`;
process.env.RPC_URL = LOCAL;
process.env.RPC_FALLBACKS = ' ';
process.env.RPC_MIN_GAP_MS = '0';
process.env.OFFLINE_SOURCES = '1'; // no Sourcify: facts come only from the fork

const { readContract, readHolders } = await import('../lib/facts.mjs');
const { fingerprint } = await import('../lib/fingerprint.mjs');
const { selector, pad32, keccakText } = await import('../lib/hex.mjs');

const BIN = process.env.ANVIL_BIN || join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil');
if (!existsSync(BIN)) { console.error('anvil not found at', BIN); process.exit(2); }
const anvil = spawn(BIN, ['--fork-url', 'https://rpc.mainnet.chain.robinhood.com', '--port', String(PORT), '--chain-id', '4663',
  '--fork-retry-backoff', '1500', '--retries', '8', '--compute-units-per-second', '60', '--silent'], { stdio: 'ignore' });
const stop = () => { try { anvil.kill(); } catch {} };
process.on('exit', stop);

async function call(method, params = []) {
  const r = await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
for (let i = 0; i < 60; i++) { try { await call('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const forkBlock = Number(BigInt(await call('eth_blockNumber')));
console.log('anvil fork of 4663 at block', forkBlock);

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const addrArg = (a) => pad32(a).slice(2);
let sent = []; // every transaction a scenario sent, so anyone can replay it on their own fork
async function asOwner(from, to, data) {
  await call('anvil_impersonateAccount', [from]);
  await call('anvil_setBalance', [from, '0x56BC75E2D63100000']); // 100 ETH for gas
  const tx = await call('eth_sendTransaction', [{ from, to, data, gas: '0x7A1200' }]);
  let rc = null;
  for (let i = 0; i < 20 && !rc; i++) {
    rc = await call('eth_getTransactionReceipt', [tx]);
    if (!rc) { await call('evm_mine').catch(() => {}); await new Promise((r) => setTimeout(r, 300)); }
  }
  if (!rc) throw new Error('no receipt (tx not mined)');
  await call('anvil_stopImpersonatingAccount', [from]);
  if (rc.status !== '0x1') throw new Error(`tx reverted: ${to} ${data.slice(0, 10)}`);
  sent.push({ from, to, data, tx, block: Number(BigInt(rc.blockNumber)) });
  return tx;
}
const tryEach = async (fns) => { let last; for (const f of fns) { try { return await f(); } catch (e) { last = e; } } throw last; };

const T = {
  WETH: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', NVDA: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec',
  USDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', TIBBIR: '0x4db7374e966097be94c6680d49156d580f097bbf',
  CHUMP: '0x0e0d2c89a5a019fe1cf762e5e33187631dacc21b',
};
const NEW_OWNER = '0x000000000000000000000000000000000000bEEF';

const results = [];
async function scenario(name, address, intents, act, extra) {
  const t = Date.now();
  sent = [];
  try {
    const before = await readContract(address);
    if (extra) before.holders = await readHolders(before);
    const fpB = Object.fromEntries(intents.map((i) => [i, fingerprint(i, before)]));
    const note = await act(before);
    await call('evm_mine');
    const after = await readContract(address);
    if (extra) after.holders = await readHolders(after);
    const fpA = Object.fromEntries(intents.map((i) => [i, fingerprint(i, after)]));
    const changed = intents.every((i) => fpB[i] !== fpA[i]);
    results.push({ name, ok: changed, intents, before: fpB, after: fpA, note, calls: sent, ms: Date.now() - t });
    console.log(`${changed ? 'PASS' : 'FAIL'} ${name}  ${intents.map((i) => `${fpB[i]} → ${fpA[i]}`).join('  ')}  ${note || ''}`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`FAIL ${name}  ← ${e.message}`);
  }
}

// 1. WETH: real ProxyAdmin owner upgrades the transparent proxy to another implementation (USDG's).
await scenario('WETH: ProxyAdmin owner upgrades the proxy', T.WETH, ['contract_risk', 'renounce_status'], async (f) => {
  const usdg = await readContract(T.USDG);
  const impl = usdg.proxy.implementation;
  const admin = f.proxy.admin, owner = f.proxy.admin_owner;
  await tryEach([
    () => asOwner(owner, admin, selector('upgradeAndCall(address,address,bytes)') + addrArg(T.WETH) + addrArg(impl) + word(0x60) + word(0)),
    () => asOwner(owner, admin, selector('upgrade(address,address)') + addrArg(T.WETH) + addrArg(impl)),
  ]);
  return `admin ${admin} owner ${owner} → impl ${impl}`;
});

// 2. WETH: ProxyAdmin ownership moves to a new account (owner() of the token itself unchanged).
await scenario('WETH: ProxyAdmin ownership transferred', T.WETH, ['renounce_status'], async (f) => {
  await asOwner(f.proxy.admin_owner, f.proxy.admin, selector('transferOwnership(address)') + addrArg(NEW_OWNER));
  return `ProxyAdmin ${f.proxy.admin} → ${NEW_OWNER}`;
});

// 3. NVDA stock token: the account holding BEACON_UPGRADER_ROLE points the beacon at a new implementation.
await scenario('NVDA: beacon upgrader upgrades the beacon', T.NVDA, ['contract_risk', 'renounce_status'], async (f) => {
  const up = f.proxy.beacon_roles.members.find((m) => m.can_upgrade);
  const usdg = await readContract(T.USDG);
  await asOwner(up.address, f.proxy.beacon, selector('upgradeTo(address)') + addrArg(usdg.proxy.implementation));
  return `beacon ${f.proxy.beacon} upgraded by ${up.address} (${up.roles.join(',')})`;
});

// 4. NVDA: the beacon's DEFAULT_ADMIN grants BEACON_UPGRADER_ROLE to a new account → controller set changes.
await scenario('NVDA: beacon admin grants upgrader role to a new account', T.NVDA, ['renounce_status'], async (f) => {
  const admin = f.proxy.beacon_roles.members.find((m) => m.roles.includes('DEFAULT_ADMIN'));
  const role = keccakText('BEACON_UPGRADER_ROLE').slice(2);
  await asOwner(admin.address, f.proxy.beacon, selector('grantRole(bytes32,address)') + role + addrArg(NEW_OWNER));
  return `admin ${admin.address} granted BEACON_UPGRADER_ROLE to ${NEW_OWNER}`;
});

// 5. TIBBIR: renounce is disabled (checked), so the owner starts a 2-step transfer, then the new owner accepts.
await scenario('TIBBIR: owner starts 2-step transfer (pending owner appears)', T.TIBBIR, ['contract_risk', 'renounce_status'], async (f) => {
  if (!f.renounce_disabled) throw new Error('expected renounce_disabled');
  await asOwner(f.owner, T.TIBBIR, selector('transferOwnership(address)') + addrArg(NEW_OWNER));
  return `renounce_disabled=true; pending → ${NEW_OWNER}`;
});
await scenario('TIBBIR: new owner accepts', T.TIBBIR, ['contract_risk', 'renounce_status'], async () => {
  await asOwner(NEW_OWNER, T.TIBBIR, selector('acceptOwnership()'));
  return `owner → ${NEW_OWNER}`;
});

// 6. USDG (Paxos, AccessControlDefaultAdminRules): default admin begins an admin transfer.
await scenario('USDG: default admin begins admin transfer', T.USDG, ['contract_risk', 'renounce_status'], async (f) => {
  await asOwner(f.default_admin, T.USDG, selector('beginDefaultAdminTransfer(address)') + addrArg(NEW_OWNER));
  return `defaultAdmin ${f.default_admin} → pending ${NEW_OWNER}`;
});

// 7. CHUMP: the top holder moves half its balance to a fresh wallet (big transfer).
await scenario('CHUMP: top holder moves half its balance', T.CHUMP, ['holder_concentration'], async (f) => {
  const top = f.holders.top.find((h) => h.label !== 'burn' && !h.is_contract) || f.holders.top[0];
  const half = BigInt(top.raw) / 2n;
  await asOwner(top.address, T.CHUMP, selector('transfer(address,uint256)') + addrArg(NEW_OWNER) + word(half));
  return `${top.address} sent ${half} raw to ${NEW_OWNER} (was ${top.share}%)`;
}, true);

// 7. Control: nothing happens, only a new block → fingerprint must NOT change.
{
  const a = await readContract(T.CHUMP);
  await call('evm_mine'); await call('evm_mine');
  const b = await readContract(T.CHUMP);
  const same = fingerprint('contract_risk', a) === fingerprint('contract_risk', b) && fingerprint('renounce_status', a) === fingerprint('renounce_status', b);
  results.push({ name: 'Control: new blocks only → same fingerprint', ok: same });
  console.log(`${same ? 'PASS' : 'FAIL'} Control: new blocks only → same fingerprint`);
}

const pass = results.filter((r) => r.ok).length;
console.log(`\nfork test: ${pass}/${results.length} (fork block ${forkBlock})`);
writeFileSync('test/fork-results.json', JSON.stringify({ at: new Date().toISOString(), fork_block: forkBlock, pass, total: results.length, results }, null, 2));
stop();
process.exit(pass === results.length ? 0 : 1);
