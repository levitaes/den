// routes/auth.js — login (pre-auth; the only route without a session)
import { randomBytes } from "node:crypto";
import { json, readConfig } from "../http.js";
import { db } from "../db.js";
import { verify, loginLocked, recordLoginFail, loginFails } from "../auth.js";

export const ROUTES = [
  { method: "POST", pattern: "/api/login", handler: async (c) => {
    const { req, path, method, user, now, m } = c;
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
  } },
];
