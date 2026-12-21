// Puts the official contract address on the site and renders the CA banners in one go.
//   node tools/set-ca.mjs 0x<40 hex> [TICKER]     -> web/token.json + dist/x/ca-post-1600x900.png + dist/x/ca-header-1500x500.png
//   node tools/set-ca.mjs --clear                  -> hides the strip again
// Then deploy web/token.json (the landing page reads it; nothing else changes).
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checksum } from '../lib/hex.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'web', 'token.json');
const [arg, rawTicker = ''] = process.argv.slice(2);

if (arg === '--clear') {
  writeFileSync(FILE, JSON.stringify({ address: null, ticker: null }, null, 2) + '\n');
  console.log('web/token.json cleared: the strip is hidden');
  process.exit(0);
}
if (!/^0x[0-9a-fA-F]{40}$/.test(arg || '')) {
  console.error('Usage: node tools/set-ca.mjs 0x<40 hex digits> [TICKER]');
  process.exit(1);
}
const address = checksum(arg);
const ticker = rawTicker.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || null;
writeFileSync(FILE, JSON.stringify({ address, ticker }, null, 2) + '\n');
console.log('web/token.json ->', address, ticker ? '$' + ticker : '(no ticker)');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'promo', 'ca-banner.cjs'), address, ...(ticker ? [ticker] : [])], { stdio: 'inherit' });
