// KONI · Alta d'un equip nou (des del teu ordinador)
//
// Ús (a la carpeta koni):
//   node tools/new-device.mjs
//
// Crea l'equip a Supabase i desa els seus secrets a tools/devices/<CODI>.env
// (aquesta carpeta està a .gitignore). Els secrets NO es mostren per pantalla:
//   KONI_DEVICE_CODE   codi visible de l'equip (etiqueta)
//   KONI_DEVICE_TOKEN  clau de l'equip (va al firmware)
//   KONI_CLAIM_CODE    codi de la targeta d'alta (QR del client, un sol ús)
//
// Requereix haver fet `npx.cmd supabase login` i `supabase link`.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const out = execFileSync(
  npx,
  [
    "supabase", "db", "query", "--remote", "--yes", "--output-format", "json",
    "--file", join("tools", "sql", "create_device.sql"),
  ],
  { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" },
);

const row = JSON.parse(out).rows?.[0];
if (!row?.device_code || !row?.device_token || !row?.claim_code) {
  console.error("No s'ha pogut crear l'equip (resposta inesperada).");
  process.exit(1);
}

const dir = join(root, "tools", "devices");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${row.device_code}.env`);
writeFileSync(
  file,
  [
    `KONI_DEVICE_CODE=${row.device_code}`,
    `KONI_DEVICE_TOKEN=${row.device_token}`,
    `KONI_CLAIM_CODE=${row.claim_code}`,
    "",
  ].join("\n"),
  { mode: 0o600 },
);

console.log(`Equip creat: ${row.device_code}`);
console.log(`Secrets desats a: ${file}`);
