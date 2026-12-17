-- PicaVolt · La referència dels equips passa de KONI-XXXXX a PV-XXXXX (canvi de nom del producte).
-- Els equips que ja hi ha conserven la part final (KONI-5Z96A → PV-5Z96A). El token i el codi d'alta no canvien.
-- L'app accepta encara els QR d'etiqueta antics (?equip=KONI-XXXXX) i els tradueix a PV-XXXXX.

alter table public.devices drop constraint devices_code_check;
update public.devices set code = 'PV-' || substr(code, 6) where code like 'KONI-%';
alter table public.devices add constraint devices_code_check check (code ~ '^PV-[A-Z0-9]{4,8}$');

-- Equips nous: PV- + 5 caràcters
create or replace function private.create_device()
returns table (device_id uuid, device_code text, device_token text, claim_code text)
language plpgsql volatile
set search_path = ''
as $$
declare
  v_code  text;
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_claim text := private.random_string(10);
  v_id    uuid;
begin
  loop
    v_code := 'PV-' || private.random_string(5);
    exit when not exists (select 1 from public.devices d where d.code = v_code);
  end loop;

  insert into public.devices (code) values (v_code) returning id into v_id;

  insert into private.device_secrets (device_id, token_hash, claim_code_hash)
  values (v_id, private.sha256_hex(v_token), private.sha256_hex(v_claim));

  return query select v_id, v_code, v_token, v_claim;
end;
$$;
