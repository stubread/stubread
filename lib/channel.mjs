// Public Telegram channel (t.me/stubread). Few posts, each worth opening:
//   control change   — someone's power over a token moved; posted only after a second, independent read agrees
//   new pool + power — a new token with real liquidity where an account can still mint, replace the code, freeze…
//   same symbol      — a new token using the symbol of a token we already know (a copy is the usual reason)
//   digest           — every few hours, one post listing the other new pools (no powers found), not one post each
// Off until TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL (e.g. @stubread) are set. Plain text only (no parse mode),
// token symbols and pool names reduced to letters/digits, so a token's own name can't inject links or formatting.
import { changes, listed, controlKey } from './feed.mjs';

const MAX_PER_RUN = 6;
const MAX_PER_HOUR = Number(process.env.CHANNEL_MAX_PER_HOUR || 8);
const BIG_LIQ = Number(process.env.CHANNEL_MIN_LIQ_USD || 10_000);
const DIGEST_S = Number(process.env.CHANNEL_DIGEST_HOURS || 6) * 3600;
const CONFIRM_AFTER_S = 90;          // the second read happens at least this long after the change was seen
const GIVE_UP_S = 6 * 3600;          // a change nobody could confirm in this long is dropped, not posted late
const DISCLAIMER = 'Not financial advice. Not an audit.';

// letters, digits, space, _ and - only: no '.', so a token's name can never form a hostname Telegram would auto-link
const clean = (s) => String(s || '').replace(/[^\p{L}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 20) || 'Token';
// pool names like "PEARL / WETH 0.01%": '/' and a fee such as 0.01% are kept; any other '.' goes, so no hostname can form
const cleanPair = (s) => {
  // the fee is parsed strictly off the end and added back by us; the rest goes through clean()'s strict set (no '.')
  const m = /^(.*?)\s+(\d{1,2}(?:\.\d{1,4})?)%$/.exec(String(s || '').trim());
  const name = String(m ? m[1] : s || '').replace(/[^\p{L}\p{N} _\/-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 24) || 'pool';
  return m ? `${name} ${m[2]}%` : name;
};
const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');
const num = (n) => Number(n || 0).toLocaleString('en-US');
const short = (a) => (/^0x[0-9a-fA-F]{40}$/.test(a || '') ? a.slice(0, 6) + '…' + a.slice(-4) : '');
// our own finding sentences only ever hold short addresses, numbers and fixed words; still, no hostname may form
const safe = (t) => String(t || '').replace(/([A-Za-z0-9])\.(?=[A-Za-z])/g, '$1 ').slice(0, 160);
const ago = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
const plainRole = (r) => (/grant roles/i.test(r) ? 'can hand out powers' : /proxy admin|upgrader|upgradeTo|^beacon$/i.test(r) ? 'can replace the code' : /^owner\(\)$/.test(r) ? 'owner' : /defaultAdmin|DEFAULT_ADMIN/.test(r) ? 'admin' : r);

export const channelOn = (env = process.env) => !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHANNEL);

export function changePost(c, origin) {
  return [
    `🔁 Control changed: ${clean(c.symbol)}`,
    ...c.what.map((w) => '• ' + safe(w)),
    `Before: ${safe(c.prev_verdict?.text)}`,
    `Now: ${safe(c.verdict?.text)}`,
    `Token ${short(c.address)} · block ${num(c.block)} · confirmed by a second read`,
    `${origin}/r/${c.id}`,
    DISCLAIMER,
  ].join('\n');
}

export function powersPost(l, origin) {
  const who = (l.who || []).slice(0, 2).map((c) => `• ${short(c.who)} ${plainRole(c.role)}`);
  return [
    `🆕 New pool, control still held: ${clean(l.symbol)}`,
    `${cleanPair(l.pair)} · ${usd(l.liq)} liquidity`,
    ...(l.flags || []).slice(0, 3).map((f) => '• ' + safe(f)),
    ...(who.length ? ['Who:', ...who] : []),
    `Token ${short(l.address)} · read at block ${num(l.block)}`,
    `${origin}/r/${l.id}`,
    DISCLAIMER,
  ].join('\n');
}

export function sameSymbolPost(l, older, origin, now = Math.floor(Date.now() / 1000)) {
  return [
    `🪞 Same symbol, different token: ${clean(l.symbol)}`,
    `New: ${short(l.address)} · ${cleanPair(l.pair)} · ${usd(l.liq)} liquidity`,
    `Already seen: ${short(older.address)}, first read here ${ago(now - older.at)} ago`,
    `Match the full address before you trade. First read of the new one: ${safe(l.verdict?.text)}`,
    `${origin}/r/${l.id}`,
    DISCLAIMER,
  ].join('\n');
}

export function digestPost(rows, hours, origin) {
  const top = [...rows].sort((a, b) => b.liq - a.liq);
  const list = top.slice(0, 12).map((l) => `${clean(l.symbol)} ${usd(l.liq)}`);
  return [
    `📋 New pools, last ${hours} h: ${rows.length} read, no privileged powers found in standard checks`,
    list.join(' · ') + (top.length > 12 ? ` · +${top.length - 12} more` : ''),
    `Each one has a receipt: ${origin}/#changes`,
    DISCLAIMER,
  ].join('\n');
}

/** The oldest other token with the same symbol (case-insensitive) that was read here before `l`, or null. */
function olderSameSymbol(db, l) {
  const sym = String(l.symbol || '').trim().toLowerCase();
  if (!sym || sym.length < 2) return null;
  const r = db.raw.prepare(`SELECT address, MIN(created_at) AS at FROM reports WHERE chain_id = 4663 AND intent IN ('contract_risk','renounce_status')
    AND lower(json_extract(facts, '$.token.symbol')) = ? AND lower(address) <> ? AND created_at < ? GROUP BY address ORDER BY at ASC LIMIT 1`)
    .get(sym, String(l.address).toLowerCase(), l.read_at);
  return r ? { address: r.address, at: r.at } : null;
}

const hasPowers = (l) => l.verdict?.tone === 'flag' && (l.flags || []).length > 0;

/**
 * One run: confirm and post control changes, classify new pools, post the digest when due.
 * confirm(change) -> { facts, block } from a fresh read that does not touch the cache; throws when the chain can't be read.
 */
export async function postChannel({ db, origin, env = process.env, fetchImpl = fetch, confirm = null, log = () => {}, now = Math.floor(Date.now() / 1000), pauseMs = 1200 }) {
  if (!channelOn(env)) return 0;
  const kvs = (k) => db.raw.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v || '';
  const kv = (k) => Number(kvs(k) || 0);
  const setKv = (k, v) => db.raw.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run(k, String(v));
  const curC = kv('tg_cursor_changes'), curL = kv('tg_cursor_listed');
  if (!curC || !curL) { setKv('tg_cursor_changes', now); setKv('tg_cursor_listed', now); setKv('tg_digest_at', now); return 0; } // first run: no backlog
  if (!kv('tg_digest_at')) setKv('tg_digest_at', now);

  // hourly budget, so a busy hour can never flood the channel
  const [hStart, hCount] = (kvs('tg_hour') || '0:0').split(':').map(Number);
  const hourAt = now - hStart < 3600 ? hStart : now;
  let used = now - hStart < 3600 ? hCount : 0, sent = 0;
  const budget = () => Math.min(MAX_PER_RUN - sent, MAX_PER_HOUR - used);

  // 'ok' | 'retry' (rate limit, server error, no answer: keep the cursor) | 'drop' (Telegram refused this text for good)
  const send = async (text, url) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      // the preview card is pinned to our own page, whatever else the text contains
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHANNEL, text, link_preview_options: { url, prefer_large_media: false } }),
    }).catch(() => null);
    if (!res?.ok) {
      log(`telegram answered ${res?.status || 'nothing'}`);
      return res && res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 401 && res.status !== 403 ? 'drop' : 'retry';
    }
    sent++; used++; setKv('tg_hour', `${hourAt}:${used}`);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs)); // stay far under Telegram's per-channel rate
    return 'ok';
  };

  // 1. control changes, oldest first; each one re-read before it is posted
  const due = changes(db, 4663, { days: 3, limit: 50 }).filter((c) => c.at > curC).sort((a, b) => a.at - b.at);
  for (const c of due) {
    if (budget() <= 0) break;
    if (now - c.at < CONFIRM_AFTER_S) break;              // too fresh: the next run confirms it
    let post = false;
    if (now - c.at <= GIVE_UP_S) {
      if (!confirm) post = true;
      else {
        const r = await Promise.resolve().then(() => confirm(c)).catch(() => null);
        if (!r || !r.facts || !(r.block >= c.block)) break;  // chain unreadable or a lagging node: try again next run
        post = controlKey(r.facts) === c.control;
        if (!post) log(`not posted: ${clean(c.symbol)} did not hold on a second read`);
      }
    }
    if (post && (await send(changePost(c, origin), `${origin}/r/${c.id}`)) === 'retry') break;
    setKv('tg_cursor_changes', c.at);
  }

  // 2. new pools read since the cursor: powers and same-symbol tokens get their own post; the rest wait for the digest
  const fresh = listed(db, 4663, { days: 2, limit: 100 }).filter((l) => l.read_at > curL && l.liq >= BIG_LIQ).sort((a, b) => a.read_at - b.read_at);
  for (const l of fresh) {
    const older = olderSameSymbol(db, l);
    const text = older ? sameSymbolPost(l, older, origin, now) : hasPowers(l) ? powersPost(l, origin) : null;
    if (text && budget() <= 0) break;
    if (text && (await send(text, `${origin}/r/${l.id}`)) === 'retry') break;
    setKv('tg_cursor_listed', l.read_at);
  }

  // 3. the digest: every quiet new pool since the last one, in a single post
  const lastDigest = kv('tg_digest_at');
  if (now - lastDigest >= DIGEST_S && budget() > 0) {
    const upTo = kv('tg_cursor_listed');
    const quiet = listed(db, 4663, { days: 2, limit: 200 })
      .filter((l) => l.read_at > lastDigest && l.read_at <= upTo && l.liq >= BIG_LIQ && !hasPowers(l) && !olderSameSymbol(db, l));
    if (!quiet.length) setKv('tg_digest_at', now);
    else if ((await send(digestPost(quiet, Math.max(1, Math.round((now - lastDigest) / 3600)), origin), `${origin}/#changes`)) !== 'retry') setKv('tg_digest_at', now);
  }

  if (sent) log(`${sent} posts`);
  return sent;
}
