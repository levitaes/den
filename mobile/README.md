# den mobile

the phone side of den: notes only, touch only. its own folder and project inside
the den-website repo — zero code shared with the desktop app, same visual language.

den serves it at levitaes.net/mobile (compose mounts this folder into the den
container at /mobile), and the desktop boot redirects touch devices here. the only
bridge is the api: same cookie, same data, same db.

tap to open, long-press for actions. back is the built-in system swipe or the ‹ in the bar; the url mirrors where you are, so links land in place. markdownParser.js
here is a vendored copy of the desktop parser.
