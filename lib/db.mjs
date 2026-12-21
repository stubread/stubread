// SQLite store (node:sqlite). Keys are always (chain_id, intent, address) so more chains slot in later.
// Privacy: no IP is stored; usage is counted per SHA-256 of an anonymous install id, per day.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const J = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));

export function openDb(file = process.env.DB_FILE || join(import.meta.dirname, '..', 'data', 'carikan7.db')) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, chain_id INTEGER NOT NULL, intent TEXT NOT NULL, address TEXT NOT NULL,
      fingerprint TEXT NOT NULL, block INTEGER NOT NULL, verdict TEXT NOT NULL, findings TEXT NOT NULL,
      narrative TEXT NOT NULL, model TEXT NOT NULL, facts TEXT NOT NULL, evidence TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_validated_at INTEGER NOT NULL, last_validated_block INTEGER NOT NULL,
      superseded_by TEXT
    );
    CREATE INDEX IF NOT EXISTS reports_key ON reports(chain_id, intent, address, created_at DESC);
    CREATE TABLE IF NOT EXISTS challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, report_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      new_fingerprint TEXT NOT NULL, new_verdict TEXT NOT NULL, same_fingerprint INTEGER NOT NULL, same_verdict INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, install TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, install));
    CREATE TABLE IF NOT EXISTS stats (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind));
  `);
  const q = {
    latest: db.prepare('SELECT * FROM reports WHERE chain_id=? AND intent=? AND address=? AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1'),
    byId: db.prepare('SELECT * FROM reports WHERE id=?'),
    insert: db.prepare(`INSERT OR REPLACE INTO reports (id,chain_id,intent,address,fingerprint,block,verdict,findings,narrative,model,facts,evidence,created_at,last_validated_at,last_validated_block,superseded_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`),
    supersede: db.prepare('UPDATE reports SET superseded_by=? WHERE id=?'),
    validate: db.prepare('UPDATE reports SET last_validated_at=?, last_validated_block=? WHERE id=?'),
    history: db.prepare('SELECT id, fingerprint, block, verdict, created_at, superseded_by FROM reports WHERE chain_id=? AND intent=? AND address=? ORDER BY created_at DESC LIMIT 20'),
    challenge: db.prepare('INSERT INTO challenges (report_id,created_at,new_fingerprint,new_verdict,same_fingerprint,same_verdict) VALUES (?,?,?,?,?,?)'),
    usageGet: db.prepare('SELECT n FROM usage WHERE day=? AND install=?'),
    usageBump: db.prepare('INSERT INTO usage (day,install,n) VALUES (?,?,1) ON CONFLICT(day,install) DO UPDATE SET n=n+1'),
    stat: db.prepare('INSERT INTO stats (day,kind,n) VALUES (?,?,1) ON CONFLICT(day,kind) DO UPDATE SET n=n+1'),
    statsDay: db.prepare('SELECT kind, n FROM stats WHERE day=?'),
    statsAll: db.prepare('SELECT kind, SUM(n) n FROM stats GROUP BY kind'),
    count: db.prepare('SELECT COUNT(*) n FROM reports'),
  };
  const row2report = (r) => r && {
    id: r.id, chain_id: r.chain_id, intent: r.intent, address: r.address, fingerprint: r.fingerprint, block: r.block,
    verdict: JSON.parse(r.verdict), findings: JSON.parse(r.findings), narrative: r.narrative, model: r.model,
    facts: JSON.parse(r.facts), evidence: JSON.parse(r.evidence), created_at: r.created_at,
    last_validated_at: r.last_validated_at, last_validated_block: r.last_validated_block, superseded_by: r.superseded_by,
  };
  const today = () => new Date().toISOString().slice(0, 10);
  return {
    raw: db,
    latest: (chain, intent, address) => row2report(q.latest.get(chain, intent, address)),
    get: (id) => row2report(q.byId.get(id)),
    save(r, prevId) {
      q.insert.run(r.id, r.chain_id, r.intent, r.address, r.fingerprint, r.block, J(r.verdict), J(r.findings), r.narrative, r.model, J(r.facts), J(r.evidence), r.created_at, r.last_validated_at, r.last_validated_block);
      if (prevId && prevId !== r.id) q.supersede.run(r.id, prevId);
    },
    validate: (id, at, block) => q.validate.run(at, block, id),
    history: (chain, intent, address) => q.history.all(chain, intent, address).map((h) => ({ ...h, verdict: JSON.parse(h.verdict) })),
    challenge: (c) => q.challenge.run(c.report_id, c.created_at, c.new_fingerprint, J(c.new_verdict), c.same_fingerprint ? 1 : 0, c.same_verdict ? 1 : 0),
    usage: (install) => q.usageGet.get(today(), install)?.n || 0,
    bumpUsage: (install) => q.usageBump.run(today(), install),
    stat: (kind) => q.stat.run(today(), kind),
    stats() {
      const day = Object.fromEntries(q.statsDay.all(today()).map((r) => [r.kind, r.n]));
      const all = Object.fromEntries(q.statsAll.all().map((r) => [r.kind, Number(r.n)]));
      return { today: day, all, reports: q.count.get().n };
    },
  };
}
