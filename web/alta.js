// PicaVolt · Alta d'un equip amb el QR de la targeta d'alta
// Flux: instal·lar l'app → codi → finca i nom → muntatge (opcional) → prova → llindar → correu → fet
// Mode instal·lació (alta.html?d=<id>): equip ja registrat → muntatge → prova → llindar → fet
// Invitació de la família (mateix camp de codi): codi → entrar a la finca → correu → fet

import { supabase, getSession, ensureSession, appUrl, formatKv, emailErrorText } from "./lib/supabase.js";
import { isStandalone, isIos, registerServiceWorker, PENDING_CLAIM_KEY } from "./lib/pwa.js";
import { SUPPORT_WHATSAPP, EMAIL_LOGIN } from "./config.js";

const STEPS = [
  "step-instal", "step-tinc", "step-codi", "step-usat", "step-invitacio", "step-finca", "step-muntatge", "step-prova",
  "step-llindar", "step-correu", "step-fet",
];
const PROVA_TIMEOUT_S = 6 * 60;
const PROVA_POLL_MS = 5000;

const $ = (id) => document.getElementById(id);
const state = {
  claimCode: "",
  deviceCode: "",
  deviceId: null,
  deviceName: "",
  farmName: "",
  firstKv: null,
  inviteMode: false,  // el codi és una invitació de la família
  installMode: false, // true quan venim de l'app per instal·lar un equip ja registrat
  installed: false,   // s'ha fet el muntatge i la prova
  hasEmail: false,
};

// ---------------------------------------------------------------------
// Navegació entre passos
// ---------------------------------------------------------------------

function show(stepId) {
  for (const id of ["step-carregant", ...STEPS]) $(id).hidden = id !== stepId;
  const skipped = state.installMode
    ? ["step-instal", "step-codi", "step-invitacio", "step-finca", "step-correu"]
    : state.inviteMode
      ? ["step-instal", "step-finca", "step-muntatge", "step-prova", "step-llindar"]
      : ["step-instal", "step-invitacio"];
  const visible = STEPS.filter((id) => !skipped.includes(id) && id !== "step-usat" && id !== "step-tinc");
  const position = stepId === "step-instal" || stepId === "step-tinc" ? -1 : visible.indexOf(stepId);
  $("progress").innerHTML = visible.slice(1)
    .map((_, i) => `<span class="${i < position ? "done" : ""}"></span>`)
    .join("");
  window.scrollTo(0, 0);
}

function showError(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function busy(button, isBusy, label) {
  button.disabled = isBusy;
  if (label) button.textContent = label;
}

// ---------------------------------------------------------------------
// 1. Codi d'alta
// ---------------------------------------------------------------------

async function checkCode(code) {
  state.claimCode = code.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (!state.claimCode) {
    show("step-codi");
    return;
  }

  const { data, error } = await supabase.rpc("claim_preview", { p_claim_code: state.claimCode });
  if (!error && !data && await checkInvite(state.claimCode)) return;
  if (!error && !data && await checkUsed(state.claimCode)) return;
  if (error || !data) {
    if (!error) localStorage.removeItem(PENDING_CLAIM_KEY);
    show("step-codi");
    $("codeInput").value = state.claimCode;
    showError("codeError", error
      ? "No s'ha pogut comprovar el codi. Torna-ho a provar."
      : "Aquest codi no és vàlid o ja s'ha utilitzat. Si ja has fet l'alta, obre l'app PicaVolt.");
    return;
  }

  state.deviceCode = data;
  $("deviceCodeLabel").textContent = data;
  await loadFarms();
  show("step-finca");
}

// Targeta d'alta ja utilitzada: l'equip té propietari. Es proposa entrar amb el correu.
async function checkUsed(code) {
  const { data } = await supabase.rpc("claim_code_used", { p_claim_code: code });
  if (!data) return false;
  localStorage.removeItem(PENDING_CLAIM_KEY);
  $("pageTitle").textContent = "Equip ja registrat";
  $("usatHelp").href = `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent("Hola! He canviat de mòbil i no puc entrar a PicaVolt. La referència del meu equip és PV-")}`;
  $("usatLogin").hidden = !EMAIL_LOGIN;
  show("step-usat");
  $("progress").innerHTML = "";
  return true;
}

// Codi d'invitació de la família: mateix format que el codi d'alta.
async function checkInvite(code) {
  const { data, error } = await supabase.rpc("invite_preview", { p_code: code });
  const invite = data?.[0];
  if (error || !invite) return false;
  state.inviteMode = true;
  state.recovery = invite.is_recovery;
  state.farmName = invite.farm_name;
  if (invite.is_recovery) {
    $("pageTitle").textContent = "Recuperar l'accés";
    $("invitacioLabel").textContent = "Recuperació";
    $("invitacioTitle").textContent = `Hola ${invite.invitee_name}! Recupera l'accés a ${invite.farm_name}`;
    $("invitacioText").textContent = `Tornaràs a veure els equips i l'historial de la finca, com a ${invite.role === "member" ? "membre" : "propietari"}.`;
    $("invitacioButton").textContent = "Recuperar l'accés";
  } else {
    $("pageTitle").textContent = "Invitació";
    $("invitacioTitle").textContent = `Hola ${invite.invitee_name}! Uneix-te a ${invite.farm_name}`;
  }
  show("step-invitacio");
  return true;
}

$("invitacioButton").addEventListener("click", async () => {
  showError("invitacioError", "");
  busy($("invitacioButton"), true, "Entrant...");
  const { error } = await supabase.rpc("accept_farm_invite", { p_code: state.claimCode });
  busy($("invitacioButton"), false, state.recovery ? "Recuperar l'accés" : "Entrar a la finca");
  if (error) {
    showError("invitacioError", error.code === "P0002"
      ? "Aquesta invitació ja s'ha utilitzat o ha caducat. Demana'n una de nova."
      : "No s'ha pogut entrar. Torna-ho a provar.");
    return;
  }
  localStorage.removeItem(PENDING_CLAIM_KEY);
  if (state.hasEmail) showFet();
  else show("step-correu");
});

$("codeButton").addEventListener("click", async () => {
  showError("codeError", "");
  busy($("codeButton"), true, "Comprovant...");
  await checkCode($("codeInput").value);
  busy($("codeButton"), false, "Continuar");
});

// ---------------------------------------------------------------------
// 2. Finca i nom de l'equip
// ---------------------------------------------------------------------

async function loadFarms() {
  const { data: farms } = await supabase.from("farms").select("id, name").order("name");
  if (!farms?.length) {
    $("farmChoice").hidden = true;
    $("newFarmBlock").hidden = false;
    return;
  }

  $("farmChoice").hidden = false;
  $("farmOptions").innerHTML = "";
  for (const farm of farms) {
    $("farmOptions").append(farmOption(farm.id, farm.name));
  }
  $("farmOptions").append(farmOption("", "Una finca nova"));
  $("farmOptions").querySelector("input").checked = true;
  $("newFarmBlock").hidden = true;
}

function farmOption(value, label) {
  const wrapper = document.createElement("label");
  wrapper.className = "choice";
  const input = document.createElement("input");
  input.type = "radio";
  input.name = "farm";
  input.value = value;
  input.addEventListener("change", () => { $("newFarmBlock").hidden = value !== ""; });
  wrapper.append(input, document.createTextNode(label));
  wrapper.dataset.name = label;
  return wrapper;
}

$("fincaButton").addEventListener("click", async () => {
  showError("fincaError", "");
  const selected = document.querySelector('input[name="farm"]:checked');
  const farmId = selected ? selected.value || null : null;
  const farmName = $("farmName").value.trim();
  const deviceName = $("deviceName").value.trim();

  if (!farmId && !farmName) return showError("fincaError", "Escriu el nom de la finca.");
  if (!deviceName) return showError("fincaError", "Escriu on és l'equip.");

  busy($("fincaButton"), true, "Donant d'alta...");
  const { data, error } = await supabase.rpc("claim_device", {
    p_claim_code: state.claimCode,
    p_device_name: deviceName,
    p_farm_id: farmId,
    p_farm_name: farmId ? null : farmName,
  });
  busy($("fincaButton"), false, "Donar d'alta");

  if (error) {
    return showError("fincaError", error.code === "P0002"
      ? "Aquest codi ja s'ha utilitzat."
      : "No s'ha pogut fer l'alta. Torna-ho a provar.");
  }

  state.deviceId = data;
  state.deviceName = deviceName;
  state.farmName = farmId ? selected.closest("label").dataset.name : farmName;
  // El codi ja està gastat: el traiem de l'adreça i de la memòria perquè no es reutilitzi.
  localStorage.removeItem(PENDING_CLAIM_KEY);
  history.replaceState(null, "", location.pathname);
  showMuntatge();
});

// ---------------------------------------------------------------------
// 3. Muntatge
// ---------------------------------------------------------------------

const checks = [...document.querySelectorAll("#step-muntatge .check")];
for (const check of checks) {
  check.addEventListener("change", () => {
    $("muntatgeButton").disabled = !checks.every((c) => c.checked);
  });
}
function showMuntatge() {
  $("muntatgeLater").textContent = state.installMode ? "Ara no, tornar a l'app" : "Ara no, l'instal·laré més tard";
  if (state.installMode) $("muntatgeHint").textContent = "Munta l'equip al fil i comprova cada punt.";
  show("step-muntatge");
}

$("muntatgeButton").addEventListener("click", startProva);
$("muntatgeLater").addEventListener("click", () => {
  if (state.installMode) {
    location.href = appUrl("");
    return;
  }
  state.installed = false;
  showLlindar();
});

// ---------------------------------------------------------------------
// 4. Prova: esperar la primera lectura
// ---------------------------------------------------------------------

let provaTimer = null;

function startProva() {
  show("step-prova");
  $("provaWaiting").hidden = false;
  $("provaOk").hidden = true;
  $("provaTimeout").hidden = true;
  $("provaSkip").hidden = false;

  const since = new Date(Date.now() - 30_000).toISOString(); // marge per si ja s'ha premut
  const started = Date.now();
  let lastPoll = 0;

  clearInterval(provaTimer);
  provaTimer = setInterval(async () => {
    const elapsed = Math.floor((Date.now() - started) / 1000);
    $("provaTimer").textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

    if (elapsed >= PROVA_TIMEOUT_S) {
      clearInterval(provaTimer);
      $("provaWaiting").hidden = true;
      $("provaTimeout").hidden = false;
      return;
    }

    if (Date.now() - lastPoll < PROVA_POLL_MS) return;
    lastPoll = Date.now();

    const { data } = await supabase
      .from("readings")
      .select("voltage_kv, received_at")
      .eq("device_id", state.deviceId)
      .gte("received_at", since)
      .order("received_at", { ascending: false })
      .limit(1);

    if (data?.length) {
      clearInterval(provaTimer);
      state.firstKv = Number(data[0].voltage_kv);
      state.installed = true;
      $("provaValue").textContent = formatKv(state.firstKv);
      $("provaWaiting").hidden = true;
      $("provaOk").hidden = false;
      $("provaSkip").hidden = true;
    }
  }, 1000);
}

$("provaRetry").addEventListener("click", startProva);
$("provaContinue").addEventListener("click", showLlindar);
$("provaSkip").addEventListener("click", () => {
  clearInterval(provaTimer);
  showLlindar();
});

// ---------------------------------------------------------------------
// 5. Llindar
// ---------------------------------------------------------------------

function showLlindar() {
  // Proposta: el 60 % de la primera lectura (mínim 0,5 kV), o 3 kV si no n'hi ha.
  const suggestion = state.firstKv && state.firstKv > 0
    ? Math.max(0.5, Math.round(state.firstKv * 0.6 * 10) / 10)
    : 3.0;
  $("thresholdInput").value = suggestion.toFixed(1);
  $("llindarHint").textContent = state.firstKv !== null
    ? `Ara el fil marca ${formatKv(state.firstKv)}. T'avisarem amb una alerta si baixa del valor que posis.`
    : "T'avisarem amb una alerta si la tensió del fil baixa d'aquest valor. El podràs ajustar més endavant.";
  show("step-llindar");
}

$("llindarButton").addEventListener("click", async () => {
  showError("llindarError", "");
  const value = Number(String($("thresholdInput").value).replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 15) {
    return showError("llindarError", "Posa un valor entre 0 i 15 kV.");
  }

  busy($("llindarButton"), true, "Guardant...");
  const { error } = await supabase
    .from("devices")
    .update({ threshold_kv: Math.round(value * 10) / 10 })
    .eq("id", state.deviceId);
  busy($("llindarButton"), false, "Guardar");

  if (error) return showError("llindarError", "No s'ha pogut guardar. Torna-ho a provar.");
  // Qui ja té el correu guardat (o ve de l'app a instal·lar) no l'ha de tornar a posar.
  if (state.installMode || state.hasEmail) showFet();
  else show("step-correu");
});

// ---------------------------------------------------------------------
// 6. Correu
// ---------------------------------------------------------------------

$("correuButton").addEventListener("click", async () => {
  showError("correuError", "");
  const email = $("emailInput").value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return showError("correuError", "Escriu un correu vàlid.");
  }

  busy($("correuButton"), true, "Enviant...");
  const { error } = await supabase.auth.updateUser(
    { email },
    { emailRedirectTo: appUrl("") },
  );
  busy($("correuButton"), false, "Enviar enllaç");

  if (error) {
    return showError("correuError", emailErrorText(error));
  }

  $("correuOk").hidden = false;
  $("correuButton").hidden = true;
  $("correuSkip").hidden = true;
  $("correuDone").hidden = false;
});

$("correuDone").addEventListener("click", showFet);
$("correuSkip").addEventListener("click", showFet);

// ---------------------------------------------------------------------
// 7. Fet
// ---------------------------------------------------------------------

function showFet() {
  if (state.inviteMode) {
    $("fetTitle").textContent = state.recovery ? `Benvingut de nou a ${state.farmName}` : `Benvingut a ${state.farmName}`;
    $("fetSummary").textContent = state.recovery
      ? "Ja tornes a veure els equips. Des del menú pots treure l'accés del mòbil antic."
      : "Ja pots veure els equips de la finca.";
    $("fetPending").hidden = true;
    show("step-fet");
    return;
  }
  $("fetTitle").textContent = state.installed ? "Tot a punt!" : "Equip registrat";
  $("fetSummary").textContent = `${state.deviceName} · ${state.farmName}`;
  $("fetPending").hidden = state.installed;
  show("step-fet");
}

// ---------------------------------------------------------------------
// 0. Instal·lar l'app al mòbil (primer pas quan s'obre des del navegador)
// ---------------------------------------------------------------------

function showInstal(code) {
  $("instalCode").textContent = code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
  const render = () => {
    const canPrompt = !!window.__koniInstallPrompt;
    $("instalAndroid").hidden = !canPrompt;
    $("instalIos").hidden = canPrompt || !isIos();
    $("instalOther").hidden = canPrompt || isIos();
  };
  render();
  window.addEventListener("koni-installable", render);
  show("step-instal");
}

$("instalButton").addEventListener("click", async () => {
  const installPrompt = window.__koniInstallPrompt;
  if (!installPrompt) return;
  installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice;
  window.__koniInstallPrompt = null;
  if (outcome === "accepted") {
    installedNotice();
  } else {
    $("instalAndroid").hidden = true;
    $("instalOther").hidden = false;
  }
});

window.addEventListener("appinstalled", installedNotice);

function installedNotice() {
  $("instalAndroid").hidden = true;
  $("instalOther").hidden = true;
  $("instalIos").hidden = true;
  $("instalDone").hidden = false;
}

// A l'iPhone, Safari i l'app instal·lada no comparteixen la sessió: si continua aquí, l'equip
// aniria a una finca nova en un altre compte. Abans d'això, un avís.
$("instalSkip").addEventListener("click", () => {
  if (isIos() && $("instalWarn").hidden) {
    $("instalWarn").hidden = false;
    $("instalSkip").hidden = true;
    return;
  }
  startAlta(state.claimCode);
});
$("instalWarnContinue").addEventListener("click", () => startAlta(state.claimCode));

// «Ja tinc l'app»: si aquí ja hi ha la sessió amb finques (Android, mateix navegador), es continua
// i es podrà triar la finca. Si no (iPhone, un altre navegador), es fa des de dins l'app.
$("haveAppButton").addEventListener("click", async () => {
  busy($("haveAppButton"), true, "Comprovant...");
  let farms = [];
  try {
    if (await getSession()) farms = (await supabase.from("farms").select("id").limit(1)).data ?? [];
  } catch { /* sense connexió: millor fer-ho des de l'app */ }
  busy($("haveAppButton"), false, "Ja tinc l'app PicaVolt");
  if (farms.length) return startAlta(state.claimCode);
  $("tincCode").textContent = formatClaim(state.claimCode);
  show("step-tinc");
});

const formatClaim = (code) => (code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code);

$("tincCopy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(state.claimCode);
    $("tincCopy").textContent = "Copiat ✓ Ara obre PicaVolt";
  } catch {
    getSelection().selectAllChildren($("tincCode")); // si no es pot copiar, el deixem seleccionat
    $("tincCopy").textContent = "Mantén premut el codi i copia'l";
  }
});
$("tincBack").addEventListener("click", () => show("step-instal"));

// ---------------------------------------------------------------------
// Codi des de la càmera (QR de la targeta) o del porta-retalls
// ---------------------------------------------------------------------

const cleanCode = (text) => String(text ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");

// El QR de la targeta porta l'adreça de l'alta (…alta.html?c=CODI). El de l'etiqueta porta ?equip=.
function codeFromText(text) {
  const raw = String(text ?? "").trim();
  try {
    const url = new URL(raw);
    if (url.searchParams.get("equip")) return { label: true };
    if (url.searchParams.get("c")) return { code: cleanCode(url.searchParams.get("c")) };
  } catch { /* no és una adreça */ }
  const code = cleanCode(raw);
  return code.length >= 6 && code.length <= 12 ? { code } : {};
}

function useCode(code) {
  $("codeInput").value = code;
  $("codeButton").click();
}

let scanStream = null;
let scanTimer = 0;

// Lector de QR: el del mòbil si en té (Android); si no (iPhone), una llibreria petita que només es baixa ara.
async function qrReader() {
  if ("BarcodeDetector" in window) {
    try {
      if ((await window.BarcodeDetector.getSupportedFormats()).includes("qr_code")) {
        const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
      }
    } catch { /* continuem amb la llibreria */ }
  }
  const { default: jsQR } = await import("https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!video.videoWidth) return null;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

function stopScan() {
  clearTimeout(scanTimer);
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  $("scanVideo").srcObject = null;
  $("scanner").hidden = true;
}

$("scanButton").addEventListener("click", async () => {
  showError("codeError", "");
  busy($("scanButton"), true, "Obrint la càmera...");
  let read;
  try {
    read = await qrReader();
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
  } catch (err) {
    busy($("scanButton"), false, "Escanejar el QR");
    showError("codeError", err?.name === "NotAllowedError"
      ? "Cal donar permís a la càmera per escanejar. També pots escriure el codi."
      : "No s'ha pogut obrir la càmera. Escriu el codi que hi ha sota el QR.");
    return;
  }
  busy($("scanButton"), false, "Escanejar el QR");
  $("scanMsg").textContent = "Apunta al QR de la targeta d'alta";
  $("scanner").hidden = false;
  const video = $("scanVideo");
  video.srcObject = scanStream;
  await video.play().catch(() => {});
  const tick = async () => {
    if (!scanStream) return;
    const found = codeFromText(await read(video).catch(() => null));
    if (found.code) { stopScan(); return useCode(found.code); }
    if (found.label) $("scanMsg").textContent = "Aquest és el QR de l'etiqueta de l'equip. Escaneja el de la targeta d'alta.";
    scanTimer = setTimeout(tick, 250);
  };
  tick();
});
$("scanCancel").addEventListener("click", stopScan);
if (!navigator.mediaDevices?.getUserMedia) $("scanButton").hidden = true;

$("pasteButton").addEventListener("click", async () => {
  showError("codeError", "");
  try {
    const found = codeFromText(await navigator.clipboard.readText());
    if (found.code) return useCode(found.code);
    showError("codeError", "No hi ha cap codi copiat. Escriu-lo aquí.");
  } catch {
    $("codeInput").focus();
    showError("codeError", "Mantén premut el camp del codi i tria Enganxar.");
  }
});

// ---------------------------------------------------------------------
// Mode instal·lació: equip ja registrat, venim de l'app
// ---------------------------------------------------------------------

async function startInstallMode(deviceId) {
  state.installMode = true;
  const session = await getSession();
  const { data: device } = session
    ? await supabase.from("devices").select("id, code, name, farms(name)").eq("id", deviceId).maybeSingle()
    : { data: null };
  if (!device) {
    location.replace(appUrl(""));
    return;
  }
  state.deviceId = device.id;
  state.deviceCode = device.code;
  state.deviceName = device.name || device.code;
  state.farmName = device.farms?.name ?? "";
  $("backLink").href = `./#${device.id}`;
  $("pageTitle").textContent = `Instal·lar ${state.deviceName}`;
  showMuntatge();
}

// ---------------------------------------------------------------------
// Inici
// ---------------------------------------------------------------------

async function startAlta(code) {
  show("step-carregant");
  try {
    const session = await ensureSession();
    state.hasEmail = !!session.user?.email;
  } catch {
    show("step-codi");
    showError("codeError", "No s'ha pogut connectar. Comprova la connexió i recarrega la pàgina.");
    return;
  }
  await checkCode(code);
}

// Enrere: tornar a l'app. Es descarta el codi pendent perquè l'app no torni a obrir l'alta.
$("backLink").addEventListener("click", () => localStorage.removeItem(PENDING_CLAIM_KEY));

if (!EMAIL_LOGIN) {
  $("correuText").textContent = "Guarda el teu correu: ens servirà per contactar-te i, més endavant, per entrar des d'un altre mòbil.";
}

(async function init() {
  registerServiceWorker();
  const params = new URLSearchParams(location.search);

  if (params.get("d")) {
    await startInstallMode(params.get("d"));
    return;
  }

  // El codi del QR es guarda al mòbil: si s'instal·la l'app, l'alta continua dins l'app.
  const fromUrl = (params.get("c") ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (fromUrl) localStorage.setItem(PENDING_CLAIM_KEY, fromUrl);
  const code = fromUrl || localStorage.getItem(PENDING_CLAIM_KEY) || "";
  state.claimCode = code;

  if (code && !isStandalone()) {
    showInstal(code);
    return;
  }
  await startAlta(code);
})();
