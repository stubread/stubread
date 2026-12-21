// "Fork" scenarios on an in-process fake chain: every state change that matters MUST change the
// fingerprint of the relevant intent; noise MUST NOT. (A real anvil fork test is in test/README.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTransport } from '../lib/rpc.mjs';
import { readContract, SLOTS } from '../lib/facts.mjs';
import { fingerprint } from '../lib/fingerprint.mjs';
import { selector } from '../lib/hex.mjs';

const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const TOKEN = '0x1111111111111111111111111111111111111111';
const IMPL1 = '0x2222222222222222222222222222222222222222';
const IMPL2 = '0x3333333333333333333333333333333333333333';
const PADMIN = '0x4444444444444444444444444444444444444444';
const OWNER = '0x5555555555555555555555555555555555555555';
const OWNER2 = '0x6666666666666666666666666666666666666666';
const BEACON = '0x7777777777777777777777777777777777777777';
const PROXY_CODE = '0x6080604052' + '00'.repeat(40);
const push4 = (sig) => '63' + selector(sig).slice(2);
const IMPL1_CODE = '0x6080' + push4('transferOwnership(address)') + push4('totalSupply()') + '00';
const IMPL2_CODE = '0x6080' + push4('transferOwnership(address)') + push4('mint(address,uint256)') + '00'; // upgrade adds mint

function chain(init) {
  const st = structuredClone(init);
  const handle = ({ id, method, params }) => {
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    const rev = () => ({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted' } });
    switch (method) {
      case 'eth_blockNumber': return ok('0x' + st.block.toString(16));
      case 'eth_getCode': return ok(st.code[params[0].toLowerCase()] || '0x');
      case 'eth_getStorageAt': return ok(st.slots[params[0].toLowerCase()]?.[params[1]] || word(0));
      case 'eth_getBalance': return ok('0x0');
      case 'eth_getTransactionCount': return ok('0x0');
      case 'eth_call': {
        const fn = st.calls[params[0].to.toLowerCase()]?.[params[0].data.slice(0, 10)];
        return fn === undefined ? rev() : ok(fn);
      }
      default: return rev();
    }
  };
  return { st, transport: async (p) => (Array.isArray(p) ? p.map(handle) : handle(p)) };
}

const base = () => ({
  block: 1000,
  code: { [TOKEN]: PROXY_CODE, [IMPL1]: IMPL1_CODE, [IMPL2]: IMPL2_CODE, [PADMIN]: '0x60806040' },
  slots: { [TOKEN]: { [SLOTS.impl]: pad(IMPL1), [SLOTS.admin]: pad(PADMIN) } },
  calls: {
    [TOKEN]: { [selector('owner()')]: pad(OWNER), [selector('totalSupply()')]: word(10n ** 27n), [selector('decimals()')]: word(18) },
    [PADMIN]: { [selector('owner()')]: pad(OWNER) },
  },
});

async function fps(init, mutate) {
  const c = chain(init);
  setTransport(c.transport);
  const before = await readContract(TOKEN);
  mutate?.(c.st);
  c.st.block += 10;
  const after = await readContract(TOKEN);
  setTransport(null);
  const f = (i, x) => fingerprint(i, x);
  return { before, after, risk: [f('contract_risk', before), f('contract_risk', after)], ren: [f('renounce_status', before), f('renounce_status', after)] };
}

test('baseline: transparent proxy is detected with admin owner', async () => {
  const { before } = await fps(base());
  assert.equal(before.proxy.type, 'transparent');
  assert.equal(before.proxy.admin_owner.toLowerCase(), OWNER);
});

test('transfer owner → contract_risk and renounce fingerprints change', async () => {
  const r = await fps(base(), (s) => { s.calls[TOKEN][selector('owner()')] = pad(OWNER2); });
  assert.notEqual(r.risk[0], r.risk[1]); assert.notEqual(r.ren[0], r.ren[1]);
});

test('upgrade proxy to a new implementation → fingerprints change and mint appears', async () => {
  const r = await fps(base(), (s) => { s.slots[TOKEN][SLOTS.impl] = pad(IMPL2); });
  assert.notEqual(r.risk[0], r.risk[1]); assert.notEqual(r.ren[0], r.ren[1]);
  assert.ok(!r.before.powers.mint); assert.ok(r.after.powers.mint);
});

test('same implementation address, new code behind it (redeploy/CREATE2) → fingerprint changes', async () => {
  const r = await fps(base(), (s) => { s.code[IMPL1] = IMPL2_CODE; });
  assert.notEqual(r.risk[0], r.risk[1]);
});

test('ProxyAdmin ownership moves → renounce fingerprint changes', async () => {
  const r = await fps(base(), (s) => { s.calls[PADMIN][selector('owner()')] = pad(OWNER2); });
  assert.notEqual(r.ren[0], r.ren[1]);
});

test('renounce owner() while proxy admin stays → fingerprint changes, upgrade path still visible', async () => {
  const r = await fps(base(), (s) => { s.calls[TOKEN][selector('owner()')] = word(0); });
  assert.notEqual(r.ren[0], r.ren[1]);
  assert.equal(r.after.proxy.type, 'transparent');
});

test('beacon proxy: beacon points to a new implementation → fingerprint changes', async () => {
  const init = base();
  delete init.slots[TOKEN][SLOTS.impl]; delete init.slots[TOKEN][SLOTS.admin];
  init.slots[TOKEN][SLOTS.beacon] = pad(BEACON);
  init.code[BEACON] = '0x6080';
  init.calls[BEACON] = { [selector('implementation()')]: pad(IMPL1), [selector('owner()')]: pad(OWNER) };
  const r = await fps(init, (s) => { s.calls[BEACON][selector('implementation()')] = pad(IMPL2); });
  assert.equal(r.before.proxy.type, 'beacon');
  assert.notEqual(r.risk[0], r.risk[1]); assert.notEqual(r.ren[0], r.ren[1]);
});

test('noise: +0.01% supply and a new block do NOT change the fingerprint', async () => {
  const r = await fps(base(), (s) => { s.calls[TOKEN][selector('totalSupply()')] = word(10n ** 27n + 10n ** 23n); });
  assert.equal(r.risk[0], r.risk[1]); assert.equal(r.ren[0], r.ren[1]);
});

test('material mint (+5% supply) DOES change the contract fingerprint', async () => {
  const r = await fps(base(), (s) => { s.calls[TOKEN][selector('totalSupply()')] = word((10n ** 27n * 105n) / 100n); });
  assert.notEqual(r.risk[0], r.risk[1]);
});

test('load: 200 concurrent asks for the same address on an empty cache → ONE chain read', async () => {
  const { useDb, ask } = await import('../lib/engine.mjs');
  const { openDb } = await import('../lib/db.mjs');
  useDb(openDb(':memory:'));
  const c = chain(base());
  let reads = 0;
  setTransport(async (p) => { if (!Array.isArray(p) && p.method === 'eth_blockNumber') reads++; await new Promise((r) => setTimeout(r, 30)); return c.transport(p); });
  process.env.OFFLINE_SOURCES = '1';
  const rs = await Promise.all(Array.from({ length: 200 }, () => ask({ intent: 'renounce_status', address: TOKEN })));
  setTransport(null);
  assert.equal(reads, 1);
  assert.equal(new Set(rs.map((r) => r.id)).size, 1);
  assert.equal(rs.filter((r) => r.joined).length, 199);
});

test('a lagging node (older block, old state) never supersedes a newer receipt', async () => {
  const { useDb, ask, store } = await import('../lib/engine.mjs');
  const { openDb } = await import('../lib/db.mjs');
  useDb(openDb(':memory:'));
  process.env.OFFLINE_SOURCES = '1';
  const now = chain({ ...base(), block: 2000 });
  now.st.calls[TOKEN][selector('owner()')] = pad(OWNER2); // the owner moved at block 2000
  setTransport(now.transport);
  const fresh = await ask({ intent: 'renounce_status', address: TOKEN });
  // age the receipt past the freshness window so the next ask really reads the chain
  store().raw.prepare('UPDATE reports SET last_validated_at = last_validated_at - 3600').run();
  setTransport(chain({ ...base(), block: 1990 }).transport); // a node 10 blocks behind, still showing the old owner
  const lag = await ask({ intent: 'renounce_status', address: TOKEN });
  setTransport(null);
  assert.equal(lag.id, fresh.id, 'the newer receipt is served');
  assert.equal(lag.block, 2000);
  assert.equal(store().raw.prepare('SELECT COUNT(*) n FROM reports').get().n, 1, 'nothing older was saved');
});
