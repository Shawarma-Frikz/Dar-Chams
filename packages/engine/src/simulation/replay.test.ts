import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ENGINE_NAME,
  ENGINE_VERSION,
  balanceDay,
  calculatePvSystemStep,
  createEventJournal,
  createSimulationClock,
  createStepGrid,
  createSyntheticWeather,
  parseInstant,
  wattHours,
} from '../index.ts';
import type { Scenario, StepTerms, TrackerOrientation } from '../index.ts';

const SCENARIOS_DIR = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const COMMITTED_SCENARIOS = [
  'tunis-typical-v1.json',
  'tunis-offgrid-v1.json',
  'tunis-dust-v1.json',
  'tunis-tracking-v1.json',
] as const;

function executeDeterministicRun(scenarioFile: string, speedMultiplier: number) {
  const bytes = readFileSync(join(SCENARIOS_DIR, scenarioFile));
  const scenario = JSON.parse(bytes.toString('utf8')) as Scenario;
  const scenarioSha256 = createHash('sha256').update(bytes).digest('hex');

  const clock = createSimulationClock(scenario, { maximumSpeedMultiplier: 1000 });
  clock.setSpeedMultiplier(speedMultiplier);
  clock.start();

  const grid = createStepGrid(
    parseInstant(scenario.simulation.start),
    scenario.simulation.timestep_minutes,
    scenario.simulation.horizon_hours * 60,
  );

  const weatherFrames = createSyntheticWeather({
    site: scenario.site,
    grid,
    weather: scenario.weather,
    seed: scenario.simulation.seed,
  });

  const journal = createEventJournal(scenario.id, scenario.simulation.seed);
  journal.append({
    kind: 'forecast-updated',
    timestamp: grid.start,
    stepIndex: 0,
    source: 'weather',
    entityId: 'synthetic-weather',
    previousState: null,
    nextState: 'synthetic-ready',
    payload: {
      horizonStart: grid.start,
      horizonEnd: grid.end,
      provenance: 'synthetic-design',
    },
  });

  const stepOutputs: {
    index: number;
    tiltDeg: number;
    pvDcWh: number;
    pvAcWh: number;
    residualWh: number;
    randomDraw: number;
  }[] = [];
  const ledgerTerms: StepTerms[] = [];
  let previousOrientation: TrackerOrientation | undefined;

  while (clock.read().status !== 'complete') {
    const state = clock.stepForward();
    const step = state.currentStep!;
    const frame = weatherFrames[step.index]!;
    const result = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather: frame,
      systemDerate: 1,
      previousOrientation,
    });

    if (previousOrientation && scenario.pv.tracker.enabled) {
      if (previousOrientation.stowed !== result.tracker.stowed) {
        journal.append({
          kind: 'tracker-stowed',
          timestamp: step.start,
          stepIndex: step.index,
          source: 'tracker',
          entityId: 'pv_array',
          previousState: previousOrientation.stowed ? 'stowed' : 'tracking',
          nextState: result.tracker.stowed ? 'stowed' : 'tracking',
          payload: {
            reason: result.tracker.stowed
              ? (result.tracker.stowReason as 'night' | 'high_wind')
              : 'resumed',
            targetTiltDeg: result.tracker.tilt_deg,
            windSpeedMps: frame.windSpeedMps,
          },
        });
      } else if (result.tracker.moved && result.tracker.mountingMode !== 'fixed') {
        journal.append({
          kind: 'tracker-slewed',
          timestamp: step.start,
          stepIndex: step.index,
          source: 'tracker',
          entityId: 'pv_array',
          previousState: previousOrientation.tilt_deg,
          nextState: result.tracker.tilt_deg,
          payload: {
            mountingMode: result.tracker.mountingMode,
            previousAzimuthDeg: previousOrientation.azimuth_deg,
            nextAzimuthDeg: result.tracker.azimuth_deg,
            actuatorEnergy: result.tracker.actuatorEnergy,
          },
        });
      }
    }

    previousOrientation = {
      tilt_deg: result.tracker.tilt_deg,
      azimuth_deg: result.tracker.azimuth_deg,
      stowed: result.tracker.stowed,
    };

    const netWh = result.losses.netDeliveredEnergyWh;
    const terms: StepTerms = {
      pv: result.pv.dcEnergy,
      gridImport: wattHours(Math.max(0, -netWh)),
      batteryDischarge: wattHours(0),
      load: wattHours(Math.max(0, netWh)),
      batteryCharge: wattHours(0),
      gridExport: wattHours(0),
      conversionLoss: result.losses.conversionLoss,
      clippingLoss: result.losses.clippingLoss,
      batteryLoss: wattHours(0),
      standbyLoss: result.losses.auxiliaryEnergy,
    };
    ledgerTerms.push(terms);
    const dayCheck = balanceDay([terms]);

    stepOutputs.push({
      index: step.index,
      tiltDeg: result.tracker.tilt_deg,
      pvDcWh: result.pv.dcEnergy,
      pvAcWh: result.inverter.acEnergy,
      residualWh: dayCheck.residualWh,
      randomDraw: clock.random(),
    });
  }

  const totalBalance = balanceDay(ledgerTerms);
  const events = journal.read();
  const manifest = {
    engineName: ENGINE_NAME,
    engineVersion: ENGINE_VERSION,
    scenarioId: scenario.id,
    scenarioSha256,
    seed: scenario.simulation.seed,
    sourceMode: 'scenario' as const,
    stepCount: stepOutputs.length,
    eventCount: events.length,
    totalPvAcWh: stepOutputs.reduce((sum, item) => sum + item.pvAcWh, 0),
    maxAbsResidualWh: totalBalance.maxAbsStepResidualWh,
    balanced: totalBalance.balanced,
  };

  return { manifest, stepOutputs, events };
}

describe('deterministic replay across committed scenarios (AC-02)', () => {
  it('produces identical outputs, ordered events, and manifests across 3 runs × 4 scenarios', () => {
    for (const file of COMMITTED_SCENARIOS) {
      const run1 = executeDeterministicRun(file, 1);
      const run2 = executeDeterministicRun(file, 60);
      const run3 = executeDeterministicRun(file, 1000);

      expect(run1.manifest.balanced).toBe(true);
      expect(run1.manifest.stepCount).toBe(192);

      for (const candidate of [run2, run3]) {
        expect(candidate.manifest).toEqual(run1.manifest);
        expect(candidate.events).toEqual(run1.events);
        expect(candidate.stepOutputs).toHaveLength(run1.stepOutputs.length);
        for (let i = 0; i < run1.stepOutputs.length; i += 1) {
          const a = run1.stepOutputs[i]!;
          const b = candidate.stepOutputs[i]!;
          const relDiff =
            a.pvAcWh === 0 ? Math.abs(b.pvAcWh) : Math.abs(b.pvAcWh - a.pvAcWh) / a.pvAcWh;
          expect(relDiff).toBeLessThanOrEqual(1e-9);
          expect(b).toEqual(a);
        }
      }
    }
  });
});
