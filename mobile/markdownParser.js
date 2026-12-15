// vendored copy of the desktop den parser — this file evolves here on its own
// markdownParser.js — den markdown: a block state machine over a single-pass inline
// scanner. Exposes exactly one global: md(text, showToc) -> HTML string.
//
// Escape-first: every text segment is HTML-escaped before it is emitted, so note
// content can never inject markup. Named and image links only ever point at
// http(s)://. Underscore emphasis stays off by design so urls with _ survive.
//
// blocks: #..###### headings, ```/~~~ fences, --- *** ___ hr, > quotes, GFM
//         tables, lists — - * + and 1. 1) — nested by indent, tasks - [ ] / - [x]
//         with a done/total tally per list run.
// inline: **bold** *italic* ***both*** ~~strike~~ ==mark== `code`
//         [label](https://…) ![alt](https://…) and bare http(s)/www urls.
//
// the task/toc click wiring at the bottom is the app half of this file and runs
// only in a browser; plain bun (tests/parser.js) gets the parser without it.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));

  // ---- bare http(s):// and www. urls become anchors; everything else is escaped.
  // trailing punctuation peels off; unbalanced closing parens stay outside the url.
  function linkify(text) {
    const re = /\b(?:https?:\/\/|www\.)[^\s<>"\u0027]+/gi;
    let out = "", last = 0, m;
    while ((m = re.exec(text)) !== null) {
      out += esc(text.slice(last, m.index));
      let raw = m[0], trail = "";
      while (raw && ".,;:!?".includes(raw[raw.length - 1])) { trail = raw.slice(-1) + trail; raw = raw.slice(0, -1); }
      let opens = (raw.match(/\(/g) || []).length, closes = (raw.match(/\)/g) || []).length;
      while (closes < opens && raw.endsWith(")")) { trail = ")" + trail; raw = raw.slice(0, -1); closes++; }
      const href = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
      out += "<a href=\"" + esc(href) + "\">" + esc(raw) + "</a>" + esc(trail);
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }

  // ---- inline formatting: one alternation scan per text run ----
  // code spans bind first (their content is literal), images before links (the !
  // prefix would otherwise be eaten), *** before **. nested spans recurse, so a
  // strong can carry em, mark, strike, links and so on inside itself.
  const INL = /(`+)([\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|~~(?=\S)([\s\S]*?\S)~~|\*\*\*(?=\S)([\s\S]*?\S)\*\*\*|\*\*(?=\S)([\s\S]*?\S)\*\*|==(?=\S)([\s\S]*?\S)==|\*(?=\S)([^*\s](?:[^*]*[^*\s])?)\*/g;

  function inline(text) {
    const s = String(text ?? "");
    let out = "", last = 0, m;
    INL.lastIndex = 0;
    while ((m = INL.exec(s)) !== null) {
      out += linkify(s.slice(last, m.index));
      if (m[1] !== undefined) out += "<code>" + esc(m[2]) + "</code>";
      else if (m[3] !== undefined) out += "<img src=\"" + esc(m[4]) + "\" alt=\"" + esc(m[3]) + "\">";
      else if (m[5] !== undefined) out += "<a href=\"" + esc(m[6]) + "\">" + inline(m[5]) + "</a>";
      else if (m[7] !== undefined) out += "<del>" + inline(m[7]) + "</del>";
      else if (m[8] !== undefined) out += "<strong><em>" + inline(m[8]) + "</em></strong>";
      else if (m[9] !== undefined) out += "<strong>" + inline(m[9]) + "</strong>";
      else if (m[10] !== undefined) out += "<mark>" + inline(m[10]) + "</mark>";
      else out += "<em>" + inline(m[11]) + "</em>";
      last = m.index + m[0].length;
      INL.lastIndex = last;   // a recursion above reset the shared regex — resume here
    }
    return out + linkify(s.slice(last));
  }

  // ---- block parsing ----
  const FENCE = /^\s*(`{3,}|~{3,})/;
  const HR = /^\s*([-*_])[ \t]*\1[ \t]*\1(?:[ \t]*\1)*[ \t]*$/;
  const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*)$/;
  const ITEM = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(.*)$/;
  const QUOTE = /^\s*>[ \t]?(.*)$/;
  const TASK = /^\[([ xX])\][ \t]+(.*)$/;

  // ---- tables: a header line of | cells with a :--- delimiter row underneath ----
  // \| inside a cell is a literal pipe. alignment per column: "", "right", "center".
  function splitCells(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    s = s.replace(/\|[ \t]*$/, "");
    const cells = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; }
      else if (s[i] === "|") { cells.push(cur.trim()); cur = ""; }
      else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  }

  // null when the line is not a delimiter row; otherwise the align per column
  function delimRow(line) {
    if (!line.includes("|") || !/-{3,}/.test(line)) return null;
    const cells = splitCells(line);
    if (!cells.length || !cells.every((c) => /^:?-{3,}:?$/.test(c))) return null;
    return cells.map((c) => {
      const t = c.trim();
      return t.startsWith(":") && t.endsWith(":") ? "center" : t.endsWith(":") ? "right" : "";
    });
  }

  function md(text, showToc) {
    const lines = String(text ?? "").split("\n");
    const toc = [];    // {lvl, text} — one per heading; ids are mdh-<index>
    const stack = [];  // open lists: {indent, tag, liOpen}
    let out = "", i = 0, taskIdx = 0;
    let tally = null;  // {done, total} — task progress for the current list run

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

    // opens/adjusts the list stack for an item; leaves out right after its <li>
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
        const closer = new RegExp("^\\s*" + f[1][0] + "{" + f[1].length + ",}\\s*$");
        i++;
        const buf = [];
        while (i < lines.length && !closer.test(lines[i])) buf.push(lines[i++]);
        if (i < lines.length) i++;   // consume the closing fence if present
        out += "<pre><code>" + esc(buf.join("\n")) + "</code></pre>";
        continue;
      }

      if (HR.test(line)) { closeLists(); out += "<hr>"; i++; continue; }

      const h = line.match(HEADING);
      if (h) {
        closeLists();
        const lvl = h[1].length;
        const id = "mdh-" + toc.length;
        const txt = h[2].trim();
        toc.push({ lvl, text: txt });
        out += `<h${lvl} id="${id}">` + inline(txt) + `</h${lvl}>`;
        i++;
        continue;
      }

      // table: header cells now, :--- delimiter row next, body rows after
      if (line.includes("|") && i + 1 < lines.length) {
        const aligns = delimRow(lines[i + 1]);
        if (aligns) {
          closeLists();
          const heads = splitCells(line);
          const cell = (tag, txt, a) => `<${tag}${a ? ` align="${a}"` : ""}>` + inline(txt) + `</${tag}>`;
          out += "<table><thead><tr>" + aligns.map((a, c) => cell("th", heads[c] ?? "", a)).join("") + "</tr></thead>";
          i += 2;
          let body = "";
          while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
            const cells = splitCells(lines[i]);
            body += "<tr>" + aligns.map((a, c) => cell("td", cells[c] ?? "", a)).join("") + "</tr>";
            i++;
          }
          if (body) out += "<tbody>" + body + "</tbody>";
          out += "</table>";
          continue;
        }
      }

      const q = line.match(QUOTE);
      if (q) {
        closeLists();
        const buf = [];
        let m2;
        while (i < lines.length && (m2 = lines[i].match(QUOTE))) { buf.push(m2[1]); i++; }
        out += "<blockquote>" + buf.map((b) => inline(b) + "\n").join("") + "</blockquote>";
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
          out += `<input type="checkbox" data-task="${taskIdx++}"${t[1] === " " ? "" : " checked"}> ` + inline(t[2]);
        } else {
          out += inline(it[4]);
        }
        i++;
        continue;
      }

      closeLists();
      out += inline(line) + "\n";
      i++;
    }
    closeLists();

    // table of contents: on by default, suppressed by showToc === false. any note
    // with at least one heading gets one; the note title never appears unless restated.
    if (toc.length >= 1 && showToc !== false) {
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
    return String(body).split("\n").map((line) => {
      const m = line.match(/^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\]([ \t]+)/);
      if (!m) return line;
      idx++;
      if (idx !== n) return line;
      return m[1] + (m[2] === " " ? "[x]" : "[ ]") + m[3] + line.slice(m[0].length);
    }).join("\n");
  }

  // browser wiring: skipped under plain bun, where tests/parser.js evaluates only the parser
  if (typeof document !== "undefined") {
    document.addEventListener("click", (e) => {
      const cb = e.target && e.target.closest ? e.target.closest("input[data-task]") : null;
      if (!cb || cb.closest("#writer") || typeof state === "undefined" || !state.note || !state.data) return;   // the writer preview is read-only
      const id = state.note.id;
      const cur = state.data.notes.find((n) => n.id === id);
      if (!cur) return;
      const newBody = toggleTask(cur.body, +cb.dataset.task);
      if (typeof window.histAppend === "function") window.histAppend(id, newBody);   // undo history
      api(`/api/notes/${id}`, { method: "PUT", body: { title: cur.title, body: newBody, tags: cur.tags } })
        .then(async () => {
          cur.body = newBody;           // keep the local view in sync until the reload lands
          state.note.body = newBody;
          await reload();               // refetch + re-render the note view
        })
        .catch(() => { cb.checked = !cb.checked; });   // save failed: undo the visual toggle
    });

    // toc entries jump to their heading inside the scrolling note pane (hash
    // navigation can not: the pane scrolls, not the window)
    document.addEventListener("click", (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[data-toc]") : null;
      if (!a) return;
      e.preventDefault();
      const h = document.getElementById(a.dataset.toc);
      if (h) h.scrollIntoView({ block: "start" });
    });
  }

  if (typeof window !== "undefined") window.md = md;
})();
