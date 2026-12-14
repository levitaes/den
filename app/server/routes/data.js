// routes/data.js — payload endpoint, logout, stats, export
import { readFileSync, existsSync, statfsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { json, readConfig } from "../http.js";
import { db } from "../db.js";
import { UPLOADS } from "../env.js";

export const ROUTES = [
  { method: "GET", pattern: "/api/data", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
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
  } },

  { method: "POST", pattern: "/api/logout", handler: async (c) => {
    const { req, path, method, user, now, body } = c;
    const m = (req.headers.get("cookie") || "").match(/sid=([a-f0-9]{64})/);
    if (m) db.query("DELETE FROM sessions WHERE token=?").run(m[1]);
    return json({ ok: true }, 200, { "Set-Cookie": "sid=; Path=/; HttpOnly; Max-Age=0" });
  } },

  { method: "GET", pattern: "/api/stats", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    // one-shot server snapshot: /proc reads (linux only) + two cpu samples ~300ms apart for a true "now" %
    if (!existsSync("/proc/meminfo")) return json({ error: "stats unavailable on this host" }, 501);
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
    const fsStat = statfsSync(UPLOADS === process.env.UPLOADS_DIR ? UPLOADS : "/data");   // the bind mount reports the real host disk
    return json({
      cpu,
      memUsed: meminfo.MemTotal - meminfo.MemAvailable,
      memTotal: meminfo.MemTotal,
      diskUsed: (fsStat.blocks - fsStat.bavail) * fsStat.bsize,
      diskTotal: fsStat.blocks * fsStat.bsize,
    });
  } },

  { method: "GET", pattern: "/api/export", handler: async (c) => {
    const { req, path, method, user, now, m, body } = c;
    return json({
      exported_at: new Date(now).toISOString(), user,
      links: db.query("SELECT name,url,description,favorite,tags FROM links WHERE username=?").all(user),
      notes: db.query("SELECT title,body,pinned,updated_at FROM notes WHERE username=?").all(user),
      reading: db.query("SELECT url,title,added_at,expires_at FROM reading WHERE username=?").all(user),
      archive: db.query("SELECT url,title,added_at,archived_at FROM reading_archive WHERE username=?").all(user),
    });
  } },
];
