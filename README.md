# PicaVolt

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

- **Supabase:** projecte `koni` (organització KONI a Supabase, Frankfurt).
- **Web:** https://poletseib-ui.github.io/picavolt/

## Gestió PicaVolt (abans «Simulador», només en aquest ordinador)

Doble clic a l'accés directe **Gestió PicaVolt** de l'escriptori: tanca la que hi hagi engegada, engega la versió
d'aquesta carpeta i l'obre al navegador. Per crear l'accés directe (o refer-lo si mous la carpeta):

```
powershell -ExecutionPolicy Bypass -File tools\crear-acces-directe.ps1
```

A mà: `node tools/sim/server.mjs`.

- http://localhost:5500/sim/ : pestanya **Equips** (preparar una comanda, TTGO virtual, QR d'alta, moure de finca,
  bloquejar, esborrar) i pestanya **Tauler** (incidències de tots els equips i últims avisos).
- http://localhost:5500/ : la web local (carpeta web/) per provar canvis abans de publicar.
- És local perquè fa servir la teva sessió d'administrador de Supabase i els tokens de `tools/devices/`.

## Publicar una actualització de l'app

1. Fes els canvis a `web/` i prova-ho amb el simulador.
2. Puja el número i escriu les novetats a `web/version.json` (frases curtes, pensades per al pagès).
3. Commit i push a `main`: GitHub Pages ho publica en un minut.
4. Cada usuari veu "PicaVolt s'ha actualitzat" amb les novetats el pròxim cop que obri l'app (i un avís "Actualitzar" si la tenia oberta).

## Recuperar l'accés d'un client

Si un client canvia de mòbil o esborra l'app i no té correu ni ningú de la família que el torni a convidar:

1. Et diu la referència de l'equip (PV-XXXXX, la de l'etiqueta). Comprova que és realment ell: nom de la finca i noms dels equips.
2. A la Gestió, obre l'equip i, a **Persones de la finca**, toca **Recuperar** al costat del seu nom.
3. Surt un QR i un missatge per enviar per WhatsApp. L'enllaç és d'un sol ús, caduca en 48 hores i el fa entrar **amb el mateix rol que tenia**. Quan el fa servir, el mòbil vell surt de la finca sol.
4. Des de la mateixa llista pots **Treure** accessos que ja no toquen.

L'eina de terminal `node tools/admin/recuperar.mjs PV-XXXXX` encara existeix, però sempre crea un propietari nou: fes-la servir només si la finca s'ha quedat sense ningú.

Entrar amb codi per correu ("Ja tinc compte") ja està fet però desactivat (`EMAIL_LOGIN` a `web/config.js`).
Per activar-lo cal un SMTP propi a Supabase i la plantilla `supabase/templates/entrar.html` (Magic link).

## Icona

La icona mestra és `tools/icons/koni-icon.svg`. Després de canviar-la: `node tools/icons/render.mjs` (fa servir Chrome per generar els PNG de `web/icons/`).

## Seguretat

- Cap clau secreta al repositori (és públic). Els secrets van a `supabase/.env` (ignorat per git) o als secrets de Supabase.
- La clau pública de Supabase (anon/publishable) sí pot anar a la web: l'accés el limiten els permisos per finca (RLS).
