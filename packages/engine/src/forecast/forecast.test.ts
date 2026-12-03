import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOAD_FEATURE_BOUNDS,
  LOAD_FEATURE_NAMES,
  PV_FEATURE_BOUNDS,
  PV_FEATURE_NAMES,
  buildLoadFeatureVector,
  buildPvFeatureVector,
  createDailyStepGridForScenario,
  createModelHealthMonitor,
  evaluateModelRetentionGate,
  forecastLoadWeatherDrivenBaseline,
  forecastPersistenceBaseline,
  forecastPvWeatherDrivenBaseline,
  forecastTimeOfDayBaseline,
  scoreForecastHorizons,
  stepAt,
  verifyModelDescriptorIntegrity,
  watts,
  type ForecastModelDescriptor,
  type Scenario,
} from '../index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const typicalScenario = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;
const modelRegistry = JSON.parse(readFileSync(join(ROOT, 'models', 'registry.json'), 'utf8')) as {
  readonly models: readonly ForecastModelDescriptor[];
};

describe('Phase 07 forecasting baselines, metrics, and health monitoring (07.2–07.4)', () => {
  it('enforces causal origins on persistence, time-of-day, and weather baselines (FR-FCT-02, FR-FCT-03)', () => {
    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 60, 48);
    const originStep = stepAt(grid, 24);
    const originInstant = originStep.start;

    // Deliberately include future entries in raw history to prove time_of_day filters strictly <= originInstant.
    const history = Array.from({ length: 48 }, (_, i) => ({
      instant: stepAt(grid, i).start,
      watts: watts(i <= 24 ? 300 + (i % 24) * 10 : 99_999),
    }));

    const targets = [1, 2, 3].map((h) => ({
      horizonHours: h,
      instant: stepAt(grid, 24 + h).start,
      forecastGhiWm2: 650,
      forecastTempC: 28,
    }));

    const persist = forecastPersistenceBaseline({
      originInstant,
      originObservedWatts: watts(history[24]!.watts),
      targetInstants: targets,
    });
    expect(persist.points.map((p) => p.predictedWatts)).toEqual([300, 300, 300]);

    const tod = forecastTimeOfDayBaseline({
      originInstant,
      history,
      timezone: typicalScenario.site.timezone,
      targetInstants: targets,
    });
    expect(tod.points.map((p) => p.predictedWatts)).toEqual([310, 320, 330]);

    const pvBase = forecastPvWeatherDrivenBaseline({
      originInstant,
      site: typicalScenario.site,
      installedDcKwp: typicalScenario.pv.installed_dc_kwp,
      targets,
    });
    expect(pvBase.points.every((p) => p.provenance === 'F')).toBe(true);

    const loadBase = forecastLoadWeatherDrivenBaseline({
      originInstant,
      history,
      timezone: typicalScenario.site.timezone,
      targets,
    });
    expect(loadBase.points.map((p) => p.predictedWatts)).toEqual([390, 400, 410]);

    expect(() =>
      forecastPersistenceBaseline({
        originInstant,
        originObservedWatts: watts(100),
        targetInstants: [{ horizonHours: 0, instant: originInstant }],
      }),
    ).toThrow(/FR-FCT-03/);
  });

  it('implements FR-FCT-05 conditional MAPE and AC-07 retention gate cleanly', () => {
    const samples = [
      // Horizon 1: low mean < 10% of series non-zero mean (nighttime) -> MAPE must be null (n/a).
      { horizonHours: 1, observedWatts: 20, modelPredictedWatts: 18, baselinePredictedWatts: 40 },
      { horizonHours: 1, observedWatts: 30, modelPredictedWatts: 25, baselinePredictedWatts: 45 },
      // Horizon 2: high mean -> numeric MAPE and positive skill.
      {
        horizonHours: 2,
        observedWatts: 1000,
        modelPredictedWatts: 960,
        baselinePredictedWatts: 820,
      },
      {
        horizonHours: 2,
        observedWatts: 1200,
        modelPredictedWatts: 1140,
        baselinePredictedWatts: 950,
      },
    ];
    const scored = scoreForecastHorizons({ samples, baselineName: 'time_of_day' });
    expect(scored[0]!.mapePct).toBeNull();
    expect(scored[1]!.mapePct).not.toBeNull();
    const passGate = evaluateModelRetentionGate(scored);
    expect(passGate.retained).toBe(true);

    // Reject if any horizon regresses > 5% vs baseline even when median skill > 0.
    const badHorizon = scoreForecastHorizons({
      samples: [
        ...samples,
        {
          horizonHours: 3,
          observedWatts: 900,
          modelPredictedWatts: 650,
          baselinePredictedWatts: 880,
        },
      ],
      baselineName: 'time_of_day',
    });
    const failGate = evaluateModelRetentionGate(badHorizon);
    expect(failGate.retained).toBe(false);
    expect(failGate.worstHorizonRegressionPct).toBeGreaterThan(5);
  });

  it('verifies committed ONNX registry descriptors, rejects silent artifact substitution (FR-FCT-06), and tracks model health/drift (07.4)', () => {
    expect(modelRegistry.models).toHaveLength(2);
    const pvDesc = modelRegistry.models.find((m) => m.target === 'pv_ac_watts')!;
    const loadDesc = modelRegistry.models.find((m) => m.target === 'load_watts')!;
    expect(pvDesc.retained).toBe(true);
    expect(loadDesc.retained).toBe(true);
    expect(pvDesc.featureNames).toEqual([...PV_FEATURE_NAMES]);
    expect(loadDesc.featureNames).toEqual([...LOAD_FEATURE_NAMES]);

    expect(verifyModelDescriptorIntegrity(pvDesc, pvDesc.onnxSha256).ok).toBe(true);
    expect(verifyModelDescriptorIntegrity(pvDesc, '0'.repeat(64)).ok).toBe(false);

    // Build causal feature vectors to confirm matching dimensions.
    const t = stepAt(createDailyStepGridForScenario('2026-06-21T12:00:00+01:00', 60, 2), 0).start;
    expect(
      buildPvFeatureVector({
        horizonHours: 1,
        targetInstant: t,
        site: typicalScenario.site,
        forecastGhiWm2: 850,
        forecastDniWm2: 700,
        forecastDhiWm2: 150,
        forecastTempC: 31,
        installedDcKwp: typicalScenario.pv.installed_dc_kwp,
        pvLag0W: 2100,
        pvLag1hW: 1900,
      }),
    ).toHaveLength(PV_FEATURE_NAMES.length);
    expect(
      buildLoadFeatureVector({
        horizonHours: 1,
        targetInstant: t,
        timezone: typicalScenario.site.timezone,
        forecastTempC: 31,
        loadLag0W: 850,
        loadLag1hW: 800,
        loadLag24hW: 820,
        loadSameHourHistMeanW: 810,
        dailyMeanLoadW: 690,
      }),
    ).toHaveLength(LOAD_FEATURE_NAMES.length);

    const trainedMs = Date.parse(pvDesc.trainedAt);
    const healthyMonitor = createModelHealthMonitor({
      descriptor: pvDesc,
      observedArtifactSha256: pvDesc.onnxSha256,
      featureNames: PV_FEATURE_NAMES,
      featureBounds: PV_FEATURE_BOUNDS,
      driftMaeThresholdWatts: 300,
      staleAfterDays: 30,
    });
    healthyMonitor.recordInference({
      featureRows: [[1, 60, 0.86, 800, 650, 150, 28, 850, 3, 2100, 1900, 0, -1]],
      fallbackUsed: false,
    });
    healthyMonitor.recordResidual({ predictedWatts: 2150, actualWatts: 2100 });
    const okSnap = healthyMonitor.snapshot(trainedMs + 2 * 86_400_000);
    expect(okSnap.status).toBe('healthy');
    expect(okSnap.artifactVerified).toBe(true);
    expect(okSnap.retrainingPermittedOnTest).toBe(false);

    // Trigger missing value, out-of-bounds feature, and drift.
    healthyMonitor.recordInference({
      featureRows: [[1, 60, 0.86, 2500, Number.NaN, 150, 28, 850, 3, 2100, 1900, 0, -1]],
      fallbackUsed: true,
      fallbackReason: 'bad_inputs',
    });
    for (let i = 0; i < 6; i += 1) {
      healthyMonitor.recordResidual({ predictedWatts: 2200, actualWatts: 1500 });
    }
    const drifted = healthyMonitor.snapshot(trainedMs + 2 * 86_400_000);
    expect(drifted.driftDetected).toBe(true);
    expect(drifted.missingValueCount).toBe(1);
    expect(drifted.outOfBoundsFeatureCount).toBe(1);
    expect(drifted.outOfBoundsFeatures).toEqual(['forecast_ghi_wm2']);
    expect(drifted.fallbackFrequency).toBeCloseTo(0.5);
    expect(drifted.status).toBe('degraded');

    // Stale model flag triggers after staleAfterDays threshold.
    const staleMonitor = createModelHealthMonitor({
      descriptor: loadDesc,
      observedArtifactSha256: loadDesc.onnxSha256,
      featureNames: LOAD_FEATURE_NAMES,
      featureBounds: LOAD_FEATURE_BOUNDS,
      staleAfterDays: 14,
    });
    expect(staleMonitor.snapshot(trainedMs + 20 * 86_400_000).staleModel).toBe(true);
    expect(staleMonitor.snapshot(trainedMs + 20 * 86_400_000).status).toBe('stale');

    // Corrupted artifact hash forces fallback status.
    const badArtifactMonitor = createModelHealthMonitor({
      descriptor: loadDesc,
      observedArtifactSha256: 'f'.repeat(64),
      featureNames: LOAD_FEATURE_NAMES,
      featureBounds: LOAD_FEATURE_BOUNDS,
    });
    expect(badArtifactMonitor.snapshot(trainedMs + 1000).artifactVerified).toBe(false);
    expect(badArtifactMonitor.snapshot(trainedMs + 1000).status).toBe('fallback');
  });
});
