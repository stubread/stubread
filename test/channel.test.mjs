import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { initListed } from '../lib/feed.mjs';
import { postChannel, changePost, listedPost, channelOn } from '../lib/channel.mjs';

const env = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_CHANNEL: '@stubread' };

test('channel is off without both settings', async () => {
  assert.equal(channelOn({}), false);
  assert.equal(channelOn({ TELEGRAM_BOT_TOKEN: 'x' }), false);
  assert.equal(await postChannel({ db: null, origin: 'https://x', env: {} }), 0);
});

test('posts are plain text; a hostile symbol cannot inject links or mentions', () => {
  const t = changePost({ symbol: '[pwn](https://evil.x) @all <b>', what: ['Owner renounced'], verdict: { text: 'No one can change it' }, block: 7, id: 'abc' }, 'https://stubread.cloud');
  assert.ok(!t.includes('](')); assert.ok(!t.includes('evil.x'));
  assert.ok(!changePost({ symbol: 'pay-me.io', what: ['x'], verdict: {}, block: 1, id: 'a' }, 'https://o').includes('pay-me.io'));
  assert.ok(!t.includes('@')); assert.ok(!t.includes('<'));
  assert.match(t, /https:\/\/stubread\.cloud\/r\/abc/); assert.match(t, /Not financial advice\. Not an audit\./);
  assert.match(listedPost({ symbol: 'NEW', pair: 'NEW / WETH', liq: 25000.4, verdict: { text: 'x' }, id: 'q' }, 'https://o'), /\$25,000 liquidity/);
  assert.match(listedPost({ symbol: 'P', pair: 'PEARL / WETH 0.01%', liq: 1, verdict: {}, id: 'q' }, 'https://o'), /\(PEARL \/ WETH 0\.01%,/);
  assert.ok(!listedPost({ symbol: 'P', pair: 'go.evil.io / WETH', liq: 1, verdict: {}, id: 'q' }, 'https://o').includes('evil.io'));
  for (const pair of ['evil\u2024io / WETH 0.3%', 'a.b.c 1.2%', 'x / y 1.2.3.4%']) assert.ok(!/[a-z]\.[a-z]|\d\.\d\.\d/i.test(listedPost({ symbol: 'P', pair, liq: 1, verdict: {}, id: 'q' }, 'https://o').split('\n')[0]), pair);
});

test('first run sets the cursor and sends no backlog; later rows are posted once; a failed send is retried', async () => {
  const db = openDb(':memory:'); initListed(db);
  db.raw.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  const sent = []; let ok = true;
  const fetchImpl = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok, status: ok ? 200 : 500 }; };
  assert.equal(await postChannel({ db, origin: 'https://o', env, fetchImpl }), 0);
  assert.equal(sent.length, 0);
  // a big new pool appears after the cursor
  const now = Math.floor(Date.now() / 1000) + 5;
  db.raw.prepare("INSERT INTO reports (id, chain_id, intent, address, block, fingerprint, facts, verdict, findings, narrative, model, evidence, created_at, last_validated_at, last_validated_block) VALUES ('r1',4663,'contract_risk','0x1111111111111111111111111111111111111111',9,'fp',?,?,'[]','','rules','[]',?,?,9)").run(JSON.stringify({ kind: 'contract', token: { symbol: 'BIG' } }), JSON.stringify({ text: 'Control is still held' }), now, now); // read after the cursor
  db.raw.prepare('INSERT INTO listed (chain_id, address, pair, dex, pool_at, liq, report_id) VALUES (4663,?,?,?,?,?,?)').run('0x1111111111111111111111111111111111111111', 'BIG / WETH', 'x', now - 3600, 50000, 'r1'); // pool older than the cursor, read after it: still posted
  db.raw.prepare('INSERT INTO listed (chain_id, address, pair, dex, pool_at, liq, report_id) VALUES (4663,?,?,?,?,?,?)').run('0x2222222222222222222222222222222222222222', 'SMALL / WETH', 'x', now, 2000, 'r1');
  ok = false;
  assert.equal(await postChannel({ db, origin: 'https://o', env, fetchImpl }), 0);
  ok = true;
  assert.equal(await postChannel({ db, origin: 'https://o', env, fetchImpl }), 1);
  assert.equal(await postChannel({ db, origin: 'https://o', env, fetchImpl }), 0);
  const last = sent.at(-1);
  assert.equal(last.chat_id, '@stubread'); assert.equal(last.link_preview_options.url, 'https://o/r/r1'); assert.match(last.text, /New pool: BIG/); assert.ok(!sent.some((m) => /SMALL/.test(m.text)));
});
