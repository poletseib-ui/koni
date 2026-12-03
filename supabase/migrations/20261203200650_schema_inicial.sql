-- =====================================================================
-- KONI · Esquema inicial
-- Fincas, membres, equips, lectures i instal·lacions.
-- Principi: cada usuari només veu les dades de les finques on és membre.
-- Els secrets dels equips viuen a l'esquema "private", no exposat a l'API.
-- =====================================================================

create schema if not exists private;

-- ---------------------------------------------------------------------
-- Taules públiques (accessibles via API, filtrades per RLS)
-- ---------------------------------------------------------------------

-- Finca del client (el nom es mostra a la capçalera de l'app)
create table public.farms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 80),
  created_at  timestamptz not null default now()
);

-- Qui pot veure cada finca (propietari i família)
create table public.farm_members (
  farm_id     uuid not null references public.farms(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'member' check (role in ('owner', 'member')),
  created_at  timestamptz not null default now(),
  primary key (farm_id, user_id)
);
create index farm_members_user_idx on public.farm_members (user_id);

-- Equip KONI. farm_id és null fins que el client el dona d'alta amb el QR.
create table public.devices (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique check (code ~ '^KONI-[A-Z0-9]{4,8}$'),
  farm_id       uuid references public.farms(id) on delete set null,
  name          text check (char_length(name) <= 80),
  threshold_kv  numeric(4,1) check (threshold_kv between 0 and 15),
  fw_version    text,
  created_at    timestamptz not null default now(),
  claimed_at    timestamptz,
  last_seen_at  timestamptz
);
create index devices_farm_idx on public.devices (farm_id);

-- Lectures de tensió del fil
create table public.readings (
  id           bigint generated always as identity primary key,
  device_id    uuid not null references public.devices(id) on delete cascade,
  measured_at  timestamptz not null,
  received_at  timestamptz not null default now(),
  voltage_kv   numeric(5,2) not null check (voltage_kv between 0 and 20),
  battery_v    numeric(4,2),
  rssi         smallint
);
create index readings_device_time_idx on public.readings (device_id, measured_at desc);

-- Registre intern de cada instal·lació (només administrador)
create table public.installations (
  id            bigint generated always as identity primary key,
  device_id     uuid not null references public.devices(id) on delete cascade,
  installed_at  timestamptz not null default now(),
  duration_min  smallint check (duration_min between 0 and 600),
  reference_kv  numeric(5,2),
  koni_kv       numeric(5,2),
  issues        text,
  notes         text,
  created_by    uuid references auth.users(id) default auth.uid()
);
create index installations_device_idx on public.installations (device_id);

-- ---------------------------------------------------------------------
-- Taules privades (mai accessibles des de l'app; només funcions del servidor)
-- ---------------------------------------------------------------------

-- Secrets de cada equip: només es guarda el hash, mai el valor
create table private.device_secrets (
  device_id        uuid primary key references public.devices(id) on delete cascade,
  token_hash       text not null,   -- clau de l'equip per enviar lectures
  claim_code_hash  text not null,   -- codi de la targeta d'alta (un sol ús)
  claim_used_at    timestamptz
);

-- Administradors (tu)
create table private.admins (
  user_id  uuid primary key references auth.users(id) on delete cascade
);

revoke all on all tables in schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Funcions auxiliars per a les polítiques
-- ---------------------------------------------------------------------

create or replace function private.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.admins where user_id = (select auth.uid())
  );
$$;

create or replace function private.is_farm_member(p_farm_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.farm_members
    where farm_id = p_farm_id and user_id = (select auth.uid())
  );
$$;

revoke all on function private.is_admin() from public;
revoke all on function private.is_farm_member(uuid) from public;
grant usage on schema private to authenticated;
grant execute on function private.is_admin() to authenticated;
grant execute on function private.is_farm_member(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------

alter table public.farms         enable row level security;
alter table public.farm_members  enable row level security;
alter table public.devices       enable row level security;
alter table public.readings      enable row level security;
alter table public.installations enable row level security;

-- Finques: les veus si n'ets membre; en pots canviar el nom
create policy farms_select on public.farms
  for select to authenticated
  using (private.is_farm_member(id) or private.is_admin());

create policy farms_update on public.farms
  for update to authenticated
  using (private.is_farm_member(id))
  with check (private.is_farm_member(id));

-- Membres: veus els de les teves finques
create policy farm_members_select on public.farm_members
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.is_farm_member(farm_id)
    or private.is_admin()
  );

-- Equips: els de les teves finques; pots canviar nom i llindar
create policy devices_select on public.devices
  for select to authenticated
  using (private.is_farm_member(farm_id) or private.is_admin());

create policy devices_update on public.devices
  for update to authenticated
  using (private.is_farm_member(farm_id))
  with check (private.is_farm_member(farm_id));

-- Lectures: les dels equips de les teves finques
create policy readings_select on public.readings
  for select to authenticated
  using (
    private.is_admin()
    or exists (
      select 1 from public.devices d
      where d.id = readings.device_id
        and private.is_farm_member(d.farm_id)
    )
  );

-- Instal·lacions: només administrador
create policy installations_admin on public.installations
  for all to authenticated
  using (private.is_admin())
  with check (private.is_admin());

-- ---------------------------------------------------------------------
-- Permisos de l'API (accés automàtic desactivat: es donen un a un)
-- Altes d'equips, alta per QR i recepció de lectures es fan amb funcions
-- del servidor, no directament des de l'app.
-- ---------------------------------------------------------------------

grant select on public.farms, public.farm_members, public.devices, public.readings
  to authenticated;
grant update (name) on public.farms to authenticated;
grant update (name, threshold_kv) on public.devices to authenticated;
grant select, insert, update, delete on public.installations to authenticated;
grant usage on all sequences in schema public to authenticated;
