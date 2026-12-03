// KONI · Alta d'un equip amb el QR de la targeta d'alta
// Flux: codi → finca i nom → muntatge → prova (primera lectura) → llindar → correu → fet

import { supabase, ensureSession, appUrl, formatKv } from "./lib/supabase.js";

const STEPS = [
  "step-codi", "step-finca", "step-muntatge", "step-prova",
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
};

// ---------------------------------------------------------------------
// Navegació entre passos
// ---------------------------------------------------------------------

function show(stepId) {
  for (const id of ["step-carregant", ...STEPS]) $(id).hidden = id !== stepId;
  const index = STEPS.indexOf(stepId);
  $("progress").innerHTML = STEPS.slice(1)
    .map((_, i) => `<span class="${i < index ? "done" : ""}"></span>`)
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
  if (error || !data) {
    show("step-codi");
    $("codeInput").value = state.claimCode;
    showError("codeError", error
      ? "No s'ha pogut comprovar el codi. Torna-ho a provar."
      : "Aquest codi no és vàlid o ja s'ha utilitzat. Si ja has fet l'alta, obre l'app KONI.");
    return;
  }

  state.deviceCode = data;
  $("deviceCodeLabel").textContent = data;
  await loadFarms();
  show("step-finca");
}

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
  // El codi ja està gastat: el traiem de l'adreça perquè no es reutilitzi en recarregar.
  history.replaceState(null, "", location.pathname);
  show("step-muntatge");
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
$("muntatgeButton").addEventListener("click", startProva);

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
  show("step-correu");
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
    return showError("correuError", error.status === 429
      ? "S'han enviat massa correus. Prova-ho d'aquí una estona."
      : "No s'ha pogut enviar el correu. Revisa'l i torna-ho a provar.");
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
  $("fetSummary").textContent = `${state.deviceName} · ${state.farmName}`;
  show("step-fet");
}

// ---------------------------------------------------------------------
// Inici
// ---------------------------------------------------------------------

(async function init() {
  try {
    await ensureSession();
  } catch {
    show("step-codi");
    showError("codeError", "No s'ha pogut connectar. Comprova la connexió i recarrega la pàgina.");
    return;
  }
  const code = new URLSearchParams(location.search).get("c") ?? "";
  await checkCode(code);
})();
