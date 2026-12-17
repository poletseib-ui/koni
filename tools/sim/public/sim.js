// PicaVolt · Gestió d'equips (només local; abans «Simulador»). Parla amb tools/sim/server.mjs.
import QRCode from "https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm";

const $ = (id) => document.getElementById(id);

const STEP_TEXT = {
  creat: ["Equip creat a Supabase", "Codi visible, token i codi d'alta desats a tools/devices/."],
  token: ["Firmware i token carregats al TTGO", ""], // l'ajuda la posa tokenHelp()
  banc: ["Prova de banc", "Prem el botó del TTGO virtual: s'ha de rebre una lectura a Supabase."],
  etiqueta: ["Etiqueta enganxada a l'equip", "QR amb el codi de l'equip (identificació)."],
  targeta: ["Targeta d'alta a la caixa", "QR d'un sol ús per al client."],
  empaquetat: ["Empaquetat i enviat", ""],
};

let devices = [];
let steps = [];
let selected = location.hash.slice(1) || null;
let autoTimer = null;
let refreshing = false;

const fmtKv = (v) => (v === null || v === undefined ? "—" : `${Number(v).toLocaleString("ca-ES", { maximumFractionDigits: 1 })} kV`);
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString("ca-ES", { dateStyle: "short", timeStyle: "medium" }) : "—");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const base = () => $("baseSelect").value;
const webBase = () => (base() === "local" ? "http://localhost:5500/" : "https://poletseib-ui.github.io/picavolt/");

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

// La preparació es controla aquí si l'equip s'ha creat al simulador o s'ha carregat amb tools/carregar.ps1
const tracked = (d) => !!(d.prep?.sim || d.prep?.ttgo);

function stateOf(d) {
  if (!d.db) return ["No és a Supabase", "grey"];
  if (d.db.blocked_at) return ["Bloquejat", "red"];
  if (d.db.claimed_at) return ["Donat d'alta", "green"];
  if (tracked(d) && steps.every((s) => d.prep.steps?.[s])) return ["Preparat", "blue"];
  if (tracked(d)) return ["Preparant", "amber"];
  return ["Sense alta", "grey"];
}

const loadCommand = (code) => `powershell -ExecutionPolicy Bypass -File tools\\carregar.ps1 ${code}`;

// Ajuda del pas 2: l'ordre per carregar el TTGO real i, si ja s'ha fet, el resultat de la prova
function tokenHelp(d) {
  const t = d.prep?.ttgo;
  const done = t
    ? `<br><span class="muted small">TTGO carregat: firmware ${esc(t.fw)} · ${esc(t.xarxa || "xarxa ?")}${t.rssi ? ` · ${esc(t.rssi)} dBm` : ""}</span>`
    : "";
  return `<br><span class="muted small">TTGO real: connecta'l per USB amb la SIM posada i executa a la carpeta koni:</span>
    <span class="cmd"><code>${esc(loadCommand(d.code))}</code><button type="button" class="small secondary" data-copy="${esc(loadCommand(d.code))}">Copiar</button></span>
    <span class="muted small">Es marca sol quan la prova de banc va bé. Amb el TTGO virtual, marca'l a mà.</span>${done}`;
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
        <div><strong>${esc(d.code)}</strong>${d.prep?.ttgo ? ' <span class="muted small">TTGO</span>' : d.prep?.sim ? ' <span class="muted small">simulat</span>' : ""}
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
  $("deleteButton").hidden = false;
  $("blockButton").hidden = !d.db;
  $("blockButton").textContent = d.db?.blocked_at ? "Desbloquejar equip" : "Bloquejar equip";
  $("blockNote").hidden = !d.db?.blocked_at;
  $("blockNote").textContent = d.db?.blocked_at
    ? `Bloquejat des de ${fmtWhen(d.db.blocked_at)}${d.db.block_reason ? ` · ${d.db.block_reason}` : ""}. `
      + "Les lectures es desen, però la finca no les veu ni rep avisos."
    : "";
  $("ttgoCode").textContent = d.code;
  if (fw.code !== d.code) fwReset(d);

  // Passos de preparació
  const prepSteps = d.prep?.steps ?? {};
  $("steps").innerHTML = steps
    .map((s) => {
      const done = !!prepSteps[s];
      const auto = s === "creat" || s === "banc";
      const [title, help] = STEP_TEXT[s];
      return `<li class="${done ? "done" : ""}">
        <label class="step">
          <input type="checkbox" data-step="${s}" ${done ? "checked" : ""} ${auto || !tracked(d) ? "disabled" : ""}>
          <span><strong>${title}</strong>${help ? `<br><span class="muted small">${help}</span>` : ""}${s === "token" ? tokenHelp(d) : ""}
          ${done ? `<br><span class="muted small">${fmtWhen(prepSteps[s])}</span>` : ""}</span>
        </label>
      </li>`;
    })
    .join("");
  if (!tracked(d)) {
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
    if (force || peopleFor !== d.code) loadPeople(d.code);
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

// --- Persones de la finca: recuperar l'accés d'una persona o treure-la ---
let peopleFor = null;
const ROLE = { owner: "Propietari", member: "Membre" };

async function loadPeople(code) {
  peopleFor = code;
  $("recoverBox").hidden = true;
  $("peopleRows").innerHTML = `<tr><td class="muted small">Carregant...</td></tr>`;
  try {
    const { people } = await api(`devices/${code}/people`);
    if (peopleFor !== code) return;
    const owners = people.filter((p) => p.role === "owner").length;
    $("peopleRows").innerHTML = people.length ? people.map((p) => `
      <tr>
        <td><strong>${esc(p.display_name || "Sense nom")}</strong> · ${ROLE[p.role] ?? esc(p.role)}<br>
          <span class="muted small">${p.email_hint ? `Correu ${esc(p.email_hint)}` : "Sense correu"}
          · entra ${fmtWhen(p.joined_at)} · últim accés ${fmtWhen(p.last_sign_in_at)}${p.pending ? " · <strong>té un enllaç pendent</strong>" : ""}</span></td>
        <td class="acts">
          <button class="small" type="button" data-recover="${esc(p.user_id)}" data-name="${esc(p.display_name || "")}">Recuperar</button>
          <button class="small danger" type="button" data-remove="${esc(p.user_id)}" data-name="${esc(p.display_name || "aquesta persona")}"
            data-last="${p.role === "owner" && owners === 1 ? "1" : ""}">Treure</button>
        </td>
      </tr>`).join("") : `<tr><td class="muted small">No hi ha ningú a la finca.</td></tr>`;
  } catch (err) {
    $("peopleRows").innerHTML = `<tr><td class="small">Error: ${esc(err.message)}</td></tr>`;
  }
}

$("peopleRows").addEventListener("click", async (e) => {
  const rec = e.target.closest("[data-recover]");
  const rem = e.target.closest("[data-remove]");
  const code = peopleFor;
  if (rec) {
    rec.disabled = true;
    try {
      const r = await api(`devices/${code}/people/${rec.dataset.recover}/recover?base=${base()}`, { method: "POST" });
      $("recoverTitle").textContent = `Recuperar ${r.name} · entrarà com a ${ROLE[r.role]?.toLowerCase() ?? r.role}`;
      await QRCode.toCanvas($("recoverQr"), r.link, { width: 220, margin: 1 });
      $("recoverMsg").value = r.message;
      $("recoverWa").href = `https://wa.me/?text=${encodeURIComponent(r.message)}`;
      $("recoverBox").hidden = false;
      $("recoverBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
      await loadPeople(code).then(() => ($("recoverBox").hidden = false));
    } catch (err) {
      alert(`No s'ha pogut crear l'enllaç: ${err.message}`);
    } finally {
      rec.disabled = false;
    }
  }
  if (rem) {
    const warn = rem.dataset.last ? "\n\nATENCIÓ: és l'únic propietari. La finca es quedarà sense ningú que pugui treure membres." : "";
    if (!confirm(`Treure ${rem.dataset.name} de la finca? Deixarà de veure els equips i de rebre avisos.${warn}`)) return;
    try {
      await api(`devices/${code}/people/${rem.dataset.remove}`, { method: "DELETE" });
      await loadPeople(code);
    } catch (err) {
      alert(`No s'ha pogut treure: ${err.message}`);
    }
  }
});

$("recoverCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("recoverMsg").value); $("recoverCopy").textContent = "Copiat ✓"; }
  catch { $("recoverMsg").select(); $("recoverCopy").textContent = "Ctrl+C"; }
  setTimeout(() => ($("recoverCopy").textContent = "Copiar el missatge"), 2500);
});
$("recoverClose").addEventListener("click", () => { $("recoverBox").hidden = true; $("recoverMsg").value = ""; });

$("steps").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-copy]");
  if (!button) return;
  e.preventDefault(); // dins del <label>: que no marqui la casella
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = "Copiat ✓";
  } catch {
    // Sense permís per copiar: deixa l'ordre seleccionada per fer Ctrl+C
    const range = document.createRange();
    range.selectNodeContents(button.previousElementSibling);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    button.textContent = "Ctrl+C";
  }
  setTimeout(() => (button.textContent = "Copiar"), 2500);
});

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

// --- Bloquejar un equip (impagament o incidència) -------------------------------------

async function toggleBlock(code, blockedNow) {
  let body;
  if (blockedNow) {
    if (!confirm(`Desbloquejar ${code}?\n\nLa finca tornarà a veure les lectures (també les d'aquests dies) i a rebre avisos.`)) return false;
    body = { blocked: false };
  } else {
    const reason = prompt(`Bloquejar ${code}\n\nL'equip continuarà enviant i es desaran les lectures, però la finca no les veurà `
      + "ni rebrà avisos: veurà «Equip desactivat, parla amb PicaVolt».\n\nMotiu (només el veus tu):", "Impagament");
    if (reason === null) return false;
    body = { blocked: true, reason };
  }
  await api(`devices/${code}/block`, { method: "POST", body });
  return true;
}

$("blockButton").addEventListener("click", async () => {
  const d = devices.find((x) => x.code === selected);
  if (!d?.db) return;
  $("blockButton").disabled = true;
  try {
    if (await toggleBlock(d.code, !!d.db.blocked_at)) {
      log(d.db.blocked_at ? "Equip desbloquejat." : "Equip bloquejat.");
      dash = null;
      await refresh();
    }
  } catch (err) {
    alertLog(err.message);
  } finally {
    $("blockButton").disabled = false;
  }
});

// --- Tauler: com van tots els equips -------------------------------------------------

let dash = null;          // última resposta de /api/dashboard
let dashFilter = "incid";
let dashLoading = false;

const hoursSince = (iso, now) => (iso ? (now - new Date(iso)) / 3600_000 : Infinity);
const ago = (h) => (h < 1 ? "fa menys d'1 h" : h < 48 ? `fa ${Math.round(h)} h` : `fa ${Math.round(h / 24)} dies`);
const fwNum = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? "") ? v.split(".").map(Number) : null);
const fwNewer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };

// Què passa amb un equip: llista d'incidències amb el nivell (error, warn, info)
function issuesOf(d, now, latestFw) {
  const out = [];
  const add = (level, text) => out.push({ level, text });
  if (d.blocked_at) add("blocked", `Bloquejat ${ago(hoursSince(d.blocked_at, now))}${d.block_reason ? ` · ${d.block_reason}` : ""}`);
  if (!d.claimed_at) {
    add("stock", "Sense alta (a l'estoc o en camí)");
    return out;
  }
  const sinceClaim = hoursSince(d.claimed_at, now);
  const neverSent = !d.last_at || new Date(d.last_at) < new Date(d.claimed_at);
  if (neverSent) {
    add(sinceClaim > 24 ? "error" : "warn", `Donat d'alta ${ago(sinceClaim)} i encara no ha enviat cap lectura`);
  } else {
    const h = hoursSince(d.last_seen_at ?? d.last_at, now);
    if (h > 48) add("error", `Sense dades ${ago(h)}`);
    else if (h > 24) add("warn", `Sense dades ${ago(h)}`);
    const kv = Number(d.last_kv);
    const threshold = Number(d.threshold_kv ?? DEFAULT_THRESHOLD_KV);
    if (kv < 0.5) add("warn", `Fil sense tensió (${fmtKv(kv)})`);
    else if (kv < threshold) add("warn", `Tensió baixa: ${fmtKv(kv)} (avís ${fmtKv(threshold)})`);
    if (d.last_rssi !== null && d.last_rssi < -100) add("warn", `Cobertura feble (${d.last_rssi} dBm)`);
  }
  if (Number(d.unsent) > 0) add("warn", `${d.unsent} ${Number(d.unsent) === 1 ? "avís" : "avisos"} sense enviar al mòbil`);
  if (Number(d.n_push) === 0) add("info", "Ningú de la finca té els avisos activats");
  const v = fwNum(d.fw_version);
  if (v && latestFw && fwNewer(latestFw, v)) add("info", `Firmware antic (${d.fw_version})`);
  return out;
}

const SEV_ORDER = { error: 0, warn: 1, blocked: 2, info: 3, ok: 4, stock: 5 };
function severityOf(issues) {
  for (const level of ["error", "warn", "blocked"]) if (issues.some((i) => i.level === level)) return level;
  if (issues.some((i) => i.level === "stock")) return "stock";
  return "ok";
}
const SEV_PILL = {
  error: ["Falla", "red"], warn: ["Atenció", "amber"], blocked: ["Bloquejat", "red"], ok: ["Bé", "green"], stock: ["Estoc", "grey"],
};

async function loadDashboard() {
  if (dashLoading) return;
  dashLoading = true;
  $("dashStatus").textContent = "Actualitzant...";
  try {
    dash = await api("dashboard");
    renderDashboard();
    $("dashStatus").textContent = `Actualitzat ${new Date().toLocaleTimeString("ca-ES")}`;
  } catch (err) {
    $("dashStatus").textContent = `Error: ${err.message}`;
  } finally {
    dashLoading = false;
  }
}

function renderDashboard() {
  if (!dash) return;
  const now = new Date(dash.server_time);
  const fws = dash.devices.map((d) => fwNum(d.fw_version)).filter(Boolean);
  const latestFw = fws.reduce((a, b) => (!a || fwNewer(b, a) ? b : a), null);
  const rows = dash.devices.map((d) => {
    const issues = issuesOf(d, now, latestFw);
    return { d, issues, sev: severityOf(issues) };
  }).sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev] || a.d.code.localeCompare(b.d.code));

  const count = (sev) => rows.filter((r) => r.sev === sev).length;
  const installed = rows.filter((r) => r.d.claimed_at).length;
  $("kpis").innerHTML = [
    ["", dash.devices.length, "Equips en total"],
    ["", installed, "Donats d'alta"],
    ["green", count("ok"), "Funcionen bé"],
    ["red", count("error"), "Fallen"],
    ["amber", count("warn"), "Necessiten atenció"],
    ["red", count("blocked"), "Bloquejats"],
    ["", count("stock"), "A l'estoc"],
  ].map(([cls, n, label]) => `<div class="kpi ${cls}"><b>${n}</b><span>${label}</span></div>`).join("");

  const shown = rows.filter((r) =>
    dashFilter === "all" ? true
    : dashFilter === "blocked" ? !!r.d.blocked_at
    : r.sev === "error" || r.sev === "warn");
  $("dashRows").innerHTML = shown.map(({ d, issues, sev }) => {
    const [label, color] = SEV_PILL[sev];
    const lastH = hoursSince(d.last_at, now);
    return `<tr class="sev-${sev}">
      <td><span class="pill ${color}">${label}</span></td>
      <td><strong>${esc(d.code)}</strong><div class="muted small">${esc(d.name ?? "")}</div></td>
      <td>${esc(d.farm_name ?? "—")}</td>
      <td>${issues.length ? `<ul class="issues">${issues.map((i) => `<li class="${i.level}">${esc(i.text)}</li>`).join("")}</ul>` : '<span class="muted">Tot bé</span>'}</td>
      <td>${d.last_at ? `${fmtKv(d.last_kv)}<div class="muted small">${ago(lastH)}</div>` : "—"}</td>
      <td>${d.last_rssi ?? "—"}${d.last_rssi !== null && d.last_rssi !== undefined ? " dBm" : ""}</td>
      <td>${esc(d.n24)} / ${esc(d.n7d)}</td>
      <td>${esc(d.fw_version ?? "—")}</td>
      <td>${d.claimed_at ? `${esc(d.n_push)} / ${esc(d.n_members)}` : "—"}</td>
      <td class="actions">
        <button type="button" class="small secondary" data-open="${esc(d.code)}">Obrir</button>
        <button type="button" class="small ${d.blocked_at ? "secondary" : "danger"}" data-block="${esc(d.code)}" data-blocked="${d.blocked_at ? 1 : 0}">${d.blocked_at ? "Desbloquejar" : "Bloquejar"}</button>
        <button type="button" class="small danger" data-delete="${esc(d.code)}" data-farm="${esc(d.farm_name ?? "")}" title="Esborrar l'equip">Esborrar</button>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="10" class="muted">${dashFilter === "incid" ? "Cap incidència: tots els equips donats d'alta funcionen bé. ✅" : "Cap equip."}</td></tr>`;

  $("dashAlerts").innerHTML = dash.alerts.map((a) => `<li>
      <span class="when">${fmtWhen(a.created_at)}</span>
      <strong>${esc(a.code)}</strong>
      <span>${esc(a.title ?? a.reason)}</span>
      <span class="${a.pushed_at ? "muted" : "error-text"}" style="margin-left:auto">${a.pushed_at ? "enviat" : "sense enviar"}</span>
    </li>`).join("") || `<li class="muted">Encara no hi ha avisos.</li>`;
}

$("dashFilters").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  dashFilter = b.dataset.filter;
  document.querySelectorAll("#dashFilters button").forEach((x) => x.classList.toggle("active", x === b));
  renderDashboard();
});

$("dashRows").addEventListener("click", async (e) => {
  const open = e.target.closest("[data-open]");
  if (open) {
    showTab("equips");
    return select(open.dataset.open);
  }
  const del = e.target.closest("[data-delete]");
  if (del) {
    del.disabled = true;
    try {
      if (await deleteDevice(del.dataset.delete, del.dataset.farm)) {
        if (selected === del.dataset.delete) {
          selected = null;
          history.replaceState(null, "", location.pathname);
        }
        await loadDashboard();
        refresh();
      }
    } catch (err) {
      alert(err.message);
    } finally {
      del.disabled = false;
    }
    return;
  }
  const b = e.target.closest("[data-block]");
  if (!b) return;
  b.disabled = true;
  try {
    if (await toggleBlock(b.dataset.block, b.dataset.blocked === "1")) {
      await loadDashboard();
      refresh();
    }
  } catch (err) {
    alert(err.message);
  } finally {
    b.disabled = false;
  }
});

// --- Pestanyes -------------------------------------------------------------------

let tab = localStorage.getItem("koni-sim-tab") || "equips";
function showTab(name) {
  tab = name;
  localStorage.setItem("koni-sim-tab", name);
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $("tabEquips").hidden = name !== "equips";
  $("tabTauler").hidden = name !== "tauler";
  if (name === "tauler") loadDashboard();
}
$("tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) showTab(b.dataset.tab);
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

// Fa el mateix que el firmware (firmware/ESTRATEGIA.md):
//   - mesura cada hora (rellotge simulat) i guarda la lectura;
//   - envia a les 8:00 i les 14:00 (prog);
//   - envia abans (extra) si canvia >= 2 kV respecte a l'últim enviat,
//     o si l'últim enviat era >= llindar i ara és per sota;
//   - el botó és un reinici manual: mesura i envia (boot).
// El temps real de cada lectura es fa servir per a "a" (segons des de la mesura).

const SEND_HOURS = [8, 14];
const CHANGE_KV = 2;
const DEFAULT_THRESHOLD_KV = 3; // el mateix que l'app

const fw = { code: null, clock: null, pending: [], lastSent: null, threshold: null, retry: null };

function fwReset(d) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  fw.code = d?.code ?? null;
  fw.clock = now;
  fw.pending = [];
  fw.retry = null;
  fw.lastSent = d?.db?.last_kv === null || d?.db?.last_kv === undefined ? null : Number(d.db.last_kv);
  fw.threshold = d?.db ? Number(d.db.threshold_kv ?? DEFAULT_THRESHOLD_KV) : null;
  fwRender();
}

function fwRender() {
  const c = fw.clock;
  $("simClock").textContent = c
    ? c.toLocaleString("ca-ES", { weekday: "short", hour: "2-digit", minute: "2-digit" })
    : "—";
  $("fwPending").textContent = fw.pending.length
    ? `${fw.pending.length} (${fw.pending.map((p) => fmtKv(p.v)).join(", ")})`
    : "0";
  $("fwLastSent").textContent = fmtKv(fw.lastSent);
  $("fwThreshold").textContent = fmtKv(fw.threshold);
}

function nextSeq(code) {
  const key = `koni-sim-seq-${code}`;
  const n = Number(localStorage.getItem(key) || 0) + 1;
  localStorage.setItem(key, String(n));
  return n;
}

function measure() {
  const v = Number($("kvRange").value);
  fw.pending.push({ n: nextSeq(fw.code), t: Date.now(), v, hour: fw.clock.getHours() });
  return v;
}

// Quin motiu d'enviament hi ha després d'una mesura (null = cap)
function reasonFor(v) {
  if (SEND_HOURS.includes(fw.clock.getHours())) return "prog";
  if (fw.lastSent === null) return null;
  if (Math.abs(v - fw.lastSent) >= CHANGE_KV) return "extra";
  if (fw.threshold !== null && fw.lastSent >= fw.threshold && v < fw.threshold) return "extra";
  return null;
}

let sending = false;
async function send(reason, source) {
  if (!fw.pending.length) return;
  sending = true;
  $("pressButton").disabled = true;
  const batch = fw.pending.slice();
  const l = batch.map((p) => ({ n: p.n, a: Math.round((Date.now() - p.t) / 1000), v: p.v }));
  try {
    setLed("amber", `Enviant ${l.length} lectures (${reason})...`);
    const result = await api(`devices/${selected}/batch`, {
      method: "POST",
      body: { l, m: reason, b: Number($("battery").value), r: Number($("rssi").value) },
    });
    if (result.status === 200) {
      const resp = JSON.parse(result.response);
      fw.pending = fw.pending.filter((p) => !batch.includes(p));
      fw.retry = null;
      fw.lastSent = batch[batch.length - 1].v;
      if (resp.threshold_kv !== null && resp.threshold_kv !== undefined) fw.threshold = Number(resp.threshold_kv);
      setLed("green", `Enviat (${reason})`);
      log(`${source}: ${reason} · ${l.length} lectures (${batch.map((p) => fmtKv(p.v)).join(", ")}) → desades ${resp.saved}`
        + ` · llindar ${fmtKv(resp.threshold_kv)} · pròxim programat en ${Math.round(resp.next_s / 60)} min reals`);
      if (result.alert) log(`🔔 ${result.alert.title}: ${result.alert.body.replace(/\n/g, " · ")}`, "alert");
    } else {
      setLed("red", `Error HTTP ${result.status}`);
      fw.retry = reason;
      alertLog(`${source}: HTTP ${result.status} ${result.response} (les lectures queden pendents)`);
    }
  } catch (err) {
    fw.retry = reason;
    setLed("red", "Error");
    // Pàgina nova amb un servidor del simulador antic (sense /batch): cal reiniciar-lo
    const hint = err.message === "Mètode no permès"
      ? " · El servidor del simulador és antic: atura'l (Ctrl+C) i torna a fer node tools/sim/server.mjs"
      : "";
    alertLog(`${source}: ${err.message} (les lectures queden pendents)${hint}`);
  } finally {
    sending = false;
    $("pressButton").disabled = false;
    setTimeout(() => setLed("", "En repòs"), 4000);
    fwRender();
    refresh();
  }
}

// Una hora del rellotge simulat: mesura i decideix si envia
async function tick() {
  if (!selected || sending) return;
  if (fw.code !== selected) fwReset(devices.find((x) => x.code === selected));
  fw.clock = new Date(fw.clock.getTime() + 3600_000);
  const v = measure();
  const reason = reasonFor(v) ?? fw.retry; // si l'últim enviament ha fallat, es torna a provar
  fwRender();
  if (reason) await send(reason, `${String(fw.clock.getHours()).padStart(2, "0")}:00`);
  else log(`${String(fw.clock.getHours()).padStart(2, "0")}:00 · mesura ${fmtKv(v)} (es guarda)`);
}

async function press(source = "Botó") {
  if (!selected || sending) return;
  if (fw.code !== selected) fwReset(devices.find((x) => x.code === selected));
  setLed("amber", "Engegant i mesurant...");
  await new Promise((r) => setTimeout(r, 800));
  measure();
  await send("boot", source);
}
$("pressButton").addEventListener("click", () => press("Botó"));
$("stepHour").addEventListener("click", tick);

function stopAuto() {
  clearInterval(autoTimer);
  autoTimer = null;
  $("autoToggle").checked = false;
}

function startAuto() {
  clearInterval(autoTimer);
  autoTimer = setInterval(tick, Number($("autoEvery").value) * 1000);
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

// Esborrar un equip (qualsevol, també els reals): cal escriure'n el codi per confirmar-ho
async function deleteDevice(code, farmName) {
  const typed = prompt(`Esborrar ${code} DEFINITIVAMENT?\n\n`
    + "S'esborraran totes les seves lectures i avisos, el token i el codi d'alta"
    + (farmName ? `, i la finca «${farmName}» si es queda sense equips (amb els comptes que només eren d'aquella finca)` : "")
    + ".\nNo es pot desfer.\n\nPer confirmar-ho, escriu el codi de l'equip:");
  if (typed === null) return false;
  if (typed.trim().toUpperCase() !== code) {
    alert("El codi no coincideix: no s'ha esborrat res.");
    return false;
  }
  await api(`devices/${code}?confirm=${encodeURIComponent(code)}`, { method: "DELETE" });
  return true;
}

$("deleteButton").addEventListener("click", async () => {
  const d = devices.find((x) => x.code === selected);
  try {
    if (!(await deleteDevice(selected, d?.db?.farm_name))) return;
    dash = null;
    stopAuto();
    selected = null;
    history.replaceState(null, "", location.pathname);
    await refresh();
  } catch (err) {
    alertLog(err.message);
  }
});

$("refreshButton").addEventListener("click", () => (tab === "tauler" ? loadDashboard() : refresh()));
$("baseSelect").addEventListener("change", () => {
  localStorage.setItem("koni-sim-base", base());
  renderDetail(true);
});
$("baseSelect").value = localStorage.getItem("koni-sim-base") || "public";

// Si el servidor en marxa és d'abans d'aquesta pàgina, les rutes noves no hi són: avisa'n
const API_NEEDED = 3;
api("version").then((r) => r.api < API_NEEDED).catch(() => true).then((old) => ($("oldServer").hidden = !old));

refresh();
setInterval(refresh, 15000);
showTab(tab);
setInterval(() => tab === "tauler" && !document.hidden && loadDashboard(), 60000);
