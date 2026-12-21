// Public Telegram channel: every control change, and every new token with real liquidity, posted once with its receipt.
// Off until TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL (e.g. @stubread) are set. Plain text only (no parse mode),
// token symbols reduced to letters/digits, so a token's own name can't inject links or formatting.
import { changes, listed } from './feed.mjs';

const MAX_PER_RUN = 8;
const BIG_LIQ = Number(process.env.CHANNEL_MIN_LIQ_USD || 10_000);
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

export const channelOn = (env = process.env) => !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHANNEL);

export function changePost(c, origin) {
  return [`${clean(c.symbol)}: ${c.what[0]}`, ...c.what.slice(1), `Now: ${c.verdict?.text || ''}`, `Read at block ${c.block}.`, `${origin}/r/${c.id}`, 'Not financial advice. Not an audit.'].join('\n');
}
export function listedPost(l, origin) {
  return [`New pool: ${clean(l.symbol)} (${cleanPair(l.pair)}, ${usd(l.liq)} liquidity)`, `First read: ${l.verdict?.text || ''}`, `${origin}/r/${l.id}`, 'Not financial advice. Not an audit.'].join('\n');
}

export async function postChannel({ db, origin, env = process.env, fetchImpl = fetch, log = () => {} }) {
  if (!channelOn(env)) return 0;
  const kv = (k) => Number(db.raw.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v || 0);
  const setKv = (k, v) => db.raw.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').run(k, String(v));
  const now = Math.floor(Date.now() / 1000);
  const curC = kv('tg_cursor_changes'), curL = kv('tg_cursor_listed');
  if (!curC || !curL) { setKv('tg_cursor_changes', now); setKv('tg_cursor_listed', now); return 0; } // first run: no backlog
  const posts = [
    ...changes(db, 4663, { days: 3, limit: 50 }).filter((c) => c.at > curC).map((c) => ({ at: c.at, kind: 'c', url: `${origin}/r/${c.id}`, text: changePost(c, origin) })),
    // new pools are keyed on when we read them (the pool's own time can be up to a pass older than the cursor)
    ...listed(db, 4663, { days: 2, limit: 50 }).filter((l) => l.read_at > curL && l.liq >= BIG_LIQ).map((l) => ({ at: l.read_at, kind: 'l', url: `${origin}/r/${l.id}`, text: listedPost(l, origin) })),
  ].sort((a, b) => a.at - b.at).slice(0, MAX_PER_RUN);
  let sent = 0;
  for (const p of posts) {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      // the preview card is pinned to our own receipt, whatever else the text contains
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHANNEL, text: p.text, link_preview_options: { url: p.url, prefer_large_media: false } }),
    }).catch(() => null);
    if (!res?.ok) { log(`channel: telegram answered ${res?.status || 'nothing'}`); break; } // keep the cursor: retried next run
    setKv(p.kind === 'c' ? 'tg_cursor_changes' : 'tg_cursor_listed', p.at);
    sent++;
    await new Promise((r) => setTimeout(r, 1200)); // stay far under Telegram's per-channel rate
  }
  if (sent) log(`channel: ${sent} posts`);
  return sent;
}
