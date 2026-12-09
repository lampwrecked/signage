# SIGNAL — Cycol Gallery Signage

Offline-resilient signage player. Drop all files into the repo root.

## Files

| File | Notes |
|---|---|
| `index.html` | patched — registers the service worker, triggers pre-caching |
| `sw.js` | the service worker — **v2** |
| `vercel.json` | `/r2/` proxy rewrite (merge `rewrites` if you already have one) |
| `playlist.json` | 6 screens: DL1, UP1, UP2, UP3, DP1, DP2 |

## Why the /r2/ proxy

A service worker can only cache content on its own origin. Pointing the
playlist straight at `pub-...r2.dev` means the worker can't touch it, so
nothing would survive an outage. The rewrite proxies R2 through the Vercel
domain so it's same-origin and cacheable. Also removes any CORS need.

Any new item should use a `/r2/...` path, not the full R2 URL.

## Install

1. Copy all four files to the repo root, replacing the existing
   index.html and playlist.json.
2. Push. Vercel redeploys.
3. Load each screen's URL once **while online** — this fills that screen's
   cache. A screen that never loaded online has nothing to fall back to.

Screen URLs are `?screen=XXX` and are case-sensitive:
DL1, UP1, UP2, UP3, DP1, DP2.

## Updating content

**Playlist changes** propagate on their own within POLL_MINUTES (currently 5,
line 130 of index.html).

**Replacing a file with the same name will NOT update** — video and images are
cache-first, so the old copy keeps playing. Bump a query param instead:

    "src": "/r2/UP1/biscolevels.mp4?v=2"

**index.html changes** take two reloads to appear (cached shell serves first,
updates in background). While actively iterating, bump `VERSION` in sw.js on
each push to force fresh.

## Known issues / next steps

- **Bitrate.** bizdown/biscolevels are ~275MB for 90s ≈ 24 Mbps. That's at or
  past what the panels sustain and is the leading suspect for frame-stepping
  and first-frame stalls. Re-encode:

      ffmpeg -i in.mp4 -c:v libx264 -b:v 10M -maxrate 12M -bufsize 20M \
        -pix_fmt yuv420p -profile:v high -level 4.2 -movflags +faststart \
        -c:a aac -b:a 128k out.mp4

  `+faststart` specifically targets the first-frame stall.

- **Storage quota.** Large files may exceed what Tizen grants the origin.
  If `cache.put` throws, the worker logs and skips — plays fine online, just
  isn't offline-protected.

- **Audio is muted** by design (every video path sets `muted = true`);
  browsers block autoplay of unmuted video.

- **DP1/DP2 have two items each** (video + image), so they alternate and
  lose the single-item seamless loop path. Expect a small hitch at the
  transition. Image default hold is 10s — add `"duration": 20` to change.

- **UP3** was reported not loading. Its entry expects a second copy of
  biscolevels.mp4 in the UP3 folder. If you only uploaded one, point UP3 at
  the UP1 path and combine the screens array.

## Backup host (if Cloudflare R2 goes down)

All media lives on Cloudflare R2. A copy of every R2 file in `playlist.json`
is kept in the Vercel Blob store **signage-backup**, under the same path.

- `api/mirror.js` does the copying. Vercel Cron runs it daily at 09:17 UTC
  (4:17am New York). Unchanged files are skipped, so a normal run is free.
  Run it by hand after uploading new media:
  `https://signage-chi-five.vercel.app/api/mirror?key=<CRON_SECRET>`
  (the secret is in the Vercel project's environment variables).
- **Automatic:** if an R2 image or video fails to load, that screen switches
  to the backup for 15 minutes and replays the item. html pieces switch if
  R2 can't be reached at all.
- **Manual:** set `"useBackup": true` in `playlist.json` and push. Every
  screen moves to the backup within 5 minutes. Set it back to `false` once
  R2 is fine — R2 traffic is free, backup traffic counts against Vercel.
- Only files named in the playlist are copied. If an html piece loads its
  own extra files from R2, add their paths to `EXTRA_PATHS` in
  `api/mirror.js`.
- Hobby plan limits: 1 GB stored, 10 GB served per month. Going over pauses
  Blob for the rest of the month rather than charging.

## Testing offline

Load a screen, let it settle, pull the ethernet, let it run a full loop.
Then reboot it still unplugged — it should come back playing.
