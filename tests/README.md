# den tests

Four suites, all run from this directory:

    bun install          # once per machine (jsdom)
    bun repro.js         # 101-check client suite: jsdom SPA, mocked api
    bun servertest.js    # 47-check server suite: spawns the real bun server on a temp db
    bun parser.js         # 44-check golden parser suite: plain strings, no DOM
    bun mobiletest.js     # 29-check phone den suite: jsdom, taps holds back

repro.js finds the app files in ../app/public (repo layout) or beside itself
(flat copy). servertest.js needs bun on PATH. parser.js needs nothing at all.
mobiletest.js finds the phone app in ../mobile (repo layout) or beside itself.
