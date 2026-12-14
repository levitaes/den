// repro.js — compact regression suite (rebuilt 2026-12-12 after the temp-dir wipe)
const fs = require("fs");
const { JSDOM } = require("jsdom");

const { existsSync } = require("node:fs");
const { join } = require("node:path");
// repo layout (tests/ inside the repo) or a flat working copy — whichever holds the app files
const PUB = [join(__dirname, "../app/public"), join(__dirname, ".."), __dirname]
  .find(d => existsSync(join(d, "index.html")));
const html = fs.readFileSync(join(PUB, "index.html"), "utf8");
const parser = fs.readFileSync(join(PUB, "markdownParser.js"), "utf8");
const livejs = fs.readFileSync(join(PUB, "liveEditor.js"), "utf8");
const appjs = ["core.js", "render.js", "commands.js", "forms.js", "keys.js", "boot.js"]
  .map(f => fs.readFileSync(join(PUB, f), "utf8")).join("\n");

let data = {
  user: "levitaes", session_days: 90,
  links: Array.from({ length: 25 }, (_, i) =>
    ({ id: i + 1, name: "link " + i, url: "https://example.com/" + i, description: "", favorite: i < 3 ? 1 : 0, tags: "dev", created_at: Date.now() - 3 * 86400000 })),
  notes: [
    { id: 5, title: "note A", body: "# note A\n# Title\n## Section\n- bullet with https://x.com\n- [ ] task open\n- [x] task done\nafter [Obsidian Help](https://help.obsidian.md)", tags: "dev", pinned: 0, images: [], updated_at: Date.now() - 5 * 3600000 },
    { id: 8, title: "untagged helper", body: "# untagged helper", tags: "", pinned: 0, images: [], updated_at: Date.now() - 45 * 86400000 },
  ],
  reading: [
    { id: 1, url: "https://example.com/r1", title: "read one", added_at: Date.now() - 2 * 86400000, expires_at: Date.now() + 20 * 86400000, days_left: 20, pinned: 0 },
    { id: 2, url: "https://example.com/r2", title: "read two", added_at: Date.now() - 3 * 86400000, expires_at: Date.now() + 10 * 86400000, days_left: 10, pinned: 0 },
  ], archive: [], tags: [{ name: "dev", pinned: 0 }],
};
const calls = [];
const histServer = {};   // mock note_hist: { [noteId]: [{ts, body}] }

const dom = new JSDOM(html, { url: "http://localhost:3000/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
window.Element.prototype.scrollIntoView = function () {};
window.Element.prototype.scrollBy = function (o) { this.scrollTop += (o && o.top) || 0; };
// test-controlled layout: absolute row top of each line span (jsdom has none)
const rectTop = new WeakMap();
window.Element.prototype.getBoundingClientRect = function () {
  if (!this.closest || !this.closest("#note")) return { top: 0, height: 0, bottom: 0 };
  const sc = document.getElementById("main");
  const top = (rectTop.get(this) || 0) - (sc ? sc.scrollTop : 0);
  return { top, height: 24, bottom: top + 24 };
};
window.fetch = async (path, opts = {}) => {
  calls.push(`${opts.method || "GET"} ${path}`);
  if (path === "/api/data") return { status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
  if (path === "/api/stats") return { status: 200, json: async () => ({ cpu: 3, memUsed: 400e6, memTotal: 850e6, diskUsed: 5.1e9, diskTotal: 9.6e9 }) };
  const m = path.match(/^\/api\/notes\/(\d+)$/);
  if (m && opts.method === "PUT") { const b = JSON.parse(opts.body); const n = data.notes.find(n => n.id === +m[1]); if (n) { n.title = b.title; n.body = b.body; n.tags = b.tags; } }
  if (m && opts.method === "DELETE") {
    const n = data.notes.find(n => n.id === +m[1]);
    if (n && n.deleted_at) data.notes = data.notes.filter(x => x.id !== +m[1]);   // already trashed: purge, final
    else if (n) n.deleted_at = Date.now();                                        // first delete: soft
  }
  const mpin = path.match(/^\/api\/(links|reading|archive)\/(\d+)\/pin$/);
  if (mpin && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    const it = data[mpin[1]].find(x => x.id === +mpin[2]);
    if (it) it.pinned = b.pinned ? 1 : 0;
  }
  const mnp = path.match(/^\/api\/notes\/(\d+)\/pin$/);
  if (mnp && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    const it = data.notes.find(x => x.id === +mnp[1]);
    if (it) it.pinned = b.pinned ? 1 : 0;
  }
  const mtp = path.match(/^\/api\/tags\/(.+)\/pin$/);
  if (mtp && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    const name = decodeURIComponent(mtp[1]);
    let t = data.tags.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!t) { t = { name, pinned: 0 }; data.tags.push(t); }
    t.pinned = b.pinned ? 1 : 0;
  }
  const mr = path.match(/^\/api\/notes\/(\d+)\/restore$/);
  if (mr && opts.method === "POST") { const n = data.notes.find(n => n.id === +mr[1]); if (n) n.deleted_at = null; }
  const mh = path.match(/^\/api\/notes\/(\d+)\/hist$/);
  if (mh) {
    const id = +mh[1];
    if (!histServer[id]) histServer[id] = [];
    if (!opts.method || opts.method === "GET") return { status: 200, json: async () => ({ states: histServer[id].slice(-500) }) };
    if (opts.method === "POST") {
      const nb = JSON.parse(opts.body).body;
      const last = histServer[id][histServer[id].length - 1];
      if (!last || last.body !== nb) histServer[id].push({ ts: Date.now(), body: nb });
    }
  }
  const mt = path.match(/^\/api\/tags\/(.+)$/);
  if (mt && opts.method === "PUT") {
    const b = JSON.parse(opts.body);
    const from = decodeURIComponent(mt[1]);
    const old = data.tags.find(t => (t.name || t).toLowerCase() === from.toLowerCase());
    const kept = old ? old.pinned : 0;
    data.tags = data.tags.filter(t => (t.name || t).toLowerCase() !== from.toLowerCase());
    if (!data.tags.some(t => (t.name || t).toLowerCase() === b.name.toLowerCase())) data.tags.push({ name: b.name, pinned: kept });
  }
  return { status: 200, json: async () => ({ ok: true }) };
};
window.eval(parser + "\n" + livejs + "\n" + appjs + "\n;window.__body = () => document.querySelector('#note .note-body');");

let pass = 0, fail = 0;
const check = (label, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + label); cond ? pass++ : fail++; };
const key = (k, extra = {}) => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const cmd = (s) => { key(":"); document.getElementById("pinput").value = s; key("Enter"); };
const tap = (el) => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
const pev = (type, props = {}) => {
  const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...props });
  Object.defineProperty(e, "pointerType", { value: "touch" });
  return e;
};

(async () => {
  await sleep(50);

  // ---- row dates: links show added, notes last edited ----
  key("h"); await sleep(10);   // h at the first page (links) does nothing
  check("rows show a relative date", document.querySelector("#main .row .date") !== null
    && document.querySelector("#main .row .date").textContent === "3d");

  // ---- the change: movement blocked inside a note ----
  key("l"); key("l"); await sleep(10);   // links -> tags -> notes
  key("Enter"); await sleep(10);                    // inspect note A
  check("note view open with markdown", !!document.getElementById("note")
    && !![...document.querySelectorAll("#note a")].find(a => a.getAttribute("href") === "https://help.obsidian.md"));
  check("task progress shown", document.querySelector("#note .taskprog") !== null
    && document.querySelector("#note .taskprog").textContent === "1/2");

  // ---- :table — on by default, threshold one, restated titles included ----
  const tocA = document.querySelector("#note .toc");
  check("toc on by default with all headings incl the restated note name",
    !!tocA && tocA.querySelectorAll("a[data-toc]").length === 3 && tocA.textContent.includes("note A"));
  tap(document.querySelector('#note .toc a[data-toc="mdh-1"]'));
  await sleep(10);
  check("clicking a toc entry targets its heading", !!document.getElementById("mdh-1"));
  cmd("table"); await sleep(20);
  check(":table toggles it off", document.querySelector("#note .toc") === null);
  cmd("table"); await sleep(20);
  check("and back on", !!document.querySelector("#note .toc"));
  key("Escape"); await sleep(10);
  key("j"); key("Enter"); await sleep(10);      // note 8: a single heading
  const tocB = document.querySelector("#note .toc");
  check("a single-heading note still gets its toc", !!tocB && tocB.querySelectorAll("a[data-toc]").length === 1);
  key("Escape"); await sleep(10);
  key("k"); key("Enter"); await sleep(10);      // back to note A for the movement tests
  key("l"); await sleep(10);
  check("l inside a note does nothing", !!document.getElementById("note"));
  key("h"); await sleep(10);
  check("h inside a note does nothing", !!document.getElementById("note"));
  key("Escape"); await sleep(10);
  check("esc still backs out of the note", !document.getElementById("note")
    && document.getElementById("s-left").textContent.startsWith("notes"));

  // ---- h/l switch views in lists and inside tag folders ----
  key("h"); await sleep(10);                        // notes -> tags
  check("h switches to tags", document.getElementById("s-left").textContent.startsWith("tags"));
  key("Enter"); await sleep(10);                    // inside #dev
  check("inside a tag", document.getElementById("s-left").textContent.includes("/ #"));
  key("h"); await sleep(10);                        // inside a tag: h switches views like any list
  check("h inside a tag switches views", document.getElementById("s-left").textContent.startsWith("links"));
  key("l"); await sleep(10);
  check("l switches back to tags", document.getElementById("s-left").textContent.startsWith("tags"));

  // ---- clickable hints, forms, backdrop, esc-to-close ----
  key("l"); await sleep(10);                        // tags -> notes
  const sr = document.getElementById("s-right");
  const hintEl = (k) => sr.querySelector(`span[data-key="${k}"]`);
  check("hints clickable spans", sr.textContent.includes("a add | e edit | x del") && !!hintEl("a"));
  tap(hintEl("a")); await sleep(10);
  check("tap add opens the form", !document.getElementById("form").hidden);
  tap(document.getElementById("f-close"));
  await sleep(10);
  check("'esc to close' closes the form", document.getElementById("form").hidden);
  tap(hintEl("a")); await sleep(10);
  document.getElementById("form").dispatchEvent(new window.MouseEvent("click", { bubbles: false, cancelable: true }));
  await sleep(10);
  check("backdrop click closes the form", document.getElementById("form").hidden);

  // ---- delete via hint x and tappable y/n ----
  key("Enter"); await sleep(10);                    // inspect note A again
  tap(hintEl("x")); await sleep(10);
  const sm = document.getElementById("s-msg");
  check("x asks delete with tappable y/n", sm.textContent.includes("delete note") && !!sm.querySelector('span[data-key="y"]'));
  tap(sm.querySelector('span[data-key="n"]')); await sleep(10);
  check("tap n cancels", !calls.some(c => c.startsWith("DELETE /api/notes/5")));

  // ---- j/k scroll + select in the note ----
  const noteMain = document.getElementById("main");
  const nt = () => [...noteMain.querySelectorAll("#note a:not([data-toc]), #note input[data-task]")];
  key("j"); await sleep(10);
  check("j selects the first target and scrolls", nt()[0].classList.contains("nsel") && noteMain.scrollTop >= 28);
  check("toc entries are not part of the j/k walk", !nt().some(el => el.hasAttribute("data-toc")));
  key("j"); await sleep(10);                        // sel 1 = the first task checkbox
  key("Enter"); await sleep(40);
  check("enter toggles the selected task", data.notes[0].body.includes("- [x] task open")
    && document.querySelector("#note .taskprog").textContent === "2/2");

  // ---- :stats and :help persist in the message bar ----
  cmd("stats"); await sleep(40);
  check(":stats snapshot", document.getElementById("s-msg").textContent.includes("cpu 3%"));
  key("Escape"); await sleep(10);

  // ---- theme applies ----
  cmd("theme alon"); await sleep(10);
  check("theme alon applied", document.documentElement.style.getPropertyValue("--bg") === "#f3b6b1");
  cmd("theme gruvbox"); await sleep(10);
  const rootS = document.documentElement.style;
  check("gruvbox expands: per-level headings, bold, highlight background",
    rootS.getPropertyValue("--h1") === "#d15f11" && rootS.getPropertyValue("--h6") === "#aa6782"
    && rootS.getPropertyValue("--bold") === "#fff8d9" && rootS.getPropertyValue("--hl-bg") === "#b67615");
  cmd("theme default"); await sleep(10);
  check("old themes keep their look: derived values match the pre-expansion rendering",
    rootS.getPropertyValue("--h1") === "#af5f00" && rootS.getPropertyValue("--h6") === "#af5f00"
    && rootS.getPropertyValue("--bold") === "#e8e8e8" && rootS.getPropertyValue("--hl-bg") === "transparent");

  // ---- touch long-press: row = edit, tab = add ----
  key("Escape"); await sleep(10);                   // back to the notes list
  const rowEl = document.querySelector("#main .row");
  rowEl.dispatchEvent(pev("pointerdown", { clientX: 10, clientY: 10 }));
  await sleep(620);
  check("long-press a row opens edit", !document.getElementById("form").hidden
    && document.getElementById("f-title").textContent === "edit note");
  key("Escape"); await sleep(10);
  const rowEl2 = document.querySelector("#main .row");
  rowEl2.dispatchEvent(pev("pointerdown", { clientX: 10, clientY: 10 }));
  document.dispatchEvent(pev("pointermove", { clientX: 60, clientY: 10 }));
  document.dispatchEvent(pev("pointerup"));
  await sleep(620);
  check("moving cancels the hold", document.getElementById("form").hidden);
  const tabEl = document.querySelector('#views span[data-v="links"]');
  tabEl.dispatchEvent(pev("pointerdown", { clientX: 5, clientY: 5 }));
  await sleep(620);
  check("long-press a tab opens add for that view", !document.getElementById("form").hidden
    && document.getElementById("f-title").textContent === "add link");
  key("Escape"); await sleep(10);
  // a completed hold swallows the NEXT click by design (the release-click must not activate
  // the row/tab) — consume it here so later tap() tests aren't eaten by the interceptor
  document.body.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  // ---- close-guard: navigate to a note (vim is gone; i is the only full-buffer editor) ----
  key("l"); key("l"); await sleep(10);   // links -> tags -> notes
  key("Enter"); await sleep(10);         // open note A

  // ---- beforeunload guard: unsaved buffers ask before the tab closes ----
  const bl = () => { const ev = new window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; };
  key("i"); await sleep(10);   // lazy insert
  const taB = document.getElementById("ins-body");
  check("clean buffer does not block closing", !bl());
  taB.value = taB.value + "\nunsaved line";
  check("dirty buffer blocks closing", bl());
  key("Escape"); await sleep(40);   // esc saves it (PUT fires, buffer clean again)
  check("after esc saves, closing is free again", !bl());

  // ---- live editor: one raw line at a time, obsidian-style (desktop) ----
  window.__liveFine = true;   // jsdom reports a coarse pointer; force the desktop path
  key("Escape"); await sleep(10);                 // back to the notes list
  data.notes[0].body = "# note A\n# Title\n## Section\n- bullet with https://x.com\n- [ ] task open\n- [x] task done\nafter [Obsidian Help](https://help.obsidian.md)\n\n```\ncode a\ncode b\n```\n  - indented child";   // line 7 is empty, 8-11 a code block, 12 a nested bullet
  key("f"); await sleep(60);                      // pin toggles + reloads: fresh body lands in state.data
  key("Enter"); await sleep(40);                  // open note A with the markdown body
  const llSel = (i) => document.querySelector(`#note [data-l="${i}"]`);
  const llTa = () => document.querySelector("#note .ll-edit");
  for (let i = 0; i < 8; i++) if (llSel(i)) rectTop.set(llSel(i), i * 24);   // controlled row geometry
  check("every source line is addressable", document.querySelectorAll("#note .ll[data-l]").length === 12);
  tap(llSel(4)); await sleep(10);                 // "- [ ] task open"
  let lta = llTa();
  check("clicking a line opens its raw source", !!lta && lta.value === "- [ ] task open");
  const scBefore = noteMain.scrollTop;
  lta.dispatchEvent(new window.KeyboardEvent("keydown", { key: "j", bubbles: true }));
  check("typing j stays inside the line (no site scroll)", noteMain.scrollTop === scBefore);
  lta.value = "- [ ] task edited";
  lta.dispatchEvent(new window.Event("input", { bubbles: true }));
  lta.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  check("esc commits: saved, re-rendered, browsing again",
    !llTa() && llSel(4).textContent === "task edited");
  tap(llSel(1)); await sleep(10);                 // "# Title"
  lta = llTa();
  lta.setSelectionRange(2, 2);                    // caret after "# "
  lta.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await sleep(40);
  check("enter splits the line at the caret", !!llTa() && llTa().value === "Title");
  llTa().setSelectionRange(0, 0);
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  await sleep(40);
  check("backspace at col 0 joins the line above", llTa().value === "# Title" && llSel(2).textContent === "Section");
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await sleep(40);
  check("arrow down moves the raw line", llTa().value === "## Section");
  check("an unedited line survives its commit", llSel(1).textContent === "Title");
  // edit a line and revert it: the net body is unchanged, but the line must still render
  tap(llSel(2)); await sleep(10);
  llTa().value = "## Section changed";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().value = "## Section";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  check("edit-then-revert leaves the line rendered", llSel(2).textContent === "Section");
  // click away with no edits: same invariant
  tap(llSel(5)); await sleep(10);
  tap(document.querySelector("#note h2")); await sleep(40);   // the title isn't a line
  check("clicking away with no edits keeps both lines rendered",
    !llTa() && llSel(5).textContent === "task done" && llSel(2).textContent === "Section");
  // positional clicks: an empty line's row and the blank space right of a line
  for (let i = 0; i < 8; i++) if (llSel(i)) rectTop.set(llSel(i), i * 24);   // re-set after the re-render
  noteMain.scrollTop = 0;
  document.querySelector("#note .note-body").dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true, clientY: 168 }));   // line 7's row
  await sleep(10);
  check("an empty line is selectable by clicking its row", llTa() && llTa().value === "");
  llTa().value = "   ";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  check("whitespace-only edits save as truly empty lines", data.notes[0].body.split("\n")[7] === "");
  // the verb paths (arrows, enter) bypass the esc/click sync — same rule must hold there
  for (let i = 0; i < 13; i++) if (llSel(i)) rectTop.set(llSel(i), i * 24);   // re-seed after the rebuild
  document.querySelector("#note .note-body").dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true, clientY: 168 }));
  await sleep(10);
  llTa().value = "  ";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await sleep(40);
  check("arrowing off a whitespace-only line saves it empty too", data.notes[0].body.split("\n")[7] === "");
  for (let i = 0; i < 13; i++) if (llSel(i)) rectTop.set(llSel(i), i * 24);   // re-seed after the rebuild
  document.querySelector("#note .note-body").dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true, clientY: 77 }));    // right of line 3
  await sleep(40);
  check("clicking right of a line selects that line", llTa() && llTa().value === "- bullet with https://x.com");
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  // clicking away saves immediately — nothing pending, so a fast note-exit can't lose it
  tap(llSel(4)); await sleep(10);
  llTa().value = "- [ ] click-away save";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  tap(llSel(6)); await sleep(40);                          // commit by clicking another line
  check("click-away PUTs immediately", data.notes[0].body.includes("click-away save"));
  key("Escape"); await sleep(10);                          // close line 6
  key("Escape"); await sleep(10);                          // exit the note right away
  check("a fast exit after click-away loses nothing", !document.getElementById("note")
    && data.notes[0].body.includes("click-away save"));
  key("Enter"); await sleep(40);                           // back into note A
  // markers stay out of the box; enter continues bullets; the whole fence edits as one
  tap(llSel(3)); await sleep(10);                          // the bullet line
  check("the selected bullet shows raw source, rendered plain",
    llTa().value === "- bullet with https://x.com"
    && llSel(3).closest("li").classList.contains("ll-editing"));
  llTa().setSelectionRange(llTa().value.length, llTa().value.length);
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await sleep(40);
  check("enter in a bullet gives a plain new line, never a marker",
    llTa().value === "" && !data.notes[0].body.includes("- bullet with https://x.com\n- "));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  await sleep(40);
  check("backspace on an empty bullet removes it",
    llTa().value === "- bullet with https://x.com"
    && !data.notes[0].body.includes("- bullet with https://x.com\n- \n"));
  key("z", { metaKey: true }); await sleep(60);            // cmd+z twice: back to the pre-marker body
  key("z", { metaKey: true }); await sleep(60);
  check("cmd+z restores the earlier structure",
    llSel(4).textContent === "click-away save" && !!llSel(4).closest("li").querySelector("input[data-task]"));
  // a line that IS just a bare marker: backspace removes the line outright
  tap(llSel(3)); await sleep(10);
  llTa().value = "- ";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().setSelectionRange(0, 0);
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  await sleep(40);
  check("backspace on a bare marker removes the line", llTa().value === "## Section"
    && !data.notes[0].body.includes("- bullet with https://x.com"));
  key("z", { metaKey: true }); await sleep(60);
  check("and cmd+z brings it back", llSel(3).textContent === "bullet with https://x.com");
  tap(llSel(4)); await sleep(10);
  check("the selected task renders plain too", llTa().value === "- [ ] click-away save"
    && llSel(4).closest("li").classList.contains("ll-editing"));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  tap(llSel(9)); await sleep(10);                          // a code line: the whole block opens raw
  check("a code block opens as one whole-fence field",
    llTa().value === "```\ncode a\ncode b\n```");
  llTa().value = "```\ncode a\n```";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  check("block edit rewrites the whole fence", data.notes[0].body.includes("```\ncode a\n```")
    && !data.notes[0].body.includes("code b"));
  tap(llSel(11)); await sleep(10);                          // the child shifted up one when the block shrank
  check("an indented bullet edits raw, its own spaces carrying the indent",
    llTa().value === "  - indented child");
  llTa().setSelectionRange(llTa().value.length, llTa().value.length);
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await sleep(40);
  check("enter in an indented line never auto-indents", llTa().value === ""
    && !data.notes[0].body.includes("  - indented child\n  - "));
  key("z", { metaKey: true }); await sleep(60);            // undo: back to the single child
  check("cmd+z cleans the enter up", !data.notes[0].body.includes("  - indented child\n"));
  tap(llSel(0)); await sleep(10);
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(10);
  check("esc returns to browsing", !llTa());
  key("Escape"); await sleep(10);
  check("the second esc exits the note", !document.getElementById("note"));

  // ---- undo suite: server-backed history, survives leaving and reopening ----
  histServer[5] = [];                             // clean slate for exact undo assertions
  key("j"); await sleep(10); key("Enter"); await sleep(40);   // note 8 (switches openId)
  key("Escape"); await sleep(10);
  key("k"); await sleep(10); key("Enter"); await sleep(80);   // back to note A: hist reseeds to the current body
  const preLine4 = llSel(4).textContent;   // whatever the earlier tests left on this line
  tap(llSel(4)); await sleep(10);
  llTa().value = "- [ ] task edited again";
  llTa().dispatchEvent(new window.Event("input", { bubbles: true }));
  llTa().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(40);
  check("live edit recorded", llSel(4).textContent === "task edited again");
  key("z", { metaKey: true }); await sleep(60);
  check("cmd+z undoes the live edit", llSel(4).textContent === preLine4);
  key("z", { metaKey: true, shiftKey: true }); await sleep(60);
  check("cmd+shift+z redoes it", llSel(4).textContent === "task edited again");
  tap(document.querySelector('#note input[data-task="0"]')); await sleep(80);
  check("task toggled while browsing", document.querySelector('#note input[data-task="0"]').checked === true);
  key("z", { metaKey: true }); await sleep(60);
  check("cmd+z reverts a task toggle too", document.querySelector('#note input[data-task="0"]').checked === false);
  key("Escape"); await sleep(10);
  key("j"); await sleep(10); key("Enter"); await sleep(40);   // note 8 (switches openId)
  key("Escape"); await sleep(10);
  key("k"); await sleep(10); key("Enter"); await sleep(80);   // reopen note A: history from the server
  key("z", { metaKey: true }); await sleep(60);
  check("undo survives leaving and reopening the note", llSel(4).textContent === preLine4);
  key("Escape"); await sleep(10);                 // to the notes list for the trash tests

  // ---- trash: soft delete -> #deleted folder -> restore -> final purge ----
  const rows = () => [...document.querySelectorAll("#main .row")];
  const rowText = (i) => rows()[i] ? rows()[i].textContent : "";
  key("Escape"); await sleep(10);                          // back out of the note view to the notes list
  key("g"); key("g"); await sleep(10);                     // top of notes = note A
  key("x"); await sleep(10);
  check("x on a live note asks delete, not final",
    document.getElementById("s-msg").textContent.includes("delete note 'note A'")
    && !document.getElementById("s-msg").textContent.includes("final"));
  tap(document.querySelector('#s-msg span[data-key="y"]')); await sleep(40);
  check("soft delete: vanishes from notes, moves to #deleted",
    !rows().some(r => r.textContent.includes("note A"))
    && calls.some(c => c === "DELETE /api/notes/5"));
  key("h"); await sleep(10);                               // notes -> tags
  check("#deleted folder at the very bottom, #untagged above it",
    rowText(rows().length - 1).includes("#deleted") && rowText(rows().length - 2).includes("#untagged"));
  key("G"); await sleep(10); key("Enter"); await sleep(10);
  check("inside #deleted: note A with purge countdown",
    rowText(0).includes("note A") && rowText(0).includes("purge at 30d"));
  check("hint line offers u restore", document.getElementById("s-right").textContent.includes("u restore"));
  key("u"); await sleep(40);
  check("u restores the note (folder empties)",
    calls.some(c => c === "POST /api/notes/5/restore") && (rows().length === 0 || rowText(0).includes("(empty)")));
  key("Escape"); await sleep(10); key("l"); await sleep(10);   // back, tags -> notes
  check("note A is back in the notes list", rows().some(r => r.textContent.includes("note A")));
  key("x"); await sleep(10);
  tap(document.querySelector('#s-msg span[data-key="y"]')); await sleep(40);   // trash it again
  key("h"); await sleep(10); key("G"); await sleep(10); key("Enter"); await sleep(10);
  key("x"); await sleep(10);
  check("x in the trash asks final", document.getElementById("s-msg").textContent.includes("final"));
  tap(document.querySelector('#s-msg span[data-key="y"]')); await sleep(40);
  check("purge is real: gone from the data",
    !data.notes.some(n => n.id === 5) && !rows().some(r => r.textContent.includes("note A")));
  key("Escape"); await sleep(10); key("l"); await sleep(10);   // tags -> notes
  check("and gone from the notes list", !rows().some(r => r.textContent.includes("note A")));

  // ---- universal pins: f floats any entry to the top, marked *, never moves views ----
  key("h"); await sleep(10); key("h"); await sleep(10);   // notes -> tags -> links
  const linksRows = () => [...document.querySelectorAll("#main .row")].map(r => r.textContent);
  check("links are alphabetical first", linksRows()[0].includes("link 0"));
  key("j"); key("j"); await sleep(10);                     // select link 2
  key("f"); await sleep(40);
  check("f pins a link in place: on top, marked *, same view",
    linksRows()[0].includes("link 2") && linksRows()[0].includes("*")
    && calls.some(c => c === "POST /api/links/3/pin")
    && !calls.some(c => c === "POST /api/links/3/fav"));
  key("g"); key("g"); await sleep(10);                    // the pinned row is on top now
  key("f"); await sleep(40);
  check("unpinning returns it to the alphabetical order",
    linksRows()[0].includes("link 0") && !linksRows()[0].includes("link 2"));
  key("l"); await sleep(10); key("l"); await sleep(10); key("l"); await sleep(10);   // links -> tags -> notes -> reading
  key("f"); await sleep(40);
  check("f pins a reading item", [...document.querySelectorAll("#main .row")][0].textContent.includes("*")
    && calls.some(c => c === "POST /api/reading/1/pin"));
  key("h"); await sleep(10);                                // reading -> notes
  key("f"); await sleep(40);                                // pin the remaining note
  check("notes pin with the * mark now",
    [...document.querySelectorAll("#main .row")][0].textContent.includes("*")
    && calls.some(c => c === "POST /api/notes/8/pin"));
  key("h"); await sleep(10);                                // notes -> tags
  key("f"); await sleep(40);                                // pin the #dev folder
  const tagRows = () => [...document.querySelectorAll("#main .row")].map(r => r.textContent);
  check("a pinned tag folder shows * instead of # and floats to the top",
    tagRows()[0].includes("*") && tagRows()[0].includes("#dev")
    && calls.some(c => c.startsWith("POST /api/tags/dev/pin")));
  key("e"); await sleep(10);
  check("the rename form opens", !document.getElementById("form").hidden);
  document.getElementById("f-0").value = "dev-renamed";
  key("Enter"); await sleep(40);
  check("tag renamed", calls.some(c => c === "PUT /api/tags/dev")
    && tagRows()[0].includes("#dev-renamed"));
  check("the pin survives the rename", tagRows()[0].includes("*"));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("REPRO ERROR", e); process.exit(1); });
