import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

export function openDatabase(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(dataDir, 'uploads'), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, 'neaweb.sqlite'));
  chmodSync(join(dataDir, 'neaweb.sqlite'), 0o600);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, password_hash TEXT,
      role TEXT NOT NULL CHECK(role IN ('admin','member','visitor')) DEFAULT 'visitor',
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      profile_id INTEGER UNIQUE REFERENCES profiles(id), created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS reset_tokens (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY, profile_id INTEGER NOT NULL REFERENCES profiles(id),
      kind TEXT NOT NULL CHECK(kind IN ('photo','resume')), mime TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER REFERENCES users(id),
      action TEXT NOT NULL, target TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );`);
  if (!db.prepare('SELECT version FROM schema_version').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const seed = JSON.parse(readFileSync(new URL('./seed.json', import.meta.url), 'utf8'));
      const insert = db.prepare('INSERT INTO profiles(id,data,updated_at) VALUES(?,?,?)');
      for (const { id, ...data } of seed) insert.run(id, JSON.stringify(data), Date.now());
      db.prepare('INSERT INTO schema_version VALUES(1)').run();
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return db;
}
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function profileRecord(row) {
  if (!row) return null;
  const data = JSON.parse(row.data);
  return { ...data, visibility: Object.fromEntries(optionalFields.map(key => [key, data.visibility?.[key] !== false])), id: row.id, version: row.version };
}
export const optionalFields = ['bio', 'achievements', 'website', 'publicEmail', 'photo', 'resume'];
export function publicProfile(p) {
  const { education, research, visibility, version, ...visible } = p;
  for (const key of optionalFields) if (visibility?.[key] === false) visible[key] = '';
  return visible;
}
export function profiles(db) {
  return db.prepare('SELECT * FROM profiles').all().map(profileRecord)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}
export function audit(db, actor, action, target) {
  db.prepare('INSERT INTO audit(actor_id,action,target,created_at) VALUES(?,?,?,?)')
    .run(actor ?? null, action, String(target), Date.now());
}
