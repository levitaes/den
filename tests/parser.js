// parser.js — golden tests for md(): every construct the parser supports, checked
// as plain strings. no jsdom, no server — the click wiring skips itself when
// there is no document, so bun evaluates the parser alone.
const fs = require("fs");
const { join } = require("path");

const PUB = fs.existsSync(join(__dirname, "../app/public")) ? join(__dirname, "../app/public") : __dirname;
globalThis.window = globalThis;   // the parser assigns window.md; bun has no window of its own
(0, eval)(fs.readFileSync(join(PUB, "markdownParser.js"), "utf8"));
const md = globalThis.md;

let pass = 0, fail = 0;
const eq = (label, got, want) => {
  const ok = got === want;
  console.log((ok ? "PASS  " : "FAIL  ") + label);
  if (!ok) { console.log("      got:  " + JSON.stringify(got)); console.log("      want: " + JSON.stringify(want)); }
  ok ? pass++ : fail++;
};
const has = (label, html, needle) => {
  const ok = html.includes(needle);
  console.log((ok ? "PASS  " : "FAIL  ") + label);
  if (!ok) console.log("      missing: " + JSON.stringify(needle));
  ok ? pass++ : fail++;
};

const R = (s) => md(s, false);   // body rendering without the toc

// ---- paragraphs and escaping ----
eq("plain text passes through with a trailing newline", R("hello"), "hello\n");
eq("html in text is escaped", R("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;\n");
eq("blank lines stay as bare newlines", R("a\n\nb"), "a\n\nb\n");

// ---- inline ----
eq("bold", R("**a**"), "<strong>a</strong>\n");
eq("italic", R("*a*"), "<em>a</em>\n");
eq("bold+italic", R("***a***"), "<strong><em>a</em></strong>\n");
eq("strike renders as del (the old parser rendered it as code)", R("~~a~~"), "<del>a</del>\n");
eq("mark", R("==a=="), "<mark>a</mark>\n");
eq("code span protects markup", R("`**a**`"), "<code>**a**</code>\n");
eq("code spans pair equal tick runs", R("``a` b``"), "<code>a` b</code>\n");
eq("inline nesting: em inside strong", R("**a *b* c**"), "<strong>a <em>b</em> c</strong>\n");
eq("named link", R("[label](https://x.com/a)"), "<a href=\"https://x.com/a\">label</a>\n");
eq("javascript urls never become links", R("[x](javascript:alert(1))"), "[x](javascript:alert(1))\n");
eq("bare url linkifies", R("see https://x.com now"), "see <a href=\"https://x.com\">https://x.com</a> now\n");
eq("trailing punctuation peels off the url", R("https://x.com."), "<a href=\"https://x.com\">https://x.com</a>.\n");
eq("www urls gain the scheme", R("www.x.com"), "<a href=\"https://www.x.com\">www.x.com</a>\n");
eq("underscores stay literal (urls with _ survive)", R("a_b_c"), "a_b_c\n");
eq("image", R("![alt](https://x.com/y.png)"), "<img src=\"https://x.com/y.png\" alt=\"alt\">\n");
eq("relative image urls stay literal", R("![alt](/y.png)"), "![alt](/y.png)\n");

// ---- blocks: fences, hr, quotes ----
eq("fenced code escapes content", R("```\n<b>&\n```"), "<pre><code>&lt;b&gt;&amp;</code></pre>");
eq("tilde fences work too", R("~~~\nx\n~~~"), "<pre><code>x</code></pre>");
eq("a fence only closes on its own character", R("```\nx\n~~~\n```"), "<pre><code>x\n~~~</code></pre>");
eq("hr variants", R("---\n***\n___"), "<hr><hr><hr>");
eq("quote lines group into one blockquote", R("> a\n> b"), "<blockquote>a\nb\n</blockquote>");

// ---- lists ----
eq("bullets", R("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
eq("star and plus bullets share one list", R("* a\n+ b"), "<ul><li>a</li><li>b</li></ul>");
eq("ordered items", R("1. a\n1) b"), "<ol><li>a</li><li>b</li></ol>");
eq("nesting by indent", R("- a\n  - b"), "<ul><li>a<ul><li>b</li></ul></li></ul>");
eq("bullet to ordered switch at the same level", R("- a\n1. b"), "<ul><li>a</li></ul><ol><li>b</li></ol>");
eq("a lone --- after text is an hr, not a setext trick", R("a | b\n---"), "a | b\n<hr>");

// ---- tasks ----
eq("tasks with their tally", R("- [ ] a\n- [x] b"),
  "<ul><li class=\"task\"><input type=\"checkbox\" data-task=\"0\"> a</li>" +
  "<li class=\"task\"><input type=\"checkbox\" data-task=\"1\" checked> b</li></ul>" +
  "<span class=\"taskprog\">1/2</span>\n");

// ---- tables ----
eq("table with alignment and body", R("| a | b |\n| --- | ---: |\n| 1 | 2 |"),
  "<table><thead><tr><th>a</th><th align=\"right\">b</th></tr></thead>" +
  "<tbody><tr><td>1</td><td align=\"right\">2</td></tr></tbody></table>");
eq("table without body rows", R("| a |\n| --- |"), "<table><thead><tr><th>a</th></tr></thead></table>");
eq("escaped pipes stay inside the cell", R("| a \\| b |\n| --- |"), "<table><thead><tr><th>a | b</th></tr></thead></table>");
eq("table cells carry inline formatting", R("| **x** |\n| --- |"), "<table><thead><tr><th><strong>x</strong></th></tr></thead></table>");
eq("a pipe line without a delimiter row stays text", R("a | b\nstill text"), "a | b\nstill text\n");

// ---- toc ----
eq("toc on by default", md("# a"), "<div class=\"toc\"><a data-toc=\"mdh-0\" class=\"t1\">a</a></div><h1 id=\"mdh-0\">a</h1>");
eq("toc off with showToc false, ids stay", md("# a", false), "<h1 id=\"mdh-0\">a</h1>");
eq("toc entries are escaped, not inlined", md("# <b>x</b>"),
  "<div class=\"toc\"><a data-toc=\"mdh-0\" class=\"t1\">&lt;b&gt;x&lt;/b&gt;</a></div><h1 id=\"mdh-0\">&lt;b&gt;x&lt;/b&gt;</h1>");
eq("no headings means no toc", md("plain"), "plain\n");
eq("toc levels follow the heading level", md("## s"), "<div class=\"toc\"><a data-toc=\"mdh-0\" class=\"t2\">s</a></div><h2 id=\"mdh-0\">s</h2>");

// ---- the full note A contract (the body the repro suite drives through the app) ----
const NOTE_A = "# note A\n# Title\n## Section\n- bullet with https://x.com\n- [ ] task open\n- [x] task done\nafter [Obsidian Help](https://help.obsidian.md)";
const html = md(NOTE_A);
has("note A gets its toc first with the restated title", html, "<div class=\"toc\"><a data-toc=\"mdh-0\" class=\"t1\">note A</a>");
has("note A tallies its tasks", html, "<span class=\"taskprog\">1/2</span>");
has("note A linkifies the named link", html, "<a href=\"https://help.obsidian.md\">Obsidian Help</a>");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
