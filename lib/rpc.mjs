// JSON-RPC client for Robinhood Chain (mainnet or testnet, from the current network context):
// serial-ish queue, timeout, retry with backoff on 429/5xx, fallback endpoints for `latest` reads.
// Logs only go to the official RPC (10M-block address ranges).
import { net } from './net.mjs';
const ep = () => net(); // endpoints of the network this read runs in
// 429 cool-down is per network: a busy testnet RPC must not slow mainnet reads
const cool = new Map();
const cs = () => { const k = net().key; if (!cool.has(k)) cool.set(k, { until: 0, strikes: 0 }); return cool.get(k); };

const MAX_INFLIGHT = 4;
let inflight = 0;
const waiters = [];

// Pacer: requests leave at least MIN_GAP ms apart, so a burst of questions never floods the RPC.
const MIN_GAP = Number(process.env.RPC_MIN_GAP_MS || 120);
let nextAt = 0;
const MAX_WAITERS = Number(process.env.RPC_MAX_QUEUE || 120);
async function slot() {
  if (inflight >= MAX_INFLIGHT) {
    // A full queue means one caller is flooding us: refuse now (503 chain_busy) instead of making everyone wait.
    if (waiters.length >= MAX_WAITERS) throw Object.assign(new Error('rpc queue full'), { retryable: true });
    await new Promise((r) => waiters.push(r));
  }
  inflight++;
  const now = Date.now();
  const at = Math.max(now, nextAt);
  nextAt = at + MIN_GAP;
  if (at > now) await sleep(at - now);
}
function release() { inflight--; const w = waiters.shift(); if (w) w(); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const stats = { calls: 0, retries: 0, fallbacks: 0 };

async function post(url, body, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (res.status === 429 || res.status >= 500) {
      const e = new Error(`HTTP ${res.status}`); e.retryable = true; e.status = res.status; throw e;
    }
    if (!res.ok) {
      const txt = (await res.text().catch(() => '')).slice(0, 160);
      const e = new Error(`HTTP ${res.status} ${new URL(url).host}: ${txt}`);
      e.retryable = url !== ep().rpc; // a fallback may reject batches; let the loop try another endpoint
      throw e;
    }
    return await res.json();
  } catch (e) {
    if (e.name === 'AbortError') { const t2 = new Error('timeout'); t2.retryable = true; throw t2; }
    if (e.cause || e.message === 'fetch failed') e.retryable = true;
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// Tests can swap the network for an in-process fake chain (scenario / "fork" tests).
let transport = null;
export function setTransport(fn) { transport = fn; }

/** Send one request or a batch (array). Returns result(s); per-call RPC errors come back as {error}. */
async function send(payload, { logs = false, official = false, timeoutMs = 12000 } = {}) {
  if (transport) return transport(payload);
  let lastErr;
  const { rpc: OFFICIAL, fallbacks: FALLBACKS } = ep(); const c = cs();
  for (let attempt = 0; attempt < 4; attempt++) {
    // Logs: official only. Reads: official first; fallbacks while cooling down or after 2 failures.
    // official: payment checks never trust a third-party node
    const useFallback = !logs && !official && FALLBACKS.length && (Date.now() < c.until || attempt >= 2);
    const url = useFallback ? FALLBACKS[attempt % FALLBACKS.length] : OFFICIAL;
    if (url !== OFFICIAL) stats.fallbacks++;
    if (logs && Date.now() < c.until) await sleep(c.until - Date.now());
    await slot();
    try {
      stats.calls++;
      // Public fallbacks reject or cap batches: fan a batch out as single calls there.
      if (url !== OFFICIAL && Array.isArray(payload)) {
        const out = await Promise.all(payload.map((p) => post(url, p, timeoutMs).catch((e) => ({ id: p.id, error: { message: e.message, transport: true } }))));
        if (out.some((x) => x.error?.transport)) throw Object.assign(new Error('fallback batch partly failed'), { retryable: true });
        return out;
      }
      const r = await post(url, payload, timeoutMs);
      if (url === OFFICIAL) c.strikes = 0;
      return r;
    } catch (e) {
      lastErr = e;
      if (!e.retryable) throw e;
      if (e.status === 429 && url === OFFICIAL) {
        c.strikes++;
        c.until = Date.now() + Math.min(60_000, 5000 * 2 ** (c.strikes - 1)); // 5s, 10s, 20s … 60s
      }
      stats.retries++;
    } finally {
      release();
    }
    await sleep((logs ? 1500 : 300) * 2 ** attempt + Math.random() * 300);
  }
  throw lastErr;
}

let id = 0;
export async function rpc(method, params = [], opts = {}) {
  const r = await send({ jsonrpc: '2.0', id: ++id, method, params }, { logs: method === 'eth_getLogs', ...opts });
  if (r.error) { const e = new Error(r.error.message || 'rpc error'); e.rpc = r.error; throw e; }
  return r.result;
}

/** Batch of [method, params]. Returns array of {result} | {error}, same order. */
export async function batch(calls, opts = {}) {
  if (!calls.length) return [];
  const base = id;
  const body = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: base + i + 1, method, params }));
  id += calls.length;
  const res = await send(body, opts);
  if (!Array.isArray(res)) throw new Error('batch not supported');
  const byId = new Map(res.map((r) => [r.id, r]));
  return body.map((b) => {
    const r = byId.get(b.id);
    return r ? (r.error ? { error: r.error } : { result: r.result }) : { error: { message: 'missing' } };
  });
}

export const ethCall = (to, data, block = 'latest') => ['eth_call', [{ to, data }, block]];

/**
 * A read session sticks to ONE endpoint, so the block number and every read pinned to it come from
 * the same node (a fallback may not have the official node's newest block yet). If that endpoint
 * fails mid-read, the caller retries the whole read with a new session.
 */
export function session() {
  if (transport) return { rpc, batch, url: 'test' };
  const { rpc: OFFICIAL, fallbacks: FALLBACKS } = ep(); const c = cs();
  const pick = () => {
    const cooling = Date.now() < c.until && FALLBACKS.length;
    return cooling ? FALLBACKS[Math.floor(Math.random() * FALLBACKS.length)] : OFFICIAL;
  };
  const url = pick();
  const isOfficial = url === OFFICIAL;
  async function go(payload) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      await slot();
      try {
        stats.calls++;
        if (!isOfficial) stats.fallbacks++;
        if (!isOfficial && Array.isArray(payload)) {
          const out = await Promise.all(payload.map((p) => post(url, p, 12000).catch((e) => ({ id: p.id, error: { message: e.message, transport: true } }))));
          if (out.some((x) => x.error?.transport)) throw Object.assign(new Error('endpoint partly failed'), { retryable: true });
          return out;
        }
        return await post(url, payload, 12000);
      } catch (e) {
        last = e;
        if (e.status === 429 && isOfficial) { c.strikes++; c.until = Date.now() + Math.min(60_000, 5000 * 2 ** (c.strikes - 1)); }
        if (!e.retryable) throw e;
        stats.retries++;
      } finally { release(); }
      await sleep(400 * 2 ** attempt);
    }
    throw Object.assign(last || new Error('endpoint failed'), { retryable: true });
  }
  return {
    url,
    async rpc(method, params = []) {
      const r = await go({ jsonrpc: '2.0', id: ++id, method, params });
      if (r.error) throw Object.assign(new Error(r.error.message || 'rpc error'), { rpc: r.error, retryable: /block|header|not available|state/i.test(r.error.message || '') });
      return r.result;
    },
    async batch(calls) {
      if (!calls.length) return [];
      const base = id;
      const body = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: base + i + 1, method, params }));
      id += calls.length;
      const res = await go(body);
      const arr = Array.isArray(res) ? res : [res];
      const byId = new Map(arr.map((r) => [r.id, r]));
      return body.map((b) => { const r = byId.get(b.id); return r ? (r.error ? { error: r.error } : { result: r.result }) : { error: { message: 'missing' } }; });
    },
  };
}
