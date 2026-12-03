# Model Card — PV AC Output Forecast (`pv-gbdt-v1`)

| Field | Value |
| --- | --- |
| Model ID | `pv-gbdt-v1` |
| Version | `1.0.0` |
| Target | `pv_ac_watts` (`W`, horizon `+1h..+24h`, issue interval `60 min`) |
| Algorithm | `scikit-learn` `GradientBoostingRegressor` (`random_state=20260703`, ONNX opset `17`) |
| Preprocessing | `pv-features-v1` (13 strictly causal features) |
| Committed Artifact | [`models/pv-forecast-v1.onnx`](../models/pv-forecast-v1.onnx) & `public/models/pv-forecast-v1.onnx` |
| ONNX SHA-256 | `5f738caf40856018f65992c93626ab21015110b9f52918265664610e517dad79` |
| Registry | [`models/registry.json`](../models/registry.json) |
| Dataset Manifest | [`models/dataset-manifest.json`](../models/dataset-manifest.json) |
| Provenance & Synthetic Share | **100% synthetic (`syntheticDataProportion = 1.0`, `provenance: "S"`, `measurementClaim: false`)** |

## 1 · Intended Use & Boundary

`pv-gbdt-v1` forecasts expected AC PV output (`W`) across 1–24 hour horizons inside browser inference (`onnxruntime-web@1.31.1`) and offline simulations for Dar Chams (`FR-FCT-01`, `FR-FCT-06`). Predictions carry forecast provenance **`F`** (`inferred / forecast`), never physical sensor provenance **`M`**.

The browser loader enforces exact SHA-256 verification against `models/registry.json` (`verifyModelDescriptorIntegrity`, `FR-FCT-06`) and falls back transparently to causal persistence or time-of-day baselines (`FR-EMS-10`) whenever the ONNX session fails, hashes mismatch, or inputs breach feature bounds (`07.4`).

## 2 · Training Data & Chronological Splits (`FR-FCT-03`, `FR-FCT-07`)

Generated deterministically by `scripts/generate-ml-datasets.mjs` (`dar-chams-ml-dataset-v1.0.0`, seed `20260701`, scenario `tunis-typical-v1`) using `@dar-chams/engine` irradiance/POA/NOCT/inverter simulation truth paired with causal forecast weather (`synthetic: true`, `measurementClaim: false`, SHA-256 `aadc7720180a45f66b2ee659e333e236d0ee36c6fab72e27c56b9ab29414566a`).

- **Training split:** `14,496` rows (through `2026-01-28T02:00:00.000Z`)
- **Validation split:** `4,824` rows (through `2026-02-05T11:00:00.000Z`)
- **Held-out test split:** `4,872` rows (`2026-02-05T12:00:00.000Z` to `2026-02-13T22:00:00.000Z`, zero shuffling)

## 3 · Features (`pv-features-v1`)

`horizon_hours`, `solar_elevation_deg`, `sin_solar_elevation`, `forecast_ghi_wm2`, `forecast_dni_wm2`, `forecast_dhi_wm2`, `forecast_temp_c`, `clear_sky_ghi_wm2`, `installed_dc_kwp`, `pv_lag0_w`, `pv_lag1h_w`, `hour_sin`, `hour_cos`.

## 4 · Evaluation & `AC-07` Skill Gate

Baselines scored first on the held-out test split:

- `persistence` MAE: `631.89 W`
- `weather_driven` MAE: `160.50 W`
- `time_of_day` MAE (strongest baseline): `106.82 W`

`pv-gbdt-v1` passed `AC-07` (`medianSkillScore = +60.80% > 0%`, `worstHorizonRegressionPct = -58.66% <= 5.0%`, Python-vs-ONNX max diff `5.21e-4`):

| Horizon | N | MAE (W) | RMSE (W) | MAPE | Baseline MAE (W) | Skill vs `time_of_day` |
| --- | --- | --- | --- | --- | --- | --- |
| `+1h` | 203 | 40.53 | 68.53 | 9.93% | 103.26 | +60.75% |
| `+6h` | 203 | 39.09 | 67.67 | 9.94% | 101.95 | +61.66% |
| `+12h` | 203 | 42.12 | 71.13 | 10.14% | 108.43 | +61.15% |
| `+18h` | 203 | 44.97 | 73.17 | 10.14% | 112.08 | +59.88% |
| `+24h` | 203 | 43.36 | 72.06 | 10.25% | 104.90 | +58.66% |

*(Full 24-horizon breakdown committed in [`models/registry.json`](../models/registry.json).)*

## 5 · Known Limits

- Trained `100%` on synthetic Tunis winter/early-spring scenario simulations; does not capture uncalibrated physical sensor drift or snow/hardware faults without re-benchmarking.
- Model monitoring (`createModelHealthMonitor`) never retrains weights on inference or test splits.
