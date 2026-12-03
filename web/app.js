// KONI · App: menú de sensors i vista de cada sensor (mateixa interfície que el projecte original).
//   #            menú de sensors (agrupats per finca)
//   #<id>        vista d'un sensor: vaca, gràfic i taula de 10 lectures, ajustos
// Fletxes: ‹ › per canviar de sensor i ‹ Anteriors / Següents › per recórrer les lectures.

import { supabase, getSession, escapeHtml } from "./lib/supabase.js";
import { registerServiceWorker, watchVersion, PENDING_CLAIM_KEY } from "./lib/pwa.js";

const PAGE_SIZE = 10;
const DEFAULT_THRESHOLD_KV = 3.0;
const AUTO_REFRESH_MS = 60_000;

const $ = (id) => document.getElementById(id);

const state = {
  farms: [],
  devices: [],       // ordenats per finca i nom
  summaries: {},     // id -> última lectura (o null)
  selected: null,    // equip obert
  page: 0,           // 0 = les 10 més recents
  total: 0,          // lectures totals de l'equip obert
  pageReadings: [],  // lectures de la pàgina (de més nova a més antiga)
  latest: null,      // última lectura de l'equip obert
};

// ---------------------------------------------------------------------------
// Format (com al projecte original)
// ---------------------------------------------------------------------------

const formatKV = (kv) => `${Number(kv).toFixed(1)} kV`;

function isToday(date) {
  const now = new Date();
  return date.getDate() === now.getDate()
    && date.getMonth() === now.getMonth()
    && date.getFullYear() === now.getFullYear();
}

function formatDateTime(date) {
  const time = new Intl.DateTimeFormat("ca-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
  if (isToday(date)) return `Avui ${time}`;
  const day = new Intl.DateTimeFormat("ca-ES", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
  return `${day} ${time}`;
}

function formatShortTime(date) {
  const time = new Intl.DateTimeFormat("ca-ES", { hour: "2-digit", minute: "2-digit" }).format(date);
  if (isToday(date)) return `Avui ${time}`;
  const day = new Intl.DateTimeFormat("ca-ES", { day: "2-digit", month: "2-digit" }).format(date);
  return `${day} ${time}`;
}

const thresholdOf = (device) => (device.threshold_kv === null ? DEFAULT_THRESHOLD_KV : Number(device.threshold_kv));
const farmName = (device) => state.farms.find((f) => f.id === device.farm_id)?.name ?? "";

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

// ---------------------------------------------------------------------------
// Dades
// ---------------------------------------------------------------------------

async function loadDevices() {
  const [{ data: farms }, { data: devices }] = await Promise.all([
    supabase.from("farms").select("id, name").order("name"),
    supabase.from("devices").select("id, code, name, farm_id, threshold_kv, claimed_at").order("name"),
  ]);
  state.farms = farms ?? [];
  const farmOrder = new Map(state.farms.map((f, i) => [f.id, i]));
  state.devices = (devices ?? []).sort((a, b) =>
    (farmOrder.get(a.farm_id) ?? 0) - (farmOrder.get(b.farm_id) ?? 0)
    || (a.name || a.code).localeCompare(b.name || b.code, "ca"));
}

// Només compten les lectures fetes des de l'alta (no les de la prova de banc).
function readingsQuery(device, options) {
  return supabase
    .from("readings")
    .select("voltage_kv, measured_at", options)
    .eq("device_id", device.id)
    .gte("measured_at", device.claimed_at)
    .order("measured_at", { ascending: false });
}

async function loadSummaries() {
  const results = await Promise.all(state.devices.map((d) => readingsQuery(d).limit(1)));
  state.devices.forEach((d, i) => {
    const row = results[i].data?.[0];
    state.summaries[d.id] = row ? { kv: Number(row.voltage_kv), time: new Date(row.measured_at) } : null;
  });
}

async function loadPage() {
  const device = state.selected;
  const from = state.page * PAGE_SIZE;
  const { data, count, error } = await readingsQuery(device, { count: "exact" }).range(from, from + PAGE_SIZE - 1);
  if (error) throw error;
  state.total = count ?? 0;
  state.pageReadings = (data ?? []).map((r) => ({ kv: Number(r.voltage_kv), time: new Date(r.measured_at) }));
  if (state.page === 0) state.latest = state.pageReadings[0] ?? null;
  else if (!state.latest) {
    const { data: last } = await readingsQuery(device).limit(1);
    state.latest = last?.[0] ? { kv: Number(last[0].voltage_kv), time: new Date(last[0].measured_at) } : null;
  }
}

// ---------------------------------------------------------------------------
// Menú de sensors
// ---------------------------------------------------------------------------

function renderMenu() {
  document.title = "KONI";
  $("eyebrow").textContent = "KONI";
  $("appTitle").textContent = state.farms.length === 1 ? state.farms[0].name : "Les meves finques";
  $("backButton").hidden = true;
  $("refreshButton").hidden = true;
  $("dashboard").hidden = true;
  $("sensorMenu").hidden = false;

  const showFarmTitles = state.farms.length > 1;
  $("sensorCards").innerHTML = state.farms.map((farm) => {
    const cards = state.devices.filter((d) => d.farm_id === farm.id).map(sensorCard).join("");
    return `${showFarmTitles ? `<h3 class="farm-title">${escapeHtml(farm.name)}</h3>` : ""}
      <div class="sensor-cards">${cards || '<p class="status">Cap equip encara.</p>'}</div>`;
  }).join("");
}

function sensorCard(device) {
  const summary = state.summaries[device.id];
  const name = escapeHtml(device.name || device.code);
  if (summary === null) {
    return `
      <button class="sensor-card pending" type="button" data-device-id="${device.id}">
        <strong>${name}</strong>
        <span>Pendent d'instal·lar</span>
        <small>Encara no hi ha lectures</small>
        <em class="badge">Instal·lar</em>
      </button>`;
  }
  const value = summary === undefined ? "Carregant última lectura..." : `${formatKV(summary.kv)} - ${formatDateTime(summary.time)}`;
  const alert = summary && summary.kv < thresholdOf(device);
  return `
    <button class="sensor-card ${summary ? (alert ? "alert" : "ok") : ""}" type="button" data-device-id="${device.id}">
      <strong>${name}</strong>
      <span>Última lectura</span>
      <small>${escapeHtml(value)}</small>
    </button>`;
}

$("sensorCards").addEventListener("click", (event) => {
  const card = event.target.closest("[data-device-id]");
  if (card) openDevice(card.dataset.deviceId);
});

// ---------------------------------------------------------------------------
// Vista d'un sensor
// ---------------------------------------------------------------------------

function openDevice(id, { replace = false } = {}) {
  const url = `#${id}`;
  if (replace) history.replaceState(null, "", url);
  else history.pushState(null, "", url);
  route();
}

function showMenu() {
  history.pushState(null, "", location.pathname + location.search);
  route();
}

async function showDevice(device) {
  const changed = state.selected?.id !== device.id;
  state.selected = device;
  if (changed) {
    state.page = 0;
    state.latest = null;
  }

  document.title = `${device.name || device.code} · KONI`;
  $("eyebrow").textContent = farmName(device);
  $("appTitle").textContent = device.name || device.code;
  $("backButton").hidden = false;
  $("refreshButton").hidden = false;
  $("sensorMenu").hidden = true;
  $("dashboard").hidden = false;
  $("siteNameInput").value = device.name ?? "";
  $("thresholdInput").value = thresholdOf(device).toFixed(1);

  // Fletxes entre sensors
  const index = state.devices.findIndex((d) => d.id === device.id);
  $("deviceNav").hidden = state.devices.length < 2;
  $("deviceNavLabel").textContent = `Sensor ${index + 1} de ${state.devices.length}`;
  $("prevDevice").disabled = index <= 0;
  $("nextDevice").disabled = index >= state.devices.length - 1;

  if (changed) {
    $("chart").innerHTML = "";
    $("readingsTable").innerHTML = "";
  }
  await refreshDevice();
}

async function refreshDevice() {
  const device = state.selected;
  if (!device) return;
  setStatus("Carregant dades...");
  $("refreshButton").disabled = true;
  try {
    await loadPage();
    renderDevice();
    setStatus(`Actualitzat: ${formatDateTime(new Date())}`);
  } catch {
    setStatus("Error en carregar les dades. Comprova la connexió.", true);
  } finally {
    $("refreshButton").disabled = false;
  }
}

function renderDevice() {
  const device = state.selected;
  const hasReadings = state.total > 0 || state.latest;
  $("pendingInstall").hidden = !!hasReadings;
  $("readingsBlock").hidden = !hasReadings;
  $("installLink").href = `alta.html?d=${encodeURIComponent(device.id)}`;
  if (!hasReadings) return;

  // Vaca i última lectura
  const latest = state.latest;
  const threshold = thresholdOf(device);
  const alert = latest && latest.kv < threshold;
  $("lastValue").textContent = latest ? formatKV(latest.kv) : "--";
  $("lastTime").textContent = latest ? formatDateTime(latest.time) : "--";
  $("thresholdNote").textContent = `Avís per sota de ${formatKV(threshold)}`;
  $("lastCard").classList.toggle("alert", !!alert);
  $("cowImage").src = alert ? "assets/cow-alert.png" : "assets/cow-safe.png";
  $("cowImage").alt = alert ? "Vaca escapant de la tanca" : "Vaca segura darrere la tanca";

  // Paginació
  const first = state.page * PAGE_SIZE + 1;
  const last = state.page * PAGE_SIZE + state.pageReadings.length;
  $("chartTitle").textContent = state.page === 0 ? "Últimes 10 lectures" : `Lectures ${first} a ${last}`;
  $("pageLabel").textContent = `${first}-${last} de ${state.total}`;
  $("olderButton").disabled = last >= state.total;
  $("newerButton").disabled = state.page === 0;

  renderChart(threshold);
  renderTable();
}

function renderTable() {
  const offset = state.page * PAGE_SIZE;
  $("readingsTable").innerHTML = state.pageReadings.map((item, i) => `
      <tr>
        <td>${offset + i + 1}</td>
        <td>${formatDateTime(item.time)}</td>
        <td><strong>${formatKV(item.kv)}</strong></td>
      </tr>`).join("");
}

// Gràfic SVG (mateix disseny que l'original) amb la línia de l'avís.
function renderChart(threshold) {
  const readings = state.pageReadings;
  if (!readings.length) {
    $("chart").innerHTML = "";
    return;
  }
  const color = "#174b2b";
  const danger = "#b42318";
  const isMobile = window.matchMedia("(max-width: 760px)").matches;
  const width = isMobile ? 680 : 940;
  const height = 430;
  const padding = { top: 36, right: isMobile ? 18 : 26, bottom: 86, left: isMobile ? 54 : 64 };
  const labelFontSize = isMobile ? 17 : 15;
  const axisFontSize = isMobile ? 16 : 14;
  const xFontSize = isMobile ? 15 : 13;
  const offset = state.page * PAGE_SIZE;

  const values = readings.map((r) => r.kv).concat(threshold);
  const minY = Math.min(...values);
  const maxY = Math.max(...values);
  const rangeY = maxY - minY || 1;
  const chartMinY = Math.max(0, minY - rangeY * 0.2);
  const chartMaxY = maxY + rangeY * 0.28;
  const chartRangeY = chartMaxY - chartMinY || 1;
  const innerWidth = width - padding.left - padding.right;
  const innerHeight = height - padding.top - padding.bottom;

  const xFor = (i) => (readings.length === 1 ? padding.left + innerWidth / 2 : padding.left + (i / (readings.length - 1)) * innerWidth);
  const yFor = (v) => padding.top + ((chartMaxY - v) / chartRangeY) * innerHeight;

  const points = readings.map((r, i) => ({ ...r, x: xFor(i), y: yFor(r.kv) }));
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(" ");

  const yTicks = 4;
  const grid = Array.from({ length: yTicks + 1 }, (_, i) => {
    const v = chartMinY + (chartRangeY / yTicks) * i;
    const y = yFor(v);
    return `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" class="grid-line"></line>
      <text x="${padding.left - 10}" y="${y + 5}" class="axis-label" text-anchor="end">${v.toFixed(1)}</text>`;
  }).join("");

  const ty = yFor(threshold);
  const thresholdLine = `<line x1="${padding.left}" y1="${ty}" x2="${width - padding.right}" y2="${ty}" class="threshold"></line>
    <text x="${width - padding.right}" y="${ty - 8}" class="threshold-label" text-anchor="end">Avís ${threshold.toFixed(1)} kV</text>`;

  const nodes = points.map((p, i) => {
    const below = p.kv < threshold;
    return `<g>
      <circle cx="${p.x}" cy="${p.y}" r="6" class="point${below ? " below" : ""}"></circle>
      <text x="${p.x}" y="${p.y - 13}" class="value-label${below ? " below" : ""}" text-anchor="middle">${p.kv.toFixed(1)} kV</text>
      <text x="${p.x}" y="${height - 52}" class="x-label" text-anchor="middle" transform="rotate(-35 ${p.x} ${height - 52})">${formatShortTime(p.time)}</text>
      <text x="${p.x}" y="${height - 16}" class="index-label" text-anchor="middle">${offset + i + 1}</text>
    </g>`;
  }).join("");

  $("chart").innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" aria-hidden="true">
      <style>
        .grid-line { stroke: #d9e2ef; stroke-width: 1; }
        .axis { stroke: #667085; stroke-width: 1.3; }
        .line { fill: none; stroke: ${color}; stroke-width: 4; stroke-linecap: round; stroke-linejoin: round; }
        .point { fill: #ffffff; stroke: ${color}; stroke-width: 4; }
        .point.below { stroke: ${danger}; }
        .axis-label { fill: #667085; font-size: ${axisFontSize}px; font-weight: 700; }
        .value-label { fill: ${color}; font-size: ${labelFontSize}px; font-weight: 700; }
        .value-label.below { fill: ${danger}; }
        .x-label { fill: #172033; font-size: ${xFontSize}px; font-weight: 700; }
        .index-label { fill: #667085; font-size: 12px; }
        .threshold { stroke: ${danger}; stroke-width: 2; stroke-dasharray: 8 6; }
        .threshold-label { fill: ${danger}; font-size: ${axisFontSize}px; font-weight: 700; }
      </style>
      ${grid}
      ${thresholdLine}
      <line x1="${padding.left}" y1="${padding.top}" x2="${padding.left}" y2="${height - padding.bottom}" class="axis"></line>
      <line x1="${padding.left}" y1="${height - padding.bottom}" x2="${width - padding.right}" y2="${height - padding.bottom}" class="axis"></line>
      <path d="${path}" class="line"></path>
      ${nodes}
      <text x="18" y="${padding.top + 8}" class="axis-label" transform="rotate(-90 18 ${padding.top + 8})">kV</text>
    </svg>`;
}

// Fletxes
$("prevDevice").addEventListener("click", () => moveDevice(-1));
$("nextDevice").addEventListener("click", () => moveDevice(1));
function moveDevice(step) {
  const index = state.devices.findIndex((d) => d.id === state.selected?.id);
  const next = state.devices[index + step];
  if (next) openDevice(next.id, { replace: true });
}

$("olderButton").addEventListener("click", () => {
  state.page += 1;
  refreshDevice();
});
$("newerButton").addEventListener("click", () => {
  state.page = Math.max(0, state.page - 1);
  refreshDevice();
});

$("backButton").addEventListener("click", showMenu);
$("refreshButton").addEventListener("click", () => {
  state.page = 0;
  refreshDevice();
});

// ---------------------------------------------------------------------------
// Ajustos: nom i avís (es guarden a Supabase i els veu tota la finca)
// ---------------------------------------------------------------------------

async function saveName() {
  const device = state.selected;
  const name = $("siteNameInput").value.trim();
  if (!device || name === (device.name ?? "")) return;
  if (!name) {
    $("siteNameInput").value = device.name ?? "";
    return;
  }
  $("saveSiteNameButton").disabled = true;
  const { error } = await supabase.from("devices").update({ name }).eq("id", device.id);
  $("saveSiteNameButton").disabled = false;
  if (error) {
    $("siteNameNote").textContent = "No s'ha pogut guardar el nom. Torna-ho a provar.";
    return;
  }
  device.name = name;
  $("appTitle").textContent = name;
  document.title = `${name} · KONI`;
  $("siteNameNote").textContent = "Nom guardat. El veuen tots els membres de la finca.";
}

$("saveSiteNameButton").addEventListener("click", saveName);
$("siteNameInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    saveName();
    $("siteNameInput").blur();
  }
});
$("siteNameInput").addEventListener("blur", saveName);
$("siteNameInput").addEventListener("focus", () => {
  $("siteNameInput").select();
  setTimeout(() => $("siteNameInput").scrollIntoView({ block: "center", behavior: "smooth" }), 250);
});

$("saveThresholdButton").addEventListener("click", async () => {
  const device = state.selected;
  const value = Number(String($("thresholdInput").value).replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 15) {
    $("thresholdSaved").textContent = "Posa un valor entre 0 i 15 kV.";
    return;
  }
  const rounded = Math.round(value * 10) / 10;
  $("saveThresholdButton").disabled = true;
  const { error } = await supabase.from("devices").update({ threshold_kv: rounded }).eq("id", device.id);
  $("saveThresholdButton").disabled = false;
  if (error) {
    $("thresholdSaved").textContent = "No s'ha pogut guardar. Torna-ho a provar.";
    return;
  }
  device.threshold_kv = rounded;
  $("thresholdInput").value = rounded.toFixed(1);
  $("thresholdSaved").textContent = `Avís guardat: t'avisarem per sota de ${formatKV(rounded)}.`;
  renderDevice();
});

// ---------------------------------------------------------------------------
// Novetats i actualitzacions
// ---------------------------------------------------------------------------

function showNews(version) {
  $("newsTitle").textContent = `KONI s'ha actualitzat (${version.version})`;
  $("newsList").innerHTML = (version.notes ?? []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  $("news").hidden = false;
}

$("newsClose").addEventListener("click", () => ($("news").hidden = true));
$("updateButton").addEventListener("click", () => location.reload());

// ---------------------------------------------------------------------------
// Navegació i inici
// ---------------------------------------------------------------------------

async function route() {
  const id = location.hash.slice(1);
  const device = id && state.devices.find((d) => d.id === id);
  if (device) {
    await showDevice(device);
  } else {
    state.selected = null;
    renderMenu();
    await loadSummaries();
    if (!state.selected) renderMenu();
  }
}

window.addEventListener("popstate", route);

// Actualització automàtica mentre l'app està oberta.
setInterval(() => {
  if (document.visibilityState !== "visible" || !state.devices.length) return;
  if (state.selected && state.page === 0) refreshDevice();
  else if (!state.selected) loadSummaries().then(() => !state.selected && renderMenu());
}, AUTO_REFRESH_MS);

(async function init() {
  registerServiceWorker();
  watchVersion({ showNews, showUpdateBanner: () => ($("updateBanner").hidden = false) });

  // Alta començada al navegador abans d'instal·lar l'app: continua aquí.
  const pending = localStorage.getItem(PENDING_CLAIM_KEY);
  if (pending) {
    location.replace(`alta.html?c=${encodeURIComponent(pending)}`);
    return;
  }

  const session = await getSession();
  if (session) await loadDevices();
  $("loading").hidden = true;

  if (!session || !state.farms.length) {
    $("welcome").hidden = false;
    return;
  }
  await route();
})();
