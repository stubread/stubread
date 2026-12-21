// Server-side intent + address parsing. Pure. Never trust a client-side classification.
import { checksum } from './hex.mjs';

export const INTENTS = ['contract_risk', 'holder_concentration', 'deployer', 'wallet_history', 'renounce_status'];

// Keyword lists cover Indonesian, English and common typos seen in Telegram groups.
const KW = {
  renounce_status: ['renounc', 'renonce', 'renon', 'lepas owner', 'owner dilepas', 'ownership', 'kepemilikan', 'proxy admin', 'masih ada owner', 'owner masih', 'masih ada', 'still owned', 'who owns', 'siapa owner'],
  holder_concentration: ['holder', 'holders', 'holdr', 'whale', 'paus', 'top 10', 'top10', 'supply di', 'concentrat', 'konsentrasi', 'distribusi', 'distribution', 'bundle', 'pegang berapa', 'dev hold', 'sniper'],
  deployer: ['deployer', 'deploy', 'dev siapa', 'siapa dev', 'pembuat', 'yang bikin', 'creator', 'who made', 'who created', 'who deployed', 'devnya', 'dev wallet'],
  wallet_history: ['wallet', 'dompet', 'riwayat', 'history', 'histori', 'address ini', 'alamat ini', 'track', 'activity', 'aktivitas'],
  contract_risk: ['mint', 'blacklist', 'honeypot', 'pause', 'tax', 'pajak', 'fee', 'upgrade', 'proxy', 'rug', 'risk', 'risiko', 'resiko', 'aman', 'safe', 'legit', 'kontrak', 'contract', 'ca ', 'cek', 'check', 'scan', 'audit'],
};

// Short keywords must match whole words: "paus" (whale) must not fire on "pause".
const RX = new Map();
function hit(text, k) {
  if (k.length > 5 || k.includes(' ')) return text.includes(k);
  if (!RX.has(k)) RX.set(k, new RegExp(`(^|[^a-z])${k.replace(/[^a-z0-9]/g, '')}([^a-z]|$)`));
  return RX.get(k).test(text);
}

const ADDR_IN_TEXT = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

/** Returns {address, intent|null, confidence, reason}. intent null = decide after reading the address kind. */
export function parseQuestion(text) {
  if (typeof text !== 'string') return { error: 'empty' };
  const t = text.slice(0, 500);
  const addrs = [...new Set((t.match(ADDR_IN_TEXT) || []).map((a) => a.toLowerCase()))];
  if (!addrs.length) return { error: 'no_address' };
  if (addrs.length > 1) return { error: 'multiple_addresses', addresses: addrs.map(checksum) };
  const address = checksum(addrs[0]);
  const lower = (' ' + t.replace(ADDR_IN_TEXT, ' ').toLowerCase() + ' ').replace(/\s+/g, ' ');
  // Score: count keyword hits; earlier lists win ties (more specific first).
  let best = null, bestScore = 0;
  for (const intent of ['renounce_status', 'holder_concentration', 'deployer', 'wallet_history', 'contract_risk']) {
    const score = KW[intent].reduce((s, k) => s + (hit(lower, k) ? 1 : 0), 0);
    if (score > bestScore) { best = intent; bestScore = score; }
  }
  return { address, intent: best, confidence: bestScore ? Math.min(1, 0.5 + bestScore * 0.25) : 0, reason: best ? 'keywords' : 'address_only' };
}

/** Validate a client-supplied {intent,address} pair. Throws on anything off-enum or malformed. */
export function validateKey(intent, address) {
  if (!INTENTS.includes(intent)) throw new Error('bad intent');
  return { intent, address: checksum(address) };
}
