// commands.js — the : prompt, command history, themes, setView.
const cmdHist = (() => { try { return JSON.parse(localStorage.getItem("cmdhist") || "[]"); } catch { return []; } })();
let histPos = 0;

function openPrompt(mode) {
  state.prompt = { mode };
  histPos = cmdHist.length;   // start below history: ↑ recalls the last command
  $("pchar").textContent = mode === "search" ? "/" : ":";
  const inp = $("pinput");
  inp.value = mode === "search" ? state.filter : "";
  render();
  inp.focus();
}

function closePrompt(commit) {
  const inp = $("pinput"), mode = state.prompt.mode;
  if (commit) {
    if (mode === "search") {
      state.filter = inp.value.trim();
      const ms = matchIdx(items(state.view));
      state.idx = ms.length ? ms[0] : 0;
      flash(state.filter ? (ms.length ? `${ms.length} match(es) — n/N to jump` : "no matches") : "filter cleared");
    } else {
      const c = inp.value.trim();
      if (c && cmdHist[cmdHist.length - 1] !== c) {   // consecutive duplicates aren't re-stored
        cmdHist.push(c);
        if (cmdHist.length > 50) cmdHist.shift();
        try { localStorage.setItem("cmdhist", JSON.stringify(cmdHist)); } catch {}
      }
      runCmd(c);
    }
  }
  state.prompt = null;
  render();
}

// ---- themes: listed in :help, applied with :theme <name>, persisted in localStorage ----
const THEMES = {
  default: { bg: "#000000", fg: "#e8e8e8", dim: "#6b6b6b", accent: "#af5f00", line: "#1c1c1c", code: "#111111", seldim: "#555555" },   // the original OLED look
  nier:    { bg: "#dcd8c0", fg: "#454138", dim: "#8a8471", accent: "#7d3529", line: "#c3bdab", code: "#ccc7b1", seldim: "#a29c87" },
  nord:    { bg: "#2e3440", fg: "#d8dee9", dim: "#616e88", accent: "#88c0d0", line: "#3b4252", code: "#333b47", seldim: "#4c566a" },
  gruvbox: { bg: "#282828", fg: "#d5cfb9", dim: "#928374", accent: "#fe8019", line: "#3c3836", code: "#32302e", seldim: "#555555",
    // the expanded gruvbox: per-level headings, its own bold, a real highlight background.
    // every other theme derives these from accent/fg and keeps its old look.
    h1: "#d15f11", h2: "#d49b24", h3: "#96932a", h4: "#74a277", h5: "#498585", h6: "#aa6782",
    bold: "#fff8d9", hlBg: "#b67615", hlFg: "#282828" },
  alon:    { bg: "#f3b6b1", fg: "#503931", dim: "#7c674a", accent: "#c84b6d", line: "#ecc5bd", code: "#f5d2cb", seldim: "#d9a9a3" },
};

function applyTheme(name) {
  const t = THEMES[name];
  if (!t) return;
  const r = document.documentElement.style;
  r.setProperty("--bg", t.bg);
  r.setProperty("--fg", t.fg);
  r.setProperty("--sel-bg", t.fg);   // selection inverts: fg background...
  r.setProperty("--sel-fg", t.bg);   // ...bg text
  r.setProperty("--dim", t.dim);
  r.setProperty("--accent", t.accent);
  r.setProperty("--line", t.line);
  r.setProperty("--code-bg", t.code);
  r.setProperty("--sel-dim", t.seldim);   // url/desc on the selected row, readable on the inverted bar
  // gruvbox expansion: per-level headings, distinct bold, highlight background. themes
  // without these keys derive them — accent headings, fg bold, accent-text highlight on
  // no background — which is exactly how they have always looked.
  for (let i = 1; i <= 6; i++) r.setProperty("--h" + i, t["h" + i] || t.accent);
  r.setProperty("--bold", t.bold || t.fg);
  r.setProperty("--hl-bg", t.hlBg || "transparent");
  r.setProperty("--hl-fg", t.hlFg || t.accent);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute("content", t.bg);   // browser chrome follows the theme
  try { localStorage.setItem("theme", name); } catch {}
}

function runCmd(c) {
  const [cmd, ...rest] = c.toLowerCase().split(/\s+/);
  const arg = rest.join(" ");
  if (cmd === "theme" && THEMES[arg]) {
    applyTheme(arg);
    flash("theme: " + arg);
  } else if (cmd === "theme") {
    flash("no such theme: " + arg);
  } else if (cmd === "stats") {
    // one-shot snapshot in the message bar; the next input re-renders and clears it
    $("s-msg").textContent = "loading stats…";
    api("/api/stats").then(s => {
      const fmt = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + "G" : Math.round(b / 1e6) + "MB";
      $("s-msg").textContent = `cpu ${s.cpu}% | ram ${fmt(s.memUsed)}/${fmt(s.memTotal)} | disk ${fmt(s.diskUsed)}/${fmt(s.diskTotal)}`;
    });
  } else if (cmd === "table") {
    // global toggle for the table of contents (on by default; notes with any heading get one)
    const off = (() => { try { return localStorage.getItem("table") === "off"; } catch { return false; } })();
    try { localStorage.setItem("table", off ? "on" : "off"); } catch {}
    flash("table: " + (off ? "on" : "off"));
  } else if (cmd === "logout") {
    api("/api/logout", { method: "POST" }).then(() => location.reload());
  } else if (cmd === "help") {
    // same persistence as :stats — written after the surrounding renders, stays until the next input
    Promise.resolve().then(() => { $("s-msg").textContent = ":theme " + Object.keys(THEMES).join("|") + "  :stats  :table  :help  :logout   (touch: hold row=edit, hold tab=add)"; });
  } else if (cmd) flash("unknown command: " + cmd);
  render();
}

function setView(v) {
  state.view = v; state.idx = 0; state.note = null; state.tag = null; state.stack = [];
  history.replaceState(null, "", stateToUrl());
}
