/**
 * Dar Chams Phase 04A Wokwi / ESP32 HIL rough firmware (CON-15, FR-EMB-06, FR-EMB-08).
 *
 * - Strictly <= 5V low-voltage proxy outputs (tracking servo + 3 load-tier LEDs).
 * - Boots safely in default-off / stowed state until an explicit enable command arrives.
 * - Reports ADC1 LDR as relative unitless proxy (0..1000), never W/m^2 irradiance.
 */
#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP32Servo.h>

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

constexpr uint8_t PIN_DHT22 = 4;
constexpr uint8_t PIN_LDR_ADC1 = 34; // ADC1_CH6 (safe alongside Wi-Fi)
constexpr uint8_t PIN_SERVO = 18;
constexpr uint8_t PIN_TIER1_LED = 25;
constexpr uint8_t PIN_TIER2_LED = 26;
constexpr uint8_t PIN_TIER3_LED = 27;

constexpr float STOW_TILT_DEG = 10.0f;
constexpr unsigned long TELEMETRY_INTERVAL_MS = 2000;

DHT dht(PIN_DHT22, DHT22);
Servo trackerServo;
WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);

String uplinkTopic;
String downlinkTopic;

uint32_t sequenceCounter = 0;
unsigned long lastPublishMs = 0;

bool actuatorsEnabled = false;
bool isStowed = true;
float currentServoTiltDeg = 0.0f;
bool tier1On = false;
bool tier2On = false;
bool tier3On = false;

void applySafeOutputs() {
  if (!actuatorsEnabled) {
    trackerServo.write(0);
    currentServoTiltDeg = 0.0f;
    isStowed = true;
    digitalWrite(PIN_TIER1_LED, LOW);
    digitalWrite(PIN_TIER2_LED, LOW);
    digitalWrite(PIN_TIER3_LED, LOW);
    return;
  }

  float boundedTilt = constrain(isStowed ? STOW_TILT_DEG : currentServoTiltDeg, 0.0f, 90.0f);
  currentServoTiltDeg = boundedTilt;
  trackerServo.write(static_cast<int>(roundf(boundedTilt)));
  digitalWrite(PIN_TIER1_LED, tier1On ? HIGH : LOW);
  digitalWrite(PIN_TIER2_LED, tier2On ? HIGH : LOW);
  digitalWrite(PIN_TIER3_LED, tier3On ? HIGH : LOW);
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  if (String(topic) != downlinkTopic) return;
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) return;
  if (!(doc["low_voltage_only"] | false)) return;

  actuatorsEnabled = doc["enable"] | false;
  isStowed = doc["stow"] | false;
  if (doc["tilt_deg"].is<float>() || doc["tilt_deg"].is<int>()) {
    currentServoTiltDeg = constrain(doc["tilt_deg"].as<float>(), 0.0f, 90.0f);
  }
  tier1On = doc["tier1"] | false;
  tier2On = doc["tier2"] | false;
  tier3On = doc["tier3"] | false;
  applySafeOutputs();
}

void ensureConnected() {
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.begin(DAR_CHAMS_WIFI_SSID, DAR_CHAMS_WIFI_PASS);
    unsigned long start = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - start < 8000) {
      delay(200);
    }
  }
  if (WiFi.status() == WL_CONNECTED && !mqtt.connected()) {
    String clientId = String("dar-chams-") + DAR_CHAMS_DEVICE_ID;
    if (mqtt.connect(clientId.c_str())) {
      mqtt.subscribe(downlinkTopic.c_str());
    }
  }
}

void publishTelemetry() {
  float tempC = dht.readTemperature();
  float humPct = dht.readHumidity();
  const char* dhtQuality = (isnan(tempC) || isnan(humPct)) ? "suspect" : "ok";
  if (isnan(tempC)) tempC = 25.0f;
  if (isnan(humPct)) humPct = 45.0f;

  int rawAdc = analogRead(PIN_LDR_ADC1);
  int lightProxy = map(constrain(rawAdc, 0, 4095), 0, 4095, 0, 1000);

  JsonDocument doc;
  doc["schema_version"] = "0.1.0";
  doc["device_id"] = DAR_CHAMS_DEVICE_ID;
  doc["source_mode"] = "wokwi";
  doc["sequence"] = sequenceCounter++;
  doc["timestamp_ms"] = static_cast<uint64_t>(millis());
  doc["uptime_s"] = millis() / 1000;

  JsonArray meas = doc["measurements"].to<JsonArray>();
  JsonObject mTemp = meas.add<JsonObject>();
  mTemp["id"] = "MET-93";
  mTemp["name"] = "ambient_temp_c";
  mTemp["value"] = roundf(tempC * 10.0f) / 10.0f;
  mTemp["unit"] = "°C";
  mTemp["class"] = "S";
  mTemp["quality"] = dhtQuality;

  JsonObject mHum = meas.add<JsonObject>();
  mHum["id"] = "MET-94";
  mHum["name"] = "relative_humidity_pct";
  mHum["value"] = roundf(humPct * 10.0f) / 10.0f;
  mHum["unit"] = "%";
  mHum["class"] = "S";
  mHum["quality"] = dhtQuality;

  JsonObject mLight = meas.add<JsonObject>();
  mLight["id"] = "MET-95";
  mLight["name"] = "light_proxy";
  mLight["value"] = lightProxy;
  mLight["unit"] = "unitless";
  mLight["class"] = "S";
  mLight["quality"] = "ok";

  JsonObject act = doc["actuators"].to<JsonObject>();
  act["enabled"] = actuatorsEnabled;
  act["servo_tilt_deg"] = currentServoTiltDeg;
  act["stowed"] = isStowed;
  act["tier1_on"] = actuatorsEnabled && tier1On;
  act["tier2_on"] = actuatorsEnabled && tier2On;
  act["tier3_on"] = actuatorsEnabled && tier3On;

  char buffer[640];
  size_t len = serializeJson(doc, buffer, sizeof(buffer));
  if (len > 0 && mqtt.connected()) {
    mqtt.publish(uplinkTopic.c_str(), buffer, len);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_TIER1_LED, OUTPUT);
  pinMode(PIN_TIER2_LED, OUTPUT);
  pinMode(PIN_TIER3_LED, OUTPUT);
  pinMode(PIN_LDR_ADC1, INPUT);

  trackerServo.setPeriodHertz(50);
  trackerServo.attach(PIN_SERVO, 500, 2400);
  applySafeOutputs(); // Boot strictly off / stowed (FR-EMB-08, CON-15)

  dht.begin();

  String base = String("dar-chams/") + DAR_CHAMS_TOPIC_PREFIX + "/" + DAR_CHAMS_SITE_ID + "/" +
                DAR_CHAMS_DEVICE_ID;
  uplinkTopic = base + "/uplink";
  downlinkTopic = base + "/downlink";

  mqtt.setServer(DAR_CHAMS_MQTT_HOST, DAR_CHAMS_MQTT_PORT);
  mqtt.setCallback(onMqttMessage);
  ensureConnected();
}

void loop() {
  ensureConnected();
  mqtt.loop();

  unsigned long now = millis();
  if (now - lastPublishMs >= TELEMETRY_INTERVAL_MS) {
    lastPublishMs = now;
    publishTelemetry();
  }
}
