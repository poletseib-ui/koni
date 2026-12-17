// PicaVolt · Entorn de simulació local
//
// Ús (a la carpeta koni):
//   node tools/sim/server.mjs
//
// Obre http://localhost:5500/sim/ per:
//   1. Preparar una comanda (crear equip, carregar token, prova de banc, etiqueta i targeta).
//   2. Fer de TTGO virtual (prémer el botó, enviar lectures, mode automàtic).
//   3. Fer de client (QR d'alta) i entrar a l'app.
//
// A http://localhost:5500/ serveix la web local (carpeta web/) per provar canvis abans de publicar.
// Només escolta a 127.0.0.1. Els tokens dels equips no s'envien mai al navegador.

import { createServer } from "node:http";
import { readFile, writeFile, rm } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { join, normalize, extname, sep } from "node:path";
import {
  ROOT, DEVICES_DIR, PUBLIC_BASE, LOCAL_BASE,
  isCode, hasDeviceEnv, readDeviceEnv, createDevice, altaUrl, sendReading, sendBatch, runSql,
} from "../lib/koni.mjs";

const PORT = Number(process.env.PORT) || 5500;
// Puja-la quan la pàgina necessiti rutes noves: si el servidor en marxa és més antic, la pàgina ho diu.
const API_VERSION = 3;
const WEB = normalize(join(ROOT, "web"));
const SIM = normalize(join(ROOT, "tools", "sim", "public"));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json",
};

// Passos de preparació (es desen a tools/devices/<CODI>.prep.json)
const STEPS = ["creat", "token", "banc", "etiqueta", "targeta", "empaquetat"];

const prepFile = (code) => join(DEVICES_DIR, `${code}.prep.json`);

async function readPrep(code) {
  try {
    return JSON.parse(await readFile(prepFile(code), "utf8"));
  } catch {
    return { sim: false, steps: {} }; // equips creats fora del simulador (p. ex. PV-SHKYS)
  }
}

async function writePrep(code, prep) {
  await writeFile(prepFile(code), JSON.stringify(prep, null, 2));
}

function localCodes() {
  if (!existsSync(DEVICES_DIR)) return [];
  return readdirSync(DEVICES_DIR)
    .filter((f) => f.endsWith(".env"))
    .map((f) => f.slice(0, -4))
    .filter(isCode);
}

const LIST_SQL = `
select d.code, d.name, d.farm_id, f.name as farm_name, d.claimed_at, d.last_seen_at, d.fw_version, d.threshold_kv,
       d.blocked_at, (select b.reason from private.device_blocks b where b.device_id = d.id) as block_reason,
       lr.voltage_kv as last_kv, lr.received_at as last_at,
       (select count(*) from public.readings r2 where r2.device_id = d.id) as n_readings,
       (select count(*) from public.farm_members fm where fm.farm_id = d.farm_id) as n_members
from public.devices d
left join public.farms f on f.id = d.farm_id
left join lateral (
  select voltage_kv, measured_at as received_at from public.readings r
  where r.device_id = d.id order by r.measured_at desc limit 1
) lr on true
order by d.created_at;`;

// Totes les finques, amb els seus equips i membres (per moure equips quan un client s'ha equivocat).
const FARMS_SQL = `
select f.id, f.name, f.created_at,
       coalesce((select json_agg(d.code order by d.code) from public.devices d where d.farm_id = f.id), '[]') as devices,
       coalesce((select json_agg(json_build_object('name', coalesce(m.display_name, ''), 'role', m.role,
                                                   'email', u.email is not null) order by m.role desc, m.created_at)
                 from public.farm_members m join auth.users u on u.id = m.user_id
                 where m.farm_id = f.id), '[]') as members
from public.farms f
order by lower(f.name), f.created_at;`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Mou un equip (amb tot l'historial) a una altra finca. Opcionalment esborra la finca d'origen si queda
// sense equips (amb els seus membres i invitacions; els usuaris no s'esborren).
const moveSql = (code, farmId, dropEmpty) => `
begin;
create temp table t_from on commit drop as select farm_id from public.devices where code = '${code}';
update public.devices set farm_id = '${farmId}'
  where code = '${code}' and exists (select 1 from public.farms where id = '${farmId}');
${dropEmpty ? `delete from public.farms f where f.id in (select farm_id from t_from) and f.id <> '${farmId}'
  and not exists (select 1 from public.devices d where d.farm_id = f.id);` : ""}
commit;
select d.farm_id, f.name as farm_name from public.devices d left join public.farms f on f.id = d.farm_id
where d.code = '${code}';`;

// Esborra un equip i tot el que en depèn: lectures, finca si queda buida i usuaris sense altres finques
// (mai els administradors).
const deleteSql = (code) => `
begin;
create temp table t_dev on commit drop as select id, farm_id from public.devices where code = '${code}';
create temp table t_users on commit drop as
  select fm.user_id from public.farm_members fm
  where fm.farm_id in (select farm_id from t_dev)
    and not exists (select 1 from public.farm_members o where o.user_id = fm.user_id
                    and o.farm_id not in (select farm_id from t_dev where farm_id is not null))
    and not exists (select 1 from private.admins a where a.user_id = fm.user_id);
delete from public.readings where device_id in (select id from t_dev);
delete from public.installations where device_id in (select id from t_dev);
delete from private.device_secrets where device_id in (select id from t_dev);
delete from public.devices where id in (select id from t_dev);
delete from public.farm_members fm where fm.farm_id in (select farm_id from t_dev)
  and not exists (select 1 from public.devices d where d.farm_id = fm.farm_id);
delete from public.farms f where f.id in (select farm_id from t_dev)
  and not exists (select 1 from public.devices d where d.farm_id = f.id);
delete from auth.users where id in (select user_id from t_users)
  and not exists (select 1 from public.farm_members fm where fm.user_id = auth.users.id);
commit;
select count(*) as remaining from public.devices where code = '${code}';`;

// Tauler: l'estat de tots els equips i els últims avisos, en una sola consulta (la CLI és lenta).
const DASHBOARD_SQL = `
select
  (select coalesce(json_agg(x order by x.created_at), '[]') from (
     select d.code, d.name, f.name as farm_name, d.created_at, d.claimed_at, d.last_seen_at, d.fw_version,
            d.threshold_kv, d.blocked_at, b.reason as block_reason,
            lr.voltage_kv as last_kv, lr.rssi as last_rssi, lr.measured_at as last_at,
            (select count(*) from public.readings r where r.device_id = d.id
               and r.received_at > now() - interval '24 hours') as n24,
            (select count(*) from public.readings r where r.device_id = d.id
               and r.received_at > now() - interval '7 days') as n7d,
            (select count(*) from public.farm_members m where m.farm_id = d.farm_id) as n_members,
            (select count(distinct s.user_id) from public.push_subscriptions s
               join public.farm_members m on m.user_id = s.user_id where m.farm_id = d.farm_id) as n_push,
            (select count(*) from public.alerts a where a.device_id = d.id
               and a.created_at > now() - interval '7 days') as alerts7d,
            (select count(*) from public.alerts a where a.device_id = d.id and a.pushed_at is null
               and a.created_at between now() - interval '7 days' and now() - interval '1 hour') as unsent
     from public.devices d
     left join public.farms f on f.id = d.farm_id
     left join private.device_blocks b on b.device_id = d.id
     left join lateral (
       select voltage_kv, rssi, measured_at from public.readings r
       where r.device_id = d.id order by r.measured_at desc limit 1
     ) lr on true
  ) x) as devices,
  (select coalesce(json_agg(y order by y.created_at desc), '[]') from (
     select d.code, a.reason, a.title, a.created_at, a.pushed_at
     from public.alerts a join public.devices d on d.id = a.device_id
     order by a.id desc limit 30
  ) y) as alerts,
  now() as server_time;`;

// Bloqueja o desbloqueja un equip (impagament o incidència). Les lectures es continuen desant,
// però la finca no les veu ni rep avisos (migració bloquejar_equips). El motiu només el veus tu.
const sqlText = (t) => `'${String(t).replace(/\0/g, "").replace(/'/g, "''")}'`;
const blockSql = (code, blocked, reason) => `
begin;
update public.devices set blocked_at = ${blocked ? "coalesce(blocked_at, now())" : "null"} where code = '${code}';
${blocked
    ? `insert into private.device_blocks (device_id, reason)
  select id, ${reason ? sqlText(reason) : "null"} from public.devices where code = '${code}'
  on conflict (device_id) do update set reason = excluded.reason;`
    : `delete from private.device_blocks where device_id = (select id from public.devices where code = '${code}');`}
commit;
select blocked_at from public.devices where code = '${code}';`;

// --- API -------------------------------------------------------------------

// Persones de la finca d'un equip: rol, si té correu (emmascarat), entrada i últim accés
const peopleSql = (code) => `
  select f.id as farm_id, f.name as farm_name,
    coalesce((select json_agg(p order by p.role desc, p.joined_at) from (
      select m.user_id, m.role, m.display_name, m.joined_at, u.last_sign_in_at,
             case when coalesce(u.email, '') = '' then null
                  else left(u.email, 1) || '***' || substr(u.email, strpos(u.email, '@')) end as email_hint,
             (select count(*) from private.farm_invites i
               where i.replaces_user = m.user_id and i.farm_id = f.id and i.used_at is null and i.expires_at > now())::int as pending
      from public.farm_members m left join auth.users u on u.id = m.user_id
      where m.farm_id = f.id) p), '[]') as people
  from public.devices d join public.farms f on f.id = d.farm_id
  where d.code = '${code}';`;

const recoverSql = (farmId, userId) => `select * from private.create_person_recovery('${farmId}', '${userId}');`;

// Treure una persona de la finca (també les seves recuperacions pendents)
const removePersonSql = (farmId, userId) => `
  update private.farm_invites set expires_at = now()
   where farm_id = '${farmId}' and replaces_user = '${userId}' and used_at is null and expires_at > now();
  delete from public.farm_members where farm_id = '${farmId}' and user_id = '${userId}';
  select count(*)::int as remaining from public.farm_members where farm_id = '${farmId}' and user_id = '${userId}';`;

async function listDevices() {
  const rows = await runSql(LIST_SQL);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const codes = [...new Set([...localCodes(), ...rows.map((r) => r.code)])];
  return Promise.all(
    codes.map(async (code) => ({
      code,
      local: hasDeviceEnv(code),
      prep: hasDeviceEnv(code) ? await readPrep(code) : null,
      db: byCode.get(code) ?? null,
    })),
  );
}

async function api(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "devices", code?, action?]
  const code = parts[2];
  const action = parts[3];
  const json = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  // GET /api/farms  -> totes les finques (per moure equips)
  if (parts[1] === "farms" && !parts[2] && req.method === "GET") return json(200, { farms: await runSql(FARMS_SQL) });

  // GET /api/version  -> per saber si cal reiniciar el servidor
  if (parts[1] === "version" && req.method === "GET") return json(200, { api: API_VERSION });

  // GET /api/dashboard  -> estat de tots els equips (pestanya Tauler)
  if (parts[1] === "dashboard" && req.method === "GET") {
    const [row] = await runSql(DASHBOARD_SQL);
    return json(200, row);
  }

  if (parts[1] !== "devices") return json(404, { error: "No trobat" });

  // GET /api/devices/:code/people  -> persones de la finca de l'equip
  if (action === "people" && !parts[4] && req.method === "GET") {
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    const [row] = await runSql(peopleSql(code));
    if (!row) return json(404, { error: "Aquest equip no és de cap finca" });
    return json(200, row);
  }

  // POST /api/devices/:code/people/:userId/recover?base=public|local  -> enllaç de recuperació d'aquella persona
  // (entra amb el seu rol i el mòbil nou ocupa el seu lloc)
  if (action === "people" && UUID_RE.test(parts[4] ?? "") && parts[5] === "recover" && req.method === "POST") {
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    const [farm] = await runSql(peopleSql(code));
    if (!farm) return json(404, { error: "Aquest equip no és de cap finca" });
    const [row] = await runSql(recoverSql(farm.farm_id, parts[4]));
    if (!row?.code) return json(500, { error: "No s'ha pogut crear l'enllaç" });
    const base = url.searchParams.get("base") === "local" ? LOCAL_BASE : PUBLIC_BASE;
    const link = new URL("alta.html", base);
    link.searchParams.set("c", row.code);
    const pretty = `${row.code.slice(0, 5)}-${row.code.slice(5)}`;
    const message = `Hola ${row.invitee_name}! Aquí tens l'enllaç per tornar a entrar a PicaVolt (${row.farm_name}). `
      + `Obre'l al mòbil: ${link.href} (codi ${pretty}). Caduca en 48 hores i només es pot fer servir un cop. `
      + `Quan hi tornis a ser, guarda el teu correu a l'app (Configuració) per no dependre de ningú la pròxima vegada.`;
    return json(200, { link: link.href, code: pretty, message, role: row.role, name: row.invitee_name, farm_name: row.farm_name });
  }

  // DELETE /api/devices/:code/people/:userId  -> treure aquella persona de la finca
  if (action === "people" && UUID_RE.test(parts[4] ?? "") && !parts[5] && req.method === "DELETE") {
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    const [farm] = await runSql(peopleSql(code));
    if (!farm) return json(404, { error: "Aquest equip no és de cap finca" });
    const [row] = await runSql(removePersonSql(farm.farm_id, parts[4]));
    if (Number(row?.remaining) !== 0) return json(500, { error: "No s'ha pogut treure" });
    return json(200, { ok: true });
  }

  // POST /api/devices/:code/move {farmId, dropEmpty}  -> qualsevol equip de Supabase, no cal tenir-lo en aquest ordinador
  if (action === "move" && req.method === "POST") {
    const body = await readJson(req);
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    if (!UUID_RE.test(String(body.farmId ?? ""))) return json(400, { error: "Finca no vàlida" });
    const [row] = await runSql(moveSql(code, body.farmId, body.dropEmpty === true));
    if (!row) return json(404, { error: "Aquest equip no és a Supabase" });
    if (row.farm_id !== body.farmId) return json(409, { error: "No s'ha pogut moure (la finca de destí no existeix?)" });
    return json(200, { ok: true, farm_name: row.farm_name });
  }

  // POST /api/devices/:code/block {blocked, reason}  -> qualsevol equip de Supabase
  if (action === "block" && req.method === "POST") {
    const body = await readJson(req);
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    const blocked = body.blocked === true;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
    const [row] = await runSql(blockSql(code, blocked, reason));
    if (!row) return json(404, { error: "Aquest equip no és a Supabase" });
    if (!!row.blocked_at !== blocked) return json(500, { error: "No s'ha pogut canviar el bloqueig" });
    return json(200, { ok: true, blocked_at: row.blocked_at });
  }

  // DELETE /api/devices/:code?confirm=:code  -> qualsevol equip de Supabase, amb lectures i finca si queda buida.
  // Cal repetir el codi a confirm (la pàgina el fa escriure) perquè no s'esborri cap equip real per error.
  if (code && !action && req.method === "DELETE") {
    if (!isCode(code)) return json(400, { error: "Codi d'equip no vàlid" });
    if (url.searchParams.get("confirm") !== code) return json(400, { error: "Cal confirmar el codi de l'equip" });
    const [row] = await runSql(deleteSql(code));
    if (Number(row?.remaining) !== 0) return json(500, { error: "No s'ha pogut esborrar l'equip." });
    for (const suffix of [".env", ".prep.json", "-alta.txt", "-alta.html"]) {
      await rm(join(DEVICES_DIR, `${code}${suffix}`), { force: true });
    }
    return json(200, { ok: true });
  }

  // GET /api/devices
  if (!code && req.method === "GET") return json(200, { devices: await listDevices(), steps: STEPS });

  // POST /api/devices  -> equip nou (marcat com a simulat)
  if (!code && req.method === "POST") {
    const newCode = await createDevice();
    await writePrep(newCode, { sim: true, created_at: new Date().toISOString(), steps: { creat: new Date().toISOString() } });
    return json(201, { code: newCode });
  }

  if (!isCode(code) || !hasDeviceEnv(code)) return json(404, { error: "Equip desconegut en aquest ordinador" });
  const prep = await readPrep(code);
  const body = req.method === "POST" ? await readJson(req) : {};

  // POST /api/devices/:code/step {step, done}
  if (action === "step" && req.method === "POST") {
    if (!STEPS.includes(body.step) || body.step === "creat") return json(400, { error: "Pas no vàlid" });
    if (!prep.sim && !prep.ttgo) return json(403, { error: "La preparació d'aquest equip no es controla aquí." });
    prep.steps ??= {};
    if (body.done) prep.steps[body.step] = new Date().toISOString();
    else delete prep.steps[body.step];
    await writePrep(code, prep);
    return json(200, { prep });
  }

  // GET /api/devices/:code/card?base=public|local  -> dades per imprimir etiqueta i targeta
  if (action === "card" && req.method === "GET") {
    const base = url.searchParams.get("base") === "local" ? LOCAL_BASE : PUBLIC_BASE;
    // labelUrl: el QR de l'etiqueta de l'equip obre aquest equip a l'app (si és teu).
    const labelUrl = `${base}?equip=${encodeURIComponent(code)}`;
    return json(200, { code, claimCode: readDeviceEnv(code).KONI_CLAIM_CODE, altaUrl: altaUrl(code, base), labelUrl });
  }

  // POST /api/devices/:code/reading {v, b, r}  -> el TTGO virtual envia una lectura
  if (action === "reading" && req.method === "POST") {
    if (!prep.steps?.token && prep.sim) {
      return json(409, { error: "El TTGO encara no té el token carregat (pas 2)." });
    }
    const v = Number(body.v);
    if (!Number.isFinite(v) || v < 0 || v > 20) return json(400, { error: "kV fora de rang (0-20)" });
    const result = await sendReading(code, {
      v,
      b: Number.isFinite(Number(body.b)) ? Number(body.b) : 3.95,
      r: Number.isFinite(Number(body.r)) ? Math.round(Number(body.r)) : -85,
      fw: "simulador-0.2",
    });
    // La primera lectura bona abans de l'alta compta com a prova de banc.
    if (result.status === 200 && prep.sim && !prep.steps.banc) {
      prep.steps.banc = new Date().toISOString();
      await writePrep(code, prep);
    }
    return json(200, result);
  }

  // POST /api/devices/:code/batch {l, m, b, r}  -> el TTGO virtual envia un lot (format v2)
  if (action === "batch" && req.method === "POST") {
    if (!prep.steps?.token && prep.sim) {
      return json(409, { error: "El TTGO encara no té el token carregat (pas 2)." });
    }
    if (!Array.isArray(body.l) || !body.l.length) return json(400, { error: "Cap lectura" });
    const result = await sendBatch(code, {
      l: body.l,
      m: body.m,
      b: Number.isFinite(Number(body.b)) ? Number(body.b) : 3.95,
      r: Number.isFinite(Number(body.r)) ? Math.round(Number(body.r)) : -85,
    });
    if (result.status === 200 && prep.sim && !prep.steps.banc) {
      prep.steps.banc = new Date().toISOString();
      await writePrep(code, prep);
    }
    // Per veure al registre l'avís que ha generat el servidor (el push és un pas posterior)
    if (result.status === 200) {
      const [alert] = await runSql(`select a.title, a.body from public.alerts a join public.devices d on d.id = a.device_id
        where d.code = '${code}' and a.created_at > now() - interval '30 seconds' order by a.id desc limit 1;`);
      if (alert?.body) result.alert = alert;
    }
    return json(200, result);
  }

  return json(405, { error: "Mètode no permès" });
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) throw new Error("Cos massa gran");
  }
  return raw ? JSON.parse(raw) : {};
}

// --- Fitxers estàtics --------------------------------------------------------

async function serveStatic(res, baseDir, relPath) {
  let file = normalize(join(baseDir, decodeURIComponent(relPath)));
  if (file !== baseDir && !file.startsWith(baseDir + sep)) {
    res.writeHead(403);
    return res.end();
  }
  if (relPath === "" || relPath.endsWith("/")) file = join(file, "index.html");
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("No trobat");
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    if (url.pathname === "/sim") {
      res.writeHead(302, { Location: "/sim/" });
      return res.end();
    }
    if (url.pathname.startsWith("/sim/")) return await serveStatic(res, SIM, url.pathname.slice(5));
    return await serveStatic(res, WEB, url.pathname.slice(1));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: err.message }));
  }
})
  .on("error", (err) => {
    if (err.code !== "EADDRINUSE") throw err;
    console.error(`\nEl port ${PORT} ja està ocupat: hi ha una altra Gestió PicaVolt engegada (potser una versió antiga).`);
    console.error("Obre-la amb l'accés directe «Gestió PicaVolt» de l'escriptori: tanca l'antiga i engega la més nova.");
    console.error(`O, per provar-ne una altra a la vegada: PORT=${PORT + 1} node tools/sim/server.mjs\n`);
    process.exit(1);
  })
  .listen(PORT, "127.0.0.1", () => {
    console.log(`Gestió PicaVolt:  http://localhost:${PORT}/sim/`);
    console.log(`Web local:    http://localhost:${PORT}/`);
  });
