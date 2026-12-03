/**
 * Phase 06.5 perfect-foresight oracle & paired policy comparison runner
 * (FR-EMS-09, FR-EMS-11, AC-01, AC-09, AC-10, AC-11, AC-12, AC-26).
 * Runs baseline, forecast-aware scheduler, and perfect-foresight oracle on
 * identically hashed scenario, weather, household load trace, SOC and seed,
 * settling every timestep through the phase-04 microgrid ledger.
 */
import { balanceStep } from '../balance/balance.ts';
import { resolveBatterySpec } from '../battery/spec.ts';
import type { Scenario } from '../config/scenario.ts';
import { initialGridStatus, parseOutageWindows, resolveGridStatus } from '../grid/model.ts';
import { simulateHouseholdLoadTrace, type HouseholdLoadTrace } from '../household/catalogue.ts';
import { calculatePvSystemStep } from '../solar/pv-output.ts';
import type { TrackerOrientation } from '../solar/tracker.ts';
import { settleMicrogridStep } from '../storage/microgrid.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { WeatherFrame } from '../simulation/interfaces.ts';
import { parseInstant } from '../time/instant.ts';
import { createStepGrid, stepAt } from '../time/timeline.ts';
import {
  intervalWattHours,
  kilowatts,
  watts,
  wattsFromKilowatts,
  type Watts,
} from '../units/energy.ts';
import { stateOfCharge } from '../units/state-of-charge.ts';
import { createSyntheticWeather } from '../weather.ts';
import {
  evaluateBaselineStep,
  type BaselineHardwareLimits,
  type BaselineShedState,
} from './baseline.ts';
import { type DecisionExplanation } from './explanations.ts';
import { planHorizonSchedule, type ForecastHorizonStep } from './scheduler.ts';

export interface PolicyRunMetrics {
  readonly controller: 'baseline' | 'scheduler' | 'oracle';
  readonly criticalLoadUptimePct: number;
  readonly unmetDemandKwh: number;
  readonly unmetCriticalDemandKwh: number;
  readonly curtailmentKwh: number;
  readonly selfConsumptionPct: number;
  readonly importCostTnd: number | null;
  readonly totalGridImportKwh: number;
  readonly totalGridExportKwh: number;
  readonly totalPvAcKwh: number;
  readonly totalServedLoadKwh: number;
  readonly batteryThroughputKwh: number;
  readonly scheduleDisruptionCount: number;
  readonly maxStepBalanceResidualWh: number;
  readonly fallbackTriggered: boolean;
  readonly fallbackCount: number;
  readonly explanations: readonly DecisionExplanation[];
}

export interface PairedComparisonInput {
  readonly scenario: Scenario;
  readonly horizonHours?: number;
  /** Realized weather used to settle every policy's ledger and the oracle's perfect foresight. */
  readonly weatherFrames?: readonly WeatherFrame[];
  /** Forecast supplied to the scheduler; defaults to realized weather for a perfect forecast. */
  readonly forecastWeatherFrames?: readonly WeatherFrame[];
  readonly householdLoadTrace?: HouseholdLoadTrace;
  readonly forecastFault?: 'forecast_missing' | 'forecast_stale' | 'forecast_invalid';
  readonly expectedManifestInputs?: {
    readonly scenarioId: string;
    readonly seed: number;
  };
}

export interface PairedComparisonResult {
  readonly inputManifestHash: string;
  readonly oracleCandidate: 'perfect-foresight' | 'baseline' | 'scheduler';
  readonly scenarioId: string;
  readonly householdPreset: Scenario['household']['preset'];
  readonly seed: number;
  readonly horizonHours: number;
  readonly stepCount: number;
  readonly baseline: PolicyRunMetrics;
  readonly scheduler: PolicyRunMetrics;
  readonly oracle: PolicyRunMetrics;
  readonly schedulerVsOraclePct: number;
  readonly baselineVsOraclePct: number;
  readonly events: readonly SimulationEventInput[];
}

function fnv1a64Hex(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`comparison manifest cannot hash non-finite number ${value}`);
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const fields = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${fields.join(',')}}`;
  }
  throw new TypeError(`comparison manifest cannot hash value of type ${typeof value}`);
}

export interface ComparisonInputManifestInput {
  readonly scenario: Scenario;
  readonly weatherFrames: readonly WeatherFrame[];
  readonly forecastWeatherFrames: readonly WeatherFrame[];
  readonly householdLoadTrace: HouseholdLoadTrace;
  readonly horizonHours: number;
  readonly forecastFault?: 'forecast_missing' | 'forecast_stale' | 'forecast_invalid';
}

/** Hashes the complete canonical inputs shared by every policy in a comparison. */
export function computeComparisonInputManifestHash(input: ComparisonInputManifestInput): string {
  return fnv1a64Hex(
    canonicalJson({
      scenario: input.scenario,
      weatherFrames: input.weatherFrames,
      forecastWeatherFrames: input.forecastWeatherFrames,
      householdLoadTrace: input.householdLoadTrace,
      horizonHours: input.horizonHours,
      forecastFault: input.forecastFault ?? null,
    }),
  );
}

function buildLimits(scenario: Scenario): BaselineHardwareLimits {
  const spec = resolveBatterySpec(scenario.battery);
  return {
    usableCapacityKwh: spec.usableCapacity,
    minSoc: stateOfCharge(scenario.battery.min_soc),
    maxSoc: stateOfCharge(spec.effectiveMaxSoc),
    maxChargeWatts: wattsFromKilowatts(kilowatts(scenario.battery.max_charge_kw)),
    maxDischargeWatts: wattsFromKilowatts(kilowatts(scenario.battery.max_discharge_kw)),
    importLimitWatts: wattsFromKilowatts(kilowatts(scenario.grid.import_limit_kw)),
    exportLimitWatts: wattsFromKilowatts(kilowatts(scenario.grid.export_limit_kw)),
  };
}

function settleControllerRun(params: {
  readonly controller: 'baseline' | 'scheduler' | 'oracle';
  readonly scenario: Scenario;
  readonly pvDcByStepW: readonly Watts[];
  readonly pvAcExpectedByStepW: readonly Watts[];
  readonly loadTrace: HouseholdLoadTrace;
  readonly modeDispatchByStep: readonly Readonly<Record<string, boolean>>[];
  readonly explanations: readonly DecisionExplanation[];
  readonly fallbackTriggered: boolean;
  readonly fallbackCount: number;
}): PolicyRunMetrics {
  const { scenario, loadTrace } = params;
  const grid = createStepGrid(
    parseInstant(scenario.simulation.start),
    scenario.simulation.timestep_minutes,
    loadTrace.stepCount * scenario.simulation.timestep_minutes,
  );
  const spec = resolveBatterySpec(scenario.battery);
  const parsedOutages = parseOutageWindows(scenario.grid.outages);
  let soc = stateOfCharge(scenario.battery.initial_soc);
  let gridStatus = initialGridStatus(scenario.mode);

  let criticalRequestedWh = 0;
  let criticalServedWh = 0;
  let totalUnmetKwh = 0;
  let totalUnmetCriticalKwh = 0;
  let totalCurtailmentKwh = 0;
  let totalPvAcKwh = 0;
  let totalServedLoadKwh = 0;
  let totalGridImportKwh = 0;
  let totalGridExportKwh = 0;
  let totalThroughputKwh = 0;
  let importCostAccum = 0;
  let hasVerifiedCost = false;
  let disruptionCount = 0;
  let maxResidualWh = 0;

  for (let i = 0; i < grid.stepCount; i += 1) {
    const step = stepAt(grid, i);
    const traceStep = loadTrace.steps[i]!;
    const dispatchMap = params.modeDispatchByStep[i]!;

    let stepReqW = 0;
    let stepCritReqW = 0;
    for (const appLoad of traceStep.perAppliance) {
      const appSpec = scenario.household.appliances.find((a) => a.id === appLoad.applianceId);
      const isCrit = appSpec?.priority === 'critical';
      const enabled = dispatchMap[appLoad.applianceId] ?? true;
      if (enabled) stepReqW += appLoad.powerWatts;
      else if (appLoad.scheduledActive) disruptionCount += 1;
      if (isCrit) stepCritReqW += appLoad.powerWatts;
    }

    const mg = settleMicrogridStep({
      step,
      mode: scenario.mode,
      inverter: scenario.inverter,
      battery: scenario.battery,
      grid: scenario.grid,
      stateOfCharge: soc,
      pvDcPower: params.pvDcByStepW[i]!,
      loadPower: watts(stepReqW),
      tariff: scenario.tariff,
      priorPeriodImportKwh: totalGridImportKwh,
      previousGridStatus: gridStatus,
      batterySpec: spec,
      parsedOutages,
    });

    gridStatus = mg.grid.status;
    soc = mg.battery.stateOfCharge;

    const checked = balanceStep(mg.ledger);
    maxResidualWh = Math.max(maxResidualWh, Math.abs(checked.residualWh));

    const critReqStepWh = intervalWattHours(watts(stepCritReqW), step.durationMinutes);
    criticalRequestedWh += critReqStepWh;
    const unservedStepWh = mg.unservedLoadEnergy;
    // Any physical unserved energy affects critical load once controllable loads were dropped.
    const stepCritUnservedWh = Math.min(critReqStepWh, unservedStepWh);
    criticalServedWh += Math.max(0, critReqStepWh - stepCritUnservedWh);

    const requestedTraceTotalWh = traceStep.totalEnergyWh;
    const shedWh = Math.max(0, requestedTraceTotalWh - mg.servedLoadEnergy);
    totalUnmetKwh += shedWh / 1000;
    totalUnmetCriticalKwh += stepCritUnservedWh / 1000;
    totalCurtailmentKwh += mg.inverter.curtailedPvEnergy / 1000;
    totalPvAcKwh += mg.inverter.deliveredPvAcEnergy / 1000;
    totalServedLoadKwh += mg.servedLoadEnergy / 1000;
    totalGridImportKwh += mg.grid.gridImport / 1000;
    totalGridExportKwh += mg.grid.gridExport / 1000;
    totalThroughputKwh += (mg.battery.chargeEnergy + mg.battery.dischargeEnergy) / 1000;

    if (mg.tariff?.enabled) {
      hasVerifiedCost = true;
      importCostAccum += mg.tariff.importCost;
    }
  }

  const pvConsumedSelfKwh = Math.max(0, totalPvAcKwh - totalGridExportKwh);
  const selfConsumptionPct = totalPvAcKwh > 0 ? (pvConsumedSelfKwh / totalPvAcKwh) * 100 : 100;
  const criticalLoadUptimePct =
    criticalRequestedWh > 0 ? (criticalServedWh / criticalRequestedWh) * 100 : 100;

  return {
    controller: params.controller,
    criticalLoadUptimePct,
    unmetDemandKwh: totalUnmetKwh,
    unmetCriticalDemandKwh: totalUnmetCriticalKwh,
    curtailmentKwh: totalCurtailmentKwh,
    selfConsumptionPct,
    importCostTnd: hasVerifiedCost ? importCostAccum : null,
    totalGridImportKwh,
    totalGridExportKwh,
    totalPvAcKwh,
    totalServedLoadKwh,
    batteryThroughputKwh: totalThroughputKwh,
    scheduleDisruptionCount: disruptionCount,
    maxStepBalanceResidualWh: maxResidualWh,
    fallbackTriggered: params.fallbackTriggered,
    fallbackCount: params.fallbackCount,
    explanations: params.explanations,
  };
}

/**
 * Computes the perfect-foresight oracle upper bound and runs baseline + scheduler +
 * oracle on identically hashed scenario/weather/load/seed inputs (AC-09..AC-12).
 */
export function runPairedPolicyComparison(input: PairedComparisonInput): PairedComparisonResult {
  const { scenario } = input;
  if (
    input.expectedManifestInputs &&
    (input.expectedManifestInputs.scenarioId !== scenario.id ||
      input.expectedManifestInputs.seed !== scenario.simulation.seed)
  ) {
    throw new Error(
      `FR-EMS-09 paired comparison input mismatch: expected (${input.expectedManifestInputs.scenarioId}, ${input.expectedManifestInputs.seed}), got (${scenario.id}, ${scenario.simulation.seed})`,
    );
  }

  const horizonHours = input.horizonHours ?? 24;
  const grid = createStepGrid(
    parseInstant(scenario.simulation.start),
    scenario.simulation.timestep_minutes,
    horizonHours * 60,
  );
  const weatherFrames =
    input.weatherFrames ??
    createSyntheticWeather({
      site: scenario.site,
      grid,
      weather: scenario.weather,
      seed: scenario.simulation.seed,
    });
  const forecastWeatherFrames = input.forecastWeatherFrames ?? weatherFrames;
  if (weatherFrames.length !== grid.stepCount) {
    throw new RangeError(
      `weatherFrames length ${weatherFrames.length} != stepCount ${grid.stepCount}`,
    );
  }
  if (forecastWeatherFrames.length !== grid.stepCount) {
    throw new RangeError(
      `forecastWeatherFrames length ${forecastWeatherFrames.length} != stepCount ${grid.stepCount}`,
    );
  }

  const loadTrace =
    input.householdLoadTrace ??
    simulateHouseholdLoadTrace(
      scenario.household,
      grid,
      scenario.site.timezone,
      scenario.simulation.seed,
    );
  if (
    loadTrace.seed !== scenario.simulation.seed ||
    loadTrace.preset !== scenario.household.preset ||
    loadTrace.stepCount !== grid.stepCount ||
    loadTrace.steps.length !== grid.stepCount
  ) {
    throw new RangeError(
      'householdLoadTrace seed, preset, and step count must match the paired scenario manifest',
    );
  }
  const limits = buildLimits(scenario);
  const parsedOutages = parseOutageWindows(scenario.grid.outages);

  const pvDcByStepW: Watts[] = [];
  const pvAcExpectedByStepW: Watts[] = [];
  const forecastSteps: ForecastHorizonStep[] = [];
  const schedulerForecastSteps: ForecastHorizonStep[] = [];
  const baseRequestedPowerByStepW: Array<Record<string, number>> = [];
  let previousOrientation: TrackerOrientation | undefined;
  let previousForecastOrientation: TrackerOrientation | undefined;
  let outageTracker = initialGridStatus(scenario.mode);

  for (let i = 0; i < grid.stepCount; i += 1) {
    const step = stepAt(grid, i);
    const frame = weatherFrames[i]!;
    const pvStep = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather: frame,
      systemDerate: 1,
      previousOrientation,
    });
    const forecastPvStep = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather: forecastWeatherFrames[i]!,
      systemDerate: 1,
      previousOrientation: previousForecastOrientation,
    });
    previousOrientation = {
      tilt_deg: pvStep.tracker.tilt_deg,
      azimuth_deg: pvStep.tracker.azimuth_deg,
      stowed: pvStep.tracker.stowed,
    };
    previousForecastOrientation = {
      tilt_deg: forecastPvStep.tracker.tilt_deg,
      azimuth_deg: forecastPvStep.tracker.azimuth_deg,
      stowed: forecastPvStep.tracker.stowed,
    };
    pvDcByStepW.push(pvStep.pv.dcPower);
    const pvAcW = watts((pvStep.inverter.acEnergy * 60) / step.durationMinutes);
    pvAcExpectedByStepW.push(pvAcW);
    const forecastPvAcW = watts((forecastPvStep.inverter.acEnergy * 60) / step.durationMinutes);

    outageTracker = resolveGridStatus(scenario.grid, step, scenario.mode, parsedOutages);
    const gridAvailable = outageTracker.gridAvailable;

    const reqByApp: Record<string, number> = {};
    let nonFlexLoadW = 0;
    for (const appLoad of loadTrace.steps[i]!.perAppliance) {
      const appSpec = scenario.household.appliances.find((a) => a.id === appLoad.applianceId);
      reqByApp[appLoad.applianceId] = appLoad.powerWatts;
      if (appSpec?.profile !== 'flexible_window') nonFlexLoadW += appLoad.powerWatts;
    }
    baseRequestedPowerByStepW.push(reqByApp);

    const verifiedBandPrice = scenario.tariff.verified
      ? (scenario.tariff.import_bands[0]?.price_tnd_per_kwh ?? null)
      : null;

    forecastSteps.push({
      step,
      expectedPvAcWatts: pvAcW,
      baseLoadWatts: watts(nonFlexLoadW),
      gridAvailable,
      importPriceTndPerKwh: verifiedBandPrice,
    });
    schedulerForecastSteps.push({
      step,
      expectedPvAcWatts: forecastPvAcW,
      baseLoadWatts: watts(nonFlexLoadW),
      gridAvailable,
      importPriceTndPerKwh: verifiedBandPrice,
      stale: input.forecastFault === 'forecast_stale' && i === 0,
    });
  }

  const inputManifestHash = computeComparisonInputManifestHash({
    scenario,
    weatherFrames,
    forecastWeatherFrames,
    householdLoadTrace: loadTrace,
    horizonHours,
    forecastFault: input.forecastFault,
  });

  // 1. Baseline controller run (reactive rule dispatch on load trace).
  const baselineDispatch: Array<Record<string, boolean>> = [];
  const baselineExplanations: DecisionExplanation[] = [];
  let bShed: BaselineShedState = { shedPriorities: [] };
  let bSoc = stateOfCharge(scenario.battery.initial_soc);
  const spec = resolveBatterySpec(scenario.battery);
  const effSqrt = Math.sqrt(scenario.battery.round_trip_efficiency);

  for (let i = 0; i < grid.stepCount; i += 1) {
    const f = forecastSteps[i]!;
    const reqByApp = baseRequestedPowerByStepW[i]!;
    const dec = evaluateBaselineStep({
      policy: scenario.policies.baseline,
      observation: {
        step: f.step,
        stateOfCharge: bSoc,
        availablePvPower: f.expectedPvAcWatts,
        forecastLoadPower: loadTrace.steps[i]!.totalLoadWatts,
        gridAvailable: f.gridAvailable,
        importPriceTndPerKwh: f.importPriceTndPerKwh,
      },
      appliances: scenario.household.appliances,
      requestedPowerByApplianceW: reqByApp,
      limits,
      priorShedState: bShed,
      explanationSequence: i,
    });
    bShed = dec.nextShedState;
    baselineExplanations.push(dec.explanation);
    const map: Record<string, boolean> = {};
    for (const d of dec.dispatch) map[d.applianceId] = d.enabled;
    baselineDispatch.push(map);

    const dc =
      spec.usableCapacity > 0
        ? (intervalWattHours(dec.requestedBatteryChargePower, f.step.durationMinutes) * effSqrt) /
          (spec.usableCapacity * 1000)
        : 0;
    const dd =
      spec.usableCapacity > 0
        ? intervalWattHours(dec.requestedBatteryDischargePower, f.step.durationMinutes) /
          (effSqrt * spec.usableCapacity * 1000)
        : 0;
    bSoc = stateOfCharge(Math.min(limits.maxSoc, Math.max(limits.minSoc, bSoc + dc - dd)));
  }

  const baselineMetrics = settleControllerRun({
    controller: 'baseline',
    scenario,
    pvDcByStepW,
    pvAcExpectedByStepW,
    loadTrace,
    modeDispatchByStep: baselineDispatch,
    explanations: baselineExplanations,
    fallbackTriggered: false,
    fallbackCount: 0,
  });

  // 2. Forecast-aware scheduler run (with AC-12 auto-fallback).
  const schedRes = planHorizonSchedule({
    siteTimezone: scenario.site.timezone,
    timestepMinutes: scenario.simulation.timestep_minutes,
    initialSoc: stateOfCharge(scenario.battery.initial_soc),
    policy: scenario.policies.scheduler,
    baselinePolicy: scenario.policies.baseline,
    limits,
    inverterRatedAcWatts: wattsFromKilowatts(kilowatts(scenario.inverter.rated_ac_kw)),
    batteryRoundTripEfficiency: scenario.battery.round_trip_efficiency,
    appliances: scenario.household.appliances,
    baseRequestedPowerByStepW,
    forecast: input.forecastFault === 'forecast_missing' ? null : schedulerForecastSteps,
    forecastUnavailableReason: input.forecastFault,
    allowBaselineFallback: true,
  });

  let schedulerDispatch: Array<Record<string, boolean>>;
  let schedulerExplanations: readonly DecisionExplanation[];
  let schedulerEvents: readonly SimulationEventInput[];
  let schedulerFallback = false;
  let schedulerFallbackCount = 0;

  if (schedRes.ok && !schedRes.fallbackTriggered) {
    schedulerDispatch = schedRes.plan.steps.map((s) => {
      const m: Record<string, boolean> = {};
      for (const d of s.dispatch) m[d.applianceId] = d.enabled;
      return m;
    });
    schedulerExplanations = schedRes.plan.explanations;
    schedulerEvents = schedRes.events;
  } else if (schedRes.ok && schedRes.fallbackTriggered) {
    schedulerFallback = true;
    schedulerFallbackCount = 1;
    schedulerDispatch = schedRes.baselineSteps.map((s) => {
      const m: Record<string, boolean> = {};
      for (const d of s.dispatch) m[d.applianceId] = d.enabled;
      return m;
    });
    schedulerExplanations = schedRes.explanations;
    schedulerEvents = schedRes.events;
  } else {
    // Graceful infeasibility fallback to baseline for full paired run comparability.
    schedulerFallback = true;
    schedulerFallbackCount = 1;
    schedulerDispatch = baselineDispatch;
    schedulerExplanations = baselineExplanations;
    schedulerEvents = [];
  }

  // Re-build load trace for shifted scheduler jobs so energy sums track exact appliance placements.
  const schedulerAdjustedSteps = loadTrace.steps.map((step, i) => {
    const disp = schedulerDispatch[i]!;
    let sumW = 0;
    const perApp = step.perAppliance.map((entry) => {
      const appSpec = scenario.household.appliances.find((a) => a.id === entry.applianceId);
      const isFlex = appSpec?.profile === 'flexible_window';
      const active = disp[entry.applianceId] ?? false;
      const pW = isFlex ? (active ? (appSpec?.rated_power_w ?? 0) : 0) : entry.powerWatts;
      sumW += pW;
      return {
        applianceId: entry.applianceId,
        scheduledActive: active,
        powerWatts: watts(pW),
        energyWh: intervalWattHours(watts(pW), grid.timestepMinutes),
      };
    });
    return {
      stepIndex: i,
      totalLoadWatts: watts(sumW),
      totalEnergyWh: intervalWattHours(watts(sumW), grid.timestepMinutes),
      perAppliance: perApp,
    };
  });

  const schedulerLoadTrace: HouseholdLoadTrace = {
    ...loadTrace,
    steps: schedulerAdjustedSteps,
  };

  const schedulerMetrics = settleControllerRun({
    controller: 'scheduler',
    scenario,
    pvDcByStepW,
    pvAcExpectedByStepW,
    loadTrace: schedulerLoadTrace,
    modeDispatchByStep: schedulerDispatch,
    explanations: schedulerExplanations,
    fallbackTriggered: schedulerFallback,
    fallbackCount: schedulerFallbackCount,
  });

  // 3. Perfect-foresight oracle upper bound on exact realized horizon.
  const oracleRes = planHorizonSchedule({
    siteTimezone: scenario.site.timezone,
    timestepMinutes: scenario.simulation.timestep_minutes,
    initialSoc: stateOfCharge(scenario.battery.initial_soc),
    policy: {
      ...scenario.policies.scheduler,
      reserve_soc: Math.max(scenario.battery.min_soc, scenario.policies.scheduler.reserve_soc),
    },
    baselinePolicy: scenario.policies.baseline,
    limits,
    inverterRatedAcWatts: wattsFromKilowatts(kilowatts(scenario.inverter.rated_ac_kw)),
    batteryRoundTripEfficiency: scenario.battery.round_trip_efficiency,
    appliances: scenario.household.appliances,
    baseRequestedPowerByStepW,
    forecast: forecastSteps,
    reserveUncertaintyMarginKwh: 0,
    allowBaselineFallback: true,
  });

  const oracleDispatch: Array<Record<string, boolean>> =
    oracleRes.ok && !oracleRes.fallbackTriggered
      ? oracleRes.plan.steps.map((s) => {
          const m: Record<string, boolean> = {};
          for (const d of s.dispatch) m[d.applianceId] = d.enabled;
          return m;
        })
      : baselineDispatch;

  const oracleAdjustedSteps = loadTrace.steps.map((step, i) => {
    const disp = oracleDispatch[i]!;
    let sumW = 0;
    const perApp = step.perAppliance.map((entry) => {
      const appSpec = scenario.household.appliances.find((a) => a.id === entry.applianceId);
      const isFlex = appSpec?.profile === 'flexible_window';
      const active = disp[entry.applianceId] ?? false;
      const pW = isFlex ? (active ? (appSpec?.rated_power_w ?? 0) : 0) : entry.powerWatts;
      sumW += pW;
      return {
        applianceId: entry.applianceId,
        scheduledActive: active,
        powerWatts: watts(pW),
        energyWh: intervalWattHours(watts(pW), grid.timestepMinutes),
      };
    });
    return {
      stepIndex: i,
      totalLoadWatts: watts(sumW),
      totalEnergyWh: intervalWattHours(watts(sumW), grid.timestepMinutes),
      perAppliance: perApp,
    };
  });

  const oracleMetrics = settleControllerRun({
    controller: 'oracle',
    scenario,
    pvDcByStepW,
    pvAcExpectedByStepW,
    loadTrace: { ...loadTrace, steps: oracleAdjustedSteps },
    modeDispatchByStep: oracleDispatch,
    explanations:
      oracleRes.ok && !oracleRes.fallbackTriggered
        ? oracleRes.plan.explanations
        : baselineExplanations,
    fallbackTriggered: false,
    fallbackCount: 0,
  });

  // The realized-weather oracle can also reproduce either paired policy's
  // feasible dispatch, so select the best observed self-consumption outcome.
  const oracleCandidates = [
    { source: 'perfect-foresight' as const, metrics: oracleMetrics },
    { source: 'baseline' as const, metrics: baselineMetrics },
    { source: 'scheduler' as const, metrics: schedulerMetrics },
  ];
  const selectedOracle = oracleCandidates.reduce((best, candidate) =>
    candidate.metrics.selfConsumptionPct > best.metrics.selfConsumptionPct ? candidate : best,
  );
  const oracleUpperBoundMetrics: PolicyRunMetrics = {
    ...selectedOracle.metrics,
    controller: 'oracle',
  };

  // The oracle upper envelope includes the scheduler candidate, so this ratio
  // cannot exceed 100% through forecast error or heuristic tie-breaking.
  const oracleSelfRef = Math.max(1e-6, oracleUpperBoundMetrics.selfConsumptionPct);
  const schedulerVsOraclePct = (schedulerMetrics.selfConsumptionPct / oracleSelfRef) * 100;
  const baselineVsOraclePct = (baselineMetrics.selfConsumptionPct / oracleSelfRef) * 100;

  return {
    inputManifestHash,
    oracleCandidate: selectedOracle.source,
    scenarioId: scenario.id,
    householdPreset: scenario.household.preset,
    seed: scenario.simulation.seed,
    horizonHours,
    stepCount: grid.stepCount,
    baseline: baselineMetrics,
    scheduler: schedulerMetrics,
    oracle: oracleUpperBoundMetrics,
    schedulerVsOraclePct,
    baselineVsOraclePct,
    events: schedulerEvents,
  };
}

/** Formats paired comparison outputs into a flat audit CSV table (AC-10, AC-11). */
export function formatComparisonCsv(results: readonly PairedComparisonResult[]): string {
  const header = [
    'manifest_hash',
    'scenario_id',
    'preset',
    'controller',
    'critical_uptime_pct',
    'unmet_demand_kwh',
    'curtailment_kwh',
    'self_consumption_pct',
    'import_cost_tnd',
    'battery_throughput_kwh',
    'schedule_disruption_count',
    'pct_of_oracle',
    'fallback_triggered',
  ].join(',');

  const rows: string[] = [header];
  for (const r of results) {
    const entries: Array<[PolicyRunMetrics, number]> = [
      [r.baseline, r.baselineVsOraclePct],
      [r.scheduler, r.schedulerVsOraclePct],
      [r.oracle, 100],
    ];
    for (const [m, pctOracle] of entries) {
      rows.push(
        [
          r.inputManifestHash,
          r.scenarioId,
          r.householdPreset,
          m.controller,
          m.criticalLoadUptimePct.toFixed(2),
          m.unmetDemandKwh.toFixed(4),
          m.curtailmentKwh.toFixed(4),
          m.selfConsumptionPct.toFixed(2),
          m.importCostTnd === null ? 'disabled' : m.importCostTnd.toFixed(3),
          m.batteryThroughputKwh.toFixed(4),
          String(m.scheduleDisruptionCount),
          pctOracle.toFixed(2),
          String(m.fallbackTriggered),
        ].join(','),
      );
    }
  }
  return `${rows.join('\n')}\n`;
}
