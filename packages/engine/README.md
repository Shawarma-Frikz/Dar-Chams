# `@dar-chams/engine` — the simulation boundary

| Field | Value |
| --- | --- |
| Version | 0.1.0 |
| Phase | 01–07: component ports, deterministic clock/events, numerical guards, PV/weather geometry, active single-axis/dual-axis tracking, irradiance, panel thermal derating, DC/AC output, expected-vs-actual loss breakdown, tracking/shading validation, battery spec/step model with mutual exclusion, grid exchange/outage/tariff model, AC-03 storage validation, Phase 04A 24h vertical-slice + HIL replay coordinator, Phase 05 household/room/appliance state machine & load trace, Phase 06 baseline/scheduler/oracle EMS & paired comparison runner, and Phase 07 forecasting baselines/preprocessing/health monitor & clear-sky fault attribution/anomaly detector |
| Boundary | No React, Next.js, Three.js, DOM or browser API may be imported (DEC-002) |
| Checked by | `npm run test`, `node scripts/check-config.mjs`, `node scripts/check-time.mjs`, `node scripts/check-units.mjs`, `node scripts/check-balance.mjs` |
| API | [`docs/api.md`](../../docs/api.md) §1 |
| Decisions | DEC-002, DEC-003, DEC-004, DEC-005, DEC-006, DEC-007, DEC-008, DEC-012, DEC-021, DEC-033, DEC-037, DEC-038, DEC-039, DEC-042, DEC-043, DEC-044, DEC-045, DEC-046, DEC-047, DEC-048, DEC-049, DEC-050, DEC-051, DEC-052, DEC-054 |

## Purpose

The engine is the single description of what the installation does. It runs headlessly in Node for
tests and batch experiments and in the browser for the live view, and it owns the scenario contract
so that the application, the CI validator and the test suite cannot disagree about what a valid
scenario is. Phase 01 built the boundary the physics runs behind — the types, the Ajv validator, the
relational invariants, the unit audit and the issue model. Phase 02.1 adds the axis: absolute
instants, the site timezone's calendar-day boundaries and a uniform step grid. Phase 02.2 adds the
canonical units: branded watts, watt-hours, degrees Celsius and state of charge, with every scale
change behind a named conversion. Phase 02.3 adds the energy ledger: the ledger magnitudes every step
must satisfy, with the direction in the term name and an absolute tolerance on the residual. Phase
02.4 adds pure, typed ports for weather, PV, inverter, battery, appliance, grid, scheduler and clock;
these specify the dependency boundary without claiming a physical model exists. The scheduler sees
only an explicit observation, never a UI store or the full scenario. Task 02.5 implements the
fixed-step clock lifecycle and a versioned SplitMix64 stream seeded by the scenario; speed changes
playback pacing only and replay resets both the step cursor and random stream. It is not a UI or
persistence layer. Task 02.6 adds typed events for the roadmap transition families and an append-only
journal whose stable IDs derive from scenario, seed and deterministic append order.
Task 02.7 makes energy quantities non-negative and finite, rejects negative interval energy and
overflow, and provides an explicitly named SOC clamp for calculated battery state using validated
minimum and maximum SOC bounds. Raw external SOC continues to fail closed.
Task 03.1 makes site and array geometry scenario-owned and unambiguous, makes shading profiles
optional, and enforces fixed-by-default tracking in both the schema and TypeScript union.

Task 03.2 adds SunCalc-backed apparent solar elevation and true-north azimuth at an instant, plus
sunrise, solar noon and sunset for an IANA-zone site date. Event instants follow the real site-day
boundaries across DST; polar day and night are explicit. Task 03.4 consumes that position for its
plane-of-array transposition model.

Task 03.3 implements an optional Open-Meteo forecast adapter for temperature, irradiance and wind.
It validates complete UTC hourly responses and maps them onto the fixed-step grid. A caller-owned
cache stores complete provider snapshots; an unavailable provider uses the matching snapshot and
then repeatable seed-based synthetic weather. Provider failures return a typed, visible fallback
record. The engine imports no storage API and still produces a complete offline weather series.
Cache persistence is supplied by the application; this engine package includes a memory cache for
headless use and tests. Validation details and limits are in [`docs/weather-validation.md`](../../docs/weather-validation.md).

Task 03.4 adds `isotropic-sky-transposition-v1`. It combines beam incidence, isotropic sky diffuse
and ground-reflected irradiance using the configured panel orientation and SunCalc position. Albedo
defaults to the documented candidate assumption 0.2 and can be overridden. The output labels its
approximation and class-S modeled provenance. This calculates POA irradiance; applying losses to
PV electrical output is a later task. See [`docs/irradiance-validation.md`](../../docs/irradiance-validation.md).

Task 03.5 implements `noct-linear-v1` for modeled cell temperature and
`linear-power-temperature-coefficient-v1` for the 25 °C-relative power factor. The caller supplies
the coefficient from PV configuration and an explicit system derate; the result keeps those
factors separate and labels both estimates class S. The thermal model omits mounting and wind
corrections because the current scenario has no module-height wind or mounting inputs. Validation
and limits are in [`docs/panel-temperature-validation.md`](../../docs/panel-temperature-validation.md).

Task 03.6 composes plane-of-array irradiance, the temperature model and explicit system derate
with configured soiling, mismatch, local shading and availability into interval DC output. The
inverter model applies efficiency and the AC rating, and reports clipping, conversion and standby
energy separately. Equations and limits are in
[`docs/pv-output-validation.md`](../../docs/pv-output-validation.md).

Task 03.7 keeps soiling and shading in scenario fields and adds a repeatable fixed-input experiment.
It hashes the source and both PV configurations, checks only the declared controls differ, then
writes per-step factors and energy results to ignored `runs/exp-001/summary.json`. No random penalty
is introduced; the runner and validation contract are documented in
[`docs/shading-soiling-validation.md`](../../docs/shading-soiling-validation.md).

Task 03.7 (v2.3) adds `resolveTrackerOrientation` for `fixed`, `single_axis_roof` and `dual_axis_ground` arrays with tilt/azimuth limits, deadband hold, night/high-wind stow and actuator energy, and `calculatePvSystemStep` wires dynamic orientation into POA transposition and emits expected clear-sky baselines alongside attributed loss terms. Validation across clear, cloudy, hot and dusty/shaded days is recorded in [`docs/tracking-validation.md`](../../docs/tracking-validation.md).

Task 04.1 adds `resolveBatterySpec` and `BATTERY_CHEMISTRY_LABELS`, validating nominal/usable capacity, SOC window, `effectiveMaxSoc` upper bound when explicit `usable_capacity_kwh` is configured, initial/reserve SOC consistency, charge/discharge power limits, round-trip efficiency and the optional degradation proxy (explicitly marked as an approximation and never remaining-useful-life).

Tasks 04.2–04.5 implement the energy-bucket battery step update (`calculateBatteryStep`, `createBatteryModel`, `resolveExclusiveBatteryPowers`, `assertExclusiveBatteryDispatch`), grid exchange/outage/tariff settlement (`calculateGridExchange`, `createGridModel`, `initialGridStatus`, `resolveGridStatus`, `transitionGridOutageEvent`, `evaluateTariffCosts`) and integrated storage/microgrid step closure (`settleMicrogridStep`). Simultaneous charge/discharge and simultaneous import/export are prohibited at both model and dispatch boundaries, outage windows emit deterministic `grid-outage` / `grid-return` transitions with zero exchange, unverified tariffs keep economic metrics disabled (`null`), and every step closes the 10-term ledger including rated AC clipping, curtailed surplus, standby and battery losses across 50 seeds × 10,000 randomized steps (`AC-03`).

Tasks 04A.1 and 04A.4 add `runVerticalSlice24h`, `parseWokwiTelemetryPayload`, `parseWokwiReplayJsonl`, and `buildWokwiDownlinkCommand` in `src/simulation/vertical-slice.ts`, providing a pure browser/Node 24h coordinator (PV + tracker + 03.5 loss breakdown + battery kWh/SOC + 3-tier dummy load) plus offline JSONL replay parsing and strictly bounded `<= 5V` Wokwi commands (`CON-15`, `FR-EMB-06`, `FR-EMB-08`).

Phase 05 (`05.1–05.5`) adds `src/household/*` inside `@dar-chams/engine`: `buildHouseTwinBinding` (`FR-LOD-01` 1-to-1 engine/3D room and appliance mapping + occupancy schedules), `CORE_APPLIANCE_CATALOGUE` and `createHouseholdPreset` (`economical`, `typical`, `high-consumption`, `high-flexibility`), `deriveApplianceCycleSpec` (`FR-LOD-02`), `simulateHouseholdLoadTrace` (deterministic seeded load curves with exact component sums, `FR-LOD-04`), strict appliance state machines enforcing non-interruptible cycles and `minOnSteps`/`minOffSteps` hold windows (`AC-23` tested across 12,000 randomized transition attempts with multi-appliance `Wh` reconciliation), Tier 1–3 priority projection (`FR-LOD-05`), and validated user mutation controls (`applyUserHouseholdAction` blocking non-controllable schedule edits, `FR-LOD-06`).

Phase 06 (`06.1–06.5`) adds `src/ems/*` inside `@dar-chams/engine` while preserving `AC-04` observation isolation: `BASELINE_DECISION_TABLE`, `evaluateBaselineStep`, and `buildHilTierCommandFromBaseline` (`FR-EMS-01`..`07`, `AC-24` priority shedding with hysteresis, `shedEvents`, explicit unmet-critical-demand accounting, and `<= 5V` HIL Tier 1–3 command output), `createDecisionExplanation` / `validateDecisionExplanations` (`AC-26`), `planHorizonSchedule` (`AC-25` feasible horizon optimization across 220 randomized scenarios, keeping cycles inside local-time deadlines, plus `AC-12` automatic baseline fallback), and `solvePerfectForesightOracle` (`branch-and-bound-joint-horizon-v1` over realized weather, PV and load trajectories with explicit `proven_optimal` / `budget_bounded` / `infeasible` reporting and a 250,000-node default search budget). The solver proves optimality over its generated candidate set, not the complete feasible dispatch domain, so AC-11 remains Pending. `runPairedPolicyComparison` (`AC-09`, `AC-10`, `AC-11`) settles policy runs through the 10-term ledger, accepts distinct optional `forecastWeatherFrames` while the oracle sees realized trajectories, and fingerprints the scenario, realized/forecast weather, load trace and horizon using a deterministic non-cryptographic 64-bit FNV-1a checksum (`computeComparisonInputManifestHash`, not cryptographic tamper-proofing).

The owner reports completing manual Phase 05/06 verification in Wokwi and the application/engine paths on 2026-12-03. Checklist v1.6.0 records AC-09, AC-10, AC-12, and AC-23–AC-25 as Met. AC-11 remains Pending because the oracle does not prove a global upper bound; AC-26 remains Pending until the Phase 09 timeline UI consumes and displays the explanation records. Household controls/twin binding and EMS/HIL outputs are engine APIs, not yet wired into the application UI.

## Inputs

- A **scenario document** of unknown shape, supplied by the caller. The engine never reads a file
  from disk, so it has no dependency on the repository layout.
- A **JSON Schema** passed to `createScenarioValidator`, normally
  [`scenarios/scenario.schema.json`](../../scenarios/scenario.schema.json). Compiling happens once
  per schema, not per check.
- The unit conventions the contract is held to: numeric names end in a recognised suffix, fractions
  are written in `[0, 1]`, and the unitless exceptions are declared explicitly
  ([configuration](../../docs/configuration.md) §6).
- The **time axis**: `simulation.start` (an ISO instant with an explicit offset), `timestep_minutes`
  (5, 15, 30 or 60) and `site.timezone` (an IANA identifier). The time functions take these values,
  not paths: the engine still reads no file from disk.

## Outputs

- `ScenarioCheck`: either `{ ok: true, scenario }` with the typed and validated document, or
  `{ ok: false, issues }` with every problem found.
- `ConfigIssue[]`: layer, dotted path, stable code, message, received value, expected value and a
  hint. `ConfigError` renders the same list as a numbered report.
- `Scenario` and its component interfaces: the typed view of the contract, mirrored from the schema.
- `ENGINE_NAME` and `ENGINE_VERSION`, written into every run manifest (NFR-03).
- `auditSchemaUnits`, `hasUnitSuffix`, `UNIT_SUFFIXES` and `UNITLESS_QUANTITIES`: the unit policy as
  code, used by the unit check and available to a schema change.
- The **time base**: `parseInstant` and `formatInstant` (one instant in, one string out),
  `zonedParts`, `zoneOffsetMinutes`, `instantFromZonedParts` and `formatZonedInstant` (the site zone),
  `siteDayBounds` and `siteDate` (the local calendar), and `createStepGrid`, `stepAt`,
  `stepsInSiteDay`, `siteDayGrid` and `groupStepsBySiteDay` (the uniform step grid and its day split).
  A DST day is 23 or 25 hours, or 23.5 or 24.5 in a half-hour zone, so its step count follows the calendar rather than 96.
- The **solar geometry**: `solarPositionAt` calculates apparent elevation and azimuth from an
  absolute instant and coordinates; `solarDayForSiteDate` returns site-local sunrise, solar noon,
  sunset, real day length and explicit polar status. Dates are supported from 1900 through 2150.
  Reference fixtures and scope limits are recorded in
  [`docs/solar-validation.md`](../../docs/solar-validation.md).
- The **canonical units**: `watts`, `wattHours`, `kilowatts` and `kilowattHours` tag a value on the
  scale it was written in; `wattsFromKilowatts`, `kilowattsFromWatts`, `wattHoursFromKilowattHours`
  and `kilowattHoursFromWattHours` are the named scale changes; `intervalWattHours` is the per-step
  conversion; and `addWatts`/`addWattHours` sum one unit only. `celsius` holds °C above absolute
  zero, and `stateOfCharge` holds the 0–1 fraction with `percentFromStateOfCharge` and
  `stateOfChargeFromPercent` as the two display crossings.
- The **energy ledger**: `balanceStep` and `assertBalanced` settle a step's ten magnitudes into
  supply and demand and report a signed residual; `BALANCE_TERMS` and `BALANCE_TOLERANCE_WH` state
  the terms and the ±1e-6 Wh bound; `inverterConversionLoss` derives one loss from a declared
  efficiency; and `StepTerms`, `StepBalance`, `BalanceTerm` and `BalanceError` carry the shape, the
  result and the failure.
- The **component ports**: each model interface has one typed input and output, uses canonical unit
  types, receives only the configuration it needs and contains no UI or framework type. The weather
  source is an explicit async data boundary; the scheduler receives a limited observation; the clock
  lifecycle contract is implemented in 02.5.
- The **simulation clock**: `createSimulationClock` creates the fixed step grid from a validated
  scenario, implements explicit lifecycle transitions, advances one step at a time, validates the
  configured playback rate and maximum, and provides a resettable deterministic random stream.
- The **event journal**: `createEventJournal` records typed appliance, SOC, grid, forecast, inverter
  and optimization events with timestamp, step order, source, entity, previous/next state, payload,
  deterministic sequence and stable replay ID. Records and snapshots are immutable.

The complete list, with signatures, is the first table in [`docs/api.md`](../../docs/api.md).

## Tests

```text
npm run test
node scripts/check-config.mjs
node scripts/check-time.mjs
node scripts/check-units.mjs
node scripts/check-balance.mjs
node scripts/validate-scenarios.mjs
```

`npm run test` runs 145 engine tests and the application's twelve, 157 in total across 24 files:

- [`src/config/scenario.test.ts`](src/config/scenario.test.ts), 18 tests — the shipped scenarios
  validate and describe their geometry; optional shading profiles, tracking combinations, battery
  usable capacity/degradation invariants and policy reserve bounds are checked; invalid capacity,
  negative power, an impossible SOC window, a missing unit, an unknown site timezone and a start
  offset that contradicts that zone are each rejected with the right path, code and fix; issues
  collect instead of aborting; the issue report renders; the unit audit flags a synthetic
  `capacity` field; and properties cover issue rendering and the SOC invariant.
- [`src/time/time.test.ts`](src/time/time.test.ts), 18 tests — instants are stored once and formatted
  back in the site zone; naive, impossible, finer-than-a-millisecond and leap-second stamps are
  refused; a Tunisian day is 96 steps at 15 minutes; Paris gives 92 and 100 steps on its 23- and
  25-hour days; Lord Howe gives 94 and 98 on its half-hour days, and an hourly grid on a 23.5-hour day
  is refused; gap and overlap times resolve in the documented direction; the shipped 48-hour run is
  192 steps over two 96-step days; and two properties tile the grid and assign every step to one day.
- [`src/weather.test.ts`](src/weather.test.ts), 5 tests — provider validation and fixed-step interpolation,
  complete cache reuse while offline, deterministic synthetic replay, visible HTTP/malformed-data/corrupt-cache
  fallback records, and AC-01 balance closure across all AC-22 degradation paths.
- [`src/solar/solar.test.ts`](src/solar/solar.test.ts), 4 tests — three independent city/date fixtures
  check sunrise, solar noon, sunset and noon position; DST start/end, polar day/night and invalid
  numerical/date inputs are covered.
- [`src/solar/plane-of-array.test.ts`](src/solar/plane-of-array.test.ts), 6 tests — formula components,
  panel orientation and sun incidence, cloudier inputs, night behavior, input guards and overflow.
- [`src/solar/panel-temperature.test.ts`](src/solar/panel-temperature.test.ts), 5 tests — NOCT equation,
  thermal monotonicity, coefficient direction, separate system derate, cold gain and guards.
- [`src/solar/pv-output.test.ts`](src/solar/pv-output.test.ts), 7 tests — PV loss factors, local shading,
  night zero, interval energy, inverter efficiency/clipping/standby and physical bounds.
- [`src/solar/tracker.test.ts`](src/solar/tracker.test.ts), 5 tests — fixed-array zero actuator energy,
  single-axis roof tracking with limits/deadband/night-wind stow, dual-axis tracking, expected-vs-actual
  loss breakdown and positive clear-sky net tracking gain.
- [`src/units/energy.test.ts`](src/units/energy.test.ts), 7 tests — power over an interval becomes
  non-negative watt-hours, the kW/kWh conversions round-trip, negative energy is rejected,
  non-finite and overflow values are refused, and properties cover wide power and interval ranges.
- [`src/units/quantity.test.ts`](src/units/quantity.test.ts), 7 tests — Celsius holds down to
  absolute zero; SOC stays a 0–1 fraction and crosses to percent; calculated SOC clamps within valid
  battery windows while properties exercise boundaries and extreme finite states.
- [`src/balance/balance.test.ts`](src/balance/balance.test.ts), 13 tests — a 1750 Wh step closes on
  both sides; the residual stays signed and the tolerance is inclusive; a negative, missing, unknown
  or non-finite term is refused; `BalanceError` names the step and both totals; conversion loss
  follows the inverter efficiency; `balanceDay` verifies AC-01 daily closure (`±0.1 Wh`) and rejects
  cumulative drift; and three properties show the residual is supply − demand, a derived term closes
  the step, and interval energy feeds the ledger.
- [`src/battery/spec.test.ts`](src/battery/spec.test.ts), 4 tests — resolves active battery specs for
  all shipped scenarios, supports explicit `usable_capacity_kwh`, labels optional degradation as an
  approximation rather than remaining-useful-life, and rejects invalid parameter combinations.
- [`src/battery/model.test.ts`](src/battery/model.test.ts), 4 tests — hand-calculated SOC %, stored kWh
  and usable kWh within 1e-6 kWh, power and SOC window clamping, mutual exclusion prohibiting
  simultaneous charge/discharge (`FR-BAT-03`), and fast-check dispatch properties.
- [`src/grid/model.test.ts`](src/grid/model.test.ts), 4 tests — import/export limit clamping,
  off-grid isolation, scheduled outage zero exchange with deterministic `grid-outage`/`grid-return`
  events, inverted outage invariant rejection and `FR-GRD-03` unverified tariff gating.
- [`src/storage/storage.test.ts`](src/storage/storage.test.ts), 4 tests — empty/full battery edge
  cases, night blackouts, islanded PV curtailment, 7-day multi-day cycling conservation and daily
  ledger closure, arbitrary configuration property checks, and the 50 seeds × 10,000 steps `AC-03`
  / `FR-BAT-04` stress verification.
- [`src/simulation/interfaces.test.ts`](src/simulation/interfaces.test.ts), 3 tests — the public
  engine entry runs in plain Node with no browser globals, typed ports exist for all eight component
  groups, and AC-04 compile-time/runtime guards prevent controllers from reading hidden world state.
- [`src/simulation/clock.test.ts`](src/simulation/clock.test.ts), 6 tests — lifecycle transitions,
  invalid commands and seeds, fixed-step completion, playback-rate bounds, a frozen SplitMix64
  sequence, seed reset, and identical ordered replay at 1×, 60× and maximum speed.
- [`src/simulation/events.test.ts`](src/simulation/events.test.ts), 8 tests — all roadmap event types
  (including tracker slew and stow transitions), event fields and stable IDs, identical replay,
  immutable payloads, transition semantics, monotonic timestamp/step ordering, and event-specific
  payload validation.
- [`src/simulation/replay.test.ts`](src/simulation/replay.test.ts), 1 test — AC-02 deterministic
  replay across 3 independent runs × 4 committed scenarios (1×, 60×, 1000×), verifying identical step
  results (`<= 1e-9` relative), ordered event journals, ledger closure, and run manifests.
- [`src/simulation/vertical-slice.test.ts`](src/simulation/vertical-slice.test.ts), 3 tests — 24h balanced
  vertical-slice execution across fixed, dusty, shaded and single-axis tracking scenarios, bounded
  `<= 5V` Wokwi downlink command generation, and deterministic 60-second offline JSONL fixture replay
  plus `FR-EMB-06` unitless light-proxy enforcement.
- [`src/lib/config/layers.test.ts`](../../src/lib/config/layers.test.ts), 10 application tests — the
  four layers stay separate and resolution fails closed.
- [`src/lib/hil/mqtt-bridge.test.ts`](../../src/lib/hil/mqtt-bridge.test.ts), 2 application tests —
  missing/placeholder Wokwi MQTT topic prefixes fail closed and topic paths resolve deterministically.

`node scripts/check-config.mjs` proves eleven failure classes outside Vitest, audits every numeric
property in the contract, and asserts that no layer is silently merged. `node scripts/check-time.mjs`
is the acceptance proof for 02.1: it checks the shipped runs, a full day at each timestep, four DST
days, the two transition directions, instant storage and the unit scales, then feeds five broken
cases back through the public API. `node scripts/check-units.mjs` is the acceptance proof for 02.2:
it crosses every shipped kW and kWh boundary, holds all eighteen SOC fields to the fraction, compiles
eight deliberately mixed calculations that must each be refused, and feeds nine wrong-scale values
back through the constructors and the schema audit. `node scripts/check-balance.mjs` is the
acceptance proof for 02.3: it settles 1,416 steps across the four shipped scenarios, one Tunis day
at all four timesteps and both Paris daylight-saving days, keeps every residual inside ±1e-6 Wh, and
feeds eleven broken ledgers back through the public API. `node scripts/validate-scenarios.mjs` runs the validator over every
committed scenario. None of the commands needs a build: Node strips the TypeScript types, and
`erasableSyntaxOnly` keeps the source within what stripping accepts (DEC-033).

**Not covered yet.** Browser IndexedDB (`src/lib/weather/indexeddb-weather-cache.ts`) and `onnxruntime-web` inference (`src/lib/forecast/onnx-runner.ts`) stay intentionally in the application layer so `@dar-chams/engine` retains zero browser/DOM imports (`DEC-002`). Phases `08`–`09` (interactive 3D room/twin UI and full screen views including the `09.1` model-health panel and `AC-26` timeline) and Phases `10`–`15` remain future work (`AC-07`, `AC-08`, `AC-09`–`AC-11`, `AC-23`–`AC-26` await owner review/sign-off and remaining UI/HIL integration).

## Layout

| Path | Role |
| --- | --- |
| `src/index.ts` | The public surface; every export is documented in the API notes |
| `src/config/scenario.ts` | The typed view of the contract |
| `src/simulation/interfaces.ts` | UI-free component inputs, outputs and ports for phase 02.4 |
| `src/simulation/clock.ts` | Fixed-step clock lifecycle, playback speed and seeded PRNG for phase 02.5 |
| `src/simulation/events.ts` | Typed state-transition events and deterministic append-only journal for phase 02.6 |
| `src/config/scenario.ts` | Scenario types, including full PV geometry and opt-in tracking for phase 03.1 |
| `src/units/state-of-charge.ts` | SOC fraction, percent crossings and battery-window clamp for calculated state |
| `src/config/schema.ts` | Ajv 8.20.0, error-to-issue translation and unknown-key suggestions |
| `src/config/invariants.ts` | The relational rules JSON Schema cannot express |
| `src/config/units.ts` | Unit suffixes, unitless quantities and the schema audit |
| `src/config/issues.ts` | `ConfigIssue`, `ConfigError`, the formatter and pointer reader |
| `src/config/scenario.test.ts` | Fifteen configuration tests over the shipped scenarios |
| `src/time/instant.ts` | `Instant`, strict ISO parsing, formatting and whole-minute arithmetic |
| `src/time/zone.ts` | IANA offsets, wall-clock resolution, site-date and site-day bounds |
| `src/solar/solar.ts` | SunCalc-backed position and site-local sun events for phase 03.2 |
| `src/solar/solar.test.ts` | Reference, DST, polar and input-boundary checks |
| `src/solar/plane-of-array.ts` | Isotropic-sky plane-of-array irradiance model for phase 03.4 |
| `src/solar/plane-of-array.test.ts` | Plane transposition, orientation and numerical-boundary checks |
| `src/solar/panel-temperature.ts` | NOCT cell-temperature and linear power-derating models for phase 03.5 |
| `src/solar/panel-temperature.test.ts` | Temperature, derating, provenance and invalid-input checks |
| `src/weather.ts` | Open-Meteo source, weather cache boundary and deterministic fallback for phase 03.3 |
| `src/weather.test.ts` | Provider, cache, offline repeatability and failure-path checks |
| `src/time/timeline.ts` | The uniform step grid and its split at local midnight |
| `src/time/time.test.ts` | Eighteen instance, day-boundary, DST and grid tests |
| `src/units/energy.ts` | Branded W, Wh, kW and kWh, the named conversions and same-unit addition |
| `src/units/temperature.ts` | Degrees Celsius, with absolute zero as the lower bound |
| `src/units/state-of-charge.ts` | The 0–1 SOC fraction and its two percent crossings |
| `src/units/energy.test.ts` | Six unit and property tests over power and energy |
| `src/units/quantity.test.ts` | Five tests over temperature and state of charge |
| `src/balance/balance.ts` | The ten-term step ledger, its tolerance and the conversion-loss helper |
| `src/balance/balance.test.ts` | Thirteen ledger and property tests |
| `src/battery/spec.ts` | Validated active battery parameter specification (04.1) |
| `src/battery/spec.test.ts` | Four battery specification and invariant tests |
| `src/battery/model.ts` | Energy-bucket battery step model, SOC/kWh/usable kWh update and charge/discharge mutual exclusion (04.2, 04.3) |
| `src/battery/model.test.ts` | Four battery step, clamping and mutual-exclusion invariant tests |
| `src/grid/model.ts` | Grid import/export clamping, outage status/events and `FR-GRD-03` tariff evaluator (04.4) |
| `src/grid/model.test.ts` | Four grid exchange, outage transition and tariff-gating tests |
| `src/storage/microgrid.ts` | Integrated PV/inverter + battery + grid step settlement with 10-term ledger closure |
| `src/storage/storage.test.ts` | Four storage validation tests including 7-day cycling and 50 seeds × 10,000 steps `AC-03` |
| `src/simulation/vertical-slice.ts` | Headless 24h vertical-slice coordinator and offline Wokwi JSONL telemetry/downlink helpers (04A.1, 04A.4) |
| `src/simulation/vertical-slice.test.ts` | Three vertical-slice, downlink command and JSONL replay tests |
| `src/household/tiers.ts` | Priority classification and Tier 1–3 software/HIL mapping (`05.4`, `FR-LOD-05`) |
| `src/household/state-machine.ts` | Strict 6-state appliance state machine with non-interruptible cycles (`05.3`, `AC-23`) |
| `src/household/catalogue.ts` | Shared 3D entity mapping, core catalogue, presets and seeded load traces (`05.1`, `05.2`, `FR-LOD-04`) |
| `src/household/actions.ts` | User controls (`toggle_device`, `edit_schedule`, `set_priority`, `apply_preset`) (`05.5`) |
| `src/household/household.test.ts` | Phase 05 suite including 12,000 randomized `AC-23` state transitions |
| `src/ems/explanations.ts` | Decision explanation builder and `AC-26` completeness validator (`06.4`) |
| `src/ems/baseline.ts` | Rule-based baseline controller, shedding hysteresis, `shedEvents`, `buildHilTierCommandFromBaseline` and surplus allocation (`06.1`, `06.3`, `AC-24`) |
| `src/ems/horizon-core.ts` | Shared horizon simulation and candidate-block collector used by `scheduler.ts` and `oracle.ts` |
| `src/ems/scheduler.ts` | Forecast-aware feasible scheduler (`AC-25`) and `AC-12` auto-baseline fallback (`06.2`) |
| `src/ems/oracle.ts` | Joint branch-and-bound perfect-foresight oracle (`solvePerfectForesightOracle`, `AC-11`) |
| `src/ems/comparison.ts` | Manifest-checksummed paired comparison runner (`06.5`, `AC-09`–`AC-12`) |
| `src/ems/ems.test.ts` | Phase 06 suite including `AC-24`, `buildHilTierCommandFromBaseline`, 220 randomized `AC-25` checks, coupled oracle proof and 12 paired runs |
| `src/forecast/types.ts` | Distinct `PvForecastSeries` / `LoadForecastSeries` contracts, dataset manifest & SHA-256 verification (`FR-FCT-01`, `FR-FCT-06`) |
| `src/forecast/features.ts` | Versioned causal preprocessing vectors & bounds (`pv-features-v1`, `load-features-v1`) |
| `src/forecast/baselines.ts` | Causal `persistence`, `time_of_day`, and `weather_driven` baselines (`FR-FCT-02`, `FR-FCT-03`) |
| `src/forecast/metrics.ts` | Horizon MAE/RMSE, conditional `FR-FCT-05` MAPE (`n/a`), and `AC-07` retention gate |
| `src/forecast/health.ts` | Read-only drift, bounds, missing-value, stale-flag, and fallback-frequency monitor (`07.4`) |
| `src/forecast/forecast.test.ts` | Phase `07.2`–`07.4` forecast baseline, metric, integrity, and drift test suite |
| `src/diagnostics/fault-attribution.ts` | Clear-sky vs. actual `kWh` fault attribution across cloud, soiling, shading, thermal, clipping, and tracker stow (`07.5`) |
| `src/diagnostics/anomaly-detector.ts` | Observable anomaly detection (`pv_underproduction`, `load_spike`, `soc_inconsistency`, `tracker_fault`) and `AC-08` evaluator |
| `src/diagnostics/diagnostics.test.ts` | Phase `07.5` `tunis-dust-v1.json` / shaded attribution and `AC-08` benchmark suite |
| `package.json` | `@dar-chams/engine`, TypeScript-source exports for the workspace |
