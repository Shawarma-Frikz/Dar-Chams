import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BASELINE_DECISION_TABLE,
  SCHEDULER_OBJECTIVE_SPEC,
  buildHilTierCommandFromBaseline,
  createBaselineScheduler,
  createDailyStepGridForScenario,
  createHouseholdPreset,
  computeComparisonInputManifestHash,
  createSyntheticWeather,
  evaluateBaselineStep,
  formatComparisonCsv,
  kilowatts,
  parseInstant,
  planHorizonSchedule,
  runPairedPolicyComparison,
  solvePerfectForesightOracle,
  stateOfCharge,
  stepAt,
  simulateHouseholdLoadTrace,
  validateDecisionExplanations,
  watts,
  wattsFromKilowatts,
  type Appliance,
  type BaselineShedState,
  type ForecastHorizonStep,
  type HouseholdPresetName,
  type Scenario,
  type SchedulerInput,
} from '../index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const baseScenario = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;
function seededPrng(seed: number): () => number {
  let state = BigInt(seed);
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    z = z ^ (z >> 31n);
    return Number(z >> 11n) / Number(1n << 53n);
  };
}

describe('Phase 06 EMS, load shedding, scheduler & comparison (06.1–06.5)', () => {
  it('documents deterministic baseline rules and passes scripted SOC trajectory hysteresis (06.1, 06.3, AC-24)', () => {
    expect(BASELINE_DECISION_TABLE.length).toBeGreaterThanOrEqual(6);

    const appliances: readonly Appliance[] = [
      {
        id: 'fridge',
        name: 'Fridge',
        room: 'kitchen',
        rated_power_w: 200,
        priority: 'critical',
        controllable: false,
        profile: 'always_on',
      },
      {
        id: 'lights',
        name: 'Lights',
        room: 'living_room',
        rated_power_w: 100,
        priority: 'important',
        controllable: true,
        profile: 'schedule',
      },
      {
        id: 'washer',
        name: 'Washer',
        room: 'utility',
        rated_power_w: 500,
        priority: 'flexible',
        controllable: true,
        profile: 'flexible_window',
      },
      {
        id: 'tv',
        name: 'TV',
        room: 'living_room',
        rated_power_w: 300,
        priority: 'discretionary',
        controllable: true,
        profile: 'schedule',
      },
    ];
    const requested = { fridge: 200, lights: 100, washer: 500, tv: 300 };
    const limits = {
      usableCapacityKwh: 5,
      minSoc: stateOfCharge(0.1),
      maxSoc: stateOfCharge(0.95),
      maxChargeWatts: watts(2500),
      maxDischargeWatts: watts(2500),
      importLimitWatts: watts(0),
      exportLimitWatts: watts(0),
    };
    const policy = {
      reserve_soc: 0.2,
      shed_order: ['discretionary', 'flexible', 'important', 'critical'] as const,
      hysteresis_soc: 0.05,
    };

    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 15, 24);
    const scriptedSoc = [0.4, 0.2, 0.19, 0.22, 0.25];
    let shedState: BaselineShedState = { shedPriorities: [] };

    // Step 0: SOC 0.40 above reserve, 100 W PV + battery -> all active.
    const d0 = evaluateBaselineStep({
      policy,
      observation: {
        step: stepAt(grid, 0),
        stateOfCharge: stateOfCharge(scriptedSoc[0]!),
        availablePvPower: watts(100),
        forecastLoadPower: watts(1100),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      appliances,
      requestedPowerByApplianceW: requested,
      limits,
      priorShedState: shedState,
    });
    shedState = d0.nextShedState;
    expect(d0.shedApplianceIds).toEqual([]);
    expect(d0.hilTiers.tier1CriticalActive).toBe(true);
    expect(d0.hilTiers.tier3DiscretionaryActive).toBe(true);

    // Step 1: SOC 0.20 (at reserve) islanded with 400 W PV -> discretionary (tv 300W) and flexible (washer 500W) shed in order!
    const d1 = evaluateBaselineStep({
      policy,
      observation: {
        step: stepAt(grid, 1),
        stateOfCharge: stateOfCharge(scriptedSoc[1]!),
        availablePvPower: watts(400),
        forecastLoadPower: watts(1100),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      appliances,
      requestedPowerByApplianceW: requested,
      limits,
      priorShedState: shedState,
    });
    shedState = d1.nextShedState;
    expect(d1.shedApplianceIds).toEqual(['washer', 'tv']);
    expect(d1.hilTiers.tier1CriticalActive).toBe(true);
    expect(d1.hilTiers.tier3DiscretionaryActive).toBe(false);
    expect(
      d1.shedEvents.filter((ev) => ev.kind === 'appliance-stopped').map((ev) => ev.entityId),
    ).toEqual(['appliance:washer', 'appliance:tv']);
    const hilCmd = buildHilTierCommandFromBaseline(d1, {
      tiltDeg: 35,
      stowed: false,
      enable: true,
      issuedMs: 1234,
    });
    expect(hilCmd).toEqual({
      schema_version: '0.1.0',
      issued_ms: 1234,
      enable: true,
      low_voltage_only: true,
      tilt_deg: 35,
      stow: false,
      tier1: true,
      tier2: true,
      tier3: false,
    });

    // Step 2: SOC 0.19 with only 100 W PV (< 200 W critical!) -> sheds important too & logs explicit unmetCriticalDemandWatts!
    const d2 = evaluateBaselineStep({
      policy,
      observation: {
        step: stepAt(grid, 2),
        stateOfCharge: stateOfCharge(scriptedSoc[2]!),
        availablePvPower: watts(100),
        forecastLoadPower: watts(1100),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      appliances,
      requestedPowerByApplianceW: requested,
      limits,
      priorShedState: shedState,
    });
    shedState = d2.nextShedState;
    expect(d2.shedApplianceIds).toEqual(['lights', 'washer', 'tv']);
    expect(d2.unmetCriticalDemandWatts).toBe(100);
    expect(
      buildHilTierCommandFromBaseline(d2, {
        tiltDeg: 10,
        stowed: true,
        enable: false,
        issuedMs: 2234,
      }),
    ).toEqual({
      schema_version: '0.1.0',
      issued_ms: 2234,
      enable: false,
      low_voltage_only: true,
      tilt_deg: 10,
      stow: true,
      tier1: true,
      tier2: false,
      tier3: false,
    });

    // Step 3: SOC rises to 0.22 (> 0.20 reserve, < 0.25 hysteresis restore!) -> MUST stay shed!
    const d3 = evaluateBaselineStep({
      policy,
      observation: {
        step: stepAt(grid, 3),
        stateOfCharge: stateOfCharge(scriptedSoc[3]!),
        availablePvPower: watts(1200),
        forecastLoadPower: watts(1100),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      appliances,
      requestedPowerByApplianceW: requested,
      limits,
      priorShedState: shedState,
    });
    shedState = d3.nextShedState;
    expect(d3.shedApplianceIds).toEqual(['lights', 'washer', 'tv']);
    expect(d3.surplusAllocation.residualWh).toBeLessThanOrEqual(1e-6);

    // Step 4: SOC reaches 0.25 (>= 0.20 + 0.05 hysteresis) -> restores all loads!
    const d4 = evaluateBaselineStep({
      policy,
      observation: {
        step: stepAt(grid, 4),
        stateOfCharge: stateOfCharge(scriptedSoc[4]!),
        availablePvPower: watts(1200),
        forecastLoadPower: watts(1100),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      appliances,
      requestedPowerByApplianceW: requested,
      limits,
      priorShedState: shedState,
    });
    expect(d4.shedApplianceIds).toEqual([]);
    expect(d4.hilTiers.tier1CriticalActive).toBe(true);
    expect(d4.hilTiers.tier2FlexibleActive).toBe(true);
    expect(d4.hilTiers.tier3DiscretionaryActive).toBe(true);
    expect(
      d4.shedEvents.filter((ev) => ev.kind === 'appliance-started').map((ev) => ev.entityId),
    ).toEqual(['appliance:lights', 'appliance:washer', 'appliance:tv']);

    // AC-04 Scheduler port conformance check.
    const sched = createBaselineScheduler({ baselinePolicy: policy, limits });
    const schedInput: SchedulerInput = {
      policy: { reserve_soc: 0.2, horizon_hours: 24, forecast_fallback: 'baseline' },
      observation: {
        step: stepAt(grid, 0),
        stateOfCharge: stateOfCharge(0.5),
        availablePvPower: watts(500),
        forecastLoadPower: watts(400),
        gridAvailable: true,
        importPriceTndPerKwh: null,
      },
      appliances,
    };
    const portOut = sched.decide(schedInput);
    expect(
      !(portOut.requestedBatteryChargePower > 0 && portOut.requestedBatteryDischargePower > 0),
    ).toBe(true);
  });

  it('verifies 0 infeasible plans across 220 randomized scenarios & complete AC-26 explanations (06.2, 06.4, AC-25)', () => {
    expect(SCHEDULER_OBJECTIVE_SPEC.hardConstraints.length).toBeGreaterThanOrEqual(6);
    expect(SCHEDULER_OBJECTIVE_SPEC.weightedPreferences.length).toBeGreaterThanOrEqual(3);

    const rand = seededPrng(20260625);
    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 15, 24);
    let feasibleCount = 0;
    let rejectedCount = 0;

    for (let run = 0; run < 220; run += 1) {
      const reserveSoc = 0.15 + rand() * 0.25;
      const initialSoc = Math.max(reserveSoc + 0.02, 0.2 + rand() * 0.65);
      const pvPeakW = 800 + rand() * 3500;
      const inverterAcW = 2000 + rand() * 3000;
      const importLimitW = rand() < 0.25 ? 0 : 1000 + rand() * 4000;
      const durationMinutes = [30, 60, 90, 120, 180][Math.floor(rand() * 5)]!;
      const nonInterruptible = rand() < 0.7;
      const startHour = 6 + Math.floor(rand() * 8);
      const windowSpanHours = rand() < 0.12 ? 0.25 : 2 + Math.floor(rand() * 8);
      const earliestMin = startHour * 60;
      const latestMin = Math.min(23 * 60 + 45, Math.round(earliestMin + windowSpanHours * 60));

      const earliest = `${String(Math.floor(earliestMin / 60)).padStart(2, '0')}:${String(earliestMin % 60).padStart(2, '0')}`;
      const latest = `${String(Math.floor(latestMin / 60)).padStart(2, '0')}:${String(latestMin % 60).padStart(2, '0')}`;

      const flexAppliance: Appliance = {
        id: 'flex_heater',
        name: 'Flexible Heater',
        room: 'utility',
        rated_power_w: Math.round(600 + rand() * 1800),
        priority: 'flexible',
        controllable: true,
        profile: 'flexible_window',
        flexibility: {
          earliest,
          latest,
          duration_minutes: durationMinutes,
          non_interruptible: nonInterruptible,
        },
      };
      const critAppliance: Appliance = {
        id: 'fridge',
        name: 'Fridge',
        room: 'kitchen',
        rated_power_w: 150,
        priority: 'critical',
        controllable: false,
        profile: 'always_on',
      };

      const forecast: ForecastHorizonStep[] = Array.from({ length: grid.stepCount }, (_, i) => {
        const s = stepAt(grid, i);
        const solarSin = Math.max(0, Math.sin(((i - 24) / 56) * Math.PI));
        return {
          step: s,
          expectedPvAcWatts: watts(pvPeakW * solarSin),
          baseLoadWatts: watts(150),
          gridAvailable: importLimitW > 0,
          importPriceTndPerKwh: null,
        };
      });

      const baseReq = Array.from({ length: grid.stepCount }, () => ({
        fridge: 150,
        flex_heater: 0,
      }));

      const res = planHorizonSchedule({
        siteTimezone: 'Africa/Tunis',
        timestepMinutes: 15,
        initialSoc: stateOfCharge(initialSoc),
        policy: { reserve_soc: reserveSoc, horizon_hours: 24, forecast_fallback: 'baseline' },
        baselinePolicy: {
          reserve_soc: reserveSoc,
          shed_order: ['discretionary', 'flexible', 'important', 'critical'],
          hysteresis_soc: 0.05,
        },
        limits: {
          usableCapacityKwh: 5.0,
          minSoc: stateOfCharge(0.1),
          maxSoc: stateOfCharge(0.95),
          maxChargeWatts: watts(2500),
          maxDischargeWatts: watts(2500),
          importLimitWatts: watts(importLimitW),
          exportLimitWatts: watts(2500),
        },
        inverterRatedAcWatts: watts(inverterAcW),
        batteryRoundTripEfficiency: 0.92,
        appliances: [critAppliance, flexAppliance],
        baseRequestedPowerByStepW: baseReq,
        forecast,
        allowBaselineFallback: false,
      });

      if (res.ok && !res.fallbackTriggered) {
        feasibleCount += 1;
        const p = res.plan.placements[0]!;
        const neededSteps = Math.ceil(durationMinutes / 15);
        expect(p.activeStepIndices).toHaveLength(neededSteps);
        if (nonInterruptible) {
          for (let k = 1; k < p.activeStepIndices.length; k += 1) {
            expect(p.activeStepIndices[k]!).toBe(p.activeStepIndices[k - 1]! + 1);
          }
        }
        for (const s of res.plan.steps) {
          expect(s.projectedSoc).toBeGreaterThanOrEqual(reserveSoc - 1e-6);
          expect(s.projectedSoc).toBeLessThanOrEqual(0.95 + 1e-6);
          expect(!(s.requestedBatteryChargeWatts > 0 && s.requestedBatteryDischargeWatts > 0)).toBe(
            true,
          );
        }
        const checkExp = validateDecisionExplanations(
          res.plan.explanations,
          new Set(['appliance:flex_heater', 'appliance:fridge']),
        );
        expect(checkExp.ok).toBe(true);
      } else {
        rejectedCount += 1;
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.violatedConstraint.length).toBeGreaterThan(3);
          expect(['appliance:flex_heater', 'household:base_load']).toContain(res.entityId);
        }
      }
    }

    expect(feasibleCount).toBeGreaterThan(80);
    expect(rejectedCount).toBeGreaterThan(5);
  });

  it('keeps every non-interruptible cycle fully inside its local-time deadline (AC-25)', () => {
    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 15, 24);
    const appliance: Appliance = {
      id: 'deadline_job',
      name: 'Deadline job',
      room: 'utility',
      rated_power_w: 100,
      priority: 'flexible',
      controllable: true,
      profile: 'flexible_window',
      flexibility: {
        earliest: '06:00',
        latest: '07:00',
        duration_minutes: 60,
        non_interruptible: true,
      },
    };
    const forecast: ForecastHorizonStep[] = Array.from({ length: grid.stepCount }, (_, i) => {
      const step = stepAt(grid, i);
      const localHour = new Date((step.start as number) + 60 * 60_000).getUTCHours();
      return {
        step,
        expectedPvAcWatts: watts(localHour >= 7 && localHour < 8 ? 2500 : 0),
        baseLoadWatts: watts(0),
        gridAvailable: true,
        importPriceTndPerKwh: 0.25,
      };
    });

    const result = planHorizonSchedule({
      siteTimezone: 'Africa/Tunis',
      timestepMinutes: 15,
      initialSoc: stateOfCharge(0.8),
      policy: { reserve_soc: 0.2, horizon_hours: 24, forecast_fallback: 'baseline' },
      baselinePolicy: {
        reserve_soc: 0.2,
        shed_order: ['discretionary', 'flexible', 'important', 'critical'],
        hysteresis_soc: 0.05,
      },
      limits: {
        usableCapacityKwh: 10,
        minSoc: stateOfCharge(0.1),
        maxSoc: stateOfCharge(0.95),
        maxChargeWatts: watts(2500),
        maxDischargeWatts: watts(2500),
        importLimitWatts: watts(5000),
        exportLimitWatts: watts(5000),
      },
      inverterRatedAcWatts: watts(5000),
      batteryRoundTripEfficiency: 0.92,
      appliances: [appliance],
      baseRequestedPowerByStepW: Array.from({ length: grid.stepCount }, () => ({
        deadline_job: 0,
      })),
      forecast,
      allowBaselineFallback: false,
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.fallbackTriggered) throw new Error('expected a feasible plan');
    expect(result.plan.placements[0]?.activeStepIndices).toEqual([24, 25, 26, 27]);
  });

  it('runs >= 12 paired policy comparisons with manifest hash, oracle bound & AC-12 fallback (06.5, AC-09..12)', () => {
    const presets: readonly HouseholdPresetName[] = ['economical', 'typical', 'high-consumption'];
    const seasonCases = [
      { name: 'spring', start: '2026-03-21T00:00:00+01:00' },
      { name: 'summer', start: '2026-06-21T00:00:00+01:00' },
      { name: 'autumn', start: '2026-09-22T00:00:00+01:00' },
      { name: 'winter', start: '2026-12-21T00:00:00+01:00' },
    ] as const;
    const seasonalScenarios: ReadonlyArray<{ readonly name: string; readonly scenario: Scenario }> =
      seasonCases.map(({ name, start }) => ({
        name,
        scenario: {
          ...baseScenario,
          id: `tunis-${name}-comparison`,
          simulation: {
            ...baseScenario.simulation,
            start,
          },
        },
      }));

    const results = [];
    for (const season of seasonalScenarios) {
      for (const preset of presets) {
        const scenarioVariant: Scenario = {
          ...season.scenario,
          household: createHouseholdPreset(preset),
        };
        const res = runPairedPolicyComparison({
          scenario: scenarioVariant,
          horizonHours: 24,
          expectedManifestInputs: {
            scenarioId: scenarioVariant.id,
            seed: scenarioVariant.simulation.seed,
          },
        });
        results.push(res);
        expect(res.inputManifestHash).toHaveLength(16);
        expect(res.baseline.maxStepBalanceResidualWh).toBeLessThanOrEqual(1e-6);
        expect(res.scheduler.maxStepBalanceResidualWh).toBeLessThanOrEqual(1e-6);
        expect(res.oracle.maxStepBalanceResidualWh).toBeLessThanOrEqual(1e-6);
        expect(res.baseline.importCostTnd).toBeNull();
        expect(res.scheduler.importCostTnd).toBeNull();
        expect(res.oracleSolver.algorithm).toBe('branch-and-bound-joint-horizon-v1');
        expect(['proven_optimal', 'budget_bounded']).toContain(res.oracleSolver.status);
        expect(res.schedulerVsOraclePct).toBeGreaterThan(0);
        expect(res.schedulerVsOraclePct).toBeLessThanOrEqual(100);
        const knownEntities = new Set([
          'household:all',
          'controller:scheduler',
          'controller:baseline',
          ...scenarioVariant.household.appliances.map((appliance) => `appliance:${appliance.id}`),
        ]);
        for (const metrics of [res.baseline, res.scheduler, res.oracle]) {
          expect(validateDecisionExplanations(metrics.explanations, knownEntities).ok).toBe(true);
        }
      }
    }

    expect(results.length).toBe(12);
    const csv = formatComparisonCsv(results);
    expect(csv.split('\n').filter(Boolean).length).toBe(1 + 12 * 3);

    const manifestGrid = createDailyStepGridForScenario(
      baseScenario.simulation.start,
      baseScenario.simulation.timestep_minutes,
      24,
    );
    const manifestWeather = createSyntheticWeather({
      site: baseScenario.site,
      grid: manifestGrid,
      weather: baseScenario.weather,
      seed: baseScenario.simulation.seed,
    });
    const manifestLoad = simulateHouseholdLoadTrace(
      baseScenario.household,
      manifestGrid,
      baseScenario.site.timezone,
      baseScenario.simulation.seed,
    );
    const manifestInput = {
      scenario: baseScenario,
      weatherFrames: manifestWeather,
      forecastWeatherFrames: manifestWeather,
      householdLoadTrace: manifestLoad,
      horizonHours: 24,
    };
    const manifestHash = computeComparisonInputManifestHash(manifestInput);
    expect(computeComparisonInputManifestHash(manifestInput)).toBe(manifestHash);
    expect(
      computeComparisonInputManifestHash({
        ...manifestInput,
        householdLoadTrace: {
          ...manifestLoad,
          steps: manifestLoad.steps.map((step, index) =>
            index === 0 ? { ...step, totalLoadWatts: watts(step.totalLoadWatts + 1) } : step,
          ),
        },
      }),
    ).not.toBe(manifestHash);
    expect(
      computeComparisonInputManifestHash({
        ...manifestInput,
        forecastWeatherFrames: manifestWeather.map((frame) => ({
          ...frame,
          globalHorizontalIrradianceWm2: frame.globalHorizontalIrradianceWm2 * 0.5,
          directNormalIrradianceWm2: frame.directNormalIrradianceWm2 * 0.5,
          diffuseHorizontalIrradianceWm2: frame.diffuseHorizontalIrradianceWm2 * 0.5,
        })),
      }),
    ).not.toBe(manifestHash);
    expect(
      computeComparisonInputManifestHash({
        ...manifestInput,
        weatherFrames: manifestWeather.map((frame, index) =>
          index === 0
            ? {
                ...frame,
                globalHorizontalIrradianceWm2: frame.globalHorizontalIrradianceWm2 + 1,
              }
            : frame,
        ),
      }),
    ).not.toBe(manifestHash);

    const perfectForecastRun = runPairedPolicyComparison({
      scenario: baseScenario,
      horizonHours: 24,
      weatherFrames: manifestWeather,
      forecastWeatherFrames: manifestWeather,
      householdLoadTrace: manifestLoad,
    });
    const underForecastFrames = manifestWeather.map((frame) => ({
      ...frame,
      globalHorizontalIrradianceWm2: frame.globalHorizontalIrradianceWm2 * 0.5,
      directNormalIrradianceWm2: frame.directNormalIrradianceWm2 * 0.5,
      diffuseHorizontalIrradianceWm2: frame.diffuseHorizontalIrradianceWm2 * 0.5,
    }));
    const underForecastRun = runPairedPolicyComparison({
      scenario: baseScenario,
      horizonHours: 24,
      weatherFrames: manifestWeather,
      forecastWeatherFrames: underForecastFrames,
      householdLoadTrace: manifestLoad,
    });
    expect(underForecastRun.inputManifestHash).not.toBe(perfectForecastRun.inputManifestHash);
    expect(underForecastRun.oracleSolver.algorithm).toBe('branch-and-bound-joint-horizon-v1');
    expect(['proven_optimal', 'budget_bounded']).toContain(underForecastRun.oracleSolver.status);
    expect(underForecastRun.oracle.selfConsumptionPct).toBeGreaterThanOrEqual(
      underForecastRun.scheduler.selfConsumptionPct,
    );
    expect(underForecastRun.schedulerVsOraclePct).toBeLessThanOrEqual(100);

    // FR-EMS-09 rejects mismatched input identity.
    expect(() =>
      runPairedPolicyComparison({
        scenario: baseScenario,
        expectedManifestInputs: {
          scenarioId: 'wrong-scenario',
          seed: baseScenario.simulation.seed,
        },
      }),
    ).toThrow(/FR-EMS-09/);

    // AC-12 stale/missing forecast fallback logs event, emits fallback explanation & still closes ledger.
    const fallbackRes = runPairedPolicyComparison({
      scenario: baseScenario,
      horizonHours: 24,
      forecastFault: 'forecast_missing',
    });
    expect(fallbackRes.scheduler.fallbackTriggered).toBe(true);
    expect(fallbackRes.scheduler.fallbackCount).toBe(1);
    expect(fallbackRes.scheduler.maxStepBalanceResidualWh).toBeLessThanOrEqual(1e-6);
    expect(
      fallbackRes.events.some(
        (e) => e.kind === 'optimization-action' && e.nextState === 'cancelled',
      ),
    ).toBe(true);
    expect(fallbackRes.scheduler.explanations.some((exp) => exp.controller === 'fallback')).toBe(
      true,
    );

    // Quick unit import sanity for kilowatts helper.
    expect(wattsFromKilowatts(kilowatts(3))).toBe(3000);
    expect(parseInstant('2026-06-21T00:00:00+01:00')).toBeGreaterThan(0);
  });

  it('proves joint branch-and-bound oracle solves coupled contention where greedy sequential planning fails (AC-11)', () => {
    const grid = createDailyStepGridForScenario('2026-06-21T12:00:00+01:00', 15, 1);
    // Two flexible jobs sharing an inverter cap of 2500 W across steps 0 (12:00) and 1 (12:15):
    // job_a can run in 12:00..12:30 (prefers 12:00 slightly higher PV), job_b is restricted to 12:00..12:15.
    const jobA: Appliance = {
      id: 'job_a',
      name: 'Job A',
      room: 'kitchen',
      priority: 'flexible',
      rated_power_w: watts(1600),
      controllable: true,
      profile: 'flexible_window',
      flexibility: {
        earliest: '12:00',
        latest: '12:30',
        duration_minutes: 15,
        non_interruptible: true,
      },
    };
    const jobB: Appliance = {
      id: 'job_b',
      name: 'Job B',
      room: 'utility',
      priority: 'flexible',
      rated_power_w: watts(1600),
      controllable: true,
      profile: 'flexible_window',
      flexibility: {
        earliest: '12:00',
        latest: '12:15',
        duration_minutes: 15,
        non_interruptible: true,
      },
    };
    const horizon: ForecastHorizonStep[] = [
      {
        step: stepAt(grid, 0),
        expectedPvAcWatts: watts(2000),
        baseLoadWatts: watts(0),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
      {
        step: stepAt(grid, 1),
        expectedPvAcWatts: watts(1800),
        baseLoadWatts: watts(0),
        gridAvailable: false,
        importPriceTndPerKwh: null,
      },
    ];
    const commonLimits = {
      usableCapacityKwh: 5,
      minSoc: stateOfCharge(0.15),
      maxSoc: stateOfCharge(0.95),
      maxChargeWatts: watts(2500),
      maxDischargeWatts: watts(2500),
      importLimitWatts: watts(0),
      exportLimitWatts: watts(0),
    };
    const baselinePolicy = {
      reserve_soc: 0.2,
      shed_order: ['discretionary', 'flexible', 'important', 'critical'] as const,
      hysteresis_soc: 0.05,
    };
    const greedyResult = planHorizonSchedule({
      siteTimezone: 'Africa/Tunis',
      timestepMinutes: 15,
      initialSoc: stateOfCharge(0.8),
      policy: { reserve_soc: 0.2, horizon_hours: 1, forecast_fallback: 'baseline' },
      baselinePolicy,
      limits: commonLimits,
      inverterRatedAcWatts: watts(2500),
      batteryRoundTripEfficiency: 0.9,
      appliances: [jobA, jobB],
      baseRequestedPowerByStepW: [{}, {}],
      forecast: horizon,
      allowBaselineFallback: false,
    });
    expect(greedyResult.ok).toBe(false);

    const oracleResult = solvePerfectForesightOracle({
      siteTimezone: 'Africa/Tunis',
      timestepMinutes: 15,
      initialSoc: stateOfCharge(0.8),
      policy: { reserve_soc: 0.2, horizon_hours: 1, forecast_fallback: 'baseline' },
      baselinePolicy,
      limits: commonLimits,
      inverterRatedAcWatts: watts(2500),
      batteryRoundTripEfficiency: 0.9,
      appliances: [jobA, jobB],
      baseRequestedPowerByStepW: [{}, {}],
      realizedHorizon: horizon,
    });
    expect(oracleResult.ok).toBe(true);
    if (oracleResult.ok) {
      expect(oracleResult.solver.status).toBe('proven_optimal');
      const byId = Object.fromEntries(
        oracleResult.placements.map((placement) => [
          placement.applianceId,
          placement.startStepIndex,
        ]),
      );
      expect(byId.job_b).toBe(0);
      expect(byId.job_a).toBe(1);
    }
  });
});
