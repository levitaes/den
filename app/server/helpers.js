// helpers.js — url normalization, csv parsing, link seeding, page-title fetching.
import { existsSync, readFileSync } from "node:fs";
import { db } from "./db.js";

export const validUrl = (u) => { try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:"; } catch { return false; } };

// accept "google.com" and normalize to "https://google.com"
export const normalizeUrl = (u) => {
  u = String(u || "").trim();
  if (!u) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
  return validUrl(u) ? u : null;
};

export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// seed a new user's links from the csv bind mount, when the config allows it
export function ensureUserLinks(username) {
  const count = db.query("SELECT COUNT(*) AS c FROM links WHERE username=?").get(username).c;
  if (count > 0) return;
  const seedFile = "/seed/internet-entries.csv";
  if (!existsSync(seedFile)) return;
  const rows = parseCSV(readFileSync(seedFile, "utf8"));
  const ins = db.prepare("INSERT INTO links(username, name, url, description, favorite, added_by, created_at) VALUES(?,?,?,?,0,'seed',?)");
  const now = Date.now();
  let n = 0;
  for (const r of rows.slice(1)) {
    const [name, url, description] = r;
    if (name && url && /^https?:\/\//.test(url)) { ins.run(username, name, url, description || "", now + n++); }
  }
  console.log(`seeded ${n} links from CSV for user ${username}`);
}

// fetch a page's <title> for the reading list (browser UA so most sites answer)
export async function fetchTitle(url) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
    });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, 512 * 1024);
    const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    const t = m ? m[1].trim().replace(/\s+/g, " ") : "";
    return t ? t.slice(0, 300) : null;
  } catch { return null; }
}
