// routes/links.js — links: create, delete, pin, edit (order matters within a resource)
import { json } from "../http.js";
import { db, ensureTags } from "../db.js";
import { normalizeUrl } from "../helpers.js";

export const ROUTES = [
  { method: "POST", pattern: "/api/links", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!b.name || !url) return json({ error: "name and valid url required" }, 400);
    ensureTags(user, b.tags);
    const r = db.query("INSERT INTO links(username,name,url,description,favorite,tags,added_by,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(user, String(b.name).slice(0, 200), url, String(b.description || "").slice(0, 2000), b.favorite ? 1 : 0, String(b.tags || "").slice(0, 200), user, now);
    return json({ ok: true, id: r.lastInsertRowid });
  } },

  { method: "DELETE", pattern: /^\/api\/links\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    db.query("DELETE FROM links WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  } },

  { method: "POST", pattern: /^\/api\/links\/(\d+)\/pin$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    db.query("UPDATE links SET pinned=? WHERE id=? AND username=?").run(b.pinned ? 1 : 0, +m[1], user);
    return json({ ok: true });
  } },

  { method: "PUT", pattern: /^\/api\/links\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const url = normalizeUrl(b.url);
    if (!b.name || !url) return json({ error: "name and valid url required" }, 400);
    ensureTags(user, b.tags);
    db.query("UPDATE links SET name=?, url=?, description=?, tags=?, favorite=? WHERE id=? AND username=?")
      .run(String(b.name).slice(0, 200), url, String(b.description || "").slice(0, 2000), String(b.tags || "").slice(0, 200), b.favorite ? 1 : 0, +m[1], user);
    return json({ ok: true });
  } },
];
