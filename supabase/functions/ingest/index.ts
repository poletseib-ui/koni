// KONI · ingest
// Rep una lectura de l'equip KONI i la desa a la base de dades.
//
// Petició (POST, JSON):
//   Capçalera  X-Device-Token: <clau de l'equip>
//   Cos        {"v": 4.82, "b": 3.95, "r": -85, "fw": "1.0.0"}
//              v  = tensió del fil en kV (obligatori)
//              b  = tensió de bateria en V (opcional)
//              r  = cobertura RSSI en dBm (opcional)
//              fw = versió de firmware (opcional)
//
// Resposta 200: {"ok": true, "server_time": <segons unix>}
// L'hora de la lectura la posa el servidor (l'equip no necessita NTP).

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

const MAX_BODY_BYTES = 1024;

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status });
}

// null = absent, undefined = invàlid
function optionalNumber(value: unknown, min: number, max: number): number | null | undefined {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

export default {
  // auth 'none': l'equip no porta JWT; s'autentica amb la seva pròpia clau.
  fetch: withSupabase({ auth: "none" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return reply(405, { ok: false, error: "method_not_allowed" });
    }

    const token = req.headers.get("x-device-token")?.trim() ?? "";
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return reply(401, { ok: false, error: "unauthorized" });
    }

    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) {
      return reply(413, { ok: false, error: "too_large" });
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return reply(400, { ok: false, error: "invalid_json" });
    }

    const voltage = optionalNumber(body.v, 0, 20);
    const battery = optionalNumber(body.b, 0, 10);
    const rssi = optionalNumber(body.r, -150, 0);
    const fw = typeof body.fw === "string" ? body.fw.slice(0, 40) : null;

    if (voltage === null || voltage === undefined) {
      return reply(400, { ok: false, error: "invalid_voltage" });
    }
    if (battery === undefined || rssi === undefined) {
      return reply(400, { ok: false, error: "invalid_field" });
    }

    const { data, error } = await ctx.supabaseAdmin.rpc("ingest_reading", {
      p_device_token: token,
      p_voltage_kv: voltage,
      p_battery_v: battery,
      p_rssi: rssi === null ? null : Math.round(rssi),
      p_fw_version: fw,
    });

    if (error) {
      if (error.code === "28000") {
        return reply(401, { ok: false, error: "unauthorized" });
      }
      console.error("ingest_reading failed", error.code, error.message);
      return reply(500, { ok: false, error: "server_error" });
    }

    const device = Array.isArray(data) ? data[0] : data;
    console.log("reading", device?.device_code, voltage, device?.below_threshold ? "BELOW" : "ok");

    // Pas següent (fase d'avisos): enviar notificació push als membres de la finca.

    return reply(200, { ok: true, server_time: Math.floor(Date.now() / 1000) });
  }),
};
