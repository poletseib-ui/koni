-- =====================================================================
-- KONI · Invitacions de família
--  - Qualsevol membre d'una finca pot convidar algú (enllaç d'un sol ús, 7 dies).
--  - El convidat entra com a 'member' i veu els mateixos equips.
--  - Només el propietari pot treure membres.
--  - El codi d'invitació fa servir el mateix format que el codi d'alta (10 caràcters),
--    així es pot escriure al mateix lloc de l'app.
-- =====================================================================

alter table public.farm_members
  add column display_name text check (char_length(display_name) between 1 and 60),
  add column joined_at timestamptz not null default now();

create table private.farm_invites (
  id           uuid primary key default gen_random_uuid(),
  farm_id      uuid not null references public.farms (id) on delete cascade,
  code_hash    text not null unique,
  invitee_name text not null check (char_length(invitee_name) between 1 and 60),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_by      uuid references auth.users (id) on delete set null,
  used_at      timestamptz
);

create index farm_invites_farm_idx on private.farm_invites (farm_id);

-- ---------------------------------------------------------------------
-- Crear invitació (membres de la finca). Retorna el codi un sol cop.
-- ---------------------------------------------------------------------
create or replace function public.create_farm_invite(p_farm_id uuid, p_invitee_name text)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_code text;
begin
  if v_uid is null or not private.is_farm_member(p_farm_id) then
    raise exception 'No tens accés a aquesta finca' using errcode = '42501';
  end if;
  if coalesce(trim(p_invitee_name), '') = '' then
    raise exception 'Cal el nom de la persona' using errcode = '22023';
  end if;
  -- Límit raonable per evitar abusos
  if (select count(*) from private.farm_invites i
      where i.farm_id = p_farm_id and i.created_at > now() - interval '1 day') >= 20 then
    raise exception 'Massa invitacions avui' using errcode = '54000';
  end if;

  loop
    v_code := private.random_string(10);
    exit when not exists (select 1 from private.farm_invites i where i.code_hash = private.sha256_hex(v_code))
          and not exists (select 1 from private.device_secrets s where s.claim_code_hash = private.sha256_hex(v_code));
  end loop;

  insert into private.farm_invites (farm_id, code_hash, invitee_name, created_by, expires_at)
  values (p_farm_id, private.sha256_hex(v_code), left(trim(p_invitee_name), 60), v_uid, now() + interval '7 days');

  return v_code;
end;
$$;

-- ---------------------------------------------------------------------
-- Veure una invitació sense consumir-la
-- ---------------------------------------------------------------------
create or replace function public.invite_preview(p_code text)
returns table (farm_name text, invitee_name text)
language sql stable security definer
set search_path = ''
as $$
  select f.name, i.invitee_name
  from private.farm_invites i
  join public.farms f on f.id = i.farm_id
  where i.code_hash = private.sha256_hex(upper(trim(p_code)))
    and i.used_at is null
    and i.expires_at > now()
    and (select auth.uid()) is not null;
$$;

-- ---------------------------------------------------------------------
-- Acceptar una invitació: l'usuari actual entra a la finca com a membre
-- ---------------------------------------------------------------------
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
  values (v_invite.farm_id, v_uid, 'member', v_invite.invitee_name)
  on conflict (farm_id, user_id) do nothing;

  update private.farm_invites set used_by = v_uid, used_at = now() where id = v_invite.id;

  return v_invite.farm_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Llista de membres d'una finca (sense correus: només si en tenen)
-- ---------------------------------------------------------------------
create or replace function public.farm_members_list(p_farm_id uuid)
returns table (user_id uuid, role text, display_name text, is_me boolean, has_email boolean, joined_at timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select m.user_id, m.role, m.display_name, m.user_id = (select auth.uid()),
         u.email is not null, m.joined_at
  from public.farm_members m
  join auth.users u on u.id = m.user_id
  where m.farm_id = p_farm_id
    and private.is_farm_member(p_farm_id)
  order by m.role = 'owner' desc, m.joined_at;
$$;

-- ---------------------------------------------------------------------
-- Treure un membre (només el propietari; no es pot treure a si mateix)
-- ---------------------------------------------------------------------
create or replace function public.remove_farm_member(p_farm_id uuid, p_user_id uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not exists (
    select 1 from public.farm_members m
    where m.farm_id = p_farm_id and m.user_id = v_uid and m.role = 'owner'
  ) then
    raise exception 'Només el propietari pot treure membres' using errcode = '42501';
  end if;
  if p_user_id = v_uid then
    raise exception 'No et pots treure a tu mateix' using errcode = '22023';
  end if;
  delete from public.farm_members where farm_id = p_farm_id and user_id = p_user_id;
end;
$$;

-- ---------------------------------------------------------------------
-- El teu nom dins la finca (per a la llista de família)
-- ---------------------------------------------------------------------
create or replace function public.set_my_display_name(p_farm_id uuid, p_name text)
returns void
language sql volatile security definer
set search_path = ''
as $$
  update public.farm_members
  set display_name = nullif(left(trim(p_name), 60), '')
  where farm_id = p_farm_id and user_id = (select auth.uid());
$$;

-- Permisos
revoke all on function public.create_farm_invite(uuid, text) from public, anon;
revoke all on function public.invite_preview(text) from public, anon;
revoke all on function public.accept_farm_invite(text) from public, anon;
revoke all on function public.farm_members_list(uuid) from public, anon;
revoke all on function public.remove_farm_member(uuid, uuid) from public, anon;
revoke all on function public.set_my_display_name(uuid, text) from public, anon;
grant execute on function public.create_farm_invite(uuid, text) to authenticated;
grant execute on function public.invite_preview(text) to authenticated;
grant execute on function public.accept_farm_invite(text) to authenticated;
grant execute on function public.farm_members_list(uuid) to authenticated;
grant execute on function public.remove_farm_member(uuid, uuid) to authenticated;
grant execute on function public.set_my_display_name(uuid, text) to authenticated;
