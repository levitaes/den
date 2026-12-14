// levitaes dashboard — OLED black SPA with keyboard-first navigation.
// keys: gg G h j k l, counts (3j / 10k), Enter=open, Esc=back,
//       / search (highlight + jump to first match, n/N cycles matches), : commands, f pin, a add, e edit note, x delete (y/n confirm)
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
  insert: null,        // {id, title, tags, initialBody} while the note body is being edited in place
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

function render() {
  if (!state.data) return;
  $("views").innerHTML = VIEW_KEYS.map((v, i) =>
    (i === 1 || i === 3 || i === 5 ? `<span class="sep">│</span>` : "") +   // groups: links │ tags notes │ reading archive │ bookmarks
    `<span data-v="${v}" class="${v === state.view ? "on" : ""}">${v}</span>`).join("");
  document.querySelectorAll("#views span").forEach(s =>
    s.onclick = () => { setView(s.dataset.v); render(); });
  $("user").textContent = `${state.data.user} ${state.data.session_days}d`;

  if (state.note) {
    const imgs = (state.note.images || []).map(im =>
      `<a href="/api/img/${im.id}" target="_blank" rel="noopener"><img class="note-img" src="/api/img/${im.id}" loading="lazy" alt=""></a>`).join("");
    // insert mode: the body becomes an editable textarea in place; title & images stay read-only
    const body = state.insert
      ? `<textarea id="ins-body" class="note-body" spellcheck="false"></textarea>`
      : `<div class="note-body">${md(state.note.body)}</div>`;
    main.innerHTML = `<div id="note"><h2>${esc(state.note.title)}</h2>${body}${imgs ? `<div class="note-imgs">${imgs}</div>` : ""}</div>`;
    const t = $("ins-body");
    if (t) { t.value = state.insert.initialBody; t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    markNoteSel();   // re-apply the j/k selection highlight after a rebuild
    if (window.noteOpen) window.noteOpen(state.note.id, state.note.body);   // live editor: seed undo history
  } else {
    const list = items(state.view);
    const ms = new Set(matchIdx(list));
    state.idx = Math.max(0, Math.min(state.idx, Math.max(0, list.length - 1)));
    main.innerHTML = list.length === 0
      ? `<div class="row"><span class="desc">(empty)</span></div>`
      : list.map((it, i) => {
          let mark = "", name = "", url = "", desc = "";
          if (it.kind === "tag") {
            mark = "#";
            name = "#" + it.name;
            desc = it.untagged ? `${it.count} note${it.count === 1 ? "" : "s"} without a tag`
              : it.deleted ? `${it.count} deleted note${it.count === 1 ? "" : "s"}, purge at 30d`
              : `${it.count} link${it.count === 1 ? "" : "s"}`;
            if (it.pinned) mark = "*";
          } else if (it.kind === "link") {
            mark = it.pinned ? "*" : " ";
            name = it.name; url = it.url; desc = it.description;
          } else if (it.kind === "note") {
            mark = it.pinned ? "*" : " ";
            name = it.title;
            desc = it.deleted_at
              ? `deleted ${Math.max(1, Math.round((Date.now() - it.deleted_at) / 86400000))}d ago, purge at 30d`
              : (it.body || "").split("\n")[0];
          } else {
            mark = it.pinned ? "*" : (it.archived ? "✕" : "◷");
            name = it.title; url = it.url;
            desc = it.archived
              ? `archived ${Math.round((Date.now() - it.archived_at) / 86400000)}d ago`
              : `${it.days_left}d left, auto-archive at 0`;
          }
          const hl = state.filter && ms.has(i) ? ' class="hl"' : "";
          const ln = i === state.idx ? "0" : String(Math.abs(i - state.idx));
          return `<div class="row ${i === state.idx ? "sel" : ""}" data-i="${i}">
            <span class="ln">${ln}</span>
            <span class="mark">${mark}</span>
            <span class="name"${hl}>${esc(name)}</span>
            <span class="url">${esc(url)}</span>
            <span class="desc">${esc(desc)}</span>
            <span class="date">${esc(rel(it.created_at || it.updated_at))}</span></div>`;
        }).join("");
    main.querySelectorAll(".row").forEach(r =>
      r.onclick = () => { state.idx = +r.dataset.i; activate(); });
    const sel = main.querySelector(".row.sel");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  }

  const list = items(state.view);
  const nMatch = state.filter ? matchIdx(list).length : list.length;
  const viewName = state.view + (state.view === "tags" && state.tag ? " / #" + state.tag : "");
  $("s-left").textContent = `${viewName}${state.filter ? " /" + state.filter : ""} ${list.length} items${state.filter ? ` ${nMatch} matches` : ""} #${state.idx + 1}`;
  $("s-mid").textContent = state.count || (state.gPending ? "g" : "");
  $("s-msg").innerHTML = state.confirm
    ? `${esc(state.confirm.label.replace(/\s*\[y\/n\]$/, ""))} [<span data-key="y">y</span>/<span data-key="n">n</span>]`   // y/n are clickable
    : state.msg;
  const inTrash = state.view === "tags" && (state.tag || "").toLowerCase() === "deleted";
  const cur = state.note || list[state.idx];
  const canIns = !!state.note;   // "i insert" only in the note view (after selecting a note)
  // status hints are clickable — each span presses its key
  const hint = (k, label) => `<span data-key="${k}">${label}</span>`;
  $("s-right").innerHTML = state.insert
    ? hint("Escape", "esc save & close")
    : [
        hint("Escape", "esc back"),
        hint("/", "/ search"),
        hint(":", ": cmd"),
        hint("f", "f pin"),
        ...(inTrash && !state.note ? [hint("u", "u restore")] : []),
        ...(canIns ? [hint("i", "i insert")] : []),
        hint("a", "a add"),
        hint("e", "e edit"),
        hint("x", "x del"),
      ].join(' <span class="hsep">|</span> ');
  $("prompt").hidden = !state.prompt;
  $("form").hidden = !state.form;
}

async function activate() {
  const it = items(state.view)[state.idx];
  if (!it) return;
  if (it.kind === "link" || it.kind === "read") {
    location.href = it.url;   // same tab, like a normal link
  } else if (it.kind === "note") {
    state.stack.push({ view: state.view, idx: state.idx, tag: state.tag });
    state.note = it;
    state.sel = null;   // fresh note view: no target selected
  } else if (it.kind === "tag") {
    state.stack.push({ view: state.view, idx: state.idx, tag: state.tag });
    state.tag = it.name;
    state.idx = 0;
  }
  render();
}

// walk back one level: note -> tag -> tag list (esc, and h/l when inside a note or tag)
function backOneLevel() {
  const p = state.stack.pop();
  state.note = null;
  state.sel = null;
  if (p) { state.view = p.view; state.idx = p.idx; state.tag = p.tag ?? null; }
  else state.tag = null;
}

// ---- note view targets: links, images, task checkboxes (j/k selection, Enter acts) ----
// toc entries (a[data-toc]) are mouse/touch only — they're excluded from the j/k walk
const noteTargets = () => [...main.querySelectorAll("#note a:not([data-toc]), #note input[data-task]")];

function markNoteSel(targets = noteTargets()) {
  targets.forEach(el => el.classList.remove("nsel"));
  if (state.note && state.sel !== null && targets[state.sel]) targets[state.sel].classList.add("nsel");
}

function noteEnter() {
  const targets = noteTargets();
  const el = targets[state.sel];
  if (!el) { activate(); return; }
  el.scrollIntoView({ block: "nearest" });   // Enter brings the target into view — the only place selection scrolls
  el.click();   // anchors navigate, checkboxes toggle (+save via the parser's click handler)
}

// :command history — persisted in localStorage, cycled with ↑/↓ while the command prompt is open
const cmdHist = (() => { try { return JSON.parse(localStorage.getItem("cmdhist") || "[]"); } catch { return []; } })();
let histPos = 0;

function openPrompt(mode) {
  state.prompt = { mode };
  histPos = cmdHist.length;   // start below history: ↑ recalls the last command
  $("pchar").textContent = mode === "search" ? "/" : ":";
  const inp = $("pinput");
  inp.value = mode === "search" ? state.filter : "";
  render();
  inp.focus();
}

function closePrompt(commit) {
  const inp = $("pinput"), mode = state.prompt.mode;
  if (commit) {
    if (mode === "search") {
      state.filter = inp.value.trim();
      const ms = matchIdx(items(state.view));
      state.idx = ms.length ? ms[0] : 0;
      flash(state.filter ? (ms.length ? `${ms.length} match(es) — n/N to jump` : "no matches") : "filter cleared");
    } else {
      const c = inp.value.trim();
      if (c && cmdHist[cmdHist.length - 1] !== c) {   // consecutive duplicates aren't re-stored
        cmdHist.push(c);
        if (cmdHist.length > 50) cmdHist.shift();
        try { localStorage.setItem("cmdhist", JSON.stringify(cmdHist)); } catch {}
      }
      runCmd(c);
    }
  }
  state.prompt = null;
  render();
}

// ---- themes: listed in :help, applied with :theme <name>, persisted in localStorage ----
const THEMES = {
  default: { bg: "#000000", fg: "#e8e8e8", dim: "#6b6b6b", accent: "#af5f00", line: "#1c1c1c", code: "#111111", seldim: "#555555" },   // the original OLED look
  nier:    { bg: "#dcd8c0", fg: "#454138", dim: "#8a8471", accent: "#7d3529", line: "#c3bdab", code: "#ccc7b1", seldim: "#a29c87" },
  nord:    { bg: "#2e3440", fg: "#d8dee9", dim: "#616e88", accent: "#88c0d0", line: "#3b4252", code: "#333b47", seldim: "#4c566a" },
  gruvbox: { bg: "#282828", fg: "#d5cfb9", dim: "#928374", accent: "#fe8019", line: "#3c3836", code: "#32302e", seldim: "#555555",
    // the expanded gruvbox: per-level headings, its own bold, a real highlight background.
    // every other theme derives these from accent/fg and keeps its old look.
    h1: "#d15f11", h2: "#d49b24", h3: "#96932a", h4: "#74a277", h5: "#498585", h6: "#aa6782",
    bold: "#fff8d9", hlBg: "#b67615", hlFg: "#282828" },
  alon:    { bg: "#f3b6b1", fg: "#503931", dim: "#7c674a", accent: "#c84b6d", line: "#ecc5bd", code: "#f5d2cb", seldim: "#d9a9a3" },
};

function applyTheme(name) {
  const t = THEMES[name];
  if (!t) return;
  const r = document.documentElement.style;
  r.setProperty("--bg", t.bg);
  r.setProperty("--fg", t.fg);
  r.setProperty("--sel-bg", t.fg);   // selection inverts: fg background...
  r.setProperty("--sel-fg", t.bg);   // ...bg text
  r.setProperty("--dim", t.dim);
  r.setProperty("--accent", t.accent);
  r.setProperty("--line", t.line);
  r.setProperty("--code-bg", t.code);
  r.setProperty("--sel-dim", t.seldim);   // url/desc on the selected row, readable on the inverted bar
  // gruvbox expansion: per-level headings, distinct bold, highlight background. themes
  // without these keys derive them — accent headings, fg bold, accent-text highlight on
  // no background — which is exactly how they have always looked.
  for (let i = 1; i <= 6; i++) r.setProperty("--h" + i, t["h" + i] || t.accent);
  r.setProperty("--bold", t.bold || t.fg);
  r.setProperty("--hl-bg", t.hlBg || "transparent");
  r.setProperty("--hl-fg", t.hlFg || t.accent);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute("content", t.bg);   // browser chrome follows the theme
  try { localStorage.setItem("theme", name); } catch {}
}

function runCmd(c) {
  const [cmd, ...rest] = c.toLowerCase().split(/\s+/);
  const arg = rest.join(" ");
  if (cmd === "theme" && THEMES[arg]) {
    applyTheme(arg);
    flash("theme: " + arg);
  } else if (cmd === "theme") {
    flash("no such theme: " + arg);
  } else if (cmd === "stats") {
    // one-shot snapshot in the message bar; the next input re-renders and clears it
    $("s-msg").textContent = "loading stats…";
    api("/api/stats").then(s => {
      const fmt = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + "G" : Math.round(b / 1e6) + "MB";
      $("s-msg").textContent = `cpu ${s.cpu}% | ram ${fmt(s.memUsed)}/${fmt(s.memTotal)} | disk ${fmt(s.diskUsed)}/${fmt(s.diskTotal)}`;
    });
  } else if (cmd === "table") {
    // global toggle for the table of contents (on by default; notes with any heading get one)
    const off = (() => { try { return localStorage.getItem("table") === "off"; } catch { return false; } })();
    try { localStorage.setItem("table", off ? "on" : "off"); } catch {}
    flash("table: " + (off ? "on" : "off"));
  } else if (cmd === "logout") {
    api("/api/logout", { method: "POST" }).then(() => location.reload());
  } else if (cmd === "help") {
    // same persistence as :stats — written after the surrounding renders, stays until the next input
    Promise.resolve().then(() => { $("s-msg").textContent = ":theme " + Object.keys(THEMES).join("|") + "  :stats  :table  :help  :logout   (touch: hold row=edit, hold tab=add)"; });
  } else if (cmd) flash("unknown command: " + cmd);
  render();
}

function setView(v) { state.view = v; state.idx = 0; state.note = null; state.tag = null; state.stack = []; }

// ---- insert mode: edit the note body in place, inside the note view ----
function openInsert(it) {
  state.insert = { id: it.id, title: it.title, tags: it.tags || "", initialBody: it.body || "" };
  render();
}

async function closeInsert(save) {
  const ins = state.insert;
  const body = $("ins-body").value;
  state.insert = null;
  render();
  if (save && ins) {
    const cur = state.data.notes.find(n => n.id === ins.id);
    if (!cur) return;
    if (typeof window.histAppend === "function") window.histAppend(ins.id, body);   // undo history
    await api(`/api/notes/${ins.id}`, { method: "PUT", body: { title: cur.title, body, tags: cur.tags } });
    await reload();
    if (state.note) { const upd = state.data.notes.find(n => n.id === state.note.id); if (upd) state.note = { kind: "note", ...upd }; }
    flash("note saved");
  }
}

// ---- add/edit form (a = add, e = edit) ----
function openForm(item) {
  const kind = item ? item.kind
    : state.view === "tags" && !state.tag ? "tag"
    : state.view === "notes" || (state.view === "tags" && !!state.tag) ? "note"
    : state.view === "reading" || state.view === "archive" ? "read"
    : "link";
  const archived = item ? !!item.archived : state.view === "archive";
  state.form = {
    kind,
    editId: item ? item.id : null,
    editName: item && item.kind === "tag" ? item.name : null,   // folder rename: original name
    favorite: item ? !!item.favorite : state.view === "links",
    archived,   // read items: target the archive instead of the reading list
    queue: [],
  };
  $("f-title").textContent = item
    ? kind === "tag" ? "rename tag"
    : `edit ${kind === "read" ? (archived ? "archived item" : "reading item") : kind}`
    : kind === "note" ? "new note" : kind === "tag" ? "new tag" : kind === "read" ? (archived ? "add to archive" : "add to reading") : "add link";
  $("f-fields").innerHTML = kind === "note"
    ? `<label>title</label><input id="f-0" value="${esc(item ? item.title : "")}">
       <label>body</label><textarea id="f-1">${esc(item ? item.body : "")}</textarea>
       <label>tags (comma separated)</label><input id="f-3" value="${esc(item ? item.tags : (state.view === "tags" && state.tag && state.tag.toLowerCase() !== "untagged" ? state.tag : ""))}">
       <label>images</label>
       <div id="f-imgs">${item && item.images ? item.images.map(im => `<span class="fimg" data-id="${im.id}"><img src="/api/img/${im.id}"><button type="button" data-del="${im.id}">✕</button></span>`).join("") : ""}</div>
       <div id="dropzone">drop images or image links here  png/jpg/gif/webp  max 5MB<button type="button" id="f-addimg">+ add image</button></div>
       <input id="f-img" type="file" accept="image/*" multiple hidden>
       <div id="f-queue"></div>`
    : kind === "read"
    ? `<label>url</label><input id="f-0" value="${esc(item ? item.url : "")}" placeholder="https://…">` +
      (item ? `<label>title</label><input id="f-1" value="${esc(item.title)}">` : "")
    : kind === "tag"
    ? `<label>name</label><input id="f-0" value="${esc(item ? item.name : "")}">`
    : `<label>name</label><input id="f-0" value="${esc(item ? item.name : "")}">
       <label>url</label><input id="f-1" value="${esc(item ? item.url : "")}" placeholder="https://…">
       <label>description</label><textarea id="f-2">${esc(item ? item.description : "")}</textarea>`;
  render();
  document.querySelectorAll("#f-fields [data-del]").forEach(b =>
    b.onclick = async () => { await api(`/api/note-images/${b.dataset.del}`, { method: "DELETE" }); b.closest(".fimg").remove(); });
  const dz = $("dropzone"), inp = $("f-img");
  if (dz && inp && kind === "note") {
    $("f-addimg").onclick = () => inp.click();
    inp.onchange = () => { addFiles(inp.files); inp.value = ""; };
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault(); dz.classList.remove("over");
      // dragged link (e.g. an image URL) instead of a file
      const link = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "").trim();
      if (!e.dataTransfer.files.length && /^https?:\/\//i.test(link)) {
        state.form.queue.push({ url: link });
        renderQueue();
        return;
      }
      addFiles(e.dataTransfer.files);
    });
    renderQueue();
  }
  $("f-0").focus();
}

function addFiles(fileList) {
  if (!state.form) return;
  for (const file of fileList) {
    if (!file.type.startsWith("image/")) { flash("skipped (not an image): " + file.name); continue; }
    if (file.size > 5 * 1024 * 1024) { flash("skipped (max 5MB): " + file.name); continue; }
    state.form.queue.push(file);
  }
  renderQueue();
}

function renderQueue() {
  const q = $("f-queue");
  if (!q || !state.form) return;
  q.innerHTML = state.form.queue.map((file, i) => {
    const src = file.url ? file.url : URL.createObjectURL(file);
    const label = file.url ? file.url : file.name;
    return `<span class="fimg"><img src="${esc(src)}"><button type="button" data-q="${i}">✕</button><span class="qname">${esc(label)}</span></span>`;
  }).join("");
  q.querySelectorAll("[data-q]").forEach(b =>
    b.onclick = () => { state.form.queue.splice(+b.dataset.q, 1); renderQueue(); });
}

async function saveForm() {
  const f = state.form;
  if (!f) return;
  if (f.kind === "tag") {
    const name = $("f-0").value.trim();
    if (!name) return flash("name required");
    if (f.editName) await api(`/api/tags/${encodeURIComponent(f.editName)}`, { method: "PUT", body: { name } });
    else await api("/api/tags", { method: "POST", body: { name } });
    flash(f.editName ? "tag renamed" : "tag created");
  } else if (f.kind === "read") {
    const url = $("f-0").value.trim();
    if (!url) return flash("url required");
    if (f.editId) {
      const body = { url };
      if ($("f-1")) body.title = $("f-1").value.trim();
      await api(f.archived ? `/api/archive/${f.editId}` : `/api/reading/${f.editId}`, { method: "PUT", body });
      flash(f.archived ? "archived item updated" : "reading item updated");
    } else {
      await api(f.archived ? "/api/archive" : "/api/reading", { method: "POST", body: { url } });
      flash(f.archived ? "added to archive" : "added to reading (30d)");
    }
  } else if (f.kind === "note") {
    const title = $("f-0").value.trim();
    if (!title) return flash("title required");
    const body = $("f-1").value;
    const tags = $("f-3") ? $("f-3").value : "";
    let noteId = f.editId;
    if (f.editId) {
      if (typeof window.histAppend === "function") window.histAppend(f.editId, body);   // undo history
      await api(`/api/notes/${f.editId}`, { method: "PUT", body: { title, body, tags } });
    }
    else { const r = await api("/api/notes", { method: "POST", body: { title, body, tags } }); noteId = r.id; }
    let uploaded = 0;
    for (const file of (f.queue || [])) {
      let r;
      if (file.url) {
        r = await fetch(`/api/notes/${noteId}/images/from-url`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: file.url }),
        });
      } else {
        const fd = new FormData();
        fd.append("file", file);
        r = await fetch(`/api/notes/${noteId}/images`, { method: "POST", body: fd });
      }
      if (r.ok) uploaded++;
      else flash("failed: " + (file.url || file.name));
    }
    flash(f.editId ? "note updated" : "note saved" + (uploaded ? ` + ${uploaded} image(s)` : ""));
  } else {
    const name = $("f-0").value.trim(), url = $("f-1").value.trim();
    if (!name || !url) return flash("name + url required");
    const body = { name, url, description: $("f-2").value, favorite: f.favorite };
    if (f.editId) { await api(`/api/links/${f.editId}`, { method: "PUT", body }); flash("link updated"); }
    else { await api("/api/links", { method: "POST", body }); flash("link added"); }
  }
  state.form = null;
  await reload();
  if (state.note) {
    const upd = state.data.notes.find(n => n.id === state.note.id);
    if (upd) state.note = { kind: "note", ...upd }; else { state.note = null; if (state.stack.length) state.stack.pop(); }
  }
  render();
}

async function reload() {
  state.data = await api("/api/data");
  render();
}

// ---- key handling ----
document.addEventListener("keydown", async (e) => {
  if (state.prompt) {
    if (e.key === "Enter") { e.preventDefault(); closePrompt(true); }
    else if (e.key === "Escape") { e.preventDefault(); closePrompt(false); }
    return;
  }
  if (state.form) {
    if (e.key === "Escape") { e.preventDefault(); state.form = null; render(); }
    // enter submits from any field; validation lives in saveForm (title / url / name+url).
    // shift+enter in a textarea still inserts a newline; enter on a button clicks it natively.
    else if (e.key === "Enter" && e.target.tagName !== "BUTTON" && !(e.shiftKey && e.target.tagName === "TEXTAREA")) {
      e.preventDefault();
      saveForm();
    }
    return;
  }
  if (state.insert) {
    // fullscreen body editor: every key types into the textarea; esc (or ctrl/⌘+enter) saves & closes
    if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closeInsert(true); }
    return;
  }
  if (state.confirm) {
    if (e.key === "y") { const c = state.confirm; state.confirm = null; await c.run(); }
    else if (e.key === "n" || e.key === "Escape") { state.confirm = null; flash("cancelled"); }
    e.preventDefault(); render(); return;
  }
  if (!state.data) return;
  // undo/redo on the OS binding (⌘z / ctrl+z; shift or ctrl+y to redo), backed by the
  // note history. in the browsing state; inside an edit box the box owns its keys and
  // the browser's native box-undo runs instead
  if ((e.metaKey || e.ctrlKey) && !e.altKey &&
      (e.key.toLowerCase() === "z" || (e.ctrlKey && e.key.toLowerCase() === "y"))) {
    if (state.note && !state.insert && window.noteUndo) {
      e.preventDefault();
      if (e.shiftKey || (e.ctrlKey && e.key.toLowerCase() === "y")) await window.noteRedo();
      else await window.noteUndo();
    }
    return;
  }
  // vim-style half-viewport jumps: ctrl+d down, ctrl+u up — no macOS Firefox collision
  // (ctrl+d/ctrl+u are unbound there; both are preventDefault-able anyway)
  if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "d" || e.key === "u")) {
    e.preventDefault();
    const down = e.key === "d";
    if (state.note) {
      // reading a note: jump the note content by half the viewport
      main.scrollBy({ top: (down ? 1 : -1) * main.clientHeight / 2 });
      return;
    }
    const list0 = items(state.view);
    const row = main.querySelector(".row");
    const step = Math.max(1, Math.round((main.clientHeight || 600) / (((row && row.offsetHeight) || 30) * 2)));
    state.idx = down ? Math.min(list0.length - 1, state.idx + step) : Math.max(0, state.idx - step);
    state.count = ""; state.gPending = false;
    render();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest("a")) return; // focused link: let the browser handle Enter natively
  const k = e.key;
  const list = items(state.view);
  const n = () => parseInt(state.count, 10) || 1;

  if (/^[0-9]$/.test(k)) {
    if (k !== "0" || state.count !== "") state.count += k;
    e.preventDefault(); render(); return;
  }

  // note view: j/k scroll the note — and, secondarily, move the target selection through
  // links/checkboxes (never interrupting the scroll). g/G jump to the top/bottom of the note.
  if (state.note && ["j", "k", "ArrowDown", "ArrowUp", "g", "G"].includes(k)) {
    e.preventDefault();
    const down = k === "j" || k === "ArrowDown";
    if (k === "g" && !state.gPending) { state.gPending = true; state.count = ""; $("s-mid").textContent = "g"; return; }
    if (k === "g" || k === "G") {
      main.scrollTop = k === "G" ? main.scrollHeight : 0;
      state.gPending = false; state.count = ""; $("s-mid").textContent = "";
      return;
    }
    const targets = noteTargets();
    if (targets.length) {
      const step = n();
      if (state.sel === null) state.sel = down ? 0 : targets.length - 1;
      else state.sel = ((state.sel + (down ? step : -step)) % targets.length + targets.length) % targets.length;
    } else state.sel = null;
    main.scrollBy({ top: (down ? 1 : -1) * 28 * Math.max(1, n()) });   // the scroll is primary and constant
    state.count = ""; state.gPending = false; $("s-mid").textContent = "";
    markNoteSel(targets);
    return;
  }
  if (state.gPending && k !== "g") { state.gPending = false; $("s-mid").textContent = ""; }

  let handled = true;
  switch (k) {
    case "g":
      if (state.gPending) { state.idx = state.count ? Math.min(list.length - 1, n() - 1) : 0; state.count = ""; state.gPending = false; }
      else state.gPending = true;
      break;
    case "G": state.idx = state.count ? Math.min(list.length - 1, n() - 1) : list.length - 1; state.count = ""; state.gPending = false; break;
    case "j": case "ArrowDown": state.idx = Math.min(list.length - 1, state.idx + n()); state.count = ""; state.gPending = false; break;
    case "k": case "ArrowUp": state.idx = Math.max(0, state.idx - n()); state.count = ""; state.gPending = false; break;
    case "h": case "ArrowLeft": {
      if (state.note) break;   // inside a note: movement is blocked — esc first
      const i = VIEW_KEYS.indexOf(state.view);
      if (i > 0) setView(VIEW_KEYS[i - 1]);   // no wrap: stop at the first page
      state.count = ""; break;
    }
    case "l": case "ArrowRight": {
      if (state.note) break;   // inside a note: movement is blocked — esc first
      const i = VIEW_KEYS.indexOf(state.view);
      if (i < VIEW_KEYS.length - 1) setView(VIEW_KEYS[i + 1]);   // no wrap: stop at the last page
      state.count = ""; break;
    }
    case "n": {
      const ms = matchIdx(list);
      if (ms.length) { const next = ms.find(i => i > state.idx); state.idx = next === undefined ? ms[0] : next; }
      state.count = ""; state.gPending = false; break;
    }
    case "N": {
      const ms = matchIdx(list);
      if (ms.length) { const prev = [...ms].reverse().find(i => i < state.idx); state.idx = prev === undefined ? ms[ms.length - 1] : prev; }
      state.count = ""; state.gPending = false; break;
    }
    case "Enter":
      if (state.note && state.sel !== null) noteEnter();   // act on the selected link/checkbox
      else await activate();
      break;
    case "Escape":
      // walk back one level at a time: note -> tag -> tag list
      if (state.note || state.tag || state.stack.length) {
        backOneLevel();
      } else if (state.filter) { state.filter = ""; state.idx = 0; flash("filter cleared"); }
      break;
    case "/": openPrompt("search"); break;
    case ":": openPrompt("cmd"); break;
    case "f": {
      // universal pin: the same in every view — an entry floats to the top of its own
      // list and never moves between them. links vs bookmarks membership is fixed at
      // creation by the tab it was added from.
      const it = state.note || list[state.idx];
      if (!it) break;
      if (it.kind === "tag" && (it.untagged || it.deleted)) { flash("#" + it.name + " can't be pinned"); break; }
      it.pinned = it.pinned ? 0 : 1;
      flash(it.pinned ? "* pinned to top" : "unpinned");
      const route =
        it.kind === "link" ? `/api/links/${it.id}/pin` :
        it.kind === "note" ? `/api/notes/${it.id}/pin` :
        it.kind === "read" ? (it.archived ? `/api/archive/${it.id}/pin` : `/api/reading/${it.id}/pin`) :
        `/api/tags/${encodeURIComponent(it.name)}/pin`;
      await api(route, { method: "POST", body: { pinned: !!it.pinned } });
      await reload();
      if (state.note) { const upd = state.data.notes.find(n => n.id === state.note.id); if (upd) state.note = { kind: "note", ...upd }; }
      break;
    }
    case "u": {
      // restore — only in the reserved #deleted folder
      const it = list[state.idx];
      if (state.view === "tags" && (state.tag || "").toLowerCase() === "deleted" && it && it.kind === "note" && it.deleted_at) {
        await api(`/api/notes/${it.id}/restore`, { method: "POST" });
        flash("restored");
        await reload();
      }
      break;
    }
    case "x": {
      const it = list[state.idx];
      if (!it) break;
      if (it.kind === "link") {
        state.confirm = { label: `delete link '${it.name}'? [y/n]`, run: async () => { await api(`/api/links/${it.id}`, { method: "DELETE" }); flash("link deleted"); await reload(); } };
      } else if (it.kind === "note") {
        state.confirm = it.deleted_at
          ? { label: `purge '${it.title}'? final [y/n]`, run: async () => { await api(`/api/notes/${it.id}`, { method: "DELETE" }); flash("purged"); await reload(); } }
          : { label: `delete note '${it.title}'? [y/n]`, run: async () => { await api(`/api/notes/${it.id}`, { method: "DELETE" }); flash("moved to #deleted"); await reload(); } };
      } else if (state.view === "reading") {
        state.confirm = { label: `archive '${it.title}'? [y/n]`, run: async () => { await api(`/api/reading/${it.id}/archive`, { method: "POST" }); flash("archived"); await reload(); } };
      } else if (state.view === "archive") {
        state.confirm = { label: `delete '${it.title}'? [y/n]`, run: async () => { await api(`/api/archive/${it.id}`, { method: "DELETE" }); flash("deleted from archive"); await reload(); } };
      } else if (it.kind === "tag") {
        state.confirm = { label: `delete tag #${it.name}? [y/n]`, run: async () => { await api(`/api/tags/${encodeURIComponent(it.name)}`, { method: "DELETE" }); flash("tag deleted"); await reload(); } };
      }
      break;
    }
    case "i": {
      if (state.note) openInsert(state.note);   // insert only after a note is selected (opened)
      break;
    }
    case "a": openForm(null); break;   // in the tags list: creates a new tag; inside a tag: adds an item auto-tagged
    case "e": {
      const it = state.note || items(state.view)[state.idx];
      if (it && it.kind === "tag") {
        if (it.name === "untagged") flash("#untagged can't be renamed");   // reserved pseudo-tag
        else openForm(it);
      }
      else if (it && (it.kind === "note" || it.kind === "link" || it.kind === "read")) openForm(it);
      break;
    }
    default: handled = false;
  }
  if (handled) e.preventDefault();
  render();
});

// prompt input handles its own keys (stopPropagation so shortcuts don't fire while typing)
$("pinput").addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") { e.preventDefault(); closePrompt(true); }
  else if (e.key === "Escape") { e.preventDefault(); closePrompt(false); }
  else if (e.key === "ArrowUp" && state.prompt && state.prompt.mode === "cmd") {
    e.preventDefault();
    if (histPos > 0) e.target.value = cmdHist[--histPos];
  }
  else if (e.key === "ArrowDown" && state.prompt && state.prompt.mode === "cmd") {
    e.preventDefault();
    if (histPos < cmdHist.length) histPos++;
    e.target.value = histPos === cmdHist.length ? "" : cmdHist[histPos];   // past the end = a fresh empty command
  }
});

// don't let the browser navigate away when a file is dropped outside the zone while the form is open
["dragover", "drop"].forEach(ev => document.addEventListener(ev, (e) => { if (state.form) e.preventDefault(); }));
$("f-save").onclick = saveForm;
$("f-close").addEventListener("click", () => { if (state.form) { state.form = null; render(); } });   // the "esc to close" hint closes like esc
$("form").addEventListener("click", (e) => {
  if (e.target === $("form")) { state.form = null; render(); }   // clicked the backdrop, not the card: close like esc
});

// touch long-press, no new elements: hold a row (~550ms) to edit it, hold a view tab to
// add for that view. touch-only (pointerType), cancelled by movement so scrolling is never
// hijacked; the tap that follows a completed hold is suppressed so only one action fires.
let holdTimer = null, holdEl = null, holdFired = false;
const holdClear = () => { if (holdTimer) clearTimeout(holdTimer); holdTimer = null; holdEl = null; };
document.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch" || !e.target.closest) return;
  const el = e.target.closest(".row") || e.target.closest("#views span[data-v]");
  if (!el) return;
  holdFired = false;
  holdEl = el;
  const x0 = e.clientX, y0 = e.clientY;
  holdTimer = setTimeout(() => {
    holdTimer = null;
    holdFired = true;
    if (holdEl.dataset.v !== undefined) {   // a view tab: add for that view
      setView(holdEl.dataset.v);
      openForm(null);
    } else {                                // a row: edit that item (tag rows open the rename form)
      const it = items(state.view)[+holdEl.dataset.i];
      if (it) openForm(it);
    }
    holdEl = null;
  }, 550);
  const move = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) holdClear(); };
  const up = () => {
    holdClear();
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", up);
  };
  document.addEventListener("pointermove", move, { passive: true });
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
});
// the click that follows a completed hold must not also open the row/tab: swallow it
document.addEventListener("click", (e) => {
  if (!holdFired) return;
  holdFired = false;
  e.preventDefault();
  e.stopPropagation();
}, true);
// iOS fires contextmenu mid-hold: suppress while the gesture is active
document.addEventListener("contextmenu", (e) => { if (holdTimer || holdFired) e.preventDefault(); });

// guard: closing the tab with an unsaved note buffer asks first (the browser shows its own
// "changes may not be saved" dialog — custom text is no longer allowed in modern browsers).
// initialBody is the last-saved state in both editors (:w updates it), so this covers
// the insert editor.
window.addEventListener("beforeunload", (e) => {
  if (window.liveCommit) window.liveCommit();   // fluid edits autosave; land what we can on close
  const ta = $("ins-body");
  if (state.insert && ta && ta.value !== state.insert.initialBody) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// clicking a status-bar hint presses its key (same code path as the keyboard)
for (const id of ["s-right", "s-msg"]) $(id).addEventListener("click", (e) => {
  const s = e.target.closest("span[data-key]");
  if (!s) return;
  e.preventDefault();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: s.dataset.key, bubbles: true, cancelable: true }));
});

$("loginform").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("l-err").textContent = "";
  try {
    const r = await api("/api/login", { method: "POST", body: { username: $("l-user").value.trim(), password: $("l-pass").value } });
    if (r.ok) { $("login").hidden = true; $("app").hidden = false; await reload(); }
  } catch { $("l-err").textContent = "invalid credentials"; }
});

// restore theme
try {
  const t = localStorage.getItem("theme");
  if (t && THEMES[t]) applyTheme(t);   // stale names from old versions quietly fall back to default
} catch {}

// boot: if a session cookie exists we land straight in the app
api("/api/data").then((d) => {
  state.data = d;
  $("login").hidden = true;
  $("app").hidden = false;
  render();
}).catch(() => showLogin());

function showLogin() {
  $("login").hidden = false;
  $("app").hidden = true;
  $("l-user").focus();
}
