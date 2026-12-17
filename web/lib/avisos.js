// PicaVolt · Avisos al mòbil (notificacions push). Estratègia: firmware/ESTRATEGIA.md
// Cada mòbil que els activa desa la seva subscripció a Supabase. Quins avisos vol rebre
// cada persona (diari, canvis de 2 kV, llindar) es tria equip per equip.

import { supabase } from "./supabase.js";
import { isIos, isStandalone } from "./pwa.js";
import { VAPID_PUBLIC_KEY } from "../config.js";

export const DEFAULT_PREFS = { daily: true, change: true, threshold: true };
const LATER_KEY = "koni-avisos-mes-tard";
const LATER_DAYS = 7;

function keyBytes(base64url) {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// El service worker pot no estar llest (o no registrar-se mai): no esperem per sempre.
async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
}

async function saveSubscription(sub) {
  const { endpoint, keys } = sub.toJSON();
  const { error } = await supabase.rpc("save_push_subscription", {
    p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth,
  });
  if (error) throw error;
}

/**
 * Estat dels avisos en aquest mòbil:
 *   on          rep avisos
 *   off         es poden activar
 *   denied      l'usuari els ha bloquejat al mòbil o al navegador
 *   ios-install iPhone: cal afegir PicaVolt a la pantalla d'inici
 *   unsupported aquest navegador no en pot rebre
 */
export async function pushStatus() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isIos() && !isStandalone() ? "ios-install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  const reg = await registration();
  if (!reg) return "unsupported";
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

/** Demana permís i activa els avisos. Retorna el nou estat. */
export async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const reg = await registration();
  if (!reg) return "unsupported";
  const sub = (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) }));
  await saveSubscription(sub);
  localStorage.removeItem(LATER_KEY);
  return "on";
}

/** Deixa de rebre avisos en aquest mòbil (els altres mòbils de la persona no canvien). */
export async function disablePush() {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return "off";
  await supabase.rpc("delete_push_subscription", { p_endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => {});
  return "off";
}

/** En obrir l'app: torna a desar la subscripció (per si ha canviat o és d'un altre compte). */
export async function syncPush() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await saveSubscription(sub).catch(() => {});
}

/** Quins avisos d'aquest equip vol rebre la persona (sense fila = tots). */
export async function loadDevicePrefs(deviceId) {
  const { data, error } = await supabase.from("device_alert_prefs")
    .select("daily, change, threshold").eq("device_id", deviceId).maybeSingle();
  if (error) throw error;
  return { ...DEFAULT_PREFS, ...(data ?? {}) };
}

export async function saveDevicePrefs(deviceId, prefs) {
  const { error } = await supabase.rpc("set_device_alert_prefs", {
    p_device_id: deviceId, p_daily: prefs.daily, p_change: prefs.change, p_threshold: prefs.threshold,
  });
  if (error) throw error;
}

// «Ara no» a l'avís de la pantalla principal: no el tornem a mostrar en uns dies.
export const askLater = () => localStorage.setItem(LATER_KEY, String(Date.now()));
export const askedRecently = () => Date.now() - Number(localStorage.getItem(LATER_KEY) || 0) < LATER_DAYS * 86400_000;
