select d.code, d.farm_id, d.fw_version, d.last_seen_at is not null as seen,
       r.voltage_kv, r.battery_v, r.rssi, r.measured_at
from public.readings r join public.devices d on d.id = r.device_id
order by r.id;
