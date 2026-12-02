/**
 * Energy-bucket battery step model with efficiency, power/SOC clamping, and
 * strict mutual exclusion between charge and discharge in the same step (04.2, 04.3).
 */
import type { BatteryInput, BatteryModel, BatteryOutput } from '../simulation/interfaces.ts';
import { resolveBatterySpec, type BatterySpec } from './spec.ts';
import {
  intervalWattHours,
  kilowattHoursFromWattHours,
  wattHours,
  watts,
  type KilowattHours,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import {
  clampStateOfCharge,
  percentFromStateOfCharge,
  stateOfCharge,
  type StateOfCharge,
} from '../units/state-of-charge.ts';

export type BatteryDispatchMode = 'charging' | 'discharging' | 'idle';

export interface ExclusiveBatteryDispatch {
  readonly mode: BatteryDispatchMode;
  readonly requestedChargePower: Watts;
  readonly requestedDischargePower: Watts;
}

export interface BatteryStepOutput extends BatteryOutput {
  readonly previousStateOfCharge: StateOfCharge;
  readonly stateOfCharge: StateOfCharge;
  readonly previousSocPercent: number;
  readonly socPercent: number;
  readonly storedEnergyWh: WattHours;
  readonly storedEnergy: KilowattHours;
  readonly usableEnergyWh: WattHours;
  readonly usableEnergy: KilowattHours;
  readonly chargeEnergy: WattHours;
  readonly dischargeEnergy: WattHours;
  readonly terminalChargeEnergy: WattHours;
  readonly terminalDischargeEnergy: WattHours;
  readonly chargePower: Watts;
  readonly dischargePower: Watts;
  readonly loss: WattHours;
  readonly mode: BatteryDispatchMode;
  readonly clampedByPowerLimit: boolean;
  readonly clampedBySocLimit: boolean;
}

const requireNonNegativeFinite = (name: string, value: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative, received ${String(value)}`);
  }
  return value;
};

/**
 * Resolves a signed net AC/DC bus surplus (> 0) or deficit (< 0) into mutually
 * exclusive charge or discharge power requests for one simulation step (04.3).
 */
export function resolveExclusiveBatteryPowers(
  netBusSurplusPower: number,
): ExclusiveBatteryDispatch {
  if (typeof netBusSurplusPower !== 'number' || !Number.isFinite(netBusSurplusPower)) {
    throw new RangeError(
      `netBusSurplusPower must be finite, received ${String(netBusSurplusPower)}`,
    );
  }
  if (netBusSurplusPower > 0) {
    return {
      mode: 'charging',
      requestedChargePower: watts(netBusSurplusPower),
      requestedDischargePower: watts(0),
    };
  }
  if (netBusSurplusPower < 0) {
    return {
      mode: 'discharging',
      requestedChargePower: watts(0),
      requestedDischargePower: watts(-netBusSurplusPower),
    };
  }
  return {
    mode: 'idle',
    requestedChargePower: watts(0),
    requestedDischargePower: watts(0),
  };
}

/**
 * Enforces finite, non-negative, mutually exclusive charge/discharge power requests
 * at both the battery model boundary and upstream controller/dispatch boundaries (04.3).
 */
export function assertExclusiveBatteryDispatch(
  requestedChargePower: Watts,
  requestedDischargePower: Watts,
): void {
  const chargeW = requireNonNegativeFinite('requestedChargePower', requestedChargePower);
  const dischargeW = requireNonNegativeFinite('requestedDischargePower', requestedDischargePower);
  if (chargeW > 0 && dischargeW > 0) {
    throw new RangeError(
      'battery cannot simultaneously charge and discharge in the same step (FR-BAT-03)',
    );
  }
}

/**
 * Advances the energy-bucket battery by one simulation step using validated
 * parameters, square-root one-way round-trip efficiencies, power and SOC
 * bounds, and mutual exclusion between simultaneous charge and discharge.
 */
export function calculateBatteryStep(
  input: BatteryInput,
  preResolvedSpec?: BatterySpec,
): BatteryStepOutput {
  const spec = preResolvedSpec ?? resolveBatterySpec(input.system);
  const dtMinutes = requireNonNegativeFinite('step.durationMinutes', input.step.durationMinutes);
  const previousSoc = stateOfCharge(input.stateOfCharge);
  const upperTol = spec.usableCapacitySource === 'configured' ? 1e-12 : 0;
  if (previousSoc < spec.minSoc || previousSoc > spec.effectiveMaxSoc + upperTol) {
    throw new RangeError(
      `input.stateOfCharge (${previousSoc}) must lie within [${spec.minSoc}, ${spec.effectiveMaxSoc}]`,
    );
  }
  const activeStartSoc = previousSoc > spec.effectiveMaxSoc ? spec.effectiveMaxSoc : previousSoc;

  const reqChargeW = requireNonNegativeFinite(
    'input.requestedChargePower',
    input.requestedChargePower,
  );
  const reqDischargeW = requireNonNegativeFinite(
    'input.requestedDischargePower',
    input.requestedDischargePower,
  );
  assertExclusiveBatteryDispatch(watts(reqChargeW), watts(reqDischargeW));

  const currentStoredWh = spec.nominalCapacityWh * activeStartSoc;
  const minStoredWh = spec.nominalCapacityWh * spec.minSoc;
  const effectiveMaxStoredWh = spec.effectiveMaxStoredEnergyWh;

  const previousSocPercent = percentFromStateOfCharge(activeStartSoc);
  let nextSoc: StateOfCharge = activeStartSoc;
  let chargeEnergy = wattHours(0);
  let dischargeEnergy = wattHours(0);
  let terminalChargeEnergy = wattHours(0);
  let terminalDischargeEnergy = wattHours(0);
  let loss = wattHours(0);
  let chargePower = watts(0);
  let dischargePower = watts(0);
  let mode: BatteryDispatchMode = 'idle';
  let clampedByPowerLimit = false;
  let clampedBySocLimit = false;

  if (reqChargeW > 0) {
    const clampedPowerW = Math.min(reqChargeW, spec.maxChargePower);
    clampedByPowerLimit = reqChargeW > spec.maxChargePower;
    const requestedTerminalWh = intervalWattHours(watts(clampedPowerW), dtMinutes);
    const unclampedCellGainWh = requestedTerminalWh * spec.oneWayChargeEfficiency;
    const headroomCellsWh = Math.max(0, effectiveMaxStoredWh - currentStoredWh);
    clampedBySocLimit = unclampedCellGainWh > headroomCellsWh;

    if (headroomCellsWh > 0 && dtMinutes > 0) {
      if (unclampedCellGainWh <= headroomCellsWh) {
        terminalChargeEnergy = requestedTerminalWh;
        chargeEnergy = wattHours(unclampedCellGainWh);
      } else {
        chargeEnergy = wattHours(headroomCellsWh);
        terminalChargeEnergy = wattHours(headroomCellsWh / spec.oneWayChargeEfficiency);
      }
      loss = wattHours(Math.max(0, terminalChargeEnergy - chargeEnergy));
      chargePower = watts((terminalChargeEnergy * 60) / dtMinutes);
      nextSoc = clampStateOfCharge(
        (currentStoredWh + chargeEnergy) / spec.nominalCapacityWh,
        spec.minSoc,
        spec.effectiveMaxSoc,
      );
      mode = chargeEnergy > 0 ? 'charging' : 'idle';
    }
  } else if (reqDischargeW > 0) {
    const clampedPowerW = Math.min(reqDischargeW, spec.maxDischargePower);
    clampedByPowerLimit = reqDischargeW > spec.maxDischargePower;
    const requestedTerminalWh = intervalWattHours(watts(clampedPowerW), dtMinutes);
    const requiredCellsWh = requestedTerminalWh / spec.oneWayDischargeEfficiency;
    const availableCellsWh = Math.max(0, currentStoredWh - minStoredWh);
    clampedBySocLimit = requiredCellsWh > availableCellsWh;

    if (availableCellsWh > 0 && dtMinutes > 0) {
      if (requiredCellsWh <= availableCellsWh) {
        dischargeEnergy = wattHours(requiredCellsWh);
        terminalDischargeEnergy = requestedTerminalWh;
      } else {
        dischargeEnergy = wattHours(availableCellsWh);
        terminalDischargeEnergy = wattHours(availableCellsWh * spec.oneWayDischargeEfficiency);
      }
      loss = wattHours(Math.max(0, dischargeEnergy - terminalDischargeEnergy));
      dischargePower = watts((terminalDischargeEnergy * 60) / dtMinutes);
      nextSoc = clampStateOfCharge(
        (currentStoredWh - dischargeEnergy) / spec.nominalCapacityWh,
        spec.minSoc,
        spec.effectiveMaxSoc,
      );
      mode = dischargeEnergy > 0 ? 'discharging' : 'idle';
    }
  }

  const storedEnergyWh = wattHours(spec.nominalCapacityWh * nextSoc);
  const storedEnergy = kilowattHoursFromWattHours(storedEnergyWh);
  const usableEnergyWh = wattHours(
    Math.min(spec.usableCapacityWh, Math.max(0, storedEnergyWh - minStoredWh)),
  );
  const usableEnergy = kilowattHoursFromWattHours(usableEnergyWh);

  return {
    previousStateOfCharge: previousSoc,
    stateOfCharge: nextSoc,
    previousSocPercent,
    socPercent: percentFromStateOfCharge(nextSoc),
    storedEnergyWh,
    storedEnergy,
    usableEnergyWh,
    usableEnergy,
    chargeEnergy,
    dischargeEnergy,
    terminalChargeEnergy,
    terminalDischargeEnergy,
    chargePower,
    dischargePower,
    loss,
    mode,
    clampedByPowerLimit,
    clampedBySocLimit,
  };
}

/** Builds a reusable pure battery component fulfilling the phase-02.4 `BatteryModel` port. */
export function createBatteryModel(): BatteryModel {
  return {
    advance(input) {
      return calculateBatteryStep(input);
    },
  };
}
