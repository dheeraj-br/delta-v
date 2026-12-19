const CACHE_NAME = "delta-v";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./script.js",
  "./js/app.js",
  "./js/constants.js",
  "./js/renderer.js",
  "./js/store.js",
  "./js/utils.js",
  "./js/sheets/categorySheet.js",
  "./js/sheets/modalSheets.js",
  "./js/sheets/pickerSheet.js",
  "./js/sheets/taskSheet.js",
  "./js/sheets/trayManager.js",
  "./manifest.webmanifest",
  "./images/icon-192.png",
  "./images/icon-512.png",
];

// Cache core app shell files on install and activate immediately.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

// Clean up any stale cache buckets and take control of open clients on activate.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

// Serve from network first (bypassing HTTP cache), update cache, fall back to cache if offline
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    fetch(event.request, { cache: "no-store" })
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
