// Watch + Web Push: the payload a browser receives decrypts (RFC 8291), the VAPID token verifies (RFC 8292),
// only real push services are accepted, a browser holds at most 10 tokens, and a control change reaches its watchers.
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { createECDH, createDecipheriv, hkdfSync, randomBytes, createPublicKey, verify } = await import('node:crypto');
const { openDb } = await import('../lib/db.mjs');
const push = await import('../lib/push.mjs');
const { watchList, initListed, listed } = await import('../lib/feed.mjs');

const db = openDb(':memory:');
push.initPush(db, 'https://stubread.cloud');
const b64u = (b) => Buffer.from(b).toString('base64url');

// a pretend browser: its own P-256 key pair and auth secret, as PushSubscription.toJSON() gives them
function browser(endpoint = 'https://fcm.googleapis.com/fcm/send/abc' + randomBytes(4).toString('hex')) {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, json: { endpoint, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}
// what the browser does on receipt (RFC 8291 §3.4)
function decrypt(body, b) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = b.ecdh.computeSecret(asPub);
  const ikm = Buffer.from(hkdfSync('sha256', shared, b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPub]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(pt[pt.length - 1], 2, 'last-record padding delimiter');
  assert.equal(body.readUInt32BE(16), 4096);
  return JSON.parse(pt.subarray(0, -1).toString());
}

test('push: payload decrypts in the browser; VAPID token verifies against the public key', () => {
  const b = browser(), sub = push.parseSub(b.json);
  assert.deepEqual(decrypt(push.encrypt(JSON.stringify({ hi: 1 }), sub.p256dh, sub.auth), b), { hi: 1 });
  const h = push.vapidHeader(sub.endpoint);
  const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, push.vapidKey());
  const [hd, pl, sig] = jwt.split('.');
  const pub = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${hd}.${pl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  const claims = JSON.parse(Buffer.from(pl, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://stubread.cloud');
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
});

test('push: only real push services, well-formed keys', () => {
  const ok = browser().json;
  assert.ok(push.parseSub(ok));
  assert.ok(push.parseSub({ ...ok, endpoint: 'https://wns2-par02p.notify.windows.com/w/?token=x' }));
  assert.ok(push.parseSub({ ...ok, endpoint: 'https://web.push.apple.com/QGx' }));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x'])
    assert.equal(push.parseSub({ ...ok, endpoint }), null, endpoint);
  assert.equal(push.parseSub({ ...ok, keys: { ...ok.keys, auth: b64u(randomBytes(8)) } }), null);
  assert.equal(push.parseSub({ ...ok, keys: { ...ok.keys, p256dh: b64u(randomBytes(65)) } }), null);
  assert.equal(push.parseSub(null), null);
});

test('push: add / list / remove, 10 tokens per browser, testnet kept apart', async () => {
  const sub = push.parseSub(browser().json);
  const ok = { fetchImpl: async () => ({ status: 201 }) };
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0');
  for (let i = 1; i <= 10; i++) assert.equal((await push.watchOp(sub, 'add', addr(i), 4663, ok)).watching.length, i);
  assert.equal((await push.watchOp(sub, 'add', addr(11), 4663, ok)).error, 'watch_full');
  assert.equal((await push.watchOp(sub, 'add', addr(3), 4663, ok)).watching.length, 10, 're-adding a watched token is fine');
  assert.equal((await push.watchOp(sub, 'add', 'nope', 4663, ok)).error, 'bad_address');
  assert.equal((await push.watchOp(sub, 'remove', addr(3), 4663)).watching.length, 9);
  assert.equal((await push.watchOp(sub, 'add', addr(3), 46630, ok)).watching.at(-1).net, 'testnet');
  for (let i = 1; i <= 10; i++) { await push.watchOp(sub, 'remove', addr(i), 4663); await push.watchOp(sub, 'remove', addr(i), 46630); }
  assert.equal((await push.watchOp(sub, 'list')).watching.length, 0);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM push_subs WHERE id = ?').get(sub.id).n, 0, 'an empty browser is forgotten');
});

test('push: a control change reaches its watchers once; a gone browser is dropped', async () => {
  const T = '0x' + 'e'.repeat(40), A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40);
  const b1 = browser(), b2 = browser('https://updates.push.services.mozilla.com/wpush/v2/gone');
  const s1 = push.parseSub(b1.json), s2 = push.parseSub(b2.json);
  const sent = [];
  await push.watchOp(s1, 'add', T, 4663, { fetchImpl: async () => ({ status: 201 }) }); await push.watchOp(s2, 'add', T, 4663, { fetchImpl: async () => ({ status: 201 }) });
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return { status: url.includes('/gone') ? 410 : 201 }; };
  assert.equal(await push.notifyChanges({ fetchImpl }), 0, 'first run only sets the cursor: no backlog');
  const now = Math.floor(Date.now() / 1000) + 5;
  const ins = db.raw.prepare(`INSERT INTO reports (id,chain_id,intent,address,fingerprint,block,verdict,findings,narrative,model,facts,evidence,created_at,last_validated_at,last_validated_block,superseded_by)
    VALUES (?,?,?,?,?,?,?,'[]','','t',?,'[]',?,?,?,?)`);
  const f = (o) => JSON.stringify({ kind: 'contract', token: { symbol: 'WTCH' }, owner: o });
  ins.run('p1', 4663, 'contract_risk', T, 'co_a', 10, '{"tone":"flag","text":"old"}', f(A), now - 100, now, 10, 'p2');
  ins.run('p2', 4663, 'contract_risk', T, 'co_b', 20, '{"tone":"flag","text":"new"}', f(B), now, now, 20, null);
  assert.equal(await push.notifyChanges({ fetchImpl }), 1);
  assert.equal(sent.length, 2);
  const mine = sent.find((x) => x.url === s1.endpoint);
  assert.equal(mine.init.headers['content-encoding'], 'aes128gcm');
  const msg = decrypt(Buffer.from(mine.init.body), b1);
  assert.equal(msg.url, '/r/p2');
  assert.match(msg.title, /^WTCH: control changed$/);
  assert.match(msg.body, /New controller 0xbbbb/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM push_subs WHERE id = ?').get(s2.id).n, 0, '410 Gone: subscription removed');
  sent.length = 0;
  assert.equal(await push.notifyChanges({ fetchImpl }), 0, 'the same change is not sent twice');
  assert.equal(sent.length, 0);
});

test('push: a made-up endpoint, an unread token or a client over its daily quota is refused', async () => {
  const T = '0x' + '4'.repeat(40);
  const sub = push.parseSub(browser().json);
  assert.equal((await push.watchOp(sub, 'add', T, 4663, { fetchImpl: async () => ({ status: 404 }) })).error, 'push_unreachable');
  assert.equal((await push.watchOp(sub, 'add', T, 4663, { fetchImpl: async () => { throw new Error('down'); } })).error, 'push_unreachable');
  assert.equal((await push.watchOp(sub, 'add', T, 4663, { fetchImpl: async () => ({ status: 201 }), isToken: () => false })).error, 'read_first');
  assert.equal((await push.watchOp(sub, 'add', T, 4663, { fetchImpl: async () => ({ status: 201 }), allowNew: () => false })).error, 'rate_limited');
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM push_subs WHERE id = ?').get(sub.id).n, 0, 'nothing stored');
  // the confirmation push is a real, decryptable notification
  let body = null;
  assert.equal((await push.watchOp(sub, 'add', T, 4663, { fetchImpl: async (u, init) => { body = init.body; return { status: 201 }; } })).watching.length, 1);
  assert.equal(JSON.parse(JSON.stringify(push.watchedTokens(4663))).includes(T), true);
  await push.watchOp(sub, 'remove', T, 4663);
  assert.ok(body && body.length > 100);
});

test('sentinel: watched tokens are read first and never pushed out by the cap', () => {
  const W = '0x' + '9'.repeat(40), P = (i) => '0x' + String(i).padStart(40, '7');
  const list = watchList(db, 4663, Array.from({ length: 60 }, (_, i) => P(i)), [W, W.toUpperCase().replace('0X', '0x')], 40);
  assert.equal(list[0], W);
  assert.equal(list.length, 41, 'one watched (deduped, any case) + 40 others');
});

test('just listed: only rows with a receipt, newest first, mainnet only', () => {
  initListed(db);
  const now = Math.floor(Date.now() / 1000);
  db.raw.prepare("INSERT INTO listed (chain_id,address,pair,dex,pool_at,liq,report_id) VALUES (4663,'0x1','A / WETH','pons-v3',?,5000,'p2')").run(now - 60);
  db.raw.prepare("INSERT INTO listed (chain_id,address,pair,dex,pool_at,liq,report_id) VALUES (4663,'0x4','D / WETH','pons-v3',?,0,'p2')").run(now - 20);
  db.raw.prepare("INSERT INTO listed (chain_id,address,pair,dex,pool_at,liq,report_id) VALUES (4663,'0x2','B / WETH','pons-v3',?,10,'missing')").run(now - 30);
  db.raw.prepare("INSERT INTO listed (chain_id,address,pair,dex,pool_at,liq,report_id) VALUES (4663,'0x3','C / WETH','pons-v3',?,10,'p2')").run(now - 9 * 86400);
  const l = listed(db, 4663);
  assert.equal(l.length, 1);
  assert.equal(l[0].symbol, 'WTCH');
  assert.equal(l[0].pair, 'A / WETH');
  assert.equal(listed(db, 46630).length, 0);
});
