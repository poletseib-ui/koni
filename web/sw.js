// PicaVolt · Service worker
// Estratègia: xarxa primer (sempre la versió publicada més nova) i còpia local si no hi ha cobertura.
// Les crides a Supabase no passen per aquí (són d'un altre domini).

const CACHE = "koni-shell-v21";
const SHELL = [
  "./", "index.html", "alta.html", "koni.css", "app.js", "alta.js",
  "lib/supabase.js", "lib/pwa.js", "lib/avisos.js", "config.js", "joc.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png",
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

// --- Avisos (notificacions push) -------------------------------------------
// El servidor envia {title, body, tag, equip}. En tocar l'avís s'obre aquell equip.

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "PicaVolt", {
      body: data.body || "",
      tag: data.tag || undefined,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      data: { equip: data.equip || null },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const equip = event.notification.data?.equip;
  const url = new URL(equip ? `./?equip=${encodeURIComponent(equip)}` : "./", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(self.registration.scope));
      if (open) return open.navigate(url).then((c) => (c || open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
