/* SIGNAL — Cycol Gallery Signage Service Worker
 * Offline-resilient playback for Samsung signage panels
 *
 *  - App shell:     cache-first  (survives reboot with no network)
 *  - playlist.json: network-first, normalized cache key (ignores ?t=)
 *  - Media:         served DIRECT from R2, cached here when CORS allows
 *
 * BANDWIDTH NOTE
 * --------------
 * Media is deliberately NOT proxied through Vercel. R2 egress is free;
 * Vercel bills every byte it serves. The old /r2/ rewrite put all video
 * and image traffic on the metered path — that was the expensive bit.
 *
 * Media now loads straight from the R2 public URL. If the bucket sends
 * CORS headers, this worker also keeps a local copy so playback survives
 * an outage. If it doesn't, the precache fetch fails harmlessly, playback
 * still works online, and nothing is cached. Either way Vercel serves
 * only the shell and playlist.json — a few KB per screen.
 */

const VERSION = 'v4';
const SHELL_CACHE = `signal-shell-${VERSION}`;
const DATA_CACHE = `signal-data-${VERSION}`;
const MEDIA_CACHE = `signal-media-${VERSION}`;

const SHELL_ASSETS = ['/', '/index.html'];

// The R2 public bucket. Media on this origin may be cached locally.
const R2_ORIGIN = 'https://pub-48fbe1aeec8c4eb8bbc14b2744fe6725.r2.dev';

// Backup copies live in a Vercel Blob store (see api/mirror.js) and are
// only used when R2 fails. Cache those too, so a screen that fell over to
// the backup keeps playing offline.
function isMediaOrigin(url) {
  return url.origin === R2_ORIGIN ||
    url.hostname.endsWith('.public.blob.vercel-storage.com');
}

// Stable key for the playlist, stripped of the player's ?t= cache-buster
const PLAYLIST_KEY = new URL('/playlist.json', self.location.origin).href;

/* ---------------- install ---------------- */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

/* ---------------- activate ---------------- */
self.addEventListener('activate', (event) => {
  const keep = [SHELL_CACHE, DATA_CACHE, MEDIA_CACHE];
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.map((k) => (keep.includes(k) ? null : caches.delete(k)))
      ))
      .then(() => self.clients.claim())
  );
});

/* ---------------- fetch ---------------- */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // --- R2 media: serve from cache if we have it, otherwise stay out of
  //     the way and let the browser fetch it straight from R2. Never
  //     intercept a miss — an uncached file must reach R2 directly, and
  //     cross-origin HTML (iframe pieces) is always left alone.
  if (isMediaOrigin(url)) {
    if (isMedia(url.pathname)) event.respondWith(mediaResponse(event.request));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // 1. Playlist — network-first, cached under ONE stable key so the
  //    ?t= cache-buster can't fragment the cache.
  if (url.pathname === '/playlist.json' || url.pathname.endsWith('/playlist.json')) {
    event.respondWith(playlistHandler(event.request));
    return;
  }

  // 2. App shell
  event.respondWith(staleWhileRevalidate(event.request, SHELL_CACHE));
});

/* ---------------- message ---------------- */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE') {
    event.waitUntil(precache(event.data.urls || []));
  }
});

/* ================= strategies ================= */

async function playlistHandler(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh.ok) await cache.put(PLAYLIST_KEY, fresh.clone());
    return fresh;
  } catch (err) {
    const cached = await cache.match(PLAYLIST_KEY);
    if (cached) return cached;
    throw err;
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((fresh) => {
      if (fresh.ok) cache.put(request, fresh.clone());
      return fresh;
    })
    .catch(() => null);
  return cached || (await refresh) || fetch(request);
}

/* ================= media handling ================= */

function isMedia(pathname) {
  return /\.(mp4|webm|mov|m4v|jpg|jpeg|png|gif|webp|avif|svg)$/i.test(pathname);
}

async function precache(urls) {
  const cache = await caches.open(MEDIA_CACHE);
  for (const raw of urls) {
    try {
      const url = new URL(raw, self.location.origin);
      if (!isMedia(url.pathname)) continue;          // skip html pieces
      if (await cache.match(url.href)) continue;

      // Cross-origin needs a real CORS response — an opaque one can't be
      // stored. If the bucket sends no CORS headers this throws, we log,
      // and playback simply stays network-only (still free from R2).
      const crossOrigin = url.origin !== self.location.origin;
      const response = await fetch(url.href, {
        cache: 'no-store',
        mode: crossOrigin ? 'cors' : 'same-origin',
      });
      if (response.ok) await cache.put(url.href, response);

      // Breathe between files so a large download can't starve the
      // video that's currently streaming for playback.
      await new Promise((r) => setTimeout(r, 3000));
    } catch (err) {
      console.warn('[sw] precache skipped:', raw, err && err.message);
    }
  }
}

async function mediaResponse(request) {
  const cache = await caches.open(MEDIA_CACHE);
  const cached = await cache.match(new URL(request.url).href);

  // Miss: go to the network as normal. R2 egress is free, so an uncached
  // file costs nothing — far better than failing.
  if (!cached) return fetch(request);

  // Hit: return the cached response as-is. Its body streams straight out
  // of cache storage, so nothing is buffered in RAM. Answering 200 to a
  // Range request is fine here — the player uses a single element with
  // native loop and never seeks.
  return cached;
}
