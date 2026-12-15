# den

**den** is a vim flavored personal dashboard. Quicklinks, notes with tag folders, a reading list with auto archive and a !bang search in one bun process. 

Everything can be edited or deleted on the fly with shortcuts.

---

## Tabs

| Tabs | Description |
| --- | --- |
| links | quick access to sites |
| tags | tag folders are note groups |
| notes | markdown with images, tasks, auto toc |
| reading | reading list, auto-archive after 30 days |
| archive | graveyard for old urls |
| bookmarks | everything else |

---

## Keys

h/l switch tabs,j/k moves selection, enter opens, esc backs out one level (note -> tag -> list), 
g/G jump, / filters, : opens commands (`:theme`, `:stats`, `:version`, `:help`, `:logout`), 
f pins an item in place, a adds, e edits, w writes (inside a note), x deletes (notes go to a #deleted folder for 30 days).

---

## Writer

press w inside a note: a side by side markdown editor with live preview. toolbar for undo/redo, bold, italic, headings, strike, lists, tasks, quotes, code, tables and links. enter continues a list, tab nests it, cmd+s saves. reader, export, print and save sit on the right. esc asks whether to exit without saving.

---

## !bangs

set `https://your-domain/?q=%s` as the browser search engine. `!lb knives out` searches a query on a given site, Letterboxd in this case. Unknown bangs and plain queries fall through to duckduckgo, which passes its own native !bangs along. `!bangs` lists existing bangs.

---

## Self hosting

You need docker with compose and a domain pointed at the box. traefik is the reverse proxy here, swap it if you use something else.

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

`docker compose up -d`. the site listens on :3000 inside the container. 
Uploads land in /data/uploads, the db in /data/dashboard.db

---

## Login

config.json holds usernames plus scrypt hashes of the passwords:

    bun app/genhash.js yourpassword

paste the printed { salt, hash } under your username. 
Every user in the file is its own account.Sessions last session_days (default 90).

---

## config.json

| key | what it is |
| --- | --- |
| users | username -> { salt, hash }, from genhash.js |
| session_days | how long a login lasts, default 90 |
| seed_new_users | seed a fresh user with links from a csv at /seed/internet-entries.csv |
| bangConfig | !bang shortcuts for the search |


---

## .env vars

| var | default | what it is |
| --- | --- | --- |
| APP_DIR | /app | where server.js finds config.json and public/ |
| DB_PATH | /data/dashboard.db | the sqlite file |
| UPLOADS_DIR | /data/uploads | note images |
| PORT | 3000 | listen port |
