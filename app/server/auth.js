// auth.js — whitelist + scrypt verification, session cookies, the login lock.
import { scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db.js";
import { readConfig } from "./http.js";

export function verify(username, password) {
  const u = readConfig().users?.[username];
  if (!u) return false;
  const hash = scryptSync(password, Buffer.from(u.salt, "hex"), 64);
  const expected = Buffer.from(u.hash, "hex");
  return hash.length === expected.length && timingSafeEqual(hash, expected);
}

export function currentUser(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (!m) return null;
  const row = db.query("SELECT username, expires FROM sessions WHERE token=?").get(m[1]);
  if (!row || row.expires < Date.now()) return null;
  return row.username;
}

// strict counter: every 10 failed logins = one hard 5-minute lock, never more or less
export const loginFails = new Map();   // username -> { count, lockUntil }

export function loginLocked(u) {
  const f = loginFails.get(u);
  if (!f || !f.lockUntil || f.lockUntil < Date.now()) return false;
  if (f.lockUntil < Date.now() + 1) loginFails.delete(u);   // lock served: a fresh set of 10
  return true;
}

export function recordLoginFail(u) {
  const f = loginFails.get(u) || { count: 0, lockUntil: 0 };
  f.count++;
  if (f.count >= 10) { f.lockUntil = Date.now() + 5 * 60000; f.count = 0; }
  loginFails.set(u, f);
}
