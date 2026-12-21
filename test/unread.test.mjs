// A node that answers a batch with a non-execution error for one call ("not able to process your request",
// rate limit, missing state) did NOT read that call. The read must fail and be retried, never turn into
// "this function is not there" (that once dropped a stock token's implementation and every power).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let mode = 'refuse';
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d)).on('end', () => {
    const calls = JSON.parse(body);
    const out = (Array.isArray(calls) ? calls : [calls]).map((c, i) => {
      if (i === 1 && mode === 'refuse') return { jsonrpc: '2.0', id: c.id, error: { code: -32603, message: 'We are not able to process your request at this time.' } };
      if (i === 1 && mode === 'revert') return { jsonrpc: '2.0', id: c.id, error: { code: 3, message: 'execution reverted' } };
      if (i === 1 && mode === 'timeout') return { jsonrpc: '2.0', id: c.id, error: { code: -32000, message: 'execution aborted (timeout = 5s)' } };
      if (i === 1 && mode === 'drop') return null;
      return { jsonrpc: '2.0', id: c.id, result: '0x1' };
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (mode === 'single') return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32005, message: 'rate limited' } }));
    res.end(JSON.stringify(Array.isArray(calls) ? out.filter(Boolean) : out[0]));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.RPC_URL = `http://127.0.0.1:${srv.address().port}`;
process.env.RPC_FALLBACKS = '';
process.env.RPC_MIN_GAP_MS = '0';
const { session, batch } = await import('../lib/rpc.mjs');
const calls = [['eth_call', [{ to: '0x' + '1'.repeat(40), data: '0x5c60da1b' }, 'latest']], ['eth_call', [{ to: '0x' + '1'.repeat(40), data: '0x8da5cb5b' }, 'latest']]];

test('a refused call inside a batch fails the read (retryable)', async () => {
  mode = 'refuse';
  await assert.rejects(session().batch(calls), (e) => e.retryable === true);
  await assert.rejects(batch(calls), (e) => e.retryable === true);
});

test('a node timeout ("execution aborted") is not a revert', async () => {
  mode = 'timeout';
  await assert.rejects(session().batch(calls), (e) => e.retryable === true);
});

test('a batch answered with one error object, or with a call missing, fails the read', async () => {
  mode = 'single';
  await assert.rejects(session().batch(calls), (e) => e.retryable === true);
  mode = 'drop';
  await assert.rejects(session().batch(calls), (e) => e.retryable === true);
});

test('a revert inside a batch is an answer', async () => {
  mode = 'revert';
  const r = await session().batch(calls);
  assert.equal(r[0].result, '0x1');
  assert.match(r[1].error.message, /revert/);
  srv.close();
});
