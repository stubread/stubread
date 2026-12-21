#!/usr/bin/env node
// stubread: who can still change a Robinhood Chain token, from the terminal.
// Asks the public Stubread API (https://stubread.cloud) and prints the receipt. No dependencies, no keys.
import { randomBytes } from 'node:crypto';

const HELP = `Usage: stubread <token address | question> [options]

  stubread 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73
  stubread "who can mint 0x0Bd7...AD73"
  stubread 0x... --testnet

Options:
  --testnet        read Robinhood Chain testnet instead of mainnet
  --json           print the full receipt as JSON
  --api <url>      another Stubread server (default https://stubread.cloud)
  -h, --help       this help

Not financial advice. Not an audit.`;

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const opt = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };

if (flag('-h') || flag('--help') || !args.length) { console.log(HELP); process.exit(args.length ? 0 : 1); }
const net = flag('--testnet') ? 'testnet' : 'mainnet';
const asJson = flag('--json');
const api = (opt('--api') || process.env.STUBREAD_API || 'https://stubread.cloud').replace(/\/+$/, '');
const q = args.join(' ').trim();

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const amber = (s) => c('33', s), teal = (s) => c('36', s), dim = (s) => c('2', s), bold = (s) => c('1', s);
// text from the chain (symbols, names) is printed without control characters
const plain = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

async function ask() {
  const url = `${api}/api/ask?q=${encodeURIComponent(q)}${net === 'testnet' ? '&net=testnet' : ''}`;
  for (let tryNo = 0; tryNo < 3; tryNo++) {
    const res = await fetch(url, { headers: { 'X-Install-Id': 'cli-' + randomBytes(8).toString('hex'), 'User-Agent': 'stubread-cli/0.1' } });
    if (res.status === 429 || res.status === 503) { await new Promise((r) => setTimeout(r, 4000 * (tryNo + 1))); continue; }
    const body = await res.json().catch(() => ({ error: 'bad_response' }));
    return body;
  }
  return { error: 'busy' };
}

const WHY = {
  no_address: 'Give a token address (0x followed by 40 hex characters).',
  busy: 'The chain or the server is busy. Try again in a minute.',
  chain_busy: 'The chain did not answer. Try again in a minute.',
  daily_limit: 'Daily limit reached for this install. Try again tomorrow.',
};

const r = await ask().catch((e) => ({ error: 'network', detail: e.message }));
if (r.error) {
  console.error(WHY[r.error] || `Stubread could not read that (${plain(r.error)}${r.detail ? ': ' + plain(r.detail) : ''}).`);
  process.exitCode = 2; // exitCode, not exit(): exiting while fetch's socket closes crashes Node on Windows
} else if (asJson) console.log(JSON.stringify(r, null, 2));
else print(r);

function print(r) {
  const name = [plain(r.symbol), plain(r.name) && plain(r.name) !== plain(r.symbol) ? dim(plain(r.name)) : ''].filter(Boolean).join(' ');
  const flagged = r.verdict?.tone === 'flag';
  console.log('');
  console.log(`${bold(name || r.address)}  ${dim(r.address)}${r.network?.key === 'testnet' ? '  ' + c('35', 'TESTNET') : ''}`);
  console.log((flagged ? amber('▲ ') : teal('● ')) + bold(plain(r.verdict?.text || '')));
  for (const k of r.controllers || []) console.log(`  ${amber(plain(k.role))}: ${plain(k.who)}${k.via ? dim(' via ' + plain(k.via)) : ''}`);
  for (const f of r.findings || []) console.log(`  ${f.level === 'flag' ? amber('•') : dim('•')} ${plain(f.text)}`);
  console.log('');
  console.log(dim(`block ${Number(r.block).toLocaleString('en-US')} · fingerprint ${plain(r.fingerprint)}`));
  console.log(`receipt ${api}/r/${encodeURIComponent(r.id)}`);
  console.log(dim('Not financial advice. Not an audit.'));
}
