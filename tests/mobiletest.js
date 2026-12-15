// mobiletest.js — the phone den suite: same jsdom approach as repro, driving the
// app in den-website/mobile. touch only: taps, long-presses, swipes.
const fs = require("fs");
const { join } = require("path");
const { JSDOM } = require("jsdom");

const MOB = fs.existsSync(join(__dirname, "../mobile")) ? join(__dirname, "../mobile") : __dirname;
const html = fs.readFileSync(join(MOB, "index.html"), "utf8");
const parser = fs.readFileSync(join(MOB, "markdownParser.js"), "utf8");
const app = fs.readFileSync(join(MOB, "mobile.js"), "utf8");

let authed = false;
let data = {
  user: "tester", session_days: 90, links: [],
  notes: [
    { id: 5, title: "note A", toc: 1, body: "# note A\n- bullet\n- [ ] task open\n- [x] task done", tags: "dev", pinned: 0, images: [], updated_at: Date.now() - 2 * 3600000 },
    { id: 8, title: "pinned helper", toc: 1, body: "# helper", tags: "dev,work", pinned: 1, images: [], updated_at: Date.now() - 3 * 3600000 },
    { id: 9, title: "loose", toc: 1, body: "no tags here", tags: "", pinned: 0, images: [], updated_at: Date.now() - 9 * 86400000 },
  ],
  reading: [], archive: [], tags: [{ name: "dev", pinned: 1 }, { name: "work", pinned: 0 }],
};
const calls = [];
let nextId = 100;

const dom = new JSDOM(html, { url: "http://localhost:3000/mobile", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
const { document } = window;

window.fetch = async (path, opts = {}) => {
  calls.push(`${opts.method || "GET"} ${path}`);
  if (path === "/api/data") {
    if (!authed) return { status: 401, json: async () => ({}) };
    return { status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
  }
  if (path === "/api/login") {
    const b = JSON.parse(opts.body);
    if (b.username === "tester" && b.password === "pw") { authed = true; return { status: 200, json: async () => ({ ok: true }) }; }
    return { status: 401, json: async () => ({}) };
  }
  const mn = path.match(/^\/api\/notes\/(\d+)$/);
  if (mn && opts.method === "PUT") {
    const b = JSON.parse(opts.body);
    const n = data.notes.find(n => n.id === +mn[1]);
    if (n) { n.title = b.title; n.body = b.body; n.tags = b.tags; }
  }
  if (path === "/api/notes" && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    data.notes.push({ id: nextId, title: b.title, body: b.body, tags: b.tags, pinned: 0, toc: 1, images: [], updated_at: Date.now() });
    return { status: 200, json: async () => ({ ok: true, id: nextId++ }) };
  }
  if (mn && opts.method === "DELETE") {
    const n = data.notes.find(n => n.id === +mn[1]);
    if (n && n.deleted_at) data.notes = data.notes.filter(x => x.id !== n.id);   // trashed: purge, final
    else if (n) n.deleted_at = Date.now();                                        // first: soft
  }
  const mp = path.match(/^\/api\/notes\/(\d+)\/pin$/);
  if (mp && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    const n = data.notes.find(n => n.id === +mp[1]);
    if (n) n.pinned = b.pinned ? 1 : 0;
  }
  const mr = path.match(/^\/api\/notes\/(\d+)\/restore$/);
  if (mr && opts.method === "POST") { const n = data.notes.find(n => n.id === +mr[1]); if (n) n.deleted_at = null; }
  if (path === "/api/tags" && opts.method === "POST") {
    const name = JSON.parse(opts.body).name;
    if (!data.tags.some(t => t.name === name)) data.tags.push({ name, pinned: 0 });
  }
  const mt = path.match(/^\/api\/tags\/(.+)$/);
  if (mt && opts.method === "DELETE") {
    const name = decodeURIComponent(mt[1]);
    data.tags = data.tags.filter(t => t.name !== name);
    for (const n of data.notes)   // the tag is stripped from every note
      n.tags = String(n.tags || "").split(",").map(t => t.trim()).filter(t => t && t.toLowerCase() !== name.toLowerCase()).join(", ");
  }
  const mtp = path.match(/^\/api\/tags\/(.+)\/pin$/);
  if (mtp && opts.method === "POST") {
    const b = JSON.parse(opts.body);
    const name = decodeURIComponent(mtp[1]);
    let t = data.tags.find(t => t.name === name);
    if (!t) { t = { name, pinned: 0 }; data.tags.push(t); }
    t.pinned = b.pinned ? 1 : 0;
  }
  if (mt && opts.method === "PUT") {
    const from = decodeURIComponent(mt[1]);
    const to = JSON.parse(opts.body).name;
    const old = data.tags.find(t => t.name === from);
    if (old) { old.name = to; }
    else data.tags.push({ name: to, pinned: 0 });
    for (const n of data.notes)   // the rename follows into every note
      n.tags = String(n.tags || "").split(",").map(t => t.trim()).filter(Boolean)
        .map(t => t.toLowerCase() === from.toLowerCase() ? to : t).join(", ");
  }
  return { status: 200, json: async () => ({ ok: true }) };
};

window.eval(parser + "\n" + app);

let pass = 0, fail = 0;
const check = (label, cond) => { console.log((cond ? "PASS  " : "FAIL  ") + label); cond ? pass++ : fail++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tap = (el) => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
const pev = (type, props = {}) => {
  const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...props });
  Object.defineProperty(e, "pointerType", { value: "touch" });
  return e;
};
const hold = async (el) => { el.dispatchEvent(pev("pointerdown", { clientX: 10, clientY: 10 })); await sleep(620); document.dispatchEvent(pev("pointerup", { clientX: 10, clientY: 10 })); };
const goBack = async () => { window.history.back(); await sleep(40); };   // the system back gesture
const rowsText = () => [...document.querySelectorAll("#main .trow, #main .nrow")].map(r => r.textContent);
const sheetRows = () => [...document.querySelectorAll("#sheet .srow")].map(r => r.textContent.trim());
const login = () => document.getElementById("loginform").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
const setVal = (id, v) => { const el = document.getElementById(id); el.value = v; };

(async () => {
  await sleep(50);

  // the document url has no trailing slash: only /mobile/-prefixed refs load in a real browser
  check("assets carry the /mobile/ prefix", html.includes(`src="/mobile/mobile.js"`)
    && html.includes(`src="/mobile/markdownParser.js"`)
    && html.includes(`href="/mobile/mobile.css"`));

  // ---- an empty session boots to the login card ----
  check("boots to the login card", document.getElementById("login").hidden === false);
  setVal("l-user", "tester"); setVal("l-pass", "wrong");
  login(); await sleep(40);
  check("wrong credentials say so", document.getElementById("l-err").textContent === "invalid credentials");
  setVal("l-user", "tester"); setVal("l-pass", "pw");
  login(); await sleep(60);
  check("login lands in the app", document.getElementById("app").hidden === false);
  check("tags is the default view", document.querySelectorAll(".trow").length === 3);
  check("pinned folder first, marked *", document.querySelector(".trow .tmark").classList.contains("pin")
    && rowsText()[0].includes("dev"));
  check("reserved #untagged at the bottom", rowsText()[2].includes("untagged"));

  // ---- a folder opens its notes ----
  tap(document.querySelector(".trow")); await sleep(20);
  check("the folder view lists its notes, pinned first",
    document.getElementById("crumb").textContent.includes("dev")
    && rowsText()[0].includes("pinned helper") && rowsText()[1].includes("note A"));
  tap([...document.querySelectorAll(".nrow")].find(r => r.textContent.includes("note A"))); await sleep(20);
  check("the note view renders the markdown", !!document.querySelector(".ndoc h2")
    && document.querySelectorAll(".note-body input[data-task]").length === 2
    && document.querySelector(".taskprog").textContent === "1/2");

  // ---- tap a task: it flips and saves ----
  tap(document.querySelector('.note-body input[data-task="0"]')); await sleep(60);
  check("tapping a task flips it and puts", calls.includes("PUT /api/notes/5")
    && data.notes[0].body.includes("[x] task open")
    && document.querySelector(".taskprog").textContent === "2/2");

  // ---- swipe right goes back ----
  check("the url carries the place the system back walks",
    window.location.search.includes("t=dev") && window.location.search.includes("n=5"));
  window.history.pushState(null, "", "/mobile?t=dev&n=8");   // pretend the system landed on a deep link
  window.dispatchEvent(new window.Event("popstate"));
  await sleep(20);
  check("popstate renders the url state",
    document.querySelector(".ndoc h2") && document.querySelector(".ndoc h2").textContent === "pinned helper");
  await goBack(); await goBack();
  check("the built-in back leaves the note", document.getElementById("crumb").textContent.includes("dev"));
  await goBack();
  check("the built-in back leaves the folder", document.querySelectorAll(".trow").length === 3);

  // ---- long-press a note: the sheet ----
  tap(rowsText() && document.querySelector(".trow")); await sleep(20);   // into dev again
  const rowA = [...document.querySelectorAll(".nrow")].find(r => r.textContent.includes("note A"));
  await hold(rowA);
  check("hold on a note opens the sheet", !document.getElementById("sheet").hidden
    && sheetRows().includes("edit") && sheetRows().includes("delete"));
  tap(document.querySelector("#sheet .srow[data-x]")); await sleep(20);
  check("cancel closes the sheet", document.getElementById("sheet").hidden);

  // ---- pin through the sheet ----
  await hold(rowA);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "pin")); await sleep(60);
  check("sheet pin pins the note", calls.includes("POST /api/notes/5/pin") && data.notes[0].pinned === 1);

  // ---- delete: soft, into #deleted ----
  await hold(rowA);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "delete")); await sleep(60);
  check("sheet delete soft-deletes into #deleted", !!data.notes[0].deleted_at
    && document.getElementById("sheet").hidden === true
    && rowsText().some(t => t.includes("pinned helper")));
  await goBack();
  check("#deleted appears in the folders", rowsText().some(t => t.includes("deleted")));

  // ---- restore, then purge ----
  tap([...document.querySelectorAll(".trow")].find(r => r.textContent.includes("deleted"))); await sleep(20);
  const delRow = [...document.querySelectorAll(".nrow")].find(r => r.textContent.includes("note A"));
  check("the trashed note shows its countdown", delRow && delRow.textContent.includes("purge at 30d"));
  await hold(delRow);
  check("a trashed note offers restore and purge", sheetRows().includes("restore") && sheetRows().includes("purge"));
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "restore")); await sleep(60);
  check("restore brings it back", data.notes[0].deleted_at === null);
  // restore worked — trash it again from the live folder, then purge for real
  await goBack();
  tap([...document.querySelectorAll(".trow")].find(r => r.textContent.includes("dev"))); await sleep(20);
  const rowA2 = [...document.querySelectorAll(".nrow")].find(r => r.textContent.includes("note A"));
  await hold(rowA2);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "delete")); await sleep(60);
  await goBack();
  tap([...document.querySelectorAll(".trow")].find(r => r.textContent.includes("deleted"))); await sleep(20);
  const delRow2 = [...document.querySelectorAll(".nrow")].find(r => r.textContent.includes("note A"));
  await hold(delRow2);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "purge")); await sleep(60);
  check("purge is final", !data.notes.some(n => n.id === 5));
  await goBack();

  // ---- the fab creates a note inside the folder ----
  tap([...document.querySelectorAll(".trow")].find(r => r.textContent.includes("dev"))); await sleep(20);
  const puts = calls.filter(c => c === "POST /api/notes").length;
  tap(document.getElementById("fab")); await sleep(20);
  check("the fab opens the editor with the folder prefilled", document.getElementById("e-tags").value === "dev");
  setVal("e-title", "fresh note"); setVal("e-body", "# fresh\n- [ ] new task");
  tap(document.getElementById("save")); await sleep(60);
  check("saving creates the note and returns to the folder",
    calls.filter(c => c === "POST /api/notes").length === puts + 1
    && rowsText().some(t => t.includes("fresh note")));

  // ---- the fab on folders creates a tag ----
  await goBack();
  const tagPosts = calls.filter(c => c === "POST /api/tags").length;
  tap(document.getElementById("fab")); await sleep(20);
  setVal("f-name", "trips");
  tap(document.getElementById("save")); await sleep(60);
  check("a new folder appears", calls.filter(c => c === "POST /api/tags").length === tagPosts + 1
    && rowsText().some(t => t.includes("trips")));

  // ---- rename and delete folders through the sheet ----
  const devRow = [...document.querySelectorAll(".trow")].find(r => r.textContent.includes("dev"));
  await hold(devRow);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "edit")); await sleep(20);
  check("folder edit is the rename form", document.getElementById("f-name").value === "dev");
  setVal("f-name", "dev-renamed");
  tap(document.getElementById("save")); await sleep(60);
  check("rename follows into the notes", calls.includes("PUT /api/tags/dev")
    && data.notes.find(n => n.id === 8).tags.includes("dev-renamed")
    && rowsText().some(t => t.includes("dev-renamed")));
  const workRow = [...document.querySelectorAll(".trow")].find(r => r.textContent.includes("work"));
  await hold(workRow);
  tap([...document.querySelectorAll("#sheet .srow")].find(r => r.textContent.trim() === "delete")); await sleep(60);
  check("folder delete strips the tag from notes", calls.includes("DELETE /api/tags/work")
    && !data.notes.find(n => n.id === 8).tags.includes("work")
    && !rowsText().some(t => t.includes("work")));

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("MOBILETEST ERROR", e); process.exit(1); });
