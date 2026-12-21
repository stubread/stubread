// Bench: p50/p95 for fresh reads and cache hits, plus a side-by-side with GoPlus on the same tokens.
import { writeFileSync, mkdirSync } from 'node:fs';
import { useDb, ask } from '../lib/engine.mjs';
import { openDb } from '../lib/db.mjs';
import { goplusToken } from '../lib/sources.mjs';
import { controllers } from '../lib/rules.mjs';

useDb(openDb(':memory:'));
const TOKENS = {
  WETH: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', NVDA: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', SPCX: '0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea',
  ANT: '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373', AMC: '0x05a3d1cd21d0c88145e82600e62e7e496e0f222b', USDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
  AI: '0x2e8c31162b855a2ffa90f6f8634643ad6f111e18', CHUMP: '0x0e0d2c89a5a019fe1cf762e5e33187631dacc21b', PONS: '0x39dbed3a2bd333467115de45665cc57f813c4571',
  CASHCAT: '0x020bfc650a365f8bb26819deaabf3e21291018b4', MOW: '0x0b7c6c138dc75622f4200d157b13fb93e6bd94fa', PIPEDOG: '0x5cb6f181081301b44905f3ae15419112ecabd8a6',
  TIBBIR: '0x4db7374e966097be94c6680d49156d580f097bbf', Claude: '0xc6bb2b67524c0c9dda02ae7d7191ca40dab7202c', '特斯拉': '0xdcde284aae95715543513176a54c1921f85a3dd9',
};
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = [], hit = [], holders = [], rows = [];
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '—');

const failed = [];
for (const [sym, addr] of Object.entries(TOKENS)) {
  let a;
  try { a = await ask({ intent: 'contract_risk', address: addr }); } catch (e) { failed.push(`${sym}: ${e.message}`); console.log(sym, 'FAILED', e.message); await sleep(5000); continue; }
  fresh.push(a.timings.total_ms);
  let b, h;
  try {
  b = await ask({ intent: 'contract_risk', address: addr });
  if (b.cache === 'hit') hit.push(b.timings.total_ms);
  h = await ask({ intent: 'holder_concentration', address: addr });
  holders.push(h.timings.total_ms);
  } catch (e) { failed.push(`${sym}: ${e.message}`); console.log(sym, 'FAILED', e.message); await sleep(5000); continue; }
  const gp = await goplusToken(4663, addr);
  const f = a.facts;
  const ctr = controllers(f).filter((c) => c.role !== 'owner()');
  rows.push({
    sym,
    ours_proxy: f.proxy?.type || 'none', gp_proxy: gp.error ? 'n/a' : gp.flags.is_proxy === '1' ? 'yes' : 'no',
    ours_upgrader: ctr.length ? ctr.map((c) => `${c.role} ${short(c.who)}`).join('; ') : '—', gp_upgrader: '— (not reported)',
    ours_owner: f.owner_call === 'reverts' ? 'no owner()' : short(f.owner), gp_owner: gp.error ? 'n/a' : gp.flags.owner_address ? short(gp.flags.owner_address) : '(empty)',
    ours_mint: f.powers.mint ? 'yes' : 'no', gp_mint: gp.error ? 'n/a' : gp.flags.is_mintable === '1' ? 'yes' : 'no',
    block: a.block, top10: h.facts.holders?.complete ? h.facts.holders.top10.toFixed(1) + '%' : 'incomplete', holders_src: h.facts.holders?.source || '—',
  });
  console.log(sym.padEnd(8), `fresh ${a.timings.total_ms}ms  hit ${b.timings.total_ms}ms (${b.cache})  holders ${h.timings.total_ms}ms`);
  await sleep(3000);
}

const stat = (a) => `p50 ${pct(a, 50)} ms · p95 ${pct(a, 95)} ms · n=${a.length}`;
const diff = rows.filter((r) => (r.ours_proxy !== 'none') !== (r.gp_proxy === 'yes') || r.ours_mint !== r.gp_mint);
const md = `# Bench — ${new Date().toISOString()} (mainnet 4663, mode lite: RPC + Sourcify + GoPlus candidates, no Blockscout key)

| | timing |
|---|---|
| Fresh read (contract_risk) | ${stat(fresh)} |
| Cache hit, re-validated on-chain (VALIDATE_WINDOW_S=0) | ${stat(hit)} |
| Holder concentration (GoPlus candidates, balanceOf verified) | ${stat(holders)} |

## Side by side with GoPlus (same tokens, same minute)
GoPlus fields: is_proxy, owner_address, is_mintable. Ours: proxy type + WHO can upgrade (ProxyAdmin owner / beacon / owner), owner(), mint selector in the resolved implementation.

| Token | Proxy (ours) | is_proxy (GoPlus) | Who can upgrade (ours) | GoPlus | owner (ours) | owner (GoPlus) | mint (ours) | mintable (GoPlus) | top10 (ours) |
|---|---|---|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.sym} | ${r.ours_proxy} | ${r.gp_proxy} | ${r.ours_upgrader} | ${r.gp_upgrader} | ${r.ours_owner} | ${r.gp_owner} | ${r.ours_mint} | ${r.gp_mint} | ${r.top10} |`).join('\n')}

Reads that failed (RPC busy, surfaced as an error — never as an empty contract): ${failed.length ? failed.join('; ') : 'none'}

**Disagreements: ${diff.length} of ${rows.length}** → ${diff.map((r) => r.sym).join(', ') || 'none'}. Each one is explained in bench/NOTES.md after manual check on the explorer.
`;
mkdirSync('bench', { recursive: true });
writeFileSync('bench/RESULTS.md', md);
writeFileSync('bench/results.json', JSON.stringify({ fresh, hit, holders, rows }, null, 2));
console.log('\n' + stat(fresh) + '\n' + stat(hit) + '\n' + stat(holders) + `\ndisagreements: ${diff.length}`);
