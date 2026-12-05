// FindSalt service worker: appen virker offline, men data hentes altid friskt først.
const CACHE = "findsalt-v25";
const SHELL = ["./", "index.html", "app.css", "app.js", "icon.svg", "manifest.json", "ads.json", "config.json"];
// Ny version: hent altid friske filer (forbi browserens egen cache) og tag over med det samme.
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // netværk først (så data og kode altid er nyeste), cache som nødløsning
  e.respondWith(
    fetch(url.href, { cache: "no-cache" }).then((r) => {
      if (r.ok && !url.pathname.includes("/data/")) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
