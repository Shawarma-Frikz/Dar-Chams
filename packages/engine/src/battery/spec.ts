/** Validated, immutable battery specification exposed for configuration, diagnostics and UI display (04.1). */
import type { Battery } from '../config/scenario.ts';
import {
  kilowattHours,
  kilowatts,
  wattHours,
  wattHoursFromKilowattHours,
  wattsFromKilowatts,
  type KilowattHours,
  type Kilowatts,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import { stateOfCharge, type StateOfCharge } from '../units/state-of-charge.ts';

export type BatteryChemistry = Battery['chemistry'];

export const BATTERY_CHEMISTRY_LABELS: Readonly<Record<BatteryChemistry, string>> = Object.freeze({
  lfp: 'Lithium Iron Phosphate (LFP)',
  nmc: 'Nickel Manganese Cobalt (NMC)',
  lead_acid: 'Lead-Acid',
});

export interface BatteryDegradationSpec {
  readonly enabled: boolean;
  readonly annualCapacityFade: number;
  readonly approximation: true;
  readonly isRemainingUsefulLife: false;
  readonly label: string;
}

export interface BatterySpec {
  readonly chemistry: BatteryChemistry;
  readonly chemistryLabel: string;
  readonly nominalCapacity: KilowattHours;
  readonly nominalCapacityWh: WattHours;
  readonly usableCapacity: KilowattHours;
  readonly usableCapacityWh: WattHours;
  readonly usableCapacitySource: 'configured' | 'derived_window';
  readonly usableSocSpan: number;
  readonly minSoc: StateOfCharge;
  readonly maxSoc: StateOfCharge;
  readonly initialSoc: StateOfCharge;
  readonly initialStoredEnergy: KilowattHours;
  readonly initialStoredEnergyWh: WattHours;
  readonly initialUsableEnergy: KilowattHours;
  readonly initialUsableEnergyWh: WattHours;
  readonly maxChargePowerKw: Kilowatts;
  readonly maxChargePower: Watts;
  readonly maxDischargePowerKw: Kilowatts;
  readonly maxDischargePower: Watts;
  readonly roundTripEfficiency: number;
  readonly oneWayChargeEfficiency: number;
  readonly oneWayDischargeEfficiency: number;
  readonly degradation: BatteryDegradationSpec;
}

const positiveFinite = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and greater than zero`);
  }
  return value;
};

/**
 * Validates all battery parameters and resolves canonical quantities plus
 * explicit usable capacity and optional degradation-proxy metadata.
 */
export function resolveBatterySpec(battery: Battery): BatterySpec {
  if (!(battery.chemistry in BATTERY_CHEMISTRY_LABELS)) {
    throw new RangeError(`battery.chemistry "${String(battery.chemistry)}" is not supported`);
  }

  const nominalKwh = positiveFinite('battery.nominal_capacity_kwh', battery.nominal_capacity_kwh);
  const minSoc = stateOfCharge(battery.min_soc);
  const maxSoc = stateOfCharge(battery.max_soc);
  const initialSoc = stateOfCharge(battery.initial_soc);

  if (minSoc >= maxSoc) {
    throw new RangeError(
      `battery.min_soc (${minSoc}) must be strictly less than battery.max_soc (${maxSoc})`,
    );
  }
  if (initialSoc < minSoc || initialSoc > maxSoc) {
    throw new RangeError(
      `battery.initial_soc (${initialSoc}) must lie within [${minSoc}, ${maxSoc}]`,
    );
  }

  const usableSocSpan = maxSoc - minSoc;
  const windowCapacityKwh = nominalKwh * usableSocSpan;
  let usableKwh = windowCapacityKwh;
  let usableCapacitySource: 'configured' | 'derived_window' = 'derived_window';

  if (battery.usable_capacity_kwh !== undefined) {
    const explicitUsable = positiveFinite(
      'battery.usable_capacity_kwh',
      battery.usable_capacity_kwh,
    );
    if (explicitUsable > nominalKwh) {
      throw new RangeError(
        `battery.usable_capacity_kwh (${explicitUsable}) cannot exceed nominal_capacity_kwh (${nominalKwh})`,
      );
    }
    if (explicitUsable > windowCapacityKwh + 1e-6) {
      throw new RangeError(
        `battery.usable_capacity_kwh (${explicitUsable}) exceeds the [min_soc, max_soc] window capacity (${windowCapacityKwh.toFixed(4)} kWh)`,
      );
    }
    usableKwh = explicitUsable;
    usableCapacitySource = 'configured';
  }

  const maxChargeKw = positiveFinite('battery.max_charge_kw', battery.max_charge_kw);
  const maxDischargeKw = positiveFinite('battery.max_discharge_kw', battery.max_discharge_kw);

  if (
    !Number.isFinite(battery.round_trip_efficiency) ||
    battery.round_trip_efficiency <= 0 ||
    battery.round_trip_efficiency > 1
  ) {
    throw new RangeError('battery.round_trip_efficiency must be finite and in (0, 1]');
  }

  const { enabled: fadeEnabled, annual_capacity_fade: fadeRate } = battery.degradation;
  if (!Number.isFinite(fadeRate) || fadeRate < 0 || fadeRate >= 1) {
    throw new RangeError('battery.degradation.annual_capacity_fade must be finite and in [0, 1)');
  }
  if (fadeEnabled && fadeRate <= 0) {
    throw new RangeError(
      'battery.degradation.annual_capacity_fade must be positive when degradation.enabled is true',
    );
  }

  const nominalCapacity = kilowattHours(nominalKwh);
  const nominalCapacityWh = wattHoursFromKilowattHours(nominalCapacity);
  const usableCapacity = kilowattHours(usableKwh);
  const usableCapacityWh = wattHoursFromKilowattHours(usableCapacity);
  const initialStoredEnergy = kilowattHours(nominalKwh * initialSoc);
  const initialStoredEnergyWh = wattHoursFromKilowattHours(initialStoredEnergy);
  const rawInitialUsableKwh = Math.min(usableKwh, Math.max(0, nominalKwh * (initialSoc - minSoc)));
  const initialUsableEnergy = kilowattHours(rawInitialUsableKwh);
  const initialUsableEnergyWh = wattHours(
    Math.min(
      usableCapacityWh,
      Math.max(0, wattHoursFromKilowattHours(kilowattHours(rawInitialUsableKwh))),
    ),
  );
  const maxChargePowerKw = kilowatts(maxChargeKw);
  const maxDischargePowerKw = kilowatts(maxDischargeKw);
  const oneWayEfficiency = Math.sqrt(battery.round_trip_efficiency);

  const degradation: BatteryDegradationSpec = Object.freeze({
    enabled: fadeEnabled,
    annualCapacityFade: fadeRate,
    approximation: true,
    isRemainingUsefulLife: false,
    label: fadeEnabled
      ? `${(fadeRate * 100).toFixed(1)}%/yr linear fade proxy (approximation, not remaining-useful-life)`
      : `Disabled (${(fadeRate * 100).toFixed(1)}%/yr configured proxy, off by default)`,
  });

  return Object.freeze({
    chemistry: battery.chemistry,
    chemistryLabel: BATTERY_CHEMISTRY_LABELS[battery.chemistry],
    nominalCapacity,
    nominalCapacityWh,
    usableCapacity,
    usableCapacityWh,
    usableCapacitySource,
    usableSocSpan,
    minSoc,
    maxSoc,
    initialSoc,
    initialStoredEnergy,
    initialStoredEnergyWh,
    initialUsableEnergy,
    initialUsableEnergyWh,
    maxChargePowerKw,
    maxChargePower: wattsFromKilowatts(maxChargePowerKw),
    maxDischargePowerKw,
    maxDischargePower: wattsFromKilowatts(maxDischargePowerKw),
    roundTripEfficiency: battery.round_trip_efficiency,
    oneWayChargeEfficiency: oneWayEfficiency,
    oneWayDischargeEfficiency: oneWayEfficiency,
    degradation,
  });
}
