// =====================================================================
// KONI · firmware de l'equip (LILYGO T-A7670E: ESP32 + mòdem A7670E)
//
// Què fa:      firmware/ESTRATEGIA.md
// Contracte:   capçalera de supabase/functions/ingest/index.ts (v2)
// Com es carrega: tools/carregar.ps1
//
// El token de l'equip, l'APN i el PIN de la SIM NO són al codi: es carreguen
// per USB i es guarden a la memòria interna (NVS). Tots els equips porten el
// mateix firmware. El firmware no escriu mai el token ni el PIN pel port sèrie.
//
// Mesura i pins: iguals que KONI_v0_7 (relé, 30 s, mitjana dels 5 valors més alts).
// =====================================================================

#include <Arduino.h>
#include <Preferences.h>
#include <math.h>
#include "esp_sleep.h"

#define FW_VERSION "1.0.0"
#define INGEST_URL "https://jgezrgwblmnhvtemmrxr.supabase.co/functions/v1/ingest"

// --- Pins (iguals que KONI_v0_7) -------------------------------------
#define MODEM_RX 27
#define MODEM_TX 26
#define MODEM_PWRKEY 4
#define MODEM_RESET 5
#define MODEM_POWER_ON 12
#define RELE_PIN 25
#define STATUS_PIN 21
#define ADC_PIN 34
#define MODEM_BAUDRATE 115200

// --- Mesura (igual que KONI_v0_7) -------------------------------------
#define SAMPLE_RATE 80000
#define MEASUREMENT_MS 30000
#define R1 30000000.0
#define R2 10000.0

// --- Calendari ------------------------------------------------------------
#define MEASURE_EVERY_S 3600UL           // mesura cada hora
#define RETRY_S 1800UL                   // si falla l'enviament, reintenta als 30 min
#define FIRST_SEND_S (6UL * 3600UL)      // si encara no ha parlat mai amb el servidor
#define FALLBACK_SEND_S (12UL * 3600UL)  // si falla un enviament programat (fins que el servidor respongui)
#define MAX_PENDING 72                   // 3 dies de lectures; després es perden les més antigues
#define CHANGE_KV 2.0f                   // nivell 2
#define DEFAULT_THRESHOLD_KV 3.0f        // el mateix que l'app i el servidor
#define CONFIG_WINDOW_MS 5000UL          // en engegar, espera configuració per USB
#define SEQ_BLOCK 1000UL                 // números de lectura reservats a la NVS
#define RTC_MAGIC 0x4B4F4E49UL           // "KONI"

enum Reason : uint8_t { R_NONE = 0, R_EXTRA = 1, R_PROG = 2, R_BOOT = 3 };
const char* reasonName(uint8_t r) {
  switch (r) {
    case R_PROG: return "prog";
    case R_EXTRA: return "extra";
    case R_BOOT: return "boot";
    default: return "";
  }
}

struct Reading {
  uint32_t n;  // número correlatiu
  uint32_t t;  // segons del rellotge propi quan es va mesurar
  float v;     // kV
};

// --- Estat que aguanta el deep sleep (memòria RTC) ------------------------
RTC_DATA_ATTR uint32_t rtcMagic = 0;
RTC_DATA_ATTR uint32_t clockS = 0;       // rellotge propi: segons des que s'ha engegat
RTC_DATA_ATTR uint32_t plannedSleepS = 0;
RTC_DATA_ATTR uint32_t measureAt = 0;
RTC_DATA_ATTR uint32_t sendAt = 0;
RTC_DATA_ATTR uint32_t retryAt = 0;      // 0 = cap reintent pendent
RTC_DATA_ATTR uint8_t retryReason = R_NONE;
RTC_DATA_ATTR uint32_t nextSeq = 0;
RTC_DATA_ATTR uint32_t seqReserved = 0;
RTC_DATA_ATTR float lastSentKv = NAN;
RTC_DATA_ATTR float thresholdKv = DEFAULT_THRESHOLD_KV;
RTC_DATA_ATTR uint8_t pendingCount = 0;
RTC_DATA_ATTR Reading pending[MAX_PENDING];

// --- Configuració (NVS) ---------------------------------------------------
Preferences prefs;
String cfgToken, cfgApn, cfgPin, cfgCode;

HardwareSerial modemSerial(1);
String failStep = "";
int lastRssi = 0;  // 0 = desconegut

uint32_t nowS() { return clockS + millis() / 1000UL; }

void klog(const String& msg) {
  Serial.print("[KONI] ");
  Serial.println(msg);
}

// =====================================================================
// Configuració per USB
// =====================================================================

void loadConfig() {
  cfgToken = prefs.getString("token", "");
  cfgApn = prefs.getString("apn", "");
  cfgPin = prefs.getString("pin", "");
  cfgCode = prefs.getString("code", "");
}

bool configured() { return cfgToken.length() == 64; }

bool isHex64(const String& s) {
  if (s.length() != 64) return false;
  for (size_t i = 0; i < s.length(); i++) {
    if (!isxdigit((unsigned char)s[i])) return false;
  }
  return true;
}

void printInfo() {
  Serial.printf("KONI INFO fw=%s code=%s token=%s apn=%s pin=%s thr=%.1f pending=%u\n",
                FW_VERSION, cfgCode.length() ? cfgCode.c_str() : "-",
                configured() ? "si" : "no", cfgApn.length() ? cfgApn.c_str() : "(xarxa)",
                cfgPin.length() ? (prefs.getBool("pinbad", false) ? "incorrecte" : "si") : "no",
                thresholdKv, pendingCount);
}

// Retorna true si s'ha rebut "KONI GO" (seguir arrencant).
bool handleConfigLine(String line) {
  line.trim();
  if (!line.startsWith("KONI ")) return false;
  String cmd = line.substring(5);

  if (cmd.startsWith("SET TOKEN ")) {
    String v = cmd.substring(10);
    v.trim();
    v.toLowerCase();
    if (!isHex64(v)) { Serial.println("KONI ERR token"); return false; }
    prefs.putString("token", v);
    Serial.println("KONI OK token");
  } else if (cmd.startsWith("SET APN ")) {
    String v = cmd.substring(8);
    v.trim();
    if (v == "-") v = "";
    prefs.putString("apn", v);
    Serial.println("KONI OK apn");
  } else if (cmd.startsWith("SET PIN ")) {
    String v = cmd.substring(8);
    v.trim();
    if (v == "-") v = "";
    bool ok = v.length() == 0 || (v.length() >= 4 && v.length() <= 8);
    for (size_t i = 0; ok && i < v.length(); i++) ok = isdigit((unsigned char)v[i]);
    if (!ok) { Serial.println("KONI ERR pin"); return false; }
    prefs.putString("pin", v);
    prefs.putBool("pinbad", false);
    Serial.println("KONI OK pin");
  } else if (cmd.startsWith("SET CODE ")) {
    String v = cmd.substring(9);
    v.trim();
    prefs.putString("code", v);
    Serial.println("KONI OK code");
  } else if (cmd == "INFO") {
    loadConfig();
    printInfo();
  } else if (cmd == "RESTART") {
    Serial.println("KONI OK restart");
    delay(200);
    ESP.restart();
  } else if (cmd == "GO") {
    Serial.println("KONI OK go");
    return true;
  } else {
    Serial.println("KONI ERR ordre");
  }
  loadConfig();
  return false;
}

// Escolta ordres per USB. Cada ordre allarga la finestra.
void configWindow(uint32_t ms) {
  loadConfig();
  Serial.printf("KONI READY fw=%s code=%s\n", FW_VERSION, cfgCode.length() ? cfgCode.c_str() : "-");
  uint32_t until = millis() + ms;
  String line;
  while ((int32_t)(until - millis()) > 0) {
    while (Serial.available()) {
      char c = (char)Serial.read();
      if (c == '\n') {
        if (handleConfigLine(line)) return;
        line = "";
        until = millis() + 30000UL;
      } else if (c != '\r' && line.length() < 200) {
        line += c;
      }
    }
    delay(5);
  }
}

// =====================================================================
// Mesura (igual que KONI_v0_7)
// =====================================================================

float measurePeakAverage() {
  pinMode(RELE_PIN, OUTPUT);
  digitalWrite(RELE_PIN, HIGH);
  delay(1000);

  unsigned long start = millis();
  float peaks[5] = {0, 0, 0, 0, 0};
  int peakCount = 0;

  while (millis() - start < MEASUREMENT_MS) {
    float sample = analogRead(ADC_PIN) * (3.3 / 255.0);
    if (peakCount < 5) {
      peaks[peakCount++] = sample;
    } else {
      int minIndex = 0;
      for (int i = 1; i < 5; i++) {
        if (peaks[i] < peaks[minIndex]) minIndex = i;
      }
      if (sample > peaks[minIndex]) peaks[minIndex] = sample;
    }
    delayMicroseconds(1000000 / SAMPLE_RATE);
  }

  digitalWrite(RELE_PIN, LOW);
  delay(1000);

  if (peakCount == 0) return 0;
  float sum = 0;
  for (int i = 0; i < peakCount; i++) sum += peaks[i];
  return sum / peakCount;
}

float measureKv() {
  klog("Mesurant 30 s...");
  float volts = measurePeakAverage() * (R1 + R2) / R2;
  float kv = volts / 1000.0f;
  if (kv < 0) kv = 0;
  if (kv > 20) kv = 20;  // límit del servidor
  klog("Tensio: " + String(kv, 2) + " kV");
  return kv;
}

uint32_t takeSeq() {
  if (nextSeq >= seqReserved) {
    seqReserved = nextSeq + SEQ_BLOCK;
    prefs.putUInt("seq", seqReserved);
  }
  return nextSeq++;
}

void addReading(float kv) {
  if (pendingCount >= MAX_PENDING) {
    memmove(&pending[0], &pending[1], sizeof(Reading) * (MAX_PENDING - 1));
    pendingCount = MAX_PENDING - 1;
  }
  pending[pendingCount++] = {takeSeq(), nowS(), kv};
}

// Nivells 2 i 3: cal connectar-se fora d'hora?
bool needsExtraSend(float kv) {
  if (isnan(lastSentKv)) return false;
  if (fabsf(kv - lastSentKv) >= CHANGE_KV) {
    klog("Canvi de " + String(kv - lastSentKv, 1) + " kV des de l'ultima enviada");
    return true;
  }
  if (lastSentKv >= thresholdKv && kv < thresholdKv) {
    klog("Per sota del llindar (" + String(thresholdKv, 1) + " kV)");
    return true;
  }
  return false;
}

// =====================================================================
// Mòdem A7670E (seqüència de KONI_v0_7)
// =====================================================================

String readModem(unsigned long timeoutMs, const char* expected = nullptr) {
  String response = "";
  unsigned long start = millis();
  unsigned long lastRx = millis();
  bool seen = false;
  while (millis() - start < timeoutMs) {
    while (modemSerial.available()) {
      char c = (char)modemSerial.read();
      response += c;
      Serial.write(c);
      lastRx = millis();
    }
    if (expected) {
      if (response.indexOf(expected) != -1) seen = true;
      if (seen && millis() - lastRx > 300UL) break;
    } else if (response.indexOf("\r\nOK\r\n") != -1 || response.indexOf("ERROR") != -1) {
      break;
    }
    delay(2);
  }
  return response;
}

// shown: el que s'escriu al registre (per amagar el PIN o el token)
String sendAT(const String& cmd, unsigned long timeoutMs, const char* expected = nullptr,
              const char* shown = nullptr) {
  while (modemSerial.available()) modemSerial.read();
  Serial.print("\n>> ");
  Serial.println(shown ? shown : cmd.c_str());
  modemSerial.println(cmd);
  return readModem(timeoutMs, expected);
}

bool hasOk(const String& r) { return r.indexOf("OK") != -1 && r.indexOf("ERROR") == -1; }

void modemPowerOn() {
  pinMode(MODEM_POWER_ON, OUTPUT);
  digitalWrite(MODEM_POWER_ON, HIGH);
  delay(1000);
  pinMode(MODEM_RESET, OUTPUT);
  digitalWrite(MODEM_RESET, HIGH);
  pinMode(MODEM_PWRKEY, OUTPUT);
  digitalWrite(MODEM_PWRKEY, HIGH);
  delay(100);
  digitalWrite(MODEM_PWRKEY, LOW);
  delay(1100);
  digitalWrite(MODEM_PWRKEY, HIGH);
}

void modemPowerOff() {
  sendAT("AT+CPOF", 5000);  // apagada ordenada; després es talla l'alimentació
  delay(3000);
  modemSerial.end();
  pinMode(MODEM_PWRKEY, INPUT_PULLDOWN);
  pinMode(MODEM_RESET, INPUT_PULLDOWN);
  pinMode(MODEM_TX, INPUT_PULLDOWN);
  pinMode(MODEM_RX, INPUT_PULLDOWN);
  digitalWrite(MODEM_POWER_ON, LOW);
}

bool modemWaitAT() {
  modemSerial.begin(MODEM_BAUDRATE, SERIAL_8N1, MODEM_RX, MODEM_TX);
  unsigned long start = millis();
  while (millis() - start < 25000UL) {
    if (sendAT("AT", 1000).indexOf("OK") != -1) return true;
    delay(500);
  }
  return false;
}

// Estat de la SIM. Compte: el mòdem també escriu "*ATREADY" quan s'engega,
// per això es busca "+CPIN: READY" sencer.
bool simReady(const String& r) { return r.indexOf("+CPIN: READY") != -1; }
bool simAsksPin(const String& r) { return r.indexOf("+CPIN: SIM PIN") != -1; }

bool simUnlock() {
  bool pinAccepted = false;  // el PIN ja ha funcionat en aquesta connexió
  // Dues voltes com a màxim: si el mòdem es reinicia just després del PIN, la SIM el torna a demanar.
  for (int round = 0; round < 2; round++) {
    String r = sendAT("AT+CPIN?", 5000);
    for (int i = 0; i < 5 && !simReady(r) && !simAsksPin(r); i++) {  // SIM encara arrencant
      delay(1000);
      r = sendAT("AT+CPIN?", 2500);
    }
    if (simReady(r)) return true;
    if (!simAsksPin(r)) {
      klog("La SIM no respon (ben posada?)");
      return false;
    }
    if (cfgPin.length() == 0) {
      klog("La SIM demana PIN i no n'hi ha cap de configurat");
      return false;
    }
    // Si el PIN ja ha fallat una vegada no es torna a provar: 3 errors bloquegen la SIM.
    if (prefs.getBool("pinbad", false)) {
      klog("PIN marcat com a incorrecte: no es prova. Torna a carregar l'equip amb el PIN bo");
      return false;
    }
    if (round > 0) {
      if (!pinAccepted) return false;
      klog("El modem s'ha reiniciat: es torna a posar el PIN (ja s'havia acceptat)");
      sendAT("ATE0", 2000);
    }
    String pinResponse = sendAT("AT+CPIN=\"" + cfgPin + "\"", 8000, nullptr, "AT+CPIN=\"****\"");
    if (!hasOk(pinResponse)) {
      if (pinResponse.indexOf("incorrect") != -1 || pinResponse.indexOf("16") != -1 || !pinAccepted) {
        prefs.putBool("pinbad", true);
        klog("PIN incorrecte. No es tornara a provar fins que es carregui un PIN nou");
      }
      return false;
    }
    pinAccepted = true;
    for (int i = 0; i < 15; i++) {
      delay(1000);
      String c = sendAT("AT+CPIN?", 2500);
      if (simReady(c)) return true;
      if (simAsksPin(c)) break;  // el mòdem s'ha reiniciat: una volta més
    }
  }
  return false;
}

int regStat(const String& r, const char* prefix) {
  int p = r.indexOf(prefix);
  if (p == -1) return -1;
  int comma = r.indexOf(',', p);
  if (comma == -1) return -1;
  return r.substring(comma + 1).toInt();
}

bool waitRegistration() {
  for (int i = 0; i < 45; i++) {
    String creg = sendAT("AT+CREG?", 2500);
    String cereg = sendAT("AT+CEREG?", 2500);
    int a = regStat(creg, "+CREG:"), b = regStat(cereg, "+CEREG:");
    if (a == 1 || a == 5 || b == 1 || b == 5) return true;
    if (a == 3 || b == 3) klog("La xarxa rebutja la SIM");
    delay(2000);
  }
  return false;
}

void readSignal() {
  String r = sendAT("AT+CSQ", 3000);
  int p = r.indexOf("+CSQ:");
  lastRssi = 0;
  if (p != -1) {
    int csq = r.substring(p + 5).toInt();
    if (csq >= 0 && csq <= 31) lastRssi = -113 + 2 * csq;
  }
  sendAT("AT+COPS=3,0", 3000);  // nom de l'operador en text (no el número)
  String op = sendAT("AT+COPS?", 5000);
  int q1 = op.indexOf('"'), q2 = op.indexOf('"', q1 + 1);
  String name = (q1 != -1 && q2 != -1) ? op.substring(q1 + 1, q2) : String("?");
  klog("Xarxa: " + name + " · cobertura " + (lastRssi ? String(lastRssi) + " dBm" : String("desconeguda")));
}

bool dataOn() {
  // APN que dona la xarxa (útil si no el sabem)
  String rdp = sendAT("AT+CGCONTRDP=1", 5000);
  int p = rdp.indexOf("+CGCONTRDP:");
  if (p != -1) {
    int q1 = rdp.indexOf('"', p), q2 = rdp.indexOf('"', q1 + 1);
    if (q1 != -1 && q2 != -1) klog("APN de la xarxa: " + rdp.substring(q1 + 1, q2));
  }
  if (cfgApn.length()) {
    if (!hasOk(sendAT("AT+CGDCONT=1,\"IP\",\"" + cfgApn + "\"", 5000))) return false;
  }
  String act = sendAT("AT+CGACT=1,1", 30000);
  if (!hasOk(act) && act.indexOf("already") == -1) {
    if (sendAT("AT+CGACT?", 5000).indexOf("+CGACT: 1,1") == -1) return false;
  }
  String net = sendAT("AT+NETOPEN", 30000, "+NETOPEN:");
  if (net.indexOf("+NETOPEN: 0") == -1 && net.indexOf("+NETOPEN: 1") == -1 && net.indexOf("already") == -1) {
    if (sendAT("AT+NETOPEN?", 5000).indexOf("+NETOPEN: 1") == -1) return false;
  }
  return true;
}

float jsonNumber(const String& s, const char* key, float def) {
  String k = String("\"") + key + "\":";
  int p = s.indexOf(k);
  if (p == -1) return def;
  return s.substring(p + k.length()).toFloat();
}

// POST HTTPS a ingest amb el client HTTP del mòdem.
// Retorna el codi HTTP (0 si no hi ha resposta) i el cos a 'body'.
int httpPost(const String& json, String& body) {
  body = "";
  sendAT("ATE0", 2000);  // sense eco: el token no ha de tornar pel registre encara que el mòdem s'hagi reiniciat
  sendAT("AT+HTTPTERM", 3000);
  // TLS: versió automàtica, SNI activat, sense validar el certificat (de moment)
  sendAT("AT+CSSLCFG=\"sslversion\",0,4", 3000);
  sendAT("AT+CSSLCFG=\"authmode\",0,0", 3000);
  sendAT("AT+CSSLCFG=\"enableSNI\",0,1", 3000);
  if (!hasOk(sendAT("AT+HTTPINIT", 10000))) return 0;
  sendAT("AT+HTTPPARA=\"SSLCFG\",0", 3000);  // alguns firmwares del mòdem no el tenen
  if (!hasOk(sendAT("AT+HTTPPARA=\"URL\",\"" INGEST_URL "\"", 5000))) return 0;
  sendAT("AT+HTTPPARA=\"CONTENT\",\"application/json\"", 3000);
  if (!hasOk(sendAT("AT+HTTPPARA=\"USERDATA\",\"X-Device-Token: " + cfgToken + "\"", 3000, nullptr,
                    "AT+HTTPPARA=\"USERDATA\",\"X-Device-Token: ****\""))) return 0;

  String dl = sendAT("AT+HTTPDATA=" + String(json.length()) + ",10000", 5000, "DOWNLOAD");
  if (dl.indexOf("DOWNLOAD") == -1) return 0;
  Serial.println(json);
  modemSerial.print(json);
  readModem(10000);

  String act = sendAT("AT+HTTPACTION=1", 90000, "+HTTPACTION:");
  int p = act.indexOf("+HTTPACTION:");
  if (p == -1) return 0;
  int c1 = act.indexOf(',', p), c2 = act.indexOf(',', c1 + 1);
  int status = act.substring(c1 + 1, c2).toInt();
  int len = act.substring(c2 + 1).toInt();
  if (len > 0) {
    if (len > 1024) len = 1024;
    body = sendAT("AT+HTTPREAD=0," + String(len), 10000, "+HTTPREAD: 0");
  }
  sendAT("AT+HTTPTERM", 3000);
  return status;
}

String buildJson(uint8_t reason) {
  uint32_t now = nowS();
  String j = "{\"l\":[";
  for (uint8_t i = 0; i < pendingCount; i++) {
    if (i) j += ",";
    j += "{\"n\":" + String(pending[i].n) + ",\"a\":" + String(now - pending[i].t) + ",\"v\":" +
         String(pending[i].v, 2) + "}";
  }
  j += "],\"m\":\"" + String(reasonName(reason)) + "\"";
  if (lastRssi) j += ",\"r\":" + String(lastRssi);
  j += ",\"fw\":\"" FW_VERSION "\"}";
  return j;
}

// Encén el mòdem, envia totes les lectures pendents i l'apaga.
bool sendPending(uint8_t reason) {
  klog(String("Enviament (") + reasonName(reason) + "): " + pendingCount + " lectures");
  if (pendingCount == 0) return true;
  bool ok = false;
  failStep = "";

  modemPowerOn();
  do {
    if (!modemWaitAT()) { failStep = "MODEM"; break; }
    sendAT("ATE0", 2000);
    sendAT("AT+CMEE=2", 2000);
    if (!simUnlock()) { failStep = "SIM"; break; }
    if (!waitRegistration()) { failStep = "XARXA"; readSignal(); break; }
    readSignal();
    if (!dataOn()) { failStep = "DADES (APN)"; break; }

    uint8_t sentCount = pendingCount;
    String body;
    int status = httpPost(buildJson(reason), body);
    klog("Resposta del servidor: " + String(status));
    if (status == 401) { failStep = "TOKEN"; klog("El servidor no reconeix el token de l'equip"); break; }
    if (status != 200 || body.indexOf("\"ok\":true") == -1) { failStep = "SERVIDOR"; break; }

    float thr = jsonNumber(body, "threshold_kv", thresholdKv);
    float next = jsonNumber(body, "next_s", (float)FALLBACK_SEND_S);
    int saved = (int)jsonNumber(body, "saved", -1);

    lastSentKv = pending[sentCount - 1].v;
    prefs.putFloat("last", lastSentKv);
    if (thr > 0 && fabsf(thr - thresholdKv) > 0.001f) {
      thresholdKv = thr;
      prefs.putFloat("thr", thresholdKv);
    }
    if (next < 60) next = 60;
    sendAt = nowS() + (uint32_t)next;
    // Treu les lectures enviades (n'hi pot haver de noves si n'hi hagués)
    memmove(&pending[0], &pending[sentCount], sizeof(Reading) * (pendingCount - sentCount));
    pendingCount -= sentCount;

    Serial.printf("KONI RESULT OK saved=%d thr=%.1f next_s=%u rssi=%d\n", saved, thresholdKv,
                  (unsigned)next, lastRssi);
    ok = true;
  } while (false);

  if (!ok) Serial.printf("KONI RESULT FAIL step=%s\n", failStep.c_str());
  modemPowerOff();
  return ok;
}

// =====================================================================
// Cicle
// =====================================================================

void blinkResult(bool ok) {
  pinMode(STATUS_PIN, OUTPUT);
  if (ok) {
    digitalWrite(STATUS_PIN, HIGH);  // encès 3 s = tot bé
    delay(3000);
  } else {
    for (int i = 0; i < 10; i++) {   // 10 parpelleigs ràpids = no s'ha pogut enviar
      digitalWrite(STATUS_PIN, HIGH);
      delay(150);
      digitalWrite(STATUS_PIN, LOW);
      delay(150);
    }
  }
  digitalWrite(STATUS_PIN, LOW);
}

void coldStart() {
  rtcMagic = RTC_MAGIC;
  clockS = 0;
  plannedSleepS = 0;
  measureAt = 0;
  sendAt = FIRST_SEND_S;
  retryAt = 0;
  retryReason = R_NONE;
  pendingCount = 0;
  thresholdKv = prefs.getFloat("thr", DEFAULT_THRESHOLD_KV);
  lastSentKv = prefs.getFloat("last", NAN);
  // Els números de lectura no es poden repetir mai (el servidor descartaria les noves)
  nextSeq = prefs.getUInt("seq", 0);
  seqReserved = nextSeq + SEQ_BLOCK;
  prefs.putUInt("seq", seqReserved);
}

void goToSleep() {
  uint32_t now = nowS();
  uint32_t next = measureAt;
  if (sendAt < next) next = sendAt;
  if (retryAt && retryAt < next) next = retryAt;
  uint32_t s = next > now ? next - now : 10;
  if (s < 10) s = 10;
  if (s > MEASURE_EVERY_S) s = MEASURE_EVERY_S;
  clockS = now;
  plannedSleepS = s;
  klog("A dormir " + String(s) + " s (" + pendingCount + " lectures pendents)");
  Serial.flush();
  esp_sleep_enable_timer_wakeup((uint64_t)s * 1000000ULL);
  esp_deep_sleep_start();
}

void setup() {
  Serial.begin(115200);
  pinMode(STATUS_PIN, OUTPUT);
  digitalWrite(STATUS_PIN, LOW);
  pinMode(RELE_PIN, OUTPUT);
  digitalWrite(RELE_PIN, LOW);
  analogReadResolution(8);
  prefs.begin("koni", false);

  bool cold = esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER || rtcMagic != RTC_MAGIC;
  if (cold) {
    coldStart();
    delay(300);
    configWindow(CONFIG_WINDOW_MS);
    while (!configured()) {
      klog("Falta configurar l'equip (tools/carregar.ps1)");
      blinkResult(false);
      configWindow(60000UL);
    }
  } else {
    clockS += plannedSleepS;
    loadConfig();
  }

  uint32_t now = nowS();
  uint8_t reason = cold ? R_BOOT : R_NONE;
  bool sendDue = now >= sendAt;

  if (cold || sendDue || now >= measureAt) {
    float kv = measureKv();
    addReading(kv);
    measureAt = nowS() + MEASURE_EVERY_S;
    if (needsExtraSend(kv) && reason < R_EXTRA) reason = R_EXTRA;
  }
  if (sendDue && reason < R_PROG) reason = R_PROG;
  if (retryAt && now >= retryAt && reason < retryReason) reason = retryReason;

  if (reason != R_NONE) {
    bool ok = sendPending(reason);
    if (ok) {
      retryAt = 0;
      retryReason = R_NONE;
    } else {
      if (reason > retryReason) retryReason = reason;
      retryAt = nowS() + RETRY_S;
      if (sendDue) sendAt = nowS() + FALLBACK_SEND_S;
    }
    if (cold) blinkResult(ok);
  }
  goToSleep();
}

void loop() {}
