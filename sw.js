/* SIGNAL — Cycol Gallery Signage Service Worker
 * Offline-resilient playback for Samsung QM50C (Tizen)
 *
 *  - App shell:     cache-first  (survives reboot with no network)
 *  - playlist.json: network-first, normalized cache key (ignores ?t=)
 *  - Media + HTML:  cache-first, pre-fetched when the playlist loads
 *  - Video ranges:  sliced from the full cached response as 206s
 *
 * NOTE: only same-origin content can be cached. Route R2 assets through
 * the /r2/ rewrite in vercel.json so they land on this origin.
 */

const VERSION = 'v1';
const SHELL_CACHE = `signal-shell-${VERSION}`;
const DATA_CACHE = `signal-data-${VERSION}`;
const MEDIA_CACHE = `signal-media-${VERSION}`;

const SHELL_ASSETS = ['/', '/index.html'];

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

  // Only same-origin traffic is ours to handle.
  if (url.origin !== self.location.origin) return;

  // 1. Playlist — network-first, but always cached under ONE stable key
  //    so the ?t= cache-buster can't fragment the cache.
  if (url.pathname === '/playlist.json' || url.pathname.endsWith('/playlist.json')) {
    event.respondWith(playlistHandler(event.request));
    return;
  }

  // 2. Playable content (media + proxied HTML pieces)
  if (isPlayable(url.pathname)) {
    event.respondWith(contentResponse(event.request));
    return;
  }

  // 3. App shell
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

/* ================= content handling ================= */

function isPlayable(pathname) {
  return /\.(mp4|webm|mov|m4v|jpg|jpeg|png|gif|webp|avif|svg|html)$/i.test(pathname)
    || pathname.startsWith('/r2/');
}

async function precache(urls) {
  const cache = await caches.open(MEDIA_CACHE);
  for (const raw of urls) {
    try {
      const url = new URL(raw, self.location.origin);
      if (url.origin !== self.location.origin) {
        // Cross-origin: can't be cached usefully. Route it through /r2/.
        console.warn('[sw] skipping cross-origin item:', url.href);
        continue;
      }
      if (await cache.match(url.href)) continue;
      // No range header — we want the complete file.
      const response = await fetch(url.href, { cache: 'no-store' });
      if (response.ok) await cache.put(url.href, response);
    } catch (err) {
      console.warn('[sw] precache failed:', raw, err);
    }
  }
}

async function contentResponse(request) {
  const cache = await caches.open(MEDIA_CACHE);
  const key = new URL(request.url).href;
  const cached = await cache.match(key);

  // Try network first for HTML so edits to a piece show up,
  // but fall straight back to cache when offline.
  const isHtml = /\.html$/i.test(new URL(request.url).pathname)
    || request.mode === 'navigate';

  if (isHtml) {
    try {
      const fresh = await fetch(request);
      if (fresh.ok && fresh.status === 200) cache.put(key, fresh.clone());
      return fresh;
    } catch (err) {
      if (cached) return cached;
      return new Response('', { status: 504 });
    }
  }

  if (!cached) {
    try {
      const fresh = await fetch(request);
      if (fresh.ok && fresh.status === 200) cache.put(key, fresh.clone());
      return fresh;
    } catch (err) {
      return new Response('', { status: 504 });
    }
  }

  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) return cached;

  // Video elements send Range requests; we hold the whole file,
  // so slice it and answer with a proper 206.
  const buffer = await cached.arrayBuffer();
  const size = buffer.byteLength;
  const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
  if (!match) return cached;

  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  const chunk = buffer.slice(start, end + 1);

  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(chunk.byteLength),
      'Accept-Ranges': 'bytes',
    },
  });
}
