// core.js — app state, the data views (items), api + reload, shared helpers.
const VIEW_KEYS = ["links", "tags", "notes", "reading", "archive", "bookmarks"];

const state = {
  data: null,          // {user, links, notes, reading, archive}
  view: "links",
  idx: 0,
  count: "",
  gPending: false,
  filter: "",
  tag: null,          // selected tag when browsing a tag's links
  stack: [],
  prompt: null,        // {mode:'search'|'cmd'}
  confirm: null,       // {label, run}
  note: null,
  sel: null,           // selected target (link/checkbox) in the note view; null = none
  msg: "",
  form: null,
};

const $ = (id) => document.getElementById(id);
const main = $("main");

const api = async (path, opts = {}) => {
  const r = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401 && path !== "/api/login") { showLogin(); throw new Error("unauthorized"); }
  return r.json();
};

function flash(msg) {
  state.msg = msg;
  render();
  setTimeout(() => { if (state.msg === msg) { state.msg = ""; render(); } }, 2500);
}

const hay = (it) => ((it.name || it.title || "") + " " + (it.url || "") + " " + (it.description || it.body || "") + " " + (it.tags || "")).toLowerCase();
const linkTags = (l) => (l.tags || "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean);

// pins ignore ordering: they sit on top of whatever list they're in; the rest keep
// their natural sort (alphabetical, by time, by expiry). stable, so pinned groups
// keep the underlying order among themselves.
const pinnedFirst = (its) => its.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));

function items(view) {
  const d = state.data;
  if (view === "links") return pinnedFirst(d.links.filter(l => l.favorite).map(l => ({ kind: "link", ...l })));
  if (view === "bookmarks") return pinnedFirst(d.links.filter(l => !l.favorite).map(l => ({ kind: "link", ...l })));
  if (view === "notes") return d.notes.filter(n => !n.deleted_at).map(n => ({ kind: "note", ...n }));
  if (view === "tags") {
    const all = [...d.links.map(l => ({ kind: "link", ...l })), ...d.notes.map(n => ({ kind: "note", ...n }))];
    const live = (it) => !(it.kind === "note" && it.deleted_at);   // trashed notes exist only in #deleted
    if (state.tag) {
      // reserved folder: notes without any tag
      if (state.tag.toLowerCase() === "untagged")
        return pinnedFirst(all.filter(it => it.kind === "note" && !it.deleted_at && linkTags(it).length === 0));
      // reserved folder: soft-deleted notes (purge at 30 days; deleting here is final)
      if (state.tag.toLowerCase() === "deleted")
        return all.filter(it => it.kind === "note" && it.deleted_at)
                  .sort((a, b) => b.deleted_at - a.deleted_at);   // most recently deleted first
      // pinned notes float to the top of their folder (stable sort keeps the rest in place)
      return pinnedFirst(all.filter(it => live(it) && linkTags(it).includes(state.tag.toLowerCase())));
    }
    const counts = {};
    for (const it of all) { if (!live(it)) continue; for (const t of linkTags(it)) counts[t] = (counts[t] || 0) + 1; }
    const folders = new Set([...(d.tags || []).map(t => (t.name || t).toLowerCase()), ...Object.keys(counts)]);
    const pinnedFolders = {};
    for (const t of (d.tags || [])) if (t.pinned) pinnedFolders[(t.name || t).toLowerCase()] = 1;
    const list = pinnedFirst([...folders].sort().map(t => ({ kind: "tag", name: t, count: counts[t] || 0, pinned: pinnedFolders[t] || 0 })));
    const nUntagged = d.notes.filter(n => linkTags(n).length === 0 && !n.deleted_at).length;
    if (nUntagged) list.push({ kind: "tag", name: "untagged", count: nUntagged, untagged: true });   // bottom, above #deleted
    const nDeleted = d.notes.filter(n => n.deleted_at).length;
    if (nDeleted) list.push({ kind: "tag", name: "deleted", count: nDeleted, deleted: true });       // very bottom
    return list;
  }
  if (view === "reading") return pinnedFirst(d.reading.map(r => ({ kind: "read", ...r })));
  return pinnedFirst(d.archive.map(r => ({ kind: "read", archived: true, ...r })));
}

function matchIdx(list) {
  if (!state.filter) return list.map((_, i) => i);
  const f = state.filter.toLowerCase();
  return list.map((it, i) => [it, i]).filter(([it]) => hay(it).includes(f)).map(([, i]) => i);
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// relative age for rows: minutes/hours/days, then "Mon 12" once it's older than a month
// (links: added — created_at; notes: last edited — updated_at)
const rel = (ts) => {
  if (!ts) return "";
  const d = Date.now() - ts;
  if (d < 3600000) return Math.max(1, Math.round(d / 60000)) + "m";
  if (d < 86400000) return Math.round(d / 3600000) + "h";
  if (d < 30 * 86400000) return Math.round(d / 86400000) + "d";
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

// note bodies are rendered by markdownParser.js (loaded before this file);
// md() escapes HTML and linkifies bare URLs — see markdownParser.js for the subset it supports.

// ---- the address bar mirrors app state: ?v=tags&t=dev&n=5 ----
// drill-downs (note, folder) push — browser Back walks them; plain view switches
// replace — Back skips tab wandering. pushState/popstate cost nothing: no request,
// no refetch, just a render on the way back.
const stateToUrl = () => {
  const p = new URLSearchParams();
  if (state.view !== VIEW_KEYS[0]) p.set("v", state.view);
  if (state.tag) p.set("t", state.tag);
  if (state.note) p.set("n", state.note.id);
  const q = p.toString();
  return location.pathname + (q ? "?" + q : "");
};

const applyUrl = () => {
  if (!state.data) return;   // before boot
  const p = new URLSearchParams(location.search);
  const v = p.get("v");
  state.view = VIEW_KEYS.includes(v) ? v : VIEW_KEYS[0];
  const t = p.get("t");
  state.tag = state.view === "tags" && t ? t : null;
  const n = p.get("n") ? state.data.notes.find(x => x.id === +p.get("n")) : null;
  state.note = n ? { kind: "note", ...n } : null;
  state.sel = null;
  state.stack = [];   // the url is authoritative after a browser navigation
  state.idx = 0;
  render();
};
