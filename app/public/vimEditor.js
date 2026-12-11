// vimEditor.js — a pragmatic vim layer over the note editor. One global:
// vimOpen(textarea) -> attaches and enters NORMAL mode (plus vimActive() for the app).
// Subset: motions (h j k l w b e 0 $ gg G { } f/F/t/T) with counts, verbs
// (x D C dd/dw/de/d$/d0/cw/c$... yy p P o O A I), u undo, / search with n/N,
// ZZ save+quit, ZQ discard+quit. No visual mode, macros, extra registers or dot-repeat.
(function () {
  let vim = null;

  const isWs = (c) => c !== undefined && /\s/.test(c);
  const clamp = (s, i) => Math.max(0, Math.min(s.length, i));
  const lineStart = (s, p) => s.lastIndexOf("\n", p - 1) + 1;
  const lineEnd = (s, p) => { const i = s.indexOf("\n", p); return i < 0 ? s.length : i; };

  // ---- motions (return a position, or null for "not found") ----
  function mWordFwd(s, p, n) {
    let i = p;
    for (let k = 0; k < n; k++) {
      while (i < s.length && !isWs(s[i])) i++;
      while (i < s.length && isWs(s[i])) i++;
    }
    return clamp(s, i);
  }
  function mWordBack(s, p, n) {
    let i = p;
    for (let k = 0; k < n; k++) {
      i--;
      while (i > 0 && isWs(s[i])) i--;
      while (i > 0 && !isWs(s[i - 1])) i--;
    }
    return clamp(s, i);
  }
  function mWordEnd(s, p, n) {
    let i = p;
    for (let k = 0; k < n; k++) {
      i++;
      while (i < s.length && isWs(s[i])) i++;
      while (i + 1 < s.length && !isWs(s[i + 1])) i++;
    }
    if (i >= s.length) i = s.length - 1;   // e at the end: park on the last character
    return clamp(s, i);
  }
  function mChar(s, p, ch, back, till) {
    const i = back ? s.lastIndexOf(ch, p - 1) : s.indexOf(ch, p + 1);
    if (i < 0 || !ch || ch.length !== 1) return null;
    return till ? i + (back ? 1 : -1) : i;
  }
  function mParaBack(s, p) { const i = s.lastIndexOf("\n\n", p - 2); return i < 0 ? 0 : i + 1; }
  function mParaFwd(s, p) { const i = s.indexOf("\n\n", p + 1); return i < 0 ? s.length : i + 1; }
  function mLineDown(s, p, n) {
    let ls = lineStart(s, p);
    const col = p - ls;
    for (let k = 0; k < n; k++) {
      const le = lineEnd(s, ls);
      if (le >= s.length) break;
      ls = le + 1;
    }
    return clamp(s, ls + Math.min(col, lineEnd(s, ls) - ls));
  }
  function mLineUp(s, p, n) {
    let ls = lineStart(s, p);
    const col = p - ls;
    for (let k = 0; k < n && ls > 0; k++) ls = s.lastIndexOf("\n", ls - 2) + 1;
    return clamp(s, ls + Math.min(col, lineEnd(s, ls) - ls));
  }
  function mLineN(s, n) {
    let i = 0;
    for (let k = 1; k < n; k++) { const c = s.indexOf("\n", i); if (c < 0) return s.length; i = c + 1; }
    return i;
  }
  const mLastLineStart = (s) => { const i = s.lastIndexOf("\n", s.length - 2); return i < 0 ? 0 : i + 1; };

  // ---- helpers ----
  const indicator = () => {
    const el = document.getElementById("s-mid");
    if (!el) return;
    el.textContent = !vim ? "" : vim.mode === "insert" ? "-- INSERT --"
      : vim.cmd !== null ? ":" + vim.cmd
      : vim.search !== null ? "/" + vim.search
      : "-- NORMAL --" + (vim.count ? " " + vim.count : "");
  };

  function setPos(p) {
    const ta = vim.ta;
    const v = ta.value;
    const len = v.length;
    // vim's block cursor: a one-character selection, inverted via ::selection. On a bare
    // newline / empty line there is nothing visible to select — fall back to the native
    // caret, which is visible on empty lines.
    const block = vim.mode === "normal" && p < len && v[p] !== "\n";
    try { ta.setSelectionRange(p, block ? p + 1 : p); }
    catch { ta.selectionStart = p; ta.selectionEnd = p; }
    ta.focus();
  }

  function snapshot() {
    vim.undos.push({ v: vim.ta.value, p: vim.ta.selectionStart });
    if (vim.undos.length > 100) vim.undos.shift();
  }

  function undo() {
    const u = vim.undos.pop();
    if (!u) return;
    vim.ta.value = u.v;
    setPos(u.p);
  }

  function toInsert(pos) { vim.mode = "insert"; setPos(clamp(vim.ta.value, pos)); indicator(); }
  function toNormal() {
    vim.mode = "normal";   // mode first: setPos paints the block cursor only in normal mode
    if (vim.ta.selectionStart > 0) setPos(vim.ta.selectionStart - 1);
    indicator();
  }

  // ---- operators ----
  function applyOp(op, target, incl) {
    const ta = vim.ta, s = ta.value, p = ta.selectionStart;
    const a = Math.min(p, target);
    const b = Math.max(p, target) + (incl ? 1 : 0);
    vim.pending = null;
    if (op === "y") { vim.yank = s.slice(a, Math.max(a, b)); setPos(a); return; }
    snapshot();
    vim.yank = s.slice(a, Math.max(a, b));
    ta.value = s.slice(0, a) + s.slice(Math.max(a, b));
    setPos(a);
    if (op === "c") toInsert(a);
  }

  function applyLinewise(op, cnt) {
    const ta = vim.ta, s = ta.value, p = ta.selectionStart;
    let ls = lineStart(s, p), end = lineEnd(s, p);
    for (let k = 1; k < cnt; k++) { if (end >= s.length) break; end = lineEnd(s, end + 1); }
    end = end >= s.length ? s.length : end + 1;   // include the newline
    const text = s.slice(ls, end);
    vim.pending = null;
    if (op === "y") { vim.yank = text; setPos(ls); return; }
    snapshot();
    vim.yank = text;
    ta.value = s.slice(0, ls) + s.slice(end);
    setPos(ls);
    if (op === "c") toInsert(ls);
  }

  function paste(cnt, after) {
    if (!vim.yank) return;
    const ta = vim.ta, s = ta.value, p = ta.selectionStart;
    const text = Array(cnt).fill(vim.yank).join("");
    snapshot();
    if (vim.yank.includes("\n")) {   // linewise paste
      const nl = text.endsWith("\n") ? text : text + "\n";
      let pos, ins;
      if (after) {
        const le = lineEnd(s, p);
        if (le >= s.length) { pos = s.length; ins = "\n" + nl.slice(0, -1); }
        else { pos = le + 1; ins = nl; }
      } else { pos = lineStart(s, p); ins = nl; }
      ta.value = s.slice(0, pos) + ins + s.slice(pos);
      setPos(pos);
    } else {
      const pos = after ? Math.min(s.length, p + 1) : p;
      ta.value = s.slice(0, pos) + text + s.slice(pos);
      setPos(pos + text.length);
    }
  }

  function openLine(below) {
    const ta = vim.ta, s = ta.value, p = ta.selectionStart;
    snapshot();
    if (below) { const le = lineEnd(s, p); ta.value = s.slice(0, le) + "\n" + s.slice(le); toInsert(le + 1); }
    else { const ls = lineStart(s, p); ta.value = s.slice(0, ls) + "\n" + s.slice(ls); toInsert(ls); }
  }

  function searchNext(n, back) {
    if (!vim.pat) return;
    const s = vim.ta.value, p = vim.ta.selectionStart;
    const hay = s.toLowerCase(), pat = vim.pat.toLowerCase();
    for (let k = 0; k < n; k++) {
      let i = back ? hay.lastIndexOf(pat, p - 1) : hay.indexOf(pat, p + 1);
      if (i < 0) i = back ? hay.lastIndexOf(pat) : hay.indexOf(pat);   // wrap
      if (i < 0) return;
      setPos(i);
    }
  }

  // motion dispatch: plain move, or feed the pending operator
  function motion(target, incl) {
    if (target === null || target === undefined) return;
    if (vim.pending) applyOp(vim.pending, target, incl);
    else setPos(target);
  }

  const resetCounts = () => { vim.count = ""; vim.g = false; vim.z = false; vim.pending = vim.pending; indicator(); };

  function quit(save) {
    detach();
    if (save && typeof closeInsert === "function") closeInsert(true);
    else {
      if (typeof state !== "undefined") state.insert = null;
      if (typeof render === "function") render();
    }
  }

  // :w — save the buffer without leaving (no re-render: it would rebuild the textarea)
  async function save() {
    const id = state.insert.id;
    const cur = state.data.notes.find(n => n.id === id);
    if (!cur) return;
    const body = vim.ta.value;
    await api(`/api/notes/${id}`, { method: "PUT", body: { title: cur.title, body, tags: cur.tags } });
    cur.body = body;
    if (state.note) state.note.body = body;
    state.insert.initialBody = body;   // a later rebuild shows what was saved
    const el = document.getElementById("s-mid");
    if (el) el.textContent = "-- SAVED --";
    setTimeout(() => { if (vim) indicator(); }, 800);
  }

  function runCmd(c) {
    if (c === "w") return save();
    if (c === "q" || c === "wq") return quit(true);   // :q saves on the way out; ZQ discards
    if (c === "q!") return quit(false);
    const el = document.getElementById("s-mid");
    if (el) { el.textContent = "-- UNKNOWN --"; setTimeout(() => { if (vim) indicator(); }, 800); }
  }

  function detach() {
    if (!vim) return;
    vim.ta.removeEventListener("keydown", onKey);
    vim = null;
    const el = document.getElementById("s-mid");
    if (el) el.textContent = "";
  }

  function onKey(e) {
    if (!vim) return;
    e.stopPropagation();   // the app never sees keys while vim owns the buffer
    if (vim.mode === "insert") {
      if (e.key === "Escape") { e.preventDefault(); toNormal(); }
      return;   // native typing
    }
    e.preventDefault();
    handleKey(e.key);
  }

  function handleKey(k) {
    const ta = vim.ta, s = ta.value, p = ta.selectionStart;
    const n = () => parseInt(vim.count, 10) || 1;

    // : command line (w / q for now)
    if (vim.cmd !== null) {
      if (k === "Enter") { const c = (vim.cmd || "").trim(); vim.cmd = null; runCmd(c); }
      else if (k === "Escape") vim.cmd = null;
      else if (k.length === 1) vim.cmd += k;
      return indicator();
    }
    // search prompt (/... Enter)
    if (vim.search !== null) {
      if (k === "Enter") { if (vim.search) vim.pat = vim.search; vim.search = null; searchNext(n(), false); }
      else if (k === "Escape") vim.search = null;
      else if (k.length === 1) vim.search += k;
      return indicator();
    }
    // waiting for the char of f/F/t/T
    if (vim.await) {
      const a = vim.await; vim.await = null;
      if (k === "Escape") return resetCounts();
      motion(mChar(s, p, k, a.back, a.till), a.type === "f");
      return resetCounts();
    }
    // counts
    if (/^[1-9]$/.test(k)) { vim.count += k; return indicator(); }
    if (k === "0" && vim.count !== "") { vim.count += "0"; return indicator(); }

    const cnt = n();
    switch (k) {
      case "g": if (vim.g) motion(mLineN(s, cnt), false); else { vim.g = true; return indicator(); } break;
      case "G": motion(cnt > 1 ? mLineN(s, cnt) : mLastLineStart(s), false); break;
      case "h": case "ArrowLeft": motion(clamp(s, p - cnt), false); break;
      case "l": case "ArrowRight": motion(clamp(s, p + cnt), false); break;
      case "j": case "ArrowDown": motion(mLineDown(s, p, cnt), false); break;
      case "k": case "ArrowUp": motion(mLineUp(s, p, cnt), false); break;
      case "w": motion(mWordFwd(s, p, cnt), false); break;
      case "b": motion(mWordBack(s, p, cnt), false); break;
      case "e": motion(mWordEnd(s, p, cnt), true); break;
      case "0": motion(lineStart(s, p), false); break;
      case "$": motion(Math.max(lineStart(s, p), lineEnd(s, p) - 1), true); break;
      case "_": {
        // N_ = first non-blank of line N (no count: current line)
        const ls = cnt > 1 ? mLineN(s, cnt) : lineStart(s, p);
        let i = ls;
        while (i < s.length && isWs(s[i]) && s[i] !== "\n") i++;
        motion(i, false);
        break;
      }
      case "{": motion(mParaBack(s, p), false); break;
      case "}": motion(mParaFwd(s, p), false); break;
      case "f": case "F": case "t": case "T":
        vim.await = { type: k.toLowerCase(), back: k === "F" || k === "T", till: k === "t" || k === "T" };
        return indicator();
      case "i": toInsert(p); return;
      case "a": toInsert(p + 1); return;
      case "A": toInsert(lineEnd(s, p)); return;
      case "I": toInsert(lineStart(s, p) + (s.slice(lineStart(s, p), p).match(/[^\s]/) ? 0 : 0)); return;
      case "o": openLine(true); return;
      case "O": openLine(false); return;
      case "x": { snapshot(); ta.value = s.slice(0, p) + s.slice(clamp(s, p + cnt)); setPos(p); } break;
      case "D": { const le = lineEnd(s, p); snapshot(); vim.yank = s.slice(p, le); ta.value = s.slice(0, p) + s.slice(le); setPos(p); } break;
      case "C": { const le = lineEnd(s, p); snapshot(); vim.yank = s.slice(p, le); ta.value = s.slice(0, p) + s.slice(le); toInsert(p); } break;
      case "d": case "c": case "y":
        if (vim.pending === k) applyLinewise(k, cnt);
        else if (!vim.pending) { vim.pending = k; return indicator(); }   // count kept for the motion
        break;   // invalid operator combo: fall through and reset
      case "u": undo(); break;
      case "p": paste(cnt, true); break;
      case "P": paste(cnt, false); break;
      case "/": vim.search = ""; break;
      case ":": vim.cmd = ""; break;
      case "n": searchNext(cnt, false); break;
      case "N": searchNext(cnt, true); break;
      case "Z": if (vim.z) { quit(true); return; } else { vim.z = true; return indicator(); }
      case "Q": if (vim.z) { quit(false); return; } break;
      case "Escape": vim.pending = null; vim.search = null; vim.cmd = null; break;
      default: return;
    }
    resetCounts();
  }

  window.vimOpen = (ta) => {
    if (vim) detach();
    vim = { ta, mode: "normal", count: "", pending: null, await: null, search: null, cmd: null, pat: "", yank: "", undos: [], g: false, z: false };
    ta.addEventListener("keydown", onKey);
    setPos(0);   // vim starts at the top
    indicator();
    const sr = document.getElementById("s-right");   // the "esc save & close" hint is wrong here
    if (sr) sr.innerHTML = "";
  };
  window.vimActive = () => vim !== null;
})();
