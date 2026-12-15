// den — Bun entry: static SPA + the api router + the bang search.
// Routes live in server/routes/, boot and auth in their own modules.
import { existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { PORT, PUBLIC } from "./server/env.js";
import { readConfig } from "./server/http.js";
import { api } from "./server/api.js";

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

// the phone project: a separate folder, mounted at /mobile (compose: ./mobile:/mobile:ro).
// zero code shared with the desktop app — it only borrows the look. while it is
// empty, every visit falls through to the one den 404 below.
const MOBILE_DIR = "/mobile";

// the one 404 of the whole den: black, quiet, orange
function notFound() {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>den</title><style>
  body { background: #000; color: #e8e8e8; font: 14px/1.7 ui-monospace, SFMono-Regular, Menlo, monospace;
    margin: 0; height: 100dvh; display: flex; align-items: center; justify-content: center; }
  .c { text-align: center; }
  .l { color: #af5f00; font-weight: bold; letter-spacing: 2px; }
  .m { color: #6b6b6b; margin-top: 10px; }
</style></head><body>
  <div class="c">
    <div class="l">den</div>
    <div class="m">this den does not exist</div>
    <div class="m">(404)</div>
  </div>
</body></html>`;
  return new Response(html, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
}

function staticFile(path) {
  const rel = path === "/" ? "/index.html" : path;
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile())
    return notFound();
  return new Response(Bun.file(file), {
    headers: {
      "Content-Type": MIME[extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",   // the app files change on every deploy — always revalidate
    },
  });
}

// unduck-style bang search: https://levitaes.net/?q=%s is the firefox %s target.
// custom bangs live in config.json ("bangConfig": { "g": "https://...?q=%s" }) —
// read per request, so edits need no restart. unknown bangs and plain queries go
// to duckduckgo, which passes its own native !bangs through untouched.
const OPENSEARCH = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>den</ShortName>
  <Description>den bang search</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Url type="text/html" method="get" template="https://levitaes.net/?q={searchTerms}"/>
</OpenSearchDescription>`;

const escHtml = (t) => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// !bangs: the one query that does not redirect — a standalone page listing what is
// configured. deliberately outside the app: no session, no scripts, just the look.
function bangsPage(bangs) {
  const rows = Object.entries(bangs).map(([name, url]) =>
    `      <div class="b"><span class="n">!${escHtml(name)}</span><span class="t">${escHtml(String(url).replace("%s", "…"))}</span></div>`).join("\n");
  return new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>bangs</title><style>
  body { background: #000; color: #e8e8e8; font: 14px/1.7 ui-monospace, Menlo, monospace; margin: 0; padding: 24px; }
  h1 { font-size: 14px; font-weight: normal; color: #6b6b6b; margin: 0 0 16px; letter-spacing: 2px; }
  .b { display: flex; gap: 16px; }
  .n { color: #af5f00; width: 7ch; flex: none; }
  .t { color: #6b6b6b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style></head><body>
  <h1>BANGS</h1>
${rows}
</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
}

function searchRedirect(u) {
  const q = String(u.searchParams.get("q") || "").trim();
  if (q.toLowerCase() === "!bangs") return bangsPage(readConfig().bangConfig || {});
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
    if (path === "/mobile" || path.startsWith("/mobile/")) {
      const rel = path === "/mobile" || path === "/mobile/" ? "/index.html" : path.slice("/mobile".length);
      const file = normalize(join(MOBILE_DIR, rel));
      if (file.startsWith(MOBILE_DIR) && existsSync(file) && statSync(file).isFile())
        return new Response(Bun.file(file), {
          headers: {
            "Content-Type": MIME[extname(file)] || "application/octet-stream",
            "Cache-Control": "no-cache",   // the app files change on every deploy — always revalidate
          },
        });
      return notFound();   // empty folder: nothing has been built there yet
    }
    return staticFile(path);
  },
});

import { DB_PATH } from "./server/env.js";
console.log(`dashboard listening on :${PORT}, db=${DB_PATH}`);
