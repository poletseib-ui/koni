-- =====================================================================
-- KONI · Permisos del servidor sobre els avisos
-- Els permisos automàtics de l'API estan desactivats: la funció ingest
-- (clau de servei) necessita poder escriure el text de l'avís i, més
-- endavant, marcar-lo com a enviat.
-- =====================================================================

grant select on public.alerts to service_role;
grant update (title, body, pushed_at) on public.alerts to service_role;
