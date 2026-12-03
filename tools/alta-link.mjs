// KONI · Enllaç d'alta d'un equip (per fer el QR de la targeta)
//
// Ús (a la carpeta koni):
//   node tools/alta-link.mjs <CODI> [base]
//   base per defecte: https://poletseib-ui.github.io/koni/
//   per provar en local: http://localhost:5500/web/
//
// Desa a tools/devices/ (fora de git):
//   <CODI>-alta.txt   l'enllaç (per generar el QR)
//   <CODI>-alta.html  pàgina que redirigeix a l'enllaç (per obrir-lo al navegador)
// No mostra el codi d'alta per pantalla.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [code, base = "https://poletseib-ui.github.io/koni/"] = process.argv.slice(2);
if (!code) {
  console.error("Ús: node tools/alta-link.mjs <CODI> [base]");
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "devices");
const env = Object.fromEntries(
  readFileSync(join(dir, `${code}.env`), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);

const url = new URL("alta.html", base);
url.searchParams.set("c", env.KONI_CLAIM_CODE);

writeFileSync(join(dir, `${code}-alta.txt`), `${url.href}\n`);
writeFileSync(
  join(dir, `${code}-alta.html`),
  `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${url.href}">\n`,
);

console.log(`Enllaç d'alta de ${code} desat a tools/devices/${code}-alta.txt i ${code}-alta.html`);
