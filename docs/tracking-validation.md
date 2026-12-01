# Active solar tracking and loss-breakdown validation

| Field | Value |
| --- | --- |
| Version | 1.1.0 |
| Date | 2026-12-01 |
| Phase | v2.3 `03.7`–`03.8` (`FR-PV-09`, `MVP-01`); follows older `03.8` fixed-tilt `AC-06` closure |
| Decision | DEC-054 |
| Reproduce | `node scripts/run-tracking-validation.mjs` |
| Related | [Acceptance checklist](acceptance-checklist.md) AC-06 · [PVGIS AC-06 report](pvgis-ac-06-validation.md) · [Experiment log](experiment-log.md) EXP-002 |

## 1 · Implemented tracker model

`resolveTrackerOrientation` in [`packages/engine/src/solar/tracker.ts`](../packages/engine/src/solar/tracker.ts) supports three explicit mounting modes:

1. `fixed` — holds `pv.tilt_deg` and `pv.azimuth_deg` with `0 W` actuator consumption.
2. `single_axis_roof` — v1 default tracker (`axes: 1`). Keeps fixed roof `pv.azimuth_deg` and computes the closed-form optimal tilt `atan(tan(zenith) * cos(sunAzimuth - arrayAzimuth))` clamped to `[min_tilt_deg, max_tilt_deg]`.
3. `dual_axis_ground` — optional ground-mount tracker (`axes: 2`). Tracks both `90 - elevation_deg` and `sunAzimuth`, clamped to configured tilt and azimuth limits.

Mechanical safeguards and ledger accounting:

- **Deadband hold (`deadband_deg`):** when tracking during daylight and the largest angular change is strictly below `deadband_deg`, the array holds position and draws `idle_power_w` only.
- **Night and high-wind stow:** when `sun.elevation_deg <= 0` (`night`) or `windSpeedMps >= stow_wind_mps` (`high_wind`), the array moves to `stow_tilt_deg` at nominal azimuth.
- **Actuator energy (`MET-25`):** active slew steps charge `actuator_power_w` over the step interval; holding/stowed steps charge `idle_power_w`. Both feed `auxiliaryEnergy` alongside inverter `standbyLoss` in `calculatePvSystemStep` and settle inside the ten-term step ledger.

## 2 · Expected clear-sky baseline & loss breakdown

`calculatePvSystemStep` in [`packages/engine/src/solar/pv-output.ts`](../packages/engine/src/solar/pv-output.ts) drives dynamic `calculatePlaneOfArrayIrradiance` with the resolved tracker angle and emits:

- `expectedClearSkyAcEnergy` from `estimateClearSkyIrradiance` (simplified Haurwitz GHI / Meinel air-mass DNI, class `S`).
- Sequential non-negative loss attribution (`cloudLoss`, `temperatureLoss` / `temperatureGain`, `soilingLoss`, `shadingLoss`, `systemLoss`, `clippingLoss`, `conversionLoss`, `standbyLoss`, `actuatorLoss`) ready for Phase `04A` charting.

## 3 · Paired fixed vs. single-axis comparison (`EXP-002`)

Comparing [`tunis-typical-v1.json`](../scenarios/tunis-typical-v1.json) (`30°` fixed south) against [`tunis-tracking-v1.json`](../scenarios/tunis-tracking-v1.json) (`single_axis_roof`, `5°–60°` tilt, `2°` deadband, `10°` stow, `15 W` active / `1 W` idle actuator) over 24-hour 15-minute runs:

| Case | Fixed net AC (kWh) | Tracking net AC (kWh) | Actuator (Wh) | Net gain (`MET-26`) |
| --- | ---: | ---: | ---: | ---: |
| Clear winter solstice (`2026-12-21`) | 12.481 | 14.366 | 34.50 | +15.10% |
| Clear summer solstice (`2026-06-21`) | 19.839 | 21.788 | 55.50 | +9.83% |
| Cloudy summer (`45%` irradiance) | 9.454 | 10.374 | 55.50 | +9.73% |
| Hot summer (`42 °C` ambient) | 18.765 | 20.601 | 55.50 | +9.79% |
| Dusty + shaded (`12%` soil, `40%` 14:00–16:00 shade) | 16.289 | 17.937 | 55.50 | +10.12% |

All five cases demonstrate positive net AC yield after subtracting actuator energy. These results remain simulation-based (`S`/`D`) comparisons; field validation on real hardware is outside v1.
