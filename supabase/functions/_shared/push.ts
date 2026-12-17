// PicaVolt · Enviament de notificacions push (Web Push amb claus VAPID)
// Les claus són secrets de Supabase: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// La pública també és a web/config.js (és pública per disseny).

import webpush from "web-push";

const APP_URL = "https://poletseib-ui.github.io/picavolt/";

let ready = false;
function setup(): boolean {
  if (ready) return true;
  const pub = Deno.env.get("VAPID_PUBLIC_KEY");
  const priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) {
    console.error("push: falten les claus VAPID");
    return false;
  }
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") ?? APP_URL, pub, priv);
  ready = true;
  return true;
}

export type PushAlert = {
  id: number;
  device_code?: string | null;
  title: string | null;
  body: string | null;
  urgent?: boolean;
};

// deno-lint-ignore no-explicit-any
type Admin = any;

/**
 * Envia l'avís a tots els mòbils que l'han de rebre i el marca com a enviat.
 * Retorna quants mòbils l'han rebut. Si no es pot enviar (claus, xarxa), l'avís
 * queda pendent i la funció avisos el reintenta.
 */
export async function pushAlert(admin: Admin, alert: PushAlert): Promise<number> {
  if (!alert.title || !alert.body || !setup()) return 0;

  const { data: subs, error } = await admin.rpc("alert_recipients", { p_alert_id: alert.id });
  if (error) {
    console.error("push: alert_recipients", error.code, error.message);
    return 0;
  }

  const payload = JSON.stringify({
    title: alert.title,
    body: alert.body,
    tag: `koni-${alert.id}`,
    equip: alert.device_code ?? null,
    url: alert.device_code ? `${APP_URL}?equip=${encodeURIComponent(alert.device_code)}` : APP_URL,
  });

  let ok = 0;
  let failed = 0;
  await Promise.all((subs ?? []).map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 12 * 3600, urgency: alert.urgent ? "high" : "normal" },
      );
      ok++;
      await admin.rpc("push_result", { p_endpoint: s.endpoint, p_ok: true });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        // El mòbil ja no existeix (app esborrada o permís retirat)
        await admin.rpc("push_result", { p_endpoint: s.endpoint, p_ok: false });
      } else {
        failed++;
        console.error("push: enviament fallit", status ?? (err as Error).message);
      }
    }
  }));

  // Si tots els enviaments han fallat per un error temporal, es deixa pendent per reintentar
  if (failed === 0 || ok > 0) {
    const { error: upErr } = await admin.from("alerts").update({ pushed_at: new Date().toISOString() }).eq("id", alert.id);
    if (upErr) console.error("push: pushed_at", upErr.code, upErr.message);
  }
  console.log("push", alert.id, `${ok}/${(subs ?? []).length}`);
  return ok;
}
