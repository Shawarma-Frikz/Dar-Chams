# Dar Chams · Phase 04A Embedded HIL Rig (`embedded/`)

Rough PlatformIO + Wokwi ESP32 bench node for Phase `04A.3` (`CON-15`, `FR-EMB-06`, `FR-EMB-08`).

## GPIO & Low-Voltage Proxy Map (`<= 5V` only)

| Component | Pin | Notes |
| --- | --- | --- |
| `wokwi-dht22` | GPIO `4` | Ambient °C & %RH proxy (`MET-93`, `MET-94`), polled `>= 2 s` |
| `wokwi-photoresistor-sensor` | GPIO `34` (`ADC1`) | Relative light proxy `0..1000` (`unitless`, `MET-95`; never converted to `W/m²`) |
| `wokwi-servo` | GPIO `18` (`5V` rail) | Roof tracking angle proxy (`0–90°`), boots at `0°` / stowed |
| Tier 1 Critical LED | GPIO `25` | `220 Ω` low-voltage indicator (`LOW` at boot) |
| Tier 2 Flexible LED | GPIO `26` | `220 Ω` low-voltage indicator (`LOW` at boot) |
| Tier 3 Discretionary LED | GPIO `27` | `220 Ω` low-voltage indicator (`LOW` at boot) |

## Matching Firmware & Web UI Configuration (Never Commit Secrets)

Both the ESP32 firmware and the Overview UI (`/` → **Wokwi HIL via MQTT-over-WSS**) must share the exact same broker, `topicPrefix`, `siteId`, and `deviceId`:

1. Copy [`embedded/include/secrets.example.h`](include/secrets.example.h) → `embedded/include/secrets.h` (gitignored):
   - Set `DAR_CHAMS_TOPIC_PREFIX` to a unique random token (`>= 8` chars, no spaces or `/`, `+`, `#`).
   - Keep `DAR_CHAMS_SITE_ID` (`"tunis-tracking-v1"` by default, matching the initial Overview preset) and `DAR_CHAMS_DEVICE_ID` (`"esp32-wokwi-01"`).
   - Firmware refuses to connect or publish if `DAR_CHAMS_TOPIC_PREFIX` is empty or left at `"replace-with-long-random-prefix"`, and never prints the prefix to Serial.
2. Copy root `.env.example` → `.env.local` (gitignored) with identical values:
   - `NEXT_PUBLIC_WOKWI_MQTT_BROKER=wss://broker.hivemq.com:8884/mqtt`
   - `NEXT_PUBLIC_WOKWI_TOPIC_PREFIX=<same-random-prefix>`
   - `NEXT_PUBLIC_WOKWI_SITE_ID=tunis-tracking-v1`
   - `NEXT_PUBLIC_WOKWI_DEVICE_ID=esp32-wokwi-01`
3. You can also adjust **Site ID**, **Device ID**, or the masked **Topic prefix** directly in the Overview UI without changing scenario presets.

## Firmware Build & Interactive Wokwi Verification (`04A.3` / `04A.4`)

1. **Compile firmware:**
   ```text
   pio run -d embedded
   ```
   (On Windows with default PlatformIO installation, use `& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run -d embedded`.)
2. **Run Wokwi simulation:** Launch Wokwi against `embedded/wokwi.toml` + `embedded/diagram.json` (e.g. VS Code Wokwi extension). Confirm Serial prints `actuators=STOWED/OFF (<=5V)` with servo at `0°` and all 3 LEDs `LOW` at boot.
3. **Verify closed loop in Overview UI (`04A.3`):**
   - Start `npm run preview` (or `npm run dev`), select **Wokwi HIL via MQTT-over-WSS**, verify redacted topic & matching `siteId`/`deviceId`, click **Connect WSS**.
   - Adjust DHT22 temperature/humidity and LDR light in Wokwi → confirm live UI sensor cards update (`<= 2 s`).
   - Keep **Enable <=5V downlinks** unchecked first → confirm firmware remains stowed/off.
   - Check **Enable <=5V downlinks**, scrub sun hours / switch to `tunis-dust-v1` / drop SOC → confirm Wokwi servo follows `trackerTiltDeg` (`0–90°`) and Tier 1–3 LEDs mirror load state.
4. **Capture genuine 60-second offline replay fixture (`04A.4`):**
   - While Wokwi is running, execute:
     ```text
     node scripts/capture-wokwi-fixture.mjs --duration 60 --out fixtures/wokwi-04a-60s.jsonl
     ```
   - This updates `fixtures/wokwi-04a-60s.jsonl` and marks `fixtures/wokwi-04a-60s.meta.json` with `captureKind: "wokwi-capture"` and `genuineCaptureVerified: true`.

## Phase 04A verification status

As of 2026-12-02, the owner confirmed the interactive sensor-to-UI flow, opt-in servo and tier-LED downlinks, boot-stow behavior, and a 60-second wall-clock Wokwi capture. The committed fixture contains 10 validated packets with simulated ESP32 uptime from 175 to 193 seconds (an 18-second simulated span); this is distinct from the 60-second wall-clock session. Phase 04A is complete. `AC-36` remains pending for its later Phase 11/12 bench-safety scope.
