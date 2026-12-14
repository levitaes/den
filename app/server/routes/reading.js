// routes/reading.js — reading list and archive: add, edit, archive, pins
import { json, readConfig } from "../http.js";
import { db } from "../db.js";
import { READING_TTL_MS } from "../env.js";
import { normalizeUrl, fetchTitle } from "../helpers.js";

export const ROUTES = [
  { method: "POST", pattern: /^\/api\/(reading|archive)\/(\d+)\/pin$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    db.query(`UPDATE ${m[1] === "archive" ? "reading_archive" : "reading"} SET pinned=? WHERE id=? AND username=?`)
      .run(b.pinned ? 1 : 0, +m[2], user);
    return json({ ok: true });
  } },

  { method: "POST", pattern: "/api/reading", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    let title = String(b.title || "").slice(0, 300);
    if (!title) title = (await fetchTitle(url)) || new URL(url).hostname;
    const r = db.query("INSERT INTO reading(username,url,title,added_at,expires_at) VALUES(?,?,?,?,?)")
      .run(user, url, title, now, now + READING_TTL_MS);
    return json({ ok: true, id: r.lastInsertRowid });
  } },

  { method: "PUT", pattern: /^\/api\/reading\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "POST", pattern: /^\/api\/reading\/(\d+)\/archive$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const row = db.query("SELECT * FROM reading WHERE id=? AND username=?").get(+m[1], user);
    if (row) {
      db.query("INSERT INTO reading_archive(username,url,title,added_at,archived_at) VALUES(?,?,?,?,?)")
        .run(user, row.url, row.title, row.added_at, now);
      db.query("DELETE FROM reading WHERE id=?").run(+m[1]);
    }
    return json({ ok: true });
  } },

  { method: "POST", pattern: "/api/archive", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!url) return json({ error: "valid url required" }, 400);
    let title = String(b.title || "").slice(0, 300);
    if (!title) title = (await fetchTitle(url)) || new URL(url).hostname;
    db.query("INSERT INTO reading_archive(username,url,title,added_at,archived_at) VALUES(?,?,?,?,?)")
      .run(user, url, title, now, now);
    return json({ ok: true });
  } },

  { method: "PUT", pattern: /^\/api\/archive\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "DELETE", pattern: /^\/api\/archive\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    db.query("DELETE FROM reading_archive WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  } },
];
