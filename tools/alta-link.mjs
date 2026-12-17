// PicaVolt · Enllaç d'alta d'un equip (per fer el QR de la targeta)
//
// Ús (a la carpeta koni):
//   node tools/alta-link.mjs <CODI> [base]
//   base per defecte: https://poletseib-ui.github.io/picavolt/
//   per provar en local: http://localhost:5500/
//
// Desa a tools/devices/ (fora de git):
//   <CODI>-alta.txt   l'enllaç (per generar el QR)
//   <CODI>-alta.html  pàgina que redirigeix a l'enllaç (per obrir-lo al navegador)
// No mostra el codi d'alta per pantalla.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { altaUrl, DEVICES_DIR, PUBLIC_BASE } from "./lib/koni.mjs";

const [code, base = PUBLIC_BASE] = process.argv.slice(2);
if (!code) {
  console.error("Ús: node tools/alta-link.mjs <CODI> [base]");
  process.exit(1);
}

const url = altaUrl(code, base);
writeFileSync(join(DEVICES_DIR, `${code}-alta.txt`), `${url}\n`);
writeFileSync(
  join(DEVICES_DIR, `${code}-alta.html`),
  `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${url}">\n`,
);

console.log(`Enllaç d'alta de ${code} desat a tools/devices/${code}-alta.txt i ${code}-alta.html`);
