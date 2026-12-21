// Regenerate web/samples.json from the live engine (real reads). Run: node cli/samples.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import { useDb, ask } from '../lib/engine.mjs';
import { openDb } from '../lib/db.mjs';
import { controllers } from '../lib/rules.mjs';

useDb(openDb(':memory:'));
const KEYS = [
  ['0x0bd7d308f8e1639fab988df18a8011f41eacad73', 'renounce_status'],
  ['0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', 'renounce_status'],
  ['0x5fc5360d0400a0fd4f2af552add042d716f1d168', 'renounce_status'],
  ['0x4db7374e966097be94c6680d49156d580f097bbf', 'renounce_status'],
  ['0x2e8c31162b855a2ffa90f6f8634643ad6f111e18', 'contract_risk'],
  ['0x0e0d2c89a5a019fe1cf762e5e33187631dacc21b', 'holder_concentration'],
];
const out = {};
for (const [address, intent] of KEYS) {
  let r;
  for (let i = 0; ; i++) { try { r = await ask({ intent, address }); break; } catch (e) { if (i > 4) throw e; console.log('busy, waiting', e.message); await new Promise((res) => setTimeout(res, 15000)); } }
  const f = r.facts;
  out[`${address}:${intent}`] = {
    id: r.id, intent: r.intent, address: r.address, block: r.block, fingerprint: r.fingerprint, verdict: r.verdict,
    findings: r.findings, narrative: r.narrative, symbol: f.token?.symbol ?? null, name: f.token?.name ?? null,
    proxy: f.proxy ? { type: f.proxy.type, implementation: f.proxy.implementation, admin: f.proxy.admin, beacon: f.proxy.beacon } : null,
    owner: f.owner ?? null, controllers: controllers(f), codehash: f.codehash, code_size: f.code_size, impl_codehash: f.impl_codehash ?? null, admin_owner: f.proxy?.admin_owner ?? null, evidence: r.evidence, disclaimer: r.disclaimer, created_at: r.created_at,
  };
  console.log(f.token?.symbol, r.verdict.text, r.timings.total_ms + 'ms');
  await new Promise((res) => setTimeout(res, 1500));
}
// Before/after shapes from the real fork test (WETH upgrade + ProxyAdmin handover).
const fork = JSON.parse(readFileSync('test/fork-results.json', 'utf8'));
out._fork = { fork_block: fork.fork_block, scenarios: fork.results.filter((x) => x.before).map((x) => ({ name: x.name, before: x.before, after: x.after, note: x.note, calls: x.calls || [] })) };
writeFileSync('web/samples.json', JSON.stringify(out, null, 1));
console.log('wrote web/samples.json');
