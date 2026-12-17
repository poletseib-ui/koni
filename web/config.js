// Configuració pública de l app PicaVolt.
// La clau "publishable" és pública per disseny: l accés el limiten els permisos (RLS).
export const SUPABASE_URL = "https://jgezrgwblmnhvtemmrxr.supabase.co";
export const SUPABASE_KEY = "sb_publishable_U22YJusj8IlsNNlAIBzevg_lNBQoU4o";

// Número de WhatsApp de PicaVolt per a comandes i suport (format internacional sense +, ex: 34600000000).
// Buit: el botó obre WhatsApp perquè l'usuari triï el contacte.
export const SUPPORT_WHATSAPP = "34648607383";

// Entrar amb codi per correu ("Ja tinc compte"). Necessita un SMTP propi a Supabase
// i la plantilla supabase/templates/entrar.html. Mentre sigui false, la recuperació
// es fa amb una invitació de la família o un enllaç de PicaVolt (tools/admin/recuperar.mjs).
export const EMAIL_LOGIN = false;

// Clau pública dels avisos (Web Push, VAPID). La privada és un secret de Supabase.
export const VAPID_PUBLIC_KEY = "BGgs05tdD-0S8T3Cyxo4jqMnt1q8fT2F_OyeAdfWE-zqNPw0Lw3qJT2DyHptfsbfHRUgB0jMWO3FhuK09dWunco";
