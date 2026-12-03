// KONI · Simulador d'equip
// Envia una lectura com ho farà l'equip real, sense tocar el firmware.
//
// Ús (a la carpeta koni):
//   node tools/simulate-device.mjs <CODI> [kV]
//   node tools/simulate-device.mjs KONI-7F3K9 0
//
// Llegeix la clau de l'equip de tools/devices/<CODI>.env (creat per new-device.mjs).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const INGEST_URL = "https://jgezrgwblmnhvtemmrxr.supabase.co/functions/v1/ingest";

const [code, kvArg = "0"] = process.argv.slice(2);
if (!code) {
  console.error("Ús: node tools/simulate-device.mjs <CODI> [kV]");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(join(root, "tools", "devices", `${code}.env`), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);

const body = { v: Number(kvArg), b: 3.95, r: -85, fw: "simulador-0.1" };

const res = await fetch(INGEST_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Device-Token": env.KONI_DEVICE_TOKEN },
  body: JSON.stringify(body),
});

console.log(`Enviat ${JSON.stringify(body)} -> HTTP ${res.status}`);
console.log(await res.text());
