-- =====================================================================
-- KONI · Saber si un codi d'alta ja s'ha utilitzat
-- Quan algú torna a escanejar la targeta de la caixa (mòbil nou, app esborrada)
-- l'app li explica que l'equip ja té propietari i li ofereix entrar amb el correu,
-- en lloc de dir "codi no vàlid". El codi continua sent d'un sol ús.
-- =====================================================================

create or replace function public.claim_code_used(p_claim_code text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.device_secrets s
    where s.claim_code_hash = private.sha256_hex(upper(trim(p_claim_code)))
      and s.claim_used_at is not null
  )
  and (select auth.uid()) is not null;
$$;

revoke all on function public.claim_code_used(text) from public, anon;
grant execute on function public.claim_code_used(text) to authenticated;
