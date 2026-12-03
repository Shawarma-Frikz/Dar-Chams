# Checker scripts

| Field | Value |
| --- | --- |
| Version | 0.5.0 |
| Phase | 01 (task 01.6), 03.7; v0.2.0 adds the phase-02.1 time proof; v0.3.0 adds the phase-02.2 unit proof; v0.4.0 adds the phase-02.3 balance proof; v0.5.0 adds the deterministic PV loss experiment |
| Runtime | Node 26 type stripping; no checker imports a third-party module, and only `check-units.mjs` runs one, the already-installed TypeScript compiler |
| Checked by | `npm run check` |
| Decisions | DEC-023, DEC-030, DEC-034, DEC-035, DEC-037, DEC-038, DEC-039 |

## Purpose

`scripts/` turns the repository's claims into exit codes. Each checker reads a document, a register
or a source file, asserts the invariants that can be made mechanical, and exits non-zero with a list
of problems. The suite exists because a register that no program reads is prose with a version
number, and because CI can only block a merge on a command that can fail. The scripts are not
application code and are not imported by it; `serve-static.mjs` is the one exception, and it serves
the exported site for a manual preview.

## Inputs

- `package.json` and `package-lock.json` — pins, scripts, overrides, workspace manifests.
- `docs/` — the decision log, requirements, checklist, provenance register and documentation set.
- `scenarios/` — the schema and every scenario file, read through the engine validator.
- `src/` and `packages/` — the exports and modules the documentation claims to describe.
- `.github/workflows/ci.yml` — parsed as a YAML subset and held to the gate list.
- `scenarios/scenario.schema.json` — the source of the generated data dictionary.
- `scripts/run-pv-loss-experiment.mjs` reads a scenario and writes a paired, fixed-input PV response report under ignored `runs/` output.

## Outputs

- A human-readable report on stdout and **exit code 0** when every invariant holds.
- A `FAILED` header, one line per problem and **exit code 1** when one does not.
- `docs/data-provenance.md` and `docs/data-dictionary.md` are regenerated with `--write`; no checker
  writes any other file.
- `out/` served on port 4173 by `serve-static.mjs`, for `npm run preview`.

## Tests

```text
npm run check
```

The checkers are the tests: there is no separate unit suite for them, and each script contains its
own negative proof so that a passing run is evidence the check can fail. `check-config.mjs` injects
ten configuration failures and a synthetic unitless field; `check-time.mjs` checks the shipped runs,
four DST days and five broken time cases; `check-units.mjs` compiles eight deliberately mixed-unit
calculations, checks every shipped SOC fraction and scale crossing, and refuses nine wrong-scale
values; `check-balance.mjs` settles 1224 steps against the ten-term ledger and refuses eleven broken
ledgers; `check-ci.mjs` breaks a copy of the workflow six ways;
`check-docs.mjs` breaks seven copies of the documentation; `check-acceptance.mjs` recomputes the
signed digest; `check-decisions.mjs` resolves every reference; `check-requirements.mjs` looks for
cycles, dangling dependencies and vague wording; `check-provenance.mjs` walks the metric graph;
`check-runtime.mjs` checks the lockfile against the manifests. A new script must be added to the
`check` chain and to the table below, or `check-docs` fails.

**Not covered.** The scripts check structure and cross-references, not whether a carefully written
sentence says something false. A statement that no invariant connects to code remains a review
responsibility.

## Layout

| Script | Job | Fails when | Writes |
| --- | --- | --- | --- |
| `check-runtime.mjs` | Node/npm pins, exact versions, workspaces, override, lockfile | A pin, a floating spec or an override drifts | — |
| `check-acceptance.mjs` | Checklist targets, cross-document references, signed digest | An edit invalidates the digest or a reference dangles | — |
| `check-decisions.mjs` | Index/body sync, statuses, topics, DEC/AS/FR references | An entry lacks a body, a topic or a resolved reference | — |
| `check-requirements.mjs` | IDs, dependencies, cycles, Must coverage, wording | An ID gap, a cycle, an uncovered Must or vague wording | — |
| `check-provenance.mjs` | Metric register, classes, gates, derived inputs, tables | A class rule, an input or the generated table is wrong | `docs/data-provenance.md` with `--write` |
| `check-config.mjs` | The configuration failure classes, timezone agreement, units, layer boundaries | The validator accepts a bad scenario or a layer leaks | — |
| `check-time.mjs` | Day step counts, site-day boundaries, DST transitions, instant offsets, unit scales | A count, boundary, offset or negative case is wrong | — |
| `check-units.mjs` | Branded quantities, scale conversions, SOC fractions, the tsc type guard | A mixed-unit calculation compiles, a scale is wrong, or the contract stores a percentage | — |
| `check-balance.mjs` | The ten-term ledger, its tolerance, the reference dispatch on the real grids | A step fails to close, a magnitude is negative, a limit is exceeded or a broken ledger is accepted | — |
| `check-docs.mjs` | Module READMEs, API, dictionary, experiment log, changelog, map | A section, export, path, record or version is missing or stale | `docs/data-dictionary.md` with `--write` |
| `check-ci.mjs` | Workflow structure and the gate list | A gate, trigger, pin or install command drifts | — |
| `validate-scenarios.mjs` | Every committed scenario through the runtime validator | A scenario is invalid | — |
| `serve-static.mjs` | Serves `out/` for `npm run preview` | Port in use, or a path escapes `out/` | — |
| `run-pv-loss-experiment.mjs` | Replays a fixed-input soiling/shading comparison and writes per-step metrics | A control changes unexpected PV fields or a replay differs | `runs/exp-001/summary.json` |
| `run-tracking-validation.mjs` | Compares fixed vs. single-axis roof tracking across clear, cloudy, hot and dusty/shaded days | Paired scenarios differ outside `pv.tracker` | `runs/exp-002/summary.json` |
| `capture-wokwi-fixture.mjs` | Records live Wokwi MQTT-over-WSS packets and writes provenance metadata | No valid packets arrive within duration or prefix invalid | `fixtures/wokwi-04a-60s.jsonl` |
| `generate-ml-datasets.mjs` | Builds chronological synthetic PV & load datasets and causal baselines for Phase 07 | Dataset or manifest fails generation | `datasets/phase07-synthetic-training.jsonl`, `models/dataset-manifest.json` |
| `sync-onnxruntime-assets.mjs` | Copies pinned `onnxruntime-web` WASM/MJS runtime assets into `public/onnxruntime/` | Assets missing from `node_modules/onnxruntime-web/dist/` | `public/onnxruntime/` |

Checkers are read-only except for their documented generated tables behind `--write`. The separate
experiment runner writes only its reproducible, ignored report under `runs/`; it does not edit a
scenario or source file.
