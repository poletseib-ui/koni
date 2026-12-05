# KONI · context per a Claude

Monitor de tensió del pastor elèctric. Equip LILYGO T-A7670E (ESP32 + mòdem 4G) que envia lectures a Supabase, i app web (PWA) per al pagès a GitHub Pages. El README explica l'estructura, el simulador, com publicar i com recuperar l'accés d'un client: llegeix-lo primer.

- Repo: aquesta carpeta (`C:\Users\Pol\Desktop\koni`) → https://github.com/poletseib-ui/koni (**públic**), branca `main`.
- App: https://poletseib-ui.github.io/koni/ (es publica sola amb cada push que toca `web/`).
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

- Simulador i web local: `node tools/sim/server.mjs` → http://localhost:5500/ (app) i /sim/ (preparar equips, etiquetes, TTGO virtual).
- Aplicar migracions: `npx.cmd supabase db push --remote --yes`
- SQL directe: `npx.cmd supabase db query --remote --yes --output-format json --file "$(cygpath -w fitxer.sql)"`
- Enllaç de recuperació per a un client: `node tools/admin/recuperar.mjs KONI-XXXXX`
- Lectura de prova: `node tools/simulate-device.mjs KONI-XXXXX 4.5`

## Com està fet

- **Base de dades:** finques (`farms`), membres (`farm_members`, propietari o membre), equips (`devices`), lectures (`readings`). L'accés es limita per finca amb RLS i funcions RPC SECURITY DEFINER, i les funcions internes van a l'esquema `private`. Un trigger a `devices` apunta qui i quan ha canviat el nom, l'avís i la ubicació.
- **Alta:** el QR de la caixa obre `alta.html` amb el codi de l'equip. Login anònim; la família s'hi afegeix amb invitacions per WhatsApp.
- **App** (`web/`): JS sense framework, interfície en català i pensada per a pagesos. Colors: verd John Deere `#367C2B` i groc `#f5c518`, amb barra de dalt `#0f1f0c`.
  - Tres llamps indiquen la tensió: >6.6 kV → 3, 3.3–6.6 → 2, 0.5–3.3 → 1. Taronja si fa més de 24 h que no arriben dades.
  - El gràfic mostra un dia sencer, i el resum (mínim, màxim, lectures) és del dia que es mira.
  - Mapa amb Leaflet (ortofoto de l'ICGC a Catalunya, OSM a la resta).
  - La bateria de l'equip **no** es mostra: la placa solar en falseja la lectura.

## Firmware (pròxima fase)

- Anirà a `firmware/` en aquest repo. Els secrets (token de l'equip) en un fitxer ignorat per git, mai al codi.
- **Només mòbil, sense codi WiFi.** Les proves es fan amb la SIM del mòbil d'en Pol (abans cal treure-li el PIN); més endavant, 1NCE (APN `iot.1nce.net`). L'APN i el PIN han de ser configurables.
- Contracte d'enviament: funció `ingest` de Supabase, documentada a la capçalera de `supabase/functions/ingest/index.ts`.
  - `POST` amb capçalera `X-Device-Token` (64 hex) i cos JSON `{"v": kV, "r": RSSI dBm, "fw": "x.y.z"}` (`b` opcional).
  - L'hora la posa el servidor, que respon `server_time`.

## Pendents de l'app (esperant en Pol)

1. Número de WhatsApp de suport: `SUPPORT_WHATSAPP` a `web/config.js`.
2. Correu: SMTP propi a Supabase, després `EMAIL_LOGIN = true` i revisar `supabase/templates/`.
3. Domini propi: cal configurar GitHub Pages i Supabase, i fer el traspàs de sessió des de github.io. Millor abans d'imprimir moltes etiquetes, perquè el QR porta l'adreça.
4. Canvis de noms que en Pol va esmentar sense detallar.

El hardware (esquemes, llista de components) aniria millor en un repo privat a part, no aquí.
