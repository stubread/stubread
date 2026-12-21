// Third-party sources. None of them is trusted for a verdict: they only supply CANDIDATES
// (holder addresses, creator tx) that we then verify on-chain at our own block.
import { BY_ID } from './net.mjs';
const ttlCache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = ttlCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  ttlCache.set(key, { at: Date.now(), value });
  if (ttlCache.size > 2000) ttlCache.delete(ttlCache.keys().next().value);
  return value;
}

async function getJson(url, { timeoutMs = 7000, headers = {} } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json', ...headers } });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return { data: await res.json() };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(t);
  }
}

// ---------- GoPlus (free, no key, supports chain 4663) ----------
export function goplusToken(chainId, address) {
  if (!BY_ID[chainId]?.goplus) return Promise.resolve({ error: 'unsupported_chain' });
  const a = address.toLowerCase();
  return cached(`gp:${chainId}:${a}`, 10 * 60_000, async () => {
    const r = await getJson(`https://api.gopluslabs.io/api/v1/token_security/${chainId}?contract_addresses=${a}`);
    if (r.error) return { error: r.error };
    const t = r.data?.result?.[a];
    if (!t) return { error: 'not_indexed' };
    return {
      holders: (t.holders || []).map((h) => ({ address: h.address, is_contract: h.is_contract === 1, locked: h.is_locked === 1, tag: h.tag || null })),
      holder_count: t.holder_count ? Number(t.holder_count) : null,
      creator: t.creator_address || null,
      // kept only for the comparison table, never used for our verdict
      flags: { is_proxy: t.is_proxy, is_mintable: t.is_mintable, owner_address: t.owner_address, hidden_owner: t.hidden_owner, can_take_back_ownership: t.can_take_back_ownership, is_open_source: t.is_open_source, transfer_pausable: t.transfer_pausable, is_blacklisted: t.is_blacklisted },
    };
  });
}

// ---------- Blockscout PRO (optional, needs BLOCKSCOUT_API_KEY) ----------
const BS = 'https://api.blockscout.com';
export const hasBlockscout = () => !!process.env.BLOCKSCOUT_API_KEY;
// A network with its own open explorer API (testnet) needs no key; mainnet goes through PRO.
const bsBase = (chainId) => BY_ID[chainId]?.explorerApi || (hasBlockscout() ? `${BS}/${chainId}/api/v2` : null);
const bsKey = (chainId) => (BY_ID[chainId]?.explorerApi ? '' : `?apikey=${process.env.BLOCKSCOUT_API_KEY}`);

export function blockscoutHolders(chainId, address) {
  if (!bsBase(chainId)) return Promise.resolve({ error: 'no_key' });
  return cached(`bsh:${chainId}:${address.toLowerCase()}`, 5 * 60_000, async () => {
    const r = await getJson(`${bsBase(chainId)}/tokens/${address}/holders${bsKey(chainId)}`);
    if (r.error) return { error: r.error };
    return { holders: (r.data.items || []).slice(0, 20).map((i) => ({ address: i.address?.hash, is_contract: !!i.address?.is_contract })) };
  });
}

export function blockscoutAddress(chainId, address) {
  if (!bsBase(chainId)) return Promise.resolve({ error: 'no_key' });
  return cached(`bsa:${chainId}:${address.toLowerCase()}`, 60 * 60_000, async () => {
    const r = await getJson(`${bsBase(chainId)}/addresses/${address}${bsKey(chainId)}`);
    if (r.error) return { error: r.error };
    return { creator: r.data.creator_address_hash || null, creation_tx: r.data.creation_transaction_hash || r.data.creation_tx_hash || null };
  });
}
