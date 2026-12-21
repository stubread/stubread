// roleMembers(): a read pinned to an OLDER block than the role cache (a fallback node a few blocks behind)
// must answer the exact membership at ITS block without any eth_getLogs (a cooling official RPC would stall it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTransport } from '../lib/rpc.mjs';
import { roleMembers } from '../lib/facts.mjs';
import { keccakText } from '../lib/hex.mjs';

const BEACON = '0x' + 'b'.repeat(40);
const ADMIN = '0x' + '1'.repeat(40);
const NEW = '0x' + '2'.repeat(40);
const GONE = '0x' + '3'.repeat(40);
const GRANTED = keccakText('RoleGranted(bytes32,address,address)');
const REVOKED = keccakText('RoleRevoked(bytes32,address,address)');
const UPGRADER = keccakText('BEACON_UPGRADER_ROLE');
const HAS_ROLE = '0x91d14854';
const word = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const log = (topic, acct, at) => ({ address: BEACON, topics: [topic, UPGRADER, word(acct), word(ADMIN)], blockNumber: '0x' + at.toString(16), logIndex: '0x0' });

let calls = [];
const busy = new Set(); // contracts whose log ranges are 'too busy' (forces splits until the budget runs out)
const logs = [log(GRANTED, ADMIN, 100), log(GRANTED, GONE, 200)];
// hasRole(role, acct) at block B = last grant/revoke at or before B
const holds = (acct, at) => { let v = false; for (const l of logs) if (l.topics[2] === word(acct) && parseInt(l.blockNumber, 16) <= at) v = l.topics[0] === GRANTED; return v; };
setTransport((payload) => {
  const one = (p) => {
    if (p.method === 'eth_getLogs') {
      const f = p.params[0], a = parseInt(f.fromBlock, 16), b = parseInt(f.toBlock, 16);
      calls.push(`logs ${a}-${b}`);
      if (busy.has(f.address.toLowerCase()) && b - a >= 1000) return { id: p.id, error: { code: -32005, message: 'query exceeds limit of 10000 results' } };
      return { id: p.id, result: logs.filter((l) => l.topics[0] === f.topics[0] && parseInt(l.blockNumber, 16) >= a && parseInt(l.blockNumber, 16) <= b) };
    }
    calls.push(p.method);
    if (p.method === 'eth_call' && p.params[0].data.startsWith(HAS_ROLE)) {
      const acct = '0x' + p.params[0].data.slice(-40);
      return { id: p.id, result: '0x' + '0'.repeat(63) + (holds(acct, parseInt(p.params[1], 16)) ? '1' : '0') };
    }
    return { id: p.id, result: '0x' };
  };
  return Array.isArray(payload) ? payload.map(one) : one(payload);
});
const addrs = (r) => r.members.map((m) => m.address.toLowerCase()).sort();

test('older block: exact membership from hasRole at that block, no log queries', async () => {
  logs.push(log(REVOKED, GONE, 19_999_995)); // revoked AFTER the lagging block: still held there
  logs.push(log(GRANTED, NEW, 19_999_996));  // granted AFTER the lagging block: not held there
  const head = await roleMembers(BEACON, 20_000_000);
  assert.deepEqual(addrs(head), [ADMIN.toLowerCase(), NEW.toLowerCase()]);
  calls = [];
  const lag = await roleMembers(BEACON, 19_999_990);
  assert.equal(lag.complete, true);
  assert.deepEqual(addrs(lag), [ADMIN.toLowerCase(), GONE.toLowerCase()]);
  assert.equal(calls.filter((c) => c.startsWith('logs')).length, 0);
});

test('newer block: only the short catch-up range is scanned', async () => {
  calls = [];
  await roleMembers(BEACON, 20_000_050);
  assert.deepEqual(calls.filter((c) => c.startsWith('logs')), ['logs 20000001-20000050', 'logs 20000001-20000050']);
});

test('parallel cold reads of one contract replay the logs once', async () => {
  const B2 = '0x' + 'c'.repeat(40);
  logs.push({ ...log(GRANTED, ADMIN, 300), address: B2 });
  calls = [];
  await Promise.all([roleMembers(B2, 30_000_000), roleMembers(B2, 30_000_000), roleMembers(B2, 30_000_000)]);
  const full = calls.filter((c) => c.startsWith('logs 0-'));
  assert.equal(full.length, 2, 'one RoleGranted + one RoleRevoked replay, not three of each');
});

test('a saved role map turns a restart into a short catch-up', async () => {
  const { setRolePersistence } = await import('../lib/facts.mjs');
  const saved = new Map();
  setRolePersistence({ load: (k) => saved.get(k) || null, save: (k, o) => saved.set(k, JSON.parse(JSON.stringify(o))) });
  const B3 = '0x' + 'd'.repeat(40);
  await roleMembers(B3, 40_000_000);
  assert.equal(saved.size, 1);
  // "restart": a fresh module instance has an empty in-memory cache but the same store
  const fresh = await import('../lib/facts.mjs?restart');
  fresh.setRolePersistence({ load: (k) => saved.get(k) || null, save: (k, o) => saved.set(k, o) });
  calls = [];
  await fresh.roleMembers(B3, 40_000_100);
  assert.deepEqual(calls.filter((c) => c.startsWith('logs')), ['logs 40000001-40000100', 'logs 40000001-40000100']);
  setRolePersistence(null);
});

test('a warm role map that cannot catch up fails the read instead of answering "incomplete"', async () => {
  const B4 = '0x' + 'e'.repeat(40);
  logs.push({ ...log(GRANTED, ADMIN, 300), address: B4 });
  const first = await roleMembers(B4, 50_000_000);
  assert.equal(first.complete, true);
  busy.add(B4);
  await assert.rejects(roleMembers(B4, 60_000_000), (e) => e.retryable === true);
  busy.delete(B4);
});

test('a contract with too many grants is reported, never stored', async () => {
  const { setRolePersistence } = await import('../lib/facts.mjs');
  const saved = new Map();
  setRolePersistence({ load: (k) => saved.get(k) || null, save: (k, o) => saved.set(k, o), drop: (k) => saved.delete(k) });
  const B5 = '0x' + 'f'.repeat(40);
  for (let i = 0; i < 301; i++) logs.push({ ...log(GRANTED, '0x' + (i + 1).toString(16).padStart(40, '0'), 400 + i), address: B5 });
  const r = await roleMembers(B5, 70_000_000);
  assert.equal(r.complete, false);
  assert.equal(r.reason, 'too_many_role_grants');
  assert.equal(saved.size, 0);
  setRolePersistence(null);
});
