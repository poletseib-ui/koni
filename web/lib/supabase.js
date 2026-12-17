// Client de Supabase compartit per totes les pàgines de l'app.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { SUPABASE_URL, SUPABASE_KEY } from "../config.js";

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

// Sessió actual o null (no en crea cap).
// Si l'usuari guardat ja no existeix (esborrat o caducat), neteja la sessió local.
// Sense connexió es manté la sessió guardada.
export async function getSession() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return null;
  const { data: fresh, error } = await supabase.auth.getUser();
  if (error && [401, 403, 404].includes(error.status)) {
    await supabase.auth.signOut({ scope: "local" });
    return null;
  }
  if (fresh?.user) data.session.user = fresh.user; // dades del compte al dia (correu confirmat, etc.)
  return data.session;
}

// Sessió actual o, si no n'hi ha, una d'anònima (només per a l'alta amb QR).
export async function ensureSession() {
  const current = await getSession();
  if (current) return current;
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return data.session;
}

// Adreça base de l'app (funciona a GitHub Pages i en local).
export function appUrl(page = "") {
  return new URL(page, new URL(".", location.href)).href;
}

// Missatge entenedor quan no es pot guardar el correu del compte.
export function emailErrorText(error) {
  if (error.code === "email_exists" || /already (been )?registered/i.test(error.message ?? "")) {
    return "Aquest correu ja està guardat en un altre compte PicaVolt. Cada persona ha de fer servir un correu diferent.";
  }
  if (error.status === 429 || error.code === "over_email_send_rate_limit") {
    return "S'han enviat massa correus. Prova-ho d'aquí una estona.";
  }
  if (error.code === "email_address_invalid") return "Aquest correu no és vàlid.";
  return "No s'ha pogut enviar el correu. Revisa'l i torna-ho a provar.";
}

export function formatKv(value) {
  return `${Number(value).toLocaleString("ca-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kV`;
}

export function formatWhen(iso) {
  const date = new Date(iso);
  const now = new Date();
  const time = date.toLocaleTimeString("ca-ES", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `Avui ${time}`;
  return `${date.toLocaleDateString("ca-ES", { day: "2-digit", month: "2-digit" })} ${time}`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
