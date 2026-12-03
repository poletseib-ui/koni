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

## Simulador local

```
node tools/sim/server.mjs
```

- http://localhost:5500/sim/ : preparar una comanda (equip nou, token, prova de banc, etiqueta i targeta), TTGO virtual i QR d'alta del client.
- http://localhost:5500/ : la web local (carpeta web/) per provar canvis abans de publicar.
- Els equips creats al simulador queden marcats com a simulats i es poden esborrar amb la finca i el client de prova.

## Publicar una actualització de l'app

1. Fes els canvis a `web/` i prova-ho amb el simulador.
2. Puja el número i escriu les novetats a `web/version.json` (frases curtes, pensades per al pagès).
3. Commit i push a `main`: GitHub Pages ho publica en un minut.
4. Cada usuari veu "KONI s'ha actualitzat" amb les novetats el pròxim cop que obri l'app (i un avís "Actualitzar" si la tenia oberta).

## Icona

La icona mestra és `tools/icons/koni-icon.svg`. Després de canviar-la: `node tools/icons/render.mjs` (fa servir Chrome per generar els PNG de `web/icons/`).

## Seguretat

- Cap clau secreta al repositori (és públic). Els secrets van a `supabase/.env` (ignorat per git) o als secrets de Supabase.
- La clau pública de Supabase (anon/publishable) sí pot anar a la web: l'accés el limiten els permisos per finca (RLS).
