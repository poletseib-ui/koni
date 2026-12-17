-- =====================================================================
-- PicaVolt · Recuperar una persona concreta (des de la Gestió)
-- Abans, l'enllaç de recuperació sempre feia entrar com a PROPIETARI, fos qui fos.
-- Ara l'administrador tria a qui recupera: l'enllaç porta el rol que tenia
-- aquella persona i, quan s'accepta, el mòbil nou ocupa el seu lloc (l'accés
-- vell es treu de la finca, així no queden accessos fantasma).
-- =====================================================================

alter table private.farm_invites
  add column recovery      boolean not null default false,
  add column replaces_user uuid references auth.users (id) on delete set null;

-- Les recuperacions fetes fins ara (eina de terminal) eren de propietari i sense autor
update private.farm_invites set recovery = true where role = 'owner' and created_by is null;

-- Vista prèvia: també diu el rol, perquè l'alta expliqui com entrarà
drop function public.invite_preview(text);
create function public.invite_preview(p_code text)
returns table (farm_name text, invitee_name text, is_recovery boolean, role text)
language sql stable security definer
set search_path = ''
as $$
  select f.name, i.invitee_name, i.recovery, i.role
  from private.farm_invites i
  join public.farms f on f.id = i.farm_id
  where i.code_hash = private.sha256_hex(upper(trim(p_code)))
    and i.used_at is null
    and i.expires_at > now()
    and (select auth.uid()) is not null;
$$;
revoke all on function public.invite_preview(text) from public, anon;
grant execute on function public.invite_preview(text) to authenticated;

-- Acceptar: entra amb el rol de la invitació. Si és la recuperació d'una persona,
-- el mòbil nou n'ocupa el lloc i l'accés vell surt de la finca.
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

  if v_invite.replaces_user is not null and v_invite.replaces_user <> v_uid then
    delete from public.farm_members m
    where m.farm_id = v_invite.farm_id and m.user_id = v_invite.replaces_user;
  end if;

  update private.farm_invites set used_by = v_uid, used_at = now() where id = v_invite.id;
  return v_invite.farm_id;
end;
$$;

-- Crear la recuperació d'una persona de la finca (només eines locals: rol postgres)
create or replace function private.create_person_recovery(p_farm_id uuid, p_user_id uuid)
returns table (code text, farm_name text, invitee_name text, role text)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_member public.farm_members%rowtype;
  v_name   text;
  v_code   text;
begin
  select * into v_member from public.farm_members m where m.farm_id = p_farm_id and m.user_id = p_user_id;
  if v_member.user_id is null then
    raise exception 'Aquesta persona no és de la finca' using errcode = 'P0002';
  end if;

  v_name := coalesce(v_member.display_name, case when v_member.role = 'owner' then 'Propietari' else 'Membre' end);

  loop
    v_code := private.random_string(10);
    exit when not exists (select 1 from private.farm_invites i where i.code_hash = private.sha256_hex(v_code))
          and not exists (select 1 from private.device_secrets s where s.claim_code_hash = private.sha256_hex(v_code));
  end loop;

  -- Una sola recuperació viva per persona: les anteriors sense fer servir caduquen ara
  update private.farm_invites i set expires_at = now()
  where i.replaces_user = p_user_id and i.farm_id = p_farm_id and i.used_at is null and i.expires_at > now();

  insert into private.farm_invites (farm_id, code_hash, invitee_name, role, expires_at, recovery, replaces_user)
  values (p_farm_id, private.sha256_hex(v_code), v_name, v_member.role, now() + interval '48 hours', true, p_user_id);

  return query select v_code, f.name, v_name, v_member.role from public.farms f where f.id = p_farm_id;
end;
$$;
revoke all on function private.create_person_recovery(uuid, uuid) from public, anon, authenticated;

-- L'eina de terminal (tools/admin/recuperar.mjs) continua fent un propietari nou: la marquem com a recuperació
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

  insert into private.farm_invites (farm_id, code_hash, invitee_name, role, expires_at, recovery)
  values (v_farm, private.sha256_hex(v_code), v_name, 'owner', now() + interval '48 hours', true);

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
