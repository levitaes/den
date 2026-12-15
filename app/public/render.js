// render.js — one render() for every state; row template, status bars, hints.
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
            mark = it.pinned ? "*" : " ";
            name = it.name;
            desc = it.untagged ? `${it.count} note${it.count === 1 ? "" : "s"} without a tag`
              : it.deleted ? `${it.count} deleted note${it.count === 1 ? "" : "s"}, purge at 30d`
              : `${it.count} link${it.count === 1 ? "" : "s"}`;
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
            <span class="name"${hl}>${it.kind === "tag" ? '<span class="thash">#</span>' : ""}${esc(name)}</span>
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

const noteTargets = () => [...main.querySelectorAll("#note a:not([data-toc]), #note input[data-task]")];

function markNoteSel(targets = noteTargets()) {
  targets.forEach(el => el.classList.remove("nsel"));
  if (state.note && state.sel !== null && targets[state.sel]) targets[state.sel].classList.add("nsel");
}
