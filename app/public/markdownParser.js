// markdownParser.js — renders note bodies. Exposes exactly one global: md(text) -> HTML string.
// Escape-first: every text segment is HTML-escaped before it is emitted, so note
// content can never inject markup. Bare-URL linkification is built in.
//
// Supported subset:
//   **bold**  *italic*  ***both***        (asterisks only, so URLs with _ stay intact)
//   ==highlight==                          -> accent-colored <mark>
//   `inline code`  ~~inline code~~
//   ``` fenced blocks ```  and  ~~~ fenced blocks ~~~
//   > blockquotes
//   - bullets  * bullets  1. ordered  1) ordered
//   - [ ] tasks / - [x] done tasks        -> clickable, state is PUT back to the note
//   nested lists via leading spaces or tabs
//   ---  ***  ___  (and spaced variants)   -> <hr>
// Everything else renders as plain pre-wrap text (linkified), as before.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // bare http(s)://… and www.… URLs become anchors (escapes all surrounding text)
  function linkify(text) {
    const re = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
    let out = "", last = 0, m;
    while ((m = re.exec(text)) !== null) {
      out += esc(text.slice(last, m.index));
      let raw = m[0], trail = "";
      // peel trailing punctuation that usually isn't part of the URL
      while (raw && ".,;:!?".includes(raw[raw.length - 1])) { trail = raw.slice(-1) + trail; raw = raw.slice(0, -1); }
      let opens = (raw.match(/\(/g) || []).length, closes = (raw.match(/\)/g) || []).length;
      while (closes < opens && raw.endsWith(")")) { trail = ")" + trail; raw = raw.slice(0, -1); closes++; }
      const href = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
      out += `<a href="${esc(href)}">${esc(raw)}</a>${esc(trail)}`;
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }

  // ---- inline formatting ----
  // Named markdown links are extracted first from the raw text (label escaped, URL must be
  // http/https), then the linkify/inline pipeline runs around the stashed anchors.
  function inline(text) {
    const store = [];
    const stash = (html) => "\x00" + (store.push(html) - 1) + "\x00";
    let s = String(text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
      stash(`<a href="${esc(url)}">${esc(label)}</a>`));
    s = linkify(s);
    s = s.replace(/<a\s[^>]*>[^<]*<\/a>/g, (m) => stash(m));       // protect links
    s = s.replace(/`([^`]+)`/g, (_, c) => stash("<code>" + c + "</code>"));
    s = s.replace(/~~([^~]+)~~/g, (_, c) => stash("<code>" + c + "</code>"));
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");   // before **
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*\s][^*]*?)\*/g, "<em>$1</em>");
    s = s.replace(/==([^=\s][^=]*?)==/g, "<mark>$1</mark>");
    return s.replace(/\x00(\d+)\x00/g, (_, i) => store[+i]);
  }

  // ---- block parsing ----
  const FENCE = /^\s*(`{3,}|~{3,})/;
  const HR = /^\s*([-*_])[ \t]*\1[ \t]*\1(?:[ \t]*\1)*[ \t]*$/;
  const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*)$/;
  const ITEM = /^([ \t]*)([-*]|\d+[.)])([ \t]+)(.*)$/;
  const QUOTE = /^\s*>[ \t]?(.*)$/;
  const TASK = /^\[([ xX])\][ \t]+(.*)$/;

  function md(text) {
    const lines = String(text || "").split("\n");
    let out = "", i = 0, taskIdx = 0;
    const toc = [];   // {lvl, text} — collected for the table of contents; on by default
    const stack = [];   // open lists: { indent, tag, liOpen }

    let tally = null;   // { done, total } — task progress for the current list run

    const closeLists = () => {
      while (stack.length) {
        const l = stack.pop();
        if (l.liOpen) out += "</li>";
        out += "</" + l.tag + ">";
      }
      if (tally && tally.total) {
        out += `<span class="taskprog">${tally.done}/${tally.total}</span>\n`;
        tally = null;
      }
    };

    // opens/adjusts the list stack for an item; leaves `out` right after its <li>
    const openItem = (indent, tag, cls) => {
      while (stack.length && indent < stack[stack.length - 1].indent) {
        const l = stack.pop();
        if (l.liOpen) out += "</li>";
        out += "</" + l.tag + ">";
      }
      const top = stack[stack.length - 1];
      const li = cls ? `<li class="${cls}">` : "<li>";
      if (!top || indent > top.indent) {
        stack.push({ indent, tag, liOpen: true });
        out += "<" + tag + ">" + li;
      } else if (tag !== top.tag) {      // bullet <-> ordered switch at the same level
        if (top.liOpen) out += "</li>";
        out += "</" + top.tag + ">";
        stack.pop();
        stack.push({ indent, tag, liOpen: true });
        out += "<" + tag + ">" + li;
      } else {
        if (top.liOpen) out += "</li>";
        top.liOpen = true;
        out += li;
      }
    };

    while (i < lines.length) {
      const line = lines[i];
      const f = line.match(FENCE);
      if (f) {
        closeLists();
        const f0 = i;   // the fence line itself is addressable (click the pre, edit the ```)
        const closer = new RegExp("^\\s*" + (f[1][0] === "`" ? "`" : "~") + "{" + f[1].length + ",}\\s*$");
        i++;
        const buf = [];
        while (i < lines.length && !closer.test(lines[i])) buf.push(lines[i++]);
        if (i < lines.length) i++;   // consume the closing fence if present
        // each code line is its own addressable span, so clicking inside a block edits that line
        out += `<pre class="ll" data-l="${f0}"><code>` +
          buf.map((b, k) => `<span class="ll" data-l="${f0 + 1 + k}">${esc(b)}</span>`).join("\n") +
          "</code></pre>";
        continue;
      }
      if (HR.test(line)) { closeLists(); out += `<hr class="ll" data-l="${i}">`; i++; continue; }
      const h = line.match(HEADING);
      if (h) {
        closeLists();
        const lvl = h[1].length;
        const id = "mdh-" + toc.length;
        toc.push({ lvl, text: h[2].trim() });
        out += `<h${lvl} id="${id}"><span class="ll" data-l="${i}">` + inline(h[2].trim()) + `</span></h${lvl}>`;
        i++;
        continue;
      }
      const q = line.match(QUOTE);
      if (q) {
        closeLists();
        const q0 = i;
        const buf = [];
        let m2;
        while (i < lines.length && (m2 = lines[i].match(QUOTE))) { buf.push(m2[1]); i++; }
        out += "<blockquote>" +
          buf.map((b, k) => `<span class="ll" data-l="${q0 + k}">` + inline(b) + `</span>\n`).join("") +
          "</blockquote>";
        continue;
      }
      const it = line.match(ITEM);
      if (it) {
        const indent = it[1].replace(/\t/g, "    ").length;
        const tag = /\d/.test(it[2]) ? "ol" : "ul";
        const t = it[4].match(TASK);
        openItem(indent, tag, t ? "task" : null);
        if (t) {
          if (!tally) tally = { done: 0, total: 0 };
          tally.total++;
          if (t[1] !== " ") tally.done++;
          out += `<input type="checkbox" data-task="${taskIdx++}"${t[1] === " " ? "" : " checked"}> ` +
            `<span class="ll" data-l="${i}">` + inline(t[2]) + `</span>`;
        } else {
          out += `<span class="ll" data-l="${i}">` + inline(it[4]) + `</span>`;
        }
        i++;
        continue;
      }
      closeLists();
      out += `<span class="ll" data-l="${i}">` + inline(line) + `</span>\n`;
      i++;
    }
    closeLists();
    // table of contents (:table toggle; on by default): any note with at least one heading.
    // the note's own title never appears unless the body restates it as a heading.
    const tocOff = (() => { try { return localStorage.getItem("table") === "off"; } catch { return false; } })();
    if (toc.length >= 1 && !tocOff) {
      const entries = toc.map((t, idx) =>
        `<a data-toc="mdh-${idx}" class="t${t.lvl}">${esc(t.text)}</a>`).join("");
      out = `<div class="toc">${entries}</div>` + out;
    }
    return out;
  }

  // ---- tasks: clicking a checkbox toggles [ ]/[x] in the note body and saves it ----
  // state / api / reload are app.js top-level declarations; classic scripts share
  // the global lexical scope, so this file can use them without app.js knowing.
  function toggleTask(body, n) {
    let idx = -1;
    return String(body).split("\n").map(line => {
      const m = line.match(/^([ \t]*(?:[-*]|\d+[.)])[ \t]+)\[([ xX])\]([ \t]+)/);
      if (!m) return line;
      idx++;
      if (idx !== n) return line;
      return m[1] + (m[2] === " " ? "[x]" : "[ ]") + m[3] + line.slice(m[0].length);
    }).join("\n");
  }

  document.addEventListener("click", (e) => {
    const cb = e.target && e.target.closest ? e.target.closest("input[data-task]") : null;
    if (!cb || typeof state === "undefined" || !state.note || !state.data) return;
    const id = state.note.id;
    const cur = state.data.notes.find(n => n.id === id);
    if (!cur) return;
    const newBody = toggleTask(cur.body, +cb.dataset.task);
    if (typeof window.histAppend === "function") window.histAppend(id, newBody);   // undo history
    api(`/api/notes/${id}`, { method: "PUT", body: { title: cur.title, body: newBody, tags: cur.tags } })
      .then(async () => {
        cur.body = newBody;           // keep local view in sync until the reload lands
        state.note.body = newBody;
        await reload();               // refetch + re-render the note view
      })
      .catch(() => { cb.checked = !cb.checked; });   // save failed: undo the visual toggle
  });

  // TOC entries jump to their heading inside the scrolling note pane (hash navigation can't:
  // the pane scrolls, not the window)
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[data-toc]") : null;
    if (!a) return;
    e.preventDefault();
    const h = document.getElementById(a.dataset.toc);
    if (h) h.scrollIntoView({ block: "start" });
  });

  window.md = md;
})();
