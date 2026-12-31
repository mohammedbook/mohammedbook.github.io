const CACHE = "step1-tools-hub-v3";
const HUB_ASSETS = ["/", "/index.html", "/manifest.json", "/icon.svg", "/qr.js?v=3", "/sync.js?v=3"];
const HUB_PATHS = new Set(["/", "/index.html", "/manifest.json", "/icon.svg", "/qr.js", "/sync.js"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(HUB_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("step1-tools-hub-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Strictly handle ONLY the hub's own root files; never intercept /free120/, /hy-arrows/, /nbme-images/
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!HUB_PATHS.has(url.pathname)) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match("/index.html")))
  );
});
