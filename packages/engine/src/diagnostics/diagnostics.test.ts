import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  celsius,
  createDailyStepGridForScenario,
  detectSystemAnomalies,
  diagnoseScenarioFaults,
  evaluateAnomalyDetectionBenchmark,
  stepAt,
  type InjectedFaultGroundTruth,
  type ObservableDiagnosticStep,
  type Scenario,
  type WeatherFrame,
} from '../index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const dustScenario = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-dust-v1.json'), 'utf8'),
) as Scenario;
const typicalScenario = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;

describe('Phase 07.5 fault attribution & anomaly detection (AC-08, FR-ANM-01..03)', () => {
  it('attributes exact kWh lost, severity, evidence window, and root cause on tunis-dust-v1.json and shaded scenarios', () => {
    const dustDiag = diagnoseScenarioFaults({ scenario: dustScenario, horizonHours: 24 });
    expect(dustDiag.scenarioId).toBe('tunis-dust-v1');
    expect(dustDiag.provenance).toBe('D');
    const soiling = dustDiag.diagnostics.find((d) => d.faultType === 'soiling_dust');
    expect(soiling).toBeDefined();
    expect(soiling!.kwhLost).toBeGreaterThan(0.5);
    expect(['medium', 'high']).toContain(soiling!.severity);
    expect(soiling!.evidenceWindow.activeSteps).toBeGreaterThan(20);
    expect(soiling!.rootCauseSummary).toMatch(/12\.0%.*kWh/);
    expect(soiling!.falsePositiveCaveat.length).toBeGreaterThan(10);

    // Shaded scenario (50% morning shading across 09:00–12:00) + clear weather + high thermal / clipping.
    const shadedScenario: Scenario = {
      ...typicalScenario,
      id: 'tunis-shaded-test',
      pv: {
        ...typicalScenario.pv,
        soiling_loss: 0.02,
        shading_profile: {
          windows: [{ start: '09:00', end: '12:00', shading_loss: 0.5 }],
        },
      },
    };
    const grid = createDailyStepGridForScenario(shadedScenario.simulation.start, 15, 24);
    const clearHotWeather: WeatherFrame[] = Array.from({ length: grid.stepCount }, (_, i) => ({
      instant: stepAt(grid, i).start,
      ambientTemperature: celsius(37),
      globalHorizontalIrradianceWm2: 920,
      directNormalIrradianceWm2: 800,
      diffuseHorizontalIrradianceWm2: 120,
      windSpeedMps: 2,
      provenance: 'S',
    }));

    // Also verify unexplained_underproduction when an observed AC trace falls short of modeled expectation.
    const baselineClean = diagnoseScenarioFaults({
      scenario: shadedScenario,
      horizonHours: 24,
      weatherFrames: clearHotWeather,
    });
    expect(baselineClean.diagnostics.some((d) => d.faultType === 'shading_window')).toBe(true);
    expect(baselineClean.diagnostics.some((d) => d.faultType === 'thermal_derating')).toBe(true);
    const shading = baselineClean.diagnostics.find((d) => d.faultType === 'shading_window')!;
    expect(shading.kwhLost).toBeGreaterThan(1);
    expect(shading.rootCauseSummary).toMatch(/shading window/i);

    const faultedAcW = Array.from({ length: grid.stepCount }, (_, i) =>
      i >= 48 && i <= 63 ? 300 : 1200,
    );
    const withUnexplained = diagnoseScenarioFaults({
      scenario: shadedScenario,
      horizonHours: 24,
      weatherFrames: clearHotWeather,
      observedAcPowerByStepW: faultedAcW,
    });
    expect(
      withUnexplained.diagnostics.some((d) => d.faultType === 'unexplained_underproduction'),
    ).toBe(true);
  });

  it('meets AC-08 provisional thresholds (precision >= 0.7, recall >= 0.8, median latency <= 2.0h) using observable inputs only', () => {
    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 15, 24);

    function makeNominalEpisode(): ObservableDiagnosticStep[] {
      return Array.from({ length: grid.stepCount }, (_, i) => {
        const step = stepAt(grid, i);
        const daylight = i >= 24 && i <= 72 ? Math.sin(((i - 24) / 48) * Math.PI) : 0;
        const expPv = daylight * 2400;
        const expLoad = 350 + (i >= 32 && i <= 88 ? 500 : 0);
        return {
          stepIndex: i,
          start: step.start,
          end: step.end,
          expectedPvAcWatts: expPv,
          observedPvAcWatts: expPv,
          expectedLoadWatts: expLoad,
          observedLoadWatts: expLoad,
          expectedSoc: 0.55,
          observedSoc: 0.55,
          expectedTrackerTiltDeg: daylight > 0 ? 35 : 0,
          observedTrackerTiltDeg: daylight > 0 ? 35 : 0,
          trackerWindStowed: false,
        };
      });
    }

    // Episode 1: PV underproduction fault (step 36..52) + single-step cloud spike noise at step 28 (ignored!).
    const ep1 = makeNominalEpisode().map((s) => {
      if (s.stepIndex === 28) return { ...s, observedPvAcWatts: s.expectedPvAcWatts * 0.5 };
      if (s.stepIndex >= 36 && s.stepIndex <= 52) {
        return { ...s, observedPvAcWatts: s.expectedPvAcWatts * 0.55 };
      }
      return s;
    });
    const gt1: InjectedFaultGroundTruth[] = [
      {
        faultType: 'pv_underproduction',
        startStepIndex: 36,
        endStepIndex: 52,
        timestepMinutes: 15,
      },
    ];

    // Episode 2: Abnormal load spike (step 40..48) + SOC inconsistency (step 60..66) + wind-stowed tracker (no false tracker fault!).
    const ep2 = makeNominalEpisode().map((s) => {
      let next = { ...s };
      if (s.stepIndex >= 40 && s.stepIndex <= 48) {
        next = { ...next, observedLoadWatts: next.expectedLoadWatts + 1800 };
      }
      if (s.stepIndex >= 60 && s.stepIndex <= 66) {
        next = { ...next, observedSoc: 0.35 };
      }
      if (s.stepIndex >= 30 && s.stepIndex <= 34) {
        next = { ...next, observedTrackerTiltDeg: 0, trackerWindStowed: true };
      }
      return next;
    });
    const gt2: InjectedFaultGroundTruth[] = [
      { faultType: 'load_spike', startStepIndex: 40, endStepIndex: 48, timestepMinutes: 15 },
      { faultType: 'soc_inconsistency', startStepIndex: 60, endStepIndex: 66, timestepMinutes: 15 },
    ];

    // Episode 3: Calm-day stuck tracker fault (step 44..52).
    const ep3 = makeNominalEpisode().map((s) =>
      s.stepIndex >= 44 && s.stepIndex <= 52
        ? { ...s, observedTrackerTiltDeg: 0, trackerWindStowed: false }
        : s,
    );
    const gt3: InjectedFaultGroundTruth[] = [
      { faultType: 'tracker_fault', startStepIndex: 44, endStepIndex: 52, timestepMinutes: 15 },
    ];

    const anomalies = detectSystemAnomalies(ep2);
    expect(anomalies.some((a) => a.faultType === 'tracker_fault')).toBe(false);
    expect(anomalies.every((a) => a.falsePositiveCaveat.length > 0)).toBe(true);

    const bench = evaluateAnomalyDetectionBenchmark([
      { steps: ep1, groundTruth: gt1 },
      { steps: ep2, groundTruth: gt2 },
      { steps: ep3, groundTruth: gt3 },
    ]);
    expect(bench.length).toBe(4);
    for (const metric of bench) {
      expect(metric.precision).toBeGreaterThanOrEqual(0.7);
      expect(metric.recall).toBeGreaterThanOrEqual(0.8);
      expect(metric.medianLatencyHours).toBeLessThanOrEqual(2.0);
      expect(metric.meetsAc08ProvisionalGate).toBe(true);
    }
  });
});
