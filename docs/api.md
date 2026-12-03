# API notes

| Field | Value |
| --- | --- |
| Version | 1.17.0 |
| Date | 2026-12-03 |
| Phase | 01–06; v1.17.0 adds Phase 05 household/room/appliance catalogue, presets, state machines and tier classification plus Phase 06 baseline dispatch, priority shedding, forecast-aware scheduler, explanations, oracle and paired comparison runner inside `@dar-chams/engine` |
| Checked by | `node scripts/check-docs.mjs` |
| Related | [Documentation system](documentation.md) §4 · [Data dictionary](data-dictionary.md) · DEC-002, DEC-033, DEC-037–DEC-051 |

This document records the surfaces another module may rely on. It is deliberately narrower than the
source: a helper that is exported for a test is not an API, and an interface that appears here is a
promise that its name and meaning stay stable until a decision-log entry changes them.

## 1 · `@dar-chams/engine`

The engine is a workspace package that exports TypeScript source; Next.js transpiles it and Node 26
strips its types, so there is no build step between the source and either consumer. It may not import
React, Next.js, Three.js, the DOM or the application (DEC-002).

```ts
import { createScenarioValidator, formatIssues } from '@dar-chams/engine';
import type { Scenario } from '@dar-chams/engine';
```

`ENGINE_VERSION` is `0.1.0`. It is the version written into a run manifest (NFR-03), so it changes
with the engine and not only with the application.

<!-- engine-exports:start -->
| Export | Kind | Contract |
| --- | --- | --- |
| `ENGINE_NAME` | const | `'dar-chams-engine'`; the name written into a run manifest |
| `ENGINE_VERSION` | const | `'0.1.0'`; the engine version written into a run manifest |
| `ConfigError` | class | `Error` subclass carrying `source` and the full `issues` list; its message is the formatted report |
| `describeValue` | function | Renders any value as a reader would write it back into a scenario, capped at 80 characters |
| `formatIssues` | function | Renders issues as a numbered block; returns `source: valid` for an empty list |
| `readPath` | function | Resolves an RFC 6901 JSON Pointer against the document that failed |
| `sortIssues` | function | Stable order by path, then by code |
| `checkScenarioInvariants` | function | Runs the relational rules after schema validation and returns every contradiction found |
| `createScenarioValidator` | function | Compiles a schema once and returns `{ check(document) }`; the compiled validator is reusable |
| `auditSchemaUnits` | function | Walks a schema and returns one issue per numeric property whose name carries no unit |
| `hasUnitSuffix` | function | True when a key ends in one of the recognised unit suffixes |
| `UNIT_SUFFIXES` | const | The ordered, longest-first unit suffix list (`_kwh_per_month`, `_kw`, `_w`, …) |
| `UNITLESS_QUANTITIES` | const | Fractions, counts and the seed, exempt from the unit suffix rule |
| `ConfigIssue` | type | Layer, dotted path, stable code, message, and optional received value, expected value and hint |
| `IssueLayer` | type | `'defaults'`, `'scenario'`, `'settings'` or `'runtime'` |
| `ScenarioCheck` | type | `{ ok: true; scenario }` or `{ ok: false; issues }` |
| `ScenarioValidator` | type | `{ check(document): ScenarioCheck }` |
| `Appliance` | type | One load: id, name, room, rated power, priority, controllability and one profile block |
| `ApplianceProfile` | type | `'always_on'`, `'duty_cycle'`, `'schedule'` or `'flexible_window'` |
| `BaselinePolicy` | type | Reserve SOC, shed order and hysteresis for the rule baseline |
| `Battery` | type | Chemistry, capacity, SOC window, power limits, round-trip efficiency and degradation |
| `Degradation` | type | Enable flag and annual capacity fade, an optional proxy |
| `Flexibility` | type | Earliest, latest, duration and non-interruptible flag for a flexible load |
| `Grid` | type | Import and export limits and outage windows |
| `Household` | type | Preset label, rooms and appliances |
| `Inverter` | type | AC rating, efficiency, standby draw and clipping behaviour |
| `OperatingMode` | type | `'grid_connected'` or `'off_grid'` |
| `Outage` | type | Start and end instants of an islanded interval |
| `Policies` | type | Baseline and scheduler policy blocks |
| `Priority` | type | `'critical'`, `'important'`, `'flexible'` or `'discretionary'` |
| `Provenance` | type | Provenance class and the notes that record assumptions |
| `ProvenanceClass` | type | `'synthetic-design'`, `'dataset-derived'` or `'measured'` |
| `Pv` | type | Array nameplate capacity, module count, tilt from horizontal, true-north azimuth, temperature terms, losses, optional shading profile and opt-in tracker |
| `Room` | type | Stable id, name and room type |
| `Scenario` | type | The complete validated document: 17 top-level groups |
| `SchedulerPolicy` | type | Reserve SOC, forecast horizon and the fallback policy |
| `Simulation` | type | Timestep, start instant, horizon, seed and default speed |
| `Site` | type | Label, latitude, longitude, altitude and IANA timezone |
| `Tariff` | type | Currency, verification status, import bands, fixed charge and export compensation |
| `TariffBand` | type | A monthly threshold and its price, both nullable while the tariff is unverified |
| `TimestepMinutes` | type | `5`, `15`, `30` or `60` |
| `TimeWindow` | type | Clock start and end in site time; a window may cross midnight |
| `ShadingProfile` | type | Optional recurring site-local shading windows |
| `ShadingWindow` | type | A site-local time interval with a shading-loss fraction in `[0, 1]` |
| `Tracker` | type | Discriminated fixed (disabled, 0 axes) or tracking (enabled, 1 or 2 axes) configuration with optional mounting mode, angle limits, deadband, stow and actuator power |
| `TrackerMountingMode` | type | `'fixed'`, `'single_axis_roof'` or `'dual_axis_ground'` |
| `TrackerOptions` | type | Optional mechanical limits, deadband, stow rules and active/idle actuator power for a PV tracker |
| `Weather` | type | Primary and historical sources, cache directory, refresh period and fallback order |
| `Instant` | type | Milliseconds since the Unix epoch, tagged; the only internal timestamp form |
| `parseInstant` | function | Reads ISO 8601 with `Z` or `±hh:mm`; refuses a naive time, an impossible date, a leap second or sub-millisecond precision |
| `formatInstant` | function | The canonical UTC form, `YYYY-MM-DDTHH:mm:ss.sssZ` |
| `instantEpochMilliseconds` | function | The underlying millisecond count, for manifests and storage boundaries |
| `instantFromEpochMilliseconds` | function | Rebuilds an instant from a stored millisecond count; refuses a non-integer |
| `addMinutes` | function | Advances by whole minutes; the operation a step uses |
| `minutesBetween` | function | The distance between two instants in minutes |
| `isTimeZone` | function | True when the runtime's IANA zone database knows the identifier |
| `zonedParts` | function | Year, month, day, hour, minute and second of an instant in a zone |
| `zoneOffsetMinutes` | function | The offset east of UTC in effect at that instant, in minutes |
| `instantFromZonedParts` | function | Resolves a wall clock to an instant; a gap shifts forward, an overlap takes the earlier occurrence |
| `formatZonedInstant` | function | ISO 8601 in the site zone with its numeric offset, e.g. `2026-06-21T00:00:00.000+01:00` |
| `siteDate` | function | The `YYYY-MM-DD` site day containing an instant |
| `siteDayBounds` | function | Local midnight to the next local midnight, with the day's real length in minutes |
| `solarPositionAt` | function | SunCalc apparent elevation and true-north clockwise azimuth at an absolute instant and typed scenario coordinates; validates coordinates and the 1900–2150 algorithm range |
| `solarDayForSiteDate` | function | Sunrise, solar noon and sunset as absolute instants for a typed site and IANA-zone calendar day; preserves DST day length and returns explicit polar-day/night states with null sunrise/sunset |
| `calculatePlaneOfArrayIrradiance` | function | Converts GHI/DNI/DHI to fixed-panel plane irradiance with isotropic sky, explicit albedo, incidence-angle handling and class-S approximation labeling |
| `DEFAULT_GROUND_ALBEDO` | const | `0.2`; configurable candidate ground-reflection assumption |
| `PlaneOfArrayInput` | type | Instant, site coordinates, fixed-array tilt/azimuth, weather irradiance and optional albedo |
| `PlaneOfArrayIrradiance` | type | Separate beam, sky-diffuse and ground-reflected terms, total, incidence angle, model id, approximation and provenance |
| `estimatePanelTemperature` | function | NOCT linear cell-temperature estimate from ambient °C, POA W/m² and configured NOCT |
| `calculateTemperatureDerate` | function | Applies configured Pmax temperature coefficient at 25 °C reference and explicit system derate |
| `calculatePvOutput` | function | Applies temperature, system derate, soiling, mismatch, site-local shading and availability to array DC power and interval energy |
| `calculatePvSystemStep` | function | Evaluates tracker orientation, dynamic POA transposition, PV DC output, inverter AC conversion and expected-vs-actual loss attribution for one step |
| `calculateInverterOutput` | function | Converts DC to AC, enforces rated AC output, and reports conversion, clipping and standby energy separately |
| `createPvModel` | function | Builds the phase-02.4 `PvModel` from the deterministic phase-03 physics implementation |
| `createInverterModel` | function | Builds the phase-02.4 `InverterModel` from the deterministic phase-03 implementation |
| `estimateClearSkyIrradiance` | function | Simplified Haurwitz GHI / Meinel air-mass DNI clear-sky irradiance estimate (approximation class S) |
| `DEFAULT_TRACKER_PARAMETERS` | const | Documented candidate mechanical, stow and actuator defaults for enabled trackers when optional fields are omitted |
| `resolveTrackerOrientation` | function | Resolves fixed, single-axis roof or dual-axis ground tilt/azimuth, deadband hold, night/high-wind stow and actuator energy |
| `ClearSkyIrradiance` | type | Horizontal clear-sky GHI, DNI, DHI with model id, approximation flag and class-S provenance |
| `PvLossBreakdown` | type | Expected clear-sky baseline and non-negative cloud, thermal, soiling, shading, system, clipping, conversion, standby and actuator losses |
| `PvSystemStepInput` | type | PV, inverter, site, step, weather, system derate, optional albedo, previous tracker orientation and clear-sky override |
| `PvSystemStepOutput` | type | Combined tracker orientation, POA irradiance, PV output, inverter output and loss breakdown for one step |
| `TrackerInput` | type | PV configuration, step, site coordinates, wind speed and optional previous orientation |
| `TrackerOrientation` | type | Previous step's tilt, azimuth and stow state for deadband comparison |
| `TrackerOutput` | type | Active mounting mode, tilt/azimuth, stow state/reason, slew flag and actuator power/energy |
| `TrackerStowReason` | type | `'none'`, `'night'` or `'high_wind'` |
| `PanelTemperatureInput` | type | Ambient Celsius, POA irradiance and configured NOCT |
| `PanelTemperatureEstimate` | type | Modeled cell temperature with model id, approximation and class-S provenance |
| `TemperatureDerateInput` | type | Cell temperature, configured coefficient and required system-derate multiplier |
| `TemperatureDerateResult` | type | Temperature-only and combined derate factors, 25 °C reference, model and provenance |
| `ZonedParts` | type | Year, month, day, hour, minute and second in a zone |
| `SiteDayBounds` | type | Date, start, end and minutes of one site day |
| `SolarPosition` | type | Apparent elevation and north-based clockwise azimuth in degrees |
| `SolarCoordinates` | type | Scenario-owned latitude and longitude fields, preventing positional coordinate swaps |
| `SolarSite` | type | Scenario-owned coordinates, altitude and IANA timezone used for day events |
| `SolarDay` | type | Site date, timezone, real local day length, normal/polar state and absolute solar event instants |
| `SolarDayStatus` | type | `'normal'`, `'polar-day'` or `'polar-night'` |
| `TIMESTEP_MINUTES` | const | `[5, 15, 30, 60]`; the timesteps the step grid accepts |
| `createStepGrid` | function | A uniform grid from a start, a timestep and a whole-minute duration; refuses a partial final step |
| `stepAt` | function | The step at an index, with absolute start and end instants |
| `stepsInSiteDay` | function | Whole steps between local midnights; refuses a day whose boundary does not align |
| `siteDayGrid` | function | A full site-day grid, local midnight to local midnight |
| `groupStepsBySiteDay` | function | Splits a run at local midnight; a step belongs to the day its start falls in |
| `StepGrid` | type | Start, end, timestep, duration and step count |
| `Step` | type | Index, start, end and duration of one step |
| `SiteDaySegment` | type | A site day's bounds plus its first and last step index |
| `Watts` | type | Instantaneous power in watts, the internal unit |
| `WattHours` | type | Interval energy in watt-hours, the internal unit |
| `Kilowatts` | type | Instantaneous power in kilowatts, an input and display scale |
| `KilowattHours` | type | Energy in kilowatt-hours, an input and display scale |
| `watts` | function | Tags a value already counted in W; refuses a non-finite number |
| `wattHours` | function | Tags a value already counted in Wh; refuses non-finite or negative energy |
| `kilowatts` | function | Tags a value already counted in kW; the `_kw` scenario boundary |
| `kilowattHours` | function | Tags a value already counted in kWh; refuses non-finite or negative energy |
| `intervalWattHours` | function | Power × minutes ÷ 60 → watt-hours, the per-step conversion |
| `wattsFromKilowatts` | function | kW → W at an input boundary |
| `kilowattsFromWatts` | function | W → kW at a display boundary |
| `wattHoursFromKilowattHours` | function | kWh → Wh at an input boundary |
| `kilowattHoursFromWattHours` | function | Wh → kWh at a display boundary |
| `addWatts` | function | Sums watts only; an energy argument is a compile error |
| `addWattHours` | function | Sums watt-hours only; a power argument is a compile error |
| `Celsius` | type | A temperature in degrees Celsius, the canonical unit |
| `ABSOLUTE_ZERO_CELSIUS` | const | `-273.15`; the lower bound `celsius` enforces |
| `celsius` | function | Tags a value already counted in °C; refuses one below absolute zero |
| `StateOfCharge` | type | A state of charge in the 0–1 fraction |
| `stateOfCharge` | function | Tags a 0–1 fraction; refuses 55 where 0.55 belongs |
| `clampStateOfCharge` | function | Clamps a finite calculated SOC to a validated battery usable window |
| `percentFromStateOfCharge` | function | Fraction → percent at a display boundary |
| `stateOfChargeFromPercent` | function | Percent → fraction at an input boundary |
| `BATTERY_CHEMISTRY_LABELS` | const | Human-readable chemistry names for `'lfp'`, `'nmc'` and `'lead_acid'` |
| `resolveBatterySpec` | function | Validates all battery parameters and resolves canonical quantities, usable capacity and optional degradation-proxy metadata |
| `BatteryChemistry` | type | `'lfp'`, `'nmc'` or `'lead_acid'` |
| `BatteryDegradationSpec` | type | Optional annual capacity-fade proxy metadata explicitly marked `approximation: true` and `isRemainingUsefulLife: false` |
| `BatterySpec` | type | Immutable active battery specification with canonical W/Wh/SOC, `effectiveMaxSoc` upper bound and display kW/kWh quantities |
| `assertExclusiveBatteryDispatch` | function | Validates finite, non-negative, mutually exclusive charge/discharge power requests at model and dispatch boundaries (FR-BAT-03) |
| `calculateBatteryStep` | function | Advances battery SOC, stored/usable kWh/Wh and loss using one-way efficiencies, power/SOC clamping and charge/discharge mutual exclusion |
| `createBatteryModel` | function | Builds the phase-02.4 `BatteryModel` from the deterministic phase-04 energy-bucket step model |
| `resolveExclusiveBatteryPowers` | function | Resolves a signed net bus surplus or deficit into mutually exclusive charge or discharge requests |
| `BatteryDispatchMode` | type | `'charging'`, `'discharging'` or `'idle'` |
| `BatteryStepOutput` | type | Extended `BatteryOutput` exposing `%`, stored/usable kWh/Wh, terminal energy/power and active clamping flags |
| `ExclusiveBatteryDispatch` | type | Mutually exclusive charge and discharge power pair with active dispatch direction |
| `calculateGridExchange` | function | Clamps grid import/export requests to configured limits and zeros exchange during `off_grid` or active outage windows |
| `createGridModel` | function | Builds the phase-02.4 `GridModel` backed by deterministic limit and outage enforcement |
| `evaluateTariffCosts` | function | Evaluates tiered grid import/export costs when verified, and returns disabled `null` metrics whenever `tariff.verified` is `false` (FR-GRD-03) |
| `initialGridStatus` | function | Returns pre-step baseline grid connectivity state before step 0 runs (`connected` or `islanded` for `off_grid`) |
| `parseOutageWindows` | function | Parses and validates scenario outage windows into indexed epoch-millisecond intervals |
| `resolveGridStatus` | function | Determines `'connected'` vs `'islanded'` status and active outage ID for a simulation step |
| `transitionGridOutageEvent` | function | Emits deterministic `grid-outage` or `grid-return` event inputs across connectivity transitions |
| `GridConnectionState` | type | `'connected'` or `'islanded'` |
| `GridExchangeInput` | type | `GridInput` with optional `OperatingMode` override |
| `GridExchangeOutput` | type | Extended `GridOutput` reporting clamped powers, effective limits, unserved/curtailed energy and outage status |
| `GridOutageStatus` | type | Active grid connectivity state, availability flag, outage flag, outage ID and reason |
| `ParsedOutageWindow` | type | Indexed outage interval with validated start and end `Instant` bounds |
| `TariffDisabledResult` | type | Disabled economic result with `null` cost fields and `FR-GRD-03` explanation |
| `TariffEnabledResult` | type | Verified progressive tariff billing output (import cost, export compensation, fixed charge and net cost) |
| `TariffEvaluationInput` | type | Tariff contract, import/export energies, prior cumulative monthly kWh and optional fixed charge flag |
| `TariffEvaluationResult` | type | Discriminated union of `TariffDisabledResult` and `TariffEnabledResult` |
| `settleMicrogridStep` | function | Integrates inverter DC/AC conversion, mutually exclusive battery dispatch, bounded grid exchange, outages and 10-term ledger closure |
| `MicrogridInverterSummary` | type | Available PV DC, delivered AC, conversion loss, rated clipping, curtailed PV energy and served/unserved standby loss |
| `MicrogridStepInput` | type | Step, operating mode, inverter, battery, grid, SOC, PV DC power, load power and optional tariff/transition state |
| `MicrogridStepOutput` | type | Combined battery, grid, inverter, served/unserved load, verified 10-term `StepTerms`, `StepBalance`, optional grid event and tariff result |
| `BALANCE_TERMS` | const | The ten term names in supply-then-demand order, including separate inverter `conversionLoss` and `clippingLoss` |
| `BALANCE_TOLERANCE_WH` | const | `1e-6`; the absolute, inclusive bound on the per-step residual in watt-hours |
| `DAILY_BALANCE_TOLERANCE_WH` | const | `0.1`; the `1e-4 kWh` (`0.1 Wh`) daily cumulative residual bound for AC-01 |
| `BalanceError` | class | `Error` subclass carrying the step index, supply, demand, residual and tolerance |
| `assertBalanced` | function | Settles a step and throws `BalanceError` when the residual exceeds the tolerance |
| `balanceDay` | function | Settles all steps in a site-day segment and checks both per-step and daily cumulative closure |
| `balanceStep` | function | Sums the ten magnitudes into supply and demand and returns the signed residual and the balance decision |
| `inverterConversionLoss` | function | AC energy × (1 / efficiency − 1); the DC energy an inverter consumed beyond what it delivered |
| `BalanceTerm` | type | One of the ten ledger term names |
| `DailyBalance` | type | Step count, cumulative supply/demand/residual, max step residual and daily balance decision |
| `StepBalance` | type | Supply, demand, signed residual, tolerance and `balanced` |
| `StepTerms` | type | One non-negative watt-hour magnitude per ledger term |
| `ApplianceDispatch` | type | Scheduler decision for one appliance ID |
| `ApplianceInput` | type | Appliance configuration, step and explicit enabled decision |
| `ApplianceModel` | type | `demand(input): ApplianceOutput`; contains no UI dependency |
| `ApplianceOutput` | type | Load power in W and interval energy in Wh |
| `BatteryInput` | type | Battery configuration, step, SOC and separate requested charge/discharge power |
| `BatteryModel` | type | `advance(input): BatteryOutput` |
| `BatteryOutput` | type | Next SOC, charge energy, discharge energy and battery loss in Wh |
| `ClockStatus` | type | `'idle'`, `'running'`, `'paused'` or `'complete'` |
| `GridInput` | type | Grid configuration, step and separate requested import/export power |
| `GridModel` | type | `settle(input): GridOutput` |
| `GridOutput` | type | Grid import and export energy in Wh |
| `InverterInput` | type | Inverter configuration, step and PV DC power |
| `InverterModel` | type | `convert(input): InverterOutput` |
| `InverterOutput` | type | AC power and interval energy, conversion loss, clipped DC energy and standby energy |
| `PvInput` | type | PV configuration, site, step, weather frame, POA irradiance and explicit system derate |
| `PvModel` | type | `evaluate(input): PvOutput` |
| `PvOutput` | type | DC power and interval energy at the array terminals plus individual derate factors |
| `Scheduler` | type | `decide(input): SchedulerOutput`; consumes only an explicit observation |
| `SchedulerInput` | type | Scheduler policy, observed state and appliance configurations |
| `SchedulerObservation` | type | Step, SOC, available PV, forecast load, grid availability and import price; no Scenario or UI store |
| `SchedulerOutput` | type | Appliance dispatch and separate requested battery charge/discharge power |
| `SimulationClock` | type | Read lifecycle state, start/pause/resume/reset, advance one fixed step, set playback speed and draw seeded random values |
| `SimulationClockState` | type | Status, step index, current step, selected and maximum playback speed and replay seed |
| `WeatherFrame` | type | Time, ambient temperature, irradiance, wind speed and provenance |
| `WeatherFallbackEvent` | type | Visible reason and destination when provider data falls back |
| `WeatherQuery` | type | Site, requested grid, weather policy and deterministic seed |
| `WeatherReadResult` | type | Complete frames, selected source, fallback event and warning |
| `WeatherSource` | type | `read(query): Promise<WeatherReadResult>`; external I/O boundary |
| `WeatherCache` | type | Caller-owned async cache read/write boundary for complete snapshots |
| `WeatherSourceOptions` | type | Optional fetch implementation, cache and request timeout |
| `MemoryWeatherCache` | class | Process-local implementation of the cache port for previews and tests |
| `createOpenMeteoWeatherSource` | function | Creates a validated Open-Meteo source with cache then deterministic synthetic fallback |
| `createSyntheticWeather` | function | Rebuilds stable seeded weather frames for the requested grid |
| `createSimulationClock` | function | Builds an idle fixed-step clock from a validated scenario; playback speed never changes the step grid |
| `SimulationClockOptions` | type | Optional maximum playback speed, default 1000× |
| `createEventJournal` | function | Creates an append-only, timestamp-ordered event journal with IDs derived from scenario ID, seed and sequence |
| `EventJournal` | type | Append validated events, read immutable snapshots and inspect event count |
| `SimulationEvent` | type | A typed event plus stable event ID and deterministic sequence number |
| `SimulationEventInput` | type | Discriminated event inputs for appliance, SOC, grid, forecast, inverter and optimization transitions; optimization actions may originate from the user |
| `runVerticalSlice24h` | function | Executes a 24h deterministic simulation combining SunCalc, active PV tracking, 03.5 loss breakdown, 3-tier dummy load, battery SOC/kWh and 10-term ledger closure |
| `parseWokwiTelemetryPayload` | function | Validates a live MQTT or replay ESP32/Wokwi JSON telemetry frame, enforcing unitless ADC1 light proxy and low-voltage actuator bounds |
| `parseWokwiReplayJsonl` | function | Parses a committed 60-second offline JSONL fixture into validated `WokwiTelemetryFrame` records |
| `buildWokwiDownlinkCommand` | function | Builds a strictly bounded `<= 5V` low-voltage downlink payload (`tilt_deg`, `stow`, Tier 1–3 proxies) from a vertical-slice step |
| `VerticalSliceOptions` | type | Optional horizon hours and system derate override for `runVerticalSlice24h` |
| `VerticalSliceRun` | type | Full 24h vertical-slice output including per-step snapshots, battery spec, clear-sky/actual totals and `DailyBalance` |
| `VerticalSliceStepLosses` | type | Attributed clear-sky baseline and cloud, soiling, shading, temperature, system, clipping, conversion, standby and actuator losses |
| `VerticalSliceStepSnapshot` | type | Single-step PV, tracker, battery kWh/SOC, 3-tier load dummy, grid, losses and balance residual |
| `VerticalSliceTierStatus` | type | Tier 1–3 dummy power levels and active/shed flags for software and HIL indicators |
| `WokwiDownlinkCommand` | type | Strictly bounded low-voltage Wokwi servo/LED command contract (`CON-15`) |
| `WokwiTelemetryFrame` | type | Validated Wokwi/Physical/Replay telemetry record (`MET-93`, `MET-94`, `MET-95` unitless proxy and actuator echo) |
| `DEFAULT_PRIORITY_SHED_ORDER` | const | Default shedding priority order (`discretionary`, `flexible`, `important`, `critical`) |
| `classifyApplianceTier` | function | Maps a declared appliance priority to HIL tier `1–3` and default critical protection |
| `hilTierForPriority` | function | Maps `Priority` deterministically to HIL LED tier `1`, `2`, or `3` (`FR-LOD-05`) |
| `projectApplianceTierIndicators` | function | Projects active appliance IDs into Tier 1–3 boolean indicator outputs (`CON-15`) |
| `resolveShedOrder` | function | Resolves shedding order while stripping `critical` unless emergency override is enabled |
| `ApplianceHilTier` | type | `1`, `2`, or `3` low-voltage HIL tier identifier |
| `ApplianceTierClassification` | type | Priority-to-tier mapping record for one appliance |
| `ApplianceTierLabel` | type | `'critical'`, `'flexible'`, or `'discretionary'` tier label |
| `ApplianceTierProjection` | type | Active Tier 1–3 indicator states and active IDs per tier |
| `ALL_APPLIANCE_STATES` | const | All six valid appliance state-machine states |
| `ALLOWED_APPLIANCE_TRANSITIONS` | const | Legal directed transition map (`off`, `scheduled`, `running`, `deferred_shed`, `completed`, `unavailable`) |
| `advanceApplianceStep` | function | Advances an active appliance cycle by one step, accumulating `Wh` and completing finished cycles |
| `createApplianceRuntimeState` | function | Initializes runtime state for an appliance (`nonInterruptible`, step count, `0 Wh`) |
| `createHouseholdApplianceModel` | function | Returns `ApplianceModel` component implementation computing `loadPower` and `loadEnergy` |
| `isNonInterruptibleAppliance` | function | True when an appliance declares `flexibility.non_interruptible` |
| `toSimulationEventInput` | function | Converts an `ApplianceTransitionRecord` into an `EventJournal`-compatible event |
| `transitionApplianceState` | function | Enforces strict legal transitions and non-interruptible cycle locking (`FR-LOD-03`, `AC-23`) |
| `ApplianceRuntimeState` | type | Immutable state-machine cursor, elapsed steps and cumulative `Wh` for one appliance |
| `ApplianceState` | type | `'off'`, `'scheduled'`, `'running'`, `'deferred_shed'`, `'completed'`, or `'unavailable'` |
| `ApplianceTransitionReason` | type | Named domain reason for a state transition |
| `ApplianceTransitionRecord` | type | Accepted transition record with `timestamp`, `entityId`, `fromState`, `toState` and reason (`AC-23`) |
| `ApplianceTransitionResult` | type | Accepted `{ ok: true, next, event }` or rejected `{ ok: false, violatedConstraint, reason }` |
| `CORE_APPLIANCE_CATALOGUE` | const | Phase `05.2` core nine-appliance catalogue (`fridge` through `irrigation_pump`) |
| `buildHouseTwinBinding` | function | Maps household rooms and appliances 1-to-1 between engine entities and 3D mesh IDs (`FR-LOD-01`) |
| `createDailyStepGridForScenario` | function | Convenience step grid helper over ISO start, timestep and horizon hours |
| `createHouseholdPreset` | function | Builds validated `economical`, `typical`, `high-consumption` or `high-flexibility` household presets |
| `deriveApplianceCycleSpec` | function | Derives cycle duration, steps and `Wh`/`kWh` energy including cross-midnight windows (`FR-LOD-02`) |
| `isMinuteInWindow` | function | True when a local minute-of-day lies inside `[start, end)` supporting midnight wrap |
| `parseClockMinutes` | function | Parses strict `HH:MM` clock strings into `[0, 1439]` minute-of-day integers |
| `simulateHouseholdLoadTrace` | function | Generates deterministic seeded per-appliance and exact-sum household load traces (`FR-LOD-04`) |
| `ApplianceCycleSpec` | type | Derived duration, step count and energy (`Wh`/`kWh`) per appliance cycle |
| `ApplianceEnergyTotal` | type | Per-appliance `Wh`/`kWh` run total and active step count |
| `ApplianceStepLoad` | type | Single-step scheduled state, `Watts` and `WattHours` for one appliance |
| `HouseholdLoadTrace` | type | Complete seeded per-step load trace plus exact per-appliance and household `kWh` totals |
| `HouseholdPresetName` | type | `'economical'`, `'typical'`, `'high-consumption'`, or `'high-flexibility'` |
| `HouseholdStepTrace` | type | Single-step total `Watts`/`WattHours` and per-appliance vector |
| `HouseTwinBinding` | type | Shared engine/3D room and appliance entity-to-mesh index plus occupancy periods |
| `OccupancyPeriod` | type | Site-time window with occupancy factor and occupied room IDs |
| `RoomTwinEntity` | type | Shared room entity/mesh binding record |
| `ApplianceTwinEntity` | type | Shared appliance entity/mesh binding record with rated power and HIL tier |
| `applyUserHouseholdAction` | function | Applies user device toggle, schedule edit, priority change or preset switch with event logging (`FR-LOD-06`) |
| `UserActionOutcome` | type | Immutable updated household/runtime plus logged event, or violated-constraint rejection |
| `UserHouseholdAction` | type | Discriminated user control actions (`toggle_device`, `edit_schedule`, `set_priority`, `apply_preset`) |
| `createDecisionExplanation` | function | Creates an immutable `DecisionExplanation` carrying trigger, observation, constraints, alternatives and effect |
| `validateDecisionExplanations` | function | Verifies `100%` explanation completeness and absence of orphan entity references (`AC-26`) |
| `DecisionAlternative` | type | Alternative considered alongside its explicit rejection reason |
| `DecisionControllerKind` | type | `'baseline'`, `'scheduler'`, `'oracle'`, or `'fallback'` |
| `DecisionExplanation` | type | Structured `FR-EMS-08` / `AC-26` decision explanation record |
| `DecisionForecastSnapshot` | type | Observation-only (`AC-04`) PV/load/SOC/grid/tariff snapshot captured on a decision |
| `BASELINE_DECISION_TABLE` | const | Documented condition-action-reason table for baseline dispatch (`FR-EMS-01`) |
| `createBaselineScheduler` | function | Wraps `evaluateBaselineStep` into the `Scheduler` port (`AC-04`) |
| `evaluateBaselineStep` | function | Deterministic baseline dispatch, priority load shedding with hysteresis (`AC-24`), unmet critical demand, `shedEvents` and `FR-EMS-07` surplus allocation |
| `buildHilTierCommandFromBaseline` | function | Emits a strictly bounded `<= 5V` `WokwiDownlinkCommand` carrying the step's Tier 1–3 indicator state (`06.3`, `CON-15`, `FR-EMB-08`) |
| `BaselineDecisionRow` | type | Single row of `BASELINE_DECISION_TABLE` |
| `BaselineHardwareLimits` | type | Battery SOC/power bounds and grid import/export watt limits |
| `BaselineShedState` | type | Hysteresis memory tracking currently suppressed priority classes |
| `BaselineStepDecision` | type | Step dispatch, shedding result, `shedEvents`, HIL tiers, exclusive battery request, surplus allocation and explanation |
| `BaselineStepInput` | type | Observation-bounded inputs for one baseline evaluation step |
| `BaselineSurplusAllocation` | type | Allocation of surplus PV across charge, export and curtailment with residual `Wh` check |
| `SCHEDULER_OBJECTIVE_SPEC` | const | Explicit hard constraints and weighted objective preferences (`FR-EMS-03`) |
| `planHorizonSchedule` | function | Plans feasible flexible schedules over a horizon, rejects infeasible requests with violated constraint (`AC-25`), and auto-falls back on missing/stale forecasts (`AC-12`) |
| `FlexibleTaskPlacement` | type | Scheduled step placement and score for one flexible appliance |
| `ForecastHorizonStep` | type | Public per-step forecast/observation input with optional `stale` flag |
| `ScheduleConstraintViolation` | type | Named constraint violation code when a horizon schedule is rejected |
| `SchedulePlan` | type | Verified feasible multi-step schedule, placements, battery dispatch and explanations |
| `SchedulePlanInput` | type | Horizon scheduling request with policy, limits, forecast and uncertainty margin |
| `SchedulePlanStep` | type | Single-step planned dispatch, battery request and projected SOC |
| `ScheduleResult` | type | Feasible plan, automatic baseline fallback (`AC-12`), or constraint-violation rejection (`AC-25`) |
| `SchedulerObjectiveSpec` | type | Hard constraints list and weighted optimization preference weights (`FR-EMS-03`) |
| `solvePerfectForesightOracle` | function | Searches generated realized-horizon schedule candidates via depth-first branch-and-bound (`branch-and-bound-joint-horizon-v1`), with a 250,000-node default budget; `proven_optimal` applies to that candidate set, not the complete feasible dispatch domain (`AC-11` remains pending) |
| `OracleSolverStatus` | type | `'proven_optimal'`, `'budget_bounded'`, or `'infeasible'` termination status of the oracle solver |
| `OracleSolverSummary` | type | Solver metadata (`algorithm`, `status`, explored/pruned nodes, budget, objective score, PV self-consumption kWh) |
| `PerfectForesightOracleInput` | type | Realized-trajectory inputs and optional node budget for `solvePerfectForesightOracle` |
| `PerfectForesightOracleResult` | type | Joint oracle placements, step plan and explanations with `OracleSolverSummary`, or explicit infeasibility |
| `computeComparisonInputManifestHash` | function | Computes a deterministic non-cryptographic 64-bit FNV-1a checksum over the full scenario, realized/forecast weather frames, load trace, horizon and fault (`FR-EMS-09`) |
| `formatComparisonCsv` | function | Renders paired comparison results (`AC-10`, `AC-11`) into CSV rows |
| `runPairedPolicyComparison` | function | Executes baseline, forecast scheduler (`forecastWeatherFrames` / fallback) and joint branch-and-bound oracle (`solvePerfectForesightOracle` over realized weather) on shared manifest inputs (`AC-09`–`AC-12`) |
| `ComparisonInputManifestInput` | type | Complete canonical inputs shared by a paired comparison: scenario, realized/forecast weather, load trace and horizon |
| `PairedComparisonInput` | type | Scenario, horizon, optional realized and forecast weather, seeded load trace, forecast fault and manifest identity check |
| `PairedComparisonResult` | type | Paired metrics, complete-input FNV-1a checksum, `oracleSolver` summary, oracle percentage scores, events and explanations |
| `PolicyRunMetrics` | type | `AC-10` completeness metrics (`criticalLoadUptimePct`, `unmetDemandKwh`, `curtailmentKwh`, `selfConsumptionPct`, `importCostTnd`, throughput, disruption, ledger residual) |
| `verifyModelDescriptorIntegrity` | function | Verifies ONNX artifact SHA-256 hash and AC-07 retention flag before accepting model outputs (`FR-FCT-06`) |
| `DatasetManifest` | type | Tagged synthetic dataset manifest (`provenance: 'S'`, split bounds, feature schema, checksum, `measurementClaim: false`) |
| `ForecastBaselineName` | type | `'persistence'`, `'time_of_day'`, or `'weather_driven'` |
| `ForecastHorizonMetric` | type | Per-horizon MAE, RMSE, `FR-FCT-05` conditional MAPE (`null` for low-signal windows), and baseline skill score |
| `ForecastModelDescriptor` | type | Pinned ONNX artifact metadata, preprocessing version, SHA-256 hash, retention gate, and horizon metrics |
| `ForecastPoint` | type | Single `+h` forecast prediction in `W` tagged with provenance `'F'` |
| `ForecastTarget` | type | `'pv_ac_watts'` or `'load_watts'` |
| `LoadForecastSeries` | type | Distinct typed household load forecast trajectory (`target: 'load_watts'`, `FR-FCT-01`) |
| `ModelArtifactVerification` | type | SHA-256 & AC-07 verification outcome (`ok`, `reason`) |
| `PvForecastSeries` | type | Distinct typed PV AC forecast trajectory (`target: 'pv_ac_watts'`, `FR-FCT-01`) |
| `RetentionGateEvaluation` | type | `AC-07` gate summary (`medianSkillScore > 0` and `worstHorizonRegressionPct <= 5.0`) |
| `LOAD_FEATURE_BOUNDS` | const | Physical sanity min/max bounds per load feature (`07.4`) |
| `LOAD_FEATURE_NAMES` | const | Versioned 10-element load feature ordering (`load-features-v1`) |
| `LOAD_PREPROCESSING_VERSION` | const | `'load-features-v1'` identifier |
| `PV_FEATURE_BOUNDS` | const | Physical sanity min/max bounds per PV feature (`07.4`) |
| `PV_FEATURE_NAMES` | const | Versioned 13-element PV feature ordering (`pv-features-v1`) |
| `PV_PREPROCESSING_VERSION` | const | `'pv-features-v1'` identifier |
| `buildLoadFeatureVector` | function | Builds one causal 10-float load feature vector matching Python ONNX training (`FR-FCT-03`) |
| `buildPvFeatureVector` | function | Builds one causal 13-float PV feature vector matching Python ONNX training (`FR-FCT-03`) |
| `FeatureBound` | type | Inclusive `[min, max]` feature range guard |
| `LoadFeatureInput` | type | Causal inputs required to construct one load inference row |
| `PvFeatureInput` | type | Causal inputs required to construct one PV inference row |
| `forecastLoadWeatherDrivenBaseline` | function | Causal time-of-day load baseline plus temperature cooling delta (`FR-FCT-02`) |
| `forecastPersistenceBaseline` | function | Causal persistence forecast repeating origin observed power (`FR-FCT-02`, `FR-FCT-03`) |
| `forecastPvWeatherDrivenBaseline` | function | Uncalibrated linear irradiance PV proxy baseline (`FR-FCT-02`) |
| `forecastTimeOfDayBaseline` | function | Causal trailing mean at identical local site hour strictly `<= originInstant` (`FR-FCT-02`) |
| `BaselineSeriesResult` | type | Named baseline series (`baselineName`, `points`) |
| `HistoricalObservation` | type | Timestamped `W` history entry for causal baselines |
| `evaluateModelRetentionGate` | function | Enforces `AC-07` (`medianSkillScore > 0`, `worstHorizonRegressionPct <= 5%`) |
| `scoreForecastHorizons` | function | Scores horizon MAE, RMSE, `FR-FCT-05` conditional MAPE (`n/a` below 10% non-zero series mean), and skill |
| `HorizonErrorSample` | type | Paired model and baseline prediction vs. realized step observation |
| `createModelHealthMonitor` | function | Tracks input range/missing violations, rolling drift residuals, SHA-256 integrity, stale flag, and fallback ratio (`07.4`) |
| `ModelHealthConfig` | type | Thresholds, descriptor, feature schema, and bounds for health monitoring |
| `ModelHealthMonitor` | type | Stateful read-only monitor interface recording inferences/residuals without retraining |
| `ModelHealthSnapshot` | type | Structured health telemetry payload ready for dashboard rendering (`09.1`) |
| `ModelHealthStatus` | type | `'healthy'`, `'degraded'`, `'stale'`, or `'fallback'` |
| `diagnoseScenarioFaults` | function | Attributes clear-sky vs. actual PV losses (`kWh`, severity, window, caveat, root cause) across scenarios (`07.5`) |
| `DiagnosticSeverity` | type | `'low'`, `'medium'`, or `'high'` |
| `FaultCauseKind` | type | `'cloud_cover'`, `'soiling_dust'`, `'shading_window'`, `'thermal_derating'`, `'inverter_clipping'`, `'tracker_stow_or_fault'`, or `'unexplained_underproduction'` |
| `FaultDiagnosticRecord` | type | Structured `07.5` loss attribution record with exact `kWh` lost and caveat |
| `RunFaultDiagnosisResult` | type | Complete scenario diagnosis report (`provenance: 'D'`) |
| `detectSystemAnomalies` | function | Observable-only detector flagging persistent PV underproduction, load spikes, SOC inconsistency, and calm tracker faults (`FR-ANM-01`, `FR-ANM-03`) |
| `evaluateAnomalyDetectionBenchmark` | function | Computes precision, recall, and median detection latency per fault type against `AC-08` provisional thresholds (`FR-ANM-02`) |
| `AnomalyKind` | type | `'pv_underproduction'`, `'load_spike'`, `'soc_inconsistency'`, or `'tracker_fault'` |
| `FaultTypeAccuracyMetrics` | type | Precision, recall, median latency (`h`), and `meetsAc08ProvisionalGate` summary |
| `InjectedFaultGroundTruth` | type | Ground-truth injected fault interval used solely by the `AC-08` evaluation harness |
| `ObservableDiagnosticStep` | type | Strictly observable step state (`FR-SIM-08`) consumed by `detectSystemAnomalies` |
| `SystemAnomalyRecord` | type | Anomaly alert carrying severity, evidence window, expected range, and false-positive caveat |
<!-- engine-exports:end -->

The schema is the authority; the interfaces give the engine a typed view after validation. A change
to one is reviewed with the other in the same commit (DEC-021, DEC-033).

The time functions are the axis every later phase uses (DEC-037): an instant is stored once, in UTC,
and a site day is read from the scenario's IANA zone rather than assumed to be 24 hours.

The unit functions are branded quantities (DEC-038). Power is W, interval energy is Wh, temperature
is °C and state of charge is the 0–1 fraction; kW, kWh and percent exist only behind the named
conversions above. A raw scenario number becomes a quantity only in a constructor — `watts()` for a
`_w` field, `wattsFromKilowatts()` for a `_kw` one — and `addWatts`/`addWattHours` accept one unit
only, so a power-plus-energy expression has to be resolved deliberately rather than compile as a
number. A branded number is still a number, so the guard covers arithmetic and assignment, not a
call to a constructor for another quantity; `scripts/check-units.mjs` compiles a fixture where every
mixed calculation must be refused.

Phase 02.4 adds framework-free component ports. Each model receives only its required configuration,
the current step and typed domain inputs, and returns W, Wh, temperature or SOC using canonical
types. Weather I/O is isolated behind `WeatherSource`; the scheduler sees `SchedulerObservation`
instead of the full scenario or UI state. Task 02.5 implements `createSimulationClock`: it advances
only on explicit step calls and provides a SplitMix64 random stream, versioned by DEC-043; resetting
to a seed rewinds it. Start/pause/resume/reset and playback-rate changes do not read wall time. These
interfaces do not claim that any physical model exists yet.

Task 02.6 adds `createEventJournal`. Its discriminated event types cover appliance start/stop, SOC
threshold crossings, grid outage/return, forecast updates, inverter limits and optimization actions.
Each event carries an absolute timestamp, monotonic step index, source, stable entity ID, previous and
next state, typed payload, deterministic sequence and ID. IDs derive from scenario ID, seed and append
order; the journal rejects invalid transitions and out-of-order timestamps or steps and returns frozen
snapshots. It records domain events without adding a browser store or claiming physical models.

Task 02.7 rejects negative and non-finite Wh/kWh quantities, prevents signed power from becoming
negative interval energy, and detects overflow. `clampStateOfCharge` is explicitly for calculated
battery state: it rejects non-finite candidates and invalid configured bounds, then clamps only to
that battery's validated usable window. External SOC input continues through the strict 0–1
constructor and is rejected when impossible.

The ledger is the conservation law every simulated step is settled against (DEC-039). `pv`,
`gridImport` and `batteryDischarge` are supply; `load`, `batteryCharge`, `gridExport`,
`conversionLoss`, `batteryLoss` and `standbyLoss` are demand. Every term is a non-negative
`WattHours` magnitude and the direction is in the name, so a reversed flow changes its term rather
than its sign; the residual is the only signed number and is a plain `number`, not an energy.
`balanceStep` reports, `assertBalanced` throws with the step index, and `inverterConversionLoss`
computes one of the three losses from a declared efficiency instead of leaving it as a free
parameter. The identity, its tolerance and its limits are in [the energy balance](energy-balance.md).

## 2 · Application configuration surface

These modules are the application-level API: the four layers, the resolved configuration, the
settings boundary, runtime state and the route registry. They are imported by the route shell and by
the tests, never by the engine.

<!-- config-exports:start -->
| Export | Kind | Contract |
| --- | --- | --- |
| `DEFAULT_SCENARIO_ID` | const | `'tunis-typical-v1'`; which scenario boots the application |
| `DEFAULT_SCENARIO_SOURCE` | const | `scenarios/tunis-typical-v1.json`; the source label quoted in errors |
| `DEFAULT_SETTINGS` | const | Frozen initial presentation settings; installation values never default here |
| `SETTINGS_SCHEMA_VERSION` | const | `1`; a settings document from another version is discarded |
| `SETTINGS_STORAGE_KEY` | const | `dar-chams.settings.v1`; the storage key phase 09 will use |
| `MotionPreference` | type | `'system'` or `'reduced'` |
| `UserSettings` | type | Settings schema version and the presentation block |
| `SettingsLoad` | type | The usable settings, the issues found and whether the parser recovered |
| `parseUserSettings` | function | Validates stored settings and never throws; unreadable values fall back with a reason |
| `ResolvedConfiguration` | type | Source, deeply frozen scenario, presentation preference and engine identity |
| `ResolveInput` | type | Scenario document, source label and optional stored settings |
| `resolveConfiguration` | function | Applies precedence without merging; throws `ConfigError` on any issue |
| `RuntimeStatus` | type | `'idle'`, `'running'` or `'paused'` |
| `RuntimeState` | type | Status, step index, simulated instant and speed multiplier |
| `createRuntimeState` | function | Derives the runtime state from a resolved configuration; never an input |
| `CONFIGURATION` | const | The boot scenario, resolved at module load so an invalid one stops the build |
| `SCENARIO_SCHEMA_SOURCE` | const | `scenarios/scenario.schema.json`; the schema the validator compiled |
| `scenarioValidator` | const | The compiled validator shared by startup, tests and check scripts |
| `PRIMARY_ROUTES` | const | The six route descriptors behind navigation and the overview index |
| `PrimaryRoute` | type | Href, label, title, summary, phase and requirement references |
<!-- config-exports:end -->

## 3 · What is not public

- Internal helpers in `packages/engine/src/config/` that are not re-exported by `src/index.ts`:
  their names may change without a decision.
- Test fixtures and `*.test.ts` files.
- The Ajv configuration, the schema file and the exact error vocabulary. The codes are stable
  identifiers for checks, but the wording of a message may improve.
- Anything in `src/app/` or `src/components/`: routes and components are application structure, not
  an API for other code to import.

The engine is pre-1.0, so a breaking change is permitted, but it is a decision-log entry and an API
diff in the same commit, not a silent rename.

## 4 · The check

`scripts/check-docs.mjs` parses `packages/engine/src/index.ts` and every non-test module in
`src/lib/config/` plus `src/lib/routes.ts`, and compares the export sets with the two tables above.
An export without a row, a row without an export and a duplicate row each fail `npm run check`. The
generated data dictionary covers field-level detail; this document covers the callable surface.
