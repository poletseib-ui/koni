// PicaVolt · Simulador d'equip
// Envia una lectura com ho farà l'equip real, sense tocar el firmware.
//
// Ús (a la carpeta koni):
//   node tools/simulate-device.mjs <CODI> [kV]
//   node tools/simulate-device.mjs PV-7F3K9 0
//
// Llegeix la clau de l'equip de tools/devices/<CODI>.env (creat per new-device.mjs).

import { sendReading } from "./lib/koni.mjs";

const [code, kvArg = "0"] = process.argv.slice(2);
if (!code) {
  console.error("Ús: node tools/simulate-device.mjs <CODI> [kV]");
  process.exit(1);
}

const { status, sent, response } = await sendReading(code, { v: Number(kvArg) });
console.log(`Enviat ${JSON.stringify(sent)} -> HTTP ${status}`);
console.log(response);
