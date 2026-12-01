import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  balanceStep,
  calculatePvSystemStep,
  celsius,
  createStepGrid,
  createSyntheticWeather,
  estimateClearSkyIrradiance,
  parseInstant,
  resolveTrackerOrientation,
  solarPositionAt,
  stepAt,
  wattHours,
} from '../index.ts';
import type { Scenario } from '../index.ts';

const SCENARIOS = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const readScenario = (name: string): Scenario =>
  JSON.parse(readFileSync(join(SCENARIOS, name), 'utf8')) as Scenario;

describe('active solar tracking and expected-vs-actual loss breakdown', () => {
  it('keeps fixed arrays static with zero actuator energy', () => {
    const fixed = readScenario('tunis-typical-v1.json');
    const grid = createStepGrid(parseInstant('2026-06-21T12:00:00+01:00'), 15, 15);
    const result = resolveTrackerOrientation({
      system: fixed.pv,
      step: stepAt(grid, 0),
      site: fixed.site,
      windSpeedMps: 20,
    });
    expect(result.mountingMode).toBe('fixed');
    expect(result.tilt_deg).toBe(fixed.pv.tilt_deg);
    expect(result.azimuth_deg).toBe(fixed.pv.azimuth_deg);
    expect(result.stowed).toBe(false);
    expect(result.moved).toBe(false);
    expect(result.actuatorPower).toBe(0);
    expect(result.actuatorEnergy).toBe(0);
  });

  it('tracks sun angle within mechanical limits, respects deadband, and stows at night or high wind', () => {
    const tracking = readScenario('tunis-tracking-v1.json');
    const noon = parseInstant('2026-12-21T12:20:00+01:00');
    const grid = createStepGrid(noon, 15, 30);

    // Winter solar noon in Tunis has elevation ~29.8°, optimal tilt ~60.2°, clamped to max_tilt_deg = 60°.
    const winterNoon = resolveTrackerOrientation({
      system: tracking.pv,
      step: stepAt(grid, 0),
      site: tracking.site,
      windSpeedMps: 3,
      previousOrientation: { tilt_deg: 10, azimuth_deg: 180, stowed: true },
    });
    expect(winterNoon.mountingMode).toBe('single_axis_roof');
    expect(winterNoon.stowed).toBe(false);
    expect(winterNoon.tilt_deg).toBe(60);
    expect(winterNoon.azimuth_deg).toBe(180);
    expect(winterNoon.moved).toBe(true);
    expect(winterNoon.actuatorPower).toBe(15);
    expect(winterNoon.actuatorEnergy).toBeCloseTo(3.75, 8);

    // Next 15-min step stays within 2° deadband -> holds tilt and draws idle power only.
    const nextStep = resolveTrackerOrientation({
      system: tracking.pv,
      step: stepAt(grid, 1),
      site: tracking.site,
      windSpeedMps: 3,
      previousOrientation: {
        tilt_deg: winterNoon.tilt_deg,
        azimuth_deg: winterNoon.azimuth_deg,
        stowed: false,
      },
    });
    expect(nextStep.moved).toBe(false);
    expect(nextStep.tilt_deg).toBe(winterNoon.tilt_deg);
    expect(nextStep.actuatorPower).toBe(1);
    expect(nextStep.actuatorEnergy).toBeCloseTo(0.25, 8);

    // High wind overrides tracking and moves to stow_tilt_deg = 10°.
    const windStow = resolveTrackerOrientation({
      system: tracking.pv,
      step: stepAt(grid, 1),
      site: tracking.site,
      windSpeedMps: 16,
      previousOrientation: {
        tilt_deg: winterNoon.tilt_deg,
        azimuth_deg: winterNoon.azimuth_deg,
        stowed: false,
      },
    });
    expect(windStow.stowed).toBe(true);
    expect(windStow.stowReason).toBe('high_wind');
    expect(windStow.tilt_deg).toBe(10);
    expect(windStow.moved).toBe(true);

    // Night stows automatically when sun elevation <= 0.
    const midnightGrid = createStepGrid(parseInstant('2026-06-21T00:00:00+01:00'), 15, 15);
    const nightStow = resolveTrackerOrientation({
      system: tracking.pv,
      step: stepAt(midnightGrid, 0),
      site: tracking.site,
      windSpeedMps: 1,
      previousOrientation: { tilt_deg: 30, azimuth_deg: 180, stowed: false },
    });
    expect(nightStow.stowed).toBe(true);
    expect(nightStow.stowReason).toBe('night');
    expect(nightStow.tilt_deg).toBe(10);
  });

  it('tracks both tilt and azimuth for optional dual-axis ground-mount arrays', () => {
    const base = readScenario('tunis-tracking-v1.json');
    const dualPv = {
      ...base.pv,
      tracker: {
        enabled: true as const,
        axes: 2 as const,
        mounting_mode: 'dual_axis_ground' as const,
        min_tilt_deg: 0,
        max_tilt_deg: 85,
        min_azimuth_deg: 60,
        max_azimuth_deg: 300,
        deadband_deg: 1,
        stow_tilt_deg: 5,
        stow_wind_mps: 18,
        actuator_power_w: 25,
        idle_power_w: 2,
      },
    };
    const instant = parseInstant('2026-06-21T09:00:00+01:00');
    const grid = createStepGrid(instant, 15, 15);
    const sun = solarPositionAt(instant, base.site);
    const result = resolveTrackerOrientation({
      system: dualPv,
      step: stepAt(grid, 0),
      site: base.site,
      windSpeedMps: 2,
    });
    expect(result.mountingMode).toBe('dual_axis_ground');
    expect(result.tilt_deg).toBeCloseTo(90 - sun.elevation_deg, 6);
    expect(result.azimuth_deg).toBeCloseTo(sun.azimuth_deg, 6);
  });

  it('emits expected clear-sky baseline, attributed losses, and ledger-balanced auxiliary draw', () => {
    const scenario = readScenario('tunis-tracking-v1.json');
    const shadedPv = {
      ...scenario.pv,
      soiling_loss: 0.12,
      shading_profile: { windows: [{ start: '12:00', end: '13:00', shading_loss: 0.4 }] },
    };
    const noon = parseInstant('2026-06-21T12:15:00+01:00');
    const step = stepAt(createStepGrid(noon, 15, 15), 0);
    const sun = solarPositionAt(noon, scenario.site);
    const clear = estimateClearSkyIrradiance(sun.elevation_deg);

    // Cloudy weather: 60% of clear-sky irradiance, hot ambient 38 °C.
    const cloudyStep = calculatePvSystemStep({
      system: shadedPv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      systemDerate: 0.96,
      weather: {
        instant: noon,
        ambientTemperature: celsius(38),
        globalHorizontalIrradianceWm2: clear.globalHorizontalIrradianceWm2 * 0.6,
        directNormalIrradianceWm2: clear.directNormalIrradianceWm2 * 0.6,
        diffuseHorizontalIrradianceWm2: clear.diffuseHorizontalIrradianceWm2 * 0.6,
        windSpeedMps: 3,
        provenance: 'S',
      },
      clearSkyWeather: clear,
    });

    expect(cloudyStep.losses.expectedClearSkyAcEnergy).toBeGreaterThan(
      cloudyStep.losses.grossAcEnergy,
    );
    expect(cloudyStep.losses.cloudLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.temperatureLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.soilingLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.shadingLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.systemLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.conversionLoss).toBeGreaterThan(0);
    expect(cloudyStep.losses.actuatorLoss).toBeGreaterThan(0);

    // Ledger closes cleanly when auxiliary standby + actuator energy are supplied to the bus.
    const stepBalance = balanceStep({
      pv: cloudyStep.pv.dcEnergy,
      gridImport: wattHours(0),
      batteryDischarge: wattHours(0),
      load: wattHours(Math.max(0, cloudyStep.losses.netDeliveredEnergyWh)),
      batteryCharge: wattHours(0),
      gridExport: wattHours(0),
      conversionLoss: cloudyStep.losses.conversionLoss,
      clippingLoss: cloudyStep.losses.clippingLoss,
      batteryLoss: wattHours(0),
      standbyLoss: cloudyStep.losses.auxiliaryEnergy,
    });
    expect(stepBalance.balanced).toBe(true);
    expect(Math.abs(stepBalance.residualWh)).toBeLessThanOrEqual(1e-6);

    // Night produces zero gross AC and zero expected clear-sky AC.
    const nightInstant = parseInstant('2026-06-21T01:00:00+01:00');
    const nightStep = calculatePvSystemStep({
      system: shadedPv,
      inverter: scenario.inverter,
      step: stepAt(createStepGrid(nightInstant, 15, 15), 0),
      site: scenario.site,
      systemDerate: 0.96,
      weather: {
        instant: nightInstant,
        ambientTemperature: celsius(22),
        globalHorizontalIrradianceWm2: 0,
        directNormalIrradianceWm2: 0,
        diffuseHorizontalIrradianceWm2: 0,
        windSpeedMps: 2,
        provenance: 'S',
      },
    });
    expect(nightStep.losses.grossAcEnergy).toBe(0);
    expect(nightStep.losses.expectedClearSkyAcEnergy).toBe(0);
    expect(nightStep.tracker.stowed).toBe(true);
  });

  it('produces higher clear-sky net daily energy with single-axis tracking than fixed tilt', () => {
    const fixed = readScenario('tunis-typical-v1.json');
    const tracking = readScenario('tunis-tracking-v1.json');

    // Use a winter solstice day (2026-12-21) where 30° fixed tilt differs strongly from sun elevation,
    // plus summer solstice (2026-06-21) to verify clear-sky advantage across seasons.
    for (const startIso of ['2026-06-21T00:00:00+01:00', '2026-12-21T00:00:00+01:00']) {
      const grid = createStepGrid(parseInstant(startIso), 15, 24 * 60);
      const synthetic = createSyntheticWeather({
        site: fixed.site,
        grid,
        weather: fixed.weather,
        seed: fixed.simulation.seed,
      });

      const runDay = (scenario: Scenario) => {
        let prev = undefined as
          { tilt_deg: number; azimuth_deg: number; stowed: boolean } | undefined;
        let grossAcWh = 0;
        let actuatorWh = 0;
        for (let i = 0; i < grid.stepCount; i += 1) {
          const step = stepAt(grid, i);
          const sun = solarPositionAt(step.start, scenario.site);
          const clear = estimateClearSkyIrradiance(sun.elevation_deg);
          const baseWeather = synthetic[i]!;
          const clearWeather = {
            ...baseWeather,
            globalHorizontalIrradianceWm2: clear.globalHorizontalIrradianceWm2,
            directNormalIrradianceWm2: clear.directNormalIrradianceWm2,
            diffuseHorizontalIrradianceWm2: clear.diffuseHorizontalIrradianceWm2,
            windSpeedMps: 2.5,
          };
          const out = calculatePvSystemStep({
            system: scenario.pv,
            inverter: scenario.inverter,
            step,
            site: scenario.site,
            weather: clearWeather,
            systemDerate: 1,
            previousOrientation: prev,
            clearSkyWeather: clear,
          });
          prev = {
            tilt_deg: out.tracker.tilt_deg,
            azimuth_deg: out.tracker.azimuth_deg,
            stowed: out.tracker.stowed,
          };
          grossAcWh += out.losses.grossAcEnergy;
          actuatorWh += out.losses.actuatorLoss;
        }
        return { grossAcWh, actuatorWh, netAfterActuatorWh: grossAcWh - actuatorWh };
      };

      const fixedOut = runDay(fixed);
      const trackingOut = runDay(tracking);
      expect(fixedOut.actuatorWh).toBe(0);
      expect(trackingOut.actuatorWh).toBeGreaterThan(0);
      expect(trackingOut.grossAcWh).toBeGreaterThan(fixedOut.grossAcWh);
      expect(trackingOut.netAfterActuatorWh).toBeGreaterThan(fixedOut.netAfterActuatorWh);
    }
  });
});
