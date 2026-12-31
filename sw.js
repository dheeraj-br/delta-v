const CACHE_NAME = "delta-v-54";
const ASSETS = [
  "./",
  "./index.html",
  "./css/tokens.css",
  "./css/base.css",
  "./css/shell.css",
  "./css/home.css",
  "./css/lists.css",
  "./css/views.css",
  "./css/sheets.css",
  "./fonts/inter-latin-wght-normal.woff2",
  "./fonts/inter-latin-ext-wght-normal.woff2",
  "./script.js",
  "./js/ai.js",
  "./js/aiSettings.js",
  "./js/app.js",
  "./js/app/bindings.js",
  "./js/app/detailView.js",
  "./js/app/helpers.js",
  "./js/app/router.js",
  "./js/constants.js",
  "./js/countdowns.js",
  "./js/dragManager.js",
  "./js/habits.js",
  "./js/homeWidgets.js",
  "./js/memento.js",
  "./js/renderer.js",
  "./js/review.js",
  "./js/routines.js",
  "./js/stats.js",
  "./js/store.js",
  "./js/store/backup.js",
  "./js/store/categories.js",
  "./js/store/reviewSnapshot.js",
  "./js/store/state.js",
  "./js/store/tasks.js",
  "./js/store/trackers.js",
  "./js/store/workspaces.js",
  "./js/utils.js",
  "./js/sheets/categorySheet.js",
  "./js/sheets/countdownSheet.js",
  "./js/sheets/habitSheet.js",
  "./js/sheets/modalSheets.js",
  "./js/sheets/pickerSheet.js",
  "./js/sheets/routineSheet.js",
  "./js/sheets/taskSheet.js",
  "./js/sheets/trayManager.js",
  "./js/sheets/workspaceSheet.js",
  "./manifest.webmanifest",
  "./images/favicon.ico",
  "./images/icon-192.png",
  "./images/icon-512.png",
];

// Cache core app shell files on install (bypassing HTTP cache) and activate immediately.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          ASSETS.map((url) => new Request(url, { cache: "no-store" })),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

// Clean up any stale cache buckets and take control of open clients on activate.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Serve static immutable assets cache-first, HTML navigations network-first, and app modules stale-while-revalidate.
function putInCache(request, response) {
  if (!response || response.status !== 200 || response.type !== "basic") return;
  const copy = response.clone();
  caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(request, copy))
    .catch(() => {});
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (/\.(?:woff2|png|ico|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then(
        (cached) =>
          cached ||
          fetch(event.request).then((response) => {
            putInCache(event.request, response);
            return response;
          }),
      ),
    );
    return;
  }

  if (
    event.request.mode === "navigate" ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith(".html")
  ) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          putInCache(event.request, response);
          return response;
        })
        .catch(() => caches.match(event.request)),
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkPromise = fetch(event.request)
        .then((response) => {
          putInCache(event.request, response);
          return response;
        })
        .catch(() => cached);
      return cached || networkPromise;
    }),
  );
});
