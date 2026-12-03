import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_APPLIANCE_STATES,
  ALLOWED_APPLIANCE_TRANSITIONS,
  CORE_APPLIANCE_CATALOGUE,
  addWattHours,
  advanceApplianceStep,
  applyUserHouseholdAction,
  buildHouseTwinBinding,
  classifyApplianceTier,
  createApplianceRuntimeState,
  createDailyStepGridForScenario,
  createEventJournal,
  createHouseholdApplianceModel,
  createHouseholdPreset,
  createScenarioValidator,
  deriveApplianceCycleSpec,
  parseInstant,
  projectApplianceTierIndicators,
  resolveShedOrder,
  simulateHouseholdLoadTrace,
  toSimulationEventInput,
  transitionApplianceState,
  watts,
  type ApplianceState,
  type HouseholdPresetName,
  type Scenario,
} from '../index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const baseScenario = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;
const scenarioSchema = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'scenario.schema.json'), 'utf8'),
) as object;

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

describe('Phase 05 household & appliance domain (05.1–05.5, AC-23)', () => {
  it('binds rooms and appliances 1-to-1 to shared 3D twin mesh and entity IDs (05.1)', () => {
    const binding = buildHouseTwinBinding(baseScenario.household);
    expect(binding.rooms.length).toBe(baseScenario.household.rooms.length);
    expect(binding.appliances.length).toBe(baseScenario.household.appliances.length);
    expect(binding.entityByMeshId['mesh-room-kitchen']).toBe('room:kitchen');
    expect(binding.entityByMeshId['mesh-appliance-fridge']).toBe('appliance:fridge');
    expect(binding.occupancySchedule.length).toBeGreaterThan(0);

    expect(() =>
      buildHouseTwinBinding({
        ...baseScenario.household,
        appliances: [
          ...baseScenario.household.appliances,
          { ...baseScenario.household.appliances[0]!, id: 'dup_room_bad', room: 'nonexistent' },
        ],
      }),
    ).toThrow(/missing room/);
  });

  it('validates all four presets against scenario schema and derives exact load/energy totals (05.2, FR-LOD-04)', () => {
    expect(CORE_APPLIANCE_CATALOGUE.map((a) => a.id)).toEqual([
      'fridge',
      'living_lights',
      'tv',
      'pc',
      'ac',
      'washing_machine',
      'dishwasher',
      'water_heater',
      'irrigation_pump',
    ]);

    const validator = createScenarioValidator(scenarioSchema);
    const presets: readonly HouseholdPresetName[] = [
      'economical',
      'typical',
      'high-consumption',
      'high-flexibility',
    ];
    const grid = createDailyStepGridForScenario(
      baseScenario.simulation.start,
      baseScenario.simulation.timestep_minutes,
      24,
    );

    const kwhByPreset: Record<string, number> = {};
    for (const preset of presets) {
      const household = createHouseholdPreset(preset);
      const checked = validator.check({ ...baseScenario, household });
      expect(checked.ok).toBe(true);

      const traceA = simulateHouseholdLoadTrace(
        household,
        grid,
        baseScenario.site.timezone,
        baseScenario.simulation.seed,
      );
      const traceB = simulateHouseholdLoadTrace(
        household,
        grid,
        baseScenario.site.timezone,
        baseScenario.simulation.seed,
      );
      expect(traceA).toEqual(traceB);

      // Exact per-step conservation: appliance sum === household step total (FR-LOD-04).
      for (const step of traceA.steps) {
        const sumW = step.perAppliance.reduce((acc, a) => acc + a.powerWatts, 0);
        const sumWh = step.perAppliance.reduce((acc, a) => acc + a.energyWh, 0);
        expect(Math.abs(sumW - step.totalLoadWatts)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(sumWh - step.totalEnergyWh)).toBeLessThanOrEqual(1e-9);
      }
      const sumTotalWh = traceA.totalsByAppliance.reduce((acc, a) => acc + a.totalEnergyWh, 0);
      expect(Math.abs(sumTotalWh - traceA.totalHouseholdEnergyWh)).toBeLessThanOrEqual(1e-9);
      expect(traceA.totalHouseholdEnergyKwh).toBeGreaterThan(2);
      kwhByPreset[preset] = traceA.totalHouseholdEnergyKwh;
    }

    expect(kwhByPreset['high-consumption']!).toBeGreaterThan(kwhByPreset['economical']!);

    // Cross-midnight wrap cycle calculation check (FR-LOD-02).
    const fan = baseScenario.household.appliances.find((a) => a.id === 'fan')!;
    const fanCycle = deriveApplianceCycleSpec(fan, 15);
    expect(fanCycle.cycleDurationMinutes).toBe(480);
    expect(fanCycle.cycleEnergyWh).toBeCloseTo(400, 6);
  });

  it('enforces non-interruptible cycles and passes 12,000 randomized transitions with 0 illegal states (05.3, AC-23)', () => {
    const washer = CORE_APPLIANCE_CATALOGUE.find((a) => a.id === 'washing_machine')!;
    let runtime = createApplianceRuntimeState(washer, 15, 'off');
    const t0 = parseInstant('2026-06-21T10:00:00+01:00');

    const r1 = transitionApplianceState(runtime, 'running', {
      timestamp: t0,
      stepIndex: 0,
      reason: 'dispatched',
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error('expected ok');
    runtime = r1.next;

    // Step 1 of 8: reject early off / deferred_shed / completed.
    const step1 = advanceApplianceStep(runtime, watts(washer.rated_power_w), 15, t0, 0);
    runtime = step1.next;
    expect(
      transitionApplianceState(runtime, 'deferred_shed', {
        timestamp: t0,
        stepIndex: 1,
        reason: 'shed',
      }),
    ).toMatchObject({ ok: false, violatedConstraint: 'NON_INTERRUPTIBLE_CYCLE' });

    expect(
      transitionApplianceState(runtime, 'completed', {
        timestamp: t0,
        stepIndex: 1,
        reason: 'cycle_completed',
      }),
    ).toMatchObject({ ok: false, violatedConstraint: 'CYCLE_NOT_COMPLETE' });

    // Complete remaining 7 steps deterministically and check energy sum.
    let energySum = step1.stepEnergyWh;
    for (let s = 1; s < 8; s += 1) {
      const adv = advanceApplianceStep(
        runtime,
        watts(washer.rated_power_w),
        15,
        parseInstant('2026-06-21T10:00:00+01:00'),
        s,
      );
      energySum = addWattHours(energySum, adv.stepEnergyWh);
      runtime = adv.next;
    }
    expect(runtime.state).toBe('completed');
    expect(runtime.cumulativeEnergyWh).toBeCloseTo(energySum, 6);
    expect(runtime.cumulativeEnergyWh).toBeCloseTo(1000, 6); // 500 W * 2 h = 1000 Wh

    // Property test (AC-23 >= 10,000 randomized transitions + exact multi-appliance energy reconciliation).
    const tv = CORE_APPLIANCE_CATALOGUE.find((a) => a.id === 'tv')!;
    const rand = seededPrng(20260503);
    const journal = createEventJournal(baseScenario.id, baseScenario.simulation.seed);
    let washerRt = createApplianceRuntimeState(washer, 15, 'off');
    let tvRt = createApplianceRuntimeState(tv, 15, 'off', { minOnSteps: 2, minOffSteps: 1 });
    let expectedHouseholdTotalWh = addWattHours(
      washerRt.cumulativeEnergyWh,
      tvRt.cumulativeEnergyWh,
    );
    let acceptedCount = 0;
    let transitionAttempts = 0;

    while (transitionAttempts < 12_000) {
      const iter = transitionAttempts;
      transitionAttempts += 1;
      const ts = ((t0 as number) + iter * 60_000) as typeof t0;
      const target = ALL_APPLIANCE_STATES[Math.floor(rand() * ALL_APPLIANCE_STATES.length)]!;
      const emergency = rand() < 0.08;
      const pickWasher = iter % 2 === 0;
      let current = pickWasher ? washerRt : tvRt;
      const powerW = pickWasher ? washer.rated_power_w : tv.rated_power_w;

      // Advance simulation step on both components before attempting state transitions.
      if (rand() < 0.45) {
        const stepped = advanceApplianceStep(current, watts(powerW), 15, ts, iter);
        expectedHouseholdTotalWh = addWattHours(expectedHouseholdTotalWh, stepped.stepEnergyWh);
        current = stepped.next;
        if (pickWasher) washerRt = current;
        else tvRt = current;
      }

      const res = transitionApplianceState(current, target, {
        timestamp: ts,
        stepIndex: iter,
        reason: emergency ? 'emergency_override' : 'scheduled',
        emergencyOverride: emergency,
      });

      const isAllowedByGraph = ALLOWED_APPLIANCE_TRANSITIONS[current.state].includes(target);
      if (!isAllowedByGraph) {
        expect(res.ok).toBe(false);
      }
      if (res.ok) {
        acceptedCount += 1;
        expect(ALLOWED_APPLIANCE_TRANSITIONS[res.event.fromState]).toContain(res.event.toState);
        expect(res.event.entityId).toBe(current.entityId);
        expect(res.event.timestamp).toBe(ts);
        if (pickWasher) washerRt = res.next;
        else tvRt = res.next;

        const journalEvent = toSimulationEventInput(res.event);
        if (journalEvent) journal.append(journalEvent);
      }
    }

    expect(transitionAttempts).toBe(12_000);
    expect(acceptedCount).toBeGreaterThan(2500);
    expect(journal.size).toBeGreaterThan(500);
    const componentSumWh = addWattHours(washerRt.cumulativeEnergyWh, tvRt.cumulativeEnergyWh);
    expect(Math.abs(componentSumWh - expectedHouseholdTotalWh)).toBeLessThanOrEqual(1e-9);

    // Explicit minOnSteps / minOffSteps hold constraint tests.
    let minHold = createApplianceRuntimeState(tv, 15, 'off', { minOnSteps: 2, minOffSteps: 2 });
    expect(
      transitionApplianceState(minHold, 'running', {
        timestamp: t0,
        stepIndex: 0,
        reason: 'manual',
      }),
    ).toMatchObject({ ok: false, violatedConstraint: 'MIN_OFF_TIME_ACTIVE' });
    minHold = advanceApplianceStep(minHold, watts(0), 15, t0, 0).next;
    minHold = advanceApplianceStep(minHold, watts(0), 15, t0, 1).next;

    const startHold = transitionApplianceState(minHold, 'running', {
      timestamp: t0,
      stepIndex: 2,
      reason: 'manual',
    });
    expect(startHold.ok).toBe(true);
    if (!startHold.ok) throw new Error('expected ok');
    minHold = startHold.next;
    expect(
      transitionApplianceState(minHold, 'off', { timestamp: t0, stepIndex: 3, reason: 'manual' }),
    ).toMatchObject({ ok: false, violatedConstraint: 'MIN_ON_TIME_ACTIVE' });
    minHold = advanceApplianceStep(minHold, watts(tv.rated_power_w), 15, t0, 3).next;
    minHold = advanceApplianceStep(minHold, watts(tv.rated_power_w), 15, t0, 4).next;
    const stopAfterHold = transitionApplianceState(minHold, 'off', {
      timestamp: t0,
      stepIndex: 5,
      reason: 'manual',
    });
    expect(stopAfterHold.ok).toBe(true);
    if (!stopAfterHold.ok) throw new Error('expected ok');
    expect(
      transitionApplianceState(stopAfterHold.next, 'running', {
        timestamp: t0,
        stepIndex: 6,
        reason: 'manual',
      }),
    ).toMatchObject({ ok: false, violatedConstraint: 'MIN_OFF_TIME_ACTIVE' });

    // ApplianceModel port check (02.4).
    const model = createHouseholdApplianceModel();
    const out = model.demand({
      appliance: washer,
      step: {
        index: 0,
        start: t0,
        end: ((t0 as number) + 900_000) as typeof t0,
        durationMinutes: 15,
      },
      enabled: true,
    });
    expect(out.loadPower).toBe(500);
    expect(out.loadEnergy).toBe(125);
  });

  it('classifies priority tiers cleanly and rejects invalid user mutations with constraints (05.4, 05.5)', () => {
    const preset = createHouseholdPreset('typical');
    expect(classifyApplianceTier(preset.appliances.find((a) => a.id === 'fridge')!).hilTier).toBe(
      1,
    );
    expect(
      classifyApplianceTier(preset.appliances.find((a) => a.id === 'washing_machine')!).hilTier,
    ).toBe(2);
    expect(classifyApplianceTier(preset.appliances.find((a) => a.id === 'tv')!).hilTier).toBe(3);

    expect(resolveShedOrder()).toEqual(['discretionary', 'flexible', 'important']);
    expect(resolveShedOrder(undefined, true)).toEqual([
      'discretionary',
      'flexible',
      'important',
      'critical',
    ]);

    const proj = projectApplianceTierIndicators(preset.appliances, new Set(['fridge', 'pc']));
    expect(proj.tier1CriticalActive).toBe(true);
    expect(proj.tier2FlexibleActive).toBe(true);
    expect(proj.tier3DiscretionaryActive).toBe(false);

    const t0 = parseInstant('2026-06-21T12:00:00+01:00');
    const badToggle = applyUserHouseholdAction(preset, {
      kind: 'toggle_device',
      applianceId: 'fridge',
      enabled: false,
      timestamp: t0,
      stepIndex: 0,
    });
    expect(badToggle).toMatchObject({
      ok: false,
      violatedConstraint: 'NON_CONTROLLABLE_CRITICAL_LOAD',
    });

    const goodPriority = applyUserHouseholdAction(preset, {
      kind: 'set_priority',
      applianceId: 'tv',
      priority: 'flexible',
      timestamp: t0,
      stepIndex: 1,
    });
    expect(goodPriority.ok).toBe(true);
    if (goodPriority.ok) {
      expect(goodPriority.household.appliances.find((a) => a.id === 'tv')?.priority).toBe(
        'flexible',
      );
      expect(goodPriority.event.kind).toBe('optimization-action');
      expect(goodPriority.event.source).toBe('user');
    }

    const invalidWindow = applyUserHouseholdAction(preset, {
      kind: 'edit_schedule',
      applianceId: 'washing_machine',
      window: { start: '09:00', end: '10:00' },
      timestamp: t0,
      stepIndex: 2,
    });
    expect(invalidWindow).toMatchObject({
      ok: false,
      violatedConstraint: 'FLEXIBLE_WINDOW_TOO_SHORT',
    });

    const badScheduleFixed = applyUserHouseholdAction(preset, {
      kind: 'edit_schedule',
      applianceId: 'fridge',
      window: { start: '09:00', end: '17:00' },
      timestamp: t0,
      stepIndex: 4,
    });
    expect(badScheduleFixed).toMatchObject({
      ok: false,
      violatedConstraint: 'NON_CONTROLLABLE_APPLIANCE',
    });

    // Immutability check: switching presets updates a new simulation without mutating prior trace.
    const grid = createDailyStepGridForScenario(
      baseScenario.simulation.start,
      baseScenario.simulation.timestep_minutes,
      24,
    );
    const priorTrace = simulateHouseholdLoadTrace(
      preset,
      grid,
      baseScenario.site.timezone,
      baseScenario.simulation.seed,
    );
    const priorSnapshot = JSON.stringify(priorTrace);
    const switchPreset = applyUserHouseholdAction(preset, {
      kind: 'apply_preset',
      preset: 'high-consumption',
      timestamp: t0,
      stepIndex: 5,
    });
    expect(switchPreset.ok).toBe(true);
    if (switchPreset.ok) {
      expect(switchPreset.household.preset).toBe('high-consumption');
      expect(switchPreset.event.source).toBe('user');
      expect(JSON.stringify(priorTrace)).toBe(priorSnapshot);
      const updatedTrace = simulateHouseholdLoadTrace(
        switchPreset.household,
        grid,
        baseScenario.site.timezone,
        baseScenario.simulation.seed,
      );
      expect(updatedTrace.totalHouseholdEnergyKwh).toBeGreaterThan(
        priorTrace.totalHouseholdEnergyKwh,
      );
    }
  });
});
