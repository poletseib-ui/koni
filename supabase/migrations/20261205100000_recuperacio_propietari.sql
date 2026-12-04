-- =====================================================================
-- KONI · Recuperar l'accés sense correu
-- Si un client canvia de mòbil o esborra l'app i no té família a la finca,
-- KONI (l'administrador) genera una invitació de recuperació com a PROPIETARI
-- a partir de la referència de l'equip i li envia l'enllaç per WhatsApp.
--  - Només es pot crear des de les eines locals (rol postgres), no des de l'app.
--  - Un sol ús, caduca en 48 hores.
-- =====================================================================

alter table private.farm_invites
  add column role text not null default 'member' check (role in ('member', 'owner'));

-- La vista prèvia diu si és una recuperació (per mostrar el text adequat)
drop function public.invite_preview(text);
create function public.invite_preview(p_code text)
returns table (farm_name text, invitee_name text, is_recovery boolean)
language sql stable security definer
set search_path = ''
as $$
  select f.name, i.invitee_name, i.role = 'owner'
  from private.farm_invites i
  join public.farms f on f.id = i.farm_id
  where i.code_hash = private.sha256_hex(upper(trim(p_code)))
    and i.used_at is null
    and i.expires_at > now()
    and (select auth.uid()) is not null;
$$;

revoke all on function public.invite_preview(text) from public, anon;
grant execute on function public.invite_preview(text) to authenticated;

-- Acceptar: entra amb el rol de la invitació (una recuperació et fa propietari)
create or replace function public.accept_farm_invite(p_code text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_invite private.farm_invites%rowtype;
begin
  if v_uid is null then
    raise exception 'Cal iniciar sessió' using errcode = '42501';
  end if;

  select * into v_invite
  from private.farm_invites i
  where i.code_hash = private.sha256_hex(upper(trim(p_code)))
    and i.used_at is null
    and i.expires_at > now()
  for update;

  if v_invite.id is null then
    raise exception 'Invitació no vàlida, caducada o ja utilitzada' using errcode = 'P0002';
  end if;

  insert into public.farm_members (farm_id, user_id, role, display_name)
  values (v_invite.farm_id, v_uid, v_invite.role, v_invite.invitee_name)
  on conflict (farm_id, user_id) do update
    set role = case when excluded.role = 'owner' then 'owner' else public.farm_members.role end;

  update private.farm_invites set used_by = v_uid, used_at = now() where id = v_invite.id;

  return v_invite.farm_id;
end;
$$;

-- Crear una recuperació a partir de la referència de l'equip (només eines locals)
create or replace function private.create_recovery_invite(p_device_code text)
returns table (code text, farm_name text, device_name text, owners integer, members integer)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_farm   uuid;
  v_code   text;
  v_name   text;
begin
  select d.farm_id into v_farm from public.devices d where d.code = upper(trim(p_device_code));
  if v_farm is null then
    raise exception 'Equip inexistent o sense finca: %', p_device_code using errcode = 'P0002';
  end if;

  select coalesce(
    (select m.display_name from public.farm_members m
     where m.farm_id = v_farm and m.role = 'owner' and m.display_name is not null
     order by m.joined_at limit 1),
    'Propietari') into v_name;

  loop
    v_code := private.random_string(10);
    exit when not exists (select 1 from private.farm_invites i where i.code_hash = private.sha256_hex(v_code))
          and not exists (select 1 from private.device_secrets s where s.claim_code_hash = private.sha256_hex(v_code));
  end loop;

  insert into private.farm_invites (farm_id, code_hash, invitee_name, role, expires_at)
  values (v_farm, private.sha256_hex(v_code), v_name, 'owner', now() + interval '48 hours');

  return query
    select v_code, f.name, d.name,
           (select count(*)::int from public.farm_members m where m.farm_id = v_farm and m.role = 'owner'),
           (select count(*)::int from public.farm_members m where m.farm_id = v_farm and m.role = 'member')
    from public.farms f
    join public.devices d on d.farm_id = f.id and d.code = upper(trim(p_device_code))
    where f.id = v_farm;
end;
$$;

revoke all on function private.create_recovery_invite(text) from public, anon, authenticated;
