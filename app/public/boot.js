// boot.js — gestures, listeners, login, theme restore, initial load.
// touch long-press, no new elements: hold a row (~550ms) to edit it, hold a view tab to
// add for that view. touch-only (pointerType), cancelled by movement so scrolling is never
// hijacked; the tap that follows a completed hold is suppressed so only one action fires.

// a touch device belongs in the phone den: /mobile serves the separate mobile
// project. a coarse pointer covers phones and tablets; maxTouchPoints catches
// the ipads whose user agent pretends to be a mac.
if ((typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) || (navigator.maxTouchPoints || 0) > 1)
  location.replace("/mobile");

let holdTimer = null, holdEl = null, holdFired = false;
const holdClear = () => { if (holdTimer) clearTimeout(holdTimer); holdTimer = null; holdEl = null; };
document.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch" || !e.target.closest) return;
  const el = e.target.closest(".row") || e.target.closest("#views span[data-v]");
  if (!el) return;
  holdFired = false;
  holdEl = el;
  const x0 = e.clientX, y0 = e.clientY;
  holdTimer = setTimeout(() => {
    holdTimer = null;
    holdFired = true;
    if (holdEl.dataset.v !== undefined) {   // a view tab: add for that view
      setView(holdEl.dataset.v);
      openForm(null);
    } else {                                // a row: edit that item (tag rows open the rename form)
      const it = items(state.view)[+holdEl.dataset.i];
      if (it) openForm(it);
    }
    holdEl = null;
  }, 550);
  const move = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) holdClear(); };
  const up = () => {
    holdClear();
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", up);
  };
  document.addEventListener("pointermove", move, { passive: true });
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
});
// the click that follows a completed hold must not also open the row/tab: swallow it
document.addEventListener("click", (e) => {
  if (!holdFired) return;
  holdFired = false;
  e.preventDefault();
  e.stopPropagation();
}, true);
// iOS fires contextmenu mid-hold: suppress while the gesture is active
document.addEventListener("contextmenu", (e) => { if (holdTimer || holdFired) e.preventDefault(); });

// clicking a status-bar hint presses its key (same code path as the keyboard)
for (const id of ["s-right", "s-msg"]) $(id).addEventListener("click", (e) => {
  const s = e.target.closest("span[data-key]");
  if (!s) return;
  e.preventDefault();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: s.dataset.key, bubbles: true, cancelable: true }));
});

$("loginform").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("l-err").textContent = "";
  try {
    const r = await api("/api/login", { method: "POST", body: { username: $("l-user").value.trim(), password: $("l-pass").value } });
    if (r.ok) { $("login").hidden = true; $("app").hidden = false; await reload(); }
  } catch { $("l-err").textContent = "invalid credentials"; }
});

// restore theme
try {
  const t = localStorage.getItem("theme");
  if (t && THEMES[t]) applyTheme(t);   // stale names from old versions quietly fall back to default
} catch {}

// boot: if a session cookie exists we land straight in the app
window.addEventListener("popstate", applyUrl);   // browser back/forward renders the url's state

api("/api/data").then((d) => {
  state.data = d;
  $("login").hidden = true;
  $("app").hidden = false;
  applyUrl();   // deep links (?v=…&t=…&n=…) land in the exact place; otherwise the default view
}).catch(() => showLogin());

function showLogin() {
  $("login").hidden = false;
  $("app").hidden = true;
  $("l-user").focus();
}
