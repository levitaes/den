// api.js — the router: pre-auth routes (login), the session gate, then the ordered
// table. Each handler owns its match result (c.m), so adding a route can never
// shadow another — the bug class that once killed tag renames is structurally gone.
import { json, readConfig } from "./http.js";
import { sweep } from "./db.js";
import { currentUser } from "./auth.js";
import { ensureUserLinks } from "./helpers.js";
import { ROUTES as PRE_AUTH } from "./routes/auth.js";
import { ROUTES as dataRoutes } from "./routes/data.js";
import { ROUTES as linkRoutes } from "./routes/links.js";
import { ROUTES as tagRoutes } from "./routes/tags.js";
import { ROUTES as readingRoutes } from "./routes/reading.js";
import { ROUTES as noteRoutes } from "./routes/notes.js";

const ROUTES = [...dataRoutes, ...linkRoutes, ...tagRoutes, ...readingRoutes, ...noteRoutes];

const match = (route, path) =>
  route.pattern instanceof RegExp ? path.match(route.pattern) : (route.pattern === path ? [path] : null);

export async function api(req, path) {
  const method = req.method;
  for (const r of PRE_AUTH) {
    const m = match(r, path);
    if (m && r.method === method) return r.handler({ req, path, method, now: Date.now(), m });
  }
  const user = currentUser(req);
  if (!user) return json({ error: "unauthorized" }, 401);
  sweep();
  if (readConfig().seed_new_users) ensureUserLinks(user);
  const now = Date.now();
  const body = async () => { try { return await req.json(); } catch { return {}; } };
  for (const r of ROUTES) {
    const m = match(r, path);
    if (m && r.method === method) return r.handler({ req, path, method, user, now, m, body });
  }
  return json({ error: "not found" }, 404);
}
