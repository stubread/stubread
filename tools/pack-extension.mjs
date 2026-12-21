// Build the Chrome Web Store upload: dist/stubread-extension-<version>.zip
// The store copy keeps only what it needs: host access to https://stubread.cloud (the one API it calls).
// Content scripts still run on Blockscout / GeckoTerminal / DexScreener through their own "matches".
// Run: node tools/pack-extension.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const src = join(root, 'extension'), out = join(root, 'dist'), stage = join(out, 'extension');
const m = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const f of ['background.js', 'content.js', 'popup.html', 'popup.js', 'icons']) cpSync(join(src, f), join(stage, f), { recursive: true });

m.host_permissions = ['https://stubread.cloud/*'];
writeFileSync(join(stage, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');

// guard: nothing pointing at a dev server may ship
const shipped = ['manifest.json', 'background.js', 'content.js', 'popup.js', 'popup.html'].map((f) => readFileSync(join(stage, f), 'utf8')).join('\n');
const code = shipped.replace(/(^|\s)\/\/[^\n]*/gm, '$1'); // drop // comments, keep URLs (their // follows a colon)
if (/https?:\/\/(localhost|127\.0\.0\.1)/.test(code)) { console.error('refusing: a localhost URL is still in the shipped code'); process.exit(1); }

const zip = join(out, `stubread-extension-${m.version}.zip`);
if (existsSync(zip)) rmSync(zip);
// Windows' own bsdtar writes zip entries with forward slashes (PowerShell 5.1's Compress-Archive writes backslashes,
// which the store can fail to resolve)
const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'zip';
if (process.platform === 'win32') execFileSync(tar, ['-a', '-c', '-f', zip, '-C', stage, 'manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'icons'], { stdio: 'inherit' });
else execFileSync('zip', ['-r', zip, 'manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'icons'], { cwd: stage, stdio: 'inherit' });
console.log(`${zip}\nhost_permissions: ${m.host_permissions.join(', ')}\npermissions: ${m.permissions.join(', ')}`);
