const CACHE = "mobilic-flemme-v30";
const ASSETS = [
  "./",
  "./index.html",
  "./mentions.html",
  "./styles.css?v=30",
  "./api.js?v=30",
  "./plan.js?v=30",
  "./plates.js?v=30",
  "./live.js?v=30",
  "./late.js?v=30",
  "./accept.js?v=30",
  "./app.js?v=30",
  "./logo.png",
  "./logo-ondark.png",
  "./favicon.png?v=1",
  "./favicon-dark.png?v=1",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
  "./police-courier.jpg",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => /^(mobilic|sts)-flemme-/.test(key) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match("./index.html"))
      )
  );
});
