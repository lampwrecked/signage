// Techtonic exhibiting: keeps techtonic-exhibiting.html playable offline.
// Handles only navigations to that page; every other request passes through.
var PAGE_URL = new URL("techtonic-exhibiting.html", self.location.href).href;
var CACHE = 'techtonic-exhibiting';
var TIMEOUT_MS = 8000;

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.add(new Request(PAGE_URL, { cache: 'reload' }));
    }).catch(function () {})
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

function fromNetwork(request) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, TIMEOUT_MS);
    fetch(request).then(
      function (response) { clearTimeout(timer); resolve(response); },
      function (error) { clearTimeout(timer); reject(error); }
    );
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.mode !== 'navigate') return;
  var url = new URL(request.url);
  url.search = '';
  url.hash = '';
  if (url.href !== PAGE_URL) return;
  event.respondWith(
    fromNetwork(request).then(function (response) {
      if (response.ok) {
        var copy = response.clone();
        event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.put(PAGE_URL, copy); }));
      }
      return response;
    }).catch(function () {
      return caches.match(PAGE_URL).then(function (hit) { return hit || Response.error(); });
    })
  );
});
