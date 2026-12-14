# levitaes tests

Two suites, both run from this directory:

    npm install          # once per machine (jsdom)
    node repro.js        # 89-check client suite: jsdom SPA, mocked api
    node servertest.js   # 42-check server suite: spawns the real bun server on a temp db

repro.js needs the app files; it finds them in ../app/public (repo layout) or
in the current directory (flat working copy). servertest.js needs bun on PATH.
