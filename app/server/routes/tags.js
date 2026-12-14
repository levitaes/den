// routes/tags.js — tag folders: create, delete, pin, rename (pins survive renames)
import { json } from "../http.js";
import { db } from "../db.js";

export const ROUTES = [
  { method: "POST", pattern: "/api/tags", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const name = String(b.name || "").trim().slice(0, 100);
    if (!name) return json({ error: "name required" }, 400);
    db.query("INSERT OR IGNORE INTO tags(username,name,created_at) VALUES(?,?,?)").run(user, name, now);
    return json({ ok: true, name });
  } },

  { method: "DELETE", pattern: /^\/api\/tags\/(.+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "POST", pattern: /^\/api\/tags\/(.+)\/pin$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const name = decodeURIComponent(m[1]).trim().slice(0, 100);
    if (!name) return json({ error: "name required" }, 400);
    db.query("INSERT OR IGNORE INTO tags(username, name, created_at) VALUES(?,?,?)").run(user, name, now);
    db.query("UPDATE tags SET pinned=? WHERE username=? AND lower(name)=lower(?)").run(b.pinned ? 1 : 0, user, name);
    return json({ ok: true });
  } },

  { method: "PUT", pattern: /^\/api\/tags\/(.+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },
];
