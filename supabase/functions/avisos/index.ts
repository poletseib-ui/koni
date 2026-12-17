// PicaVolt · avisos
// La crida una tasca de la base de dades cada hora (pg_cron, migració notificacions_push).
//   1. Busca equips donats d'alta que fa 2 dies que no envien dades i en crea l'avís.
//   2. Envia els avisos de les últimes 24 h que encara no s'han pogut enviar.
// És idempotent: cridar-la de més no repeteix cap avís, així que no cal clau.
//
// Petició: POST sense cos. Resposta: {"ok": true, "silence": <avisos nous>, "sent": <avisos enviats>}

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { pushAlert } from "../_shared/push.ts";

export default {
  fetch: withSupabase({ auth: "none" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405 });
    }

    const { data: silence, error: silErr } = await ctx.supabaseAdmin.rpc("detect_silence");
    if (silErr) console.error("detect_silence", silErr.code, silErr.message);

    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: pending, error } = await ctx.supabaseAdmin
      .from("alerts")
      .select("id, title, body, reason, crossed, change_kv, devices(code)")
      .is("pushed_at", null)
      .gte("created_at", since)
      .order("id")
      .limit(200);

    if (error) {
      console.error("pending alerts", error.code, error.message);
      return Response.json({ ok: false, error: "server_error" }, { status: 500 });
    }

    let sent = 0;
    for (const a of pending ?? []) {
      // Avisos sense text: el text no s'ha pogut desar; no s'envien buits
      if (!a.title || !a.body) continue;
      await pushAlert(ctx.supabaseAdmin, {
        id: a.id,
        device_code: a.devices?.code ?? null,
        title: a.title,
        body: a.body,
        urgent: a.reason === "silence" || a.crossed || a.change_kv !== null,
      });
      sent++;
    }

    console.log("avisos", `silence=${silence ?? 0}`, `pending=${pending?.length ?? 0}`, `sent=${sent}`);
    return Response.json({ ok: true, silence: silence ?? 0, sent });
  }),
};
