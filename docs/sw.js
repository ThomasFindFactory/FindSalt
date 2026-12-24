// FindSalt service worker: appen virker offline, men data hentes altid friskt først.
const CACHE = "findsalt-v155";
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

// Push: beskeden kommer uden indhold – hent teksten fra FindSalts server og vis den.
const PUSH_URL = "https://findsalt-push.thomas-ff0.workers.dev";
self.addEventListener("push", (e) => {
  e.waitUntil(
    self.registration.pushManager.getSubscription()
      .then((sub) => fetch(PUSH_URL + "?a=besked&ep=" + encodeURIComponent(sub ? sub.endpoint : ""), { cache: "no-store" }).then((r) => r.json()))
      .catch(() => ({}))
      .then((b) => self.registration.showNotification(b.titel || "FindSalt.dk", {
        body: b.tekst || "Tjek vejen, før du kører.", icon: "icon-192.png", badge: "icon-192.png", tag: "findsalt", renotify: true,
        data: { url: b.url || self.registration.scope } }))
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope) && "focus" in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
