// Envies's service worker, from the hub's app kit (PWA piece, hub-apps ADR-028): the app shell from its cache, so the
// installed app opens offline; the API (/api/, /auth/) is never cached here: what the page writes offline goes to the
// kit's outbox (/kit/outbox.js), replayed once the network is back. The kit's server serves this file no-cache, so a
// new shell reaches the installed app. Raise VERSION with any change of SHELL; add the page's own files to SHELL.
const VERSION = "envies-shell-v5";
const OFFLINE = "/offline.html";
const SHELL = ["/", "/index.html", "/app.js", "/logic.js", "/api.js", "/passkey.js", "/styles.css", "/kit/outbox.js", OFFLINE, "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png", "/devkit/devkit.js"];
const NEVER = ["/api/", "/auth/"];

self.addEventListener("install", (event) => {
  // Each file on its own: a shell still installs when one is missing (the icons before install.ps1 drew them).
  event.waitUntil(
    caches
      .open(VERSION)
      .then((c) => Promise.all(SHELL.map((url) => c.add(url).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || NEVER.some((p) => url.pathname.startsWith(p))) return;
  // The network first (a fresh page when online), kept for later; the cache when offline; a page then falls back to
  // the cached shell, else the offline page.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => {
          if (hit) return hit;
          if (req.mode !== "navigate") return Response.error();
          return caches.match("/").then((page) => page || caches.match(OFFLINE)).then((page) => page || Response.error());
        }),
      ),
  );
});
