# den — context briefing for the next agent

## What this is
`den` is the user's personal dashboard site (their word: "a vim flavored personal dashboard") — links, tag folders, markdown notes, reading list, bang search — one bun process, vanilla JS, no build step, no dependencies. Repo: `/opt/docker/den-website`, git remote `git@github.com:levitaes/den.git` (private, SSH key on the server works for push/pull). This session added: a rewritten markdown parser, a `w` writer mode (StackEdit-style side-by-side editor), and a complete mobile den (`/mobile`).

## Ground rules — read before doing anything
1. **All server work happens on `ssh levitaes-site`.** Nothing local, ever (the only exception: files the user explicitly asks for locally, like the mockup in `~/Downloads`).
2. **NEVER commit. NEVER author commit messages.** The user commits everything themselves ("i want to decide commit messages myself"). You write code + tests, leave the tree dirty, tell them what changed.
3. **Execute instructions literally.** The user got furious when "separate folder, served at /mobile" was inflated into a new docker container/image ("i NEVER wanted a NEW IMAGE"). When in doubt, do the smallest reading of their words.
4. Git identity is repo-local: `levitaes <levitaes@users.noreply.github.com>`.
5. User style: terse, profane when frustrated, expects the thing done exactly as specced, then verified live.

## Environment
- Host `levitaes-site` has **no node/bun on PATH** — run everything through the container: `docker exec den-website bun ...`
- Container `den-website` (oven/bun:1) from `/opt/docker/compose.yml`. Mounts: `./den-website/app:/app:ro`, `./den-website/data:/data`, seed csv, and **`./den-website/mobile:/mobile:ro`** (the mobile project — served by den itself, NOT its own container).
- Traefik on the host proxies `levitaes.net` / `www` → router `den`. Sibling projects (pokemon/desktop/cli/train-ticket/dumb websites) each own a subdomain — do not touch them.
- **Static/public file changes go live instantly** (served per-request via `Bun.file`, `Cache-Control: no-cache`). **`app/server.js` changes need `docker restart den-website`** (seconds of downtime, fine).
- Smoke pattern after any change: `https://levitaes.net/` → 200, `/api/data` → 401, `/mobile` → 200, any junk path → 404 with the styled "this den does not exist" page.

## Writing files over ssh (learned the hard way)
Heredocs inside a single-quoted ssh command **break on apostrophes and backticks** in the content. For big files, pipe through stdin instead — immune to everything:

```
ssh levitaes-site "cat > /opt/docker/den-website/<path>" <<"EOF"
...file content, any characters...
EOF
```

For small edits use python patches with `assert s.count(old) == 1` anchors (then you know immediately when an anchor drifts).

## Test suites (four, all green, run before declaring anything done)
From `tests/`, staged in the container:

```
docker exec den-website rm -rf /tmp/r && docker exec den-website mkdir -p /tmp/r
docker exec den-website ln -sfn /app /tmp/r/app && docker exec den-website ln -sfn /mobile /tmp/r/mobile
docker cp /opt/docker/den-website/tests den-website:/tmp/r/
docker exec -w /tmp/r/tests den-website bun install        # jsdom, once
docker exec -w /tmp/r den-website bun tests/<suite>.js
docker exec den-website rm -rf /tmp/r                      # always clean up after
```

- `repro.js` — **101 checks** — desktop client suite (jsdom SPA, mocked api)
- `servertest.js` — **47** — real server on a temp db
- `parser.js` — **44** — golden parser tests, plain strings, no DOM
- `mobiletest.js` — **29** — mobile den suite (jsdom, taps/holds/`history.back()`); resolves `../mobile` via the `/tmp/r/mobile` symlink → the container's `/mobile` mount

`tests/README.md` documents them. Note: jsdom suites **eval files directly**, so they never exercise URL resolution — any new asset paths need a static check in the suite (there is one for the `/mobile/` asset prefix; it exists because that exact bug shipped once).

## Desktop den (`app/public/`)
- Files: `core.js` (state, api, items), `render.js`, `commands.js` (:prompt, themes, setView), `forms.js` (a/e form), `keys.js` (key dispatch via `PHASES`), `writer.js` (the w mode), `boot.js` (gestures, login, **touch-device redirect to /mobile**), `history.js` (24h server-backed undo), `markdownParser.js`.
- **`markdownParser.js` was fully rewritten this session**: block state machine + single-pass inline scanner; GFM tables, ordered lists, `+` bullets, images, `~~strike~~` → `<del>`; escape-first, no raw HTML, http(s)-only links. Its contract is pinned by tests: `md(body, showToc)`, `mdh-N` heading ids, `a[data-toc]`, `input[data-task]` + `taskprog`, bare-URL linkify. Touch it only with `tests/parser.js` green.
- **Writer mode** (`w` inside a note): overlay, toolbar left (`↺ ↻ ## **A** *A* ~~A~~ • 1. [x] quote code block table link` — note: the `code` button is inline backticks, `block` is the fenced one, `[x]` inserts an UNchecked task), reader/export/print/save right (reader toggle persisted in localStorage). Buffer-local undo/redo (cmd+z inside writer ≠ server undo), Enter continues lists/quotes (empty item exits), Tab/Shift-Tab nests, heading cycles `##→#→none`, wrap-toggle bold/italic/strike/code. **Esc on dirty buffer: "exit without saving? [y/n]"** in orange (y exits WITHOUT saving, n stays); **cmd+s saves and stays**. beforeunload warns while dirty; browser Back re-pushes + prompts.
- `boot.js` redirects touch devices (`(pointer: coarse)` or `maxTouchPoints > 1`) to `/mobile`.
- `server.js`: the one styled site-wide 404 ("this den does not exist") + the `/mobile` route serving the mounted folder (path-traversal guarded, `/mobile/` trailing slash included).
- The README is **user-written** in their voice — only add to it sparingly, matching their style.

## Mobile den (`mobile/` — a separate project inside the same repo/git)
Zero code relations with the desktop; the only bridge is the API (same cookie, same sqlite db via den's `/api/*`). `markdownParser.js` in `mobile/` is a **vendored copy**. Served at `levitaes.net/mobile` by den from the `/mobile` mount.
- Views: **tags is the default** (folders from note tags, pinned first with `*`, `#untagged`/`#deleted` at bottom), folder → notes (pinned first, preview lines, dates), note (same markdown, tap tasks → flip + PUT), editor (title/tags/body), folder form (new/rename tag).
- Gestures: **tap to open; long-press (550ms, movement cancels, post-hold click swallowed) → bottom action sheet** (live notes: edit/pin/delete; trashed: restore/purge; tags: edit(rename)/pin/delete — delete strips the tag from notes, rename follows into them, all server-side semantics).
- **Back is the BUILT-IN system swipe — there is NO custom swipe code and there must never be one again.** Taps `pushState` URLs (`/mobile?t=folder&n=note`), `‹` buttons call `history.back()`, `popstate` renders from the URL, deep links land in place. Action side-effects use `replaceState` to keep the stack clean. (The custom-swipe saga: first it conflicted with scrolling/selection, then an "edge swipe" version still wasn't what the user meant — the resolution was: use the platform, like the desktop does.)
- Style: bottom bar says `hold for actions` **only** in tags/folder views (silent elsewhere); crumb `‹` and top-right `edit`/`save`/`create` are one CSS rule — both orange, same size; FAB `+` is `position: fixed; right: 16px; bottom: 20px` (offset is provisional — user said "for a test"); login card on 401 (wrong credentials show an error — there was a silent-failure bug, fixed).
- Assets in `mobile/index.html` MUST carry the `/mobile/` prefix (the doc URL has no trailing slash) — pinned by a suite check.
- Mockup (design reference, user approved): `/Users/eric/Downloads/den-mobile-mockup.html`.

## Known open / parked items
- Desktop parked: from-url image fetch (unbounded buffer/SSRF), malformed tag URL → 500, filter lost on Back/reload, tab highlight on deep-linked note, dormant `seed_new_users` reseed quirk, no CSP.
- Writer: print theme selection ("later" per user).
- Mobile, known and unaddressed: note code blocks can't pan horizontally on touch (`touch-action: pan-y`); system back during editing discards unsaved text (no guard); no logout on mobile (desktop `:logout` clears the shared cookie for the whole browser).
- `/opt/docker/dumb-website` (separate app) bind-mounts `../den-website/data:/dashboard` — its compose/README were updated to the `den-website` path; leave in sync if paths change again.

## Uncommitted state (user commits; do not touch git)
Modified: `README.md` (writer section + `w` key line), `app/public/boot.js` (touch redirect), `app/server.js` (/mobile route + site 404), `tests/README.md`, `tests/repro.js`. Untracked: `mobile/`, `tests/mobiletest.js`, `tests/parser.js`. Everything else from this session (writer, parser, rename work) the user already committed and pushed — history was scrubbed/squashed earlier per their instructions; never try to "fix" git history.
