-- KONI · Bloquejar equips (impagament o incidència amb el client)
--
-- Un equip bloquejat continua enviant i les lectures es guarden, però la finca:
--   - continua veient l'equip a la llista (amb «Equip desactivat»),
--   - no en veu les lectures ni els avisos,
--   - no rep notificacions (ni l'avís de 2 dies sense dades).
-- En desbloquejar-lo, la finca ho torna a veure tot, també el que s'ha rebut mentre estava bloquejat.
--
-- Només l'administrador el bloqueja (des del simulador, tools/sim). Els clients no poden canviar
-- blocked_at: el grant d'update de devices només inclou els camps que edita l'app.
-- El motiu és intern i va a l'esquema private (la finca no el veu).

alter table public.devices add column blocked_at timestamptz;

create table private.device_blocks (
  device_id   uuid primary key references public.devices(id) on delete cascade,
  reason      text check (char_length(reason) <= 200),
  blocked_at  timestamptz not null default now()
);
revoke all on private.device_blocks from public, anon, authenticated;

-- Lectures: la finca no veu les d'un equip bloquejat (l'administrador sí)
drop policy readings_select on public.readings;
create policy readings_select on public.readings
  for select to authenticated
  using (
    private.is_admin()
    or exists (
      select 1 from public.devices d
      where d.id = readings.device_id
        and d.blocked_at is null
        and private.is_farm_member(d.farm_id)
    )
  );

-- Avisos: igual
drop policy alerts_select on public.alerts;
create policy alerts_select on public.alerts
  for select to authenticated
  using (
    private.is_admin()
    or exists (
      select 1 from public.devices d
      where d.id = alerts.device_id
        and d.blocked_at is null
        and private.is_farm_member(d.farm_id)
    )
  );

-- Qui rep cada avís: ningú si l'equip està bloquejat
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
    and d.blocked_at is null
    and (
      a.reason = 'silence'
      or (a.is_daily and coalesce(p.daily, true))
      or (a.change_kv is not null and coalesce(p.change, true))
      or (a.crossed and coalesce(p.threshold, true))
    );
$$;

-- Avís «sense dades»: no per als equips bloquejats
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
    and d.blocked_at is null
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
