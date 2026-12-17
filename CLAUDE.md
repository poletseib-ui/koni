# PicaVolt · context per a Claude

Monitor de tensió del pastor elèctric. Equip LILYGO T-A7670E (ESP32 + mòdem 4G) que envia lectures a Supabase, i app web (PWA) per al pagès a GitHub Pages. El README explica l'estructura, el simulador, com publicar i com recuperar l'accés d'un client: llegeix-lo primer.

- Repo: aquesta carpeta (`C:\Users\Pol\Desktop\koni`) → https://github.com/poletseib-ui/picavolt (**públic**), branca `main`.
- App: https://poletseib-ui.github.io/picavolt/ (es publica sola amb cada push que toca `web/`).
- Supabase: projecte `koni`, ref `jgezrgwblmnhvtemmrxr` (Frankfurt).
- `C:\Users\Pol\Desktop\1_KONI_v0_6` és el projecte original dels cosins (sketch Arduino + ThingSpeak). Només de referència: no s'hi toca res i no se'n citen les claus.

## Regles

- **Repo públic:** cap secret al repo. Abans de cada commit, revisa el diff preparat (staged) per si hi ha claus o tokens.
- Els tokens dels equips i els codis d'alta viuen a `tools/devices/` (ignorat per git) i **no s'imprimeixen mai** per pantalla. Tampoc els codis d'invitació o de recuperació: emmascara'ls a la sortida.
- Commit i push només quan en Pol ho demana ("Sí, publica"). Cada publicació de l'app:
  1. puja la versió i escriu les novetats a `web/version.json` (frases curtes, pensades per al pagès);
  2. puja `CACHE` a `web/sw.js` (`koni-shell-vN`);
  3. després del push, comprova que GitHub Pages serveix la versió nova.
- Les contrasenyes (SMTP, comptes) les introdueix en Pol, mai Claude.
- Canvis petits i provats al simulador abans de proposar publicar.

## Ordres útils (Windows, Git Bash)

- Gestió PicaVolt (abans «Simulador») i web local: accés directe «Gestió PicaVolt» de l'escriptori (`tools/gestio.ps1`, reinicia el servidor) o `node tools/sim/server.mjs` → http://localhost:5500/ (app) i /sim/ (equips, TTGO virtual, bloquejar/esborrar, tauler).
- Aplicar migracions: `npx.cmd supabase db push --remote --yes`
- SQL directe: `npx.cmd supabase db query --remote --yes --output-format json --file "$(cygpath -w fitxer.sql)"`
- Recuperar l'accés d'un client: Gestió → fitxa de l'equip → Persones de la finca → Recuperar (amb el seu rol). `tools/admin/recuperar.mjs` només si la finca s'ha quedat sense ningú (sempre fa propietari).
- Lectura de prova: `node tools/simulate-device.mjs PV-XXXXX 4.5`

## Com està fet

- **Base de dades:** finques (`farms`), membres (`farm_members`, propietari o membre), equips (`devices`), lectures (`readings`). L'accés es limita per finca amb RLS i funcions RPC SECURITY DEFINER, i les funcions internes van a l'esquema `private`. Un trigger a `devices` apunta qui i quan ha canviat el nom, l'avís i la ubicació.
- **Alta:** el QR de la caixa obre `alta.html` amb el codi de l'equip. Login anònim; la família s'hi afegeix amb invitacions per WhatsApp.
- **App** (`web/`): JS sense framework, interfície en català i pensada per a pagesos. Colors: verd John Deere `#367C2B` i groc `#f5c518`, amb barra de dalt `#0f1f0c`.
  - Tres llamps indiquen la tensió: >6.6 kV → 3, 3.3–6.6 → 2, 0.5–3.3 → 1. Taronja si fa més de 24 h que no arriben dades.
  - El gràfic mostra un dia sencer, i el resum (mínim, màxim, lectures) és del dia que es mira.
  - Mapa amb Leaflet (ortofoto de l'ICGC a Catalunya, OSM a la resta).
  - La bateria de l'equip **no** es mostra: la placa solar en falseja la lectura.

## Firmware

- `firmware/koni/koni.ino` (Arduino, ESP32 core 3.x, FQBN `esp32:esp32:esp32`). Fa el que diu `firmware/ESTRATEGIA.md`: mesura cada hora, envia a les 8:00 i a les 14:00 i fora d'hora pels nivells 2 i 3.
- **Només mòbil, sense codi WiFi.** Mòdem A7670E amb ordres AT i el client HTTP(S) del mòdem. El mateix firmware per a tots els equips.
- Token, APN i PIN **no són al codi**: els carrega `tools\carregar.ps1 PV-XXXXX` per USB a la NVS, i es guarden a `tools/devices/PV-XXXXX.env`. L'APN i el PIN els escriu en Pol. Si el PIN falla, el firmware no el torna a provar fins que se'n carregui un de nou.
- `carregar.ps1` compila amb l'`arduino-cli` de l'Arduino IDE, carrega, configura i fa la prova de banc. Opcions: `-NomesConfig`, `-CanviarSim`, `-Monitor`.
- Contracte: `ingest` v2, documentat a la capçalera de `supabase/functions/ingest/index.ts`.
- Pendent: validar el certificat del servidor (ara TLS sense comprovar-lo) i mesurar el consum real.

## Pendents de l'app (esperant en Pol)

1. Número de WhatsApp de suport: `SUPPORT_WHATSAPP` a `web/config.js`.
2. Correu: SMTP propi a Supabase, després `EMAIL_LOGIN = true` i revisar `supabase/templates/`.
3. Domini propi: cal configurar GitHub Pages i Supabase, i fer el traspàs de sessió des de github.io. Millor abans d'imprimir moltes etiquetes, perquè el QR porta l'adreça.
4. Canvis de noms que en Pol va esmentar sense detallar.

El hardware (esquemes, llista de components) aniria millor en un repo privat a part, no aquí.
