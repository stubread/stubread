// Watch a token for control changes: a notification on this device when its code, owner or powers change.
// No account and no wallet: the browser's push subscription is the only identity, kept on our server with the
// tokens it watches (max 10). The list is mirrored in localStorage so buttons show the right state instantly.
const KEY = 'sr_watch';
const local = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const save = (l) => { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch {} };
const k = (net, a) => `${net === 'testnet' ? 'testnet' : 'mainnet'}:${String(a).toLowerCase()}`;
export const isWatched = (address, net) => local().includes(k(net, address));
export const watchCount = () => local().length;

export function support() {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return { ok: true };
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return { ok: false, why: 'On iPhone: Share → Add to Home Screen, open Stubread from there, then tap Watch.' };
  return { ok: false, why: 'This browser can’t show alerts. Follow t.me/stubread for control changes instead.' };
}

const keyBytes = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
async function subscription(create) {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  let s = await reg.pushManager.getSubscription();
  if (!s && create) {
    const { key } = await (await fetch('/api/push/key')).json();
    s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  }
  return s;
}
async function call(op, sub, address, net) {
  const res = await fetch('/api/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, sub: sub.toJSON(), address, net }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error || 'failed'), { code: j.error || 'failed' });
  save(j.watching.map((w) => k(w.net, w.address)));
  return j;
}

export async function setWatch(address, net, on) {
  if (on && (await Notification.requestPermission()) !== 'granted') throw Object.assign(new Error('denied'), { code: 'denied' });
  let sub;
  try { sub = await subscription(on); } catch (e) { throw Object.assign(e, { code: 'push_refused' }); }
  if (!sub) { save(local().filter((x) => x !== k(net, address))); return; }
  return call(on ? 'add' : 'remove', sub, address, net);
}

/** Call cb({ title, body, url }) when a watched token's alert arrives while this page is open. */
export function onPush(cb) {
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'stubread:push') cb(e.data); });
}

/** On page load: if this browser already allowed alerts, refresh the mirrored list from the server. */
export async function syncWatch() {
  if (!support().ok || Notification.permission !== 'granted') return;
  const sub = await subscription(false).catch(() => null);
  if (sub) await call('list', sub).catch(() => {});
  else save([]);
}

const WHY = {
  denied: 'Notifications are blocked for this site. Allow them in your browser’s site settings, then tap again.',
  watch_full: 'This browser already watches 10 tokens. Stop one first.',
  push_refused: 'Your browser refused push. In Brave: Settings → Privacy → turn on “Use Google services for push messaging”.',
  rate_limited: 'Too many taps. Try again in a minute.',
  push_unreachable: 'Your browser’s push service didn’t answer. Try again in a minute.',
  read_first: 'Read this token once first, then watch it.',
};

/** Wire a button (and an optional message line) to the token target() returns: { address, net, symbol }. */
export function mountWatch(btn, msg, target, { idle = 'Watch for changes', on = 'Watching · Stop', track = () => {} } = {}) {
  const say = (t) => { if (msg) msg.textContent = t; };
  const paint = () => {
    const t = target();
    btn.hidden = !t;
    if (!t) return;
    const w = isWatched(t.address, t.net);
    btn.setAttribute('aria-pressed', String(w));
    btn.textContent = w ? on : idle;
  };
  btn.onclick = async () => {
    const t = target();
    if (!t) return;
    const s = support();
    if (!s.ok) { say(s.why); return; }
    const want = !isWatched(t.address, t.net);
    btn.setAttribute('aria-busy', 'true');
    try {
      await setWatch(t.address, t.net, want);
      if (want) track();
      say(want ? `Watching ${t.symbol || 'this token'}. You’ll get a notification on this device if its code, owner or powers change.` : `Stopped watching ${t.symbol || 'this token'}.`);
    } catch (e) { say(WHY[e.code] || 'Couldn’t change the watch. Try again.'); }
    finally { btn.removeAttribute('aria-busy'); paint(); }
  };
  paint();
  return { paint };
}
