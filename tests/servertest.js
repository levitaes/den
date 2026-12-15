// servertest.js — integration suite for the real server: spawns `bun server.js`
// against a temp APP_DIR/DB/uploads, drives every route family over HTTP, kills it.
// Catches what the jsdom suite cannot: route dispatch order, auth, schema, payloads.
const { spawn } = require("child_process");
const { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const os = require("node:os");
const { scryptSync, randomBytes } = require("node:crypto");

const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const check = (label, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + label); cond ? pass++ : fail++; };

const appDir = mkdtempSync(join(os.tmpdir(), "levitaes-server-"));
const salt = randomBytes(16).toString("hex");
const hash = scryptSync("test-password", Buffer.from(salt, "hex"), 64).toString("hex");
mkdirSync(join(appDir, "public"));
mkdirSync(join(appDir, "uploads"));
writeFileSync(join(appDir, "public", "index.html"), "<!DOCTYPE html><title>t</title>");
writeFileSync(join(appDir, "config.json"), JSON.stringify({
  users: { tester: { salt, hash } },
  session_days: 90,
  bangConfig: {
    g: "https://www.google.com/search?q=%s",
    ama: "https://www.amazon.de/s?k=%s",
  },
}));

const SERVER = [join(__dirname, "../app/server.js"), join(__dirname, "..", "server.js"), join(__dirname, "server.js")]
  .find(p => existsSync(p));
const child = spawn("bun", [SERVER], {
  cwd: __dirname,
  env: { ...process.env, APP_DIR: appDir, DB_PATH: join(appDir, "db.sqlite"), UPLOADS_DIR: join(appDir, "uploads"), PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

const j = async (r) => { try { return await r.json(); } catch { return null; } };
const req = (path, { method, cookie, bodyv } = {}) => fetch(BASE + path, {
  method,
  headers: { ...(cookie ? { Cookie: `sid=${cookie}` } : {}), ...(bodyv ? { "Content-Type": "application/json" } : {}) },
  body: bodyv ? JSON.stringify(bodyv) : undefined,
  redirect: "manual",
});

const up = async () => {
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + "/"); return true; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  return false;
};

(async () => {
  if (!(await up())) { console.log("FAIL  server never came up"); child.kill(); process.exit(1); }

  // ---- auth gate ----
  check("unauthenticated /api/data is 401", (await req("/api/data")).status === 401);
  check("static index serves", (await req("/")).status === 200);
  check("bad login is 401", (await req("/api/login", { method: "POST", bodyv: { username: "tester", password: "nope" } })).status === 401);
  const login = await req("/api/login", { method: "POST", bodyv: { username: "tester", password: "test-password" } });
  check("login ok", login.status === 200);
  const sid = (login.headers.getSetCookie()[0] || "").match(/sid=([a-f0-9]{64})/)?.[1];
  check("session cookie issued", !!sid);
  const data = await j(await req("/api/data", { cookie: sid }));
  check("data for the session user", data && data.user === "tester" && Array.isArray(data.links));

  // ---- expired sessions are pruned by the sweep on any authed request ----
  if (process.versions.bun) {   // direct db probe — bun:sqlite is only importable under bun
    const { Database } = require("bun:sqlite");
    const login2 = await req("/api/login", { method: "POST", bodyv: { username: "tester", password: "test-password" } });
    const sid2 = (login2.headers.getSetCookie()[0] || "").match(/sid=([a-f0-9]{64})/)?.[1];
    const sdb = new Database(join(appDir, "db.sqlite"));
    sdb.run("UPDATE sessions SET expires=1 WHERE token=?", [sid2]);
    sdb.close();
    await req("/api/data", { cookie: sid });   // any authed request sweeps
    const left = new Database(join(appDir, "db.sqlite")).query("SELECT token FROM sessions WHERE token=?").get(sid2);
    check("expired session rows are swept on the next authed request", !left);   // .get() gives null when no row — falsy check
  } else console.log("SKIP  expired-session sweep probe (bun:sqlite needs bun)");

  // ---- links: create, pin, edit, delete ----
  const mk = await j(await req("/api/links", { method: "POST", cookie: sid, bodyv: { name: "a link", url: "https://example.com", favorite: 1 } }));
  check("link created", mk && typeof mk.id === "number");
  const linkId = mk.id;
  await req("/api/links", { method: "POST", cookie: sid, bodyv: { name: "b link", url: "https://example.com/b", favorite: 0 } });
  check("pin a link", (await req(`/api/links/${linkId}/pin`, { method: "POST", cookie: sid, bodyv: { pinned: true } })).status === 200);
  let d = await j(await req("/api/data", { cookie: sid }));
  check("link pin persisted", d.links.find(l => l.id === linkId)?.pinned === 1);
  check("link edit", (await req(`/api/links/${linkId}`, { method: "PUT", cookie: sid, bodyv: { name: "a link 2", url: "https://example.com", description: "", favorite: 1, tags: "" } })).status === 200);
  check("link delete", (await req(`/api/links/${linkId}`, { method: "DELETE", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("deleted link gone", !d.links.some(l => l.id === linkId) && d.links.length === 1);

  // ---- notes: create, edit, pin, history, soft delete, purge ----
  const mn = await j(await req("/api/notes", { method: "POST", cookie: sid, bodyv: { title: "n1", body: "hello", tags: "dev" } }));
  const noteId = mn.id;
  check("note created", typeof noteId === "number");
  check("note edit", (await req(`/api/notes/${noteId}`, { method: "PUT", cookie: sid, bodyv: { title: "n1", body: "hello world", tags: "dev" } })).status === 200);
  check("note PUT on a missing id is 404", (await req(`/api/notes/999999`, { method: "PUT", cookie: sid, bodyv: { title: "x", body: "", tags: "" } })).status === 404);
  await req(`/api/notes/${noteId}`, { method: "PUT", cookie: sid, bodyv: { title: "n1", body: "hello world", tags: "dev", toc: false } });
  d = await j(await req("/api/data", { cookie: sid }));
  check("note toc checkbox persists (default on, off when unchecked)", d.notes.find(n => n.id === noteId)?.toc === 0);
  await req(`/api/notes/${noteId}`, { method: "PUT", cookie: sid, bodyv: { title: "n1", body: "hello world", tags: "dev" } });   // no toc — the task-toggle/undo path
  d = await j(await req("/api/data", { cookie: sid }));
  check("PUT without toc leaves toc alone (task toggles, undo saves)", d.notes.find(n => n.id === noteId)?.toc === 0);
  await req(`/api/notes/${noteId}`, { method: "PUT", cookie: sid, bodyv: { title: "n1", body: "hello world", tags: "dev", toc: true } });
  check("note pin", (await req(`/api/notes/${noteId}/pin`, { method: "POST", cookie: sid, bodyv: { pinned: true } })).status === 200);
  check("hist starts empty", (await j(await req(`/api/notes/${noteId}/hist`, { cookie: sid }))).states.length === 0);
  await req(`/api/notes/${noteId}/hist`, { method: "POST", cookie: sid, bodyv: { body: "hello world" } });
  await req(`/api/notes/${noteId}/hist`, { method: "POST", cookie: sid, bodyv: { body: "hello world v2" } });
  await req(`/api/notes/${noteId}/hist`, { method: "POST", cookie: sid, bodyv: { body: "hello world v2" } });   // no-op: dedup
  check("hist appends once per change", (await j(await req(`/api/notes/${noteId}/hist`, { cookie: sid }))).states.length === 2);
  check("note soft delete", (await req(`/api/notes/${noteId}`, { method: "DELETE", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("soft delete sets deleted_at", !!d.notes.find(n => n.id === noteId)?.deleted_at);
  check("note restore", (await req(`/api/notes/${noteId}/restore`, { method: "POST", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("restored note has no deleted_at", !d.notes.find(n => n.id === noteId)?.deleted_at);
  await req(`/api/notes/${noteId}`, { method: "DELETE", cookie: sid });
  check("second delete is final", (await req(`/api/notes/${noteId}`, { method: "DELETE", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("purged note gone", !d.notes.some(n => n.id === noteId));

  // ---- tags: create, pin, rename carries the pin, delete ----
  check("tag create", (await req("/api/tags", { method: "POST", cookie: sid, bodyv: { name: "dev" } })).status === 200);
  check("tag pin", (await req("/api/tags/dev/pin", { method: "POST", cookie: sid, bodyv: { pinned: true } })).status === 200);
  check("rename a pinned tag", (await req("/api/tags/dev", { method: "PUT", cookie: sid, bodyv: { name: "devx" } })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("pin survives the rename", (d.tags || []).some(t => t.name === "devx" && t.pinned === 1) && !(d.tags || []).some(t => t.name === "dev"));
  check("tag delete", (await req("/api/tags/devx", { method: "DELETE", cookie: sid })).status === 200);

  // ---- reading lifecycle: add, pin, archive, pin in archive, delete ----
  const mr = await j(await req("/api/reading", { method: "POST", cookie: sid, bodyv: { url: "https://example.com/read" } }));
  const readId = mr.id || 1;
  check("reading added", (await req(`/api/reading/${readId}/pin`, { method: "POST", cookie: sid, bodyv: { pinned: true } })).status === 200);
  check("archive it", (await req(`/api/reading/${readId}/archive`, { method: "POST", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("moved to archive with days_left gone", d.reading.length === 0 && d.archive.length === 1);
  check("pin inside archive", (await req(`/api/archive/${readId}/pin`, { method: "POST", cookie: sid, bodyv: { pinned: true } })).status === 200);
  check("archive delete", (await req(`/api/archive/${readId}`, { method: "DELETE", cookie: sid })).status === 200);
  d = await j(await req("/api/data", { cookie: sid }));
  check("archive emptied", d.archive.length === 0);

  // ---- bang search + opensearch + stats + export ----
  const bang = async (q) => (await req("/?q=" + encodeURIComponent(q))).headers.get("location") || "";
  check("!g redirects to google", (await bang("!g rust")) === "https://www.google.com/search?q=rust");
  check("trailing bang works", (await bang("rust books !ama")) === "https://www.amazon.de/s?k=rust%20books");
  check("unknown bangs pass to ddg", (await bang("!w berlin")).startsWith("https://duckduckgo.com/?q="));
  check("plain queries go to ddg", (await bang("plain")).startsWith("https://duckduckgo.com/?q=plain"));
  const bpage = await req("/?q=" + encodeURIComponent("!bangs"));
  const btext = await bpage.text();
  check("!bangs lists the configured bangs, no redirect", bpage.status === 200
    && !bpage.headers.get("location") && btext.includes("!g") && btext.includes("amazon.de"));
  const os = await req("/opensearch.xml");
  check("opensearch xml", os.status === 200 && (await os.text()).includes("<ShortName>"));
  check("stats guarded off non-linux hosts", (await req("/api/stats", { cookie: sid })).status === 501 || (await j(await req("/api/stats", { cookie: sid }))).cpu !== undefined);
  check("export payload", (await j(await req("/api/export", { cookie: sid }))).links !== undefined);

  // ---- login rate limit: 10 fails, then a hard lock even with the right password ----
  for (let i = 0; i < 10; i++) await req("/api/login", { method: "POST", bodyv: { username: "tester", password: "wrong" } });
  check("10 failures lock the account", (await req("/api/login", { method: "POST", bodyv: { username: "tester", password: "test-password" } })).status === 429);

  child.kill();
  rmSync(appDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("SERVERTEST ERROR", e); child.kill(); process.exit(1); });
