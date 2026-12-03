// KONI · Inici: finques i equips de l'usuari amb l'última lectura.
// Versió mínima per validar l'alta; l'app completa (gràfica, historial, ajustos) ve després.

import { supabase, getSession, formatKv, formatWhen, escapeHtml } from "./lib/supabase.js";
import { registerServiceWorker, watchVersion, PENDING_CLAIM_KEY } from "./lib/pwa.js";

const $ = (id) => document.getElementById(id);

// Només compten les lectures fetes des de l'alta (no les de la prova de banc).
async function lastReading(device) {
  const { data } = await supabase
    .from("readings")
    .select("voltage_kv, measured_at")
    .eq("device_id", device.id)
    .gte("measured_at", device.claimed_at)
    .order("measured_at", { ascending: false })
    .limit(1);
  return data?.[0] ?? null;
}

function deviceCard(device, reading) {
  const name = escapeHtml(device.name || device.code);
  if (!reading) {
    return `
    <article class="card device pending">
      <div>
        <strong>${name}</strong>
        <div class="muted small">Pendent d'instal·lar al fil</div>
      </div>
      <a class="button small" href="alta.html?d=${encodeURIComponent(device.id)}">Instal·lar</a>
    </article>`;
  }
  const kv = Number(reading.voltage_kv);
  const alert = device.threshold_kv !== null && kv < Number(device.threshold_kv);
  return `
    <article class="card device ${alert ? "alert" : ""}">
      <div>
        <strong>${name}</strong>
        <div class="muted small">${formatWhen(reading.measured_at)}</div>
        <div class="muted small">Avís per sota de ${device.threshold_kv !== null ? formatKv(device.threshold_kv) : "—"}</div>
      </div>
      <div class="value">${formatKv(kv)}</div>
    </article>`;
}

// --- Novetats i actualitzacions -------------------------------------------------

function showNews(version) {
  $("newsTitle").textContent = `KONI s'ha actualitzat (${version.version})`;
  $("newsList").innerHTML = (version.notes ?? []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  $("news").hidden = false;
}

function showUpdateBanner() {
  $("updateBanner").hidden = false;
}

$("newsClose").addEventListener("click", () => ($("news").hidden = true));
$("updateButton").addEventListener("click", () => location.reload());

// --- Inici ---------------------------------------------------------------------

(async function init() {
  registerServiceWorker();
  watchVersion({ showNews, showUpdateBanner });

  // Alta començada al navegador abans d'instal·lar l'app: continua aquí.
  const pending = localStorage.getItem(PENDING_CLAIM_KEY);
  if (pending) {
    location.replace(`alta.html?c=${encodeURIComponent(pending)}`);
    return;
  }

  const session = await getSession();
  $("loading").hidden = true;

  if (!session) {
    $("noSession").hidden = false;
    return;
  }

  const [{ data: farms }, { data: devices }] = await Promise.all([
    supabase.from("farms").select("id, name").order("name"),
    supabase.from("devices").select("id, code, name, farm_id, threshold_kv, claimed_at").order("name"),
  ]);

  if (!farms?.length) {
    $("noSession").hidden = false;
    return;
  }

  // La capçalera mostra el nom de la finca (o "Les meves finques" si n'hi ha més d'una).
  $("farmTitle").textContent = farms.length === 1 ? farms[0].name : "Les meves finques";
  document.title = farms.length === 1 ? `${farms[0].name} · KONI` : "KONI";

  const readings = await Promise.all((devices ?? []).map((d) => lastReading(d)));
  const byFarm = farms.map((farm) => {
    const cards = (devices ?? [])
      .map((d, i) => (d.farm_id === farm.id ? deviceCard(d, readings[i]) : ""))
      .join("");
    const heading = farms.length > 1 ? `<h2>${escapeHtml(farm.name)}</h2>` : "";
    return heading + (cards || `<p class="muted">Cap equip encara.</p>`);
  });

  $("devices").innerHTML = byFarm.join("");
  $("devices").hidden = false;
  $("addDevice").hidden = false;
  $("status").textContent = `Actualitzat: ${formatWhen(new Date().toISOString())}`;
})();
