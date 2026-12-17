// PicaVolt · App
//   #            llista d'equips
//   #<id>        un equip: tensió actual, dades 24 h, historial (10 en 10) i ajustos
//   #config      menú i configuració: finca, família, equips, compte, suport
//   ?equip=CODI  obre directament l'equip (QR de l'etiqueta)

import { supabase, getSession, escapeHtml, appUrl, emailErrorText } from "./lib/supabase.js";
import { registerServiceWorker, watchVersion, fetchVersion, PENDING_CLAIM_KEY } from "./lib/pwa.js";
import { SUPPORT_WHATSAPP, EMAIL_LOGIN } from "./config.js";
import {
  pushStatus, enablePush, syncPush, loadDevicePrefs, saveDevicePrefs, askLater, askedRecently, DEFAULT_PREFS,
} from "./lib/avisos.js";

const DEFAULT_THRESHOLD_KV = 3.0;
const STALE_HOURS = 48;         // sense lectures en aquest temps → llamps en taronja (mana sobre el vermell:
                                 // amb dades de fa més de 2 dies no et pots fiar de si és per sota o per sobre)
const AUTO_REFRESH_MS = 60_000;

const $ = (id) => document.getElementById(id);

const DEVICE_COLUMNS = "id, code, name, farm_id, threshold_kv, claimed_at, lat, lng, located_at, blocked_at, "
  + "name_updated_by, name_updated_at, threshold_updated_by, threshold_updated_at, location_updated_by";

const state = {
  session: null,
  farms: [],
  devices: [],
  summaries: {},     // id -> última lectura | null
  selected: null,
  page: 0,
  total: 0,
  day: 0,             // dia que es mostra al gràfic: 0 = avui, 1 = ahir...
  dayReadings: [],
  latest: null,
  members: {},       // farmId -> llista de membres
  push: null,        // avisos en aquest mòbil: on | off | denied | ios-install | unsupported
  devicePrefs: null, // avisos que vol rebre la persona per a l'equip obert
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
  // Sense text d'estat a la pantalla: ho diuen els llamps i el color (llegenda a sota de la llista).
  const stale = isStale(reading);
  // Sense dades mana: l'última lectura és massa vella per dir si està per sota de l'avís
  if (stale) return { key: "warn", chip: "warn", text: "Fil OK", chipText: "Sense dades", stale };
  if (reading.kv < thresholdOf(device)) return { key: "danger", chip: "danger", text: "Tensió baixa", stale };
  return { key: "ok", chip: "ok", text: "Fil OK", stale };
}

const isStale = (reading) => Date.now() - reading.time.getTime() > STALE_HOURS * 3600_000;

// Tres llamps: quants n'hi ha d'encesos indica la tensió (escala de 0 a 10 kV);
// el color indica si les dades són recents (groc), si fa més de 48 h que no n'arriben (taronja)
// o si està per sota de l'avís (vermell).
function boltCount(kv) {
  if (kv > 6.6) return 3;
  if (kv >= 3.3) return 2;
  if (kv >= 0.5) return 1;
  return 0; // fil sense tensió
}

const BOLT = '<path d="M13.5 1 3 13.5h6.5L8 23l11-13.5h-6.5z"/>';
// tone: "" (groc, dades al dia), "stale" (taronja, +48 h sense dades) o "low" (vermell, per sota de l'avís).
function boltIcons(on, tone, label, total = 3) {
  return `<span class="bolts ${tone}" role="img" aria-label="${label}">${
    Array.from({ length: total }, (_, i) => `<svg viewBox="0 0 22 24" class="${i < on ? "on" : ""}">${BOLT}</svg>`).join("")}</span>`;
}
// El taronja (sense dades) mana sobre el vermell (per sota de l'avís), com a statusOf().
function bolts(reading, device) {
  const on = boltCount(reading.kv);
  const stale = isStale(reading);
  const low = !stale && reading.kv < thresholdOf(device);
  const notes = [low && "per sota de l'avís", stale && "sense dades des de fa més de 48 hores"].filter(Boolean);
  return boltIcons(on, stale ? "stale" : low ? "low" : "", `Tensió: ${on} de 3${notes.length ? `, ${notes.join(", ")}` : ""}`);
}

// Llegenda discreta a sota de la llista d'equips: què vol dir cada llamp i cada color.
function renderLegend() {
  $("legend").innerHTML = `
    <div class="legend-row">
      <span>${boltIcons(1, "", "1 llamp")} 0,5–3,3 kV</span>
      <span>${boltIcons(2, "", "2 llamps")} 3,3–6,6 kV</span>
      <span>${boltIcons(3, "", "3 llamps")} +6,6 kV</span>
    </div>
    <div class="legend-row">
      <span>${boltIcons(1, "", "Groc", 1)} al dia</span>
      <span>${boltIcons(1, "stale", "Taronja", 1)} +48 h sense dades</span>
      <span>${boltIcons(1, "low", "Vermell", 1)} sota l'avís</span>
    </div>`;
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
  const [farmsRes, devicesRes] = await Promise.all([
    supabase.from("farms").select("id, name").order("name"),
    supabase.from("devices").select(DEVICE_COLUMNS).order("name"),
  ]);
  if (farmsRes.error || devicesRes.error) throw farmsRes.error || devicesRes.error;
  const farms = farmsRes.data, devices = devicesRes.data;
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
  // Equip desactivat per PicaVolt (blocked_at): la base de dades no en dona lectures; ni ho demanem.
  const results = await Promise.all(state.devices.map((d) =>
    d.blocked_at ? { data: [] } : readingsQuery(d).limit(1)));
  state.devices.forEach((d, i) => {
    if (results[i].error) return; // es manté l'última que teníem
    const row = results[i].data?.[0];
    state.summaries[d.id] = row ? toReading(row) : null;
  });
  updateAppBadge();
}

// Número a la icona de l'app (com WhatsApp): equips amb tensió baixa.
// Només a l'app instal·lada i en navegadors que ho admeten (Chrome/Edge d'escriptori, iPhone amb avisos permesos).
// S'actualitza quan l'app s'obre; amb els avisos push s'actualitzarà també amb l'app tancada.
function updateAppBadge() {
  if (!("setAppBadge" in navigator)) return;
  const low = state.devices.filter((d) => statusOf(d, state.summaries[d.id]).key === "danger").length;
  (low ? navigator.setAppBadge(low) : navigator.clearAppBadge()).catch(() => {});
}

// Lectures d'un dia sencer (hora local), des de l'alta.
const dayStart = (offset) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - offset);
  return d;
};

function dayLabel(offset) {
  if (offset === 0) return "Avui";
  if (offset === 1) return "Ahir";
  return dayStart(offset).toLocaleDateString("ca-ES", { weekday: "short", day: "2-digit", month: "2-digit" });
}

async function loadDay() {
  const device = state.selected;
  const start = dayStart(state.day);
  const end = dayStart(state.day - 1);
  const from = new Date(Math.max(start.getTime(), new Date(device.claimed_at).getTime()));
  const [day, last, fresh] = await Promise.all([
    supabase.from("readings").select("voltage_kv, battery_v, rssi, measured_at")
      .eq("device_id", device.id)
      .gte("measured_at", from.toISOString())
      .lt("measured_at", end.toISOString())
      .order("measured_at", { ascending: true })
      .limit(500),
    readingsQuery(device).limit(1),
    supabase.from("devices").select(DEVICE_COLUMNS).eq("id", device.id).maybeSingle(),
  ]);
  if (day.error) throw day.error;
  if (fresh.data) applyDeviceUpdate(device, fresh.data);
  state.dayReadings = (day.data ?? []).map(toReading);
  state.latest = last.data?.[0] ? toReading(last.data[0]) : null;
}

// ---------------------------------------------------------------------------
// Barra superior i vistes
// ---------------------------------------------------------------------------

function setTop({ eyebrow = "PicaVolt", title = "", back = false }) {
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

// Silueta d'una granja (paller amb teulada de graner, porta amb creu i sitja) per a la capçalera de cada finca.
const FARM_ICON = `<svg viewBox="0 0 32 32" fill="currentColor" fill-rule="evenodd">`
  + `<path d="M2 29V16l3-7 7-5 7 5 3 7v13zM10 10h4v3.5h-4zM7 19h10v10H7z"/>`
  + `<path d="M7.5 19.5l9 9M16.5 19.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.8"/>`
  + `<path d="M24 29V12a3.5 3.5 0 0 1 7 0v17zM24 17h7v1.2h-7zM24 23h7v1.2h-7z"/></svg>`;

function renderMenu() {
  setTop({ title: "" });
  document.title = "PicaVolt";
  showView("menuView");

  $("farmList").innerHTML = accountReminder() + alertsReminder() + state.farms.map((farm) => {
    const devices = state.devices.filter((d) => d.farm_id === farm.id);
    const low = devices.filter((d) => statusOf(d, state.summaries[d.id]).key === "danger").length;
    return `
      <section class="farm">
        <div class="farm-head">
          <span class="farm-icon">${FARM_ICON}${low ? `<span class="farm-badge" role="img" aria-label="${low} ${low === 1 ? "equip" : "equips"} amb tensió baixa"><svg viewBox="0 0 22 24">${BOLT}</svg>${low}</span>` : ""}</span>
          <div class="farm-title">
            <span class="label">Finca · ${devices.length} ${devices.length === 1 ? "equip" : "equips"}</span>
            <h1>${escapeHtml(farm.name)}</h1>
          </div>
        </div>
        <div class="tiles">${devices.map(tile).join("") || '<p class="muted">Cap equip encara.</p>'}</div>
      </section>`;
  }).join("");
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

// Avís per activar els avisos al mòbil (fins que s'activin o es digui «Ara no»)
function alertsReminder() {
  if (state.push !== "off" || askedRecently()) return "";
  return `<div class="notice" style="margin:0 0 16px">
    <strong>Activa els avisos</strong> i et direm al mòbil quan baixi la tensió del fil.
    <div class="button-row" style="margin-top:10px">
      <button class="small" type="button" data-action="push-on">Activar</button>
      <button class="small secondary" type="button" data-action="push-later">Ara no</button>
    </div></div>`;
}

async function turnPushOn(button) {
  if (button) button.disabled = true;
  try {
    state.push = await enablePush();
  } catch {
    toast("No s'han pogut activar els avisos");
  }
  if (button) button.disabled = false;
  if (state.push === "on") toast("Avisos activats en aquest mòbil");
  else if (state.push === "denied") toast("Has bloquejat els avisos al mòbil");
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
  if (device.blocked_at) {
    return `<button class="tile blocked" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta mono">${code}</span></span>
      <span class="chip">Desactivat</span></button>`;
  }
  const status = statusOf(device, summary);
  if (!summary) {
    return `<button class="tile pending" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta mono">${code}</span></span>
      <span class="chip warn">Instal·lar</span></button>`;
  }
  return `<button class="tile st-${status.key}" type="button" data-device-id="${device.id}">
      <span><strong>${name}</strong><span class="meta mono">${code}</span></span>
      <span class="value"><span class="reading"><span><b>${fmt1(summary.kv)}</b><small>kV</small></span>${bolts(summary, device)}</span><span class="when">${relative(summary.time)}</span></span>
    </button>`;
}

$("farmList").addEventListener("click", async (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "push-on") {
    await turnPushOn(e.target.closest("button"));
    return renderMenu();
  }
  if (action === "push-later") {
    askLater();
    return renderMenu();
  }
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
    state.day = 0;
    state.latest = null;
    $("chart").innerHTML = "";
    $("readingsTable").innerHTML = "";
    $("readingsDetails").open = false;
  }

  const farm = farmOf(device);
  setTop({ eyebrow: "PicaVolt", title: farm?.name ?? "", back: true });
  document.title = `${deviceLabel(device)} · PicaVolt`;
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

  renderLocation();
  renderChanges();
  loadMembers(device.farm_id, true).then(() => state.selected === device && renderChanges());
  if (changed) loadAlertPrefs(device);
  await refreshDevice();
}

// ---------------------------------------------------------------------------
// Avisos al mòbil d'aquest equip (personals: cada persona tria els seus)
// Els 3 nivells de firmware/ESTRATEGIA.md
// ---------------------------------------------------------------------------

const PREF_TEXT = {
  threshold: ["Si baixa de l'avís", "Amb el valor d'aquí dalt"],
  change: ["Si canvia 2 kV o més", "Puja o baixa de cop"],
  daily: ["Cada dia a les 8:00 i les 14:00", "La tensió del fil"],
};

async function loadAlertPrefs(device) {
  state.devicePrefs = null;
  renderAlertPrefs();
  if (state.push !== "on") return;
  try {
    const prefs = await loadDevicePrefs(device.id);
    if (state.selected?.id === device.id) state.devicePrefs = prefs;
  } catch {
    state.devicePrefs = { ...DEFAULT_PREFS };
  }
  renderAlertPrefs();
}

function renderAlertPrefs() {
  const box = $("alertPrefs");
  switch (state.push) {
    case "on":
      box.innerHTML = !state.devicePrefs ? "" : `
        <span class="label" style="display:block;margin-top:18px">Avisos al teu mòbil</span>
        ${Object.entries(PREF_TEXT).map(([key, [title, meta]]) => `
          <label class="check">
            <input type="checkbox" data-pref="${key}" ${state.devicePrefs[key] ? "checked" : ""}>
            <span><strong>${title}</strong><span class="meta">${meta}</span></span>
          </label>`).join("")}
        <p class="muted small" style="margin-top:8px">Si l'equip passa 2 dies sense enviar dades, t'avisarem igualment.</p>`;
      break;
    case "off":
      box.innerHTML = `<button class="small" type="button" data-action="push-on" style="margin-top:16px">Activar els avisos en aquest mòbil</button>`;
      break;
    case "denied":
      box.innerHTML = `<p class="muted small" style="margin-top:14px">Has bloquejat els avisos de PicaVolt. Per rebre'ls, permet les notificacions de PicaVolt als ajustos del mòbil.</p>`;
      break;
    case "ios-install":
      box.innerHTML = `<p class="muted small" style="margin-top:14px">A l'iPhone, els avisos només arriben si obres PicaVolt des de la pantalla d'inici (Compartir › Afegir a la pantalla d'inici).</p>`;
      break;
    default:
      box.innerHTML = state.push ? `<p class="muted small" style="margin-top:14px">Aquest navegador no pot rebre avisos. Obre PicaVolt amb Chrome o instal·la l'app.</p>` : "";
  }
}

$("alertPrefs").addEventListener("change", async (e) => {
  const input = e.target.closest("[data-pref]");
  const device = state.selected;
  if (!input || !device || !state.devicePrefs) return;
  const next = { ...state.devicePrefs, [input.dataset.pref]: input.checked };
  try {
    await saveDevicePrefs(device.id, next);
    state.devicePrefs = next;
    toast(input.checked ? "Avís activat" : "Avís desactivat");
  } catch {
    input.checked = !input.checked;
    toast("No s'ha pogut guardar");
  }
});

$("alertPrefs").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-action='push-on']");
  if (!button) return;
  await turnPushOn(button);
  if (state.selected) loadAlertPrefs(state.selected);
});

// ---------------------------------------------------------------------------
// Qui i quan ha canviat cada ajust (nom, avís, ubicació)
// ---------------------------------------------------------------------------

async function loadMembers(farmId, force = false) {
  if (state.members[farmId] && !force) return state.members[farmId];
  const { data } = await supabase.rpc("farm_members_list", { p_farm_id: farmId });
  state.members[farmId] = data ?? [];
  return state.members[farmId];
}

function whoName(userId, farmId) {
  if (!userId) return "PicaVolt";
  const members = state.members[farmId];
  if (!members) return "";
  const m = members.find((x) => x.user_id === userId);
  if (!m) return "un antic membre";
  if (m.is_me) return "tu";
  return m.display_name || (m.role === "owner" ? "el propietari" : "un membre de la família");
}

function changedText(verb, userId, at, farmId) {
  if (!at) return "";
  const who = whoName(userId, farmId);
  return `${verb}${who ? ` per ${who}` : ""} · ${formatDateTime(new Date(at))}`;
}

function renderChanges() {
  const d = state.selected;
  if (!d) return;
  $("nameChanged").textContent = changedText("Canviat", d.name_updated_by, d.name_updated_at, d.farm_id);
  $("thresholdChanged").textContent = changedText("Canviat", d.threshold_updated_by, d.threshold_updated_at, d.farm_id);
  $("locChanged").textContent = d.lat !== null && d.lat !== undefined
    ? changedText("Marcada", d.location_updated_by, d.located_at, d.farm_id) : "";
  const me = state.members[d.farm_id]?.find((m) => m.is_me);
  $("nameHint").hidden = !me || !!me.display_name || (state.members[d.farm_id]?.length ?? 0) < 2;
}

// Canvis fets per algú altre de la família mentre l'app és oberta
function applyDeviceUpdate(device, fresh) {
  const moved = fresh.lat !== device.lat || fresh.lng !== device.lng;
  const renamed = fresh.name !== device.name;
  const newThreshold = Number(fresh.threshold_kv) !== Number(device.threshold_kv);
  Object.assign(device, fresh);
  if (state.selected !== device) return;
  if (renamed) {
    $("deviceName").textContent = deviceLabel(device);
    if (document.activeElement !== $("siteNameInput")) $("siteNameInput").value = device.name ?? "";
  }
  if (newThreshold && document.activeElement !== $("thresholdInput")) $("thresholdInput").value = fmt1(thresholdOf(device));
  if (moved) renderLocation();
  renderChanges();
}

// Després d'un canvi fet des d'aquest mòbil
function markChanged(device, field) {
  const now = new Date().toISOString();
  const uid = state.session.user.id;
  if (field === "name") Object.assign(device, { name_updated_by: uid, name_updated_at: now });
  if (field === "threshold") Object.assign(device, { threshold_updated_by: uid, threshold_updated_at: now });
  if (field === "location") Object.assign(device, { location_updated_by: uid, located_at: now });
  renderChanges();
}

async function refreshDevice() {
  const device = state.selected;
  if (!device) return;
  $("status").classList.remove("error");
  $("status").textContent = "Actualitzant...";
  try {
    await loadDay();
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
  // Desactivat per PicaVolt: només es veu el nom i el missatge (koni.css amaga la resta)
  $("deviceView").classList.toggle("blocked", !!device.blocked_at);
  $("blockedHelp").href = whatsappUrl(`Hola! El meu equip ${device.code} surt desactivat.`, SUPPORT_WHATSAPP);
  $("blockedHelp").hidden = !SUPPORT_WHATSAPP;
  if (device.blocked_at) return;
  $("pendingInstall").hidden = !!latest;
  $("readingsBlock").hidden = !latest;
  $("installLink").href = `alta.html?d=${encodeURIComponent(device.id)}`;
  if (!latest) return;

  const threshold = thresholdOf(device);
  const status = statusOf(device, latest);

  // Valor actual
  $("hero").className = `hero-metric ${status.key === "ok" ? "" : status.key}`;
  $("lastValue").textContent = fmt1(latest.kv);
  $("heroBolts").innerHTML = bolts(latest, device);
  const ago = relative(latest.time);
  const signal = signalText(latest.rssi);
  $("lastTime").textContent = [ago === formatDateTime(latest.time) ? ago : `${formatDateTime(latest.time)} · ${ago}`,
      signal === "--" ? "" : `cobertura ${signal.toLowerCase()}`].filter(Boolean).join(" · ");

  // Barra amb la marca de l'avís
  const scaleMax = Math.max(8, Math.ceil(Math.max(latest.kv, threshold) * 1.25));
  $("gaugeFill").style.width = `${Math.min(100, (latest.kv / scaleMax) * 100)}%`;
  $("gaugeMark").style.left = `${(threshold / scaleMax) * 100}%`;
  $("gaugeMarkLabel").textContent = `avís ${fmt1(threshold)} kV`;
  $("gaugeMax").textContent = `${scaleMax} kV`;
  $("gaugeScale").style.setProperty("--mark", `${(threshold / scaleMax) * 100}%`);
  placeMarkLabel();

  // Dades
  const values = state.dayReadings.map((r) => r.kv);
  $("statMin").innerHTML = values.length ? `${fmt1(Math.min(...values))}<small> kV</small>` : "--";
  $("statMax").innerHTML = values.length ? `${fmt1(Math.max(...values))}<small> kV</small>` : "--";
  $("statCount").textContent = values.length;

  // Historial per dies: ‹ dia anterior · dia actual · dia següent ›
  const n = state.dayReadings.length;
  const canGoBack = dayStart(state.day) > new Date(device.claimed_at);
  $("chartTitle").textContent = dayLabel(state.day);
  $("pageRange").textContent = dayStart(state.day).toLocaleDateString("ca-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
  $("olderButton").textContent = `‹ ${dayLabel(state.day + 1)}`;
  $("olderButton").style.visibility = canGoBack ? "visible" : "hidden";
  $("newerButton").textContent = `${state.day > 0 ? dayLabel(state.day - 1) : ""} ›`;
  $("newerButton").style.visibility = state.day > 0 ? "visible" : "hidden";

  renderChart(threshold);
  readingsSummaryText();
  $("readingsTable").innerHTML = n
    ? [...state.dayReadings].reverse().map((r, i) => `
      <tr><td class="muted">${n - i}</td><td>${time(r.time)}</td>
      <td class="kv ${r.kv < threshold ? "below" : ""}">${fmt1(r.kv)}</td></tr>`).join("")
    : `<tr><td colspan="3" class="muted">Cap lectura aquest dia.</td></tr>`;
}

// El text de l'avís va sota la ratlla blanca (el CSS el centra i el manté dins la barra).
// Si trepitja el «0» o el màxim de l'escala, aquell número s'amaga.
function placeMarkLabel() {
  const label = $("gaugeMarkLabel");
  if (!label.offsetWidth) return; // vista amagada
  $("gaugeScale").style.setProperty("--half", `${label.offsetWidth / 2}px`);
  const r = label.getBoundingClientRect();
  for (const id of ["gaugeZero", "gaugeMax"]) {
    $(id).style.visibility = "visible";
    const o = $(id).getBoundingClientRect();
    $(id).style.visibility = r.left < o.right + 6 && r.right > o.left - 6 ? "hidden" : "visible";
  }
}
window.addEventListener("resize", placeMarkLabel);

// Text del botó que plega/desplega la llista de lectures del dia.
function readingsSummaryText() {
  const n = state.dayReadings.length;
  $("readingsSummary").textContent = !n ? "Cap lectura aquest dia"
    : $("readingsDetails").open ? "Amagar les lectures"
    : n > 1 ? `Veure les ${n} lectures` : "Veure la lectura";
}
$("readingsDetails").addEventListener("toggle", readingsSummaryText);

// Gràfic d'un dia: eix de 0 a 24 h, totes les lectures del dia i la línia de l'avís.
function renderChart(threshold) {
  const points = state.dayReadings;
  const W = 360, H = 200;
  const pad = { top: 22, right: 12, bottom: 26, left: 30 };
  const iw = W - pad.left - pad.right;
  const ih = H - pad.top - pad.bottom;
  const start = dayStart(state.day).getTime();
  const x = (t) => pad.left + Math.min(1, Math.max(0, (t.getTime() - start) / 86_400_000)) * iw;
  const values = points.map((p) => p.kv).concat(threshold);
  const maxY = Math.max(4, Math.ceil(Math.max(...values) * 1.15 + 0.1));
  const minY = Math.max(0, Math.floor(Math.min(...values) * 0.8));
  const y = (v) => pad.top + ((maxY - v) / (maxY - minY || 1)) * ih;
  const grid = "rgba(255,255,255,0.16)", label = "#d2e6cb", yellow = "#f5c518", red = "#ff7a6e";

  const yTicks = [minY, (minY + maxY) / 2, maxY].map((v) => `
    <line x1="${pad.left}" x2="${W - pad.right}" y1="${y(v)}" y2="${y(v)}" stroke="${grid}" stroke-width="1"/>
    <text x="${pad.left - 6}" y="${y(v) + 3}" fill="${label}" font-size="9" text-anchor="end">${fmt1(v)}</text>`).join("");
  const xTicks = [0, 6, 12, 18, 24].map((h) => {
    const px = pad.left + (h / 24) * iw;
    const anchor = h === 0 ? "start" : h === 24 ? "end" : "middle";
    return `<line x1="${px}" x2="${px}" y1="${pad.top}" y2="${pad.top + ih}" stroke="${grid}" stroke-width="1" stroke-dasharray="2 3"/>
      <text x="${px}" y="${H - 8}" fill="${label}" font-size="9" text-anchor="${anchor}">${String(h).padStart(2, "0")}h</text>`;
  }).join("");
  const ty = y(threshold);
  const thresholdLine = `<line x1="${pad.left}" x2="${W - pad.right}" y1="${ty}" y2="${ty}" stroke="${red}" stroke-width="1.5" stroke-dasharray="5 4"/>
    <text x="${W - pad.right}" y="${ty - 4}" fill="${red}" font-size="8.5" font-weight="700" text-anchor="end">AVÍS ${fmt1(threshold)}</text>`;

  let series = `<text x="${pad.left + iw / 2}" y="${pad.top + ih / 2}" fill="${label}" font-size="11" text-anchor="middle">Cap lectura aquest dia</text>`;
  if (points.length) {
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.time).toFixed(1)} ${y(p.kv).toFixed(1)}`).join(" ");
    const area = `${line} L${x(points.at(-1).time).toFixed(1)} ${pad.top + ih} L${x(points[0].time).toFixed(1)} ${pad.top + ih} Z`;
    // Amb poques lectures es veu el valor de cadascuna; amb moltes, només la mínima, la màxima i l'última.
    const kvs = points.map((p) => p.kv);
    const keep = points.length <= 12
      ? new Set(points.keys())
      : new Set([kvs.indexOf(Math.min(...kvs)), kvs.indexOf(Math.max(...kvs)), points.length - 1]);
    const r = points.length > 48 ? 2 : 3.5;
    const nodes = points.map((p, i) => {
      const below = p.kv < threshold;
      const value = keep.has(i)
        ? `<text x="${x(p.time)}" y="${y(p.kv) - 8}" fill="${below ? red : "#ffffff"}" font-size="9" font-weight="700" text-anchor="middle">${fmt1(p.kv)}</text>`
        : "";
      return `<circle cx="${x(p.time)}" cy="${y(p.kv)}" r="${r}" fill="#2c6a23" stroke="${below ? red : yellow}" stroke-width="2"/>${value}`;
    }).join("");
    series = `<path d="${area}" fill="url(#g)"/>
      <path d="${line}" fill="none" stroke="${yellow}" stroke-width="2.5" stroke-linejoin="round"/>${nodes}`;
  }

  $("chart").innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" font-family="-apple-system, Segoe UI, Roboto, sans-serif">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${yellow}" stop-opacity="0.35"/><stop offset="1" stop-color="${yellow}" stop-opacity="0"/>
      </linearGradient></defs>
      ${yTicks}${xTicks}${thresholdLine}${series}
    </svg>`;
}

// ---------------------------------------------------------------------------
// Ubicació de l'equip: mapa amb el punt i selector amb una creu al mig
// ---------------------------------------------------------------------------

// Leaflet es carrega només quan cal un mapa (amb hash d'integritat).
let leafletReady;
function loadLeaflet() {
  leafletReady ??= new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
    css.integrity = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=";
    css.crossOrigin = "";
    document.head.append(css);
    const js = document.createElement("script");
    js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    js.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
    js.crossOrigin = "";
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletReady = null; reject(new Error("leaflet")); };
    document.head.append(js);
  });
  return leafletReady;
}

// Capes: ortofoto de l'ICGC (Catalunya) i mapa d'OpenStreetMap.
function baseLayers(L) {
  return {
    "Satèl·lit": L.tileLayer("https://geoserveis.icgc.cat/servei/catalunya/mapa-base/wmts/orto/MON3857NW/{z}/{x}/{y}.png", {
      maxZoom: 20, maxNativeZoom: 19, attribution: "© Institut Cartogràfic i Geològic de Catalunya",
    }),
    "Mapa": L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20, maxNativeZoom: 19, attribution: "© OpenStreetMap",
    }),
  };
}

const PIN_HTML = `<svg viewBox="0 0 34 44" width="34" height="44"><path d="M17 1C8.2 1 1 8 1 16.6 1 28 17 43 17 43s16-15 16-26.4C33 8 25.8 1 17 1z" fill="#f5c518" stroke="#0f1f0c" stroke-width="2"/><path d="M19 7l-8 11h5l-2 9 8-11h-5z" fill="#0f1f0c"/></svg>`;
const DEFAULT_VIEW = { center: [41.75, 1.8], zoom: 8 }; // Catalunya, si no hi ha cap altra referència

const maps = { device: null, deviceMarker: null, picker: null, me: null };

async function renderLocation() {
  const device = state.selected;
  const has = device.lat !== null && device.lat !== undefined;
  $("locEmpty").hidden = has;
  $("deviceMap").hidden = !has;
  $("locCoords").hidden = !has;
  $("locDirections").hidden = !has;
  $("locSetButton").textContent = has ? "Canviar la ubicació" : "Marcar la ubicació";
  $("locWhen").textContent = "";
  if (!has) return;
  $("locCoords").textContent = `${device.lat.toFixed(6)}, ${device.lng.toFixed(6)}`;
  $("locDirections").href = `https://www.google.com/maps/dir/?api=1&destination=${device.lat},${device.lng}`;
  try {
    const L = await loadLeaflet();
    if (state.selected !== device) return;
    if (!maps.device) {
      maps.device = L.map("deviceMap", { zoomControl: true });
      const layers = baseLayers(L);
      layers["Satèl·lit"].addTo(maps.device);
      L.control.layers(layers, null, { position: "topright" }).addTo(maps.device);
      maps.deviceMarker = L.marker([device.lat, device.lng], {
        icon: L.divIcon({ className: "koni-pin", html: PIN_HTML, iconSize: [34, 44], iconAnchor: [17, 43] }),
      }).addTo(maps.device);
    }
    maps.device.invalidateSize();
    maps.device.setView([device.lat, device.lng], 17);
    maps.deviceMarker.setLatLng([device.lat, device.lng]);
  } catch {
    $("locCoords").textContent += " · no s'ha pogut carregar el mapa";
  }
}

function startingView(device) {
  if (device.lat !== null && device.lat !== undefined) return { center: [device.lat, device.lng], zoom: 17 };
  const near = state.devices.find((d) => d.farm_id === device.farm_id && d.lat !== null && d.lat !== undefined);
  return near ? { center: [near.lat, near.lng], zoom: 15 } : DEFAULT_VIEW;
}

async function openPicker() {
  const device = state.selected;
  let L;
  try {
    L = await loadLeaflet();
  } catch {
    return toast("No s'ha pogut carregar el mapa. Comprova la connexió.");
  }
  $("locPickerTitle").textContent = `On és ${deviceLabel(device)}?`;
  $("locPicker").hidden = false;
  document.body.style.overflow = "hidden";
  const view = startingView(device);
  if (!maps.picker) {
    maps.picker = L.map("pickerMap", { zoomControl: true });
    const layers = baseLayers(L);
    layers["Satèl·lit"].addTo(maps.picker);
    L.control.layers(layers, null, { position: "topright" }).addTo(maps.picker);
  }
  maps.picker.invalidateSize();
  maps.picker.setView(view.center, view.zoom);
  locateMe();
}

function locateMe() {
  if (!("geolocation" in navigator)) {
    $("locAccuracy").textContent = "Aquest mòbil no dona la ubicació. Mou el mapa fins al punt.";
    return;
  }
  $("locAccuracy").textContent = "Buscant la teva ubicació...";
  navigator.geolocation.getCurrentPosition((pos) => {
    if ($("locPicker").hidden) return;
    const here = [pos.coords.latitude, pos.coords.longitude];
    maps.picker.setView(here, 18);
    const L = window.L;
    if (maps.me) maps.me.setLatLng(here).setRadius(pos.coords.accuracy);
    else maps.me = L.circle(here, { radius: pos.coords.accuracy, color: "#3d8bff", weight: 2, fillOpacity: 0.15 }).addTo(maps.picker);
    $("locAccuracy").textContent = `Ets aquí (precisió ±${Math.round(pos.coords.accuracy)} m).`;
  }, (err) => {
    $("locAccuracy").textContent = err.code === err.PERMISSION_DENIED
      ? "No has donat permís d'ubicació. Mou el mapa fins al punt, o activa-la als ajustos del mòbil."
      : "No s'ha pogut obtenir la ubicació. Mou el mapa fins al punt.";
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
}

function closePicker() {
  $("locPicker").hidden = true;
  document.body.style.overflow = "";
}

$("locSetButton").addEventListener("click", openPicker);
$("locCancel").addEventListener("click", closePicker);
$("locMe").addEventListener("click", locateMe);
$("locSave").addEventListener("click", async () => {
  const device = state.selected;
  const { lat, lng } = maps.picker.getCenter();
  const values = { lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)), located_at: new Date().toISOString() };
  $("locSave").disabled = true;
  const { error } = await supabase.from("devices").update(values).eq("id", device.id);
  $("locSave").disabled = false;
  if (error) return toast("No s'ha pogut guardar la ubicació");
  Object.assign(device, values);
  markChanged(device, "location");
  closePicker();
  await renderLocation();
  toast("Ubicació guardada");
});

$("prevDevice").addEventListener("click", () => moveDevice(-1));
$("nextDevice").addEventListener("click", () => moveDevice(1));
function moveDevice(step) {
  const index = state.devices.findIndex((d) => d.id === state.selected?.id);
  const next = state.devices[index + step];
  if (next) go(next.id, { replace: true });
}

$("olderButton").addEventListener("click", () => { state.day += 1; refreshDevice(); });
$("newerButton").addEventListener("click", () => { state.day = Math.max(0, state.day - 1); refreshDevice(); });

// Ajustos de l'equip
$("saveSiteNameButton").addEventListener("click", async () => {
  const device = state.selected;
  const name = $("siteNameInput").value.trim();
  if (!name || name === device.name) return;
  const { error } = await supabase.from("devices").update({ name }).eq("id", device.id);
  if (error) return toast("No s'ha pogut guardar el nom");
  device.name = name;
  markChanged(device, "name");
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
  markChanged(device, "threshold");
  $("thresholdInput").value = fmt1(rounded);
  renderDevice();
  // Canviar l'avís no envia cap notificació: si ja s'està per sota, ho diem ara.
  const latest = state.latest;
  toast(latest && latest.kv < rounded
    ? `Avís a ${fmt1(rounded)} kV. Ara ja estàs per sota (${fmt1(latest.kv)} kV)`
    : `Avís a ${fmt1(rounded)} kV`);
});

// ---------------------------------------------------------------------------
// Menú i configuració
// ---------------------------------------------------------------------------

async function showConfig() {
  setTop({ title: "Configuració", back: true });
  document.title = "Configuració · PicaVolt";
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
      <a class="button" style="margin-top:8px" href="${whatsappUrl(`Hola! Sóc de ${farm.name}. Voldria un equip PicaVolt nou.`, SUPPORT_WHATSAPP)}" target="_blank" rel="noopener">Demanar un equip nou</a>
      <a class="button secondary" href="alta.html">Afegir un equip amb codi</a>`;
  }).join("");

  $("configView").innerHTML = `
    ${farmBlocks}

    <div class="section-title"><span class="label">Compte</span></div>
    <section class="card">
      ${user.email
        ? `<p><strong>Correu guardat</strong></p><p class="muted small">${EMAIL_LOGIN
            ? `Si canvies de mòbil, instal·la PicaVolt, toca «Ja tinc compte» i entra amb ${escapeHtml(user.email)}.`
            : `${escapeHtml(user.email)}. Si canvies de mòbil, demana a la família que et torni a convidar o escriu a PicaVolt.`}</p>`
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
    <a class="button secondary" href="${whatsappUrl("Hola! Tinc un dubte amb PicaVolt.", SUPPORT_WHATSAPP)}" target="_blank" rel="noopener">Escriure a PicaVolt per WhatsApp</a>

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
    const message = `Hola ${name}! T'he convidat a veure els equips PicaVolt de ${farm.name}. Obre aquest enllaç per instal·lar l'app: ${link} (codi ${pretty}, caduca en 7 dies)`;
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
  document.title = "Entrar · PicaVolt";
  showView("loginView");
  $("loginEmailStep").hidden = false;
  $("loginCodeStep").hidden = true;
  $("loginHelp").href = whatsappUrl("Hola! He canviat de mòbil i no puc entrar a PicaVolt. La referència del meu equip és PV-", SUPPORT_WHATSAPP);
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
      ? "No hi ha cap compte PicaVolt amb aquest correu. Comprova que està ben escrit."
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
  $("welcomeHelp").href = whatsappUrl("Hola! He canviat de mòbil i no puc entrar a PicaVolt. La referència del meu equip és PV-", SUPPORT_WHATSAPP);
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

// Estirar cap avall per recarregar la llista d'equips. Els llamps es van encenent mentre estires.
const PULL_TRIGGER = 70;
const pull = { startY: null, dist: 0, busy: false };
const menuVisible = () => !$("menuView").hidden && $("news").hidden;

function setPull(dist, animate = false) {
  pull.dist = dist;
  const ptr = $("ptr");
  ptr.style.transition = $("menuView").style.transition = animate ? "transform 0.2s" : "none";
  $("menuView").style.transform = dist ? `translateY(${dist}px)` : "";
  ptr.style.top = `${document.querySelector(".topbar").offsetHeight}px`;
  ptr.style.transform = `translateY(${dist - 56}px)`;
  ptr.hidden = dist === 0 && !pull.busy;
  const lit = Math.min(3, Math.floor((dist / PULL_TRIGGER) * 3));
  ptr.querySelectorAll("i").forEach((el, i) => el.classList.toggle("on", i < lit));
}

window.addEventListener("touchstart", (e) => {
  if (pull.busy || !menuVisible() || window.scrollY > 0 || e.touches.length !== 1) return;
  pull.startY = e.touches[0].clientY;
}, { passive: true });

window.addEventListener("touchmove", (e) => {
  if (pull.startY === null) return;
  const dy = e.touches[0].clientY - pull.startY;
  if (dy <= 0 || window.scrollY > 0) return setPull(0);
  e.preventDefault();
  setPull(Math.min(110, dy * 0.5));
}, { passive: false });

window.addEventListener("touchend", async () => {
  if (pull.startY === null) return;
  pull.startY = null;
  if (pull.dist < PULL_TRIGGER) return setPull(0, true);
  pull.busy = true;
  $("ptr").querySelector(".spinner").classList.remove("manual");
  setPull(56, true);
  try {
    await loadDevices();
    await loadSummaries();
    renderMenu();
  } catch {
    toast("No s'han pogut actualitzar les dades. Comprova la cobertura.");
  }
  pull.busy = false;
  $("ptr").querySelector(".spinner").classList.add("manual");
  setPull(0, true);
});

setInterval(() => {
  if (document.visibilityState !== "visible" || !state.devices.length) return;
  if (state.selected && state.day === 0) refreshDevice();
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

  renderLegend();

  try {
    state.session = await getSession();
    if (state.session) await loadDevices();
  } catch {
    window.koniOffline?.();
    return;
  }
  if ($("offline").hidden === false) return; // ja ha saltat el temps d'espera
  window.koniLoaded = true;
  $("loading").hidden = true;

  if (!state.session || !state.farms.length) {
    // ?entrar (des de l'alta quan l'equip ja té propietari) obre directament «Entrar amb el correu»
    if (new URLSearchParams(location.search).has("entrar")) history.replaceState(null, "", `${location.pathname}#entrar`);
    await route();
    return;
  }

  // Avisos: estat en aquest mòbil (per a l'avís de la pantalla principal) i subscripció al dia
  state.push = await pushStatus().catch(() => "unsupported");
  syncPush();

  // QR de l'etiqueta: ?equip=PV-XXXXX obre aquell equip
  const params = new URLSearchParams(location.search);
  // Les etiquetes d'abans del canvi de nom porten KONI-XXXXX: ara l'equip es diu PV-XXXXX
  const byCode = params.get("equip")?.toUpperCase().replace(/^KONI-/, "PV-");
  if (byCode) {
    const device = state.devices.find((d) => d.code === byCode);
    history.replaceState(null, "", location.pathname + (device ? `#${device.id}` : ""));
    if (!device) toast("Aquest equip no és de cap de les teves finques");
  }
  await route();
})();
