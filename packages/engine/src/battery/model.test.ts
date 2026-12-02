import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  calculateBatteryStep,
  createBatteryModel,
  instantFromEpochMilliseconds,
  resolveBatterySpec,
  resolveExclusiveBatteryPowers,
  stateOfCharge,
  watts,
} from '../index.ts';
import type { Battery, Scenario, Step, TimestepMinutes } from '../index.ts';

const SCENARIOS = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const typicalScenario = JSON.parse(
  readFileSync(join(SCENARIOS, 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;

const stepOf = (durationMinutes: TimestepMinutes, index = 0): Step => ({
  index,
  start: instantFromEpochMilliseconds(1_782_000_000_000 + index * durationMinutes * 60_000),
  end: instantFromEpochMilliseconds(1_782_000_000_000 + (index + 1) * durationMinutes * 60_000),
  durationMinutes,
});

const referenceBattery = (): Battery => ({
  chemistry: 'lfp',
  nominal_capacity_kwh: 10,
  initial_soc: 0.5,
  min_soc: 0.1,
  max_soc: 0.9,
  max_charge_kw: 2,
  max_discharge_kw: 3,
  round_trip_efficiency: 0.81,
  degradation: { enabled: false, annual_capacity_fade: 0.02 },
});

describe('battery step model and mutual exclusion (04.2, 04.3)', () => {
  it('matches hand-calculated charge, discharge, SOC %, stored kWh and usable kWh within 1e-6 kWh', () => {
    const battery = referenceBattery();
    const hourStep = stepOf(60);

    // Charge 1500 W at terminals for 60 min (sqrt(0.81) = 0.9 -> 1350 Wh cells, 150 Wh loss).
    const charged = calculateBatteryStep({
      system: battery,
      step: hourStep,
      stateOfCharge: stateOfCharge(0.5),
      requestedChargePower: watts(1500),
      requestedDischargePower: watts(0),
    });
    expect(charged.mode).toBe('charging');
    expect(charged.chargeEnergy).toBeCloseTo(1350, 9);
    expect(charged.terminalChargeEnergy).toBeCloseTo(1500, 9);
    expect(charged.dischargeEnergy).toBe(0);
    expect(charged.loss).toBeCloseTo(150, 9);
    expect(charged.stateOfCharge).toBeCloseTo(0.635, 9);
    expect(charged.socPercent).toBeCloseTo(63.5, 9);
    expect(charged.storedEnergy).toBeCloseTo(6.35, 6);
    expect(charged.storedEnergyWh).toBeCloseTo(6350, 6);
    expect(charged.usableEnergy).toBeCloseTo(5.35, 6);
    expect(charged.usableEnergyWh).toBeCloseTo(5350, 6);
    expect(charged.clampedByPowerLimit).toBe(false);
    expect(charged.clampedBySocLimit).toBe(false);

    // Discharge 4000 W requested -> clamped to max_discharge_kw (3000 W):
    // 3000 Wh terminal / 0.9 = 3333.333333 Wh cells, 333.333333 Wh loss.
    const discharged = calculateBatteryStep({
      system: battery,
      step: hourStep,
      stateOfCharge: charged.stateOfCharge,
      requestedChargePower: watts(0),
      requestedDischargePower: watts(4000),
    });
    expect(discharged.mode).toBe('discharging');
    expect(discharged.clampedByPowerLimit).toBe(true);
    expect(discharged.clampedBySocLimit).toBe(false);
    expect(discharged.dischargePower).toBeCloseTo(3000, 9);
    expect(discharged.terminalDischargeEnergy).toBeCloseTo(3000, 9);
    expect(discharged.dischargeEnergy).toBeCloseTo(3000 / 0.9, 6);
    expect(discharged.loss).toBeCloseTo(3000 / 0.9 - 3000, 6);
    expect(discharged.chargeEnergy).toBe(0);
    expect(Math.abs(discharged.storedEnergy - (6.35 - 3 / 0.9))).toBeLessThanOrEqual(1e-6);
  });

  it('clamps charge/discharge at empty and full SOC bounds and respects configured usable_capacity_kwh', () => {
    const battery = referenceBattery();
    const hourStep = stepOf(60);

    // Full battery refuses additional cell energy without violating max_soc.
    const alreadyFull = calculateBatteryStep({
      system: battery,
      step: hourStep,
      stateOfCharge: stateOfCharge(0.9),
      requestedChargePower: watts(1500),
      requestedDischargePower: watts(0),
    });
    expect(alreadyFull.mode).toBe('idle');
    expect(alreadyFull.chargeEnergy).toBe(0);
    expect(alreadyFull.loss).toBe(0);
    expect(alreadyFull.stateOfCharge).toBe(battery.max_soc);
    expect(alreadyFull.clampedBySocLimit).toBe(true);

    // Empty battery refuses additional cell discharge without dropping below min_soc.
    const alreadyEmpty = calculateBatteryStep({
      system: battery,
      step: hourStep,
      stateOfCharge: stateOfCharge(0.1),
      requestedChargePower: watts(0),
      requestedDischargePower: watts(1500),
    });
    expect(alreadyEmpty.mode).toBe('idle');
    expect(alreadyEmpty.dischargeEnergy).toBe(0);
    expect(alreadyEmpty.loss).toBe(0);
    expect(alreadyEmpty.stateOfCharge).toBe(battery.min_soc);
    expect(alreadyEmpty.clampedBySocLimit).toBe(true);

    // Configured usable_capacity_kwh tighter than [min_soc, max_soc] bounds usable energy.
    const tightUsable: Battery = {
      ...battery,
      usable_capacity_kwh: 7.5,
    };
    const cappedCharge = calculateBatteryStep({
      system: tightUsable,
      step: stepOf(60),
      stateOfCharge: stateOfCharge(0.8),
      requestedChargePower: watts(2000),
      requestedDischargePower: watts(0),
    });
    expect(cappedCharge.usableEnergy).toBeCloseTo(7.5, 6);
    expect(cappedCharge.stateOfCharge).toBeCloseTo(0.85, 6);
    expect(cappedCharge.clampedBySocLimit).toBe(true);
  });

  it('prohibits simultaneous charging and discharging in the same step (FR-BAT-03)', () => {
    const model = createBatteryModel();
    expect(() =>
      model.advance({
        system: typicalScenario.battery,
        step: stepOf(15),
        stateOfCharge: stateOfCharge(0.55),
        requestedChargePower: watts(500),
        requestedDischargePower: watts(100),
      }),
    ).toThrow(/simultaneously charge and discharge/i);

    expect(() =>
      calculateBatteryStep({
        system: typicalScenario.battery,
        step: stepOf(15),
        stateOfCharge: stateOfCharge(0.99),
        requestedChargePower: watts(0),
        requestedDischargePower: watts(0),
      }),
    ).toThrow(/within \[0\.1, 0\.95\]/);
  });

  it('enforces mutual exclusion across arbitrary signed bus surplus/deficit requests', () => {
    const spec = resolveBatterySpec(typicalScenario.battery);
    fc.assert(
      fc.property(
        fc.double({ min: -10_000, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({
          min: typicalScenario.battery.min_soc,
          max: typicalScenario.battery.max_soc,
          noNaN: true,
        }),
        fc.constantFrom(5, 15, 30, 60),
        (netSurplusW, socValue, minutes) => {
          const dispatch = resolveExclusiveBatteryPowers(netSurplusW);
          expect(
            dispatch.requestedChargePower === 0 || dispatch.requestedDischargePower === 0,
          ).toBe(true);
          const result = calculateBatteryStep(
            {
              system: typicalScenario.battery,
              step: stepOf(minutes),
              stateOfCharge: stateOfCharge(socValue),
              requestedChargePower: dispatch.requestedChargePower,
              requestedDischargePower: dispatch.requestedDischargePower,
            },
            spec,
          );
          expect(result.chargeEnergy === 0 || result.dischargeEnergy === 0).toBe(true);
          expect(result.chargePower === 0 || result.dischargePower === 0).toBe(true);
          expect(result.stateOfCharge).toBeGreaterThanOrEqual(spec.minSoc);
          expect(result.stateOfCharge).toBeLessThanOrEqual(spec.maxSoc);
        },
      ),
      { numRuns: 300 },
    );
  });
});
