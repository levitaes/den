// writer.js — the w mode: a stackedit-shaped side-by-side writer for the body of
// the open note. opened with w from a note view; while it is up, it owns every
// key and the app sleeps underneath. the top bar turns into the toolbar — tools
// on the left, reader/export/print/save on the right — and the logo says writer.
// esc and cmd+s (ctrl+s) are the only shortcuts: a clean buffer exits, a dirty one
// asks first, and cmd+s saves. other toolbar actions have no key bindings yet.
//
// the undo/redo here is writer-local: snapshots of the buffer (typing debounced,
// every tool action immediate, ~200 deep). the server 24h undo still guards
// every save, exactly like the e form does.
(function () {
  const ta = () => document.getElementById("w-edit");
  const wmsg = (s) => { document.getElementById("w-msg").textContent = s; };
  const note = () => (typeof state !== "undefined" && state.data ? state.data.notes.find(n => n.id === noteId) : null);

  let open = false, dirty = false, ask = false, noteId = null, lastSaved = "";
  let undoS = [], redoS = [], snapT = null, viewT = null;
  let reader = (() => { try { return localStorage.getItem("w-reader") !== "0"; } catch { return true; } })();

  // ---- buffer state ----
  function markDirty() {
    const t = ta();
    dirty = t.value !== lastSaved;
    const words = t.value.trim() ? t.value.trim().split(/\s+/).length : 0;
    const n = note();
    document.getElementById("w-left").textContent = (n ? n.title : "") + (dirty ? " — unsaved" : "");
    document.getElementById("w-count").textContent = words + " words";
  }

  function pushUndo() {
    const t = ta();
    const top = undoS[undoS.length - 1];
    if (top && top.v === t.value) { top.s = t.selectionStart; top.e = t.selectionEnd; return; }
    undoS.push({ v: t.value, s: t.selectionStart, e: t.selectionEnd });
    if (undoS.length > 200) undoS.shift();
    redoS = [];
  }

  const applySt = (st) => {
    const t = ta();
    t.value = st.v; t.selectionStart = st.s; t.selectionEnd = st.e;
    markDirty(); view();
    t.focus();
  };

  function doUndo() {
    if (undoS.length < 2) return wmsg("nothing to undo");
    const t = ta();
    redoS.push({ v: t.value, s: t.selectionStart, e: t.selectionEnd });
    undoS.pop();
    applySt(undoS[undoS.length - 1]);
  }
  function doRedo() {
    const st = redoS.pop();
    if (!st) return wmsg("nothing to redo");
    undoS.push({ v: ta().value, s: ta().selectionStart, e: ta().selectionEnd });
    applySt(st);
  }

  // every structural edit goes through here: mutate, snapshot, re-render
  function edit(fn) {
    const t = ta();
    const sc = t.scrollTop;
    fn(t);
    pushUndo();
    markDirty();
    view();
    t.scrollTop = sc;
    t.focus();
  }

  // ---- the reader pane: the same md() the note view uses, debounced ----
  function view() {
    clearTimeout(viewT);
    viewT = setTimeout(() => {
      const n = note();
      document.getElementById("w-view").innerHTML = md(ta().value, n ? n.toc !== 0 : false);
      sync();
    }, 120);
  }
  function viewNow() {
    clearTimeout(viewT);
    const n = note();
    document.getElementById("w-view").innerHTML = md(ta().value, n ? n.toc !== 0 : false);
    sync();
  }
  function sync() {
    const t = ta(), v = document.getElementById("w-view");
    const tMax = t.scrollHeight - t.clientHeight;
    if (tMax > 0) v.scrollTop = (t.scrollTop / tMax) * Math.max(0, v.scrollHeight - v.clientHeight);
  }

  // ---- line context ----
  const lineBounds = (t) => {
    const v = t.value;
    const ls = v.lastIndexOf("\n", t.selectionStart - 1) + 1;
    const le = v.indexOf("\n", t.selectionStart);
    return { v, ls, le: le === -1 ? v.length : le };
  };

  // enter in a list or quote continues it; enter on an empty item closes it
  function enterContinue() {
    const t = ta();
    const { v, ls, le } = lineBounds(t);
    const line = v.slice(ls, le);
    const lead = (line.match(/^[ \t]*/) || [""])[0];
    const m = line.slice(lead.length).match(/^(?:[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+|>[ \t]?)/);
    if (!m) return false;
    const mark = m[0];
    const rest = line.slice(lead.length + mark.length);
    if (!rest.trim()) {   // empty item: drop the marker, the line goes plain
      edit((tt) => { tt.value = v.slice(0, ls) + v.slice(ls + lead.length + mark.length); tt.selectionStart = tt.selectionEnd = ls; });
      return true;
    }
    let next = mark;
    const om = mark.match(/^(\d+)([.)][ \t])$/);   // ordered items count up
    if (om) next = String(parseInt(om[1], 10) + 1) + om[2];
    else if (/\[[ xX]\]/.test(mark)) next = mark.replace(/\[[ xX]\]/, "[ ]");   // a task continues unchecked
    const pos = t.selectionStart;
    edit((tt) => {
      tt.value = v.slice(0, pos) + "\n" + lead + next + v.slice(pos);
      tt.selectionStart = tt.selectionEnd = pos + 1 + lead.length + next.length;
    });
    return true;
  }

  // tab / shift+tab: indent or outdent the list item under the cursor
  function tabKey(shift) {
    const t = ta();
    const pos = t.selectionStart;   // captured before any mutation: assigning value resets the caret to the end
    const { v, ls, le } = lineBounds(t);
    const line = v.slice(ls, le);
    if (!/^[ \t]*([-*+]|\d+[.)])[ \t]/.test(line)) {
      if (shift) return;
      edit((tt) => { tt.value = v.slice(0, pos) + "  " + v.slice(pos); tt.selectionStart = tt.selectionEnd = pos + 2; });
      return;
    }
    if (shift) {
      if (!/^[ \t]{2}/.test(line)) return;
      edit((tt) => {
        tt.value = v.slice(0, ls) + line.replace(/^[ \t]{2}/, "") + v.slice(le);
        tt.selectionStart = tt.selectionEnd = Math.max(ls, pos - 2);
      });
    } else {
      edit((tt) => {
        tt.value = v.slice(0, ls) + "  " + line + v.slice(le);
        tt.selectionStart = tt.selectionEnd = pos + 2;
      });
    }
  }

  // ---- toolbar actions ----
  function wrap(t, pre, post = pre) {
    const v = t.value, s = t.selectionStart, e = t.selectionEnd;
    if (s !== e && v.slice(s - pre.length, s) === pre && v.slice(e, e + post.length) === post) {
      t.value = v.slice(0, s - pre.length) + v.slice(s, e) + v.slice(e + post.length);   // toggle off
      t.selectionStart = s - pre.length; t.selectionEnd = e - pre.length;
      return;
    }
    t.value = v.slice(0, s) + pre + v.slice(s, e) + post + v.slice(e);
    t.selectionStart = s + pre.length; t.selectionEnd = e + pre.length;
  }

  // heading cycle on the cursor line: none -> ## -> # -> none (deeper folds to ##)
  function heading(t) {
    const { v, ls, le } = lineBounds(t);
    const line = v.slice(ls, le);
    const m = line.match(/^(#{1,6})([ \t]+)(.*)$/);
    let rep;
    if (!m) rep = "## " + line;
    else if (m[1].length === 1) rep = m[3];
    else if (m[1].length === 2) rep = "# " + m[3];
    else rep = "## " + m[3];
    const off = t.selectionStart - ls - (m ? m[1].length + m[2].length : 0);
    t.value = v.slice(0, ls) + rep + v.slice(le);
    t.selectionStart = t.selectionEnd = ls + (m ? rep.length - m[3].length : 3) + Math.max(0, off);
  }

  // line markers: toggle the given marker on the cursor line (another marker is replaced)
  function lineMark(t, mark) {
    const { v, ls, le } = lineBounds(t);
    const line = v.slice(ls, le);
    const lead = (line.match(/^[ \t]*/) || [""])[0];
    const body = line.slice(lead.length);
    const cur = (body.match(/^(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|^>[ \t]?/) || [""])[0];
    const content = body.slice(cur.length);
    const next = cur === mark ? "" : mark;
    const off = t.selectionStart - ls - lead.length - cur.length;
    t.value = v.slice(0, ls) + lead + next + content + v.slice(le);
    t.selectionStart = t.selectionEnd = ls + lead.length + next.length + Math.max(0, off);
  }

  function table(t) {
    const pos = t.selectionStart;
    const v = t.value;
    const pre = pos > 0 && v[pos - 1] !== "\n" ? "\n\n" : "";
    const tpl = "| a | b |\n| --- | --- |\n|  |  |";
    t.value = v.slice(0, pos) + pre + tpl + "\n" + v.slice(pos);
    t.selectionStart = t.selectionEnd = pos + pre.length + tpl.length + 1;
  }

  function link(t) {
    const v = t.value, s = t.selectionStart, e = t.selectionEnd;
    const sel = v.slice(s, e);
    if (/^https?:\/\/\S+$/i.test(sel)) {   // the selection is the url: the label gets selected
      t.value = v.slice(0, s) + "[text](" + sel + ")" + v.slice(e);
      t.selectionStart = s + 1; t.selectionEnd = s + 5;
    } else {
      t.value = v.slice(0, s) + "[" + sel + "](https://)" + v.slice(e);
      t.selectionStart = t.selectionEnd = s + sel.length + 3 + "https://".length;
    }
  }

  // a fenced code block: the cursor lands on the empty line inside the fence
  function block(t) {
    const pos = t.selectionStart;
    const v = t.value;
    const pre = pos > 0 && v[pos - 1] !== "\n" ? "\n" : "";
    const tpl = "```\n\n```";
    t.value = v.slice(0, pos) + pre + tpl + "\n" + v.slice(pos);
    t.selectionStart = t.selectionEnd = pos + pre.length + 4;
  }

  const ACTIONS = {
    bold: (t) => wrap(t, "**"),
    italic: (t) => wrap(t, "*"),
    heading,
    strike: (t) => wrap(t, "~~"),
    ul: (t) => lineMark(t, "- "),
    ol: (t) => lineMark(t, "1. "),
    task: (t) => lineMark(t, "- [ ] "),
    quote: (t) => lineMark(t, "> "),
    code: (t) => wrap(t, "`"),
    block,
    table,
    link,
  };

  // ---- save / exit ----
  async function save() {
    const n = note();
    if (!n) return;
    const body = ta().value;
    if (body === lastSaved) { wmsg("nothing new to save"); return; }
    if (typeof window.histAppend === "function") window.histAppend(n.id, body);   // the 24h undo, like the e form
    await api(`/api/notes/${n.id}`, { method: "PUT", body: { title: n.title, body, tags: n.tags } });
    n.body = body;
    if (typeof state !== "undefined" && state.note && state.note.id === n.id) state.note.body = body;
    lastSaved = body;
    markDirty();
    wmsg("saved");
  }

  function close() {
    document.getElementById("writer").hidden = true;
    open = false; ask = false;
    render();   // the note view underneath picks up the saved body
  }

  // the exit prompt, in the shape of the delete confirm: y leaves without saving, n stays
  function wAsk() {
    document.getElementById("w-msg").innerHTML = "exit without saving? [<span data-key=\"y\">y</span>/<span data-key=\"n\">n</span>]";
  }
  function esc() {
    if (ask) { ask = false; wmsg(""); return; }
    if (!dirty) return close();
    ask = true;
    wAsk();
  }

  // ---- open ----
  window.writerOpen = (it) => {
    if (open || !it || !it.id || (typeof state !== "undefined" && (state.form || state.prompt || state.confirm))) return;
    noteId = it.id;
    lastSaved = it.body;
    const t = ta();
    t.value = it.body;
    t.selectionStart = t.selectionEnd = it.body.length;
    undoS = [{ v: it.body, s: it.body.length, e: it.body.length }];
    redoS = [];
    dirty = false; ask = false;
    buildTools();
    setReader(reader);
    wmsg("");
    document.getElementById("writer").hidden = false;
    open = true;
    markDirty();
    viewNow();
    t.focus();
  };

  // the writer claims the whole keyboard while it is open; plain typing flows
  // through untouched. esc is the one shortcut; tab serves the lists; cmd+z /
  // cmd+shift+z is the writer-local buffer undo, not the server-side note undo.
  window.writerPhase = (e) => {
    if (!open) return false;
    const k = e.key;
    if (ask) {
      e.preventDefault();
      if (k === "y") { ask = false; wmsg(""); close(); }               // yes: exit without saving
      else if (k === "n" || k === "Escape") { ask = false; wmsg(""); }  // no: keep writing
      return true;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && k.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? doRedo() : doUndo();
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && k.toLowerCase() === "s") {
        e.preventDefault();   // the browser would otherwise try to save the whole page
        save().catch(() => wmsg("save failed"));
      }
      return true;
    }
    if (k === "Escape") { e.preventDefault(); esc(); return true; }
    if (k === "Tab") { e.preventDefault(); tabKey(e.shiftKey); return true; }
    if (k === "Enter") { if (enterContinue()) e.preventDefault(); return true; }
    return true;
  };

  // ---- wiring (the writer block lives in index.html) ----
  function buildTools() {
    const bar = document.getElementById("w-tools");
    if (bar.childElementCount) return;
    bar.innerHTML = [["undo", "↺"], ["redo", "↻"], ["heading", "##"],
      ["bold", "<b>A</b>"], ["italic", "<i>A</i>"], ["strike", "<s>A</s>"],
      ["ul", "•"], ["ol", "1."], ["task", "[x]"], ["quote", "quote"],
      ["code", "code"], ["block", "block"], ["table", "table"], ["link", "link"]]
      .map(([a, g]) => `<button type="button" data-a="${a}">${g}</button>`).join("");
    bar.querySelectorAll("button").forEach(b => b.onclick = () => {
      if (b.dataset.a === "undo") return doUndo();
      if (b.dataset.a === "redo") return doRedo();
      edit(ACTIONS[b.dataset.a]);
    });
  }

  function setReader(on) {
    reader = on;
    document.getElementById("w-reader").classList.toggle("on", on);
    document.getElementById("writer").classList.toggle("noreader", !on);
  }

  document.getElementById("w-reader").onclick = () => {
    setReader(!reader);
    try { localStorage.setItem("w-reader", reader ? "1" : "0"); } catch {}
  };
  document.getElementById("w-save").onclick = () => save().catch(() => wmsg("save failed"));
  document.getElementById("w-print").onclick = () => { viewNow(); window.print(); };
  document.getElementById("w-export").onclick = () => {
    const n = note();
    if (!n || typeof URL === "undefined" || !URL.createObjectURL) return;
    const name = ((n.title || "note").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "note") + ".md";
    const url = URL.createObjectURL(new Blob([ta().value], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  document.getElementById("w-msg").addEventListener("click", (e) => {
    if (!open || !ask) return;
    const s = e.target.closest ? e.target.closest("span[data-key]") : null;
    if (!s) return;
    e.preventDefault();
    ask = false;
    wmsg("");
    if (s.dataset.key === "y") close();
  });

  const t0 = ta();
  t0.addEventListener("input", () => {
    markDirty();
    view();
    clearTimeout(snapT); snapT = setTimeout(pushUndo, 400);   // typing snapshots land when the burst ends
  });
  t0.addEventListener("scroll", sync);

  // leaving with unsaved text is a decision, not an accident: browser back is
  // bounced back into the prompt, tab close gets the standard browser warning.
  window.addEventListener("popstate", () => {
    if (!open) return;
    if (dirty) {
      history.pushState(null, "", location.href);
      ask = true;
      wAsk();
    } else close();
  });
  window.addEventListener("beforeunload", (e) => {
    if (open && dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  // keys.js owns PHASES; the writer phase rides last, above the global dispatch
  if (typeof PHASES !== "undefined") PHASES.push(window.writerPhase);
})();
