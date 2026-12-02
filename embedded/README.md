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

## Topic Prefix Setup (Never Commit to Git)

1. Copy `embedded/include/secrets.example.h` → `embedded/include/secrets.h` (gitignored) and replace `DAR_CHAMS_TOPIC_PREFIX` with a long random string.
2. Copy root `.env.example` → `.env.local` (gitignored) with matching `NEXT_PUBLIC_WOKWI_TOPIC_PREFIX`.
3. Build firmware with PlatformIO (`pio run -d embedded`) and start Wokwi (`wokwi.toml` + `diagram.json`).
