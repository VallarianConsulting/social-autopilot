// the item store. SQLite from day one a spent-approval record has to be
// single-use ATOMICALLY, and JSON files race. Node's built-in node:sqlite is used when the runtime has it.
import { DatabaseSync } from 'node:sqlite';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      record TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      signature TEXT NOT NULL,
      approved_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      spent_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS approvals_item ON approvals(item_id);
  `);
  // who approved, kept inside the approval record (columns added to older stores in place; the gate never reads them)
  const cols = db.prepare('PRAGMA table_info(approvals)').all().map((c) => c.name);
  if (!cols.includes('approved_by')) db.exec('ALTER TABLE approvals ADD COLUMN approved_by TEXT');
  if (!cols.includes('approved_at_iso')) db.exec('ALTER TABLE approvals ADD COLUMN approved_at_iso TEXT');
  return {
    db,
    path,
    close() { db.close(); },
    readItem(id) {
      const row = db.prepare('SELECT id, kind, record, updated_at FROM items WHERE id = ?').get(id);
      return row ? { id: row.id, kind: row.kind, record: JSON.parse(row.record), updated_at: row.updated_at } : null;
    },
    writeItem(id, kind, record) {
      const now = Date.now();
      db.prepare(`INSERT INTO items (id, kind, record, updated_at) VALUES (?, ?, ?, ?)
                  ON CONFLICT(id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`)
        .run(id, kind, JSON.stringify(record), now);
      return { id, kind, record, updated_at: now };
    },
    readApproval(id) {
      return db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) ?? null;
    },
    writeApproval(a) {
      db.prepare(`INSERT INTO approvals (id, item_id, payload_hash, signature, approved_at, expires_at, spent_at)
                  VALUES (?, ?, ?, ?, ?, ?, NULL)`)
        .run(a.id, a.item_id, a.payload_hash, a.signature, a.approved_at, a.expires_at);
      return a;
    },
    annotateApproval(id, by, atIso) {
      db.prepare('UPDATE approvals SET approved_by = ?, approved_at_iso = ? WHERE id = ?').run(by, atIso, id);
    },
    /** Single-use, atomically: only the call that flips spent_at from NULL wins. */
    consumeApproval(id) {
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = db.prepare('UPDATE approvals SET spent_at = ? WHERE id = ? AND spent_at IS NULL').run(now, id);
        db.exec('COMMIT');
        return res.changes === 1;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    isSpent(id) {
      const row = db.prepare('SELECT spent_at FROM approvals WHERE id = ?').get(id);
      return row ? row.spent_at !== null && row.spent_at !== undefined : null;
    },
  };
}
