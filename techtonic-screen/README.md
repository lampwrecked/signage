# Techtonic test screen

Separate Vercel project (root directory `techtonic-screen/`) so the live
signage screens are untouched. Same SIGNAL player; its playlist holds one
untargeted html item, so any `?screen=` value shows Techtonic full-screen.

- `techtonic/techtonic-exhibiting.html` + `techtonic/sw.js`: EV3 bake 2026-12-09 46f2937a.
  On a new bake, replace both and bump `?v=` in playlist.json.
- Debug overlay: change the playlist src to `...?v=...&debug`.
- Needs WebGL2 and reaches https://techtonic.ev3.art/api/state every 30 s.
