// routes/notes.js — notes: create, soft/final delete, edit, images, undo history, restore, pin
import { unlinkSync, writeFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { json } from "../http.js";
import { db, ensureTags } from "../db.js";
import { UPLOADS, IMG_MIMES, IMG_MAX } from "../env.js";
import { normalizeUrl, fetchTitle } from "../helpers.js";

export const ROUTES = [
  { method: "POST", pattern: "/api/notes", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    if (!b.title) return json({ error: "title required" }, 400);
    ensureTags(user, b.tags);
    const r = db.query("INSERT INTO notes(username,title,body,tags,pinned,toc,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(user, String(b.title).slice(0, 300), String(b.body || "").slice(0, 20000), String(b.tags || "").slice(0, 200), 0, b.toc === false ? 0 : 1, now);
    return json({ ok: true, id: r.lastInsertRowid });
  } },

  { method: "DELETE", pattern: /^\/api\/notes\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "PUT", pattern: /^\/api\/notes\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    const row = db.query("SELECT toc FROM notes WHERE id=? AND username=?").get(+m[1], user);
    if (!row) return json({ error: "note not found" }, 404);
    ensureTags(user, b.tags);
    // toc changes only when the request carries it — task toggles and undo saves PUT
    // without toc and must not resurrect a disabled toc
    const toc = b.toc !== undefined ? (b.toc ? 1 : 0) : row.toc;
    db.query("UPDATE notes SET title=?, body=?, tags=?, toc=?, updated_at=? WHERE id=? AND username=?")
      .run(String(b.title || "").slice(0, 300), String(b.body || "").slice(0, 20000), String(b.tags || "").slice(0, 200), toc, now, +m[1], user);
    return json({ ok: true });
  } },

  { method: "POST", pattern: /^\/api\/notes\/(\d+)\/images$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "POST", pattern: /^\/api\/notes\/(\d+)\/images\/from-url$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "GET", pattern: /^\/api\/img\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const row = db.query("SELECT ni.filename, ni.mime FROM note_images ni JOIN notes n ON n.id=ni.note_id WHERE ni.id=? AND n.username=?").get(+m[1], user);
    if (!row) return json({ error: "not found" }, 404);
    const f = join(UPLOADS, row.filename);
    if (!existsSync(f)) return json({ error: "file gone" }, 404);
    return new Response(Bun.file(f), { headers: { "Content-Type": row.mime, "Cache-Control": "private, max-age=86400" } });
  } },

  { method: "DELETE", pattern: /^\/api\/note-images\/(\d+)$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const row = db.query("SELECT ni.filename FROM note_images ni JOIN notes n ON n.id=ni.note_id WHERE ni.id=? AND n.username=?").get(+m[1], user);
    if (row) {
      db.query("DELETE FROM note_images WHERE id=?").run(+m[1]);
      try { unlinkSync(join(UPLOADS, row.filename)); } catch {}
    }
    return json({ ok: true });
  } },

  { method: "POST", pattern: /^\/api\/notes\/(\d+)\/restore$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    db.query("UPDATE notes SET deleted_at=NULL WHERE id=? AND username=?").run(+m[1], user);
    return json({ ok: true });
  } },

  { method: "GET", pattern: /^\/api\/notes\/(\d+)\/hist$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const states = db.query(
      "SELECT body, ts FROM note_hist WHERE note_id=? AND username=? ORDER BY id DESC LIMIT 500"
    ).all(+m[1], user).reverse();
    return json({ states });
  } },

  { method: "POST", pattern: /^\/api\/notes\/(\d+)\/hist$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "POST", pattern: /^\/api\/notes\/(\d+)\/pin$/, handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    const b = await body();
    db.query("UPDATE notes SET pinned=?, updated_at=? WHERE id=? AND username=?").run(b.pinned ? 1 : 0, now, +m[1], user);
    return json({ ok: true });
  } },
];
