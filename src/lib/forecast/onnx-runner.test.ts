import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createDailyStepGridForScenario,
  createSyntheticWeather,
  stepAt,
  type Scenario,
} from '@dar-chams/engine';
import {
  loadVerifiedOnnxSession,
  runLoadForecastInference,
  runPvForecastInference,
  type OnnxRegistryDocument,
} from './onnx-runner.ts';

const ROOT = process.cwd();
const TYPICAL_SCENARIO = JSON.parse(
  readFileSync(join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;
const REGISTRY = JSON.parse(
  readFileSync(join(ROOT, 'models', 'registry.json'), 'utf8'),
) as OnnxRegistryDocument;

describe('07.3 pinned onnxruntime-web verification & inference', () => {
  it('verifies SHA-256 of committed PV & Load ONNX artifacts, runs 24-horizon inference, and rejects silent substitution', async () => {
    const pvDesc = REGISTRY.models.find((m) => m.target === 'pv_ac_watts')!;
    const loadDesc = REGISTRY.models.find((m) => m.target === 'load_watts')!;
    const pvBytes = new Uint8Array(readFileSync(join(ROOT, pvDesc.onnxFile)));
    const loadBytes = new Uint8Array(readFileSync(join(ROOT, loadDesc.onnxFile)));

    // FR-FCT-06: Reject tampered artifact silently substituted under descriptor.
    const tampered = new Uint8Array(pvBytes);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    await expect(
      loadVerifiedOnnxSession({ descriptor: pvDesc, modelBytes: tampered }),
    ).rejects.toThrow(/SHA-256 mismatch/);

    const pvSession = await loadVerifiedOnnxSession({ descriptor: pvDesc, modelBytes: pvBytes });
    const loadSession = await loadVerifiedOnnxSession({
      descriptor: loadDesc,
      modelBytes: loadBytes,
    });

    const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 60, 26);
    const weather = createSyntheticWeather({
      site: TYPICAL_SCENARIO.site,
      grid,
      weather: TYPICAL_SCENARIO.weather,
      seed: TYPICAL_SCENARIO.simulation.seed,
    });
    const originInstant = stepAt(grid, 0).start;
    const forecastFrames = weather.slice(1, 25);

    const pvOut = await runPvForecastInference({
      session: pvSession,
      descriptor: pvDesc,
      scenario: TYPICAL_SCENARIO,
      originInstant,
      pvLag0W: 0,
      pvLag1hW: 0,
      forecastFrames,
    });
    expect(pvOut.forecast.fallbackUsed).toBe(false);
    expect(pvOut.forecast.points).toHaveLength(24);
    expect(Math.max(...pvOut.forecast.points.map((p) => p.predictedWatts))).toBeGreaterThan(500);
    expect(pvOut.health?.artifactVerified).toBe(true);

    const loadOut = await runLoadForecastInference({
      session: loadSession,
      descriptor: loadDesc,
      scenario: TYPICAL_SCENARIO,
      originInstant,
      loadLag0W: 420,
      loadLag1hW: 450,
      loadLag24hW: 430,
      loadSameHourHistMeanW: 440,
      dailyMeanLoadW: 620,
      forecastFrames,
    });
    expect(loadOut.forecast.fallbackUsed).toBe(false);
    expect(loadOut.forecast.points).toHaveLength(24);
    expect(loadOut.forecast.points.every((p) => p.predictedWatts > 0)).toBe(true);

    // Graceful fallback when session is unavailable.
    const fallbackPv = await runPvForecastInference({
      session: null,
      descriptor: pvDesc,
      scenario: TYPICAL_SCENARIO,
      originInstant,
      pvLag0W: 250,
      pvLag1hW: 200,
      forecastFrames,
    });
    expect(fallbackPv.forecast.fallbackUsed).toBe(true);
    expect(fallbackPv.forecast.points.every((p) => p.predictedWatts === 250)).toBe(true);
  });
});
