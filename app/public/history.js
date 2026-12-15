// history.js — server-backed undo for note bodies (⌘Z / ⇧⌘Z, 24h retention, survives
// browser closes). every body mutation (e-form save, task toggle, undo/redo) appends a
// state; undo/redo walk the log. viewing is read-only — the only edit path is the form.
// state / api / reload / render / main / flash are app.js top-level declarations,
// shared through the global lexical scope like markdownParser.js does.
(function () {
  let hist = null;      // { h: [{t, b}], pos } — undo log for the open note
  let openId = null;   // note whose history is loaded (render fires often)

  const note = () => (typeof state !== "undefined" && state.note) ? state.note : null;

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
      else { hist.pos = hist.h.length; histAppend(id, body); }
    }
    if (!hist) {   // first ever session with this note: seed the baseline (server included)
      hist = { h: [], pos: 0 };
      histAppend(id, body);
    }
  }

  function histAppend(id, body) {
    if (body == null) return;
    if (hist) {
      const last = hist.h[hist.pos];
      if (last && last.b === body) return;                    // unchanged: no history noise
      hist.h = hist.h.slice(0, hist.pos + 1);                // a new edit cuts the redo tail
      hist.h.push({ t: Date.now(), b: body });
      hist.pos = hist.h.length - 1;
    }
    api(`/api/notes/${id}/hist`, { method: "POST", body: { body } }).catch(() => {});
  }
  window.histAppend = histAppend;

  window.noteOpen = (id, body) => {   // render calls this in the note branch
    if (id === openId) return;
    openId = id;
    loadHist(id, body);
  };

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
})();
