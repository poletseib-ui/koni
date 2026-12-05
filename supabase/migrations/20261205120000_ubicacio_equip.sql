-- =====================================================================
-- KONI · Ubicació de cada equip (punt exacte al mapa)
-- Qualsevol membre de la finca la pot marcar o canviar des de l'app
-- (la política devices_update ja limita l'accés als membres).
-- =====================================================================

alter table public.devices
  add column lat double precision check (lat between -90 and 90),
  add column lng double precision check (lng between -180 and 180),
  add column located_at timestamptz,
  add constraint devices_lat_lng_together check ((lat is null) = (lng is null));

grant update (lat, lng, located_at) on public.devices to authenticated;
