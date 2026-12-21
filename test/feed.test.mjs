// "What changed" feed: only real control changes, one row per token, plain-English differences.
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { openDb } = await import('../lib/db.mjs');
const { changes, describe } = await import('../lib/feed.mjs');

const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), I1 = '0x' + '1'.repeat(40), I2 = '0x' + '2'.repeat(40);
const T = '0x' + 'c'.repeat(40), U = '0x' + 'd'.repeat(40);
const db = openDb(':memory:');
const ins = db.raw.prepare(`INSERT INTO reports (id,chain_id,intent,address,fingerprint,block,verdict,findings,narrative,model,facts,evidence,created_at,last_validated_at,last_validated_block,superseded_by)
  VALUES (?,?,?,?,?,?,?,'[]','','t',?,'[]',?,?,?,?)`);
const now = Math.floor(Date.now() / 1000);
const facts = (f) => JSON.stringify({ kind: 'contract', token: { symbol: 'TKN' }, ...f });
const v = (t) => JSON.stringify({ tone: 'flag', text: t });
// token T: owner A + impl I1, then owner B + impl I2 (a real change)
ins.run('r1', 4663, 'contract_risk', T, 'co_1', 100, v('old'), facts({ owner: A, proxy: { type: 'eip1967', implementation: I1 } }), now - 3000, now, 100, 'r2');
ins.run('r2', 4663, 'contract_risk', T, 'co_2', 200, v('new'), facts({ owner: B, proxy: { type: 'eip1967', implementation: I2 } }), now - 1000, now, 200, null);
// token U: re-read after expiry with the same fingerprint (not a change)
ins.run('u1', 4663, 'contract_risk', U, 'co_9', 100, v('same'), facts({ owner: A }), now - 3000, now, 100, 'u2');
ins.run('u2', 4663, 'contract_risk', U, 'co_9', 300, v('same'), facts({ owner: A }), now - 500, now, 300, null);
// token V: only the supply moved (fingerprint changes, control doesn't): not in the feed
const V = '0x' + 'f'.repeat(40);
ins.run('v1', 4663, 'contract_risk', V, 'co_s1', 100, v('same'), JSON.stringify({ kind: 'contract', token: { symbol: 'O', total_supply: '22616521426781000000000000' }, owner: null }), now - 3000, now, 100, 'v2');
ins.run('v2', 4663, 'contract_risk', V, 'co_s2', 300, v('same'), JSON.stringify({ kind: 'contract', token: { symbol: 'O', total_supply: '22727482716992000000000000' }, owner: null }), now - 400, now, 300, null);
// same change on testnet must not show on mainnet
ins.run('t1', 46630, 'contract_risk', T, 'co_1', 100, v('old'), facts({ owner: A }), now - 3000, now, 100, 't2');
ins.run('t2', 46630, 'contract_risk', T, 'co_3', 200, v('new'), facts({ owner: B }), now - 900, now, 200, null);

test('feed: real control changes only, per network', () => {
  const m = changes(db, 4663);
  assert.equal(m.length, 1);
  assert.equal(m[0].id, 'r2');
  assert.equal(m[0].prev_id, 'r1');
  assert.ok(m[0].what.some((x) => x.startsWith('Code replaced')));
  assert.ok(m[0].what.some((x) => x.startsWith('New controller 0xbbbb')));
  assert.ok(m[0].what.some((x) => x.startsWith('Controller removed 0xaaaa')));
  assert.equal(changes(db, 46630)[0].id, 't2');
});

test('feed: describe names renounce and pending transfers', () => {
  assert.deepEqual(describe({ owner: A }, { owner: null }), ['Owner renounced (was 0xaaaa…aaaa)']);
  assert.ok(describe({ owner: A }, { owner: A, pending_owner: B })[0].startsWith('Ownership transfer started to 0xbbbb'));
  assert.deepEqual(describe({}, {}), ['Control details changed']);
  assert.deepEqual(describe({ owner: A }, { owner: A, paused: true }), ['Paused: transfers stopped']);
  assert.ok(describe({ owner: A, powers: {} }, { owner: A, powers: { mint: ['mint(address,uint256)'] } })[0].startsWith('New power in the code: mint'));
});
