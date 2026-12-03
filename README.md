# KONI

Monitor de tensió del pastor elèctric: equip LILYGO T-A7670E + backend Supabase + app web (GitHub Pages).

Projecte pilot, separat del sistema original (`Projecte_Vaquer_multiples_canals`), que no es toca.

## Estructura

| Carpeta | Què és |
|---|---|
| `supabase/migrations/` | Esquema de la base de dades (taules, permisos per finca) |
| `supabase/functions/` | Funcions del servidor (recepció de lectures, alta d'equips, avisos) |
| `web/` | App web (PWA) publicada a GitHub Pages |
| `tools/` | Utilitats locals (simulador d'equip) |

## Serveis

- **Supabase:** projecte `koni` (organització KONI, Frankfurt).
- **Web:** https://poletseib-ui.github.io/koni/

## Seguretat

- Cap clau secreta al repositori (és públic). Els secrets van a `supabase/.env` (ignorat per git) o als secrets de Supabase.
- La clau pública de Supabase (anon/publishable) sí pot anar a la web: l'accés el limiten els permisos per finca (RLS).
