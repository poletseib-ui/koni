// PicaVolt · ingest
// Rep les lectures de l'equip PicaVolt, les desa i detecta els avisos.
// Estratègia completa: firmware/ESTRATEGIA.md
//
// Petició v2 (POST, JSON):
//   Capçalera  X-Device-Token: <clau de l'equip>
//   Cos        {"l": [{"n": 41, "a": 21600, "v": 5.0}, ...], "m": "prog", "r": -85, "fw": "1.0.0"}
//              l  = lectures pendents (obligatori, 1-200)
//                   n = número correlatiu (opcional; evita duplicats si l'equip repeteix l'enviament)
//                   a = segons des de la mesura (0 = ara)
//                   v = tensió del fil en kV
//              m  = motiu: prog (8:00 i 14:00) | extra (canvi de 2 kV o llindar) | boot (opcional)
//              r  = cobertura RSSI en dBm (opcional)
//              b  = tensió de bateria en V (opcional)
//              fw = versió de firmware (opcional)
//
// Petició v1 (format antic, una sola lectura): {"v": 4.82, "b": 3.95, "r": -85, "fw": "1.0.0"}
//
// Resposta 200:
//   {"ok": true, "server_time": <segons unix>, "threshold_kv": 4.0, "next_s": 20700, "saved": 2}
//   threshold_kv = llindar que ha de fer servir l'equip
//   next_s       = segons fins al pròxim enviament programat (8:00 o 14:00, hora de Catalunya)
//   saved        = lectures noves desades (les repetides no compten)

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { pushAlert } from "../_shared/push.ts";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_READINGS = 200;
const MAX_AGE_S = 30 * 24 * 3600;
const REASONS = new Set(["prog", "extra", "boot"]);
const TZ = "Europe/Madrid";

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

type Reading = { n?: number; a: number; v: number };

// Retorna les lectures validades, o null si n'hi ha alguna d'invàlida.
function parseReadings(body: Record<string, unknown>): Reading[] | null {
  if (body.l === undefined) {
    const v = optionalNumber(body.v, 0, 20);
    return v === null || v === undefined ? null : [{ a: 0, v }];
  }
  if (!Array.isArray(body.l) || body.l.length === 0 || body.l.length > MAX_READINGS) return null;
  const out: Reading[] = [];
  for (const item of body.l) {
    if (typeof item !== "object" || item === null) return null;
    const r = item as Record<string, unknown>;
    const v = optionalNumber(r.v, 0, 20);
    const a = optionalNumber(r.a ?? 0, 0, MAX_AGE_S);
    const n = optionalNumber(r.n, 0, Number.MAX_SAFE_INTEGER);
    if (v === null || v === undefined || a === null || a === undefined || n === undefined) return null;
    if (n !== null && !Number.isInteger(n)) return null;
    out.push(n === null ? { a: Math.round(a), v } : { n, a: Math.round(a), v });
  }
  return out;
}

// --- Text de l'avís -------------------------------------------------------

const kv = (x: number) => `${Number(x).toFixed(1).replace(".", ",")} kV`;

function dayKey(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

// "les 8:00", "l'1:00", "ahir a les 14:00", "el 9/12 a les 14:00"
function when(at: Date, now: Date): string {
  const hm = at.toLocaleTimeString("ca-ES", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const hour = Number(hm.split(":")[0]);
  const clock = hour === 1 ? `l'${hm}` : `les ${hm}`;
  if (dayKey(at) === dayKey(now)) return clock;
  if (dayKey(at) === dayKey(new Date(now.getTime() - 86400_000))) return `ahir a ${clock}`;
  const dm = at.toLocaleDateString("ca-ES", { timeZone: TZ, day: "numeric", month: "numeric" });
  return `el ${dm} a ${clock}`;
}

type Alert = {
  device_code: string;
  device_name: string | null;
  is_daily: boolean;
  change_kv: number | null;
  crossed: boolean;
  threshold_kv: number;
  ref_at: string | null;
  event_kv: number;
  event_at: string;
};

// "de les 8:00", "de l'1:00", "d'ahir a les 14:00", "del 9/12 a les 14:00"
function of(at: Date, now: Date): string {
  const w = when(at, now);
  if (w.startsWith("ahir")) return `d'${w}`;
  if (w.startsWith("el ")) return `d${w}`;
  return `de ${w}`;
}

// Text curt: l'únic número important (la tensió d'ara) va al títol; a sota, què ha passat.
//   llindar   "🚨🚨 Prat de baix · 2,8 kV 🚨🚨"   "Per sota de l'avís. Revisa el fil."
//   canvi     "Prat de baix · 2,8 kV ↓"     "Ha baixat 2,4 kV"
//   diari     "Prat de baix · 5,2 kV"       "Lectura de les 8:00"
export function alertText(a: Alert, now = new Date()): { title: string; body: string } {
  const name = a.device_name?.trim() || a.device_code;
  const value = kv(a.event_kv);
  const change = a.change_kv !== null && a.ref_at ? Number(a.change_kv) : null;

  if (a.crossed) {
    return { title: `🚨🚨 ${name} · ${value} 🚨🚨`, body: "Per sota de l'avís. Revisa el fil." };
  }
  if (change !== null) {
    return {
      title: `${name} · ${value} ${change < 0 ? "↓" : "↑"}`,
      body: `Ha ${change < 0 ? "baixat" : "pujat"} ${kv(Math.abs(change))}`,
    };
  }
  const below = Number(a.event_kv) < Number(a.threshold_kv);
  return {
    title: `${name} · ${value}`,
    body: `Lectura ${of(new Date(a.event_at), now)}${below ? " · per sota de l'avís" : ""}`,
  };
}

// --- Funció ---------------------------------------------------------------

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
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return reply(400, { ok: false, error: "invalid_json" });
    }

    const readings = parseReadings(body);
    if (!readings) {
      return reply(400, { ok: false, error: "invalid_voltage" });
    }

    const battery = optionalNumber(body.b, 0, 10);
    const rssi = optionalNumber(body.r, -150, 0);
    const fw = typeof body.fw === "string" ? body.fw.slice(0, 40) : null;
    const reason = typeof body.m === "string" && REASONS.has(body.m) ? body.m : null;
    if (battery === undefined || rssi === undefined || (body.m !== undefined && reason === null)) {
      return reply(400, { ok: false, error: "invalid_field" });
    }

    const { data, error } = await ctx.supabaseAdmin.rpc("ingest_batch", {
      p_device_token: token,
      p_readings: readings,
      p_reason: reason,
      p_rssi: rssi === null ? null : Math.round(rssi),
      p_battery_v: battery,
      p_fw_version: fw,
    });

    if (error) {
      if (error.code === "28000") {
        return reply(401, { ok: false, error: "unauthorized" });
      }
      console.error("ingest_batch failed", error.code, error.message);
      return reply(500, { ok: false, error: "server_error" });
    }

    const row = Array.isArray(data) ? data[0] : data;
    const now = new Date();

    if (row?.alert_id) {
      const text = alertText(row as Alert, now);
      const { error: upErr } = await ctx.supabaseAdmin.from("alerts").update(text).eq("id", row.alert_id);
      if (upErr) console.error("alert text failed", upErr.code, upErr.message);
      console.log("alert", row.device_code, JSON.stringify(text));
      // La notificació s'envia en segon pla: l'equip no ha d'esperar (i pot apagar el mòdem).
      // Si no s'envia, la funció avisos la reintenta cada hora.
      if (!upErr) {
        const job = pushAlert(ctx.supabaseAdmin, {
          id: row.alert_id,
          device_code: row.device_code,
          ...text,
          urgent: row.crossed || row.change_kv !== null,
        }).catch((err) => console.error("push failed", (err as Error).message));
        // deno-lint-ignore no-explicit-any
        const runtime = (globalThis as any).EdgeRuntime;
        if (runtime?.waitUntil) runtime.waitUntil(job);
        else await job;
      }
    }

    console.log("readings", row?.device_code, reason ?? "v1", `${row?.saved}/${readings.length}`);

    const nextAt = row?.next_send_at ? new Date(row.next_send_at).getTime() : null;
    return reply(200, {
      ok: true,
      server_time: Math.floor(now.getTime() / 1000),
      threshold_kv: row?.threshold_kv === null || row?.threshold_kv === undefined ? null : Number(row.threshold_kv),
      next_s: nextAt === null ? null : Math.max(60, Math.round((nextAt - now.getTime()) / 1000)),
      saved: row?.saved ?? 0,
    });
  }),
};
