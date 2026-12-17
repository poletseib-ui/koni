// PicaVolt · Alta d'un equip nou (des del teu ordinador)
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

import { join } from "node:path";
import { createDevice, DEVICES_DIR } from "./lib/koni.mjs";

const code = await createDevice();
console.log(`Equip creat: ${code}`);
console.log(`Secrets desats a: ${join(DEVICES_DIR, `${code}.env`)}`);
