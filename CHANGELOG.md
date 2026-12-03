# Changelog

All notable changes to Dar Chams are recorded here. DEC-040 adopted the identity; DEC-041 aligns the repository and current code identifiers.

The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). A version number is a phase gate:
`0.<phase>` is tagged after a phase is accepted ([conventions](docs/conventions.md) §2), so `0.0.0`
is phase 00, `0.1.0` is phase 01 and `v1.0.0` is the phase-16 release. Pre-1.0, the minor number
names the phase and the patch number is reserved for a fix between phases.

## [Unreleased]

Phase 00.8 register reconciliation, AC-06 fixed-tilt sign-off, signed checklist v1.6.0 (`AC-01`–`AC-06`, `AC-09`, `AC-10`, `AC-12`, `AC-21`–`AC-25` Met), Phase 03 v2.3 tracking, Phase 04 (04.1–04.5), Phase 04A (04A.1–04A.4), Phase 05/06 engine verification, and Phase 07 live weather/ML/diagnostics implementation are recorded. The owner reports manual Phase 05/06 verification on 2026-12-03. `AC-07`, `AC-08`, `AC-11`, `AC-26` timeline UI, and app/twin wiring remain open; Phase `08` is next.

### Added

- Phase 07.1–07.5 (live weather cache, causal forecasting baselines, ONNX ML models, drift monitoring & fault diagnostics): added browser `IndexedDbWeatherCache` and `loadBrowserOpenMeteoWeather` in `src/lib/weather/indexeddb-weather-cache.ts` (graceful HTTP `429` rate-limit / offline fallback to cached `X` snapshots or deterministic synthetic `S` frames); added `packages/engine/src/forecast/` (`types.ts`, `features.ts`, `baselines.ts`, `metrics.ts`, `health.ts`, `forecast.test.ts`) for distinct `PvForecastSeries` / `LoadForecastSeries` targets (`FR-FCT-01`), strictly causal `persistence` / `time_of_day` / `weather_driven` baselines (`FR-FCT-02`, `FR-FCT-03`), `FR-FCT-05` conditional MAPE (`n/a` below 10% non-zero series mean), `AC-07` retention gating, and read-only drift/bounds/stale health monitoring (`07.4`); added chronological synthetic dataset generator `scripts/generate-ml-datasets.mjs` (`24,192` rows, `100%` synthetic `measurementClaim: false`) and Python trainer `ml/train_models.py` exporting SHA-256 verified ONNX artifacts `models/pv-forecast-v1.onnx` (`+60.80%` median skill vs `time_of_day`) and `models/load-forecast-v1.onnx` (`+47.47%` median skill) plus [`docs/model-card-pv.md`](docs/model-card-pv.md) and [`docs/model-card-load.md`](docs/model-card-load.md); added pinned browser inference via `onnxruntime-web@1.31.1` (`src/lib/forecast/onnx-runner.ts`, `scripts/sync-onnxruntime-assets.mjs`); added `packages/engine/src/diagnostics/` (`fault-attribution.ts`, `anomaly-detector.ts`, `diagnostics.test.ts`) for exact `kWh` loss attribution (`tunis-dust-v1.json`, shading, thermal, clipping, stow) and observable `AC-08` fault-injection metrics, surfaced interactively on `/forecasts` and `/analytics`.

- Phase 05.1–05.5 & 06.1–06.5 engine work: added the household domain, seeded loads, 12,000 randomized AC-23 transition attempts, deterministic baseline, 220-scenario scheduler feasibility suite, explanation records, HIL tier command construction, and 12 paired comparisons. AC-09, AC-10, AC-12, and AC-23–AC-25 are recorded Met in checklist v1.6.0; the owner reports manual Wokwi/application verification on 2026-12-03. The oracle's 250,000-node default proves optimality over generated schedule candidates only, not the complete feasible dispatch domain, so AC-11 remains Pending. App/twin wiring and AC-26 timeline inspection also remain open. The paired manifest uses a non-cryptographic 64-bit FNV-1a fingerprint.

- Phase 04A.1–04A.4 (rough vertical slice): added headless 24h coordinator `runVerticalSlice24h`, strict `parseWokwiTelemetryPayload` / `parseWokwiReplayJsonl`, and `buildWokwiDownlinkCommand` in `packages/engine/src/simulation/vertical-slice.ts`; wired rough Overview vertical slice (`src/components/vertical-slice-overview.tsx`, `src/app/page.tsx`) with Play/Pause/Scrub/Speed controls, explicit disconnected/error/stale telemetry handling, Recharts expected-vs-actual & 03.5 loss-breakdown chart (`src/components/loss-breakdown-chart.tsx`), and React Three Fiber + Drei cutaway house twin with 2D cutaway `<svg>` fallback (`src/components/rough-house-twin.tsx`) bound directly to engine tracker tilt/azimuth and SunCalc lighting; added PlatformIO + Wokwi ESP32 rig (`embedded/platformio.ini`, `embedded/wokwi.toml`, `embedded/diagram.json`, `embedded/src/main.cpp`, gitignored `embedded/include/secrets.h`, and `.env.example` aligned to `tunis-tracking-v1` with `mqtt.setBufferSize(1024)` and valid `board-esp32-devkit-v1` pin names) strictly within `<= 5V` low-voltage (`CON-15`) and default-off/stow boot (`FR-EMB-08`); added validated/redacted browser MQTT-over-WSS bridge (`src/lib/hil/mqtt-bridge.ts`), `scripts/capture-wokwi-fixture.mjs`, and replay provenance validation (`src/lib/hil/replay-provenance.ts`) for `fixtures/wokwi-04a-60s.jsonl` + `fixtures/wokwi-04a-60s.meta.json`. The owner confirmed the interactive sensor-to-UI / opt-in actuator loop and the 60-second wall-clock capture; the fixture contains 10 valid frames over 18 seconds of simulated uptime. `vertical-slice.test.ts` and `mqtt-bridge.test.ts` cover the offline logic and replay.

- Phase 04.2–04.5 (storage, inverter & grid engine models): added `calculateBatteryStep`, `createBatteryModel`, `resolveExclusiveBatteryPowers`, and `assertExclusiveBatteryDispatch` in `packages/engine/src/battery/model.ts` (SOC `%`, stored/usable `kWh`/`Wh`, square-root round-trip efficiency, power/SOC clamping, and `FR-BAT-03` charge/discharge mutual exclusion at model and dispatch boundaries); aligned `resolveBatterySpec` (`effectiveMaxSoc`, `effectiveMaxStoredEnergy`), `checkBatteryConfiguration`, and `calculateBatteryStep` so explicit `battery.usable_capacity_kwh` bounds `initial_soc`, `policies.*.reserve_soc`, and runtime stored/discharge capacity; added `calculateGridExchange`, `createGridModel`, `initialGridStatus`, `resolveGridStatus`, `transitionGridOutageEvent`, `parseOutageWindows`, and `evaluateTariffCosts` in `packages/engine/src/grid/model.ts` (import/export clamping, islanded outage isolation with deterministic `grid-outage`/`grid-return` transitions from pre-step baseline, and `FR-GRD-03` disabled `null` cost output whenever `tariff.verified` is `false`); added `checkGridConfiguration` in `packages/engine/src/config/invariants.ts`; added integrated `settleMicrogridStep` in `packages/engine/src/storage/microgrid.ts` closing the 10-term ledger across PV clipping, curtailment, standby, conversion, and battery losses; and added regression/invariant suites in `battery/model.test.ts`, `grid/model.test.ts`, `battery/spec.test.ts`, `config/scenario.test.ts`, and `storage/storage.test.ts` including 7-day multi-day cycling and the 50 seeds × 10,000 steps `AC-03`/`FR-BAT-04` zero-violation verification.

- Phase 02 & 03 acceptance evidence additions (`AC-01`, `AC-02`, `AC-04`, `AC-05`, `AC-22`) and Phase 00–03 crosswalk reconciliation: added `balanceDay` / `DAILY_BALANCE_TOLERANCE_WH` (`±0.1 Wh` / `1e-4 kWh`) in `balance.ts` and `scripts/check-balance.mjs`, added `packages/engine/src/simulation/replay.test.ts` (3 runs × 4 committed scenarios with ordered events and manifests), added compile-time `@ts-expect-error` and runtime `SchedulerObservation` isolation guards in `interfaces.test.ts`, strengthened `AC-05` elevation tolerance and `AC-22` corrupt-cache + `AC-01` balance closure assertions in `solar.test.ts` and `weather.test.ts`, clarified the `03.3` headless Open-Meteo adapter vs. `07.1` live browser wiring in `docs/roadmap-adoption.md` and `docs/weather-validation.md`, and reconciled stale counts in `README.md` and `docs/00-scope-brief.md`.
- Task 04.1 (battery parameters): added optional `battery.usable_capacity_kwh` to `scenarios/scenario.schema.json` and `Battery`, enforced full battery/policy relational invariants in `checkBatteryConfiguration` (`usable_capacity_kwh` vs nominal/window, `policies.*.reserve_soc` within `[min_soc, max_soc]`, degradation fade bounds), exported `resolveBatterySpec` and `BATTERY_CHEMISTRY_LABELS` from `@dar-chams/engine`, registered `MET-98`–`MET-101` in `docs/metric-register.json`, and surfaced the active battery spec with provenance badges on `/scenarios`.

- Task 00.8 (DEC-054, DEC-055): reconciled `docs/decision-log.md`, `docs/requirements.md`, `docs/00-scope-brief.md`, `docs/metric-register.json`, and `docs/acceptance-checklist.md` (renewed digest) for Roadmap v2.3 single-axis tracking (`FR-PV-09` promoted to Must), low-voltage HIL actuation (`FR-EMB-07`, `FR-EMB-08`, `CON-15`, `AC-36`), and `AC-06` fixed-tilt PVGIS closure (`4.9919%` <= `15%`).
- Phase 03 v2.3 tracking & loss breakdown (`03.1`, `03.4`, `03.5`, `03.7`, `03.8`, `02.6` tracker events): extended `pv.tracker` schema/invariants for `fixed`, `single_axis_roof`, and `dual_axis_ground` modes, implemented `resolveTrackerOrientation` (mechanical limits, deadband, night/wind stow, actuator draw), added `estimateClearSkyIrradiance` and `calculatePvSystemStep` expected-vs-actual loss attribution, added `scenarios/tunis-tracking-v1.json`, and recorded `EXP-002` in [`docs/tracking-validation.md`](docs/tracking-validation.md) and [`docs/experiment-log.md`](docs/experiment-log.md).
- Task 03.8 (DEC-053): reserve tracker behavior as a Should item, keep fixed tilt as v1 default,
  and disable tracker-only metrics until AC-06 is accepted. No tracker physics was added.
- Ran the 12-day PVGIS fixed-tilt comparison: mean absolute daily bias 4.9919% (≤15%); AC-06
  checklist sign-off remains pending review. Evidence and replay command are in
  [`docs/pvgis-ac-06-validation.md`](docs/pvgis-ac-06-validation.md).
- Added [`docs/tracker-reservation.md`](docs/tracker-reservation.md) to record the deferred scope,
  current implementation boundary and fixed-tilt yield-validation exit criteria.

- Task 03.7 (DEC-052): repeatable paired experiment for scenario-owned soiling and site-local shading controls. It reports per-step and aggregate DC/AC energy with source/config hashes and no hidden random penalties.
- Added experiment assumptions and evidence in [`docs/shading-soiling-validation.md`](docs/shading-soiling-validation.md); the runner writes ignored output to `runs/exp-001/summary.json`.
- Task 03.6 PV and inverter models (DEC-051): compose POA, temperature, system derate, soiling,
  mismatch, local shading and availability into DC W/Wh; model AC efficiency, rated output,
  clipping, conversion loss and standby separately.
- Added DC-side `clippingLoss` to the energy ledger so inverter-limited energy is conserved and
  attributed separately from conversion inefficiency.
- Model equations, limits and evidence in [`docs/pv-output-validation.md`](docs/pv-output-validation.md).

- Task 03.5 panel-temperature estimate and power derating (DEC-050): configured linear NOCT model,
  coefficient-based derate at 25 °C reference, explicit system derate input and class-S labels.
- Model equations, guards, tests and limits in [`docs/panel-temperature-validation.md`](docs/panel-temperature-validation.md).

- Task 03.4 plane-of-array irradiance (DEC-049): named isotropic-sky transposition with explicit
  beam, sky-diffuse and ground-reflected components, incidence-angle handling, overrideable albedo
  assumption, and approximation/class-S labels.
- Formula, assumptions and test coverage in [`docs/irradiance-validation.md`](docs/irradiance-validation.md).

- Task 03.3 weather adapter (DEC-048): optional Open-Meteo forecast input, strict full-series
  validation, fixed-step alignment, injected complete-snapshot cache, deterministic synthetic
  fallback and a visible failure record. External data carry `X`; synthetic weather carries `S`.
- Weather adapter evidence and limitations in [`docs/weather-validation.md`](docs/weather-validation.md).

- Dar Chams product identity (DEC-040): the name and Arabic form, doorway-and-sun mark, audited
  day/night colour tokens, self-hosted type and the identity charter.
- Repository and code identity (DEC-041): GitHub links, npm package names, engine identity, settings
  key, schema URL and current roadmap filenames now use Dar Chams identifiers.
- The supplied Dar Chams charter and roadmap, plus an adoption crosswalk that routes new model
  detail through the existing acceptance gates without treating proposals as completed work.
- Engine time base (DEC-037): timestamps stored as epoch instants and rendered in the site's IANA
  zone, site-day boundaries that keep daylight-saving days at their real 23–25 hours, a configurable
  whole-minute step grid of 5, 15, 30 or 60 minutes, and power and energy kept in W and Wh with
  kW and kWh as display conversions.
- `scripts/check-time.mjs`, the tenth register check, proving the step count for Tunis, both Paris
  transitions and both Lord Howe half-hour transitions, and rejecting five broken cases.
- Canonical units (DEC-038): branded W, Wh, kW, kWh, °C and SOC quantities, with `addWatts` and
  `addWattHours` accepting one unit only, so a power-plus-energy expression cannot compile.
- `scripts/check-units.mjs`, the eleventh register check, crossing every shipped kW and kWh boundary,
  holding all eighteen SOC fields to `[0, 1]`, refusing nine wrong-scale values, and compiling a
  fixture whose eight mixed-unit calculations must each fail with a named diagnostic.
- The schema audit refuses a `_percent` field, a SOC bound outside 0–1 and a temperature bound below
  absolute zero.
- Energy ledger (DEC-039): nine non-negative watt-hour magnitudes per step — PV, grid import and
  battery discharge as supply; load, battery charge, grid export, conversion loss, battery loss and
  standby loss as demand — with the direction in the name, a signed residual bounded at ±1e-6 Wh,
  and `assertBalanced` naming the step that fails.
- `scripts/check-balance.mjs`, the twelfth register check, settling 1224 steps across the three
  shipped scenarios, one Tunis day at all four timesteps and both Paris daylight-saving days, and
  refusing ten broken ledgers; the largest residual observed is 2.27e-13 Wh.
- Task 02.4 component ports (DEC-042): typed inputs and outputs for weather, PV, inverter, battery,
  appliance, grid, scheduler and simulation clock. The scheduler sees an explicit domain observation.
- A headless engine contract test that imports the public engine entry in Node without browser globals
  and compiles inert implementations for all eight component ports.
- Task 02.5 deterministic simulation clock (DEC-043): start, pause, resume, reset, explicit fixed-step
  advancement, validated 1×–1000× playback rates and a resettable SplitMix64 stream seeded from the
  scenario. Playback rate does not affect the step sequence or random draws.
- Six clock tests cover lifecycle rules, completion, speed validation, a frozen PRNG vector, reset and
  byte-for-byte identical replay at 1×, 60× and maximum speed.
- Task 02.6 deterministic event journal (DEC-044): typed appliance, SOC, grid, forecast, inverter and
  optimization transitions carry absolute timestamps, source, stable entity IDs, previous/next state
  and validated payloads. Event IDs derive from scenario, seed and append sequence; journal ordering
  and immutable records make event replay reproducible.
- Eight event-journal tests cover every roadmap event family, deterministic replay, immutable records,
  transition validation, chronological ordering, SOC crossings, forecast horizons and inverter limits.
- Task 02.7 numerical guards (DEC-045): interval energy and energy quantities reject negative
  magnitudes, non-finite values and overflow; calculated SOC can be clamped only to a validated
  battery window, while invalid external SOC remains rejected. Property tests cover wide numerical
  ranges and boundary conditions.
- Task 03.1 PV geometry (DEC-046): scenarios document the full site and fixed-array geometry, total
  array nameplate DC capacity at STC, module count, tilt and true-north azimuth conventions. Optional
  daily site-local shading profiles carry per-window loss fractions and reject empty or overlapping
  periods. Tracking is a discriminated opt-in;
  disabled trackers must have zero axes, and enabled trackers must declare one or two.

- Task 03.2 solar geometry (DEC-047): SunCalc 2.1.4 provides apparent elevation/azimuth and
  site-local sunrise, solar noon and sunset. DST days use exact IANA-zone boundaries, and polar
  day/night have explicit states. Three independent reference fixtures and edge-case evidence are
  recorded in [`docs/solar-validation.md`](docs/solar-validation.md).

### Changed

- `npm run check` retains its twelve register checks, and the suite runs 90 tests.
- Scenario validation refuses a site timezone the runtime does not know and a start offset that
  contradicts the zone at that instant.

## [0.1.0] — 2026-11-16

Phase 01 — toolchain and scaffold.

### Added

- MIT licence, editor settings, a committed ignore policy and the branch and commit conventions
  (DEC-029, DEC-030).
- Node 26.13.1 and npm 11.20.0 pinned with `engine-strict`, exact dependency versions, a committed
  lockfile and a recorded browser and hardware baseline (DEC-031, DEC-036).
- Next.js 16 shell: six routes, a static export, strict TypeScript, ESLint, Prettier and the
  `@dar-chams/engine` workspace boundary (DEC-032).
- Four configuration layers with an Ajv-validated scenario contract, relational invariants and a unit
  audit that stops an invalid boot scenario with a field, a value and a fix (DEC-033).
- Six quality gates, 22 Vitest and fast-check tests, an aggregate `verify` that ends in the
  production build, and a CI workflow on Linux and Windows that is itself machine-checked (DEC-034).
- Documentation system: decision-record conventions, six module READMEs, API notes, a generated data
  dictionary, an experiment log and this changelog, all held by a ninth check (DEC-035).

### Changed

- `npm run check` now runs nine register checks; `npm run verify` runs them before the four code
  gates and the production build.

### Fixed

- CI failed at `npm ci` on both runners because Node 26.2.0 bundles npm 11.13.0 and `engine-strict`
  refuses it; the pin moved to the Lithium LTS patch 26.13.1 with npm 11.20.0 before the phase tag
  (DEC-036).

## [0.0.0] — 2026-11-15

Phase 00 — project definition.

### Added

- Scope brief, requirements register, decision log, simulation-truth contract and signed acceptance
  checklist.
- Three validated scenarios and the JSON Schema they share, with a dependency-free validator.

[Unreleased]: https://github.com/Shawarma-Frikz/Dar-Chams/compare/v0.1...HEAD
[0.1.0]: https://github.com/Shawarma-Frikz/Dar-Chams/releases/tag/v0.1
[0.0.0]: https://github.com/Shawarma-Frikz/Dar-Chams/releases/tag/v0.0
