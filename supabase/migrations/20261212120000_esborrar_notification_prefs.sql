-- =====================================================================
-- KONI · Esborrar les preferències d'avisos per persona
-- Des de la 0.14.0 els avisos es trien equip per equip (device_alert_prefs).
-- La taula antiga ja no la fa servir ni el servidor ni l'app.
-- =====================================================================

drop function if exists public.set_notification_prefs(boolean, boolean, boolean);
drop table if exists public.notification_prefs;
