// PicaVolt · Funcions compartides de les eines locals (tools/).
// Els secrets dels equips viuen a tools/devices/ (fora de git) i no surten mai d'aquest ordinador.

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEVICES_DIR = join(ROOT, "tools", "devices");
export const INGEST_URL = "https://jgezrgwblmnhvtemmrxr.supabase.co/functions/v1/ingest";
export const PUBLIC_BASE = "https://poletseib-ui.github.io/picavolt/";
export const LOCAL_BASE = "http://localhost:5500/";

const CODE_RE = /^PV-[A-Z0-9]{4,8}$/;
export const isCode = (code) => typeof code === "string" && CODE_RE.test(code);

function assertCode(code) {
  if (!isCode(code)) throw new Error(`Codi d'equip no vàlid: ${code}`);
}

// --- Supabase CLI ---------------------------------------------------------

/** Executa un fitxer SQL al projecte remot i retorna les files. */
export function runSqlFile(file) {
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  return new Promise((resolve, reject) => {
    execFile(
      npx,
      ["supabase", "db", "query", "--remote", "--yes", "--output-format", "json", "--file", file],
      // windowsHide: amb la Gestió engegada des de l'accés directe (sense consola) no ha d'obrir finestres
      { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32", windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        // L'error de SQL ve en JSON a stdout; a stderr només hi ha el projecte de destí
        if (err) {
          let detail = null;
          try { detail = JSON.parse(stdout)?.error?.message; } catch { /* no és JSON */ }
          return reject(new Error(detail || stderr?.trim() || err.message));
        }
        let out;
        try {
          out = JSON.parse(stdout);
        } catch {
          return reject(new Error("Resposta inesperada de la CLI de Supabase"));
        }
        // Segons la versió, la CLI retorna les files soles ([...]) o dins de {rows: [...]}.
        // També pot acabar bé però retornar un error en JSON (p. ex. sense sessió iniciada).
        if (Array.isArray(out)) return resolve(out);
        if (Array.isArray(out?.rows)) return resolve(out.rows);
        reject(new Error(`CLI de Supabase: ${out?.error?.message ?? "resposta sense files"}`));
      },
    );
  });
}

/** Executa SQL (text) passant per un fitxer temporal. */
export async function runSql(sql) {
  const file = join(tmpdir(), `koni-${randomUUID()}.sql`);
  writeFileSync(file, sql);
  try {
    return await runSqlFile(file);
  } finally {
    rmSync(file, { force: true });
  }
}

// --- Secrets locals dels equips -------------------------------------------

export function readDeviceEnv(code) {
  assertCode(code);
  return Object.fromEntries(
    readFileSync(join(DEVICES_DIR, `${code}.env`), "utf8")
      .split(/\r?\n/)
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

export const hasDeviceEnv = (code) => isCode(code) && existsSync(join(DEVICES_DIR, `${code}.env`));

/** Crea un equip a Supabase i en desa els secrets. Retorna només el codi visible. */
export async function createDevice() {
  const [row] = await runSqlFile(join(ROOT, "tools", "sql", "create_device.sql"));
  if (!isCode(row?.device_code) || !row?.device_token || !row?.claim_code) {
    throw new Error("No s'ha pogut crear l'equip (resposta inesperada).");
  }
  mkdirSync(DEVICES_DIR, { recursive: true });
  writeFileSync(
    join(DEVICES_DIR, `${row.device_code}.env`),
    [
      `KONI_DEVICE_CODE=${row.device_code}`,
      `KONI_DEVICE_TOKEN=${row.device_token}`,
      `KONI_CLAIM_CODE=${row.claim_code}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  return row.device_code;
}

export function altaUrl(code, base = PUBLIC_BASE) {
  const url = new URL("alta.html", base);
  url.searchParams.set("c", readDeviceEnv(code).KONI_CLAIM_CODE);
  return url.href;
}

// --- Enviament com l'equip real -------------------------------------------

/** Envia una lectura a la funció ingest amb la clau de l'equip. */
export async function sendReading(code, { v, b = 3.95, r = -85, fw = "simulador-0.1" }) {
  const body = { v, b, r, fw };
  const res = await fetch(INGEST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Device-Token": readDeviceEnv(code).KONI_DEVICE_TOKEN },
    body: JSON.stringify(body),
  });
  return { status: res.status, sent: body, response: await res.text() };
}

/**
 * Envia un lot de lectures (format v2, com el firmware nou: firmware/ESTRATEGIA.md).
 * l = [{n, a, v}], m = prog | extra | boot
 */
export async function sendBatch(code, { l, m, b = 3.95, r = -85, fw = "simulador-0.3" }) {
  const body = { l, m, b, r, fw };
  const res = await fetch(INGEST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Device-Token": readDeviceEnv(code).KONI_DEVICE_TOKEN },
    body: JSON.stringify(body),
  });
  return { status: res.status, sent: body, response: await res.text() };
}
