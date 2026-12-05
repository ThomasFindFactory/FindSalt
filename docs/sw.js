// FindSalt service worker: appen virker offline, men data hentes altid friskt først.
const CACHE = "findsalt-v17";
const SHELL = ["./", "index.html", "app.css", "app.js", "icon.svg", "manifest.json", "ads.json", "config.json"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // netværk først (så data og kode altid er nyeste), cache som nødløsning
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && !url.pathname.includes("/data/")) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request))
  );
});
