-- =====================================================================
-- KONI · ingest_batch sense taula temporal
-- La primera versió feia servir una taula temporal; si mai es cridava dos
-- cops a la mateixa transacció, fallava. Ara les lectures noves es guarden
-- en una variable. La lògica dels avisos és la mateixa.
-- =====================================================================

create or replace function public.ingest_batch(
  p_device_token text,
  p_readings     jsonb,
  p_reason       text default null,
  p_rssi         smallint default null,
  p_battery_v    numeric default null,
  p_fw_version   text default null
)
returns table (
  device_id     uuid,
  device_code   text,
  device_name   text,
  farm_id       uuid,
  threshold_kv  numeric,
  saved         int,
  alert_id      bigint,
  is_daily      boolean,
  change_kv     numeric,
  crossed       boolean,
  ref_kv        numeric,
  ref_at        timestamptz,
  event_kv      numeric,
  event_at      timestamptz,
  next_send_at  timestamptz
)
language plpgsql volatile security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  c_default_threshold constant numeric := 3.0;  -- el mateix que DEFAULT_THRESHOLD_KV de l'app
  c_change_kv         constant numeric := 2.0;
  v_device    public.devices%rowtype;
  v_threshold numeric;
  v_ref_kv    numeric;
  v_ref_at    timestamptz;
  v_saved     int;
  v_daily     boolean := (p_reason = 'prog');
  v_change_kv numeric;      -- nivell 2: lectura que el dispara
  v_change_at timestamptz;
  v_cross_kv  numeric;      -- nivell 3: lectura que el dispara
  v_cross_at  timestamptz;
  v_event_kv  numeric;
  v_event_at  timestamptz;
  v_alert_id  bigint;
  v_new       jsonb;        -- lectures noves desades: [{measured_at, voltage_kv}]
begin
  select d.* into v_device
  from private.device_secrets s
  join public.devices d on d.id = s.device_id
  where s.token_hash = private.sha256_hex(p_device_token);

  if v_device.id is null then
    raise exception 'Equip no reconegut' using errcode = '28000';
  end if;

  if jsonb_typeof(p_readings) is distinct from 'array' or jsonb_array_length(p_readings) = 0 then
    raise exception 'Cap lectura' using errcode = '22023';
  end if;

  v_threshold := coalesce(v_device.threshold_kv, c_default_threshold);

  -- Referència: última dada registrada abans d'aquest lot
  select r.voltage_kv, r.measured_at into v_ref_kv, v_ref_at
  from public.readings r
  where r.device_id = v_device.id
  order by r.measured_at desc
  limit 1;

  -- Desa les lectures noves (les repetides per número s'ignoren)
  with src as (
    select (e->>'n')::bigint as seq,
           now() - make_interval(secs => (e->>'a')::double precision) as measured_at,
           round((e->>'v')::numeric, 2) as voltage_kv,
           (e->>'a')::numeric = min((e->>'a')::numeric) over () as is_newest
    from jsonb_array_elements(p_readings) e
  ), ins as (
    insert into public.readings (device_id, seq, measured_at, voltage_kv, battery_v, rssi)
    select v_device.id, s.seq, s.measured_at, s.voltage_kv,
           case when s.is_newest then p_battery_v end,
           case when s.is_newest then p_rssi end
    from src s
    order by s.measured_at
    on conflict (device_id, seq) where seq is not null do nothing
    returning measured_at, voltage_kv
  )
  select coalesce(jsonb_agg(jsonb_build_object('measured_at', i.measured_at, 'voltage_kv', i.voltage_kv)), '[]'),
         count(*)
  into v_new, v_saved
  from ins i;

  update public.devices
  set last_seen_at = now(),
      fw_version   = coalesce(p_fw_version, fw_version)
  where id = v_device.id;

  -- Nivells 2 i 3: primera lectura nova que compleix la regla
  if v_ref_kv is not null then
    select t.voltage_kv, t.measured_at into v_change_kv, v_change_at
    from jsonb_to_recordset(v_new) as t(measured_at timestamptz, voltage_kv numeric)
    where abs(t.voltage_kv - v_ref_kv) >= c_change_kv
    order by t.measured_at
    limit 1;

    if v_ref_kv >= v_threshold then
      select t.voltage_kv, t.measured_at into v_cross_kv, v_cross_at
      from jsonb_to_recordset(v_new) as t(measured_at timestamptz, voltage_kv numeric)
      where t.voltage_kv < v_threshold
      order by t.measured_at
      limit 1;
    end if;
  end if;

  -- La lectura de l'avís: la primera que dispara un nivell; si no n'hi ha, l'última
  if v_change_at is not null and (v_cross_at is null or v_change_at <= v_cross_at) then
    v_event_kv := v_change_kv; v_event_at := v_change_at;
  elsif v_cross_at is not null then
    v_event_kv := v_cross_kv; v_event_at := v_cross_at;
  else
    select t.voltage_kv, t.measured_at into v_event_kv, v_event_at
    from jsonb_to_recordset(v_new) as t(measured_at timestamptz, voltage_kv numeric) order by t.measured_at desc limit 1;
  end if;

  -- Només equips donats d'alta (amb finca) generen avisos
  if v_device.farm_id is not null and v_saved > 0
     and (v_daily or v_change_at is not null or v_cross_at is not null) then
    insert into public.alerts (device_id, reason, is_daily, change_kv, crossed, threshold_kv,
                               ref_kv, ref_at, event_kv, event_at)
    values (v_device.id, p_reason, v_daily, v_change_kv - v_ref_kv, v_cross_at is not null,
            v_threshold, v_ref_kv, v_ref_at, v_event_kv, v_event_at)
    returning id into v_alert_id;
  end if;

  return query
  select v_device.id, v_device.code, v_device.name, v_device.farm_id, v_threshold, v_saved,
         v_alert_id,
         (v_alert_id is not null and v_daily),
         case when v_alert_id is not null then v_change_kv - v_ref_kv end,
         (v_alert_id is not null and v_cross_at is not null),
         v_ref_kv, v_ref_at, v_event_kv, v_event_at,
         private.next_scheduled_send();
end;
$$;

