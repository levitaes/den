// liveEditor.js — Obsidian-style live preview for note bodies (desktop only; phones edit
// through the form). One raw line at a time: click a rendered line and it swaps to raw
// source; everything else stays rendered. Two states, never a keyboard trap:
//   browsing — every site key works exactly as before (j/k, /, :, f, V ...)
//   active line — the raw line owns typing; esc returns to browsing (a second esc exits
//     the note), arrows move between lines, enter splits, backspace-at-0 joins.
// No save ritual: every commit autosaves (debounced). The undo history lives on the
// server (note_hist, 24h retention) and survives closing the browser.
// state / api / reload / render / main / flash are app.js top-level declarations,
// shared through the global lexical scope like markdownParser.js does.
(function () {
  // desktop test: a fine pointer (test hook overrides for jsdom, which reports coarse)
  const isFine = () => window.__liveFine === true ||
    (window.matchMedia ? window.matchMedia("(pointer: fine)").matches : false);

  let active = null;    // { n, ta } — the line being edited
  let lines = null;     // source lines of the note body while a line is open
  let hist = null;      // { h: [{t, b}], pos } — undo log for the open note
  let openId = null;    // note whose history is loaded (render fires often)

  const note = () => (typeof state !== "undefined" && state.note) ? state.note : null;

  window.liveActive = () => !!active;

  // ---- server-backed undo history ----
  // Every body mutation (fluid commit, task toggle, form save, undo/redo) appends
  // a state. u/U walk the log. 24h server sweep retires old states.
  async function loadHist(id, body) {
    hist = null;
    try {
      const r = await api(`/api/notes/${id}/hist`);
      if (r && Array.isArray(r.states) && r.states.length)
        hist = { h: r.states.map(s => ({ t: s.ts, b: s.body })), pos: 0 };
    } catch {}
    if (hist) {
      hist.h = hist.h.filter((e, i, a) => i === 0 || e.b !== a[i - 1].b);   // collapse no-ops
      const at = hist.h.map(e => e.b).lastIndexOf(body);
      if (at >= 0) hist.pos = at;   // resume exactly where the body actually is
      else { hist.pos = hist.h.length; histAppend(id, body); }   // pos beyond the end: histAppend appends + posts it
    }
    if (!hist) {   // first ever session with this note: seed the baseline (server included)
      hist = { h: [], pos: 0 };   // empty h: histAppend's no-op guard can't swallow the seed
      histAppend(id, body);
    }
  }

  function histAppend(id, body) {
    if (body == null) return;
    if (hist) {
      const last = hist.h[hist.pos];
      if (last && last.b === body) return;                    // unchanged: no history noise
      hist.h = hist.h.slice(0, hist.pos + 1);                 // a new edit cuts the redo tail
      hist.h.push({ t: Date.now(), b: body });
      hist.pos = hist.h.length - 1;
    }
    api(`/api/notes/${id}/hist`, { method: "POST", body: { body } }).catch(() => {});
  }
  window.histAppend = histAppend;

  window.noteOpen = (id, body) => {   // app.js render calls this in the note branch
    if (id === openId) return;
    openId = id;
    active = null;
    lines = null;
    loadHist(id, body);
  };

  // save at once on every commit: the rendered file and the stored file never diverge.
  // captures the note data at call time, so it lands even if the user leaves the note
  // before the request finishes. one PUT per edit — same cost as a task toggle.
  function saveNote() {
    const n = note();
    if (!n || typeof state === "undefined" || !state.data) return;
    const { id, title, body, tags } = n;
    api(`/api/notes/${id}`, { method: "PUT", body: { title, body, tags } })
      .then(() => {
        const d = state.data.notes.find(x => x.id === id);
        if (d && d.body !== body) d.body = body;
      })
      .catch(() => {});
  }

  async function applyBody(body, msg) {
    const n = note();
    if (!n || !hist) return;
    if (active) { active = null; lines = null; }   // an undo/redo supersedes any open box
    if (body === n.body) { flash(msg + ": nothing to do"); return; }
    n.body = body;
    const d = (typeof state !== "undefined" && state.data) ? state.data.notes.find(x => x.id === n.id) : null;
    if (d) d.body = body;
    histAppend(n.id, body);
    const sc = main.scrollTop;
    render();
    main.scrollTop = sc;
    saveNote();
    flash(msg);
  }

  window.noteUndo = async () => {
    const n = note();
    if (!n || !hist) return;
    if (hist.pos > 0) {
      hist.pos--;
      await applyBody(hist.h[hist.pos].b, `undo (${hist.pos} before this)`);
    } else flash("nothing to undo");
  };

  window.noteRedo = async () => {
    const n = note();
    if (!n || !hist) return;
    if (hist.pos < hist.h.length - 1) {
      hist.pos++;
      await applyBody(hist.h[hist.pos].b, "redo");
    } else flash("nothing to redo");
  };

  // ---- the active line ----
  // the selected line is raw source, shown plain: the box holds the full raw text
  // (markers and spaces included) and the line's markdown rendering steps aside
  // (no dot, no checkbox, heading body-sized, no rendered indent). code blocks open
  // as one multi-line field, fences included.
  const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
  const fenceClose = (ch, len) => new RegExp("^\\s*" + (ch === "`" ? "`" : "~") + "{" + len + ",}\\s*$");

  function blockRange(f0) {   // [first, last] source lines of the fence block opened at f0
    const om = (lines[f0] || "").match(FENCE_OPEN);
    if (!om) return [f0, f0];
    let i = f0 + 1;
    for (; i < lines.length; i++) if (fenceClose(om[1][0], om[1].length).test(lines[i])) break;
    return [f0, i < lines.length ? i : lines.length - 1];
  }

  function mkTa() {
    const ta = document.createElement("textarea");
    ta.className = "ll-edit";
    ta.rows = 1;          // textareas default to two rows — one line only, sizeTa grows it
    ta.spellcheck = false;
    ta.addEventListener("keydown", taKeys);
    ta.addEventListener("input", () => sizeTa(ta));
    return ta;
  }

  function openLine(n, col) {
    const nt = note();
    if (!nt || active) return;
    const span = document.querySelector(`#note [data-l="${n}"]`);
    if (!span) return;
    lines = nt.body.split("\n");
    // a code block edits as one unit: the whole fence, raw, in a single multi-line box
    const preEl = span.closest ? span.closest("pre.ll") : null;
    if (preEl) {
      const f0 = +preEl.dataset.l;
      const [a, b] = blockRange(f0);
      const ta = mkTa();
      ta.value = lines.slice(a, b + 1).join("\n");
      preEl.textContent = "";
      preEl.appendChild(ta);
      active = { n: a, to: b, ta, block: true };
      sizeTa(ta);
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return;
    }
    const raw = lines[n] ?? "";
    const ta = mkTa();
    ta.value = raw;                                 // the selected line is raw source, plainly
    span.textContent = "";
    span.appendChild(ta);
    const host = span.closest("li, h1, h2, h3, h4, h5, h6, blockquote") || span;
    if (host.classList) host.classList.add("ll-editing");   // suppress its markdown rendering
    // the raw text already carries the indent as spaces — pull the box flush to column 0
    // so nesting padding doesn't double it while editing
    const bodyEl = document.querySelector("#note .note-body");
    if (bodyEl && span.getBoundingClientRect) {
      const off = span.getBoundingClientRect().left - bodyEl.getBoundingClientRect().left;
      if (off > 0) {
        ta.style.marginLeft = -off + "px";
        ta.style.width = "calc(100% + " + off + "px)";
      }
    }
    active = { n, ta, block: false };
    sizeTa(ta);
    ta.focus();
    const at = col ?? ta.value.length;
    ta.setSelectionRange(at, at);
    if (ta.scrollIntoView) ta.scrollIntoView({ block: "nearest" });
  }

  function sizeTa(ta) {
    const h = ta.scrollHeight;
    ta.style.height = h > 0 ? h + "px" : "";
  }

  // the box is the truth: every commit syncs the edited unit into the working copy —
  // markers are re-attached, code blocks splice their whole range — before joining.
  // whitespace-only lines always save as truly empty (code blocks are exempt: their
  // interior whitespace is content)
  const norm = (s) => /^\s*$/.test(s) ? "" : s;

  function syncActive() {
    if (!active || !lines) return;
    if (active.block) lines.splice(active.n, active.to - active.n + 1, ...active.ta.value.split("\n"));
    else lines[active.n] = norm(active.ta.value);
  }

  function commitLines(openN, col) {
    syncActive();
    flushLines(openN, col);
  }

  // joins the working copy into the note: history + autosave + re-render, then the
  // optional next line opens raw. verbs must have already written their result into
  // `lines` (commitLines does the plain sync; enter/backspace do their splices).
  function flushLines(openN, col) {
    const nt = note();
    if (active) { active.ta.remove(); active = null; }
    if (!nt || !lines) return;
    const nb = lines.join("\n");
    const changed = nb !== nt.body;
    lines = null;
    if (changed) {
      nt.body = nb;
      const d = (typeof state !== "undefined" && state.data) ? state.data.notes.find(x => x.id === nt.id) : null;
      if (d) d.body = nb;
      histAppend(nt.id, nb);
    }
    // always rebuild: the removed textarea leaves its span empty, and an edit can change
    // the surrounding structure (lists, fences) even when the line itself is unedited
    const sc = main.scrollTop;
    render();
    main.scrollTop = sc;
    if (changed) saveNote();
    if (openN != null) openLine(openN, col);
  }

  // fire-and-forget: the tab is closing, land what we can. also the commit path for
  // clicks whose own action must survive (link navigation, checkbox toggles): saves
  // without rebuilding the DOM.
  window.liveCommit = () => {
    if (!active || !lines) return;
    const nt = note();
    if (!nt) { active = null; return; }
    syncActive();
    active = null;
    const nb = lines.join("\n");
    lines = null;
    if (nb !== nt.body) {
      nt.body = nb;
      const d = (typeof state !== "undefined" && state.data) ? state.data.notes.find(x => x.id === nt.id) : null;
      if (d) d.body = nb;   // handlers reading state.data (toggles) must see the fresh body
      histAppend(nt.id, nb);
      api(`/api/notes/${nt.id}`, { method: "PUT", body: { title: nt.title, body: nb, tags: nt.tags } }).catch(() => {});
    }
  };

  // the raw line owns its keys: verbs below, typing never leaks to the site handler.
  // a code block is a plain multi-line box — native keys inside, esc commits.
  function taKeys(e) {
    if (!active) return;
    const ta = active.ta, n = active.n;
    const pos = ta.selectionStart;
    e.stopPropagation();
    if (e.key === "Escape") {                       // esc chain: line -> browsing -> (app) exit note
      e.preventDefault();
      commitLines();
      return;
    }
    if (active.block) return;                       // native enter/arrows/backspace inside the fence
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      // split the raw source at the caret — a plain new line, no marker or indent inserted
      lines[n] = norm(ta.value.slice(0, pos));
      lines.splice(n + 1, 0, norm(ta.value.slice(pos)));
      flushLines(n + 1, 0);
      return;
    }
    if (e.key === "Backspace" && pos === 0 && ta.selectionEnd === 0) {
      if (/^\s*(?:[-*]|\d+[.)])\s*(?:\[[ xX]\]\s*)?$/.test(ta.value) && n > 0) {
        e.preventDefault();                       // backspace on an empty bullet removes the line
        lines.splice(n, 1);
        flushLines(n - 1, lines[n - 1].length);
      } else if (n > 0) {                        // plain raw: join with the line above
        e.preventDefault();
        const above = lines[n - 1];
        lines[n - 1] = above + ta.value;
        lines.splice(n, 1);
        flushLines(n - 1, above.length);
      }
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();                           // single-line box: arrows always move lines
      const to = e.key === "ArrowUp" ? n - 1 : n + 1;
      if (to < 0 || to >= lines.length) return;
      lines[n] = norm(ta.value);
      flushLines(to, pos);
    }
  }

  // positional click: the blank space of a line (right of its text, an empty line's row,
  // a list row's padding) belongs to that line — map the click's y to the span whose row
  // it lands on, falling back to the nearest line above
  function lineFromY(y) {
    let best = null, bestTop = -Infinity;
    for (const s of document.querySelectorAll("#note .note-body .ll[data-l]")) {
      const r = s.getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return +s.dataset.l;
      if (r.top < y && r.top > bestTop) { bestTop = r.top; best = s; }
    }
    return best ? +best.dataset.l : null;
  }

  const selNonEmpty = () => {
    try { return !!String(window.getSelection()); } catch { return false; }
  };

  // click: browsing + a line (its text OR its row) -> edit it. active + anywhere else ->
  // commit first (so links still navigate and toggles still fire with the newest body).
  // capture phase: runs before markdownParser's toggle handler.
  document.addEventListener("click", (e) => {
    if (!isFine()) return;                                  // phones edit through the form
    if (typeof state === "undefined" || !state.note || state.insert) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (active && (t === active.ta || (active.ta.contains && active.ta.contains(t)))) return;
    const span = t.closest ? t.closest("[data-l]") : null;
    // row fallback: a click in the body's blank space belongs to the line whose row it hit
    const byY = span || !(t.closest && t.closest("#note .note-body")) ? null : lineFromY(e.clientY);
    if (active) {
      // links keep their navigation and checkboxes keep their toggle: commit without
      // rebuilding the DOM (a rebuild detaches the anchor mid-click and kills it), and
      // let their handlers run against the just-committed body
      if (t.closest("a") || t.closest("input")) { window.liveCommit(); return; }
      const to = span ? +span.dataset.l : byY;
      commitLines(to === null ? undefined : to);
      return;
    }
    if (t.closest("a") || t.closest("input") || t.closest(".toc")) return;   // links / checkboxes / toc keep their own behavior
    const n = span ? +span.dataset.l : byY;
    if (n !== null && n !== undefined && !selNonEmpty()) { e.preventDefault(); openLine(n); }
  }, true);
})();
