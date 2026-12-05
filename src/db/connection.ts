import Database from "better-sqlite3";
import { SCHEMA } from "./schema.js";

export type DB = Database.Database;

export function openDb(path = ":memory:"): DB {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  // Databases created before groups could be deleted lack this column.
  const cols = db.prepare(`PRAGMA table_info(groups)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === "deleted_at")) db.exec(`ALTER TABLE groups ADD COLUMN deleted_at TEXT`);
  return db;
}

class Rollback extends Error {}

/**
 * Run `fn` inside a transaction and always roll it back, returning its result.
 * Every preview ("what would change if…") reuses the real write path this way,
 * so the dry run and the actual change can never drift apart.
 */
export function withRollback<T>(db: DB, fn: () => T): T {
  let result!: T;
  try {
    db.transaction(() => {
      result = fn();
      throw new Rollback();
    })();
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result;
}
