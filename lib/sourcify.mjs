// Sourcify v2 lookup (free, no key). Returns null when not verified, throws only on network trouble.
const BASE = process.env.SOURCIFY_URL || 'https://sourcify.dev/server';

export async function sourcify(chainId, address, { timeoutMs = 6000 } = {}) {
  if (process.env.OFFLINE_SOURCES === '1') return { verified: null, error: 'offline' };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/v2/contract/${chainId}/${address}?fields=deployment,compilation`, { signal: ctl.signal });
    if (res.status === 404) return { verified: false };
    if (!res.ok) return { verified: null, error: `HTTP ${res.status}` };
    const j = await res.json();
    if (!j.match) return { verified: false };
    const d = j.deployment || {};
    return {
      verified: true,
      match: j.match, // exact_match | match
      contractName: j.compilation?.name || null,
      compiler: j.compilation?.compilerVersion || null,
      deployment: d.transactionHash ? { tx: d.transactionHash, block: Number(d.blockNumber), deployer: d.deployer } : null,
    };
  } catch (e) {
    return { verified: null, error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(t);
  }
}
