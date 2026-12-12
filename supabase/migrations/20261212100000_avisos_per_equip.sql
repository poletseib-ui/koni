-- =====================================================================
-- KONI · Avisos per persona i per equip
-- Cada persona tria, equip per equip, quins avisos vol rebre (diari,
-- canvis de 2 kV, llindar). Ho fa a la targeta «Avís» de cada equip.
-- Substitueix public.notification_prefs (per persona, per a tots els equips; vegeu el final).
-- L'avís de 2 dies sense dades el reben sempre tots els que tenen avisos.
-- També escurça els textos de l'avís "sense dades".
-- =====================================================================

create table public.device_alert_prefs (
  user_id     uuid not null references auth.users(id) on delete cascade,
  device_id   uuid not null references public.devices(id) on delete cascade,
  daily       boolean not null default true,   -- nivell 1
  change      boolean not null default true,   -- nivell 2
  threshold   boolean not null default true,   -- nivell 3
  updated_at  timestamptz not null default now(),
  primary key (user_id, device_id)
);
create index device_alert_prefs_device_idx on public.device_alert_prefs (device_id);
alter table public.device_alert_prefs enable row level security;

create policy device_alert_prefs_select on public.device_alert_prefs
  for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.device_alert_prefs to authenticated;

create or replace function public.set_device_alert_prefs(
  p_device_id uuid, p_daily boolean, p_change boolean, p_threshold boolean
)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.devices d
    where d.id = p_device_id and private.is_farm_member(d.farm_id)
  ) then
    raise exception 'Equip no trobat' using errcode = '42501';
  end if;
  insert into public.device_alert_prefs (user_id, device_id, daily, change, threshold)
  values ((select auth.uid()), p_device_id, p_daily, p_change, p_threshold)
  on conflict (user_id, device_id) do update
    set daily = excluded.daily, change = excluded.change, threshold = excluded.threshold, updated_at = now();
end;
$$;

revoke all on function public.set_device_alert_prefs(uuid, boolean, boolean, boolean) from public, anon;
grant execute on function public.set_device_alert_prefs(uuid, boolean, boolean, boolean) to authenticated;

-- Qui rep cada avís: ara mira les preferències d'aquell equip
create or replace function public.alert_recipients(p_alert_id bigint)
returns table (endpoint text, p256dh text, auth text)
language sql stable security definer
set search_path = ''
as $$
  select s.endpoint, s.p256dh, s.auth
  from public.alerts a
  join public.devices d on d.id = a.device_id
  join public.farm_members m on m.farm_id = d.farm_id
  join public.push_subscriptions s on s.user_id = m.user_id
  left join public.device_alert_prefs p on p.user_id = m.user_id and p.device_id = a.device_id
  where a.id = p_alert_id
    and (
      a.reason = 'silence'
      or (a.is_daily and coalesce(p.daily, true))
      or (a.change_kv is not null and coalesce(p.change, true))
      or (a.crossed and coalesce(p.threshold, true))
    );
$$;

-- Avís "sense dades" amb el text curt
create or replace function public.detect_silence()
returns int
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into public.alerts (device_id, reason, ref_at, event_at, title, body)
  select d.id, 'silence', coalesce(d.last_seen_at, d.claimed_at), now(),
         coalesce(nullif(trim(d.name), ''), d.code) || ' · sense dades',
         'Fa 2 dies que no rebem res. Mira la cobertura i la bateria.'
  from public.devices d
  where d.farm_id is not null
    and coalesce(d.last_seen_at, d.claimed_at) < now() - interval '2 days'
    and not exists (
      select 1 from public.alerts a
      where a.device_id = d.id and a.reason = 'silence'
        and a.created_at > coalesce(d.last_seen_at, d.claimed_at)
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- public.notification_prefs (per persona) ja no compta per enviar avisos. No s'esborra encara:
-- l'app 0.13.0 publicada la fa servir a Configuració. S'esborrarà quan es publiqui la 0.14.
