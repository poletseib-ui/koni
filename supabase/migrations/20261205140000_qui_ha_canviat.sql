-- =====================================================================
-- KONI · Qui i quan ha canviat cada ajust de l'equip
-- Un trigger apunta l'usuari i l'hora de l'últim canvi del nom, de l'avís
-- i de la ubicació. L'app no pot escriure aquestes columnes directament
-- (no tenen permís d'update), així que no es poden falsejar.
-- =====================================================================

alter table public.devices
  add column name_updated_by      uuid references auth.users (id) on delete set null,
  add column name_updated_at      timestamptz,
  add column threshold_updated_by uuid references auth.users (id) on delete set null,
  add column threshold_updated_at timestamptz,
  add column location_updated_by  uuid references auth.users (id) on delete set null;

create or replace function private.devices_track_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());  -- null si el canvi el fa KONI (eines internes)
begin
  if new.name is distinct from old.name then
    new.name_updated_by := v_uid;
    new.name_updated_at := now();
  end if;
  if new.threshold_kv is distinct from old.threshold_kv then
    new.threshold_updated_by := v_uid;
    new.threshold_updated_at := now();
  end if;
  if new.lat is distinct from old.lat or new.lng is distinct from old.lng then
    new.location_updated_by := v_uid;
    new.located_at := now();
  end if;
  return new;
end;
$$;

create trigger devices_track_changes
  before update of name, threshold_kv, lat, lng on public.devices
  for each row execute function private.devices_track_changes();

-- Equips ja donats d'alta: el nom i l'avís els va posar qui en va fer l'alta (el propietari).
update public.devices d
set name_updated_by      = o.user_id,
    name_updated_at      = d.claimed_at,
    threshold_updated_by = o.user_id,
    threshold_updated_at = d.claimed_at
from (
  select distinct on (m.farm_id) m.farm_id, m.user_id
  from public.farm_members m
  where m.role = 'owner'
  order by m.farm_id, m.joined_at
) o
where o.farm_id = d.farm_id and d.claimed_at is not null;

update public.devices d
set location_updated_by = d.name_updated_by
where d.lat is not null and d.location_updated_by is null;
