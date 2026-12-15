# den tests

Two suites, both run from this directory:

    bun install          # once per machine (jsdom)
    bun repro.js         # 68-check client suite: jsdom SPA, mocked api
    bun servertest.js    # 47-check server suite: spawns the real bun server on a temp db

repro.js finds the app files in ../app/public (repo layout) or beside itself
(flat copy). servertest.js needs bun on PATH.
