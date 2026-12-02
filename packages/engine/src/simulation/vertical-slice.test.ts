import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DAILY_BALANCE_TOLERANCE_WH,
  buildWokwiDownlinkCommand,
  parseWokwiReplayJsonl,
  parseWokwiTelemetryPayload,
  runVerticalSlice24h,
} from '../index.ts';
import type { Scenario } from '../index.ts';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const readScenario = (name: string): Scenario =>
  JSON.parse(readFileSync(join(ROOT, 'scenarios', name), 'utf8')) as Scenario;

describe('Phase 04A vertical slice coordinator & offline HIL replay (04A.1, 04A.4)', () => {
  it('runs a balanced 24h vertical slice for fixed, dusty, and single-axis tracking scenarios', () => {
    for (const file of ['tunis-typical-v1.json', 'tunis-tracking-v1.json', 'tunis-dust-v1.json']) {
      const scenario = readScenario(file);
      const run = runVerticalSlice24h(scenario);

      expect(run.steps).toHaveLength(96);
      expect(run.dailyBalance.balanced).toBe(true);
      expect(Math.abs(run.dailyBalance.residualWh)).toBeLessThanOrEqual(DAILY_BALANCE_TOLERANCE_WH);
      expect(run.totalExpectedClearSkyAcKwh).toBeGreaterThan(run.totalActualAcKwh);

      for (const step of run.steps) {
        expect(step.batteryStateOfCharge).toBeGreaterThanOrEqual(scenario.battery.min_soc);
        expect(step.batteryStateOfCharge).toBeLessThanOrEqual(scenario.battery.max_soc);
        expect(step.batteryStoredKwh).toBeGreaterThan(0);
        expect(step.batteryUsableKwh).toBeGreaterThanOrEqual(0);
      }

      if (file === 'tunis-tracking-v1.json') {
        expect(run.trackerEnabled).toBe(true);
        const tilts = new Set(run.steps.map((s) => Math.round(s.trackerTiltDeg)));
        expect(tilts.size).toBeGreaterThan(3);
      }
      if (file === 'tunis-dust-v1.json') {
        const totalSoilingWh = run.steps.reduce((acc, s) => acc + s.lossesWh.soilingLossWh, 0);
        const typicalSoilingWh = runVerticalSlice24h(
          readScenario('tunis-typical-v1.json'),
        ).steps.reduce((acc, s) => acc + s.lossesWh.soilingLossWh, 0);
        expect(totalSoilingWh).toBeGreaterThan(typicalSoilingWh);
      }
    }

    const shadedScenario: Scenario = {
      ...readScenario('tunis-dust-v1.json'),
      pv: {
        ...readScenario('tunis-dust-v1.json').pv,
        shading_profile: { windows: [{ start: '11:00', end: '14:00', shading_loss: 0.45 }] },
      },
    };
    const shadedRun = runVerticalSlice24h(shadedScenario);
    expect(shadedRun.dailyBalance.balanced).toBe(true);
    expect(shadedRun.steps.reduce((acc, s) => acc + s.lossesWh.shadingLossWh, 0)).toBeGreaterThan(
      0,
    );
  });

  it('builds strictly <= 5V bounded Wokwi downlink commands from step snapshots', () => {
    const trackingRun = runVerticalSlice24h(readScenario('tunis-tracking-v1.json'));
    const noonStep = trackingRun.steps[48]!;
    const nightStep = trackingRun.steps[0]!;

    const noonCmd = buildWokwiDownlinkCommand(noonStep);
    expect(noonCmd.low_voltage_only).toBe(true);
    expect(noonCmd.tilt_deg).toBeGreaterThanOrEqual(0);
    expect(noonCmd.tilt_deg).toBeLessThanOrEqual(90);
    expect(noonCmd.stow).toBe(false);

    const nightCmd = buildWokwiDownlinkCommand(nightStep);
    expect(nightCmd.stow).toBe(true);
  });

  it('parses the committed offline JSONL replay fixture deterministically, matches its provenance metadata, and rejects invalid units', () => {
    const jsonl = readFileSync(join(ROOT, 'fixtures', 'wokwi-04a-60s.jsonl'), 'utf8');
    const meta = JSON.parse(
      readFileSync(join(ROOT, 'fixtures', 'wokwi-04a-60s.meta.json'), 'utf8'),
    ) as {
      captureKind: string;
      genuineCaptureVerified: boolean;
      sampleCount: number;
      uptimeRangeSeconds: [number, number];
      recordedAtUtc: string | null;
    };
    const first = parseWokwiReplayJsonl(jsonl);
    const second = parseWokwiReplayJsonl(jsonl);

    expect(first.length).toBeGreaterThan(0);
    expect(first).toHaveLength(meta.sampleCount);
    expect(first).toEqual(second);
    expect(first[0]?.uptimeS).toBe(meta.uptimeRangeSeconds[0]);
    expect(first.at(-1)?.uptimeS).toBe(meta.uptimeRangeSeconds[1]);
    expect(first.every((f) => f.provenance === 'S')).toBe(true);
    for (let i = 1; i < first.length; i += 1) {
      expect(first[i]!.sequence).toBeGreaterThan(first[i - 1]!.sequence);
      expect(first[i]!.uptimeS).toBeGreaterThanOrEqual(first[i - 1]!.uptimeS);
    }
    if (meta.captureKind === 'wokwi-capture') {
      expect(meta.genuineCaptureVerified).toBe(true);
      expect(typeof meta.recordedAtUtc).toBe('string');
      expect(first.every((f) => f.sourceMode === 'wokwi')).toBe(true);
    }

    expect(() =>
      parseWokwiTelemetryPayload({
        schema_version: '0.1.0',
        device_id: 'esp32-wokwi-01',
        source_mode: 'wokwi',
        sequence: 1,
        timestamp_ms: 1000,
        uptime_s: 2,
        measurements: [
          { name: 'ambient_temp_c', value: 25, unit: '°C', class: 'S' },
          { name: 'relative_humidity_pct', value: 50, unit: '%', class: 'S' },
          { name: 'light_proxy', value: 500, unit: 'W/m²', class: 'S' },
        ],
        actuators: { enabled: false, servo_tilt_deg: 0, stowed: true },
      }),
    ).toThrow(/unit "unitless"/);
  });
});
