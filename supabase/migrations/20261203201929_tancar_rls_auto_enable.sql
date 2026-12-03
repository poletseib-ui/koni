-- La funció rls_auto_enable() la crea Supabase (opció "activar RLS automàticament")
-- i queda exposada a l'API. Només l'ha d'executar el sistema, no l'app.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
