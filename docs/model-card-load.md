# Model Card — Household Load Forecast (`load-gbdt-v1`)

| Field | Value |
| --- | --- |
| Model ID | `load-gbdt-v1` |
| Version | `1.0.0` |
| Target | `load_watts` (`W`, horizon `+1h..+24h`, issue interval `60 min`) |
| Algorithm | `scikit-learn` `GradientBoostingRegressor` (`random_state=20260703`, ONNX opset `17`) |
| Preprocessing | `load-features-v1` (10 strictly causal features) |
| Committed Artifact | [`models/load-forecast-v1.onnx`](../models/load-forecast-v1.onnx) & `public/models/load-forecast-v1.onnx` |
| ONNX SHA-256 | `76975eaf3dde2cf91561eccc2d6a7b717cc5b6cfb90eabd3a0731a631a13b7d5` |
| Registry | [`models/registry.json`](../models/registry.json) |
| Dataset Manifest | [`models/dataset-manifest.json`](../models/dataset-manifest.json) |
| Provenance & Synthetic Share | **100% synthetic (`syntheticDataProportion = 1.0`, `provenance: "S"`, `measurementClaim: false`)** |

## 1 · Intended Use & Boundary

`load-gbdt-v1` predicts 1–24 hour household electrical load (`W`) inside Dar Chams browser inference (`onnxruntime-web@1.31.1`) as a separate forecast target from PV output (`FR-FCT-01`). Outputs carry forecast provenance **`F`** (`measurementClaim: false`).

## 2 · Training Data & Chronological Splits (`FR-FCT-03`, `FR-FCT-07`)

Generated deterministically by `scripts/generate-ml-datasets.mjs` (`dar-chams-ml-dataset-v1.0.0`, seed `20260701`, scenario `tunis-typical-v1`) using `@dar-chams/engine` `simulateHouseholdLoadTrace` plus deterministic weekend occupancy and ambient-temperature thermal cooling increments, zero cross-time shuffling (`datasetSha256 = aadc7720180a45f66b2ee659e333e236d0ee36c6fab72e27c56b9ab29414566a`).

- **Training split:** `14,496` rows (through `2026-01-28T02:00:00.000Z`)
- **Validation split:** `4,824` rows (through `2026-02-05T11:00:00.000Z`)
- **Held-out test split:** `4,872` rows (`2026-02-05T12:00:00.000Z` to `2026-02-13T22:00:00.000Z`)

## 3 · Features (`load-features-v1`)

`horizon_hours`, `hour_sin`, `hour_cos`, `is_weekend`, `forecast_temp_c`, `load_lag0_w`, `load_lag1h_w`, `load_lag24h_w`, `load_same_hour_hist_mean_w`, `daily_mean_load_w`.

## 4 · Evaluation & `AC-07` Skill Gate

Baselines scored first on the held-out test split:

- `persistence` MAE: `563.21 W`
- `time_of_day` MAE: `77.59 W`
- `weather_driven` MAE: `77.59 W`

`load-gbdt-v1` passed `AC-07` (`medianSkillScore = +47.47% > 0%`, `worstHorizonRegressionPct = -45.18% <= 5.0%`, Python-vs-ONNX max diff `6.25e-4`):

| Horizon | N | MAE (W) | RMSE (W) | MAPE | Baseline MAE (W) | Skill vs `time_of_day` |
| --- | --- | --- | --- | --- | --- | --- |
| `+1h` | 203 | 39.90 | 111.01 | 25.43% | 75.64 | +47.26% |
| `+6h` | 203 | 39.94 | 111.04 | 25.91% | 74.43 | +46.34% |
| `+12h` | 203 | 40.25 | 111.24 | 28.21% | 75.94 | +46.99% |
| `+18h` | 203 | 39.70 | 111.05 | 27.19% | 80.37 | +50.60% |
| `+24h` | 203 | 39.34 | 110.83 | 25.56% | 82.65 | +52.41% |

*(Full 24-horizon breakdown committed in [`models/registry.json`](../models/registry.json).)*

## 5 · Known Limits

- Trained `100%` on synthetic household preset trajectories (`measurementClaim: false`); real household behavioral shifts require new offline training splits outside inference monitoring (`07.4`).
