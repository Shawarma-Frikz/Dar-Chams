/**
 * Integrated PV/inverter + battery + grid step coordinator (04.2–04.5).
 * Settles each fixed step with mutual exclusion, rated/clipping/standby inverter
 * terms, outage isolation, unverified-tariff gating, and 10-term ledger closure.
 */
import type { Battery, Grid, Inverter, OperatingMode, Tariff } from '../config/scenario.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { Step } from '../time/timeline.ts';
import type { StateOfCharge } from '../units/state-of-charge.ts';
import {
  intervalWattHours,
  kilowatts,
  wattHours,
  watts,
  wattsFromKilowatts,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import {
  assertBalanced,
  inverterConversionLoss,
  type StepBalance,
  type StepTerms,
} from '../balance/balance.ts';
import { calculateInverterOutput } from '../solar/pv-output.ts';
import { calculateBatteryStep, type BatteryStepOutput } from '../battery/model.ts';
import { type BatterySpec } from '../battery/spec.ts';
import {
  calculateGridExchange,
  evaluateTariffCosts,
  transitionGridOutageEvent,
  type GridExchangeOutput,
  type GridOutageStatus,
  type ParsedOutageWindow,
  type TariffEvaluationResult,
} from '../grid/model.ts';

export interface MicrogridStepInput {
  readonly step: Step;
  readonly mode: OperatingMode;
  readonly inverter: Inverter;
  readonly battery: Battery;
  readonly grid: Grid;
  readonly stateOfCharge: StateOfCharge;
  readonly pvDcPower: Watts;
  readonly loadPower: Watts;
  readonly tariff?: Tariff;
  readonly priorPeriodImportKwh?: number;
  readonly previousGridStatus?: GridOutageStatus;
  readonly batterySpec?: BatterySpec;
  readonly parsedOutages?: readonly ParsedOutageWindow[];
}

export interface MicrogridInverterSummary {
  readonly availablePvDcEnergy: WattHours;
  readonly deliveredPvAcEnergy: WattHours;
  readonly conversionLoss: WattHours;
  readonly ratedClippingLoss: WattHours;
  readonly curtailedPvEnergy: WattHours;
  readonly nominalStandbyLoss: WattHours;
  readonly actualStandbyLoss: WattHours;
  readonly unservedStandbyEnergy: WattHours;
}

export interface MicrogridStepOutput {
  readonly step: Step;
  readonly battery: BatteryStepOutput;
  readonly grid: GridExchangeOutput;
  readonly inverter: MicrogridInverterSummary;
  readonly requestedLoadEnergy: WattHours;
  readonly servedLoadEnergy: WattHours;
  readonly unservedLoadEnergy: WattHours;
  readonly ledger: StepTerms;
  readonly balance: StepBalance;
  readonly gridEvent: SimulationEventInput | null;
  readonly tariff: TariffEvaluationResult | null;
}

const requireNonNegativeFinite = (name: string, value: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative, received ${String(value)}`);
  }
  return value;
};

/**
 * Resolves one microgrid timestep across PV inverter conversion, mutually
 * exclusive battery charge/discharge, bounded grid exchange/outage isolation,
 * and strict 10-term energy conservation.
 */
export function settleMicrogridStep(input: MicrogridStepInput): MicrogridStepOutput {
  const dtMinutes = requireNonNegativeFinite(
    'input.step.durationMinutes',
    input.step.durationMinutes,
  );
  const pvDcPowerW = requireNonNegativeFinite('input.pvDcPower', input.pvDcPower);
  const loadPowerW = requireNonNegativeFinite('input.loadPower', input.loadPower);

  const pvInverter = calculateInverterOutput({
    system: input.inverter,
    step: input.step,
    dcPower: watts(pvDcPowerW),
  });

  const availablePvDcEnergy = intervalWattHours(watts(pvDcPowerW), dtMinutes);
  const requestedLoadEnergy = intervalWattHours(watts(loadPowerW), dtMinutes);
  const nominalStandbyLoss = pvInverter.standbyLoss;
  const ratedAcEnergyMax = intervalWattHours(
    wattsFromKilowatts(kilowatts(input.inverter.rated_ac_kw)),
    dtMinutes,
  );

  let batteryStep: BatteryStepOutput;
  let gridStep: GridExchangeOutput;
  let deliveredPvAcEnergy: WattHours;
  let totalConversionLoss: WattHours;
  let curtailedPvEnergy = wattHours(0);
  let actualStandbyLoss: WattHours;
  let unservedStandbyEnergy = wattHours(0);
  let servedLoadEnergy: WattHours;
  let unservedLoadEnergy = wattHours(0);

  if (pvInverter.acEnergy >= requestedLoadEnergy + nominalStandbyLoss) {
    const surplusAcWh = pvInverter.acEnergy - (requestedLoadEnergy + nominalStandbyLoss);
    const requestedTerminalChargePower =
      dtMinutes > 0 ? watts((surplusAcWh * input.inverter.efficiency * 60) / dtMinutes) : watts(0);

    batteryStep = calculateBatteryStep(
      {
        system: input.battery,
        step: input.step,
        stateOfCharge: input.stateOfCharge,
        requestedChargePower: requestedTerminalChargePower,
        requestedDischargePower: watts(0),
      },
      input.batterySpec,
    );

    const acBatteryChargeWh = batteryStep.terminalChargeEnergy / input.inverter.efficiency;
    const chargeInverterLossWh = Math.max(0, acBatteryChargeWh - batteryStep.terminalChargeEnergy);

    const remainingSurplusWh = Math.max(0, surplusAcWh - acBatteryChargeWh);
    const requestedExportPower =
      dtMinutes > 0 ? watts((remainingSurplusWh * 60) / dtMinutes) : watts(0);

    gridStep = calculateGridExchange(
      {
        connection: input.grid,
        step: input.step,
        mode: input.mode,
        requestedImportPower: watts(0),
        requestedExportPower,
      },
      input.parsedOutages,
    );

    const curtailedPvAcWh = Math.max(0, remainingSurplusWh - gridStep.gridExport);
    curtailedPvEnergy = wattHours(curtailedPvAcWh / input.inverter.efficiency);
    deliveredPvAcEnergy = wattHours(Math.max(0, pvInverter.acEnergy - curtailedPvAcWh));
    const pvConversionLossWh = inverterConversionLoss(
      deliveredPvAcEnergy,
      input.inverter.efficiency,
    );

    totalConversionLoss = wattHours(pvConversionLossWh + chargeInverterLossWh);
    actualStandbyLoss = nominalStandbyLoss;
    servedLoadEnergy = requestedLoadEnergy;
  } else {
    deliveredPvAcEnergy = pvInverter.acEnergy;
    const acDeficitWh = requestedLoadEnergy + nominalStandbyLoss - deliveredPvAcEnergy;
    const inverterHeadroomAcWh = Math.max(0, ratedAcEnergyMax - deliveredPvAcEnergy);
    const targetAcDischargeWh = Math.min(acDeficitWh, inverterHeadroomAcWh);
    const requestedTerminalDischargePower =
      dtMinutes > 0
        ? watts(((targetAcDischargeWh / input.inverter.efficiency) * 60) / dtMinutes)
        : watts(0);

    batteryStep = calculateBatteryStep(
      {
        system: input.battery,
        step: input.step,
        stateOfCharge: input.stateOfCharge,
        requestedChargePower: watts(0),
        requestedDischargePower: requestedTerminalDischargePower,
      },
      input.batterySpec,
    );

    const acBatteryDischargeWh = batteryStep.terminalDischargeEnergy * input.inverter.efficiency;
    const dischargeInverterLossWh = Math.max(
      0,
      batteryStep.terminalDischargeEnergy - acBatteryDischargeWh,
    );

    const remainingDeficitWh = Math.max(0, acDeficitWh - acBatteryDischargeWh);
    const requestedImportPower =
      dtMinutes > 0 ? watts((remainingDeficitWh * 60) / dtMinutes) : watts(0);

    gridStep = calculateGridExchange(
      {
        connection: input.grid,
        step: input.step,
        mode: input.mode,
        requestedImportPower,
        requestedExportPower: watts(0),
      },
      input.parsedOutages,
    );

    const totalAcSupplyWh = deliveredPvAcEnergy + acBatteryDischargeWh + gridStep.gridImport;
    const standbyServed = Math.min(nominalStandbyLoss, totalAcSupplyWh);
    const loadCap = Math.max(0, totalAcSupplyWh - standbyServed);
    const loadServed = Math.min(requestedLoadEnergy, loadCap);

    actualStandbyLoss = wattHours(standbyServed);
    unservedStandbyEnergy = wattHours(Math.max(0, nominalStandbyLoss - standbyServed));
    servedLoadEnergy = wattHours(loadServed);
    unservedLoadEnergy = wattHours(Math.max(0, requestedLoadEnergy - loadServed));
    totalConversionLoss = wattHours(pvInverter.conversionLoss + dischargeInverterLossWh);
  }

  const ledger: StepTerms = {
    pv: availablePvDcEnergy,
    gridImport: gridStep.gridImport,
    batteryDischarge: batteryStep.dischargeEnergy,
    load: servedLoadEnergy,
    batteryCharge: batteryStep.chargeEnergy,
    gridExport: gridStep.gridExport,
    conversionLoss: totalConversionLoss,
    clippingLoss: wattHours(pvInverter.clippingLoss + curtailedPvEnergy),
    batteryLoss: batteryStep.loss,
    standbyLoss: actualStandbyLoss,
  };

  const balance = assertBalanced(ledger, input.step.index);
  const gridEvent = input.previousGridStatus
    ? transitionGridOutageEvent(input.previousGridStatus, gridStep.status, input.step)
    : null;
  const tariff = input.tariff
    ? evaluateTariffCosts({
        tariff: input.tariff,
        gridImportEnergy: gridStep.gridImport,
        gridExportEnergy: gridStep.gridExport,
        priorPeriodImportKwh: input.priorPeriodImportKwh,
      })
    : null;

  return {
    step: input.step,
    battery: batteryStep,
    grid: gridStep,
    inverter: {
      availablePvDcEnergy,
      deliveredPvAcEnergy,
      conversionLoss: totalConversionLoss,
      ratedClippingLoss: pvInverter.clippingLoss,
      curtailedPvEnergy,
      nominalStandbyLoss,
      actualStandbyLoss,
      unservedStandbyEnergy,
    },
    requestedLoadEnergy,
    servedLoadEnergy,
    unservedLoadEnergy,
    ledger,
    balance,
    gridEvent,
    tariff,
  };
}
