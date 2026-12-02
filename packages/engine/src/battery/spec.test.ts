import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BATTERY_CHEMISTRY_LABELS, resolveBatterySpec } from '../index.ts';
import type { Battery, Scenario } from '../index.ts';

const SCENARIOS = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const readScenario = (name: string): Scenario =>
  JSON.parse(readFileSync(join(SCENARIOS, name), 'utf8')) as Scenario;

const baseBattery = (): Battery => structuredClone(readScenario('tunis-typical-v1.json').battery);

describe('battery parameter specification (04.1)', () => {
  it('resolves the active battery specification for every shipped scenario', () => {
    const names = readdirSync(SCENARIOS).filter(
      (name) => name.endsWith('.json') && name !== 'scenario.schema.json',
    );
    for (const name of names) {
      const scenario = readScenario(name);
      const spec = resolveBatterySpec(scenario.battery);
      expect(spec.chemistryLabel).toBe(BATTERY_CHEMISTRY_LABELS[scenario.battery.chemistry]);
      expect(spec.nominalCapacity).toBe(scenario.battery.nominal_capacity_kwh);
      expect(spec.nominalCapacityWh).toBeCloseTo(scenario.battery.nominal_capacity_kwh * 1000, 8);
      expect(spec.usableCapacitySource).toBe('derived_window');
      expect(spec.usableCapacity).toBeCloseTo(
        scenario.battery.nominal_capacity_kwh *
          (scenario.battery.max_soc - scenario.battery.min_soc),
        8,
      );
      expect(spec.oneWayChargeEfficiency * spec.oneWayDischargeEfficiency).toBeCloseTo(
        scenario.battery.round_trip_efficiency,
        10,
      );
      expect(spec.degradation.enabled).toBe(false);
      expect(spec.degradation.approximation).toBe(true);
      expect(spec.degradation.isRemainingUsefulLife).toBe(false);
      expect(Object.isFrozen(spec)).toBe(true);
    }
  });

  it('supports an explicit usable_capacity_kwh inside the configured SOC window', () => {
    const battery: Battery = {
      ...baseBattery(),
      nominal_capacity_kwh: 10,
      min_soc: 0.1,
      max_soc: 0.9,
      initial_soc: 0.5,
      usable_capacity_kwh: 7.5,
    };
    const spec = resolveBatterySpec(battery);
    expect(spec.usableCapacitySource).toBe('configured');
    expect(spec.usableCapacity).toBe(7.5);
    expect(spec.usableCapacityWh).toBe(7500);
    expect(spec.effectiveMaxSoc).toBeCloseTo(0.85, 9);
    expect(spec.effectiveMaxStoredEnergy).toBeCloseTo(8.5, 9);
    expect(spec.initialStoredEnergy).toBe(5);
    expect(spec.initialUsableEnergy).toBe(4);

    // Valid upper boundary: initial_soc === effectiveMaxSoc (0.85) is accepted.
    const boundarySpec = resolveBatterySpec({ ...battery, initial_soc: 0.85 });
    expect(boundarySpec.initialUsableEnergy).toBeCloseTo(7.5, 9);

    // Invalid: initial_soc = 0.90 exceeds 0.85 effective cap implied by 7.5 kWh usable capacity.
    expect(() => resolveBatterySpec({ ...battery, initial_soc: 0.9 })).toThrow(
      /effective maximum SOC/i,
    );
  });

  it('labels optional degradation as an approximation and never as remaining-useful-life', () => {
    const enabled = resolveBatterySpec({
      ...baseBattery(),
      degradation: { enabled: true, annual_capacity_fade: 0.025 },
    });
    expect(enabled.degradation.enabled).toBe(true);
    expect(enabled.degradation.annualCapacityFade).toBe(0.025);
    expect(enabled.degradation.approximation).toBe(true);
    expect(enabled.degradation.isRemainingUsefulLife).toBe(false);
    expect(enabled.degradation.label).toContain('2.5%/yr');
    expect(enabled.degradation.label).toContain('not remaining-useful-life');
  });

  it('rejects invalid battery parameter values and combinations', () => {
    expect(() => resolveBatterySpec({ ...baseBattery(), nominal_capacity_kwh: 0 })).toThrow(
      /nominal_capacity_kwh/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), usable_capacity_kwh: 6 })).toThrow(
      /exceed nominal_capacity_kwh/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), usable_capacity_kwh: 4.8 })).toThrow(
      /window capacity/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), min_soc: 0.9, max_soc: 0.2 })).toThrow(
      /min_soc/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), initial_soc: 0.05 })).toThrow(
      /initial_soc/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), max_charge_kw: -1 })).toThrow(
      /max_charge_kw/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), max_discharge_kw: 0 })).toThrow(
      /max_discharge_kw/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), round_trip_efficiency: 1.05 })).toThrow(
      /round_trip_efficiency/,
    );
    expect(() => resolveBatterySpec({ ...baseBattery(), round_trip_efficiency: 0 })).toThrow(
      /round_trip_efficiency/,
    );
    expect(() =>
      resolveBatterySpec({
        ...baseBattery(),
        degradation: { enabled: true, annual_capacity_fade: 0 },
      }),
    ).toThrow(/annual_capacity_fade/);
    expect(() =>
      resolveBatterySpec({
        ...baseBattery(),
        degradation: { enabled: true, annual_capacity_fade: 1 },
      }),
    ).toThrow(/annual_capacity_fade/);
  });
});
