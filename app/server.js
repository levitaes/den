// levitaes dashboard — single-file Bun server: static SPA + JSON API + SQLite.
// Auth: whitelist in config.json (scrypt hashes), session cookie (session_days).
import { Database } from "bun:sqlite";
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync, unlinkSync, statfsSync } from "node:fs";
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { join, extname, normalize } from "node:path";

const APP = "/app";
const PUBLIC = join(APP, "public");
const DB_PATH = process.env.DB_PATH || "/data/dashboard.db";
const PORT = 3000;
const READING_TTL_MS = 30 * 86400 * 1000; // reading list: archive after 30 days

const readConfig = () => JSON.parse(readFileSync(join(APP, "config.json"), "utf8"));

const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode=WAL;");
try { db.exec("ALTER TABLE notes ADD COLUMN deleted_at INTEGER"); } catch {}   // trash: soft-deleted notes, purged after 30 days
// universal pins (f): every collection can pin entries to the top of their list
try { db.exec("ALTER TABLE links ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE reading ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE reading_archive ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE tags ADD COLUMN pinned INTEGER DEFAULT 0"); } catch {}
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

// migrate: notes table gains tags column
{
  const cols = db.query("PRAGMA table_info(notes)").all().map(c => c.name);
  if (!cols.includes("tags")) db.exec("ALTER TABLE notes ADD COLUMN tags TEXT NOT NULL DEFAULT ''");
}

const UPLOADS = "/data/uploads";
mkdirSync(UPLOADS, { recursive: true });
const IMG_MIMES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const IMG_MAX = 5 * 1024 * 1024;

// ---- per-user link seeding from CSV ----
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// migrate: links table gains username; existing rows go to the first whitelisted user
{
  const cols = db.query("PRAGMA table_info(links)").all().map(c => c.name);
  if (!cols.includes("username")) {
    db.exec("ALTER TABLE links ADD COLUMN username TEXT NOT NULL DEFAULT ''");
    const first = Object.keys(readConfig().users || {})[0];
    if (first) db.query("UPDATE links SET username=? WHERE username=''").run(first);
    console.log("migrated links table: username column added");
  }
}

function ensureUserLinks(username) {
  const count = db.query("SELECT COUNT(*) AS c FROM links WHERE username=?").get(username).c;
  if (count > 0) return;
  const seedFile = "/seed/internet-entries.csv";
  if (!existsSync(seedFile)) return;
  const rows = parseCSV(readFileSync(seedFile, "utf8"));
  const ins = db.prepare("INSERT INTO links(username, name, url, description, favorite, added_by, created_at) VALUES(?,?,?,?,0,'seed',?)");
  const now = Date.now();
  let n = 0;
  for (const r of rows.slice(1)) {
    const [name, url, description] = r;
    if (name && url && /^https?:\/\//.test(url)) { ins.run(username, name, url, description || "", now + n++); }
  }
  console.log(`seeded ${n} links from CSV for user ${username}`);
}

// fetch a page's <title> for the reading list (browser UA so most sites answer)
async function fetchTitle(url) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
    });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, 512 * 1024);
    const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    const t = m ? m[1].trim().replace(/\s+/g, " ") : "";
    return t ? t.slice(0, 300) : null;
  } catch { return null; }
}

// ---- tags: every tag used on a link/note becomes a "folder" ----
function ensureTags(username, tagsStr) {
  const ins = db.prepare("INSERT OR IGNORE INTO tags(username,name,created_at) VALUES(?,?,?)");
  for (const t of String(tagsStr || "").split(",")) {
    const name = t.trim().slice(0, 100);
    if (name) ins.run(username, name, Date.now());
  }
}

// ---- reading list sweep: move expired items to archive (soft delete) ----
function sweep() {
  const now = Date.now();
  db.exec(`
    INSERT INTO reading_archive(username, url, title, added_at, archived_at)
      SELECT username, url, title, added_at, ${now} FROM reading WHERE expires_at <= ${now};
    DELETE FROM reading WHERE expires_at <= ${now};`);
}

// ---- auth ----
function verify(username, password) {
  const u = readConfig().users?.[username];
  if (!u) return false;
  const hash = scryptSync(password, Buffer.from(u.salt, "hex"), 64);
  const expected = Buffer.from(u.hash, "hex");
  return hash.length === expected.length && timingSafeEqual(hash, expected);
}

function currentUser(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (!m) return null;
  const row = db.query("SELECT username, expires FROM sessions WHERE token=?").get(m[1]);
  if (!row || row.expires < Date.now()) return null;
  return row.username;
}

// ---- helpers ----
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

function staticFile(path) {
  const rel = path === "/" ? "/index.html" : path;
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile())
    return new Response("not found", { status: 404 });
  const ext = extname(file);
  return new Response(Bun.file(file), {
    headers: {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",   // the app files change on every deploy — always revalidate
    },
  });
}

const validUrl = (u) => { try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:"; } catch { return false; } };
// accept "google.com" and normalize to "https://google.com"
const normalizeUrl = (u) => {
  u = String(u || "").trim();
  if (!u) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
  return validUrl(u) ? u : null;
};

// brute-force protection: a strict counter — after every 10 failed logins, a hard 5-minute
// lock, never more or less. The lock lives in memory, so a restart clears it instantly.
const loginFails = new Map();   // username -> { count, lockUntil }
const loginLocked = (u) => {
  const f = loginFails.get(u);
  if (!f || !f.lockUntil) return false;
  if (f.lockUntil > Date.now()) return true;
  loginFails.delete(u);   // lock served: a fresh set of 10
  return false;
};
const recordLoginFail = (u) => {
  const f = loginFails.get(u) || { count: 0, lockUntil: 0 };
  f.count++;
  if (f.count >= 10) { f.count = 0; f.lockUntil = Date.now() + 5 * 60 * 1000; }
  loginFails.set(u, f);
};

// ---- API ----
async function api(req, path) {
  const method = req.method;

  if (path === "/api/login" && method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const username = String(body.username || "");
    if (loginLocked(username)) return json({ error: "too many attempts, try again later" }, 429);
    if (!verify(username, String(body.password || ""))) { recordLoginFail(username); return json({ error: "invalid credentials" }, 401); }
    loginFails.delete(username);
    const token = randomBytes(32).toString("hex");
    const days = readConfig().session_days || 90;
    db.query("INSERT INTO sessions(token, username, expires) VALUES(?,?,?)")
      .run(token, username, Date.now() + days * 86400 * 1000);
    return json({ ok: true, username }, 200, {
      "Set-Cookie": `sid=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}`,
    });
  }

  const user = currentUser(req);
  if (!user) return json({ error: "unauthorized" }, 401);
  sweep();
  if (readConfig().seed_new_users) ensureUserLinks(user);

  const body = async () => { try { return await req.json(); } catch { return {}; } };
  const now = Date.now();

  if (path === "/api/data" && method === "GET") {
    // purge trashed notes past 30 days — their images go with them (lazy sweep, like the reading list)
    const cutoff = Date.now() - 30 * 86400000;
    for (const s of db.query("SELECT id FROM notes WHERE deleted_at IS NOT NULL AND deleted_at<=?").all(cutoff)) {
      const imgs = db.query("SELECT filename FROM note_images WHERE note_id=?").all(s.id);
      db.query("DELETE FROM note_images WHERE note_id=?").run(s.id);
      for (const im of imgs) { try { unlinkSync(join(UPLOADS, im.filename)); } catch {} }
      db.query("DELETE FROM notes WHERE id=?").run(s.id);
    }
    // undo history retires after a day
    db.query("DELETE FROM note_hist WHERE ts<=?").run(Date.now() - 24 * 86400000);
    const links = db.query("SELECT * FROM links WHERE username=? ORDER BY favorite DESC, name COLLATE NOCASE").all(user);
    const notes = db.query("SELECT * FROM notes WHERE username=? ORDER BY pinned DESC, updated_at DESC").all(user);
    const imgs = db.query("SELECT ni.id, ni.note_id, ni.mime, ni.size FROM note_images ni JOIN notes n ON n.id=ni.note_id WHERE n.username=?").all(user);
    const byNote = {};
    for (const im of imgs) (byNote[im.note_id] ||= []).push({ id: im.id, mime: im.mime, size: im.size });
    for (const n of notes) n.images = byNote[n.id] || [];
    const reading = db.query("SELECT *, CAST((expires_at - ?) / 86400000 AS INTEGER) AS days_left FROM reading WHERE username=? ORDER BY expires_at ASC").all(now, user);
    const archive = db.query("SELECT * FROM reading_archive WHERE username=? ORDER BY archived_at DESC").all(user);
    const tags = db.query("SELECT * FROM tags WHERE username=? ORDER BY name COLLATE NOCASE").all(user).map(r => ({ name: r.name, pinned: r.pinned }));
    return json({ user, session_days: readConfig().session_days || 90, links, notes, reading, archive, tags });
  }

  if (path === "/api/logout" && method === "POST") {
    const m = (req.headers.get("cookie") || "").match(/sid=([a-f0-9]{64})/);
    if (m) db.query("DELETE FROM sessions WHERE token=?").run(m[1]);
    return json({ ok: true }, 200, { "Set-Cookie": "sid=; Path=/; HttpOnly; Max-Age=0" });
  }

  if (path === "/api/links" && method === "POST") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!b.name || !url) return json({ error: "name and valid url required" }, 400);
    ensureTags(user, b.tags);
    const r = db.query("INSERT INTO links(username,name,url,description,favorite,tags,added_by,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(user, String(b.name).slice(0, 200), url, String(b.description || "").slice(0, 2000), b.favorite ? 1 : 0, String(b.tags || "").slice(0, 200), user, now);
    return json({ ok: true, id: r.lastInsertRowid });
  }

  let m = path.match(/^\/api\/links\/(\d+)$/);
  if (m && method === "DELETE") {
    db.query("DELETE FROM links WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  }

  // pin a link to the top of its list (links vs bookmarks membership is fixed at
  // creation by the tab it was added from — f never moves it)
  m = path.match(/^\/api\/links\/(\d+)\/pin$/);
  if (m && method === "POST") {
    const b = await body();
    db.query("UPDATE links SET pinned=? WHERE id=? AND username=?").run(b.pinned ? 1 : 0, +m[1], user);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/links\/(\d+)$/);
  if (m && method === "PUT") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!b.name || !url) return json({ error: "name and valid url required" }, 400);
    ensureTags(user, b.tags);
    db.query("UPDATE links SET name=?, url=?, description=?, tags=?, favorite=? WHERE id=? AND username=?")
      .run(String(b.name).slice(0, 200), url, String(b.description || "").slice(0, 2000), String(b.tags || "").slice(0, 200), b.favorite ? 1 : 0, +m[1], user);
    return json({ ok: true });
  }

  if (path === "/api/tags" && method === "POST") {
    const b = await body();
    const name = String(b.name || "").trim().slice(0, 100);
    if (!name) return json({ error: "name required" }, 400);
    db.query("INSERT OR IGNORE INTO tags(username,name,created_at) VALUES(?,?,?)").run(user, name, now);
    return json({ ok: true, name });
  }

  m = path.match(/^\/api\/tags\/(.+)$/);
  if (m && method === "DELETE") {
    const name = decodeURIComponent(m[1]);
    db.query("DELETE FROM tags WHERE username=? AND name=?").run(user, name);
    // strip the tag from all of the user's links and notes
    for (const tbl of ["links", "notes"]) {
      const rows = db.query(`SELECT id, tags FROM ${tbl} WHERE username=?`).all(user);
      for (const r of rows) {
        const kept = String(r.tags || "").split(",").map(t => t.trim()).filter(t => t && t.toLowerCase() !== name.toLowerCase());
        db.query(`UPDATE ${tbl} SET tags=? WHERE id=? AND username=?`).run(kept.join(", "), r.id, user);
      }
    }
    return json({ ok: true });
  }

  // pin reading items and archive items to the top of their lists
  m = path.match(/^\/api\/(reading|archive)\/(\d+)\/pin$/);
  if (m && method === "POST") {
    const b = await body();
    db.query(`UPDATE ${m[1] === "archive" ? "reading_archive" : "reading"} SET pinned=? WHERE id=? AND username=?`)
      .run(b.pinned ? 1 : 0, +m[2], user);
    return json({ ok: true });
  }

  // pin a tag folder to the top of the tags view (implicit folders become real rows here)
  m = path.match(/^\/api\/tags\/(.+)\/pin$/);
  if (m && method === "POST") {
    const b = await body();
    const name = decodeURIComponent(m[1]).trim().slice(0, 100);
    if (!name) return json({ error: "name required" }, 400);
    db.query("INSERT OR IGNORE INTO tags(username, name, created_at) VALUES(?,?,?)").run(user, name, now);
    db.query("UPDATE tags SET pinned=? WHERE username=? AND lower(name)=lower(?)").run(b.pinned ? 1 : 0, user, name);
    return json({ ok: true });
  }

  // rename a folder: retag it in the tags table and rewrite it on every item that carries it
  m = path.match(/^\/api\/tags\/(.+)$/);   // fresh match: the pin route above owns its own m
  if (m && method === "PUT") {
    const from = decodeURIComponent(m[1]);
    const b = await body();
    const to = String(b.name || "").trim().slice(0, 100);
    if (!to) return json({ error: "name required" }, 400);
    const oldPin = db.query("SELECT pinned FROM tags WHERE username=? AND lower(name)=lower(?)").get(user, from);
    db.query("INSERT OR IGNORE INTO tags(username,name,created_at) VALUES(?,?,?)").run(user, to, now);
    if (oldPin && oldPin.pinned) db.query("UPDATE tags SET pinned=1 WHERE username=? AND lower(name)=lower(?)").run(user, to);   // a pinned folder stays pinned through a rename
    db.query("DELETE FROM tags WHERE username=? AND lower(name)=lower(?)").run(user, from);
    for (const tbl of ["links", "notes"]) {
      const rows = db.query(`SELECT id, tags FROM ${tbl} WHERE username=?`).all(user);
      for (const r of rows) {
        const seen = new Set();
        const kept = String(r.tags || "").split(",").map(t => t.trim()).filter(Boolean)
          .map(t => t.toLowerCase() === from.toLowerCase() ? to : t)
          .filter(t => { const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });   // merging folders dedupes
        db.query(`UPDATE ${tbl} SET tags=? WHERE id=? AND username=?`).run(kept.join(", "), r.id, user);
      }
    }
    return json({ ok: true, name: to });
  }

  if (path === "/api/notes" && method === "POST") {
    const b = await body();
    if (!b.title) return json({ error: "title required" }, 400);
    ensureTags(user, b.tags);
    const r = db.query("INSERT INTO notes(username,title,body,tags,pinned,updated_at) VALUES(?,?,?,?,?,?)")
      .run(user, String(b.title).slice(0, 300), String(b.body || "").slice(0, 20000), String(b.tags || "").slice(0, 200), 0, now);
    return json({ ok: true, id: r.lastInsertRowid });
  }

  m = path.match(/^\/api\/notes\/(\d+)$/);
  if (m && method === "DELETE") {
    // first delete: soft — the note moves to the reserved #deleted folder for 30 days.
    // deleting an already-trashed note purges it for real (images included).
    const trash = db.query("SELECT deleted_at FROM notes WHERE id=? AND username=?").get(+m[1], user);
    if (trash && !trash.deleted_at) {
      db.query("UPDATE notes SET deleted_at=? WHERE id=? AND username=?").run(now, +m[1], user);
      return json({ ok: true });
    }
    const imgs = db.query("SELECT filename FROM note_images WHERE note_id=?").all(+m[1]);
    db.query("DELETE FROM note_images WHERE note_id=?").run(+m[1]);
    for (const im of imgs) { try { unlinkSync(join(UPLOADS, im.filename)); } catch {} }
    db.query("DELETE FROM notes WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  }
  if (m && method === "PUT") {
    const b = await body();
    ensureTags(user, b.tags);
    db.query("UPDATE notes SET title=?, body=?, tags=?, updated_at=? WHERE id=? AND username=?")
      .run(String(b.title || "").slice(0, 300), String(b.body || "").slice(0, 20000), String(b.tags || "").slice(0, 200), now, +m[1], user);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/notes\/(\d+)\/images$/);
  if (m && method === "POST") {
    const note = db.query("SELECT id FROM notes WHERE id=? AND username=?").get(+m[1], user);
    if (!note) return json({ error: "note not found" }, 404);
    let fd;
    try { fd = await req.formData(); } catch { return json({ error: "multipart required" }, 400); }
    const file = fd.get("file");
    if (!file || typeof file === "string") return json({ error: "file field required" }, 400);
    const ext = IMG_MIMES[file.type];
    if (!ext) return json({ error: "only png/jpg/gif/webp images" }, 400);
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length > IMG_MAX) return json({ error: "max 5MB per image" }, 400);
    const fname = randomBytes(16).toString("hex") + "." + ext;
    writeFileSync(join(UPLOADS, fname), buf);
    const r = db.query("INSERT INTO note_images(note_id,filename,mime,size,created_at) VALUES(?,?,?,?,?)")
      .run(+m[1], fname, file.type, buf.length, now);
    return json({ ok: true, id: r.lastInsertRowid });
  }

  m = path.match(/^\/api\/notes\/(\d+)\/images\/from-url$/);
  if (m && method === "POST") {
    const note = db.query("SELECT id FROM notes WHERE id=? AND username=?").get(+m[1], user);
    if (!note) return json({ error: "note not found" }, 404);
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    let res;
    try { res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10000) }); }
    catch { return json({ error: "could not fetch url" }, 502); }
    if (!res.ok) return json({ error: "fetch failed: HTTP " + res.status }, 502);
    const mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const ext = IMG_MIMES[mime];
    if (!ext) return json({ error: "not a png/jpg/gif/webp image (got " + (mime || "unknown type") + ")" }, 400);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > IMG_MAX) return json({ error: "max 5MB per image" }, 400);
    const fname = randomBytes(16).toString("hex") + "." + ext;
    writeFileSync(join(UPLOADS, fname), buf);
    const r = db.query("INSERT INTO note_images(note_id,filename,mime,size,created_at) VALUES(?,?,?,?,?)")
      .run(+m[1], fname, mime, buf.length, now);
    return json({ ok: true, id: r.lastInsertRowid });
  }

  m = path.match(/^\/api\/img\/(\d+)$/);
  if (m && method === "GET") {
    const row = db.query("SELECT ni.filename, ni.mime FROM note_images ni JOIN notes n ON n.id=ni.note_id WHERE ni.id=? AND n.username=?").get(+m[1], user);
    if (!row) return json({ error: "not found" }, 404);
    const f = join(UPLOADS, row.filename);
    if (!existsSync(f)) return json({ error: "file gone" }, 404);
    return new Response(Bun.file(f), { headers: { "Content-Type": row.mime, "Cache-Control": "private, max-age=86400" } });
  }

  m = path.match(/^\/api\/note-images\/(\d+)$/);
  if (m && method === "DELETE") {
    const row = db.query("SELECT ni.filename FROM note_images ni JOIN notes n ON n.id=ni.note_id WHERE ni.id=? AND n.username=?").get(+m[1], user);
    if (row) {
      db.query("DELETE FROM note_images WHERE id=?").run(+m[1]);
      try { unlinkSync(join(UPLOADS, row.filename)); } catch {}
    }
    return json({ ok: true });
  }

  m = path.match(/^\/api\/notes\/(\d+)\/restore$/);
  if (m && method === "POST") {
    db.query("UPDATE notes SET deleted_at=NULL WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  }

  // undo history: append-only log of note body states (24h retention, capped per note)
  m = path.match(/^\/api\/notes\/(\d+)\/hist$/);
  if (m && method === "GET") {
    const states = db.query(
      "SELECT body, ts FROM note_hist WHERE note_id=? AND username=? ORDER BY id DESC LIMIT 500"
    ).all(+m[1], user).reverse();
    return json({ states });
  }
  if (m && method === "POST") {
    const b = await body();
    const nb = String(b.body ?? "").slice(0, 20000);
    const last = db.query(
      "SELECT body FROM note_hist WHERE note_id=? AND username=? ORDER BY id DESC LIMIT 1"
    ).get(+m[1], user);
    if (!last || last.body !== nb) {   // unchanged bodies never append
      db.query("INSERT INTO note_hist(note_id, username, body, ts) VALUES(?,?,?,?)").run(+m[1], user, nb, now);
      db.query(
        `DELETE FROM note_hist WHERE note_id=? AND username=? AND id NOT IN
         (SELECT id FROM note_hist WHERE note_id=? AND username=? ORDER BY id DESC LIMIT 500)`
      ).run(+m[1], user, +m[1], user);
    }
    return json({ ok: true });
  }

  m = path.match(/^\/api\/notes\/(\d+)\/pin$/);
  if (m && method === "POST") {
    const b = await body();
    db.query("UPDATE notes SET pinned=?, updated_at=? WHERE id=? AND username=?").run(b.pinned ? 1 : 0, now, +m[1], user);
    return json({ ok: true });
  }

  if (path === "/api/reading" && method === "POST") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    let title = String(b.title || "").slice(0, 300);
    if (!title) title = (await fetchTitle(url)) || new URL(url).hostname;
    const r = db.query("INSERT INTO reading(username,url,title,added_at,expires_at) VALUES(?,?,?,?,?)")
      .run(user, url, title, now, now + READING_TTL_MS);
    return json({ ok: true, id: r.lastInsertRowid });
  }

  m = path.match(/^\/api\/reading\/(\d+)$/);
  if (m && method === "PUT") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    const row = db.query("SELECT * FROM reading WHERE id=? AND username=?").get(+m[1], user);
    if (!row) return json({ error: "not found" }, 404);
    const title = b.title !== undefined && String(b.title).trim()
      ? String(b.title).trim().slice(0, 300)
      : (await fetchTitle(url)) || row.title;
    db.query("UPDATE reading SET url=?, title=? WHERE id=? AND username=?").run(url, title, +m[1], user);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/reading\/(\d+)\/archive$/);
  if (m && method === "POST") {
    const row = db.query("SELECT * FROM reading WHERE id=? AND username=?").get(+m[1], user);
    if (row) {
      db.query("INSERT INTO reading_archive(username,url,title,added_at,archived_at) VALUES(?,?,?,?,?)")
        .run(user, row.url, row.title, row.added_at, now);
      db.query("DELETE FROM reading WHERE id=?").run(+m[1]);
    }
    return json({ ok: true });
  }

  // archive CRUD: manual add, edit, delete for archived items
  if (path === "/api/archive" && method === "POST") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    let title = String(b.title || "").slice(0, 300);
    if (!title) title = (await fetchTitle(url)) || new URL(url).hostname;
    db.query("INSERT INTO reading_archive(username,url,title,added_at,archived_at) VALUES(?,?,?,?,?)")
      .run(user, url, title, now, now);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/archive\/(\d+)$/);
  if (m && method === "PUT") {
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    const row = db.query("SELECT * FROM reading_archive WHERE id=? AND username=?").get(+m[1], user);
    if (!row) return json({ error: "not found" }, 404);
    const title = b.title !== undefined && String(b.title).trim()
      ? String(b.title).trim().slice(0, 300)
      : row.title;
    db.query("UPDATE reading_archive SET url=?, title=? WHERE id=? AND username=?").run(url, title, +m[1], user);
    return json({ ok: true });
  }
  if (m && method === "DELETE") {
    db.query("DELETE FROM reading_archive WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  }

  if (path === "/api/stats" && method === "GET") {
    // one-shot server snapshot: /proc reads + two cpu samples ~300ms apart for a true "now" %
    const meminfo = {};
    for (const line of readFileSync("/proc/meminfo", "utf8").split("\n")) {
      const m = line.match(/^(\w+):\s+(\d+)\s*kB/);
      if (m) meminfo[m[1]] = +m[2] * 1024;
    }
    const cpuSample = () => {
      const s = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1).map(Number);
      const idle = s[3] + (s[4] || 0);
      return { total: s.reduce((a, b) => a + b, 0), idle };
    };
    const a = cpuSample();
    await new Promise(r => setTimeout(r, 300));
    const b = cpuSample();
    const cpu = Math.max(0, Math.min(100, Math.round(100 * (1 - (b.idle - a.idle) / ((b.total - a.total) || 1)))));
    const fsStat = statfsSync("/data");   // the bind mount reports the real host disk
    return json({
      cpu,
      memUsed: meminfo.MemTotal - meminfo.MemAvailable,
      memTotal: meminfo.MemTotal,
      diskUsed: (fsStat.blocks - fsStat.bavail) * fsStat.bsize,
      diskTotal: fsStat.blocks * fsStat.bsize,
    });
  }

  if (path === "/api/export" && method === "GET") {
    return json({
      exported_at: new Date(now).toISOString(), user,
      links: db.query("SELECT name,url,description,favorite,tags FROM links WHERE username=?").all(user),
      notes: db.query("SELECT title,body,pinned,updated_at FROM notes WHERE username=?").all(user),
      reading: db.query("SELECT url,title,added_at,expires_at FROM reading WHERE username=?").all(user),
      archive: db.query("SELECT url,title,added_at,archived_at FROM reading_archive WHERE username=?").all(user),
    });
  }

  return json({ error: "not found" }, 404);
}

// ---- search-engine bangs (unduck-style): https://levitaes.net/?q=%s is the firefox
// %s target. custom bangs live in config.json ("bangs": { "g": "https://...?q=%s", })
// — read per request, so edits need no restart. unknown bangs and plain queries go to
// duckduckgo, which passes its own native !bangs through untouched.
const OPENSEARCH = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>levitaes</ShortName>
  <Description>levitaes bang search</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Url type="text/html" method="get" template="https://levitaes.net/?q={searchTerms}"/>
</OpenSearchDescription>`;

function searchRedirect(u) {
  const q = String(u.searchParams.get("q") || "").trim();
  const bangs = readConfig().bangConfig || {};
  let bang = null, rest = q;
  let m = q.match(/^!([A-Za-z0-9_-]+)\s*(.*)$/);                 // leading: !g rust books
  if (m) { bang = m[1]; rest = m[2]; }
  else if ((m = q.match(/^(.*?)\s+!([A-Za-z0-9_-]+)$/))) {       // trailing: rust books !g
    bang = m[2]; rest = m[1];
  }
  const t = bang && bangs[bang.toLowerCase()];
  const target = t
    ? t.replace("%s", encodeURIComponent(rest.trim()))
    : "https://duckduckgo.com/?q=" + encodeURIComponent(q);
  return new Response(null, { status: 302, headers: { Location: target } });
}

Bun.serve({
  port: PORT,
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/" && u.searchParams.has("q")) return searchRedirect(u);
    const path = u.pathname;
    if (path === "/opensearch.xml")
      return new Response(OPENSEARCH, { headers: { "Content-Type": "application/opensearchdescription+xml", "Cache-Control": "no-cache" } });
    if (path.startsWith("/api/")) return api(req, path);
    return staticFile(path);
  },
});
console.log(`dashboard listening on :${PORT}, db=${DB_PATH}`);
