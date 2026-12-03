# Dar Chams roadmap adoption

| Field | Value |
| --- | --- |
| Version | 2.1.0 |
| Date | 2026-12-03 |
| Phase | Phase 05/06 engine behavior has been verified; the owner reports manual Wokwi/application verification on 2026-12-03. Checklist v1.6.0 records AC-09, AC-10, AC-12, and AC-23–25 as Met. AC-11 remains Pending because the oracle does not prove a global upper bound; AC-26 and application/twin integration remain future UI work. Phase 07 engine work may proceed with these gates tracked |
| Authority | [Dar Chams Final Prototype (v2.3)](../Dar%20Chams%20-%20The%20final%20prototype.html), [requirements](requirements.md), [acceptance checklist](acceptance-checklist.md) |
| Decision | DEC-041–DEC-055 |

The Dar Chams roadmap adds useful specificity to the existing project: physical PV geometry and plane-of-array irradiance, weather inputs and uncertainty, battery voltage and aging, tracker energy cost, explicit load priority thresholds, and a clearer evidence package. This crosswalk admits those ideas at the existing phase gates. It does not mark planned features as implemented or silently change the signed acceptance targets. The checklist remains authoritative, and its author-bound digest is renewed when acceptance evidence is added; its earlier use of Helios in the claim-gate wording refers to this same project and prohibition.

## Keep from the existing project

- The deterministic, offline-capable TypeScript engine remains the source of truth. The root package and repository, `@dar-chams/engine`, static export, IndexedDB direction, scenario schema, provenance register, append-only decision log, signed acceptance checklist and machine checks remain in place.
- The app remains simulation-first. No real plant is monitored or controlled, weather services remain optional, and sensor or Wokwi observations never become measurements of PV or battery state by implication.
- The existing task IDs and phase gates remain the schedule. The Dar Chams roadmap enriches their definitions; it does not replace evidence already recorded for phases 00, 01, 02.1–02.7 or 03.1–03.7. Task 02.4 establishes UI-free typed component ports; task 02.5 adds a deterministic fixed-step clock and seeded random stream; task 02.6 adds deterministic, typed state-transition events; task 02.7 guards finite/non-negative energy and keeps calculated battery SOC inside its usable window; task 03.1 makes PV geometry explicit in validated scenarios; task 03.2 calculates site-local solar position and events; task 03.3 provides optional external weather and visible offline fallback; task 03.4 estimates panel-plane irradiance with a named approximation; task 03.5 estimates cell temperature and applies an explicit linear temperature and system derate; task 03.6 calculates PV DC and inverter AC output, interval energy and clipping losses; task 03.7 keeps shading and soiling as explicit scenario controls and proves their repeatable impact. Production-run coordination and the event timeline UI remain future integration work.

## Task-ID crosswalk: original schedule vs. Final Prototype (v2.3)

`Dar Chams - The final prototype.html` (v2.3) reorganised Phase 03 around active single-axis tracking, expected-vs-actual loss attribution, and offline-first weather, moving live browser Open-Meteo wiring to Phase `07.1`. Because the repository had already completed the initial `03.1–03.8` deliverables (including the headless `Open-Meteo` adapter under `DEC-048` and the 12-day PVGIS `AC-06` comparison), both task numberings map cleanly as follows:

| Original schedule / validation doc | Final Prototype (v2.3) | Status & implementation note |
| --- | --- | --- |
| `03.1` Installation geometry (fixed default) | `03.1` Installation geometry (`fixed`, `single_axis_roof`, `dual_axis_ground`) | **Done.** Schema/invariants extended with mounting mode, angle limits, deadband, stow, and actuator power (`tunis-tracking-v1.json`). |
| `03.2` Solar position (SunCalc) | `03.2` Solar position | **Done.** `solarPositionAt` and `solarDayForSiteDate`; `AC-05` fixtures in [`solar-validation.md`](solar-validation.md). |
| `03.3` Headless Open-Meteo + cache + synthetic fallback (`DEC-048`) | `03.3` Synthetic/cached weather loader + `07.1` Live Open-Meteo adapter | **Engine port done (`03.3`), browser wiring in `07.1`.** `createOpenMeteoWeatherSource` and `AC-22` fallback/balance tests already live in `@dar-chams/engine`; Phases `03`–`04A` run offline on synthetic/cached fixtures while `07.1` connects live HTTP + persistent IndexedDB caching in the UI. |
| `03.4` Isotropic POA + `03.5` NOCT panel temperature | `03.4` Dynamic POA irradiance & cell temperature | **Done.** `calculatePlaneOfArrayIrradiance` accepts dynamic tracker tilt/azimuth; `estimatePanelTemperature` + `calculateTemperatureDerate`. |
| `03.6` PV DC / Inverter AC output + clipping (`DEC-051`) | `03.5` PV power & expected-vs-actual loss breakdown | **Done.** `calculatePvOutput`, `calculateInverterOutput`, `estimateClearSkyIrradiance`, and `calculatePvSystemStep` emit expected clear-sky baseline and attributed loss components. |
| `03.7` Shading & soiling scenarios (`EXP-001`, `DEC-052`) | `03.6` Shading and soiling scenarios | **Done.** `tunis-dust-v1.json`, `run-pv-loss-experiment.mjs`, [`shading-soiling-validation.md`](shading-soiling-validation.md). |
| `03.8` Tracker reservation (`DEC-053`) + fixed-tilt PVGIS `AC-06` | `03.7` Active solar tracking + `03.8` Tracking validation | **Done.** `AC-06` Met (`4.9919%` <= `15%` in [`pvgis-ac-06-validation.md`](pvgis-ac-06-validation.md)); `DEC-054` admitted `resolveTrackerOrientation` (`03.7`) and `EXP-002` fixed-vs-tracking validation (`03.8`, [`tracking-validation.md`](tracking-validation.md)). |

## Adopt into the existing gates

Tasks 03.1–03.7 are complete at component scope. Task 03.1 uses scenario geometry as the authority: site latitude/longitude/altitude, total array
nameplate DC capacity at STC, module count, panel tilt from horizontal and compass azimuth clockwise
from true north. An absent shading profile means no scheduled shading; when present its daily
recurring, non-overlapping windows use the site timezone and declare their own loss fraction.
Tracking is a discriminated opt-in: fixed arrays require
`enabled: false, axes: 0`; enabled tracking requires one or two axes. No geometry is hardcoded in
the physics engine, and these inputs do not claim the later irradiance or production models exist.

Task 03.2 adds SunCalc 2.1.4 to the engine and exposes apparent sun elevation/azimuth plus
site-local sunrise, solar noon and sunset as absolute instants. Real IANA-zone day bounds and the
offsets on each side of a DST transition determine event membership. Polar day/night return an
explicit status and null rise/set times. Three independent published city/date fixtures, both Paris
DST transitions and Tromsø solstices pass in [`solar-validation.md`](solar-validation.md). This
implements sun geometry only; irradiance conversion and PV yield remain later tasks.

Task 03.3 exposes Open-Meteo as an optional, injectable forecast source. It requests UTC hourly air
temperature, shortwave radiation, direct/diffuse irradiance and wind, validates all values before
mapping them to the simulation grid, and saves only complete snapshots through a caller-owned cache
port. If the provider fails, a complete cache match is used; otherwise a seed-and-site deterministic
synthetic series is returned. The result includes a visible fallback record with the failure reason.
Scenario validation requires synthetic fallback to remain available. The adapter is headless and
offline-safe; application-level persistent cache wiring and a full simulation coordinator remain
future integration work, as recorded in [`weather-validation.md`](weather-validation.md).

Task 03.4 implements the isotropic-sky transposition equation from the accepted proposal: beam
irradiance is projected by the sun-to-panel incidence angle, diffuse irradiance uses the isotropic
sky view factor, and ground reflection uses albedo 0.2 by default. Callers can override the explicit
albedo assumption. Cloud influence is represented in weather GHI/DNI/DHI and is not multiplied a
second time. The API returns component terms and labels this simplified result as approximation
class S. Tests cover orientation, cloudier irradiance, horizontal and back-facing planes, night and
invalid numeric inputs. The formula and its limitations are recorded in
[`irradiance-validation.md`](irradiance-validation.md).

Task 03.5 uses configured NOCT in the linear model `Tcell = Tair + (NOCT−20)·POA/800` and applies
the configured power temperature coefficient around the 25 °C STC reference. A separate, explicit
system-derate input multiplies that temperature factor; it is not hidden inside availability,
soiling, mismatch or shading. Both outputs are labeled as class-S estimates. The simple thermal
model omits wind and mounting corrections because scenarios do not yet declare module-height wind
or mounting data. Formula, tests and limitations are recorded in
[`panel-temperature-validation.md`](panel-temperature-validation.md).

Task 03.6 now composes the modeled POA irradiance, configured NOCT and temperature coefficient,
explicit system derate, soiling, mismatch, optional site-local shading and availability into DC power
and step energy. The inverter stage applies efficiency, enforces the AC rating, and separates
conversion loss, DC-side clipping loss and standby energy. A clip-disabled over-rating input fails
closed instead of exceeding the hardware rating. The energy ledger has a separate clipping term
(DEC-051). These headless models are ready for a later run coordinator; no completed PV production
simulation or UI loss breakdown is claimed yet. Details and limits are in
[`pv-output-validation.md`](pv-output-validation.md).

Task 03.7 uses the existing `pv.soiling_loss` and recurring site-local shading windows as explicit
scenario controls; no random penalty is added to the PV model. `EXP-001` holds all other PV settings
fixed and applies a four-step fixed irradiance fixture, replaying the controlled variation twice.
Increasing soiling from 2% to 12% and applying 50% shading for one interval reduces modeled DC and
gross AC energy by 21.429%. The per-step factors, source/config hashes and exact outputs are written
to ignored `runs/exp-001/summary.json`; method and limits are in
[`shading-soiling-validation.md`](shading-soiling-validation.md). This response fixture does not
claim a full weather-driven week or annual-yield calibration.

Task 03.8 reserves tracking as a Should item (FR-PV-09). Fixed tilt remains the v1 default; the
scenario keeps explicit tilt and azimuth inputs and all shipped scenarios keep tracking disabled.
No tracker geometry, stow behavior, actuator energy, or tracking net-gain calculation is implemented
or permitted into the MVP path before AC-06 is accepted. The 12-day 2023 PVGIS comparison records
4.9919% mean absolute daily-energy bias, below the 15% threshold, with no individual day exceeding
15%. Thus the numeric fixed-tilt yield criterion is met; `AC-06` is recorded as **Met** in the signed
checklist (`v1.3.0` / `v1.4.0`, `DEC-054`). See
[`tracker-reservation.md`](tracker-reservation.md), the [PVGIS validation report](pvgis-ac-06-validation.md),
and DEC-053.

| Dar Chams addition | Existing home | Admission rule |
| --- | --- | --- |
| POA irradiance, IAM, NOCT cell temperature, soiling growth and rain reset | Phase 03; FR-PV-03–08 and AC-05 | Task 03.4 implements simplified isotropic POA transposition; task 03.5 implements `Tcell = Tair + (NOCT−20)·POA/800` and the configured linear Pmax coefficient about 25 °C, with an explicit separate system-derate input. Albedo 0.2 is an explicit overrideable candidate default. The charter's NOCT 45 °C, temperature coefficient −0.004/°C, IAM `clamp(1−0.05·(1/cos θ−1), 0, 1)`, and 3% wiring/mismatch loss are not universally assumed; each must remain configured or separately validated. Guard grazing incidence and distinguish implemented formulas from calibrated model choices; benchmark daily AC yield against PVGIS within the existing acceptance tolerance. Daily soiling growth and a 2 mm rain reset remain adjustable scenario assumptions, not universal constants. |
| Battery voltage curve, charge/discharge efficiency, cutoff and aging | Phase 04; FR-BAT-01–07 and the energy ledger | Keep the energy-bucket state as the accounting authority. The reference's 0.005% capacity fade per equivalent full cycle and 8% off / 15% recovery thresholds are candidate assumptions only. Add a voltage curve or cutoff only as an explicit derived/observed state with configured chemistry data, bounded behavior and tests; capacity fade must not create or destroy energy inside a step. |
| Tracker geometry, fixed/one-axis/two-axis comparison and motor energy | Phase 03 geometry and phase 06 policy; FR-PV-09; DEC-053 | Deferred until AC-06 is accepted. Fixed tilt is the only v1 behavior. Any later tracker model needs explicit geometry, bounded stow behavior, actuator energy in the ledger, and paired net-yield comparison; the reference's 30°/±60°/0.5°/s/30 W/2 W values remain unaccepted candidates. |
| Priority tiers, 40/30/15/8% example thresholds, hysteresis and reason codes | Phase 05 appliance states and phase 06 controller | Treat the percentages as candidate values from the reference, not accepted defaults. The reference adds 10 percentage points of hysteresis and minimum on/off times; those values also need review against battery reserve, load continuity and acceptance targets. Preserve FR-SIM-06 transitions and log the reason for each action. |
| Forecast shift, selective shedding and policy comparison | Phase 06; DEC-009 and DEC-013 | Preserve the rule baseline, forecast-aware scheduler and a perfect-foresight oracle on identical inputs. The current branch-and-bound solver proves optimality only over its generated candidate set; keep AC-11 Pending until the complete feasible dispatch domain is covered. Forecast changes may influence actions only through explicit, replayable policy inputs. |
| Coursework targets, evidence E1–E9, risk table, glossary and defense deck | Phase 10–11 and final report | Add as report artefacts after the underlying experiment has passed its acceptance gate; do not substitute presentation material for raw run evidence. |
| PWA, chat, Telegram and expanded what-if features | Existing scope tiers and phases 09–16 | Keep outside the core gate unless an explicit scope decision admits them. The current local-first, offline and no-paid-service constraints remain binding. |

## What is not adopted as a project fact

The reference roadmap is a proposal, so its example thresholds, component formulae, hardware behaviors, performance targets and feature list are not evidence that those behaviors exist. The signed acceptance checklist and requirements register stay authoritative. A proposed addition that changes a threshold, requirement, scope boundary, provenance class or energy-balance term needs a new decision and the corresponding checker updates before it can become a gate.

The two source HTML files are kept at the repository root for review: [charter](../Dar_Chams_Charter.html) and [roadmap](../Dar_Chams_Roadmap.html). The existing expanded roadmap remains the authoritative task-by-task engineering schedule.
