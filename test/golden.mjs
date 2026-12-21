// Golden test against mainnet (network). Run: npm run golden
// Each case: real address + hand-labelled expectations from research/data-sources.md.
// Engine facts are cross-checked against a SEPARATE raw RPC path (plain fetch, not lib/rpc.mjs).
import { writeFileSync } from 'node:fs';
import { useDb, ask } from '../lib/engine.mjs';
import { openDb } from '../lib/db.mjs';
import { parseQuestion } from '../lib/intent.mjs';
import { BANNED_WORDS } from '../lib/rules.mjs';

useDb(openDb(':memory:'));
const RPC = 'https://rpc.mainnet.chain.robinhood.com';
const SL = { impl: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103', beacon: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function raw(method, params) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (res.status === 429) { await sleep(2000 * (i + 1)); continue; }
    return (await res.json()).result;
  }
  throw new Error('raw rpc 429');
}
const slotAddr = (w) => (w && /^0{24}/.test(w.slice(2).padStart(64, '0')) && !/^0x0+$/.test(w) ? '0x' + w.slice(-40).toLowerCase() : null);
const low = (a) => (a ? a.toLowerCase() : null);

const T = {
  WETH: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', NVDA: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', SPCX: '0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea',
  ANT: '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373', AMC: '0x05a3d1cd21d0c88145e82600e62e7e496e0f222b', USDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
  AI: '0x2e8c31162b855a2ffa90f6f8634643ad6f111e18', CHUMP: '0x0e0d2c89a5a019fe1cf762e5e33187631dacc21b', PONS: '0x39dbed3a2bd333467115de45665cc57f813c4571',
  CASHCAT: '0x020bfc650a365f8bb26819deaabf3e21291018b4', MOW: '0x0b7c6c138dc75622f4200d157b13fb93e6bd94fa', PIPEDOG: '0x5cb6f181081301b44905f3ae15419112ecabd8a6',
  TIBBIR: '0x4db7374e966097be94c6680d49156d580f097bbf', CLAUDE: '0xc6bb2b67524c0c9dda02ae7d7191ca40dab7202c', TSLA_FAKE: '0xdcde284aae95715543513176a54c1921f85a3dd9',
  MULTICALL3: '0xca11bde05977b3631167028862be2a173976ca11', PERMIT2: '0x000000000022d473030f116ddee9f6b43ac78ba3', AI_OWNER: '0xeb7c034704ef8dcd2d32324c1545f62fb4ad0862',
  FRESH: '0x00000000000000000000000000000000c0ffee01', DEV_EOA: '0x8776f6d0312a3e59f2039ad9522e0b960a1f7d07',
};

const cases = [
  ['WETH renounce: transparent proxy, admin controls', `is ${T.WETH} renounced?`, (r) => [r.intent === 'renounce_status', r.facts.proxy?.type === 'transparent', r.verdict.tone === 'flag', r.findings.some((f) => f.code === 'controller')]],
  ['NVDA stock: beacon + issuer powers', `can the issuer mint ${T.NVDA}`, (r) => [r.facts.proxy?.type === 'beacon', r.facts.is_stock_token, ['mint', 'burn_others', 'rename'].every((k) => r.facts.powers[k]), r.facts.ui_multiplier !== null]],
  ['NVDA stock: only BEACON_UPGRADER_ROLE holder can upgrade (simulated)', `renounced? ${T.NVDA}`, (r) => [r.facts.proxy.beacon_roles?.complete, r.facts.proxy.beacon_roles.members.filter((m) => m.can_upgrade).map((m) => m.address.toLowerCase()).join() === '0xcd8c6182e7c6ca3b5156d6a90a67719d7e2be094', r.findings.some((f) => f.code === 'controller' && /upgrader/.test(f.text))]],
  ['TIBBIR: renounceOwnership disabled', `renounced? ${T.TIBBIR}`, (r) => [r.facts.renounce_disabled === true, r.findings.some((f) => f.code === 'renounce_disabled')]],
  ['USDG: defaultAdmin read (AccessControlDefaultAdminRules)', `renounce ${T.USDG}`, (r) => [r.facts.default_admin?.toLowerCase() === '0xcfa0388f5ddf905fdc08c45c716c15dc10a14c6f']],
  ['SPCX stock: beacon', `cek ca ${T.SPCX}`, (r) => [r.facts.proxy?.type === 'beacon', r.facts.is_stock_token]],
  ['ANT stock: beacon', `cek ca ${T.ANT}`, (r) => [r.facts.proxy?.type === 'beacon', r.facts.is_stock_token]],
  ['AMC stock: beacon', `contract risk ${T.AMC}`, (r) => [r.facts.proxy?.type === 'beacon', r.facts.is_stock_token]],
  ['USDG: UUPS-style 1967, owner holds upgrade', `renounced? ${T.USDG}`, (r) => [r.facts.proxy?.type === 'eip1967', r.findings.some((f) => f.code === 'owned'), r.verdict.tone === 'flag']],
  ['AI: minimal clone, active owner', `cek ca ${T.AI}`, (r) => [r.facts.proxy?.type === 'clone', low(r.facts.owner) === T.AI_OWNER, r.findings.some((f) => f.code === 'owner_active')]],
  ['CHUMP renounced, no proxy', `udah renounce belum ${T.CHUMP}`, (r) => [/^0x0{40}$/.test(r.facts.owner), !r.facts.proxy, r.findings.some((f) => f.code === 'renounced'), r.verdict.tone === 'clear']],
  ['CHUMP holders complete + verified', `top holder ${T.CHUMP} berapa persen`, (r) => [r.facts.holders?.complete, r.facts.holders.top10 > 1 && r.facts.holders.top10 <= 100, r.facts.holders.top.length >= 5]],
  ['PONS: no proxy, owner() reverts', `cek ${T.PONS}`, (r) => [!r.facts.proxy, r.facts.owner_call === 'reverts']],
  ['CASHCAT: no proxy', `scan ${T.CASHCAT}`, (r) => [!r.facts.proxy, r.facts.token.symbol === 'CASHCAT']],
  ['MOW: no proxy', `cek ${T.MOW}`, (r) => [!r.facts.proxy, r.facts.token.symbol === 'MOW']],
  ['PIPEDOG: supply 12,345,678,912', `cek ${T.PIPEDOG}`, (r) => [BigInt(r.facts.token.total_supply) / 10n ** 18n === 12345678912n]],
  ['TIBBIR: owner set', `owner ${T.TIBBIR} masih ada?`, (r) => [low(r.facts.owner) === '0x2791f53d6ec377ad625fd60b6a64061311c7dcf0', r.verdict.tone === 'flag']],
  ['"Claude": unverified source', `cek ca ${T.CLAUDE}`, (r) => [r.facts.verified === false, r.findings.some((f) => f.code === 'unverified')]],
  ['"Claude" deployer via factory', `siapa dev yang deploy ${T.CLAUDE}`, (r) => [!!r.facts.creation?.deployer, !!r.facts.creation?.tx]],
  ['Fake "Tesla stock" is NOT a stock token', `cek ${T.TSLA_FAKE}`, (r) => [r.facts.is_stock_token === false, !r.findings.some((f) => f.code === 'stock_token')]],
  ['Multicall3: no controllers', `contract risk ${T.MULTICALL3}`, (r) => [!r.facts.proxy, r.verdict.tone === 'clear']],
  ['Permit2: no proxy', `contract ${T.PERMIT2}`, (r) => [!r.facts.proxy]],
  ['AI owner is a contract, not a wallet', `wallet history ${T.AI_OWNER}`, (r) => [r.intent === 'wallet_history', r.facts.kind === 'contract', r.findings.some((f) => f.code === 'is_contract')]],
  ['Deployer EOA: plain wallet with history', `riwayat wallet ${T.DEV_EOA}`, (r) => [r.intent === 'wallet_history', r.facts.kind === 'eoa' || r.facts.kind === 'eoa_7702', r.facts.nonce >= 1]],
  ['Never-used address: EOA, nonce 0', `${T.FRESH}`, (r) => [r.intent === 'wallet_history', r.facts.nonce === 0, r.findings.some((f) => f.code === 'fresh')]],
  ['Empty question → error', 'is this token ok?', (r) => [r.error === 'no_address']],
  ['Two addresses → error', `${T.WETH} vs ${T.NVDA}`, (r) => [r.error === 'multiple_addresses']],
  ['Short/malformed address → error', 'cek 0x12345', (r) => [r.error === 'no_address']],
];

const results = [];
let pass = 0;
for (const [name, q, check] of cases) {
  const t = Date.now();
  let ok = false, detail = '';
  try {
    const r = await ask(q);
    const checks = check(r);
    ok = checks.every(Boolean);
    if (!ok) detail = `checks ${JSON.stringify(checks)}`;
    // independent raw-RPC cross-check of proxy slots and owner at the same block
    if (ok && r.facts) {
      const blk = '0x' + r.facts.block.toString(16);
      const [i, a, b] = await Promise.all([raw('eth_getStorageAt', [r.address, SL.impl, blk]), raw('eth_getStorageAt', [r.address, SL.admin, blk]), raw('eth_getStorageAt', [r.address, SL.beacon, blk])]);
      const p = r.facts.proxy || {};
      const xs = [
        p.type === 'eip1967' || p.type === 'transparent' ? slotAddr(i) === low(p.implementation) : true,
        slotAddr(a) === low(p.admin),
        slotAddr(b) === low(p.beacon),
      ];
      if (!xs.every(Boolean)) { ok = false; detail = `raw slot mismatch ${JSON.stringify(xs)}`; }
      if (BANNED_WORDS.test(r.narrative)) { ok = false; detail = 'banned word in narrative'; }
    }
  } catch (e) { detail = e.message; }
  if (ok) pass++;
  results.push({ name, ok, ms: Date.now() - t, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${String(Date.now() - t).padStart(5)}ms  ${name}${detail ? '  ← ' + detail : ''}`);
  await sleep(150);
}

// Intent golden set: real-style group-chat phrasing (ID/EN/typos).
const A = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
const PHRASES = [
  ['udah renounce belum', 'renounce_status'], ['is it renounced', 'renounce_status'], ['renonce?', 'renounce_status'], ['owner dilepas ga', 'renounce_status'], ['masih ada owner ga', 'renounce_status'], ['ownership renounced or not', 'renounce_status'],
  ['top holder brp persen', 'holder_concentration'], ['holders?', 'holder_concentration'], ['whale nya siapa', 'holder_concentration'], ['dev hold berapa', 'holder_concentration'], ['top10 pegang berapa', 'holder_concentration'], ['distribusi supply gmn', 'holder_concentration'],
  ['siapa dev nya', 'deployer'], ['who deployed this', 'deployer'], ['yang bikin token ini siapa', 'deployer'], ['creator wallet', 'deployer'], ['deployer?', 'deployer'],
  ['riwayat wallet ini', 'wallet_history'], ['wallet history', 'wallet_history'], ['aktivitas dompet', 'wallet_history'],
  ['bisa mint ga', 'contract_risk'], ['ada blacklist?', 'contract_risk'], ['honeypot ga', 'contract_risk'], ['pajak nya bisa diubah?', 'contract_risk'], ['aman ga ini', 'contract_risk'], ['legit?', 'contract_risk'], ['cek ca', 'contract_risk'], ['can owner pause trading', 'contract_risk'], ['upgradeable proxy?', 'contract_risk'], ['rug risk', 'contract_risk'],
];
let ip = 0;
const misses = [];
for (const [p, want] of PHRASES) { const got = parseQuestion(`${p} ${A}`).intent; if (got === want) ip++; else misses.push(`${p} → ${got} (want ${want})`); }
const intentAcc = ip / PHRASES.length;
console.log(`\nengine golden: ${pass}/${cases.length}   intent golden: ${ip}/${PHRASES.length} (${(intentAcc * 100).toFixed(1)}%)`);
if (misses.length) console.log('intent misses:', misses);
writeFileSync('test/golden-results.json', JSON.stringify({ at: new Date().toISOString(), pass, total: cases.length, intent: { pass: ip, total: PHRASES.length, misses }, results }, null, 2));
process.exit(pass === cases.length && intentAcc >= 0.95 ? 0 : 1);
