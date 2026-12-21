// JSON-RPC client for Robinhood Chain (mainnet or testnet, from the current network context):
// serial-ish queue, timeout, retry with backoff on 429/5xx, fallback endpoints for `latest` reads.
// Logs only go to the official RPC (10M-block address ranges).
import { net } from './net.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
const ep = () => net(); // endpoints of the network this read runs in
// 429 cool-down is per network: a busy testnet RPC must not slow mainnet reads
const cool = new Map();
const cs = () => { const k = net().key; if (!cool.has(k)) cool.set(k, { until: 0, strikes: 0 }); return cool.get(k); };

const MAX_INFLIGHT = 4;
// Background reads (change feed, wallet guard, warm-ups) take at most MAX_BG of the slots and always queue behind
// visitors: while the official RPC rate-limits, a long background queue used to make a visitor wait minutes.
const MAX_BG = 2;
const bgAls = new AsyncLocalStorage();
/** Run fn as low-priority background work: its RPC calls yield to anyone waiting on a visitor's read. */
export const inBackground = (fn) => bgAls.run(true, fn);
let inflight = 0, bgInflight = 0;
const hiWaiters = [], loWaiters = [];

// Pacer: requests leave at least MIN_GAP ms apart, so a burst of questions never floods the RPC.
const MIN_GAP = Number(process.env.RPC_MIN_GAP_MS || 120);
let nextAt = 0;
const MAX_WAITERS = Number(process.env.RPC_MAX_QUEUE || 120);
/** Take a slot; returns whether it is a background slot (pass it back to release). */
const TRACE = process.env.RPC_TRACE === '1';
async function slot() {
  const bg = !!bgAls.getStore();
  const t0 = TRACE ? Date.now() : 0;
  while (!(inflight < MAX_INFLIGHT && (!bg || (bgInflight < MAX_BG && !hiWaiters.length)))) {
    // A full queue means one caller is flooding us: refuse now (503 chain_busy) instead of making everyone wait.
    if (hiWaiters.length + loWaiters.length >= MAX_WAITERS) throw Object.assign(new Error('rpc queue full'), { retryable: true });
    await new Promise((r) => (bg ? loWaiters : hiWaiters).push(r));
  }
  inflight++; if (bg) bgInflight++;
  const now = Date.now();
  const at = Math.max(now, nextAt);
  nextAt = at + MIN_GAP;
  if (at > now) await sleep(at - now);
  if (TRACE && Date.now() - t0 > 1000) console.log(`[rpc] ${bg ? 'bg' : 'fg'} waited ${Date.now() - t0} ms for a slot (inflight ${inflight}, bg ${bgInflight}, queue ${hiWaiters.length}+${loWaiters.length})`);
  return bg;
}
function release(bg) {
  inflight--; if (bg) bgInflight--;
  const w = hiWaiters.shift() || loWaiters.shift();
  if (w) w();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const stats = { calls: 0, retries: 0, fallbacks: 0 };

// Fallback health: a fallback that just answered 429/5xx or timed out rests for a while, so the next read
// picks a healthy one instead of failing on the same refusing node again.
const fbRest = new Map(); // url → until (ms)
const restFallback = (url, e) => { if (e?.unread || e?.status === 429 || e?.status >= 500 || e?.message === 'timeout' || e?.message === 'fallback batch partly failed' || e?.message === 'endpoint partly failed') fbRest.set(url, Date.now() + 30_000); };
// In a batch, only an EXECUTION error ("this call reverted") is an answer. Anything else (rate limit, "not able to
// process your request", missing state, internal error) means the node did not read it: treating that as "function
// not there" once dropped a stock token's implementation and every power from its receipt.
// "execution aborted (timeout = 5s)" is a node giving up, not the call reverting: timeouts never count as answers.
const EXECUTION = /revert|invalid opcode|out of gas|stack (underflow|overflow)|invalid jump/i;
const NOT_ANSWERED = /timeout|timed out|aborted|deadline|interrupt|canceled|cancelled/i;
export const isExecutionError = (e) => !!e && !NOT_ANSWERED.test(e.message || '') && (e.code === 3 || EXECUTION.test(e.message || ''));
function checkBatch(out) {
  if (Array.isArray(out) && out.some((x) => x && x.error && !x.error.transport && !isExecutionError(x.error))) {
    const bad = out.find((x) => x?.error && !isExecutionError(x.error)).error;
    throw Object.assign(new Error(`node did not answer every call (${String(bad.message || bad.code).slice(0, 80)})`), { retryable: true, unread: true });
  }
  return out;
}
function pickFallback(list, n = 0) {
  const ok = list.filter((u) => !(fbRest.get(u) > Date.now()));
  const from = ok.length ? ok : list; // all resting: rotate anyway
  return from[n % from.length];
}

async function post(url, body, timeoutMs) {
  const tp = TRACE ? Date.now() : 0;
  try { return await post0(url, body, timeoutMs); } finally { if (TRACE) { const ms = Date.now() - tp; if (ms > 1500) console.log(`[rpc] ${new URL(url).host} ${Array.isArray(body) ? 'batch' + body.length : body.method} ${ms} ms ${bgAls.getStore() ? 'bg' : 'fg'}`); } }
}
async function post0(url, body, timeoutMs) {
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
async function send(payload, { logs = false, official = false, timeoutMs = 12000, urgent = false } = {}) {
  if (transport) return transport(payload);
  let lastErr;
  const { rpc: OFFICIAL, fallbacks: FALLBACKS } = ep(); const c = cs();
  for (let attempt = 0; attempt < 4; attempt++) {
    // Logs: official only. Reads: official first; fallbacks while cooling down or after 2 failures.
    // official: payment checks never trust a third-party node
    const useFallback = !logs && !official && FALLBACKS.length && (Date.now() < c.until || attempt >= 2);
    const url = useFallback ? pickFallback(FALLBACKS, attempt) : OFFICIAL;
    if (url !== OFFICIAL) stats.fallbacks++;
    // urgent: one small query may go out once during a cool-down; retries still wait it out
    if (logs && Date.now() < c.until && !(urgent && attempt === 0)) { if (TRACE) console.log(`[rpc] logs wait ${c.until - Date.now()} ms for cool-down ${bgAls.getStore() ? 'bg' : 'fg'}`); await sleep(c.until - Date.now()); }
    const bg = await slot();
    try {
      stats.calls++;
      // Public fallbacks reject or cap batches: fan a batch out as single calls there.
      if (url !== OFFICIAL && Array.isArray(payload)) {
        const out = await Promise.all(payload.map((p) => post(url, p, timeoutMs).catch((e) => ({ id: p.id, error: { message: e.message, transport: true } }))));
        if (out.some((x) => x.error?.transport)) throw Object.assign(new Error('fallback batch partly failed'), { retryable: true });
        return checkBatch(out);
      }
      const r = checkBatch(await post(url, payload, timeoutMs));
      if (url === OFFICIAL) c.strikes = 0;
      return r;
    } catch (e) {
      lastErr = e;
      if (url !== OFFICIAL) restFallback(url, e);
      if (!e.retryable) throw e;
      if (e.status === 429 && url === OFFICIAL) {
        c.strikes++;
        c.until = Date.now() + Math.min(60_000, 5000 * 2 ** (c.strikes - 1)); // 5s, 10s, 20s … 60s
      }
      stats.retries++;
    } finally {
      release(bg);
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
    return cooling ? pickFallback(FALLBACKS, Math.floor(Math.random() * FALLBACKS.length)) : OFFICIAL;
  };
  const url = pick();
  const isOfficial = url === OFFICIAL;
  async function go(payload) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      const bg = await slot();
      try {
        stats.calls++;
        if (!isOfficial) stats.fallbacks++;
        if (!isOfficial && Array.isArray(payload)) {
          const out = await Promise.all(payload.map((p) => post(url, p, 12000).catch((e) => ({ id: p.id, error: { message: e.message, transport: true } }))));
          if (out.some((x) => x.error?.transport)) throw Object.assign(new Error('endpoint partly failed'), { retryable: true });
          return checkBatch(out);
        }
        return checkBatch(await post(url, payload, 12000));
      } catch (e) {
        last = e;
        if (!isOfficial) restFallback(url, e);
        if (e.status === 429 && isOfficial) { c.strikes++; c.until = Date.now() + Math.min(60_000, 5000 * 2 ** (c.strikes - 1)); }
        if (!e.retryable) throw e;
        stats.retries++;
      } finally { release(bg); }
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
      // one error object instead of a list, or an answer missing for some call: the node did not read them all
      if (!Array.isArray(res)) throw Object.assign(new Error(`node answered the batch with ${String(res?.error?.message || 'no list').slice(0, 80)}`), { retryable: true, unread: true });
      const byId = new Map(res.map((r) => [r?.id, r]));
      if (body.some((b) => !byId.has(b.id))) throw Object.assign(new Error('node left calls of the batch unanswered'), { retryable: true, unread: true });
      return checkBatch(body.map((b) => { const r = byId.get(b.id); return r.error ? { error: r.error } : { result: r.result }; }));
    },
  };
}
