// PicaVolt · Recuperar l'accés d'un client que ha canviat de mòbil o ha esborrat l'app.
//
//   node tools/admin/recuperar.mjs PV-XXXXX           enllaç a l'app publicada
//   node tools/admin/recuperar.mjs PV-XXXXX --local   enllaç al simulador local
//
// Genera un enllaç d'un sol ús (48 h) que dona accés com a PROPIETARI a la finca de l'equip.
// Abans d'enviar-lo, comprova que qui t'ho demana és realment el client.

import { runSql, isCode, PUBLIC_BASE, LOCAL_BASE } from "../lib/koni.mjs";

const args = process.argv.slice(2);
const code = (args.find((a) => !a.startsWith("--")) ?? "").toUpperCase();
const base = args.includes("--local") ? LOCAL_BASE : PUBLIC_BASE;

if (!isCode(code)) {
  console.error("Ús: node tools/admin/recuperar.mjs PV-XXXXX [--local]");
  process.exit(1);
}

try {
  const [row] = await runSql(`select * from private.create_recovery_invite('${code}');`);
  if (!row?.code) throw new Error("Resposta inesperada");

  const link = new URL("alta.html", base);
  link.searchParams.set("c", row.code);
  const pretty = `${row.code.slice(0, 5)}-${row.code.slice(5)}`;
  const message =
    `Hola! Aquí tens l'enllaç per tornar a entrar a PicaVolt (${row.farm_name}). ` +
    `Obre'l al mòbil nou: ${link.href} (codi ${pretty}, caduca en 48 hores i només es pot fer servir un cop).`;

  console.log(`\nEquip:   ${code} · ${row.device_name ?? "sense nom"}`);
  console.log(`Finca:   ${row.farm_name} (${row.owners} propietari/s, ${row.members} membre/s)`);
  console.log(`Caduca:  d'aquí a 48 hores · un sol ús · entra com a propietari\n`);
  console.log(`Enllaç:  ${link.href}\n`);
  console.log(`Missatge per WhatsApp:\n${message}\n`);
  console.log("Quan hagi entrat, des del menú de l'app pot treure l'accés antic (el mòbil perdut).");
} catch (err) {
  const text = String(err.message ?? err);
  console.error(text.includes("Equip inexistent")
    ? `No hi ha cap equip ${code} donat d'alta en una finca.`
    : `No s'ha pogut crear l'enllaç: ${text}`);
  process.exit(1);
}
