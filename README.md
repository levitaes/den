# den

**den** is my personal dashboard: links, tag folders, notes, a reading list and a bang search in one bun process. sqlite on disk, no build step, no node_modules.

I run it as my browser start page on desktop and phone. It is keyboard driven (vim flavored), but every action also has a tap or a click — no hidden state, no menus.

## views

| view | what it is |
| --- | --- |
| links | the shortlist: favorite links, alphabetical |
| bookmarks | everything else |
| tags | folders built from link and note tags; pins float to the top |
| notes | markdown with images, tasks, a per-note toc, 24h undo |
| reading | urls with fetched titles, auto-archive after 30 days |
| archive | where reading goes to retire |

## keys

j/k move, enter opens, esc backs out one level (note -> folder -> list), g/G jump, / filters, : opens commands (`:theme`, `:stats`, `:version`, `:help`, `:logout`), f pins an item in place, a adds, e edits, x deletes — notes go to a #deleted folder for 30 days and u restores them. cmd+z undoes note edits for 24h, across reloads too. touch: hold a row to edit it, hold a tab to add for that view.

## self hosting

docker with compose. traefik is my reverse proxy — swap the labels for whatever you use.

1. clone this repo
2. `cp app/config.json.example app/config.json` and put your login in (next section)
3. create a compose.yml:

```yml
services:
  den:
    image: oven/bun:1
    restart: unless-stopped
    working_dir: /app
    command: bun run /app/server.js
    volumes:
      - ./app:/app:ro
      - ./data:/data
    environment:
      - DB_PATH=/data/dashboard.db
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.den.rule=Host(`den.example.com`)"
      - "traefik.http.routers.den.entrypoints=websecure"
      - "traefik.http.routers.den.tls.certresolver=letsencrypt"
      - "traefik.http.services.den.loadbalancer.server.port=3000"
```

`docker compose up -d`. the site listens on :3000 inside the container. uploads land in /data/uploads, the db in /data/dashboard.db — back up that volume and you have everything.

## login

config.json holds usernames plus scrypt hashes of the passwords:

    bun app/genhash.js yourpassword

paste the printed { salt, hash } under your username. every user in the file is its own account — all rows are scoped to the logged-in user. sessions last session_days (default 90), the cookie is HttpOnly, Secure, SameSite=Lax, and 10 failed logins lock an account for 5 minutes.

## config.json

| key | what it is |
| --- | --- |
| users | username -> { salt, hash }, from genhash.js |
| session_days | how long a login lasts, default 90 |
| seed_new_users | seed a fresh user with links from a csv at /seed/internet-entries.csv |
| bangConfig | !bang shortcuts for the search |

one caveat: seed_new_users treats "has zero links" as "new". if you switch it on and later delete every link, the seed returns on the next request. off means off.

## env vars

| var | default | what it is |
| --- | --- | --- |
| APP_DIR | /app | where server.js finds config.json and public/ |
| DB_PATH | /data/dashboard.db | the sqlite file |
| UPLOADS_DIR | /data/uploads | note images |
| PORT | 3000 | listen port |

## the bang search

set `https://your-domain/?q=%s` as the browser search engine. `!g rust books` and `rust books !g` go to the bang, unknown bangs and plain queries fall through to duckduckgo, which passes its own native !bangs along. `!bangs` lists what is configured and /opensearch.xml handles autodiscovery. bangs are read per request — edit config.json, no restart needed.

## tests

    cd tests && bun install          # jsdom, once
    cd .. && bun tests/repro.js     # 68 checks — jsdom client suite, mocked api
    bun tests/servertest.js         # 47 checks — the real server on a temp db
