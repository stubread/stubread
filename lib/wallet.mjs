// Wallet holdings, read-only: which known Robinhood Chain tokens does this address hold right now?
// The official RPC can't list a wallet's tokens (log queries without a token address are capped at 30,000 blocks),
// so we check balanceOf at one pinned block against a candidate list:
//   1. tokens with trading pools on GeckoTerminal (network "robinhood"), refreshed hourly
//   2. every token anyone has already read here (receipts table)
// The answer says how many tokens were checked, so a missing token is never presented as "not held".
import { session, ethCall } from './rpc.mjs';
import { isAddress, checksum, pad32, wordToBigInt, decodeString, selector } from './hex.mjs';
import { sanitizeLabel } from './narrate.mjs';
import { net, withNet } from './net.mjs';

const SEL = { balanceOf: selector('balanceOf(address)'), decimals: selector('decimals()'), symbol: selector('symbol()'), name: selector('name()') };
const GT_PAGES = Number(process.env.GT_POOL_PAGES || 5);
const CANDIDATE_TTL_MS = 60 * 60 * 1000;
const CHUNK = 25;
const RECEIPT_CAP = 1000;

let candidates = { at: 0, list: [], source: '', partial: false };
let loading = null;
const meta = new Map(); // 'chainId:token' -> { symbol, name, decimals }

export async function getJson(url, timeoutMs = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    return res.ok ? await res.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

/** Token addresses from GeckoTerminal pools (public API, ~30 calls/min: we make GT_PAGES calls per hour). */
async function poolTokens() {
  const out = new Set();
  let partial = false;
  for (let page = 1; page <= GT_PAGES; page++) {
    // The public API limits per IP and our IP is shared: on a refusal wait and try the page again, twice.
    let j = null;
    for (let tryNo = 0; tryNo < 3 && !j; tryNo++) {
      if (tryNo) await new Promise((r) => setTimeout(r, 15_000 * tryNo));
      j = await getJson(`https://api.geckoterminal.com/api/v2/networks/robinhood/pools?page=${page}`);
    }
    if (!j) { partial = true; break; }
    if (!j.data?.length) break;
    for (const p of j.data) for (const side of ['base_token', 'quote_token']) {
      const id = p.relationships?.[side]?.data?.id || '';
      const a = id.split('_')[1];
      if (isAddress(a) && !/^0x0{40}$/i.test(a)) out.add(a.toLowerCase());
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  out.partial = partial;
  return out;
}

/** Candidate list = pool tokens ∪ tokens already read here. Cached for an hour; one load at a time. */
export async function candidateTokens(db) {
  const chain = net().id;
  const fromReceipts = () => {
    // Only contracts that answered as tokens, most recently asked first, capped: junk asks can't grow every wallet scan.
    try {
      return db.raw.prepare(`SELECT address, MAX(created_at) t FROM reports WHERE chain_id = ${chain} AND intent IN ('contract_risk','renounce_status','holder_concentration')
        AND json_extract(facts, '$.token.symbol') IS NOT NULL GROUP BY address ORDER BY t DESC LIMIT ${RECEIPT_CAP}`).all().map((r) => r.address.toLowerCase());
    } catch { return []; }
  };
  if (net().explorerApi) return { list: fromReceipts(), source: 'receipts' }; // testnet: the explorer list is added per wallet
  // a list cut short by the pool API's limit is refreshed after 5 minutes instead of an hour
  const ttl = candidates.partial ? 5 * 60_000 : CANDIDATE_TTL_MS;
  if (Date.now() - candidates.at < ttl && candidates.list.length) {
    const set = new Set([...candidates.list, ...fromReceipts()]);
    return { list: [...set], source: candidates.source };
  }
  loading ??= (async () => {
    const pools = await poolTokens();
    // never replace a fuller list with a shorter one from a refused refresh
    const list = pools.partial && candidates.list.length > pools.size ? [...new Set([...candidates.list, ...pools])] : [...pools];
    candidates = { at: list.length ? Date.now() : 0, list, source: list.length ? 'pools+receipts' : 'receipts', partial: pools.partial };
    loading = null;
  })();
  await loading;
  return { list: [...new Set([...candidates.list, ...fromReceipts()])], source: candidates.source };
}

function format(raw, decimals) {
  if (decimals == null) return raw.toString();
  const d = BigInt(10) ** BigInt(decimals);
  const whole = raw / d, frac = raw % d;
  const f = frac.toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (f ? '.' + f : '');
}

/** Balances of every candidate token for `owner`, all read at the same block on one RPC endpoint. */
export function walletTokens(owner, db, netKey = 'mainnet') {
  return withNet(netKey, () => walletTokensIn(owner, db));
}
/** On a network with an open explorer API (testnet) the explorer names the wallet's tokens; we still read every balance ourselves. */
// Mainnet: the same list through Blockscout PRO when BLOCKSCOUT_API_KEY is set (the key never leaves the server).
const explorerList = () => net().explorerApi
  ? (owner) => `${net().explorerApi}/addresses/${owner}/tokens?type=ERC-20`
  : process.env.BLOCKSCOUT_API_KEY ? (owner) => `https://api.blockscout.com/${net().id}/api/v2/addresses/${owner}/tokens?type=ERC-20&apikey=${process.env.BLOCKSCOUT_API_KEY}` : null;
// owner -> { at, list }: at most 60 s, like every other copy of a wallet address (privacy page); swept every 30 s
const exCache = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of exCache) if (now - v.at > 60_000) exCache.delete(k); }, 30_000).unref();
async function explorerTokens(owner) {
  const k = `${net().id}:${owner.toLowerCase()}`, c = exCache.get(k);
  if (c && Date.now() - c.at < 60_000) return c.list;
  const list = await explorerTokensFresh(owner);
  exCache.set(k, { at: Date.now(), list });
  if (exCache.size > 2000) exCache.delete(exCache.keys().next().value);
  return list;
}
async function explorerTokensFresh(owner) {
  const j = await getJson(explorerList()(owner));
  return (j?.items || []).map((i) => i.token?.address_hash || i.token?.address).filter((a) => isAddress(a)).map((a) => a.toLowerCase()).slice(0, 300);
}
async function walletTokensIn(owner, db) {
  if (!isAddress(owner)) return { error: 'bad_address' };
  let { list, source } = await candidateTokens(db);
  const known = new Set(list);
  if (explorerList()) {
    const ex = await explorerTokens(owner).catch(() => []);
    // tokens with a pool or a receipt come first; explorer-only ones (airdropped junk included) after them
    if (ex.length) { list = [...new Set([...list, ...ex])]; source = 'explorer+receipts'; }
  }
  const S = session();
  const block = await S.rpc('eth_blockNumber', []);
  const ownerWord = pad32(owner).slice(2);
  const held = [];
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    const res = await S.batch(chunk.map((t) => ethCall(t, SEL.balanceOf + ownerWord, block)));
    res.forEach((r, k) => {
      const v = r.result && r.result !== '0x' ? wordToBigInt(r.result) : null;
      if (v && v > 0n) held.push({ address: chunk[k], raw: v });
    });
  }
  // Token metadata for what is held (cached; names don't change between reads).
  const mk = (a) => `${net().id}:${a}`;
  const need = held.filter((h) => !meta.has(mk(h.address)));
  for (let i = 0; i < need.length; i += 8) {
    const chunk = need.slice(i, i + 8);
    const res = await S.batch(chunk.flatMap((h) => [ethCall(h.address, SEL.symbol, block), ethCall(h.address, SEL.name, block), ethCall(h.address, SEL.decimals, block)]));
    chunk.forEach((h, k) => {
      const [s, n, d] = res.slice(k * 3, k * 3 + 3);
      const dec = d.result && d.result !== '0x' ? Number(wordToBigInt(d.result)) : null;
      meta.set(mk(h.address), { symbol: s.result ? sanitizeLabel(decodeString(s.result) || '', 20) || null : null, name: n.result ? sanitizeLabel(decodeString(n.result) || '', 60) || null : null, decimals: dec != null && dec <= 36 ? dec : null });
    });
  }
  const tokens = held.map((h) => {
    const m = meta.get(mk(h.address)) || {};
    // unlisted = no pool and never read here: often an airdrop the owner never asked for, so it goes last
    return { address: checksum(h.address), symbol: m.symbol || null, name: m.name || null, decimals: m.decimals, balance: h.raw.toString(), amount: format(h.raw, m.decimals), unlisted: !known.has(h.address) };
  }).sort((a, b) => (a.unlisted - b.unlisted) || String(a.symbol || '~').localeCompare(String(b.symbol || '~')));
  return { owner: checksum(owner), chain_id: net().id, network: net().key, block: Number(block), checked: list.length, source, tokens: tokens.slice(0, 40), more: Math.max(0, tokens.length - 40) };
}
