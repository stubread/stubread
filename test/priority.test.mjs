// Visitor reads must not wait behind background work (change feed, wallet guard): background takes at most
// 2 of the 4 RPC slots and every freed slot goes to a waiting visitor first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let live = 0, peakBg = 0;
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d)).on('end', () => {
    const p = JSON.parse(body); const bg = p.params?.[0] === 'bg';
    if (bg) { live++; peakBg = Math.max(peakBg, live); }
    setTimeout(() => { if (bg) live--; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: p.id, result: '0x1' })); }, 120);
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.RPC_URL = `http://127.0.0.1:${srv.address().port}`;
process.env.RPC_FALLBACKS = '';
process.env.RPC_MIN_GAP_MS = '0';
const { rpc, inBackground } = await import('../lib/rpc.mjs');

test('a visitor read overtakes a queue of background reads', async () => {
  const t0 = Date.now();
  const bg = Array.from({ length: 12 }, () => inBackground(() => rpc('eth_x', ['bg'])).then(() => Date.now() - t0));
  await new Promise((r) => setTimeout(r, 30));
  const visitor = await rpc('eth_x', ['fg']).then(() => Date.now() - t0);
  const bgDone = await Promise.all(bg);
  assert.ok(peakBg <= 2, `background used ${peakBg} slots at once`);
  assert.ok(visitor < 300, `visitor waited ${visitor} ms`);
  assert.ok(bgDone.filter((t) => t > visitor).length >= 8, 'most background reads finish after the visitor');
  srv.close();
});
