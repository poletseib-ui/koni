-- =====================================================================
-- KONI · Funcions d'equips
--  - Alta d'equip (administrador): genera codi, clau de l'equip i codi d'alta
--  - Alta per QR (client): vincula l'equip a una finca, un sol ús
--  - Recepció de lectures (servidor): valida la clau de l'equip i desa
-- Els secrets només es retornen un cop, en crear l'equip; a la BD només hi ha el hash.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Auxiliars
-- ---------------------------------------------------------------------

-- Cadena aleatòria criptogràfica sense caràcters ambigus (0/O, 1/I)
create or replace function private.random_string(p_len int)
returns text
language plpgsql volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; -- 32 símbols
  v_bytes bytea := extensions.gen_random_bytes(p_len);
  v_out text := '';
  i int;
begin
  for i in 0 .. p_len - 1 loop
    v_out := v_out || substr(v_alphabet, 1 + (get_byte(v_bytes, i) % 32), 1);
  end loop;
  return v_out;
end;
$$;

create or replace function private.sha256_hex(p text)
returns text
language sql immutable
set search_path = ''
as $$
  select encode(extensions.digest(p, 'sha256'), 'hex');
$$;

-- ---------------------------------------------------------------------
-- Alta d'equip
-- ---------------------------------------------------------------------

-- Nucli (sense comprovació de permisos): només per al servidor / SQL d'administració
create or replace function private.create_device()
returns table (device_id uuid, device_code text, device_token text, claim_code text)
language plpgsql volatile
set search_path = ''
as $$
declare
  v_code  text;
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_claim text := private.random_string(10);
  v_id    uuid;
begin
  loop
    v_code := 'KONI-' || private.random_string(5);
    exit when not exists (select 1 from public.devices d where d.code = v_code);
  end loop;

  insert into public.devices (code) values (v_code) returning id into v_id;

  insert into private.device_secrets (device_id, token_hash, claim_code_hash)
  values (v_id, private.sha256_hex(v_token), private.sha256_hex(v_claim));

  return query select v_id, v_code, v_token, v_claim;
end;
$$;

-- Versió per a l'app: només administradors
create or replace function public.admin_create_device()
returns table (device_id uuid, device_code text, device_token text, claim_code text)
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Només administradors' using errcode = '42501';
  end if;
  return query select * from private.create_device();
end;
$$;

-- ---------------------------------------------------------------------
-- Alta per QR (client)
-- ---------------------------------------------------------------------

-- Comprova un codi d'alta sense consumir-lo. Retorna el codi de l'equip o null.
create or replace function public.claim_preview(p_claim_code text)
returns text
language sql stable security definer
set search_path = ''
as $$
  select d.code
  from private.device_secrets s
  join public.devices d on d.id = s.device_id
  where s.claim_code_hash = private.sha256_hex(upper(trim(p_claim_code)))
    and s.claim_used_at is null
    and (select auth.uid()) is not null;
$$;

-- Vincula l'equip a una finca existent (p_farm_id) o en crea una de nova (p_farm_name).
create or replace function public.claim_device(
  p_claim_code   text,
  p_device_name  text,
  p_farm_id      uuid    default null,
  p_farm_name    text    default null,
  p_threshold_kv numeric default null
)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_device_id uuid;
  v_farm_id   uuid := p_farm_id;
begin
  if v_uid is null then
    raise exception 'Cal iniciar sessió' using errcode = '42501';
  end if;

  select s.device_id into v_device_id
  from private.device_secrets s
  where s.claim_code_hash = private.sha256_hex(upper(trim(p_claim_code)))
    and s.claim_used_at is null
  for update;

  if v_device_id is null then
    raise exception 'Codi d''alta no vàlid o ja utilitzat' using errcode = 'P0002';
  end if;

  if v_farm_id is not null then
    if not private.is_farm_member(v_farm_id) then
      raise exception 'No tens accés a aquesta finca' using errcode = '42501';
    end if;
  else
    if coalesce(trim(p_farm_name), '') = '' then
      raise exception 'Cal el nom de la finca' using errcode = '22023';
    end if;
    insert into public.farms (name) values (trim(p_farm_name)) returning id into v_farm_id;
    insert into public.farm_members (farm_id, user_id, role) values (v_farm_id, v_uid, 'owner');
  end if;

  update public.devices
  set farm_id      = v_farm_id,
      name         = nullif(trim(p_device_name), ''),
      threshold_kv = p_threshold_kv,
      claimed_at   = now()
  where id = v_device_id;

  update private.device_secrets
  set claim_used_at = now()
  where device_id = v_device_id;

  return v_device_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Recepció de lectures (només el servidor, amb la clau de servei)
-- ---------------------------------------------------------------------

create or replace function public.ingest_reading(
  p_device_token text,
  p_voltage_kv   numeric,
  p_battery_v    numeric default null,
  p_rssi         smallint default null,
  p_fw_version   text default null,
  p_measured_at  timestamptz default now()
)
returns table (
  device_id    uuid,
  device_code  text,
  device_name  text,
  farm_id      uuid,
  farm_name    text,
  threshold_kv numeric,
  below_threshold boolean
)
language plpgsql volatile security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_device_id uuid;
begin
  select s.device_id into v_device_id
  from private.device_secrets s
  where s.token_hash = private.sha256_hex(p_device_token);

  if v_device_id is null then
    raise exception 'Equip no reconegut' using errcode = '28000';
  end if;

  insert into public.readings (device_id, measured_at, voltage_kv, battery_v, rssi)
  values (v_device_id, p_measured_at, p_voltage_kv, p_battery_v, p_rssi);

  update public.devices
  set last_seen_at = now(),
      fw_version   = coalesce(p_fw_version, fw_version)
  where id = v_device_id;

  return query
  select d.id, d.code, d.name, d.farm_id, f.name, d.threshold_kv,
         (d.threshold_kv is not null and p_voltage_kv < d.threshold_kv)
  from public.devices d
  left join public.farms f on f.id = d.farm_id
  where d.id = v_device_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Permisos d'execució
-- ---------------------------------------------------------------------

revoke all on function private.random_string(int)  from public;
revoke all on function private.sha256_hex(text)     from public;
revoke all on function private.create_device()      from public;

revoke all on function public.admin_create_device() from public, anon;
grant execute on function public.admin_create_device() to authenticated;

revoke all on function public.claim_preview(text) from public, anon;
grant execute on function public.claim_preview(text) to authenticated;

revoke all on function public.claim_device(text, text, uuid, text, numeric) from public, anon;
grant execute on function public.claim_device(text, text, uuid, text, numeric) to authenticated;

revoke all on function public.ingest_reading(text, numeric, numeric, smallint, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.ingest_reading(text, numeric, numeric, smallint, text, timestamptz)
  to service_role;
