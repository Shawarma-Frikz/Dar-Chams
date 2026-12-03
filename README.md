# Dar Chams

**A simulation-first residential solar microgrid and energy-management digital twin.**

> Dar Chams (دار شمس), the house of the sun, is a simulation-first residential solar microgrid and energy-management digital twin. It models a virtual installation — photovoltaic array, battery storage, grid connection and a configurable household — inside a deterministic TypeScript engine, then compares a transparent rule-based controller against a forecast-aware scheduler that predicts generation and demand, coordinates flexible loads, protects battery reserve and explains every decision. The first release runs entirely in a browser against simulated telemetry and public weather data; no physical plant is monitored or controlled. Physical ESP32 and sensor integration is a later extension that must connect through the same observation and actuation contracts without rewriting the energy-management rules.

This paragraph is canonical. It is repeated verbatim in [`docs/00-scope-brief.md`](docs/00-scope-brief.md) §1 and [`docs/report/01-product-statement.md`](docs/report/01-product-statement.md). It must never claim that a real installation is being controlled.

## Status

- **Phase 00 — project definition: complete (00.1–00.8).** Scope brief, requirements register (85 FR, 11 NFR, 15 constraints, 10 external dependencies), decision log (DEC-001–DEC-055), simulation-truth contract with a 101-metric register, signed acceptance checklist (37 criteria; `AC-01`, `AC-02`, `AC-03`, `AC-04`, `AC-05`, `AC-06`, `AC-21`, and `AC-22` Met in signed v1.5.0), and four validated scenarios are in `docs/` and `scenarios/`.
- **Embedded HIL track reconciled 2026-12-01** (DEC-026, DEC-055, CON-15): a simulated ESP32 with sensors and strictly `<= 5V` low-voltage proxy outputs (tracking servo and Tier 1–3 indicators) connected via Wokwi and MQTT into the same application.
- **Phase 08 is next (v2.3); Phases 05–07 engine/browser work present (`AC-07`, `AC-08`, `AC-11`, `AC-26` remain Pending).** The owner reports completing manual Phase 05/06 verification in Wokwi and the application/engine paths (2026-12-03). The signed checklist (`v1.6.0`) records AC-09, AC-10, AC-12, and AC-23–AC-25 as Met. AC-11 remains pending because the oracle does not prove a global upper bound; AC-26 remains pending for Phase 09 timeline integration; AC-07 and AC-08 await owner acceptance review of Phase 07 deliverables. [Dar Chams - The final prototype.html](Dar%20Chams%20-%20The%20final%20prototype.html) is the active roadmap; see [`docs/roadmap-adoption.md`](docs/roadmap-adoption.md) and the [acceptance checklist](docs/acceptance-checklist.md).
- **Dar Chams identity and repository identifiers (DEC-040, DEC-041).** The app, npm packages, engine manifest, settings key and GitHub links now use Dar Chams identifiers. The interface follows the name, Arabic form, doorway-and-sun mark, accessible day/night colour system and four self-hosted font families in the [identity charter](Dar_Chams_Charter.html) and [implementation contract](docs/identity.md).
- **Phase 01 — toolchain and scaffold: complete.** Task 01.1 is complete: MIT licence (DEC-029), ignore and editor rules, and branch and commit conventions (DEC-030). Task 01.2 is complete: Node 26.13.1 (`.nvmrc`, `engines.node >=26.0.0 <27`) and npm 11.20.0 pinned with `engine-strict`, exact versions, a committed lockfile and a recorded browser/hardware baseline (DEC-031, DEC-036). Task 01.3 is complete: a six-route Next.js 16 shell with a static export, strict TypeScript, ESLint and Prettier, and the `@dar-chams/engine` workspace package that keeps simulation out of the interface (DEC-032). Task 01.4 is complete: four configuration layers with distinct failure policies, an Ajv-validated scenario contract with relational invariants and unit auditing, and a startup that refuses an invalid scenario with a field, a value and a fix (DEC-033). Task 01.5 is complete: six quality gates, an aggregate `verify` that ends in the production build, and a CI workflow on Linux and Windows that `check-ci` holds to the same gate list (DEC-034). Task 01.6 is complete: a documentation convention that turns six module READMEs, API notes, a generated data dictionary, an experiment log and a changelog into checked artefacts, with `check-docs` (DEC-035).
- **Local runtime note:** CI enforces the exact `.nvmrc` pin (`26.13.1`); local development on Windows 11 with Node `v26.12.1` (satisfying `>=26.0.0 <27`) and `npm` `11.20.0` (via `npm.cmd`) passes `check:runtime`, `npm ci`, and `npm run verify`.
- **Phase 02 — system model: complete (`AC-01`, `AC-02`, `AC-04` Met in signed checklist v1.5.0; extended to storage and outages in Phase 04).** The phase includes the timezone-aware fixed-step grid, branded W/Wh/°C/SOC units, deterministic clock and event journal, typed component ports with compile-time/runtime observability isolation (`AC-04`), and numerical guards. The energy ledger has ten terms including separate inverter clipping loss (DEC-051); `check-balance` settles 1,416 reference steps across the 4 scenarios and verifies daily cumulative closure within `±0.1 Wh` (`1e-4 kWh`, `AC-01`), and `replay.test.ts` proves identical 3-run replay across all 4 scenarios (`AC-02`). The complete test suite currently runs 158 tests across 24 files.
- **Phase 03 — solar generation, tracking & synthetic weather: complete at component scope (`03.1–03.8`, DEC-046–DEC-054).** The headless engine models fixed, `single_axis_roof`, and `dual_axis_ground` geometry, SunCalc solar position (`AC-05`), offline synthetic/cached weather plus the headless Open-Meteo adapter (`AC-22`, with live browser wiring scheduled in `07.1`), dynamic POA irradiance and NOCT cell temperature, PV DC/inverter AC outputs with expected clear-sky baseline and loss attribution, controlled shading/soiling (`EXP-001` in [`docs/shading-soiling-validation.md`](docs/shading-soiling-validation.md)), 12-day fixed-tilt PVGIS validation (`4.9919%` bias, `AC-06` Met in [`docs/pvgis-ac-06-validation.md`](docs/pvgis-ac-06-validation.md)), and fixed-vs-single-axis tracking validation (`EXP-002` in [`docs/tracking-validation.md`](docs/tracking-validation.md)).
- **Phase 04 — battery, inverter, grid & storage: complete (`04.1–04.5`, `AC-03` Met in signed checklist v1.5.0).** Resolves nominal/usable capacity and `effectiveMaxSoc` consistency across schema invariants and runtime storage (`resolveBatterySpec`), settles charge/discharge SOC (`%`) and stored/usable energy (`kWh`/`Wh`) with square-root round-trip efficiency, power clamping, and strict mutual exclusion at model and dispatch boundaries (`calculateBatteryStep`, `assertExclusiveBatteryDispatch`), models inverter clipping/conversion/standby losses, grid import/export limits, `off_grid` / islanded outage transitions (`grid-outage` / `grid-return`), and `FR-GRD-03` unverified tariff gating (`calculateGridExchange`, `evaluateTariffCosts`), closes the 10-term ledger via `settleMicrogridStep`, and passes the 50 seeds × 10,000 steps `AC-03` invariant suite with `0` violations.
- **Phase 04A — rough vertical slice (`04A.1–04A.4`): complete (owner-confirmed interactive Wokwi loop and 60-second capture, 2026-12-02).** Headless 24h vertical-slice coordinator (`runVerticalSlice24h`) combines SunCalc, active PV tracking, `03.5` loss breakdown, battery kWh/SOC, and a 3-tier load dummy on Overview (`/`), with Recharts loss charting, React Three Fiber + Drei 3D cutaway (plus 2D `<svg>` fallback), PlatformIO + Wokwi ESP32 `<= 5V` HIL bridge (`embedded/`), and offline replay (`fixtures/wokwi-04a-60s.jsonl` + `fixtures/wokwi-04a-60s.meta.json`, 10 frames across `175–193 s`). `AC-36` stays `Pending` for Phase 11/12 bench-safety scope.
- **Phase 05 — residential household & appliance model (`05.1–05.5`): engine behavior verified; AC-23 Met.** Provides shared room/appliance `entityId` ↔ `meshId` bindings and occupancy schedules (`buildHouseTwinBinding`, `FR-LOD-01`), the 9-appliance `CORE_APPLIANCE_CATALOGUE`, all four validated household presets, deterministic seeded traces with exact component totals (`FR-LOD-04`), strict six-state appliance machines with non-interruptible cycles and `minOnSteps`/`minOffSteps` holds (12,000 randomized `AC-23` attempts), Tier 1–3 classification, and validated user action APIs. Household controls and shared binding are not yet wired to the application/twin UI.
- **Phase 06 — energy management, load shedding & optimization (`06.1–06.5`): core engine verified; formal closure is partial.** AC-09, AC-10, AC-12, AC-24, and AC-25 are Met in the signed checklist; the owner also reports manual Wokwi/application verification. The engine includes deterministic baseline dispatch, hysteretic priority shedding, HIL tier-command construction, 220 randomized scheduler feasibility scenarios, fallback, complete explanation records, and 12 paired comparisons. AC-11 remains Pending: the branch-and-bound solver proves optimality over its generated candidate set, not the complete feasible dispatch domain. AC-26 remains Pending until the Phase 09 timeline consumes the explanation records. The Phase 06 policy/HIL outputs are not yet wired into the application UI.
- **Phase 07 — live weather, forecasting, fault diagnostics & ML (`07.1–07.5`): implementation verified; AC-07 and AC-08 sign-off pending.** Wires the live Open-Meteo adapter into the browser with persistent `IndexedDB` snapshot caching and graceful offline / HTTP `429` rate-limit fallback (`src/lib/weather/indexeddb-weather-cache.ts`, `AC-22`), scores strictly causal `persistence`, `time_of_day`, and `weather_driven` baselines before training (`FR-FCT-02`, `FR-FCT-03`), exports pinned `scikit-learn` `GradientBoostingRegressor` PV (`+60.80%` median skill vs `time_of_day`) and Load (`+47.47%` median skill) ONNX models over chronological `100%` synthetic splits (`models/registry.json`, [`docs/model-card-pv.md`](docs/model-card-pv.md), [`docs/model-card-load.md`](docs/model-card-load.md)) loaded in-browser via pinned `onnxruntime-web@1.31.1` with SHA-256 verification (`FR-FCT-06`), exposes read-only drift/bounds/stale health telemetry (`07.4`), and implements `"what went wrong"` clear-sky vs. actual `kWh` fault attribution (`tunis-dust-v1.json` + shaded scenarios) and observable `AC-08` anomaly evaluation (`07.5`) surfaced on `/forecasts` and `/analytics`. Phase `08` (full 3D digital twin) is next.

## What this is

- A configurable virtual installation: PV array, inverter, battery, grid connection and a household of individually modelled appliances.
- A deterministic energy engine whose runs are reproducible from a scenario, a seed and a data set.
- Two controllers compared on identical inputs: a rule-based baseline and a forecast-aware scheduler.
- An inspectable interface: 2D system map, 3D cutaway twin, energy charts, decision and alert timeline.
- An embedded sensing node: ESP32 firmware simulated in Wokwi, publishing schematised telemetry through MQTT, with four explicit source modes (Scenario, Wokwi, Physical, Replay).
- A validation harness: PV yield benchmarked against PVGIS, forecasts scored against naïve baselines, and policies compared on paired runs. The current oracle is optimal over its generated schedule candidates; the global perfect-foresight upper-bound acceptance remains pending (AC-11).

## What this is not

- **Not a controller for a real installation.** No plant is monitored or actuated, and no real load is switched; the embedded node senses and displays.
- **Not a metered energy audit.** Every value describing the installation is simulated, forecast or derived, and is labelled as such. Only three bench channels can ever carry class M, and they describe the room, not the plant.
- **Not a hardware project first.** The ESP32 is simulated before it is built, and the build is a bench node with sensors and an indicator, never plant wiring.
- **Not an "AI dashboard".** Rules are called rules; learned models are kept only if they beat a named baseline.

## Stack

| Layer | Choice |
| --- | --- |
| Application | Next.js 16 App Router + React 19 + TypeScript 5.9 (strict) |
| Styling | Tailwind CSS 4, with the graphic-charter palette as `@theme` tokens; shadcn/ui used selectively |
| Simulation engine | TypeScript, headless-capable, runs in a Web Worker in the browser |
| Configuration | JSON Schema 2020-12 validated by Ajv 8.20.0 inside the engine; defaults, scenario, settings and runtime state kept as separate layers |
| 3D twin | Three.js via React Three Fiber + Drei; 2D map as the authoritative fallback |
| Charts | Recharts, fed from stored run records |
| Solar position | SunCalc (or a validated equivalent) |
| Weather | Open-Meteo forecast + ERA5 archive, cached, synthetic fallback |
| ML experiments | Python + scikit-learn (Colab), exported to ONNX, run with onnxruntime-web |
| Embedded node | ESP32 DevKit v1 firmware built with PlatformIO, simulated in Wokwi for VS Code |
| Telemetry | MQTT over a free public broker for synthetic data, local Mosquitto for the bench, validated by a Node adapter |
| Persistence | IndexedDB, local-first |
| Tests | Vitest 5 + fast-check 4, unit and property tests over the TypeScript sources; Playwright from phase 08 |
| CI | GitHub Actions on `ubuntu-latest` and `windows-latest`; Node from `.nvmrc`, `npm ci`, one step per gate |
| Hosting | Vercel Hobby or static-compatible hosting |

Rationale and rejected alternatives: [`docs/decision-log.md`](docs/decision-log.md).

## Runtime and support

| Requirement | Value |
| --- | --- |
| Node | 26.13.1 (Active LTS "Lithium"), `engines` `>=26.0.0 <27`, pinned in [`.nvmrc`](.nvmrc) |
| npm | 11.20.0 exactly, the npm bundled with Node 26.13.1, declared in `packageManager`; `.npmrc` enforces `engine-strict` and exact versions |
| Install | `npm ci` from the committed lockfile; a wrong Node line is refused with `EBADENGINE` |
| Checks | `npm run check` runs twelve register checks; `npm run verify` adds type-check, lint, format check, tests and the production build |
| Commands | `npm run dev` (port 3000), `npm run build` (static export in `out/`), `npm run preview` (server for that export, port 4173), `npm run test` (Vitest), `npm run verify` (every gate) |
| Browsers | Chrome/Edge latest two (gated); Firefox, Safari 17.4+ (supported); no WebGL2 falls back to the 2D map |
| Hardware | 4 cores, 8 GB RAM, 1920×1080, WebGL2; minimum 2 cores, 4 GB |

Full baseline, performance budgets and failure messages: [`docs/runtime-support.md`](docs/runtime-support.md).

## Quality gates

Every command runs from the repository root. A clean clone runs the first; CI runs the same six gates on every push to `main` and every pull request, on Linux and Windows.

| Gate | Exact command |
| --- | --- |
| Registers, configuration, documentation and the CI contract | `npm run check` |
| Type-check | `npm run typecheck` |
| Lint | `npm run lint` |
| Format | `npm run format:check` |
| Unit and property tests | `npm run test` |
| Production build | `npm run build` |

`npm run verify` runs those six in that order and stops at the first failure, so a red test, lint error or formatting drift never reaches a build. `npm run test:watch` keeps Vitest open while editing. The workflow lives in [`.github/workflows/ci.yml`](.github/workflows/ci.yml); `node scripts/check-ci.mjs`, part of `npm run check`, proves it uses `npm ci`, the `.nvmrc` Node line, commit-pinned actions and one step per gate. Design, the demonstrated failure path and what is not covered: [`docs/quality-gates.md`](docs/quality-gates.md).

## Repository layout

```text
.
├── docs/                       Phase 00 deliverables and the report seed
│   ├── 00-scope-brief.md
│   ├── acceptance-checklist.md
│   ├── identity.md
│   ├── roadmap-adoption.md
│   ├── api.md                  Engine and application exports, with their contracts
│   ├── configuration.md        The four layers, startup validation, what the check proves
│   ├── conventions.md          Licence, branches, commits, what enters Git
│   ├── data-dictionary.md      Scenario fields, generated from the schema
│   ├── data-provenance.md      Simulation truth, labelling rules, generated register
│   ├── decision-log.md
│   ├── documentation.md        The documentation contracts and what the checker proves
│   ├── energy-balance.md       The step ledger, its sign convention, tolerance and proof
│   ├── experiment-log.md       Ten-field records, one per question
│   ├── metric-register.json    Every displayable value: class, unit, source, gate
│   ├── quality-gates.md        The six gates, CI, the demonstrated failure path
│   ├── requirements.md
│   ├── runtime-support.md      Pinned runtime, browsers, hardware, budgets
│   └── report/
│       └── 01-product-statement.md
├── .github/
│   └── workflows/
│       └── ci.yml              Six gates on ubuntu-latest and windows-latest
├── embedded/                   Phase 04A.3 PlatformIO + Wokwi ESP32 <= 5V bench rig & firmware (hardening in Phase 11)
├── fixtures/                   Phase 04A.4 offline JSONL replay fixture and capture provenance metadata
├── packages/
│   └── engine/                 @dar-chams/engine — the simulation boundary, no React or DOM
│       ├── package.json
│       ├── README.md           Purpose, inputs, outputs and tests for the engine module
│       └── src/
│           ├── balance/        Ten-term step/daily ledger, tolerance, tests
│           ├── battery/        Active battery spec resolver & model with mutual exclusion (04.1–04.3)
│           ├── config/         Validator, invariants, units audit, issue model, tests
│           ├── ems/            Baseline controller, scheduler, oracle, explanations, comparisons (06.1–06.5)
│           ├── household/      Shared twin bindings, presets, load traces, state machine, actions (05.1–05.5)
│           ├── simulation/     Component ports, clock, event journal, vertical slice, replay tests
│           ├── solar/          Solar geometry, POA, NOCT, PV/inverter, tracker, tests
│           ├── time/           Instants, IANA zones, site days, step grids, tests
│           ├── units/          Interval energy conversion, its display scales, tests
│           ├── weather.ts      Open-Meteo adapter, cache port, synthetic fallback
│           └── index.ts
├── scenarios/
│   ├── README.md               Scenario contract, conventions, tariff policy
│   ├── scenario.schema.json    JSON Schema for every scenario
│   ├── tunis-typical-v1.json   Default simulation scenario
│   ├── tunis-offgrid-v1.json   Off-grid autonomy variant
│   ├── tunis-dust-v1.json      Heavy-soiling variant
│   └── tunis-tracking-v1.json  Single-axis roof tracking variant
├── scripts/
│   ├── check-acceptance.mjs    Signed checklist: targets, references, digest
│   ├── check-balance.mjs       Step/daily ledger identity, tolerance, reference dispatch
│   ├── check-ci.mjs            Workflow structure and the gate list it must match
│   ├── check-config.mjs        The four failure classes, units, layer boundaries
│   ├── check-decisions.mjs     Decision log: index/body sync, topics, references
│   ├── check-docs.mjs          Module contracts, API tables, dictionary, log, changelog
│   ├── check-provenance.mjs    Metric register, class rules, generated tables
│   ├── check-requirements.mjs  Register structure, dependencies, wording
│   ├── check-runtime.mjs       Node/npm pins, workspaces, overrides, lockfile
│   ├── check-time.mjs          Step counts, site days, DST transitions, unit scales
│   ├── check-units.mjs         Branded units, scale crossings, SOC fractions, tsc type guard
│   ├── fixtures/               The deliberately mixed-unit file the guard compiles
│   ├── README.md               What each script proves and what it may write
│   ├── run-pv-loss-experiment.mjs  EXP-001 shading/soiling paired experiment
│   ├── run-tracking-validation.mjs EXP-002 fixed vs. single-axis tracking comparison
│   ├── serve-static.mjs        Serves the static export for `npm run preview`
│   └── validate-scenarios.mjs  Runs the engine validator over every scenario
├── src/
│   ├── app/                    Layout, six routes, palette tokens, icon, 404
│   │   └── README.md           Purpose, inputs, outputs and tests for the route shell
│   ├── components/             Header, navigation, page intro, planned items, references
│   │   └── README.md           Purpose, inputs, outputs and tests for the shared blocks
│   └── lib/
│       ├── config/             Defaults, settings, resolution, runtime state, startup, tests
│       │   └── README.md       Purpose, inputs, outputs and tests for the four layers
│       └── routes.ts           One source for the navigation and the overview index
├── .gitattributes              LF normalisation, binary declarations
├── .gitignore                  Regenerable output out, evidence in
├── .editorconfig               UTF-8, LF, indentation
├── .npmrc                      engine-strict, exact versions, lockfile
├── .nvmrc                      Node 26.13.1
├── .prettierrc.json            Shared formatting, Tailwind class order
├── .vscode/                    Recommended extensions and settings
├── eslint.config.mjs           Flat config, incl. the engine boundary rule
├── next.config.ts              Static export, transpiled engine package
├── postcss.config.mjs          Tailwind CSS 4 PostCSS plugin
├── tsconfig.base.json          Shared strict compiler options
├── tsconfig.json               Application compiler options
├── vitest.config.ts            Test discovery, the @ alias, Node environment
├── package.json                Pinned engines, packageManager, scripts
├── package-lock.json           Lockfile v3, the only supported install path
├── CHANGELOG.md                Releases, one entry per phase gate
├── LICENSE                     MIT
├── Dar_Chams_Charter.html
├── Dar Chams - The final prototype.html            Active v2.3 tracking & low-voltage HIL roadmap
├── Dar_Chams_Roadmap.html
├── Dar_Chams_Roadmap_and_Graphic_Charter_v2_Embedded.html
├── Dar_Chams_Roadmap_and_Graphic_Charter.html       Superseded 12-phase chart
└── README.md
```

Scenarios validate with `node scripts/validate-scenarios.mjs`, which runs the same engine validator the application uses at startup. `node scripts/check-config.mjs` proves the four named failure classes, the relational invariants, the unit audit and the layer boundaries. `node scripts/check-time.mjs` proves the step counts and site-day boundaries on four daylight-saving fixtures and rejects five broken cases. `node scripts/check-units.mjs` proves the canonical scales on the shipped data, compiles eight deliberately mixed calculations that must fail, and rejects nine wrong-scale values. `node scripts/check-balance.mjs` settles 1,416 steps against the ten-term ledger, checks daily cumulative closure within ±0.1 Wh (`1e-4 kWh`) and rejects eleven broken ledgers. `node scripts/check-ci.mjs` parses the workflow and proves it runs the same gates as `npm run verify`. All are part of `npm run check`. The metric register and its generated tables are checked with `node scripts/check-provenance.mjs`; `--write` regenerates the tables after a register edit. The signed acceptance checklist — its six task-00.6 targets, cross-document AC references and content digest — is checked with `node scripts/check-acceptance.mjs`. The decision log — index/body sync, rejected alternatives on every entry, the eight task-00.7 topics and DEC/AS/FR reference resolution — is checked with `node scripts/check-decisions.mjs`. The documentation system — six module READMEs with purpose, inputs, outputs and a runnable test command, API tables that match the exports in both directions, the generated data dictionary, the experiment format, the changelog and the document map — is checked with `node scripts/check-docs.mjs`; `--write` regenerates the dictionary after a schema edit. `npm run verify` runs all twelve checks, type-check, lint, format check, the unit and property tests, and the production build; CI runs the same six gates on Linux and Windows. The application builds to a self-contained static export in `out/`, fonts included, so the demo opens with the network disabled (NFR-02).

## Documentation

| Document | Contents |
| --- | --- |
| [Scope brief](docs/00-scope-brief.md) | Product statement, operating scenario, MVP boundary, non-goals, assumptions, risks |
| [Requirements register](docs/requirements.md) | Requirements with priority, verification, dependency and phase; constraints; external dependencies |
| [Decision log](docs/decision-log.md) | Architecture decisions with rejected alternatives and consequences |
| [Simulation truth and provenance](docs/data-provenance.md) | Value classes, labelling and claim rules, generated 101-metric register, limits |
| [Acceptance checklist](docs/acceptance-checklist.md) | Success criteria with numeric thresholds, decision gates, sign-off |
| [Report · product statement](docs/report/01-product-statement.md) | Canonical paragraph for the final report |
| [Scenario conventions](scenarios/README.md) | Schema contract, field groups, units, seeds, variants, tariff policy |
| [Configuration](docs/configuration.md) | The four layers, precedence without merging, startup failure, units, what the check proves |
| [Energy balance](docs/energy-balance.md) | The ten-term ledger, the sign convention, the tolerance, worked steps, what the check proves |
| [Repository conventions](docs/conventions.md) | MIT licence, branch and commit rules, what enters Git, pre-commit checks |
| [Runtime and support](docs/runtime-support.md) | Pinned Node/npm, exact-version and lockfile policy, browser tiers, hardware expectations |
| [Quality gates](docs/quality-gates.md) | The six gates, test coverage, the CI matrix, the demonstrated failure path, what is not covered |
| [Documentation conventions](docs/documentation.md) | The document map, module README contract, API and dictionary rules, experiment log, changelog, what the checker proves |
| [API notes](docs/api.md) | Every export of the engine and of the application configuration surface, with its contract |
| [Data dictionary](docs/data-dictionary.md) | Every scenario field with type, constraints, requirement and unit, generated from the schema |
| [Experiment log](docs/experiment-log.md) | Ten-field records, pre-registered hypotheses, frozen thresholds |
| [Changelog](CHANGELOG.md) | Releases per phase in Keep a Changelog form |

## Design

The visual identity is defined by the [Dar Chams charter](Dar_Chams_Charter.html) and implemented against [machine-audited tokens](docs/identity.md). Saffron is reserved for production; blue denotes the house identity and storage; teal denotes healthy operation; rose denotes consumption and faults. Bricolage Grotesque, Instrument Sans, Martian Mono and Noto Kufi Arabic are self-hosted with the static export.

## License

MIT — see [`LICENSE`](LICENSE). It covers the code, documentation and the machine-checked artefacts; third-party data and libraries keep their own terms (DEC-029). Repository rules are in [`docs/conventions.md`](docs/conventions.md): Conventional Commits, short-lived branches, and an ignore policy that keeps regenerable output out of Git while evidence stays in (DEC-030).
