// repro.js — compact regression suite (rebuilt 2026-12-12 after the temp-dir wipe)
const fs = require("fs");
const { join } = require("path");
const { JSDOM } = require("jsdom");

// app files sit in ../app/public in the repo layout, or beside this file (flat copy)

const PUB = fs.existsSync(join(__dirname, "../app/public")) ? join(__dirname, "../app/public") : __dirname;
const html = fs.readFileSync(join(PUB, "index.html"), "utf8");
const parser = fs.readFileSync(join(PUB, "markdownParser.js"), "utf8");
const livejs = fs.readFileSync(join(PUB, "history.js"), "utf8");
const appjs = ["core.js", "render.js", "commands.js", "forms.js", "keys.js", "writer.js", "boot.js"]
  .map(f => fs.readFileSync(join(PUB, f), "utf8")).join("\n");

let data = {
  user: "tester", session_days: 90,
  links: Array.from({ length: 25 }, (_, i) =>
    ({ id: i + 1, name: "link " + i, url: "https://example.com/" + i, description: "", favorite: i < 3 ? 1 : 0, tags: "dev", created_at: Date.now() - 3 * 86400000 })),
  notes: [
    { id: 5, title: "note A", toc: 1, body: "# note A\n# Title\n## Section\n- bullet with https://x.com\n- [ ] task open\n- [x] task done\nafter [Obsidian Help](https://help.obsidian.md)", tags: "dev", pinned: 0, images: [], updated_at: Date.now() - 5 * 3600000 },
    { id: 8, title: "untagged helper", toc: 1, body: "# untagged helper", tags: "", pinned: 0, images: [], updated_at: Date.now() - 45 * 86400000 },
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
window.fetch = async (path, opts = {}) => {
  calls.push(`${opts.method || "GET"} ${path}`);
  if (path === "/api/data") return { status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
  if (path === "/api/stats") return { status: 200, json: async () => ({ cpu: 3, memUsed: 400e6, memTotal: 850e6, diskUsed: 5.1e9, diskTotal: 9.6e9 }) };
  const m = path.match(/^\/api\/notes\/(\d+)$/);
  if (m && opts.method === "PUT") { const b = JSON.parse(opts.body); const n = data.notes.find(n => n.id === +m[1]); if (n) { n.title = b.title; n.body = b.body; n.tags = b.tags; if (b.toc !== undefined) n.toc = b.toc ? 1 : 0; } }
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
  const hlen = window.history.length;
  key("Enter"); await sleep(10);   // enter with nothing selected: the open note is not re-pushed
  check("enter on the open note is a no-op — no duplicate history entry", window.history.length === hlen);
  check("task progress shown", document.querySelector("#note .taskprog") !== null
    && document.querySelector("#note .taskprog").textContent === "1/2");

  // ---- toc is per-note now: on by default, checkbox in the e form ----
  const tocA = document.querySelector("#note .toc");
  check("toc on by default with all headings incl the restated note name",
    !!tocA && tocA.querySelectorAll("a[data-toc]").length === 3 && tocA.textContent.includes("note A"));
  tap(document.querySelector('#note .toc a[data-toc="mdh-1"]'));
  await sleep(10);
  check("clicking a toc entry targets its heading", !!document.getElementById("mdh-1"));
  cmd("table"); await sleep(20);
  check(":table is gone — unknown command", document.getElementById("s-msg").textContent.includes("unknown command"));
  cmd("version"); await sleep(20);
  check(":version reports the build", document.getElementById("s-msg").textContent.includes("4bf8480"));
  key("e"); await sleep(10);                                  // open the edit form on note A
  const tocBox = document.getElementById("f-toc");
  check("the e form has the toc checkbox, on by default", !!tocBox && tocBox.checked);
  tocBox.checked = false;
  key("Enter"); await sleep(60);                              // submit from the title... focus is in form; use the save button path
  check("unchecking persists toc=0 and hides the toc",
    data.notes[0].toc === 0 && document.querySelector("#note .toc") === null);
  key("e"); await sleep(10);
  check("reopening the form shows it unchecked", !document.getElementById("f-toc").checked);
  document.getElementById("f-toc").checked = true;
  document.getElementById("f-save").click(); await sleep(60);
  check("re-checking restores the toc", data.notes[0].toc === 1 && !!document.querySelector("#note .toc"));
  key("Escape"); await sleep(10);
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
  check("clicking a view separator does nothing (unwired)", !document.querySelector("#views .sep").onclick);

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

  // ---- the only edit path is the e form; cmd+z still guards it ----
  key("l"); key("l"); await sleep(10);   // links -> tags -> notes
  key("Enter"); await sleep(10);         // open note A
  histServer[5] = [];                    // clean slate for exact undo assertions
  key("j"); await sleep(10); key("Enter"); await sleep(40);   // note 8 (switches openId)
  key("Escape"); await sleep(10);
  key("k"); await sleep(10); key("Enter"); await sleep(60);   // back to note A: hist reseeds
  key("e"); await sleep(10);
  check("e opens the edit form", !document.getElementById("form").hidden);
  const bodyField = document.getElementById("f-1");
  const preBody = bodyField.value;
  bodyField.value = preBody + "\nform edit line";
  key("Enter"); await sleep(60);        // saveForm PUTs, histAppend records
  check("form edit saved", data.notes[0].body.includes("form edit line"));
  key("z", { metaKey: true }); await sleep(60);
  check("cmd+z reverts the form edit", data.notes[0].body === preBody);
  key("z", { metaKey: true, shiftKey: true }); await sleep(60);
  check("cmd+shift+z redoes it", data.notes[0].body.includes("form edit line"));
  key("z", { metaKey: true }); await sleep(60);   // leave it clean for the trash tests
  // enter submits from single-line fields, but in the body textarea it types a newline
  key("e"); await sleep(10);
  const putsBefore = calls.filter(c => c === "PUT /api/notes/5").length;
  document.getElementById("f-1").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await sleep(40);
  check("enter inside the body inserts a line, never submits",
    !document.getElementById("form").hidden && calls.filter(c => c === "PUT /api/notes/5").length === putsBefore);
  document.getElementById("f-0").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await sleep(40);
  check("enter inside the title submits directly", document.getElementById("form").hidden);
  key("Escape"); await sleep(10);       // to the notes list

  // ---- the address bar mirrors app state; browser back walks drill-downs ----
  check("the view is in the url", window.location.search.includes("v=notes"));   // we are in the notes list
  key("j"); await sleep(10);                        // select note 8
  key("Enter"); await sleep(40);                    // open it (a push: Back walks into it)
  check("opening a note is in the url", window.location.search.includes("n=8"));
  key("Escape"); await sleep(40);                   // esc exits, the url follows
  check("esc updates the url too", !window.location.search.includes("n=8"));
  window.history.pushState(null, "", "/?v=notes&n=8");     // pretend the browser walked back into the note
  window.dispatchEvent(new window.Event("popstate"));
  await sleep(10);
  check("browser back renders the url's state", document.getElementById("s-left").textContent.startsWith("notes")
    && !!document.getElementById("note"));
  const openCalls = [];
  window.open = (u) => { openCalls.push(u); return null; };
  key("Escape"); await sleep(40);                   // out to the list
  key("Enter", { shiftKey: true }); await sleep(40);
  check("shift+enter on the selected note opens it in a new tab", openCalls[0] === "/?n=5");   // idx 0 = note A after the popstate reset
  key("h"); await sleep(10); key("h"); await sleep(10);   // notes -> tags -> links
  key("Enter", { shiftKey: true }); await sleep(40);
  check("shift+enter on a link opens the url in a new tab", openCalls[1] === "https://example.com/0");
  key("l"); await sleep(10); key("l"); await sleep(10);   // links -> tags -> notes, where the trash tests start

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

  // ---- writer: w from a note opens the side-by-side editor ----
  key("l"); await sleep(10);                       // tags -> notes
  key("g"); key("g"); await sleep(10);             // note 8 (note A was purged above)
  key("Enter"); await sleep(40);
  key("w"); await sleep(20);
  const wr = document.getElementById("writer");
  check("w opens the writer", wr && !wr.hidden);
  check("the logo says writer, the toolbar is built",
    wr.querySelector(".w-logo").textContent === "writer"
    && wr.querySelectorAll("#w-tools button").length === 14);
  check("reader/export/print/save sit on the right", wr.querySelectorAll("#w-right button").length === 4);
  check("the editor seeds from the note body", document.getElementById("w-edit").value === "# untagged helper");
  check("reader on by default: side-by-side", document.getElementById("w-reader").classList.contains("on")
    && !wr.classList.contains("noreader"));

  const wEdit = document.getElementById("w-edit");
  wEdit.value = "# untagged helper\n\n- one\n- **two**";
  wEdit.dispatchEvent(new window.Event("input", { bubbles: true }));
  await sleep(220);
  check("the reader renders live through the same md()",
    document.getElementById("w-view").innerHTML.includes("<strong>two</strong>"));

  wEdit.value = "- one";
  wEdit.selectionStart = wEdit.selectionEnd = 6;
  key("Enter"); await sleep(10);
  check("enter in a list item continues the list", wEdit.value === "- one\n- ");
  key("Enter"); await sleep(10);
  check("enter on an empty item exits the list", wEdit.value === "- one\n");
  wEdit.value = "- a\n- b";
  wEdit.selectionStart = wEdit.selectionEnd = 6;
  key("Tab"); await sleep(10);
  check("tab indents the item, the cursor stays on the word", wEdit.value === "- a\n  - b" && wEdit.selectionStart === 8);
  key("Tab", { shiftKey: true }); await sleep(10);
  check("shift+tab outdents again, the cursor too", wEdit.value === "- a\n- b" && wEdit.selectionStart === 6);

  const btn = (a) => wr.querySelector(`#w-tools button[data-a="${a}"]`);
  wEdit.value = "plain line";
  wEdit.selectionStart = wEdit.selectionEnd = 0;
  btn("heading").click(); await sleep(10);
  check("heading cycles none -> ##", wEdit.value === "## plain line");
  btn("heading").click(); await sleep(10);
  check("then ## -> #", wEdit.value === "# plain line");
  btn("heading").click(); await sleep(10);
  check("then # -> none", wEdit.value === "plain line");
  wEdit.value = "some words";
  wEdit.selectionStart = 5; wEdit.selectionEnd = 10;
  btn("bold").click(); await sleep(10);
  check("bold wraps the selection", wEdit.value === "some **words**");
  wEdit.selectionStart = 7; wEdit.selectionEnd = 12;
  btn("bold").click(); await sleep(10);
  check("bold on a wrapped selection unwraps", wEdit.value === "some words");
  wEdit.value = "task line";
  wEdit.selectionStart = wEdit.selectionEnd = 0;
  btn("task").click(); await sleep(10);
  check("task marks the line", wEdit.value === "- [ ] task line");
  wEdit.value = "https://example.com";
  wEdit.selectionStart = 0; wEdit.selectionEnd = 19;
  btn("link").click(); await sleep(10);
  check("a selected url becomes the link target", wEdit.value === "[text](https://example.com)");
  btn("undo").click(); await sleep(10);
  check("undo steps back to the last tool state", wEdit.value === "- [ ] task line");
  btn("redo").click(); await sleep(10);
  check("redo steps forward", wEdit.value === "[text](https://example.com)");
  wEdit.value = "x";
  wEdit.selectionStart = wEdit.selectionEnd = 0;
  btn("block").click(); await sleep(10);
  check("block drops in a fenced code block, cursor inside it", wEdit.value === "```\n\n```\nx" && wEdit.selectionStart === 4);

  document.getElementById("w-reader").click(); await sleep(10);
  check("reader off: the editor goes full width", wr.classList.contains("noreader"));
  document.getElementById("w-reader").click(); await sleep(10);
  check("reader back on", !wr.classList.contains("noreader"));

  const put8 = () => calls.filter(c => c === "PUT /api/notes/8").length;
  const beforeSave = put8();
  document.getElementById("w-save").click(); await sleep(60);
  check("save puts the buffer into the note",
    put8() === beforeSave + 1 && data.notes.find(n => n.id === 8).body === "```\n\n```\nx");
  check("the bottom bar counts words", document.getElementById("w-count").textContent.includes("words"));
  key("Escape"); await sleep(10);
  check("esc on a clean buffer closes the writer", document.getElementById("writer").hidden);

  key("w"); await sleep(10);
  wEdit.value = "unsaved scribbles";
  wEdit.dispatchEvent(new window.Event("input", { bubbles: true }));
  key("Escape"); await sleep(10);
  check("esc on a dirty buffer asks: exit without saving? [y/n]",
    document.getElementById("w-msg").textContent.includes("exit without saving")
    && !!document.getElementById("w-msg").querySelector(`span[data-key="y"]`));
  tap(document.getElementById("w-msg").querySelector(`span[data-key="y"]`)); await sleep(10);
  check("y exits without saving, the note keeps its body",
    document.getElementById("writer").hidden && data.notes.find(n => n.id === 8).body === "```\n\n```\nx");

  key("w"); await sleep(10);
  const beforeCmd = put8();
  wEdit.value = "cmd s line";
  wEdit.dispatchEvent(new window.Event("input", { bubbles: true }));
  key("s", { metaKey: true }); await sleep(60);
  check("cmd+s saves and stays in the writer",
    put8() === beforeCmd + 1 && data.notes.find(n => n.id === 8).body === "cmd s line"
    && !document.getElementById("writer").hidden
    && document.getElementById("w-msg").textContent === "saved");
  key("Escape"); await sleep(10);   // clean now: closes

  key("w"); await sleep(10);
  wEdit.value = "second scribbles";
  wEdit.dispatchEvent(new window.Event("input", { bubbles: true }));
  key("Escape"); await sleep(10);
  key("n"); await sleep(10);
  check("n keeps you writing", !document.getElementById("writer").hidden
    && document.getElementById("w-msg").textContent === "");
  const beforeSecondSave = put8();
  document.getElementById("w-save").click(); await sleep(60);
  key("Escape"); await sleep(10);
  check("save then esc exits clean with the new body",
    document.getElementById("writer").hidden && put8() === beforeSecondSave + 1
    && data.notes.find(n => n.id === 8).body === "second scribbles");

  key("w"); await sleep(10);
  key("j"); key("h"); await sleep(10);   // app keys while the writer is up: nothing may happen
  check("app keys sleep while the writer is open", !document.getElementById("writer").hidden
    && document.getElementById("w-edit") === document.activeElement);
  let printed = false;
  window.print = () => { printed = true; };
  document.getElementById("w-print").click(); await sleep(10);
  check("print prints the reader", printed);
  check("export button exists", !!document.getElementById("w-export"));
  key("Escape"); await sleep(10);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("REPRO ERROR", e); process.exit(1); });
