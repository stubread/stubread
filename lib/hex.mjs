// Small hex helpers: keccak, EIP-55 checksum, ABI word decoding.
import { keccak_256 } from '@noble/hashes/sha3';
import { createHash } from 'node:crypto';

const enc = new TextEncoder();

export function hexToBytes(hex) {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (h.length % 2) throw new Error('odd hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
export function bytesToHex(b) {
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
export const keccakHex = (hex) => bytesToHex(keccak_256(hexToBytes(hex)));
export const keccakText = (s) => bytesToHex(keccak_256(enc.encode(s)));
export const selector = (sig) => keccakText(sig).slice(0, 10);
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (a) => typeof a === 'string' && ADDR_RE.test(a);

/** EIP-55 checksum. Throws on malformed input. */
export function checksum(addr) {
  if (!isAddress(addr)) throw new Error('bad address');
  const lower = addr.slice(2).toLowerCase();
  const hash = keccakText(lower).slice(2);
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

export const ZERO = '0x0000000000000000000000000000000000000000';
export const DEAD = '0x000000000000000000000000000000000000dEaD';

/** 32-byte word → checksummed address (or null if not address-shaped). */
export function wordToAddress(word) {
  if (!word || word === '0x') return null;
  const h = word.slice(2).padStart(64, '0');
  if (!/^0{24}/.test(h)) return null;
  return checksum('0x' + h.slice(24));
}
export const wordToBigInt = (word) => (word && word !== '0x' ? BigInt(word.slice(0, 66)) : null);

/** Decode an ABI-encoded `string` return (falls back to bytes32 strings). */
export function decodeString(ret) {
  if (!ret || ret === '0x') return null;
  try {
    const b = hexToBytes(ret);
    if (b.length === 32) return new TextDecoder().decode(b).replace(/\0+$/, '');
    const off = Number(BigInt(bytesToHex(b.slice(0, 32))));
    const len = Number(BigInt(bytesToHex(b.slice(off, off + 32))));
    return new TextDecoder().decode(b.slice(off + 32, off + 32 + len));
  } catch {
    return null;
  }
}

export const pad32 = (addr) => '0x' + addr.slice(2).toLowerCase().padStart(64, '0');
