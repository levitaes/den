// levitaes dashboard — Bun entry: static SPA + the api router + the bang search.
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

function staticFile(path) {
  const rel = path === "/" ? "/index.html" : path;
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile())
    return new Response("not found", { status: 404 });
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

import { DB_PATH } from "./server/env.js";
console.log(`dashboard listening on :${PORT}, db=${DB_PATH}`);
