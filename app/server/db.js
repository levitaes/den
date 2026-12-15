// db.js — database boot: open, schema, migrations (in that order — a fresh db has
// no tables to alter yet), the legacy links-username migration, and shared writers.
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { DB_PATH } from "./env.js";
import { readConfig } from "./http.js";

export const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode=WAL;");

db.exec(`
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS links(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL, url TEXT NOT NULL, description TEXT DEFAULT '',
  favorite INTEGER DEFAULT 0, tags TEXT DEFAULT '',
  added_by TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL, title TEXT NOT NULL, body TEXT DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  pinned INTEGER DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reading(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL, url TEXT NOT NULL, title TEXT DEFAULT '',
  added_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reading_archive(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL, url TEXT NOT NULL, title TEXT DEFAULT '',
  added_at INTEGER NOT NULL, archived_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS note_images(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL,
  filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tags(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(username, name));
CREATE TABLE IF NOT EXISTS note_hist(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL, username TEXT NOT NULL,
  body TEXT NOT NULL, ts INTEGER NOT NULL);
`);

// migrations: must run after the schema above — a fresh db has no tables to alter yet
try { db.exec("ALTER TABLE notes ADD COLUMN deleted_at INTEGER"); } catch {}   // trash: soft-deleted notes, purged after 30 days
try { db.exec("ALTER TABLE notes ADD COLUMN toc INTEGER DEFAULT 1"); } catch {}   // per-note table-of-contents checkbox; on by default
try { db.exec("ALTER TABLE links ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}    // universal pins (f)
try { db.exec("ALTER TABLE reading ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE reading_archive ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE tags ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}

// legacy: links table predates multi-user — existing rows go to the first whitelisted user
{
  const cols = db.query("PRAGMA table_info(links)").all().map(c => c.name);
  if (!cols.includes("username")) {
    db.exec("ALTER TABLE links ADD COLUMN username TEXT NOT NULL DEFAULT ''");
    const first = Object.keys(readConfig().users || {})[0];
    if (first) db.query("UPDATE links SET username=? WHERE username=''").run(first);
    console.log("migrated links table: username column added");
  }
}

// reading list sweep: move expired items to archive
export function sweep() {
  const now = Date.now();
  db.exec(`
    INSERT INTO reading_archive(username, url, title, added_at, archived_at)
      SELECT username, url, title, added_at, ${now} FROM reading WHERE expires_at <= ${now};
    DELETE FROM reading WHERE expires_at <= ${now};`);
  db.query("DELETE FROM sessions WHERE expires<=?").run(now);   // expired sessions ride the sweep — the table would grow forever otherwise
}

// every tag used on a link/note becomes a "folder"
export function ensureTags(username, tagsStr) {
  const ins = db.prepare("INSERT OR IGNORE INTO tags(username,name,created_at) VALUES(?,?,?)");
  for (const t of String(tagsStr || "").split(",")) {
    const name = t.trim().slice(0, 100);
    if (name) ins.run(username, name, Date.now());
  }
}
