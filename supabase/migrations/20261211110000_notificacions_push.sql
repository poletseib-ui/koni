-- =====================================================================
-- KONI · Notificacions push (firmware/ESTRATEGIA.md)
-- - Cada mòbil que accepta notificacions desa la seva subscripció.
-- - Cada persona pot desactivar els 3 nivells (diari, canvis, llindar).
-- - L'avís "sense dades" (2 dies) no es pot desactivar.
-- - Una tasca cada hora busca equips sense dades i reintenta els avisos
--   que no s'han pogut enviar (funció avisos).
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------
-- Taules
-- ---------------------------------------------------------------------

-- Subscripcions push (una per mòbil o navegador). Només s'hi accedeix amb funcions.
create table public.push_subscriptions (
  endpoint    text primary key check (char_length(endpoint) <= 1000 and endpoint like 'https://%'),
  user_id     uuid not null references auth.users(id) on delete cascade,
  p256dh      text not null check (char_length(p256dh) <= 200),
  auth        text not null check (char_length(auth) <= 100),
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;

-- Quins avisos vol rebre cada persona (sense fila = tots activats)
create table public.notification_prefs (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  daily       boolean not null default true,   -- nivell 1
  change      boolean not null default true,   -- nivell 2
  threshold   boolean not null default true,   -- nivell 3
  updated_at  timestamptz not null default now()
);
alter table public.notification_prefs enable row level security;

create policy notification_prefs_select on public.notification_prefs
  for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.notification_prefs to authenticated;

-- ---------------------------------------------------------------------
-- Funcions de l'app (usuari amb sessió)
-- ---------------------------------------------------------------------

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Cal iniciar sessió' using errcode = '28000';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, (select auth.uid()), p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void
language sql volatile security definer
set search_path = ''
as $$
  delete from public.push_subscriptions
  where endpoint = p_endpoint and user_id = (select auth.uid());
$$;

create or replace function public.set_notification_prefs(p_daily boolean, p_change boolean, p_threshold boolean)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Cal iniciar sessió' using errcode = '28000';
  end if;
  insert into public.notification_prefs (user_id, daily, change, threshold)
  values ((select auth.uid()), p_daily, p_change, p_threshold)
  on conflict (user_id) do update
    set daily = excluded.daily, change = excluded.change, threshold = excluded.threshold, updated_at = now();
end;
$$;

-- ---------------------------------------------------------------------
-- Funcions del servidor (clau de servei)
-- ---------------------------------------------------------------------

-- Mòbils que han de rebre un avís: membres de la finca de l'equip que tenen
-- activat algun dels nivells de l'avís (el de "sense dades" el reben tots).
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
  left join public.notification_prefs p on p.user_id = m.user_id
  where a.id = p_alert_id
    and (
      a.reason = 'silence'
      or (a.is_daily and coalesce(p.daily, true))
      or (a.change_kv is not null and coalesce(p.change, true))
      or (a.crossed and coalesce(p.threshold, true))
    );
$$;

-- Resultat de cada enviament: si el mòbil ja no existeix (404/410), s'esborra.
create or replace function public.push_result(p_endpoint text, p_ok boolean)
returns void
language sql volatile security definer
set search_path = ''
as $$
  update public.push_subscriptions set last_ok_at = now() where endpoint = p_endpoint and p_ok;
  delete from public.push_subscriptions where endpoint = p_endpoint and not p_ok;
$$;

-- Equips donats d'alta que fa 2 dies que no envien res. Crea un avís per
-- cada període de silenci (no es repeteix fins que tornin a arribar dades).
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
         coalesce(nullif(trim(d.name), ''), d.code),
         'Fa 2 dies que no rebem dades de l''equip. Mira si té cobertura i bateria.'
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

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------

revoke all on function public.save_push_subscription(text, text, text) from public, anon;
revoke all on function public.delete_push_subscription(text) from public, anon;
revoke all on function public.set_notification_prefs(boolean, boolean, boolean) from public, anon;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;
grant execute on function public.set_notification_prefs(boolean, boolean, boolean) to authenticated;

revoke all on function public.alert_recipients(bigint) from public, anon, authenticated;
revoke all on function public.push_result(text, boolean) from public, anon, authenticated;
revoke all on function public.detect_silence() from public, anon, authenticated;
grant execute on function public.alert_recipients(bigint) to service_role;
grant execute on function public.push_result(text, boolean) to service_role;
grant execute on function public.detect_silence() to service_role;

grant update (title, body) on public.alerts to service_role;
grant select (id, code, name) on public.devices to service_role;  -- funció avisos: codi de l'equip de cada avís

-- ---------------------------------------------------------------------
-- Tasca cada hora: equips sense dades i reintents (funció avisos)
-- La funció és idempotent: cridar-la de més no envia avisos repetits.
-- ---------------------------------------------------------------------

select cron.schedule(
  'koni-avisos',
  '7 * * * *',
  $$
  select net.http_post(
    url := 'https://jgezrgwblmnhvtemmrxr.supabase.co/functions/v1/avisos',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);
