// keys.js — global keydown dispatch, navigation (backOneLevel), note-target activation.
// (the single backOneLevel — a duplicate from the file split once shadowed this one,
// which is why the url stopped following esc until the dup was found and deleted)
function backOneLevel() {
  const p = state.stack.pop();
  state.note = null;
  state.sel = null;
  if (p) { state.view = p.view; state.idx = p.idx; state.tag = p.tag ?? null; }
  else state.tag = null;
  history.replaceState(null, "", stateToUrl());   // the url follows esc, too
}

function noteEnter() {
  const targets = noteTargets();
  const el = targets[state.sel];
  if (!el) { activate(); return; }
  el.scrollIntoView({ block: "nearest" });   // Enter brings the target into view — the only place selection scrolls
  el.click();   // anchors navigate, checkboxes toggle (+save via the parser's click handler)
}

// :command history — persisted in localStorage, cycled with ↑/↓ while the command prompt is open

// exclusive key phases, in order: whichever one claims the key, the rest never see it.
// a new phase goes into PHASES, above the bindings — the loop enforces the return.
const promptKey = (e) => {
  if (!state.prompt) return false;
  if (e.key === "Enter") { e.preventDefault(); closePrompt(true); }
  else if (e.key === "Escape") { e.preventDefault(); closePrompt(false); }
  return true;
};

const formKey = (e) => {
  if (!state.form) return false;
  if (e.key === "Escape") { e.preventDefault(); state.form = null; render(); }
  // enter submits from single-line fields (validation lives in saveForm); in textareas
  // (note body, description) it inserts a newline instead — phones cannot shift+enter,
  // so enter must never submit there. enter on a button clicks it natively.
  else if (e.key === "Enter" && e.target.tagName !== "BUTTON" && e.target.tagName !== "TEXTAREA") {
    e.preventDefault();
    saveForm();
  }
  return true;
};

const confirmKey = (e) => {
  if (!state.confirm) return false;
  if (e.key === "y") { const c = state.confirm; state.confirm = null; c.run(); }   // run() reloads and renders itself
  else if (e.key === "n" || e.key === "Escape") { state.confirm = null; flash("cancelled"); }
  e.preventDefault(); render();
  return true;
};

const PHASES = [promptKey, formKey, confirmKey];

document.addEventListener("keydown", async (e) => {
  for (const phase of PHASES) if (phase(e)) return;
  if (!state.data) return;
  // undo/redo on the OS binding (⌘z / ctrl+z; shift or ctrl+y to redo), backed by the
  // note history. in the browsing state; inside an edit box the box owns its keys and
  // the browser's native box-undo runs instead
  if ((e.metaKey || e.ctrlKey) && !e.altKey &&
      (e.key.toLowerCase() === "z" || (e.ctrlKey && e.key.toLowerCase() === "y"))) {
    if (state.note && window.noteUndo) {
      e.preventDefault();
      if (e.shiftKey || (e.ctrlKey && e.key.toLowerCase() === "y")) await window.noteRedo();
      else await window.noteUndo();
    }
    return;
  }
  // half-viewport jumps: ctrl+d down, ctrl+u up — no macOS Firefox collision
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
    case "Enter": {
      if (e.shiftKey && !state.note) {
        const it = items(state.view)[state.idx];
        if (it && it.kind === "link") { window.open(it.url, "_blank"); break; }
        if (it && it.kind === "note") { window.open("/?n=" + it.id, "_blank"); break; }
      }
      if (state.note && state.sel !== null) noteEnter();   // act on the selected link/checkbox
      else await activate();
      break;
    }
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
    case "w":
      if (state.note && typeof writerOpen === "function") writerOpen(state.note);   // the writer exists only inside a note
      break;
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
