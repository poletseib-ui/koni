// KONI · Simulador (només local). Parla amb tools/sim/server.mjs.
import QRCode from "https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm";

const $ = (id) => document.getElementById(id);

const STEP_TEXT = {
  creat: ["Equip creat a Supabase", "Codi visible, token i codi d'alta desats a tools/devices/."],
  token: ["Token carregat al TTGO", "A la realitat: connectar per USB i gravar el token (ho farem amb el firmware nou)."],
  banc: ["Prova de banc", "Prem el botó del TTGO virtual: s'ha de rebre una lectura a Supabase."],
  etiqueta: ["Etiqueta enganxada a l'equip", "QR amb el codi de l'equip (identificació)."],
  targeta: ["Targeta d'alta a la caixa", "QR d'un sol ús per al client."],
  empaquetat: ["Empaquetat i enviat", ""],
};

let devices = [];
let steps = [];
let selected = location.hash.slice(1) || null;
let autoTimer = null;
let autoNextAt = 0;
let refreshing = false;

const fmtKv = (v) => (v === null || v === undefined ? "—" : `${Number(v).toLocaleString("ca-ES", { maximumFractionDigits: 1 })} kV`);
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString("ca-ES", { dateStyle: "short", timeStyle: "medium" }) : "—");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const base = () => $("baseSelect").value;
const webBase = () => (base() === "local" ? "http://localhost:5500/" : "https://poletseib-ui.github.io/koni/");

async function api(path, options = {}) {
  const res = await fetch(`/api/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function stateOf(d) {
  if (!d.db) return ["No és a Supabase", "grey"];
  if (d.db.claimed_at) return ["Donat d'alta", "green"];
  if (d.prep?.sim && steps.every((s) => d.prep.steps?.[s])) return ["Preparat", "blue"];
  if (d.prep?.sim) return ["Preparant", "amber"];
  return ["Sense alta", "grey"];
}

// --- Llista ------------------------------------------------------------------

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  $("listStatus").textContent = "Actualitzant...";
  try {
    ({ devices, steps } = await api("devices"));
    renderList();
    renderDetail();
    $("listStatus").textContent = `Actualitzat ${new Date().toLocaleTimeString("ca-ES")}`;
  } catch (err) {
    $("listStatus").textContent = `Error: ${err.message}`;
  } finally {
    refreshing = false;
  }
}

function renderList() {
  $("deviceList").innerHTML = devices
    .map((d) => {
      const [label, color] = stateOf(d);
      return `<li class="${d.code === selected ? "active" : ""}" data-code="${esc(d.code)}">
        <div><strong>${esc(d.code)}</strong>${d.prep?.sim ? ' <span class="muted small">simulat</span>' : ""}
          <div class="muted small">${esc(d.db?.farm_name ? `${d.db.farm_name} · ${d.db.name ?? ""}` : "")}</div></div>
        <div class="right"><span class="pill ${color}">${label}</span><div class="small">${fmtKv(d.db?.last_kv)}</div></div>
      </li>`;
    })
    .join("") || `<li class="muted">Cap equip encara.</li>`;
}

$("deviceList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-code]");
  if (!li) return;
  select(li.dataset.code);
});

function select(code) {
  if (selected !== code) stopAuto();
  selected = code;
  location.hash = code;
  $("log").innerHTML = "";
  renderList();
  renderDetail(true);
}

// --- Detall ------------------------------------------------------------------

let lastQrFor = null;

async function renderDetail(force = false) {
  const d = devices.find((x) => x.code === selected);
  $("detail").hidden = !d;
  $("empty").hidden = !!d;
  if (!d) return;

  const [label, color] = stateOf(d);
  $("dCode").textContent = d.code;
  $("dState").textContent = label;
  $("dState").className = `pill ${color}`;
  $("deleteButton").hidden = !d.prep?.sim;
  $("ttgoCode").textContent = d.code;

  // Passos de preparació
  const prepSteps = d.prep?.steps ?? {};
  $("steps").innerHTML = steps
    .map((s) => {
      const done = !!prepSteps[s];
      const auto = s === "creat" || s === "banc";
      const [title, help] = STEP_TEXT[s];
      return `<li class="${done ? "done" : ""}">
        <label class="step">
          <input type="checkbox" data-step="${s}" ${done ? "checked" : ""} ${auto || !d.prep?.sim ? "disabled" : ""}>
          <span><strong>${title}</strong>${help ? `<br><span class="muted small">${help}</span>` : ""}
          ${done ? `<br><span class="muted small">${fmtWhen(prepSteps[s])}</span>` : ""}</span>
        </label>
      </li>`;
    })
    .join("");
  if (!d.prep?.sim) {
    $("steps").insertAdjacentHTML("beforeend", `<li class="muted small">Equip creat fora del simulador: la preparació no es controla aquí.</li>`);
  }
  $("printLink").href = `print.html?code=${encodeURIComponent(d.code)}&base=${base()}`;

  // Client
  const claimed = !!d.db?.claimed_at;
  $("clientPending").hidden = claimed;
  $("clientDone").hidden = !claimed;
  $("appLink").href = webBase();
  if (claimed) {
    $("clientFacts").innerHTML = `
      <dt>Finca</dt><dd>${esc(d.db.farm_name)}</dd>
      <dt>Equip</dt><dd>${esc(d.db.name)}</dd>
      <dt>Avís per sota de</dt><dd>${fmtKv(d.db.threshold_kv)}</dd>
      <dt>Membres</dt><dd>${esc(d.db.n_members)}</dd>
      <dt>Última lectura</dt><dd>${fmtKv(d.db.last_kv)} · ${fmtWhen(d.db.last_at)}</dd>
      <dt>Lectures</dt><dd>${esc(d.db.n_readings)}</dd>`;
    renderMoveOptions(d);
  } else if (force || lastQrFor !== `${d.code}|${base()}`) {
    lastQrFor = `${d.code}|${base()}`;
    try {
      const card = await api(`devices/${d.code}/card?base=${base()}`);
      await QRCode.toCanvas($("altaQr"), card.altaUrl, { width: 220, margin: 1 });
      $("altaLink").href = card.altaUrl;
      $("altaNote").textContent = base() === "local"
        ? "Web local: només funciona en aquest ordinador (el mòbil no hi arriba)."
        : "Web publicada: funciona també des del mòbil.";
    } catch (err) {
      $("altaNote").textContent = `Error: ${err.message}`;
    }
  }
}

$("steps").addEventListener("change", async (e) => {
  const step = e.target.dataset.step;
  if (!step) return;
  try {
    await api(`devices/${selected}/step`, { method: "POST", body: { step, done: e.target.checked } });
    if (step === "token") log(e.target.checked ? "Token gravat al TTGO (simulat)." : "Token esborrat del TTGO.");
  } catch (err) {
    alertLog(err.message);
  }
  refresh();
});

// --- Moure un equip a una altra finca ----------------------------------------------

let farms = null;       // es carreguen la primera vegada que cal (la consulta és lenta)
let farmsLoading = null;

async function loadFarms(force = false) {
  if (farms && !force) return farms;
  farmsLoading ??= api("farms").then((r) => (farms = r.farms)).finally(() => (farmsLoading = null));
  return farmsLoading;
}

function farmLabel(f) {
  const owner = f.members.find((m) => m.role === "owner");
  const who = owner ? (owner.name || "propietari sense nom") + (owner.email ? " ✉" : "") : "sense propietari";
  const n = f.devices.length;
  return `${f.name} · ${n} ${n === 1 ? "equip" : "equips"}${n ? ` (${f.devices.join(", ")})` : ""} · ${who}`;
}

async function renderMoveOptions(d) {
  const select = $("moveFarm");
  if (select.dataset.for === `${d.code}|${d.db.farm_id}` && farms) return;
  select.dataset.for = `${d.code}|${d.db.farm_id}`;
  try {
    const list = await loadFarms();
    if (selected !== d.code) return;
    select.innerHTML = `<option value="">Tria la finca de destí...</option>` + list
      .map((f) => `<option value="${esc(f.id)}" ${f.id === d.db.farm_id ? "disabled" : ""}>${esc(farmLabel(f))}${f.id === d.db.farm_id ? " (ara)" : ""}</option>`)
      .join("");
  } catch (err) {
    select.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
  }
}

$("moveButton").addEventListener("click", async () => {
  const d = devices.find((x) => x.code === selected);
  const farmId = $("moveFarm").value;
  if (!d || !farmId) return alert("Tria la finca de destí.");
  const target = farms.find((f) => f.id === farmId);
  const drop = $("moveDrop").checked;
  if (!confirm(`Moure ${d.code} de «${d.db.farm_name}» a «${target.name}»?`
    + (drop ? `\n\nSi «${d.db.farm_name}» queda sense equips, s'esborrarà.` : ""))) return;
  $("moveButton").disabled = true;
  $("moveNote").textContent = "Movent...";
  try {
    const r = await api(`devices/${d.code}/move`, { method: "POST", body: { farmId, dropEmpty: drop } });
    $("moveNote").textContent = `Fet: ${d.code} ara és a «${r.farm_name}».`;
    log(`Equip mogut a «${r.farm_name}».`);
    await loadFarms(true);
    $("moveFarm").dataset.for = "";
    await refresh();
  } catch (err) {
    $("moveNote").textContent = `Error: ${err.message}`;
  } finally {
    $("moveButton").disabled = false;
  }
});

// --- TTGO virtual ------------------------------------------------------------

function setLed(state, msg) {
  $("led").className = `led ${state}`;
  $("ttgoMsg").textContent = msg;
}

function log(text, cls = "") {
  $("log").insertAdjacentHTML("afterbegin", `<li class="${cls}"><span class="muted small">${new Date().toLocaleTimeString("ca-ES")}</span> ${esc(text)}</li>`);
}
const alertLog = (text) => log(text, "error");

$("kvRange").addEventListener("input", () => ($("kvLabel").textContent = fmtKv($("kvRange").value)));
document.querySelectorAll(".chip").forEach((b) =>
  b.addEventListener("click", () => {
    $("kvRange").value = b.dataset.kv;
    $("kvLabel").textContent = fmtKv(b.dataset.kv);
  }),
);

let sending = false;
async function press(source = "botó") {
  if (!selected || sending) return;
  sending = true;
  $("pressButton").disabled = true;
  const v = Number($("kvRange").value);
  try {
    setLed("amber", "Engegant i mesurant...");
    await new Promise((r) => setTimeout(r, 1200));
    setLed("amber", "Enviant...");
    const result = await api(`devices/${selected}/reading`, {
      method: "POST",
      body: { v, b: Number($("battery").value), r: Number($("rssi").value) },
    });
    if (result.status === 200) {
      setLed("green", `Enviat ${fmtKv(v)}`);
      log(`${source}: ${fmtKv(v)} enviat → HTTP 200`);
    } else {
      setLed("red", `Error HTTP ${result.status}`);
      alertLog(`${source}: HTTP ${result.status} ${result.response}`);
    }
  } catch (err) {
    setLed("red", "Error");
    alertLog(`${source}: ${err.message}`);
  } finally {
    sending = false;
    $("pressButton").disabled = false;
    setTimeout(() => setLed("", "En repòs"), 4000);
    refresh();
  }
}
$("pressButton").addEventListener("click", () => press("Botó"));

function stopAuto() {
  clearInterval(autoTimer);
  autoTimer = null;
  $("autoToggle").checked = false;
  $("autoNext").textContent = "";
}

function startAuto() {
  clearInterval(autoTimer);
  const every = Number($("autoEvery").value) * 1000;
  autoNextAt = Date.now() + every;
  autoTimer = setInterval(() => {
    const left = Math.max(0, Math.round((autoNextAt - Date.now()) / 1000));
    $("autoNext").textContent = `pròxima en ${left} s`;
    if (Date.now() >= autoNextAt) {
      autoNextAt = Date.now() + every;
      press("Automàtic");
    }
  }, 1000);
}

$("autoToggle").addEventListener("change", () => ($("autoToggle").checked ? startAuto() : stopAuto()));
$("autoEvery").addEventListener("change", () => $("autoToggle").checked && startAuto());

// --- Accions generals ----------------------------------------------------------

$("newDeviceButton").addEventListener("click", async () => {
  $("newDeviceButton").disabled = true;
  $("listStatus").textContent = "Creant equip a Supabase...";
  try {
    const { code } = await api("devices", { method: "POST" });
    selected = code;
    location.hash = code;
    $("log").innerHTML = "";
    await refresh();
  } catch (err) {
    $("listStatus").textContent = `Error: ${err.message}`;
  } finally {
    $("newDeviceButton").disabled = false;
  }
});

$("deleteButton").addEventListener("click", async () => {
  if (!confirm(`Esborrar ${selected}, les seves lectures, la finca (si queda buida) i el client de prova?`)) return;
  try {
    await api(`devices/${selected}`, { method: "DELETE" });
    stopAuto();
    selected = null;
    history.replaceState(null, "", location.pathname);
    await refresh();
  } catch (err) {
    alertLog(err.message);
  }
});

$("refreshButton").addEventListener("click", refresh);
$("baseSelect").addEventListener("change", () => {
  localStorage.setItem("koni-sim-base", base());
  renderDetail(true);
});
$("baseSelect").value = localStorage.getItem("koni-sim-base") || "public";

refresh();
setInterval(refresh, 15000);
