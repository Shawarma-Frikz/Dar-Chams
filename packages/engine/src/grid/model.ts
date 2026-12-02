/**
 * Grid connection, import/export clamping, islanded outage window transitions,
 * and FR-GRD-03 unverified-tariff gating (04.4).
 */
import type { OperatingMode, Tariff } from '../config/scenario.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { GridInput, GridModel, GridOutput } from '../simulation/interfaces.ts';
import { parseInstant, type Instant } from '../time/instant.ts';
import type { Step } from '../time/timeline.ts';
import {
  intervalWattHours,
  kilowattHoursFromWattHours,
  kilowatts,
  wattHours,
  watts,
  wattsFromKilowatts,
  type WattHours,
  type Watts,
} from '../units/energy.ts';

export type GridConnectionState = 'connected' | 'islanded';

export interface ParsedOutageWindow {
  readonly id: string;
  readonly start: Instant;
  readonly end: Instant;
}

export interface GridOutageStatus {
  readonly state: GridConnectionState;
  readonly gridAvailable: boolean;
  readonly inOutageWindow: boolean;
  readonly outageId: string | null;
  readonly reason: 'connected' | 'off_grid' | 'outage_window';
}

export interface GridExchangeInput extends GridInput {
  readonly mode?: OperatingMode;
}

export interface GridExchangeOutput extends GridOutput {
  readonly importPower: Watts;
  readonly exportPower: Watts;
  readonly effectiveImportLimitPower: Watts;
  readonly effectiveExportLimitPower: Watts;
  readonly unservedImportEnergy: WattHours;
  readonly curtailedExportEnergy: WattHours;
  readonly clampedByImportLimit: boolean;
  readonly clampedByExportLimit: boolean;
  readonly status: GridOutageStatus;
}

export interface TariffEvaluationInput {
  readonly tariff: Tariff;
  readonly gridImportEnergy: WattHours;
  readonly gridExportEnergy: WattHours;
  readonly priorPeriodImportKwh?: number;
  readonly includeFixedMonthly?: boolean;
}

export interface TariffDisabledResult {
  readonly enabled: false;
  readonly verified: false;
  readonly currency: string;
  readonly source: string;
  readonly disabledReason: string;
  readonly importCost: null;
  readonly exportCompensation: null;
  readonly netCost: null;
}

export interface TariffEnabledResult {
  readonly enabled: true;
  readonly verified: true;
  readonly currency: string;
  readonly source: string;
  readonly disabledReason: null;
  readonly importCost: number;
  readonly exportCompensation: number;
  readonly fixedMonthlyCharge: number;
  readonly netCost: number;
}

export type TariffEvaluationResult = TariffDisabledResult | TariffEnabledResult;

const requireNonNegativeFinite = (name: string, value: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative, received ${String(value)}`);
  }
  return value;
};

/** Parses and validates scenario outage windows once for repeated step evaluations. */
export function parseOutageWindows(
  outages: GridInput['connection']['outages'],
): readonly ParsedOutageWindow[] {
  return outages.map((outage, index) => {
    const start = parseInstant(outage.start);
    const end = parseInstant(outage.end);
    if (start >= end) {
      throw new RangeError(
        `grid.outages[${index}] end (${outage.end}) must be strictly after start (${outage.start})`,
      );
    }
    return {
      id: `outage-${index}`,
      start,
      end,
    };
  });
}

/** Returns the baseline pre-step grid status for an operating mode before step 0 runs. */
export function initialGridStatus(mode: OperatingMode = 'grid_connected'): GridOutageStatus {
  if (mode === 'off_grid') {
    return {
      state: 'islanded',
      gridAvailable: false,
      inOutageWindow: false,
      outageId: null,
      reason: 'off_grid',
    };
  }
  return {
    state: 'connected',
    gridAvailable: true,
    inOutageWindow: false,
    outageId: null,
    reason: 'connected',
  };
}

/** Resolves whether the grid is connected or islanded on the given simulation step. */
export function resolveGridStatus(
  connection: GridInput['connection'],
  step: Step,
  mode: OperatingMode = 'grid_connected',
  preParsedOutages?: readonly ParsedOutageWindow[],
): GridOutageStatus {
  if (mode === 'off_grid') {
    return {
      state: 'islanded',
      gridAvailable: false,
      inOutageWindow: false,
      outageId: null,
      reason: 'off_grid',
    };
  }

  const windows = preParsedOutages ?? parseOutageWindows(connection.outages);
  for (const window of windows) {
    if (window.start < step.end && step.start < window.end) {
      return {
        state: 'islanded',
        gridAvailable: false,
        inOutageWindow: true,
        outageId: window.id,
        reason: 'outage_window',
      };
    }
  }

  return {
    state: 'connected',
    gridAvailable: true,
    inOutageWindow: false,
    outageId: null,
    reason: 'connected',
  };
}

/** Emits a deterministic `grid-outage` or `grid-return` event when connectivity changes. */
export function transitionGridOutageEvent(
  previous: GridOutageStatus,
  current: GridOutageStatus,
  step: Step,
): SimulationEventInput | null {
  if (previous.state === current.state) {
    return null;
  }
  if (previous.state === 'connected' && current.state === 'islanded') {
    return {
      kind: 'grid-outage',
      timestamp: step.start,
      stepIndex: step.index,
      source: 'grid',
      entityId: 'grid_connection',
      previousState: 'connected',
      nextState: 'islanded',
      payload: {
        outageId: current.outageId,
        reason: current.inOutageWindow ? 'scheduled' : 'unexpected',
      },
    };
  }
  return {
    kind: 'grid-return',
    timestamp: step.start,
    stepIndex: step.index,
    source: 'grid',
    entityId: 'grid_connection',
    previousState: 'islanded',
    nextState: 'connected',
    payload: {
      outageId: previous.outageId,
      reason: 'restored',
    },
  };
}

/**
 * Settles one step's grid import or export against mode, active outage windows,
 * and configured import/export power limits.
 */
export function calculateGridExchange(
  input: GridExchangeInput,
  preParsedOutages?: readonly ParsedOutageWindow[],
): GridExchangeOutput {
  const dtMinutes = requireNonNegativeFinite('step.durationMinutes', input.step.durationMinutes);
  const importLimitKw = requireNonNegativeFinite(
    'connection.import_limit_kw',
    input.connection.import_limit_kw,
  );
  const exportLimitKw = requireNonNegativeFinite(
    'connection.export_limit_kw',
    input.connection.export_limit_kw,
  );
  const reqImportW = requireNonNegativeFinite(
    'input.requestedImportPower',
    input.requestedImportPower,
  );
  const reqExportW = requireNonNegativeFinite(
    'input.requestedExportPower',
    input.requestedExportPower,
  );

  if (reqImportW > 0 && reqExportW > 0) {
    throw new RangeError('grid cannot simultaneously import and export in the same step');
  }

  const mode = input.mode ?? 'grid_connected';
  const status = resolveGridStatus(input.connection, input.step, mode, preParsedOutages);

  const effectiveImportLimitPower =
    status.gridAvailable && mode === 'grid_connected'
      ? wattsFromKilowatts(kilowatts(importLimitKw))
      : watts(0);
  const effectiveExportLimitPower =
    status.gridAvailable && mode === 'grid_connected'
      ? wattsFromKilowatts(kilowatts(exportLimitKw))
      : watts(0);

  const importPower = watts(Math.min(reqImportW, effectiveImportLimitPower));
  const exportPower = watts(Math.min(reqExportW, effectiveExportLimitPower));

  const gridImport = intervalWattHours(importPower, dtMinutes);
  const gridExport = intervalWattHours(exportPower, dtMinutes);
  const unservedImportEnergy = intervalWattHours(
    watts(Math.max(0, reqImportW - importPower)),
    dtMinutes,
  );
  const curtailedExportEnergy = intervalWattHours(
    watts(Math.max(0, reqExportW - exportPower)),
    dtMinutes,
  );

  return {
    gridImport,
    gridExport,
    importPower,
    exportPower,
    effectiveImportLimitPower,
    effectiveExportLimitPower,
    unservedImportEnergy,
    curtailedExportEnergy,
    clampedByImportLimit: reqImportW > effectiveImportLimitPower,
    clampedByExportLimit: reqExportW > effectiveExportLimitPower,
    status,
  };
}

/** Builds a reusable pure grid component fulfilling the phase-02.4 `GridModel` port. */
export function createGridModel(mode: OperatingMode = 'grid_connected'): GridModel {
  return {
    settle(input) {
      return calculateGridExchange({ ...input, mode });
    },
  };
}

/**
 * Evaluates grid energy economics while enforcing FR-GRD-03: when a tariff is
 * unverified, economic metrics stay disabled (`null`) and no assumed price is used.
 */
export function evaluateTariffCosts(input: TariffEvaluationInput): TariffEvaluationResult {
  const importWh = requireNonNegativeFinite('input.gridImportEnergy', input.gridImportEnergy);
  const exportWh = requireNonNegativeFinite('input.gridExportEnergy', input.gridExportEnergy);
  const priorImportKwh = requireNonNegativeFinite(
    'input.priorPeriodImportKwh',
    input.priorPeriodImportKwh ?? 0,
  );
  const { tariff } = input;

  if (!tariff.verified) {
    return {
      enabled: false,
      verified: false,
      currency: tariff.currency,
      source: tariff.source,
      disabledReason:
        'Tariff values are unverified; economic metrics remain disabled until a dated STEG citation exists (FR-GRD-03, CON-08).',
      importCost: null,
      exportCompensation: null,
      netCost: null,
    };
  }

  if (tariff.import_bands.length === 0) {
    throw new RangeError('verified tariff must define at least one import band');
  }

  const importKwh = kilowattHoursFromWattHours(wattHours(importWh));
  const exportKwh = kilowattHoursFromWattHours(wattHours(exportWh));

  let remainingImportKwh: number = importKwh;
  let bandFloorKwh = 0;
  let importCost = 0;

  for (let i = 0; i < tariff.import_bands.length; i += 1) {
    const band = tariff.import_bands[i]!;
    if (band.price_tnd_per_kwh === null || !Number.isFinite(band.price_tnd_per_kwh)) {
      throw new RangeError(`verified tariff.import_bands[${i}].price_tnd_per_kwh must be finite`);
    }
    if (band.price_tnd_per_kwh < 0) {
      throw new RangeError(`verified tariff.import_bands[${i}].price_tnd_per_kwh must be >= 0`);
    }

    const bandCeilingKwh = band.up_to_kwh_per_month ?? Number.POSITIVE_INFINITY;
    const cursorKwh = priorImportKwh + (importKwh - remainingImportKwh);
    if (cursorKwh < bandCeilingKwh && remainingImportKwh > 0) {
      const bandCapacityLeft = bandCeilingKwh - Math.max(bandFloorKwh, cursorKwh);
      const billedInBand = Math.min(remainingImportKwh, bandCapacityLeft);
      importCost += billedInBand * band.price_tnd_per_kwh;
      remainingImportKwh -= billedInBand;
    }
    bandFloorKwh = bandCeilingKwh;
  }

  if (remainingImportKwh > 1e-12) {
    throw new RangeError('verified tariff bands must end with an open-ended band covering usage');
  }

  if (
    tariff.export_compensation_tnd_per_kwh === null ||
    !Number.isFinite(tariff.export_compensation_tnd_per_kwh) ||
    tariff.export_compensation_tnd_per_kwh < 0
  ) {
    throw new RangeError('verified tariff.export_compensation_tnd_per_kwh must be finite and >= 0');
  }

  const includeFixed = input.includeFixedMonthly ?? false;
  let fixedMonthlyCharge = 0;
  if (includeFixed) {
    if (
      tariff.fixed_monthly_tnd === null ||
      !Number.isFinite(tariff.fixed_monthly_tnd) ||
      tariff.fixed_monthly_tnd < 0
    ) {
      throw new RangeError('verified tariff.fixed_monthly_tnd must be finite and >= 0');
    }
    fixedMonthlyCharge = tariff.fixed_monthly_tnd;
  }

  const exportCompensation = exportKwh * tariff.export_compensation_tnd_per_kwh;
  const netCost = importCost - exportCompensation + fixedMonthlyCharge;

  return {
    enabled: true,
    verified: true,
    currency: tariff.currency,
    source: tariff.source,
    disabledReason: null,
    importCost,
    exportCompensation,
    fixedMonthlyCharge,
    netCost,
  };
}
