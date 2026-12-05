// KONI · App
//   #            llista d'equips
//   #<id>        un equip: tensió actual, dades 24 h, historial (10 en 10) i ajustos
//   #config      menú i configuració: finca, família, equips, compte, suport
//   ?equip=CODI  obre directament l'equip (QR de l'etiqueta)

import { supabase, getSession, escapeHtml, appUrl, emailErrorText } from "./lib/supabase.js";
import { registerServiceWorker, watchVersion, fetchVersion, PENDING_CLAIM_KEY } from "./lib/pwa.js";
import { SUPPORT_WHATSAPP, EMAIL_LOGIN } from "./config.js";

const PAGE_SIZE = 10;
const DEFAULT_THRESHOLD_KV = 3.0;
const STALE_HOURS = 24;         // sense lectures en aquest temps → llamps en taronja i avís "sense dades"
const AUTO_REFRESH_MS = 60_000;

const $ = (id) => document.getElementById(id);

const state = {
  session: null,
  farms: [],
  devices: [],
  summaries: {},     // id -> última lectura | null
  selected: null,
  page: 0,
  total: 0,
  pageReadings: [],
  latest: null,
  members: {},       // farmId -> llista de membres
};

// ---------------------------------------------------------------------------
// Format
// ---------------------------------------------------------------------------

const fmt1 = (n) => Number(n).toFixed(1);
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const time = (d) => d.toLocaleTimeString("ca-ES", { hour: "2-digit", minute: "2-digit" });

function formatDateTime(d) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return `Avui ${time(d)}`;
  if (sameDay(d, yesterday)) return `Ahir ${time(d)}`;
  return `${d.toLocaleDateString("ca-ES", { day: "2-digit", month: "2-digit" })} ${time(d)}`;
}

function relative(d) {
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return "ara mateix";
  if (min < 60) return `fa ${min} min`;
  if (min < 24 * 60) return `fa ${Math.round(min / 60)} h`;
  return formatDateTime(d);
}

const thresholdOf = (device) => (device.threshold_kv === null ? DEFAULT_THRESHOLD_KV : Number(device.threshold_kv));
const farmOf = (device) => state.farms.find((f) => f.id === device.farm_id);
const deviceLabel = (device) => device.name || device.code;

/** Estat d'un equip segons l'última lectura. */
function statusOf(device, reading) {
  if (!reading) return { key: "pending", chip: "warn", text: "Pendent d'instal·lar" };
  const stale = isStale(reading);
  if (reading.kv < thresholdOf(device)) return { key: "danger", chip: "danger", text: stale ? "Tensió baixa · sense dades +24 h" : "Tensió baixa" };
  if (stale) return { key: "warn", chip: "warn", text: "Sense dades +24 h" };
  return { key: "ok", chip: "ok", text: "Fil OK" };
}

const isStale = (reading) => Date.now() - reading.time.getTime() > STALE_HOURS * 3600_000;

// Tres llamps: quants n'hi ha d'encesos indica la tensió (escala de 0 a 10 kV);
// el color indica si les dades són recents (groc) o fa més de 24 h que no n'arriben (taronja).
function boltCount(kv) {
  if (kv > 6.6) return 3;
  if (kv >= 3.3) return 2;
  if (kv >= 0.5) return 1;
  return 0; // fil sense tensió
}

const BOLT = '<path d="M13.5 1 3 13.5h6.5L8 23l11-13.5h-6.5z"/>';
function bolts(reading) {
  const on = boltCount(reading.kv);
  const label = `${on} de 3${isStale(reading) ? ", sense dades des de fa més de 24 hores" : ""}`;
  return `<span class="bolts ${isStale(reading) ? "stale" : ""}" role="img" aria-label="Tensió: ${label}">${
    [0, 1, 2].map((i) => `<svg viewBox="0 0 22 24" class="${i < on ? "on" : ""}">${BOLT}</svg>`).join("")}</span>`;
}

function signalText(rssi) {
  if (rssi === null || rssi === undefined) return "--";
  if (rssi >= -85) return "Bona";
  if (rssi >= -100) return "Justa";
  return "Feble";
}

function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("toast").hidden = true), 2500);
}

function whatsappUrl(text, phone = "") {
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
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
  const order = new Map(state.farms.map((f, i) => [f.id, i]));
  state.devices = (devices ?? []).sort((a, b) =>
    (order.get(a.farm_id) ?? 0) - (order.get(b.farm_id) ?? 0) || deviceLabel(a).localeCompare(deviceLabel(b), "ca"));
}

// Només compten les lectures des de l'alta (no les de la prova de banc).
function readingsQuery(device, columns = "voltage_kv, battery_v, rssi, measured_at", options) {
  return supabase
    .from("readings")
    .select(columns, options)
    .eq("device_id", device.id)
    .gte("measured_at", device.claimed_at)
    .order("measured_at", { ascending: false });
}

const toReading = (r) => ({
  kv: Number(r.voltage_kv),
  battery: r.battery_v === null ? null : Number(r.battery_v),
  rssi: r.rssi,
  time: new Date(r.measured_at),
});

async function loadSummaries() {
  const results = await Promise.all(state.devices.map((d) => readingsQuery(d).limit(1)));
  state.devices.forEach((d, i) => {
    const row = results[i].data?.[0];
    state.summaries[d.id] = row ? toReading(row) : null;
  });
}

async function loadPage() {
  const device = state.selected;
  const from = state.page * PAGE_SIZE;
  const { data, count, error } = await readingsQuery(device, undefined, { count: "exact" }).range(from, from + PAGE_SIZE - 1);
  if (error) throw error;
  state.total = count ?? 0;
  state.pageReadings = (data ?? []).map(toReading);
  if (state.page === 0 || !state.latest) {
    if (state.page === 0) state.latest = state.pageReadings[0] ?? null;
    else {
      const { data: last } = await readingsQuery(device).limit(1);
      state.latest = last?.[0] ? toReading(last[0]) : null;
    }
  }
}

async function load24h(device) {
  const since = new Date(Math.max(Date.now() - 24 * 3600_000, new Date(device.claimed_at).getTime())).toISOString();
  const { data } = await supabase
    .from("readings")
    .select("voltage_kv")
    .eq("device_id", device.id)
    .gte("measured_at", since)
    .limit(500);
  const values = (data ?? []).map((r) => Number(r.voltage_kv));
  return values.length ? { min: Math.min(...values), max: Math.max(...values), count: values.length } : null;
}

// ---------------------------------------------------------------------------
// Barra superior i vistes
// ---------------------------------------------------------------------------

function setTop({ eyebrow = "KONI", title = "", back = false }) {
  $("topEyebrow").textContent = eyebrow;
  $("topTitle").textContent = title;
  $("backButton").classList.toggle("ghost", !back);
  $("menuButton").hidden = !state.session || !state.farms.length;
}

function showView(id) {
  for (const view of ["menuView", "deviceView", "configView", "loginView"]) $(view).hidden = view !== id;
  $("welcome").hidden = true;
  window.scrollTo(0, 0);
}

$("backButton").addEventListener("click", () => go(""));
$("menuButton").addEventListener("click", () => go(location.hash === "#config" ? "" : "config"));

function go(hash, { replace = false } = {}) {
  const url = hash ? `#${hash}` : location.pathname + location.search;
  if (replace) history.replaceState(null, "", url);
  else history.pushState(null, "", url);
  route();
}

// ---------------------------------------------------------------------------
// Llista d'equips
// ---------------------------------------------------------------------------

function renderMenu() {
  setTop({ title: "" });
  document.title = "KONI";
  showView("menuView");

  $("farmList").innerHTML = accountReminder() + state.farms.map((farm) => {
    const devices = state.devices.filter((d) => d.farm_id === farm.id);
    const alerts = devices.filter((d) => statusOf(d, state.summaries[d.id]).key === "danger").length;
    return `
      <div class="farm-head">
        <span class="label">Finca · ${devices.length} ${devices.length === 1 ? "equip" : "equips"}${alerts ? ` · <span style="color:var(--danger)">${alerts} amb tensió baixa</span>` : ""}</span>
        <h1>${escapeHtml(farm.name)}</h1>
      </div>
      <div class="tiles">${devices.map(tile).join("") || '<p class="muted">Cap equip encara.</p>'}</div>`;
  }).join('<div style="height:20px"></div>');
}

// Avís mentre el compte no tingui correu: sense correu, si canvies de mòbil perds l'accés.
function accountReminder() {
  const user = state.session.user;
  if (user.email || !EMAIL_LOGIN) return "";
  if (user.new_email) {
    return `<a class="notice" href="#config" style="display:block;text-decoration:none;color:inherit;margin-bottom:16px">
      Confirma el correu: obre l'enllaç que t'hem enviat a <strong>${escapeHtml(user.new_email)}</strong>.</a>`;
  }
  return `<a class="notice" href="#config" style="display:block;text-decoration:none;color:inherit;margin-bottom:16px">
    <strong>Guarda el teu correu</strong> per no perdre l'accés si canvies de mòbil o esborres l'app. Toca aquí.</a>`;
}

function tile(device) {
  const summary = state.summaries[device.id];
  const name = escapeHtml(deviceLabel(device));
  const code = escapeHtml(device.code);
  if (summary === undefined) {
    return `<button class="tile" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta mono">${code}</span></span>
      <span class="value"><span class="when">Carregant...</span></span></button>`;
  }
  const status = statusOf(device, summary);
  if (!summary) {
    return `<button class="tile pending" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta mono">${code}</span></span>
      <span class="chip warn">Instal·lar</span></button>`;
  }
  return `<button class="tile ${status.key}" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta"><span class="mono">${code}</span> · ${status.text}</span></span>
      <span class="value"><span class="reading">${bolts(summary)}<span><b>${fmt1(summary.kv)}</b><small>kV</small></span></span><span class="when">${relative(summary.time)}</span></span>
    </button>`;
}

$("farmList").addEventListener("click", (e) => {
  const tileEl = e.target.closest("[data-device-id]");
  if (tileEl) go(tileEl.dataset.deviceId);
});

// ---------------------------------------------------------------------------
// Vista d'un equip
// ---------------------------------------------------------------------------

async function showDevice(device) {
  const changed = state.selected?.id !== device.id;
  state.selected = device;
  if (changed) {
    state.page = 0;
    state.latest = null;
    $("chart").innerHTML = "";
    $("readingsTable").innerHTML = "";
  }

  const farm = farmOf(device);
  setTop({ eyebrow: "KONI", title: farm?.name ?? "", back: true });
  document.title = `${deviceLabel(device)} · KONI`;
  showView("deviceView");

  $("deviceFarm").textContent = farm?.name ?? "";
  $("deviceName").textContent = deviceLabel(device);
  $("deviceCode").textContent = `Ref. ${device.code}`;
  $("deviceCodeInline").textContent = device.code;
  $("siteNameInput").value = device.name ?? "";
  $("thresholdInput").value = fmt1(thresholdOf(device));

  const index = state.devices.findIndex((d) => d.id === device.id);
  $("deviceSwitch").hidden = state.devices.length < 2;
  $("deviceIndex").textContent = `${index + 1}/${state.devices.length}`;
  $("prevDevice").disabled = index <= 0;
  $("nextDevice").disabled = index >= state.devices.length - 1;

  await refreshDevice();
}

async function refreshDevice() {
  const device = state.selected;
  if (!device) return;
  $("status").classList.remove("error");
  $("status").textContent = "Actualitzant...";
  try {
    const [, stats] = await Promise.all([loadPage(), state.page === 0 ? load24h(device) : Promise.resolve(state.stats)]);
    state.stats = stats;
    renderDevice();
    $("status").textContent = `Actualitzat ${time(new Date())}`;
  } catch {
    $("status").textContent = "No s'han pogut carregar les dades. Comprova la connexió.";
    $("status").classList.add("error");
  }
}

function renderDevice() {
  const device = state.selected;
  const latest = state.latest;
  $("pendingInstall").hidden = !!latest;
  $("readingsBlock").hidden = !latest;
  $("installLink").href = `alta.html?d=${encodeURIComponent(device.id)}`;
  if (!latest) return;

  const threshold = thresholdOf(device);
  const status = statusOf(device, latest);

  // Valor actual
  $("hero").className = `hero-metric ${status.key === "ok" ? "" : status.key}`;
  $("stateChip").className = `chip ${status.chip}`;
  $("stateText").textContent = status.text;
  $("lastValue").textContent = fmt1(latest.kv);
  $("heroBolts").innerHTML = bolts(latest);
  const ago = relative(latest.time);
  $("lastTime").textContent = ago === formatDateTime(latest.time) ? ago : `${formatDateTime(latest.time)} · ${ago}`;

  // Barra amb la marca de l'avís
  const scaleMax = Math.max(8, Math.ceil(Math.max(latest.kv, threshold) * 1.25));
  $("gaugeFill").style.width = `${Math.min(100, (latest.kv / scaleMax) * 100)}%`;
  $("gaugeMark").style.left = `${(threshold / scaleMax) * 100}%`;
  $("gaugeMarkLabel").textContent = `avís ${fmt1(threshold)}`;
  $("gaugeMax").textContent = `${scaleMax} kV`;

  // Dades
  const s = state.stats;
  $("statThreshold").innerHTML = `${fmt1(threshold)}<small> kV</small>`;
  $("statMin").innerHTML = s ? `${fmt1(s.min)}<small> kV</small>` : "--";
  $("statMax").innerHTML = s ? `${fmt1(s.max)}<small> kV</small>` : "--";
  $("statCount").textContent = s ? s.count : "0";
  $("statBattery").innerHTML = latest.battery !== null ? `${latest.battery.toFixed(2)}<small> V</small>` : "--";
  $("statSignal").textContent = signalText(latest.rssi);

  // Historial
  const first = state.page * PAGE_SIZE + 1;
  const last = state.page * PAGE_SIZE + state.pageReadings.length;
  $("chartTitle").textContent = state.page === 0 ? "Últimes 10 lectures" : "Historial";
  $("pageLabel").textContent = `${state.total} lectures`;
  $("pageRange").textContent = state.pageReadings.length ? `${first}–${last}` : "";
  $("olderButton").disabled = last >= state.total;
  $("newerButton").disabled = state.page === 0;

  renderChart(threshold);
  $("readingsTable").innerHTML = state.pageReadings.map((r, i) => `
    <tr><td class="muted">${first + i}</td><td>${formatDateTime(r.time)}</td>
    <td class="kv ${r.kv < threshold ? "below" : ""}">${fmt1(r.kv)}</td></tr>`).join("");
}

// Gràfic: de més antiga (esquerra) a més nova (dreta), amb la línia de l'avís.
function renderChart(threshold) {
  const points = [...state.pageReadings].reverse();
  if (!points.length) {
    $("chart").innerHTML = "";
    return;
  }
  const W = 360, H = 190;
  const pad = { top: 22, right: 10, bottom: 28, left: 30 };
  const values = points.map((p) => p.kv).concat(threshold);
  const maxY = Math.ceil(Math.max(...values) * 1.15 + 0.1);
  const minY = Math.max(0, Math.floor(Math.min(...values) * 0.8));
  const iw = W - pad.left - pad.right;
  const ih = H - pad.top - pad.bottom;
  const x = (i) => pad.left + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v) => pad.top + ((maxY - v) / (maxY - minY || 1)) * ih;

  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.kv).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)} ${pad.top + ih} L${x(0).toFixed(1)} ${pad.top + ih} Z`;
  const ticks = [minY, (minY + maxY) / 2, maxY].map((v) => `
    <line x1="${pad.left}" x2="${W - pad.right}" y1="${y(v)}" y2="${y(v)}" stroke="#2e5426" stroke-width="1"/>
    <text x="${pad.left - 6}" y="${y(v) + 3}" fill="#9bb294" font-size="9" text-anchor="end">${fmt1(v)}</text>`).join("");
  const every = points.length > 6 ? 2 : 1;
  const nodes = points.map((p, i) => {
    const below = p.kv < threshold;
    const c = below ? "#ff453a" : "#2bd46b";
    const xLabel = (points.length - 1 - i) % every === 0
      ? `<text x="${x(i)}" y="${H - 8}" fill="#9bb294" font-size="8.5" text-anchor="middle">${sameDay(p.time, new Date()) ? time(p.time) : p.time.toLocaleDateString("ca-ES", { day: "2-digit", month: "2-digit" })}</text>` : "";
    return `<circle cx="${x(i)}" cy="${y(p.kv)}" r="3.5" fill="#0f1f0c" stroke="${c}" stroke-width="2"/>
      <text x="${x(i)}" y="${y(p.kv) - 8}" fill="${below ? "#ff453a" : "#f4f6f5"}" font-size="9" font-weight="700" text-anchor="middle">${fmt1(p.kv)}</text>${xLabel}`;
  }).join("");
  const ty = y(threshold);

  $("chart").innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" font-family="-apple-system, Segoe UI, Roboto, sans-serif">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2bd46b" stop-opacity="0.35"/><stop offset="1" stop-color="#2bd46b" stop-opacity="0"/>
      </linearGradient></defs>
      ${ticks}
      <path d="${area}" fill="url(#g)"/>
      <path d="${line}" fill="none" stroke="#2bd46b" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="${pad.left}" x2="${W - pad.right}" y1="${ty}" y2="${ty}" stroke="#ff453a" stroke-width="1.5" stroke-dasharray="5 4"/>
      <text x="${W - pad.right}" y="${ty - 4}" fill="#ff453a" font-size="8.5" font-weight="700" text-anchor="end">AVÍS ${fmt1(threshold)}</text>
      ${nodes}
    </svg>`;
}

$("prevDevice").addEventListener("click", () => moveDevice(-1));
$("nextDevice").addEventListener("click", () => moveDevice(1));
function moveDevice(step) {
  const index = state.devices.findIndex((d) => d.id === state.selected?.id);
  const next = state.devices[index + step];
  if (next) go(next.id, { replace: true });
}

$("olderButton").addEventListener("click", () => { state.page += 1; refreshDevice(); });
$("newerButton").addEventListener("click", () => { state.page = Math.max(0, state.page - 1); refreshDevice(); });

// Ajustos de l'equip
$("saveSiteNameButton").addEventListener("click", async () => {
  const device = state.selected;
  const name = $("siteNameInput").value.trim();
  if (!name || name === device.name) return;
  const { error } = await supabase.from("devices").update({ name }).eq("id", device.id);
  if (error) return toast("No s'ha pogut guardar el nom");
  device.name = name;
  $("deviceName").textContent = name;
  toast("Nom guardat");
});

$("saveThresholdButton").addEventListener("click", async () => {
  const device = state.selected;
  const value = Number(String($("thresholdInput").value).replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 15) return toast("Posa un valor entre 0 i 15 kV");
  const rounded = Math.round(value * 10) / 10;
  const { error } = await supabase.from("devices").update({ threshold_kv: rounded }).eq("id", device.id);
  if (error) return toast("No s'ha pogut guardar l'avís");
  device.threshold_kv = rounded;
  $("thresholdInput").value = fmt1(rounded);
  renderDevice();
  toast(`Avís a ${fmt1(rounded)} kV`);
});

// ---------------------------------------------------------------------------
// Menú i configuració
// ---------------------------------------------------------------------------

async function showConfig() {
  setTop({ title: "Configuració", back: true });
  document.title = "Configuració · KONI";
  showView("configView");
  const lists = await Promise.all(state.farms.map((f) => supabase.rpc("farm_members_list", { p_farm_id: f.id })));
  state.farms.forEach((f, i) => (state.members[f.id] = lists[i].data ?? []));
  renderConfig();
}

function renderConfig() {
  const user = state.session.user;
  const many = state.farms.length > 1;

  const farmBlocks = state.farms.map((farm) => {
    const members = state.members[farm.id] ?? [];
    const me = members.find((m) => m.is_me);
    const isOwner = me?.role === "owner";
    const devices = state.devices.filter((d) => d.farm_id === farm.id);
    return `
      ${many ? `<div class="farm-head" style="margin-top:28px"><span class="label">Finca</span><h1>${escapeHtml(farm.name)}</h1></div>` : ""}

      <div class="section-title"><span class="label">Finca</span></div>
      <section class="card">
        <label for="farmName-${farm.id}">Nom de la finca</label>
        <div class="inline-form">
          <input id="farmName-${farm.id}" type="text" maxlength="80" value="${escapeHtml(farm.name)}">
          <button class="small" type="button" data-action="save-farm" data-farm="${farm.id}">Guardar</button>
        </div>
      </section>

      <div class="section-title"><span class="label">Família · ${members.length}</span></div>
      <div class="rows">
        ${members.map((m) => `
          <div class="row">
            <span><strong>${escapeHtml(m.display_name || (m.is_me ? "Tu" : m.role === "owner" ? "Propietari" : "Sense nom"))}${m.is_me ? ' <span class="chip">Tu</span>' : ""}</strong>
              <span class="meta">${m.role === "owner" ? "Propietari" : "Membre"} · ${m.has_email ? "amb correu" : "sense correu"} · des del ${new Date(m.joined_at).toLocaleDateString("ca-ES", { day: "2-digit", month: "2-digit", year: "2-digit" })}</span></span>
            ${isOwner && !m.is_me ? `<span class="row-actions"><button class="small danger" type="button" data-action="remove-member" data-farm="${farm.id}" data-user="${m.user_id}">Treure</button></span>` : ""}
          </div>`).join("")}
      </div>
      <section class="card" style="margin-top:8px">
        <label for="myName-${farm.id}">El teu nom (el veu la família)</label>
        <div class="inline-form">
          <input id="myName-${farm.id}" type="text" maxlength="60" value="${escapeHtml(me?.display_name ?? "")}" placeholder="Ex: Joan">
          <button class="small" type="button" data-action="save-my-name" data-farm="${farm.id}">Guardar</button>
        </div>
        <label for="invite-${farm.id}">Convidar algú de la família</label>
        <div class="inline-form">
          <input id="invite-${farm.id}" type="text" maxlength="60" placeholder="Nom (ex: Maria)">
          <button class="small" type="button" data-action="invite" data-farm="${farm.id}">Convidar</button>
        </div>
        <div id="inviteResult-${farm.id}"></div>
      </section>

      <div class="section-title"><span class="label">Equips · ${devices.length}</span></div>
      <div class="rows">
        ${devices.map((d) => `
          <div class="row">
            <span><strong>${escapeHtml(deviceLabel(d))}</strong><span class="meta mono">${escapeHtml(d.code)}</span></span>
            <span class="row-actions"><button class="small secondary" type="button" data-action="open-device" data-device="${d.id}">Obrir</button></span>
          </div>`).join("") || '<div class="row muted">Cap equip encara.</div>'}
      </div>
      <a class="button" style="margin-top:8px" href="${whatsappUrl(`Hola! Sóc de ${farm.name}. Voldria un equip KONI nou.`, SUPPORT_WHATSAPP)}" target="_blank" rel="noopener">Demanar un equip nou</a>
      <a class="button secondary" href="alta.html">Afegir un equip amb codi</a>`;
  }).join("");

  $("configView").innerHTML = `
    ${farmBlocks}

    <div class="section-title"><span class="label">Compte</span></div>
    <section class="card">
      ${user.email
        ? `<p><strong>Correu guardat</strong></p><p class="muted small">${EMAIL_LOGIN
            ? `Si canvies de mòbil, instal·la KONI, toca «Ja tinc compte» i entra amb ${escapeHtml(user.email)}.`
            : `${escapeHtml(user.email)}. Si canvies de mòbil, demana a la família que et torni a convidar o escriu a KONI.`}</p>`
        : `${user.new_email ? `<div class="notice" style="margin:0 0 12px">Pendent de confirmar: obre l'enllaç que t'hem enviat a <strong>${escapeHtml(user.new_email)}</strong>.</div>` : ""}
           <p><strong>Guarda el teu correu</strong></p>
           <p class="muted small">${EMAIL_LOGIN
             ? "Si canvies de mòbil o esborres l'app, amb el correu no perdràs els equips."
             : "Ens servirà per contactar-te i, més endavant, per entrar des d'un altre mòbil."} El correu de confirmació arriba de «Supabase Auth», en anglès.</p>
           <label for="emailInput">Correu electrònic</label>
           <div class="inline-form">
             <input id="emailInput" type="email" autocomplete="email" placeholder="nom@exemple.com">
             <button class="small" type="button" data-action="save-email">Enviar</button>
           </div>`}
    </section>

    <div class="section-title"><span class="label">Suport</span></div>
    <a class="button secondary" href="${whatsappUrl("Hola! Tinc un dubte amb KONI.", SUPPORT_WHATSAPP)}" target="_blank" rel="noopener">Escriure a KONI per WhatsApp</a>

    <div class="section-title"><span class="label">App</span><span class="label" id="appVersion"></span></div>
    <button class="secondary" type="button" data-action="news">Veure les novetats</button>`;

  fetchVersion().then((v) => v && ($("appVersion").textContent = `Versió ${v.version}`));
}

$("configView").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-action]");
  if (!button) return;
  const { action, farm: farmId } = button.dataset;

  if (action === "open-device") return go(button.dataset.device);

  if (action === "news") {
    const v = await fetchVersion();
    if (v) showNews(v);
    return;
  }

  if (action === "save-farm") {
    const name = $(`farmName-${farmId}`).value.trim();
    if (!name) return;
    const { error } = await supabase.from("farms").update({ name }).eq("id", farmId);
    if (error) return toast("No s'ha pogut guardar");
    state.farms.find((f) => f.id === farmId).name = name;
    toast("Nom de la finca guardat");
    return renderConfig();
  }

  if (action === "save-my-name") {
    const name = $(`myName-${farmId}`).value.trim();
    const { error } = await supabase.rpc("set_my_display_name", { p_farm_id: farmId, p_name: name });
    if (error) return toast("No s'ha pogut guardar");
    const me = state.members[farmId].find((m) => m.is_me);
    if (me) me.display_name = name || null;
    toast("Nom guardat");
    return renderConfig();
  }

  if (action === "remove-member") {
    // Dos tocs per confirmar (sense diàlegs del navegador)
    if (button.dataset.confirm !== "1") {
      button.dataset.confirm = "1";
      button.textContent = "Segur?";
      setTimeout(() => { button.dataset.confirm = ""; button.textContent = "Treure"; }, 4000);
      return;
    }
    const { error } = await supabase.rpc("remove_farm_member", { p_farm_id: farmId, p_user_id: button.dataset.user });
    if (error) return toast("No s'ha pogut treure");
    state.members[farmId] = state.members[farmId].filter((m) => m.user_id !== button.dataset.user);
    toast("Membre tret de la finca");
    return renderConfig();
  }

  if (action === "invite") {
    const name = $(`invite-${farmId}`).value.trim();
    if (!name) return toast("Escriu el nom de la persona");
    button.disabled = true;
    const { data: code, error } = await supabase.rpc("create_farm_invite", { p_farm_id: farmId, p_invitee_name: name });
    button.disabled = false;
    if (error) return toast(error.code === "54000" ? "Massa invitacions avui" : "No s'ha pogut crear la invitació");
    const farm = state.farms.find((f) => f.id === farmId);
    const link = `${appUrl("alta.html")}?c=${code}`;
    const pretty = `${code.slice(0, 5)}-${code.slice(5)}`;
    const message = `Hola ${name}! T'he convidat a veure els equips KONI de ${farm.name}. Obre aquest enllaç per instal·lar l'app: ${link} (codi ${pretty}, caduca en 7 dies)`;
    $(`inviteResult-${farmId}`).innerHTML = `
      <div class="notice ok">Invitació per a <strong>${escapeHtml(name)}</strong> · codi <span class="mono">${pretty}</span> · caduca en 7 dies, un sol ús.</div>
      <div class="button-row">
        <a class="button" href="${whatsappUrl(message)}" target="_blank" rel="noopener">WhatsApp</a>
        <button class="secondary" type="button" data-action="share" data-message="${escapeHtml(message)}">${navigator.share ? "Compartir" : "Copiar"}</button>
      </div>`;
    $(`invite-${farmId}`).value = "";
    return;
  }

  if (action === "share") {
    const message = button.dataset.message;
    if (navigator.share) {
      navigator.share({ text: message }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(message);
      toast("Missatge copiat");
    }
    return;
  }

  if (action === "save-email") {
    const email = $("emailInput").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast("Escriu un correu vàlid");
    button.disabled = true;
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: appUrl("") });
    button.disabled = false;
    const card = button.closest(".card");
    card.querySelector(".notice")?.remove();
    if (error) {
      card.insertAdjacentHTML("beforeend", `<div class="notice error">${escapeHtml(emailErrorText(error))}</div>`);
      return;
    }
    card.insertAdjacentHTML("beforeend",
      `<div class="notice">T'hem enviat un correu de <strong>Supabase Auth</strong> («Confirm Change of Email»). Obre'l i toca l'enllaç. Mira també el correu brossa.</div>`);
  }
});

// ---------------------------------------------------------------------------
// Entrar amb el correu: codi de 6 xifres (funciona dins l'app instal·lada, també a l'iPhone)
// ---------------------------------------------------------------------------

const login = { email: "" };

function showLogin() {
  setTop({ title: "Entrar", back: true });
  document.title = "Entrar · KONI";
  showView("loginView");
  $("loginEmailStep").hidden = false;
  $("loginCodeStep").hidden = true;
  $("loginHelp").href = whatsappUrl("Hola! He canviat de mòbil i no puc entrar a KONI. La referència del meu equip és KONI-", SUPPORT_WHATSAPP);
  $("loginEmail").focus();
}

function loginError(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

async function sendLoginCode() {
  const email = $("loginEmail").value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return loginError("loginEmailError", "Escriu un correu vàlid.");
  loginError("loginEmailError", "");
  loginError("loginCodeError", "");
  $("loginSend").disabled = $("loginResend").disabled = true;
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
  $("loginSend").disabled = $("loginResend").disabled = false;
  if (error) {
    const text = error.code === "otp_disabled" || /signups not allowed/i.test(error.message ?? "")
      ? "No hi ha cap compte KONI amb aquest correu. Comprova que està ben escrit."
      : error.status === 429 || /rate limit|seconds/i.test(error.message ?? "")
        ? "Espera un minut abans de demanar un altre codi."
        : "No s'ha pogut enviar el codi. Torna-ho a provar.";
    return loginError($("loginCodeStep").hidden ? "loginEmailError" : "loginCodeError", text);
  }
  login.email = email;
  $("loginEmailShown").textContent = email;
  $("loginEmailStep").hidden = true;
  $("loginCodeStep").hidden = false;
  $("loginCode").value = "";
  $("loginCode").focus();
}

async function verifyLoginCode() {
  const token = $("loginCode").value.replace(/\D/g, "");
  if (token.length < 6) return loginError("loginCodeError", "Escriu el codi del correu.");
  loginError("loginCodeError", "");
  $("loginVerify").disabled = true;
  const { error } = await supabase.auth.verifyOtp({ email: login.email, token, type: "email" });
  $("loginVerify").disabled = false;
  if (error) return loginError("loginCodeError", "Codi incorrecte o caducat. Torna-ho a provar o demana'n un altre.");
  location.replace(location.pathname); // entra amb el compte recuperat
}

$("loginStart").addEventListener("click", () => go("entrar"));
$("loginSend").addEventListener("click", sendLoginCode);
$("loginEmail").addEventListener("keydown", (e) => e.key === "Enter" && sendLoginCode());
$("loginResend").addEventListener("click", sendLoginCode);
$("loginVerify").addEventListener("click", verifyLoginCode);
$("loginCode").addEventListener("keydown", (e) => e.key === "Enter" && verifyLoginCode());
$("loginChange").addEventListener("click", showLogin);

function showWelcome() {
  setTop({});
  showView(null);
  $("loginStart").hidden = !EMAIL_LOGIN;
  $("codeStart").classList.toggle("secondary", EMAIL_LOGIN);
  $("recoverHint").hidden = EMAIL_LOGIN;
  $("welcomeHelp").href = whatsappUrl("Hola! He canviat de mòbil i no puc entrar a KONI. La referència del meu equip és KONI-", SUPPORT_WHATSAPP);
  $("welcome").hidden = false;
}

// ---------------------------------------------------------------------------
// Novetats
// ---------------------------------------------------------------------------

function showNews(version) {
  $("newsTitle").textContent = `Novetats · ${version.version}`;
  $("newsList").innerHTML = (version.notes ?? []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  $("news").hidden = false;
}
$("newsClose").addEventListener("click", () => ($("news").hidden = true));
$("updateButton").addEventListener("click", () => location.reload());

// ---------------------------------------------------------------------------
// Navegació i inici
// ---------------------------------------------------------------------------

async function route() {
  const hash = location.hash.slice(1);
  if (hash === "entrar" && EMAIL_LOGIN) return showLogin();
  if (!state.session || !state.farms.length) return showWelcome();
  if (hash === "config") {
    state.selected = null;
    return showConfig();
  }
  const device = hash && state.devices.find((d) => d.id === hash);
  if (device) return showDevice(device);
  state.selected = null;
  renderMenu();
  await loadSummaries();
  if (!location.hash) renderMenu();
}

window.addEventListener("popstate", route);

setInterval(() => {
  if (document.visibilityState !== "visible" || !state.devices.length) return;
  if (state.selected && state.page === 0) refreshDevice();
  else if (!location.hash) loadSummaries().then(() => !location.hash && renderMenu());
}, AUTO_REFRESH_MS);

(async function init() {
  registerServiceWorker();
  watchVersion({ showNews, showUpdateBanner: () => ($("updateBanner").hidden = false) });

  // Alta o invitació començada al navegador abans d'instal·lar l'app: continua aquí.
  const pending = localStorage.getItem(PENDING_CLAIM_KEY);
  if (pending) {
    location.replace(`alta.html?c=${encodeURIComponent(pending)}`);
    return;
  }

  state.session = await getSession();
  if (state.session) await loadDevices();
  $("loading").hidden = true;

  if (!state.session || !state.farms.length) {
    // ?entrar (des de l'alta quan l'equip ja té propietari) obre directament «Entrar amb el correu»
    if (new URLSearchParams(location.search).has("entrar")) history.replaceState(null, "", `${location.pathname}#entrar`);
    await route();
    return;
  }

  // QR de l'etiqueta: ?equip=KONI-XXXXX obre aquell equip
  const params = new URLSearchParams(location.search);
  const byCode = params.get("equip");
  if (byCode) {
    const device = state.devices.find((d) => d.code === byCode.toUpperCase());
    history.replaceState(null, "", location.pathname + (device ? `#${device.id}` : ""));
    if (!device) toast("Aquest equip no és de cap de les teves finques");
  }
  await route();
})();
