# KONI · estratègia de mesures, enviaments i avisos

Acordat l'11/12/2026. És la base del firmware nou i dels avisos del servidor.

## Idea general

- L'equip **mesura cada hora** i guarda les lectures.
- **Envia a les 8:00 i a les 14:00** totes les lectures pendents, perquè la gràfica tingui totes les hores.
- **Es connecta fora d'hora** quan hi ha un canvi important (nivells 2 i 3).
- L'equip decideix **quan es connecta**. El servidor decideix **què es notifica**.
- La referència de tot és l'**última dada registrada a l'app**, és a dir, l'última lectura que l'equip ha enviat.

## Mesura (igual que KONI_v0_7)

- Cada hora: activa el relé, mostreja durant 30 s i fa la mitjana dels 5 valors més alts.
- Un toc puntual d'un animal no altera la mesura, així que no cal tornar a mesurar.
- Les lectures es guarden a la memòria RTC (aguanta el deep sleep) fins que s'envien.
- Cada lectura porta un número correlatiu (`n`). Si un enviament es repeteix, el servidor no la desa dues vegades.

## Els 3 nivells d'avís

Tots tres estan **activats per defecte**. Cada persona els tria **equip per equip**, a la targeta «Avís» de cada equip (on hi ha el valor d'avís). Allà també s'activen els avisos al mòbil.

Textos (curts: l'únic número important, la tensió d'ara, va al títol):

| Avís | Títol | Text |
|---|---|---|
| Llindar | 🚨🚨 Prat de baix · 2,8 kV 🚨🚨 | Per sota de l'avís. Revisa el fil. |
| Canvi | Prat de baix · 2,8 kV ↓ | Ha baixat 2,4 kV |
| Diari | Prat de baix · 5,2 kV | Lectura de les 8:00 |
| Sense dades | Prat de baix · sense dades | Fa 2 dies que no rebem res. Mira la cobertura i la bateria. |

Desactivar un avís només vol dir que aquella persona no rep la notificació. L'equip envia igualment les dades, perquè s'han de veure a l'app i la resta de membres potser sí que volen l'avís.

### Nivell 1 · Avís diari (8:00 i 14:00)

- **Firmware**:
  - A les 8:00 i a les 14:00 mesura i envia totes les lectures pendents.
  - Si l'enviament falla, ho torna a intentar cada 30 min.
- **Servidor**:
  - Desa les lectures.
  - Envia l'avís amb l'última lectura: "Tensió a les 8:00: 5,2 kV".
- **App**:
  - La gràfica mostra totes les hores.
  - Interruptor per a l'avís diari.

### Nivell 2 · Canvi de 2 kV

- **Firmware**:
  - Després de cada mesura, la compara amb l'última lectura enviada.
  - Si la diferència és de **2 kV o més**, tant si puja com si baixa, es connecta i envia totes les lectures pendents, aquesta inclosa.
  - No hi ha límit d'enviaments.
- **Servidor**: "La tensió ha baixat 2,4 kV des de les 8:00 (ara 2,8 kV)" o "ha pujat…".
- **App**: interruptor per a l'avís de canvis.

### Nivell 3 · Baixada per sota del llindar

- **Firmware**: si l'última lectura enviada era **igual o superior al llindar** i la nova és **inferior**, es connecta i envia les lectures pendents.
- Si l'última enviada ja era per sota, no fa res. Si la tensió va i ve al voltant del llindar, només avisa una vegada. Torna a avisar quan una lectura enviada ha tornat a quedar per sobre i després torna a baixar.
- **Servidor**: "La tensió ha baixat per sota de l'avís de 4,0 kV (ara 3,7 kV)".
- **App**:
  - Llindar i interruptor.
  - En desar el llindar, si la tensió ja és per sota, ho diu.
  - Canviar el llindar no fa saltar cap avís pel sol fet de canviar-lo.

### Quan passen diverses coses alhora

S'envia **una sola notificació** que ho explica tot. Per exemple, a les 8:00 la tensió també ha creuat el llindar.

### Sense dades

- Si fa **2 dies** que no arriba cap lectura, el servidor avisa "No rebem dades de l'equip". Aquest avís no es pot desactivar.
- A l'app, els llamps taronja ja avisen a partir de les 24 h.

## Llindar

- El pagès el defineix a l'app. Si no n'ha posat cap, es fa servir el mateix valor per defecte que mostra l'app (3,0 kV).
- El servidor el retorna a cada resposta. L'equip el desa i l'aplica a partir de la mesura següent.
- El servidor sempre avalua amb el llindar **actual**. Així, si l'equip encara tenia el llindar antic, l'avís surt igualment al següent enviament.

## Hores d'enviament

- Fixes: 8:00 i 14:00, hora de Catalunya.
- No es poden canviar des de l'app, per no afegir paràmetres.
- El servidor diu a l'equip quants segons falten per al pròxim enviament. Així l'equip no ha de saber res del canvi d'hora.

## Contracte amb `ingest` (v2)

Continua acceptant el format antic (`{"v": kV}`, una sola lectura).

Petició (`POST`, capçalera `X-Device-Token`):

```json
{
  "l": [ { "n": 41, "a": 21600, "v": 5.0 }, { "n": 42, "a": 18000, "v": 4.9 } ],
  "m": "prog",
  "r": -85,
  "fw": "1.0.0"
}
```

- `l` és la llista de lectures pendents, de la més antiga a la més nova:
  - `n` = número correlatiu de la lectura;
  - `a` = quants segons fa que es va mesurar. El servidor calcula l'hora real com `ara − a`, així que l'equip no necessita rellotge exacte;
  - `v` = tensió en kV.
- `m` és el motiu de l'enviament:
  - `prog` = programat (només aquest fa l'avís diari);
  - `extra` = nivells 2 o 3;
  - `boot` = en engegar.

Resposta 200:

```json
{ "ok": true, "server_time": 1765440000, "threshold_kv": 4.0, "next_s": 20700, "saved": 2 }
```

- `threshold_kv`: el llindar que ha de fer servir l'equip.
- `next_s`: segons que falten fins al pròxim enviament programat.
- `saved`: lectures noves desades. Les repetides no compten.

## Pendent

- Firmware 1.0.0 a `firmware/koni/` (es carrega amb `tools/carregar.ps1`). Falta provar-lo 24 h i després al fil amb els equips del cosí.
- Com es veuen les notificacions al mòbil i els textos definitius: ho mirarem durant les proves.
- Mesurar el consum real amb el TTGO. Si no surt a compte, es revisa la freqüència de mesura.
