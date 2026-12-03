// KONI · Service worker
// Estratègia: xarxa primer (sempre la versió publicada més nova) i còpia local si no hi ha cobertura.
// Les crides a Supabase no passen per aquí (són d'un altre domini).

const CACHE = "koni-shell-v2";
const SHELL = [
  "./", "index.html", "alta.html", "styles.css", "app.css", "app.js", "alta.js",
  "lib/supabase.js", "lib/pwa.js", "config.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "assets/cow-safe.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/version.json")) return; // sempre de la xarxa

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then((hit) => hit || caches.match("index.html"))),
  );
});
