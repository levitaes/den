// mobile.js — the phone den. notes only, touch only: tap to open, hold for actions;
// back is the built-in system swipe, because the url keeps the history. its own app
// with zero code shared with the desktop den — the
// only bridge is the api: same cookie, same data, same db, served by the same
// den process from this very folder.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));
  const rel = (ts) => {
    if (!ts) return "";
    const d = Date.now() - ts;
    if (d < 3600000) return Math.max(1, Math.round(d / 60000)) + "m";
    if (d < 86400000) return Math.round(d / 3600000) + "h";
    if (d < 30 * 86400000) return Math.round(d / 86400000) + "d";
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  let data = null;               // the /api/data payload
  let view = { name: "tags" };   // tags | tag | note | edit | form
  let from = null;               // where the editor returns to after a save
  let flashT = null;
  let holdT = null, holdFired = false;

  // ---- the api: the only connection to the desktop den ----
  const api = async (path, opts = {}) => {
    const r = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 401) {
      if (path !== "/api/login") showLogin();   // a dead session: back to the card
      throw new Error("unauthorized");           // ...and a failed login says so
    }
    return r.json();
  };

  async function load(boot) {
    data = await api("/api/data");
    boot ? applyState() : render();   // the first load follows the url; actions keep the view
  }

  function flash(msg) {
    const s = $("status");
    s.textContent = msg;
    s.classList.add("on");
    clearTimeout(flashT);
    flashT = setTimeout(() => { s.classList.remove("on"); render(); }, 2500);
  }
  function hint(s) { if (!$("status").classList.contains("on")) $("status").textContent = s; }

  // ---- the url mirrors the view (?t=folder&n=note). the built-in system back
  // walks it, the ‹ buttons call history.back(), deep links land in place.
  // forward navigation pushes; action side-effects replace, so the stack stays clean.
  const viewToUrl = () => {
    const p = new URLSearchParams();
    if (view.name === "tag" || view.name === "note") p.set("t", view.tag);
    if (view.name === "note") p.set("n", view.id);
    const q = p.toString();
    return location.pathname + (q ? "?" + q : "");
  };
  const goView = (v, mode = "push") => {
    view = v;
    if (mode === "push") history.pushState({ v }, "", viewToUrl());
    else history.replaceState({ v }, "", viewToUrl());
    render();
  };
  const applyState = () => {
    if (!data) return;
    const p = new URLSearchParams(location.search);
    const t = p.get("t");
    const n = p.get("n") ? +p.get("n") : null;
    if (n && data.notes.some((x) => x.id === n)) {
      const nt = data.notes.find((x) => x.id === n);
      view = { name: "note", tag: t || (tagsOf(nt)[0] || "untagged"), id: n };
    } else if (t) view = { name: "tag", tag: t };
    else view = { name: "tags" };
    render();
  };
  window.addEventListener("popstate", () => applyState());

  // ---- folders and notes ----
  const tagsOf = (n) => String(n.tags || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);

  function folders() {
    const live = data.notes.filter((n) => !n.deleted_at);
    const counts = {};
    for (const n of live) for (const t of tagsOf(n)) counts[t] = (counts[t] || 0) + 1;
    const pin = {};
    for (const t of data.tags || []) pin[String(t.name || "").toLowerCase()] = t.pinned ? 1 : 0;
    const names = [...new Set([...Object.keys(counts), ...Object.keys(pin)])].sort();
    const rows = names.map((n) => ({ name: n, count: counts[n] || 0, pinned: pin[n] || 0 }));
    rows.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));   // pins float, order stays
    const nUn = live.filter((n) => !tagsOf(n).length).length;
    if (nUn) rows.push({ name: "untagged", count: nUn, untagged: 1 });
    const nDel = data.notes.filter((n) => n.deleted_at).length;
    if (nDel) rows.push({ name: "deleted", count: nDel, deleted: 1 });
    return rows;
  }

  function notesIn(tag) {
    if (tag === "untagged") return data.notes.filter((n) => !n.deleted_at && !tagsOf(n).length);
    if (tag === "deleted") return data.notes.filter((n) => n.deleted_at).sort((a, b) => b.deleted_at - a.deleted_at);
    return data.notes.filter((n) => !n.deleted_at && tagsOf(n).includes(tag))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  }

  const note = () => (view.id ? data.notes.find((n) => n.id === view.id) : null);

  // ---- tasks: tap flips the Nth checkbox in the body and saves ----
  function flipTask(body, idx) {
    let i = -1;
    return String(body).split("\n").map((line) => {
      const m = line.match(/^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\]([ \t]+)/);
      if (!m) return line;
      i++;
      if (i !== idx) return line;
      return m[1] + (m[2] === " " ? "[x]" : "[ ]") + m[3] + line.slice(m[0].length);
    }).join("\n");
  }

  async function doTask(n, idx) {
    const cur = data.notes.find((x) => x.id === n.id);
    if (!cur) return;
    const body = flipTask(cur.body, idx);
    cur.body = body;
    if (note() && note().id === cur.id) render();   // optimistic flip, save in flight
    await api(`/api/notes/${cur.id}`, { method: "PUT", body: { title: cur.title, body, tags: cur.tags } });
    await load();
  }

  // ---- rendering ----
  function render() {
    if (!data) return;
    $("login").hidden = true;
    $("app").hidden = false;
    $("top").innerHTML = `<span class="logo">den</span><span class="user">${esc(data.user)}</span>`;
    const main = $("main"), crumb = $("crumb");

    if (view.name === "tags") {
      crumb.innerHTML = "";
      main.innerHTML = folders().map((t) =>
        `<div class="trow" data-name="${esc(t.name)}">
           <span class="tmark ${t.pinned ? "pin" : ""}">${t.pinned ? "*" : "#"}</span>
           <span class="tname">${esc(t.name)}</span>
           <span class="tcount">${t.count} note${t.count === 1 ? "" : "s"}</span>
         </div>`).join("") + `<button class="fab" id="fab">+</button>`;
      main.querySelectorAll(".trow").forEach((r) => {
        tap(r, () => goView({ name: "tag", tag: r.dataset.name }));
        hold(r, () => tagSheet(r.dataset.name));
      });
      $("fab").onclick = () => { view = { name: "form", kind: "newtag" }; render(); };
      hint("hold for actions");
      return;
    }

    if (view.name === "tag") {
      const tag = view.tag;
      const notes = notesIn(tag);
      crumb.innerHTML = `<button class="bk" id="back">‹ tags</button>
        <span class="where"><span class="thash">#</span> ${esc(tag)}</span>`;
      main.innerHTML = (notes.length ? notes.map((n) => noteRow(n)).join("") : `<div class="empty">(empty)</div>`)
        + (tag === "untagged" || tag === "deleted" ? "" : `<button class="fab" id="fab">+</button>`);
      main.querySelectorAll(".nrow").forEach((r) => {
        tap(r, () => goView({ name: "note", tag, id: +r.dataset.id }));
        hold(r, () => noteSheet(+r.dataset.id, tag));
      });
      $("back").onclick = () => history.back();
      if ($("fab")) $("fab").onclick = () => { from = { name: "tag", tag }; view = { name: "edit", tag }; render(); };
      hint("hold for actions");
      return;
    }

    if (view.name === "note") {
      const n = note();
      if (!n) { view = { name: "tags" }; return render(); }
      crumb.innerHTML = `<button class="bk" id="back">‹ #${esc(view.tag)}</button>`
        + (n.deleted_at ? "" : `<button class="lnk" id="do-edit">edit</button>`);
      main.innerHTML = `<div class="ndoc"><h2>${esc(n.title)}</h2><div class="note-body">${md(n.body, n.toc !== 0)}</div></div>`;
      $("back").onclick = () => history.back();
      const ed = $("do-edit");
      if (ed) ed.onclick = () => { from = { name: "note", tag: view.tag, id: view.id }; view = { name: "edit", id: view.id, tag: view.tag }; render(); };
      main.querySelectorAll("input[data-task]").forEach((cb) => {
        cb.onclick = () => doTask(n, +cb.dataset.task);
      });
      hint("");
      return;
    }

    if (view.name === "edit") {
      const n = view.id ? data.notes.find((x) => x.id === view.id) : null;
      crumb.innerHTML = `<button class="bk" id="cancel">‹ cancel</button><button class="lnk sv" id="save">save</button>`;
      main.innerHTML = `<div class="fields">
          <label>title</label><input id="e-title" value="${esc(n ? n.title : "")}">
          <label>tags (comma separated)</label><input id="e-tags" value="${esc(n ? n.tags : (view.tag && view.tag !== "untagged" && view.tag !== "deleted" ? view.tag : ""))}">
          <label>body</label><textarea id="e-body">${esc(n ? n.body : "")}</textarea>
        </div>`;
      $("cancel").onclick = () => goView(from || { name: "tags" }, "replace");
      $("save").onclick = saveNote;
      hint("");
      return;
    }

    if (view.name === "form") {
      const renaming = view.kind === "rename";
      crumb.innerHTML = `<button class="bk" id="cancel">‹ cancel</button><button class="lnk sv" id="save">${renaming ? "save" : "create"}</button>`;
      main.innerHTML = `<div class="fields">
          <label>${renaming ? "rename #" + esc(view.tag) : "new folder name"}</label>
          <input id="f-name" value="${renaming ? esc(view.tag) : ""}">
        </div>`;
      $("cancel").onclick = () => goView({ name: "tags" }, "replace");
      $("save").onclick = saveTag;
      hint("");
    }
  }

  function noteRow(n) {
    const prev = n.deleted_at
      ? `deleted ${Math.max(1, Math.round((Date.now() - n.deleted_at) / 86400000))}d ago, purge at 30d`
      : String(n.body || "").split("\n")[0];
    return `<div class="nrow" data-id="${n.id}">
      <div class="nhead"><span class="ntitle">${n.pinned ? '<span class="pin">*</span> ' : ""}${esc(n.title)}</span><span class="ndate">${esc(rel(n.updated_at))}</span></div>
      <div class="nprev">${esc(prev)}</div>
    </div>`;
  }

  // ---- the long-press sheets ----
  function sheetOpen(title, rows) {
    $("shade").hidden = false;
    const sh = $("sheet");
    sh.hidden = false;
    sh.innerHTML = `<div class="srow first">${esc(title)}</div>`
      + rows.map((r, i) => `<div class="srow ${r.cls || ""}" data-i="${i}">${esc(r.label)}</div>`).join("")
      + `<div class="srow cancel" data-x>cancel</div>`;
    sh.querySelectorAll(".srow[data-i]").forEach((el) =>
      el.onclick = () => { sheetClose(); rows[+el.dataset.i].run(); });
    sh.querySelector("[data-x]").onclick = sheetClose;
  }
  function sheetClose() { $("sheet").hidden = true; $("shade").hidden = true; holdFired = false; }
  $("shade").onclick = sheetClose;

  function tagSheet(name) {
    if (name === "untagged" || name === "deleted") return flash("reserved folder");
    const t = (data.tags || []).find((x) => String(x.name || "").toLowerCase() === name);
    const pinned = !!(t && t.pinned);
    sheetOpen("# " + name, [
      { label: "edit", run: () => { view = { name: "form", kind: "rename", tag: name }; render(); } },
      { label: pinned ? "unpin" : "pin", run: async () => {
          await api(`/api/tags/${encodeURIComponent(name)}/pin`, { method: "POST", body: { pinned: !pinned } });
          await load(); flash(pinned ? "unpinned" : "pinned");
        } },
      { label: "delete", cls: "danger", run: async () => {
          await api(`/api/tags/${encodeURIComponent(name)}`, { method: "DELETE" });
          goView({ name: "tags" }, "replace");
          await load(); flash("tag deleted");
        } },
    ]);
  }

  function noteSheet(id, tag) {
    const n = data.notes.find((x) => x.id === id);
    if (!n) return;
    const rows = n.deleted_at
      ? [
          { label: "restore", run: async () => {
              await api(`/api/notes/${id}/restore`, { method: "POST" });
              await load(); flash("restored");
            } },
          { label: "purge", cls: "danger", run: async () => {
              await api(`/api/notes/${id}`, { method: "DELETE" });
              goView({ name: "tag", tag }, "replace");
              await load(); flash("purged");
            } },
        ]
      : [
          { label: "edit", run: () => { from = { name: "tag", tag }; view = { name: "edit", id, tag }; render(); } },
          { label: n.pinned ? "unpin" : "pin", run: async () => {
              await api(`/api/notes/${id}/pin`, { method: "POST", body: { pinned: !n.pinned } });
              await load(); flash(n.pinned ? "unpinned" : "pinned");
            } },
          { label: "delete", cls: "danger", run: async () => {
              await api(`/api/notes/${id}`, { method: "DELETE" });
              goView({ name: "tag", tag }, "replace");
              await load(); flash("moved to #deleted");
            } },
        ];
    sheetOpen(n.title, rows);
  }

  // ---- saving ----
  async function saveNote() {
    const title = $("e-title").value.trim();
    if (!title) return flash("title required");
    const body = $("e-body").value;
    const tags = $("e-tags").value.trim();
    const editing = view.id ? data.notes.find((x) => x.id === view.id) : null;
    if (editing) await api(`/api/notes/${editing.id}`, { method: "PUT", body: { title, body, tags } });
    else await api("/api/notes", { method: "POST", body: { title, body, tags } });
    goView(from || { name: "tags" }, "replace");
    await load();
    flash(editing ? "saved" : "created");
  }

  async function saveTag() {
    const name = $("f-name").value.trim();
    if (!name) return flash("name required");
    const renaming = view.kind === "rename";
    if (renaming) await api(`/api/tags/${encodeURIComponent(view.tag)}`, { method: "PUT", body: { name } });
    else await api("/api/tags", { method: "POST", body: { name } });
    goView({ name: "tags" }, "replace");
    await load();
    flash(renaming ? "renamed" : "created");
  }

  // ---- login ----
  function showLogin() {
    data = null;
    $("app").hidden = true;
    $("login").hidden = false;
  }

  $("loginform").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("l-err").textContent = "";
    try {
      const r = await api("/api/login", { method: "POST", body: { username: $("l-user").value.trim(), password: $("l-pass").value } });
      if (r.ok) await load(true);
    } catch { $("l-err").textContent = "invalid credentials"; }
  });

  // ---- gestures ----
  // tap with a hold guard: the click that follows a completed hold does nothing
  function tap(el, fn) {
    el.addEventListener("click", (e) => {
      if (holdFired) { holdFired = false; e.preventDefault(); e.stopPropagation(); return; }
      fn();
    });
  }

  // hold ~550ms for the action sheet; movement cancels
  function hold(el, fn) {
    el.addEventListener("pointerdown", (e) => {
      holdFired = false;
      const x0 = e.clientX, y0 = e.clientY;
      clearTimeout(holdT);
      holdT = setTimeout(() => { holdFired = true; holdT = null; fn(); }, 550);
      const move = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) clearTimeout(holdT); };
      const up = () => {
        clearTimeout(holdT);
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
      };
      document.addEventListener("pointermove", move, { passive: true });
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    });
  }

  // iOS raises the context menu mid-hold: keep it down while the gesture is live
  document.addEventListener("contextmenu", (e) => { if (holdT || holdFired) e.preventDefault(); });

  // boot: a session cookie straight in, otherwise the login card
  load(true).catch(() => {});
})();
