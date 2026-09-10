# SIGNAL — Offline Playback Package

Keeps the Cycol signage screens playing through internet interruptions.

## Why the R2 proxy is required

A service worker can only cache content on **its own origin**. Your playlist
currently points at `pub-48fbe1...r2.dev`, a different origin — so the tornado
iframe could never be cached, and would go black on an outage even with the
worker installed.

`vercel.json` fixes this with a rewrite: `/r2/*` on your Vercel domain proxies
straight to the R2 bucket. Same URL content, now on your origin, so the worker
can cache it. This also means you no longer need CORS headers on the bucket.

## Files

All four files are drop-in replacements. Everything goes at the repo root.

| File | What changed |
|---|---|
| `index.html` | patched — registers the worker, triggers pre-caching |
| `sw.js` | new — the service worker |
| `vercel.json` | new — the `/r2/` proxy rewrite |
| `playlist.json` | src rewritten from the R2 URL to `/r2/DL1/tornado.html` |

If you already have a `vercel.json`, merge the `rewrites` array into it
rather than overwriting.

### What was changed in index.html

Player logic is untouched. Three additions only:

1. Service worker registration, just after the CONFIG block (~line 138)
2. A `precacheItems(items)` call inside `applyPlaylist()` (~line 192)
3. The `precacheItems()` helper itself, above `enterStandby()` (~line 205)

## Install

1. Drop all four files into the repo root, replacing the existing
   index.html and playlist.json.
2. Push. Vercel redeploys.
3. **Load each screen's URL once while online.** This is the step that fills
   that screen's local cache. A screen that has never loaded online has
   nothing to fall back to.

## Going forward

Any new piece you add to the playlist should use a `/r2/...` path instead of
the full `pub-...r2.dev` URL. Anything left on the raw R2 domain still plays
fine online, it just won't be cached — the worker logs a warning and skips it.

## How it behaves

- **Internet drops mid-loop:** playback continues from cache, uninterrupted.
- **4am RELOAD_HOUR reload during an outage:** page reloads from cache and
  resumes instead of dying. This was the real failure case before.
- **Screen reboots during an outage:** comes back up and plays, as long as it
  had one online load previously.
- **Connection returns:** next poll picks up playlist changes, new items get
  pre-cached automatically.

## Caveat on tornado.html

If that page pulls its own assets (JS, textures, audio), those need **relative**
paths so they resolve through `/r2/` too. If it hardcodes full
`https://pub-...r2.dev/...` URLs internally, those subresources stay
cross-origin and won't cache. Single-file pages have no issue.

## Testing

Load a screen, let it settle, then pull the ethernet and let it run a full
loop. Then reboot it, still unplugged — it should come back up playing.

If the tornado stutters or fails offline, it's the subresource-path issue
above, not the worker.

## Updating the worker

Bump `VERSION` at the top of sw.js. Old caches clear automatically on activate.
