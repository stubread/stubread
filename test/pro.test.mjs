// Stubread Pro: sign-in signatures, payment verification against a fake chain, guard alerts, hook allowlist.
process.env.PAY_TO_MAINNET = '0x1111111111111111111111111111111111111111';
process.env.PAY_TO_TESTNET = '0x2222222222222222222222222222222222222222';
process.env.PRO_ACCEPT_TESTNET = '1';
process.env.PRO_CONFIRMATIONS = '2';
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { secp256k1 } = await import('@noble/curves/secp256k1');
const { keccak_256 } = await import('@noble/hashes/sha3');
const { openDb } = await import('../lib/db.mjs');
const { setTransport } = await import('../lib/rpc.mjs');
const { checksum, bytesToHex } = await import('../lib/hex.mjs');
const pro = await import('../lib/pro.mjs');

const store = openDb(':memory:');
pro.initPro(store);

function wallet() {
  const priv = secp256k1.utils.randomPrivateKey();
  const pub = secp256k1.getPublicKey(priv, false);
  const address = checksum('0x' + bytesToHex(keccak_256(pub.slice(1))).slice(-40));
  const sign = (message) => {
    const msg = new TextEncoder().encode(message);
    const hash = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msg.length}`), ...msg]));
    const s = secp256k1.sign(hash, priv);
    return bytesToHex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
  };
  return { address, sign };
}

test('sign-in: right signer gets a session, nonce is single-use, wrong signer is refused', () => {
  const w = wallet(), other = wallet();
  const { message, nonce } = pro.signInMessage(w.address, 'https://stubread.test');
  assert.match(message, /cannot move any funds/);
  const ok = pro.verifySignIn(nonce, w.sign(message), 'https://stubread.test');
  assert.equal(ok.address, w.address);
  assert.equal(pro.sessionFrom('a=b; sr_s=' + ok.token), w.address);
  assert.equal(pro.sessionFrom('sr_s=' + ok.token.slice(0, -2) + 'xx'), null, 'tampered token');
  assert.equal(pro.verifySignIn(nonce, w.sign(message), 'https://stubread.test').error, 'expired', 'nonce reused');
  const m2 = pro.signInMessage(w.address, 'https://stubread.test');
  assert.equal(pro.verifySignIn(m2.nonce, other.sign(m2.message), 'https://stubread.test').error, 'bad_signature');
});

// fake chain: one tx table, head block 100
const txs = new Map();
setTransport((p) => {
  const one = (q) => {
    const [h] = q.params || [];
    if (q.method === 'eth_blockNumber') return { id: q.id, result: '0x64' };
    const t = txs.get(h);
    if (q.method === 'eth_getTransactionByHash') return { id: q.id, result: t ? { from: t.from, to: t.to, value: '0x' + t.value.toString(16) } : null };
    if (q.method === 'eth_getTransactionReceipt') return { id: q.id, result: t ? { status: t.status || '0x1', blockNumber: '0x' + t.block.toString(16) } : null };
    // block timestamps: block 1 is two days old (an old, unrelated transfer), every other block is now
    if (q.method === 'eth_getBlockByNumber') return { id: q.id, result: { timestamp: '0x' + (Math.floor(Date.now() / 1000) - (h === '0x1' ? 2 * 86400 : 0)).toString(16) } };
    return { id: q.id, error: { message: 'no' } };
  };
  return Array.isArray(p) ? p.map(one) : one(p);
});
const H = (n) => '0x' + String(n).padStart(64, '0');

test('payment: verified from chain, once per tx, sender and recipient must match', async () => {
  const w = wallet(), price = pro.PLAN.price.mainnet;
  txs.set(H(1), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price, block: 90 });
  txs.set(H(2), { from: wallet().address, to: process.env.PAY_TO_MAINNET, value: price, block: 90 });
  txs.set(H(3), { from: w.address, to: '0x3333333333333333333333333333333333333333', value: price, block: 90 });
  txs.set(H(4), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price / 2n, block: 90 });
  txs.set(H(5), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price, block: 100 });
  txs.set(H(6), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price * 3n, block: 80, status: '0x0' });
  assert.equal((await pro.claimPayment(w.address, H(2), 'mainnet')).error, 'wrong_sender');
  assert.equal((await pro.claimPayment(w.address, H(3), 'mainnet')).error, 'wrong_recipient');
  assert.equal((await pro.claimPayment(w.address, H(4), 'mainnet')).error, 'too_little');
  assert.equal((await pro.claimPayment(w.address, H(5), 'mainnet')).error, 'not_confirmed');
  assert.equal((await pro.claimPayment(w.address, H(6), 'mainnet')).error, 'tx_failed');
  assert.equal((await pro.claimPayment(w.address, H(9), 'mainnet')).error, 'not_found_yet');
  // an old transfer to the same address (block 1 is two days old) does not buy Pro
  txs.set(H(10), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price, block: 1 });
  assert.equal((await pro.claimPayment(w.address, H(10), 'mainnet')).error, 'tx_too_old');
  assert.equal(pro.isPro(w.address), false);
  const ok = await pro.claimPayment(w.address, H(1), 'mainnet');
  assert.equal(ok.days, 30);
  assert.equal(pro.isPro(w.address), true);
  assert.equal((await pro.claimPayment(w.address, H(1), 'mainnet')).error, 'already_claimed');
  // a second month stacks on top of the first
  txs.set(H(7), { from: w.address, to: process.env.PAY_TO_MAINNET, value: price * 2n, block: 95 });
  const more = await pro.claimPayment(w.address, H(7), 'mainnet');
  assert.equal(more.days, 60);
  assert.ok(more.until - ok.until >= 60 * 86400 - 2);
});

test('hooks: only known chat webhooks are accepted', () => {
  const w = wallet();
  txs.set(H(8), { from: w.address, to: process.env.PAY_TO_TESTNET, value: pro.PLAN.price.testnet, block: 90 });
  return pro.claimPayment(w.address, H(8), 'testnet').then((r) => {
    assert.ok(r.ok, 'testnet payment accepted on staging');
    assert.equal(pro.account(w.address).testnet, true);
    assert.equal(pro.setHook(w.address, 'http://169.254.169.254/latest').error, 'unsupported_hook');
    assert.equal(pro.setHook(w.address, 'https://discord.com.evil.io/api/webhooks/1/x').error, 'unsupported_hook');
    assert.equal(pro.setHook(w.address, 'https://discord.com/api/webhooks/123/abc-DEF').hook.kind, 'discord');
    assert.equal(pro.setHook(w.address, 'https://api.telegram.org/bot12:AB-c/sendMessage?chat_id=-100').hook.kind, 'telegram');
  });
});

test('guard: first pass records, a changed fingerprint makes one alert', async () => {
  const w = wallet();
  txs.set(H(10), { from: w.address, to: process.env.PAY_TO_MAINNET, value: pro.PLAN.price.mainnet, block: 90 });
  await pro.claimPayment(w.address, H(10), 'mainnet');
  const guarded = '0x4444444444444444444444444444444444444444';
  assert.ok(pro.setWatch(w.address, guarded, 'mainnet').ok);
  const tok = { address: checksum('0x5555555555555555555555555555555555555555'), symbol: 'TKN' };
  let fp = 'co_a';
  const deps = {
    store, origin: 'https://stubread.test',
    walletTokens: async () => ({ tokens: [tok] }),
    ask: async () => ({ id: 'abcdefabcdef', fingerprint: fp, block: 7, verdict: { text: 'Control is still held', tone: 'flag' } }),
  };
  await pro.guardPass(deps);
  assert.equal(pro.account(w.address).alerts.length, 0);
  fp = 'co_b';
  const r = await pro.guardPass(deps);
  assert.ok(r.alerts >= 1);
  const a = pro.account(w.address).alerts[0];
  assert.equal(a.symbol, 'TKN'); assert.equal(a.old_fp, 'co_a'); assert.equal(a.new_fp, 'co_b');
  await pro.guardPass(deps);
  assert.equal(pro.account(w.address).alerts.length, 1, 'no repeat alert while unchanged');
});

test('api keys: only an active Pro account resolves; a new key revokes the old', () => {
  const w = wallet();
  const k1 = pro.newApiKey(w.address).key;
  assert.equal(pro.keyOwner(k1), null, 'not Pro yet');
  const proAddr = store.raw.prepare('SELECT address FROM pro_accounts WHERE testnet=0 LIMIT 1').get().address;
  const a = pro.newApiKey(proAddr).key, b = pro.newApiKey(proAddr).key;
  assert.equal(pro.keyOwner(a), null);
  assert.equal(pro.keyOwner(b), proAddr);
});

test('hooks: token text cannot ping everyone or inject markup', async () => {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true }; };
  try {
    const evil = 'Stubread: @everyone [click](https://x.example) <!channel> changed.';
    await pro.deliver('https://discord.com/api/webhooks/1/abc', evil);
    await pro.deliver('https://hooks.slack.com/services/T0/B0/xyz', evil);
    assert.deepEqual(sent[0].allowed_mentions, { parse: [] });
    assert.ok(!/(^|[^\\])@everyone/.test(sent[0].content) && !/(^|[^\\])\[click\]/.test(sent[0].content));
    assert.ok(!sent[1].text.includes('<!channel>') && sent[1].text.includes('&lt;!channel&gt;'));
  } finally { globalThis.fetch = real; }
});

test('sign-in: logout ends the session; nonces are single-use and stateless', () => {
  const w = wallet();
  const { message, nonce } = pro.signInMessage(w.address, 'https://stubread.test');
  const sig = w.sign(message);
  const ok = pro.verifySignIn([nonce], sig, 'https://stubread.test');
  assert.equal(ok.address, w.address);
  assert.equal(pro.verifySignIn([nonce], sig, 'https://stubread.test').error, 'expired', 'array nonce reused');
  assert.equal(pro.sessionFrom('sr_s=' + ok.token), w.address);
  pro.endSessions(w.address);
  assert.equal(pro.sessionFrom('sr_s=' + ok.token), null, 'old cookie after logout');
  const m2 = pro.signInMessage(w.address, 'https://stubread.test');
  assert.equal(pro.sessionFrom('sr_s=' + pro.verifySignIn(m2.nonce, w.sign(m2.message), 'https://stubread.test').token), w.address, 'new sign-in works');
  // the server holds no open sign-ins: thousands of requests can't crowd out a real visitor's
  const pending = pro.signInMessage(w.address, 'https://stubread.test');
  for (let i = 0; i < 30000; i++) pro.signInMessage(wallet().address, 'https://stubread.test');
  assert.equal(pro.verifySignIn(pending.nonce, w.sign(pending.message), 'https://stubread.test').address, w.address, 'still signs in after a flood');
  // a forged or edited challenge is refused
  const [b, m] = pending.nonce.split('.');
  const forged = Buffer.from(JSON.stringify({ a: w.address, r: 'ab', i: new Date().toISOString() })).toString('base64url') + '.' + m;
  assert.equal(pro.verifySignIn(forged, w.sign(pending.message), 'https://stubread.test').error, 'expired');
  // a challenge issued for another site does not verify here
  const other = pro.signInMessage(w.address, 'https://evil.test');
  assert.equal(pro.verifySignIn(other.nonce, w.sign(other.message), 'https://stubread.test').error, 'bad_signature');
});
