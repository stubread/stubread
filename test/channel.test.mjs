import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { initListed, changes } from '../lib/feed.mjs';
import { postChannel, changePost, powersPost, sameSymbolPost, digestPost, channelOn } from '../lib/channel.mjs';

const env = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_CHANNEL: '@stubread' };
const O = 'https://stubread.cloud';

function setup() {
  const db = openDb(':memory:'); initListed(db);
  db.raw.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  const ins = db.raw.prepare(`INSERT INTO reports (id, chain_id, intent, address, block, fingerprint, facts, verdict, findings, narrative, model, evidence, created_at, last_validated_at, last_validated_block, superseded_by)
    VALUES (?,4663,'contract_risk',?,?,?,?,?,?,'','rules','[]',?,?,?,?)`);
  const report = (id, addr, block, fp, facts, verdict, findings, at, next = null) => ins.run(id, addr, block, fp, JSON.stringify({ kind: 'contract', ...facts }), JSON.stringify(verdict), JSON.stringify(findings), at, at, block, next);
  const pool = (addr, pair, liq, id, at) => db.raw.prepare('INSERT INTO listed (chain_id, address, pair, dex, pool_at, liq, report_id) VALUES (4663,?,?,?,?,?,?)').run(addr, pair, 'x', at, liq, id);
  const sent = []; let status = 200;
  const fetchImpl = async (url, o) => { const b = JSON.parse(o.body); if (status === 200) sent.push(b); return { ok: status === 200, status }; };
  const run = (now, extra = {}) => postChannel({ db, origin: O, env, fetchImpl, now, pauseMs: 0, ...extra });
  return { db, report, pool, sent, fetchImpl, run, setStatus: (s) => { status = s; } };
}
const addr = (c) => '0x' + c.repeat(40);
const NOW = Math.floor(Date.now() / 1000) - 8 * 3600; // inside the feed's day windows
const flag = (t) => ({ tone: 'flag', text: t }), clear = { tone: 'clear', text: 'No privileged powers found in standard checks' };

test('channel is off without both settings', async () => {
  assert.equal(channelOn({}), false);
  assert.equal(channelOn({ TELEGRAM_BOT_TOKEN: 'x' }), false);
  assert.equal(await postChannel({ db: null, origin: 'https://x', env: {} }), 0);
});

test('posts are plain text; a hostile symbol or pool name cannot inject links or mentions', () => {
  const c = { symbol: '[pwn](https://evil.x) @all <b>', what: ['Owner renounced (was 0xaaaa…aaaa)'], verdict: { text: 'x' }, prev_verdict: { text: 'y' }, block: 7, id: 'abc', address: addr('a') };
  const t = changePost(c, O);
  assert.ok(!t.includes('](')); assert.ok(!t.includes('evil.x')); assert.ok(!t.includes('@')); assert.ok(!t.includes('<'));
  assert.match(t, /https:\/\/stubread\.cloud\/r\/abc/); assert.match(t, /Not financial advice\. Not an audit\./);
  const l = { symbol: 'pay-me.io', pair: 'go.evil.io / WETH 0.3%', liq: 25000.4, verdict: flag('1 privileged power found'), flags: ['A privileged account can create new supply (mint).'], who: [{ role: 'owner()', who: addr('b') }], id: 'q', address: addr('c'), block: 5 };
  for (const s of [powersPost(l, O), sameSymbolPost(l, { address: addr('d'), at: 0 }, O, 3600), digestPost([l], 6, O)]) {
    assert.ok(!s.includes('pay-me.io') && !s.includes('evil.io'), s);
    assert.match(s, /\$25,000/);
  }
  for (const pair of ['evil\u2024io / WETH 0.3%', 'a.b.c 1.2%', 'x / y 1.2.3.4%']) assert.ok(!/[a-z]\.[a-z]|\d\.\d\.\d/i.test(powersPost({ ...l, pair }, O).split('\n')[1]), pair);
  assert.match(powersPost(l, O), /0xbbbb…bbbb owner/);
});

test('first run sends no backlog; a control change is posted only when a second read agrees', async () => {
  const { report, run, sent } = setup();
  const t0 = NOW;
  assert.equal(await run(t0), 0); // cursors set
  const T = addr('1'), U = addr('2');
  // T: owner A -> owner B (real); U: owner A -> owner B, but the second read sees A again (a misread)
  report('t1', T, 10, 'f1', { token: { symbol: 'REAL' }, owner: addr('a') }, flag('1 privileged power found'), [], t0 - 100, 't2');
  report('t2', T, 20, 'f2', { token: { symbol: 'REAL' }, owner: addr('b') }, flag('1 privileged power found'), [], t0 + 10);
  report('u1', U, 10, 'g1', { token: { symbol: 'BLIP' }, owner: addr('a') }, flag('1 privileged power found'), [], t0 - 100, 'u2');
  report('u2', U, 20, 'g2', { token: { symbol: 'BLIP' }, owner: addr('b') }, flag('1 privileged power found'), [], t0 + 20);
  const seen = { [T]: { owner: addr('b') }, [U]: { owner: addr('a') } };
  const confirm = async (c) => ({ facts: { kind: 'contract', token: { symbol: c.symbol }, ...seen[c.address] }, block: 25 });
  assert.equal(await run(t0 + 30, { confirm }), 0, 'too fresh to confirm');
  assert.equal(await run(t0 + 200, { confirm }), 1);
  assert.match(sent[0].text, /^🔁 Control changed: REAL/);
  assert.match(sent[0].text, /confirmed by a second read/);
  assert.ok(!sent.some((m) => /BLIP/.test(m.text)), 'a change that did not hold is not posted');
  assert.equal(await run(t0 + 500, { confirm }), 0, 'posted once');
});

test('an unreadable chain or a lagging node delays the post instead of deciding', async () => {
  const { report, run, sent } = setup();
  const t0 = NOW; await run(t0);
  const T = addr('3');
  report('a1', T, 10, 'f1', { token: { symbol: 'LATE' }, owner: addr('a') }, flag('x'), [], t0 - 100, 'a2');
  report('a2', T, 20, 'f2', { token: { symbol: 'LATE' }, owner: addr('b') }, flag('x'), [], t0 + 10);
  const facts = { kind: 'contract', token: { symbol: 'LATE' }, owner: addr('b') };
  assert.equal(await run(t0 + 200, { confirm: async () => { throw new Error('chain_busy'); } }), 0);
  assert.equal(await run(t0 + 300, { confirm: async () => ({ facts, block: 15 }) }), 0, 'older block than the change: not a confirmation');
  assert.equal(await run(t0 + 400, { confirm: async () => ({ facts, block: 30 }) }), 1);
  assert.match(sent[0].text, /LATE/);
});

test('new pools: powers and copied symbols get a post, quiet ones wait for one digest', async () => {
  const { report, pool, run, sent } = setup();
  const t0 = NOW; await run(t0);
  // an older token already known as MIRIN
  report('old', addr('4'), 5, 'o', { token: { symbol: 'MIRIN' } }, clear, [], t0 - 86400);
  report('p1', addr('5'), 30, 'p1', { token: { symbol: 'MINTY' }, owner: addr('e') }, flag('1 privileged power found'), [{ level: 'flag', text: 'A privileged account can create new supply (mint).' }], t0 + 10);
  report('p2', addr('6'), 30, 'p2', { token: { symbol: 'Mirin' } }, clear, [], t0 + 11);
  report('p3', addr('7'), 30, 'p3', { token: { symbol: 'QUIET' } }, clear, [], t0 + 12);
  report('p4', addr('8'), 30, 'p4', { token: { symbol: 'CALM' } }, clear, [], t0 + 13);
  report('p5', addr('9'), 30, 'p5', { token: { symbol: 'TINY' } }, flag('1 privileged power found'), [{ level: 'flag', text: 'x' }], t0 + 14);
  pool(addr('5'), 'MINTY / WETH', 50_000, 'p1', t0); pool(addr('6'), 'Mirin / WETH', 31_000, 'p2', t0);
  pool(addr('7'), 'QUIET / WETH', 90_000, 'p3', t0); pool(addr('8'), 'CALM / WETH', 20_000, 'p4', t0);
  pool(addr('9'), 'TINY / WETH', 2_000, 'p5', t0); // under the channel's liquidity bar: never posted
  assert.equal(await run(t0 + 60), 2);
  assert.match(sent[0].text, /^🆕 New pool, control still held: MINTY/);
  assert.match(sent[0].text, /create new supply/);
  assert.match(sent[1].text, /^🪞 Same symbol, different token: Mirin/);
  assert.match(sent[1].text, /Already seen: 0x4444…4444/);
  assert.equal(await run(t0 + 3600), 0, 'digest not due yet');
  assert.equal(await run(t0 + 6 * 3600 + 5), 1);
  const d = sent.at(-1).text;
  assert.match(d, /^📋 New pools, last 6 h: 2 read/);
  assert.match(d, /QUIET \$90,000 · CALM \$20,000/);
  assert.ok(!/MINTY|Mirin|TINY/.test(d));
  assert.equal(sent.at(-1).link_preview_options.url, 'https://stubread.cloud/#changes');
});

test('hourly budget holds a burst; a 400 is dropped, a 429 is retried', async () => {
  const { report, pool, run, sent, setStatus } = setup();
  const t0 = NOW; await run(t0);
  for (let i = 0; i < 12; i++) {
    const a = '0x' + (i + 10).toString(16).padStart(2, '0').repeat(20);
    report('k' + i, a, 30, 'k' + i, { token: { symbol: 'PW' + i }, owner: addr('e') }, flag('1 privileged power found'), [{ level: 'flag', text: 'x' }], t0 + 10 + i);
    pool(a, `PW${i} / WETH`, 40_000, 'k' + i, t0);
  }
  setStatus(429);
  assert.equal(await run(t0 + 60), 0);
  setStatus(400);
  assert.equal(await run(t0 + 70), 0, 'a refused text is skipped, the queue moves on');
  setStatus(200);
  const n1 = await run(t0 + 80);
  assert.ok(n1 <= 6, 'at most 6 per run');
  const n2 = await run(t0 + 90);
  assert.ok(n1 + n2 <= 8, 'at most 8 per hour');
  assert.ok(!sent.some((m) => /PW0\b/.test(m.text)), 'the 400 one is not retried');
});

test('feed hides an A -> B -> A blip', () => {
  const { db, report } = setup();
  const now = Math.floor(Date.now() / 1000), T = addr('c');
  report('b1', T, 10, 'x1', { token: { symbol: 'FLIP' }, owner: addr('a') }, flag('a'), [], now - 5000, 'b2');
  report('b2', T, 20, 'x2', { token: { symbol: 'FLIP' }, owner: addr('b') }, flag('b'), [], now - 4000, 'b3');
  report('b3', T, 30, 'x3', { token: { symbol: 'FLIP' }, owner: addr('a') }, flag('a'), [], now - 3000);
  assert.equal(changes(db, 4663).length, 0);
});
