// KONI · Inici: finques i equips de l'usuari amb l'última lectura.
// Versió mínima per validar l'alta; l'app completa (gràfica, historial, ajustos) ve després.

import { supabase, getSession, formatKv, formatWhen, escapeHtml } from "./lib/supabase.js";

const $ = (id) => document.getElementById(id);

async function lastReading(deviceId) {
  const { data } = await supabase
    .from("readings")
    .select("voltage_kv, measured_at")
    .eq("device_id", deviceId)
    .order("measured_at", { ascending: false })
    .limit(1);
  return data?.[0] ?? null;
}

function deviceCard(device, reading) {
  const kv = reading ? Number(reading.voltage_kv) : null;
  const alert = kv !== null && device.threshold_kv !== null && kv < Number(device.threshold_kv);
  return `
    <article class="card device ${alert ? "alert" : ""}">
      <div>
        <strong>${escapeHtml(device.name || device.code)}</strong>
        <div class="muted small">${reading ? formatWhen(reading.measured_at) : "Sense lectures encara"}</div>
        <div class="muted small">Avís per sota de ${device.threshold_kv !== null ? formatKv(device.threshold_kv) : "—"}</div>
      </div>
      <div class="value">${kv !== null ? formatKv(kv) : "—"}</div>
    </article>`;
}

(async function init() {
  const session = await getSession();
  $("loading").hidden = true;

  if (!session) {
    $("noSession").hidden = false;
    return;
  }

  const [{ data: farms }, { data: devices }] = await Promise.all([
    supabase.from("farms").select("id, name").order("name"),
    supabase.from("devices").select("id, code, name, farm_id, threshold_kv").order("name"),
  ]);

  if (!farms?.length) {
    $("noSession").hidden = false;
    return;
  }

  // La capçalera mostra el nom de la finca (o "KONI" si n'hi ha més d'una).
  $("farmTitle").textContent = farms.length === 1 ? farms[0].name : "Les meves finques";
  document.title = farms.length === 1 ? `${farms[0].name} · KONI` : "KONI";

  const readings = await Promise.all((devices ?? []).map((d) => lastReading(d.id)));
  const byFarm = farms.map((farm) => {
    const cards = (devices ?? [])
      .map((d, i) => (d.farm_id === farm.id ? deviceCard(d, readings[i]) : ""))
      .join("");
    const heading = farms.length > 1 ? `<h2>${escapeHtml(farm.name)}</h2>` : "";
    return heading + (cards || `<p class="muted">Cap equip encara.</p>`);
  });

  $("devices").innerHTML = byFarm.join("");
  $("devices").hidden = false;
  $("status").textContent = `Actualitzat: ${formatWhen(new Date().toISOString())}`;
})();
