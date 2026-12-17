// PicaVolt · App instal·lable (PWA): service worker, detecció d'instal·lació i avís de novetats.

export const PENDING_CLAIM_KEY = "koni-pending-claim";
const SEEN_VERSION_KEY = "koni-version";

export function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

export function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

export async function fetchVersion() {
  try {
    const res = await fetch("version.json", { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null; // sense connexió
  }
}

/**
 * Novetats:
 *  - En obrir l'app, si la versió publicada és nova per a aquest mòbil, mostra què ha canviat.
 *  - Si l'app està oberta i es publica una versió nova, ofereix recarregar.
 * `ui` rep { showNews(version), showUpdateBanner(version) }.
 */
export async function watchVersion(ui) {
  const current = await fetchVersion();
  if (!current) return;

  const seen = localStorage.getItem(SEEN_VERSION_KEY);
  if (!seen) {
    localStorage.setItem(SEEN_VERSION_KEY, current.version); // primera vegada: res a explicar
  } else if (seen !== current.version) {
    ui.showNews(current);
    localStorage.setItem(SEEN_VERSION_KEY, current.version);
  }

  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    const latest = await fetchVersion();
    if (latest && latest.version !== current.version) ui.showUpdateBanner(latest);
  });
}
