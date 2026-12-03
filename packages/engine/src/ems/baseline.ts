/**
 * Phase 06.1 & 06.3 deterministic rule-based baseline controller and priority
 * load shedding (FR-EMS-01, FR-EMS-02, FR-EMS-05, FR-EMS-06, FR-EMS-07, AC-24).
 * Consumes only SchedulerObservation (AC-04 safe).
 */
import { resolveExclusiveBatteryPowers } from '../battery/model.ts';
import type { Appliance, BaselinePolicy, Priority } from '../config/scenario.ts';
import {
  projectApplianceTierIndicators,
  resolveShedOrder,
  type ApplianceTierProjection,
} from '../household/tiers.ts';
import type {
  ApplianceDispatch,
  Scheduler,
  SchedulerInput,
  SchedulerObservation,
  SchedulerOutput,
} from '../simulation/interfaces.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { WokwiDownlinkCommand } from '../simulation/vertical-slice.ts';
import { intervalWattHours, watts, type WattHours, type Watts } from '../units/energy.ts';
import { clampStateOfCharge, stateOfCharge, type StateOfCharge } from '../units/state-of-charge.ts';
import { createDecisionExplanation, type DecisionExplanation } from './explanations.ts';

export interface BaselineDecisionRow {
  readonly id: string;
  readonly condition: string;
  readonly action: string;
  readonly reasonCode: string;
}

/** Explicit decision table required before dispatch behavior (FR-EMS-01). */
export const BASELINE_DECISION_TABLE: readonly BaselineDecisionRow[] = [
  {
    id: 'BL-01',
    condition: 'availablePvW > servedLoadW and battery headroom > 0',
    action:
      'Serve load from PV, charge battery up to maxChargeW and headroom, export/curtail remainder',
    reasonCode: 'PV_SURPLUS_CHARGE',
  },
  {
    id: 'BL-02',
    condition: 'availablePvW > servedLoadW and battery full',
    action:
      'Serve load from PV, export surplus up to exportLimitW when gridAvailable, curtail excess',
    reasonCode: 'PV_SURPLUS_EXPORT_CURTAIL',
  },
  {
    id: 'BL-03',
    condition: 'demand > availablePvW and soc > reserve_soc',
    action:
      'Discharge battery down to reserve_soc up to maxDischargeW; import residual if gridAvailable',
    reasonCode: 'BATTERY_DISCHARGE_SUPPORT',
  },
  {
    id: 'BL-04',
    condition: 'deficit or soc <= reserve_soc while supply cannot cover non-critical demand',
    action: 'Shed priorities deterministically in policy.shed_order; protect critical loads',
    reasonCode: 'PRIORITY_LOAD_SHED',
  },
  {
    id: 'BL-05',
    condition:
      'priority already shed in prior step and soc < min(maxSoc, reserve_soc + hysteresis_soc)',
    action: 'Hold shed priorities suppressed until hysteresis band is cleared',
    reasonCode: 'HYSTERESIS_HOLD',
  },
  {
    id: 'BL-06',
    condition: 'all non-critical loads shed and critical demand > available supply',
    action: 'Record explicit unmet critical demand (never dropped silently)',
    reasonCode: 'CRITICAL_UNMET_DEMAND',
  },
];

export interface BaselineHardwareLimits {
  readonly usableCapacityKwh: number;
  readonly minSoc: StateOfCharge;
  readonly maxSoc: StateOfCharge;
  readonly maxChargeWatts: Watts;
  readonly maxDischargeWatts: Watts;
  readonly importLimitWatts: Watts;
  readonly exportLimitWatts: Watts;
}

export interface BaselineShedState {
  readonly shedPriorities: readonly Priority[];
}

export interface BaselineStepInput {
  readonly policy: BaselinePolicy;
  readonly observation: SchedulerObservation;
  readonly appliances: readonly Appliance[];
  readonly requestedPowerByApplianceW: Readonly<Record<string, number>>;
  readonly limits: BaselineHardwareLimits;
  readonly priorShedState?: BaselineShedState;
  readonly protectNonInterruptible?: boolean;
  readonly runningNonInterruptibleIds?: ReadonlySet<string>;
  readonly emergencyOverride?: boolean;
  readonly enforceReserveSheddingWhenGridConnected?: boolean;
  readonly explanationSequence?: number;
}

export interface BaselineSurplusAllocation {
  readonly pvToLoadWatts: Watts;
  readonly toBatteryChargeWatts: Watts;
  readonly toGridExportWatts: Watts;
  readonly curtailedWatts: Watts;
  readonly residualWh: number;
}

export interface BaselineStepDecision {
  readonly dispatch: readonly ApplianceDispatch[];
  readonly nextShedState: BaselineShedState;
  readonly shedApplianceIds: readonly string[];
  readonly servedDemandWatts: Watts;
  readonly unmetDemandWatts: Watts;
  readonly unmetCriticalDemandWatts: Watts;
  readonly unmetCriticalEnergyWh: WattHours;
  readonly requestedBatteryChargePower: Watts;
  readonly requestedBatteryDischargePower: Watts;
  readonly hilTiers: ApplianceTierProjection;
  readonly shedEvents: readonly SimulationEventInput[];
  readonly surplusAllocation: BaselineSurplusAllocation;
  readonly explanation: DecisionExplanation;
}

export function evaluateBaselineStep(input: BaselineStepInput): BaselineStepDecision {
  const { observation, policy, appliances, limits } = input;
  const dtMinutes = observation.step.durationMinutes;
  const soc = observation.stateOfCharge;
  const reserveSoc = clampStateOfCharge(
    Math.min(limits.maxSoc, Math.max(limits.minSoc, policy.reserve_soc)),
    limits.minSoc,
    limits.maxSoc,
  );
  const restoreSoc = clampStateOfCharge(
    Math.min(limits.maxSoc, reserveSoc + policy.hysteresis_soc),
    limits.minSoc,
    limits.maxSoc,
  );
  const emergencyOverride = Boolean(input.emergencyOverride);
  const shedOrder = resolveShedOrder(policy.shed_order, emergencyOverride);

  const availablePvW = observation.availablePvPower;
  const availableGridImportW = observation.gridAvailable ? limits.importLimitWatts : 0;

  const dischargeHeadroomKwh = Math.max(0, (soc - reserveSoc) * limits.usableCapacityKwh);
  const dischargeAboveReserveW = Math.min(
    limits.maxDischargeWatts,
    (dischargeHeadroomKwh * 1000 * 60) / dtMinutes,
  );
  const maxSupplyW = availablePvW + dischargeAboveReserveW + availableGridImportW;

  const chargeHeadroomKwh = Math.max(0, (limits.maxSoc - soc) * limits.usableCapacityKwh);
  const maxChargeHeadroomW = Math.min(
    limits.maxChargeWatts,
    (chargeHeadroomKwh * 1000 * 60) / dtMinutes,
  );

  // Determine requested demand per active appliance (excluding 0W inactive appliances).
  const reqMap = new Map<string, number>();
  let totalRequestedW = 0;
  for (const app of appliances) {
    const req = Math.max(0, input.requestedPowerByApplianceW[app.id] ?? 0);
    reqMap.set(app.id, req);
    totalRequestedW += req;
  }

  // Hysteresis hold: any previously shed priority stays suppressed until SOC >= restoreSoc
  // AND physical supply covers the restored demand.
  const shedPriorities = new Set<Priority>(input.priorShedState?.shedPriorities ?? []);
  if (soc >= restoreSoc) {
    shedPriorities.clear();
  }

  const protectedIds = new Set<string>(
    input.protectNonInterruptible ? (input.runningNonInterruptibleIds ?? []) : [],
  );

  const computeServed = (suppressedPriorities: ReadonlySet<Priority>) => {
    let served = 0;
    const activeIds = new Set<string>();
    const shedIds: string[] = [];
    for (const app of appliances) {
      const req = reqMap.get(app.id) ?? 0;
      if (req <= 0) continue;
      const lockedOn = protectedIds.has(app.id);
      if (suppressedPriorities.has(app.priority) && !lockedOn) {
        shedIds.push(app.id);
      } else {
        served += req;
        activeIds.add(app.id);
      }
    }
    return { served, activeIds, shedIds };
  };

  // Evaluate whether reserve preservation or physical capacity requires shedding.
  const reserveTriggered =
    soc <= reserveSoc &&
    (!observation.gridAvailable || Boolean(input.enforceReserveSheddingWhenGridConnected));
  let current = computeServed(shedPriorities);

  const effectiveLimitForNonCritical =
    soc <= reserveSoc && input.enforceReserveSheddingWhenGridConnected ? availablePvW : maxSupplyW;

  if (
    current.served > effectiveLimitForNonCritical ||
    (reserveTriggered && current.served > availablePvW)
  ) {
    for (const priority of shedOrder) {
      shedPriorities.add(priority);
      current = computeServed(shedPriorities);
      const targetCap =
        soc <= reserveSoc && input.enforceReserveSheddingWhenGridConnected
          ? availablePvW
          : maxSupplyW;
      if (current.served <= targetCap) break;
    }
  }

  // After all configured shedding, verify if critical demand still exceeds physical maxSupplyW.
  let servedDemandW = current.served;
  let unmetCriticalDemandW = 0;
  let finalActiveIds = current.activeIds;
  const finalShedIds = [...current.shedIds];

  if (servedDemandW > maxSupplyW) {
    const excessW = servedDemandW - maxSupplyW;
    // Physically unserved demand hits remaining non-critical (if locked) then critical explicitly.
    let remainingCriticalW = 0;
    for (const app of appliances) {
      if (finalActiveIds.has(app.id) && app.priority === 'critical') {
        remainingCriticalW += reqMap.get(app.id) ?? 0;
      }
    }
    unmetCriticalDemandW = Math.min(remainingCriticalW, excessW);
    servedDemandW = maxSupplyW;
    if (excessW >= remainingCriticalW) {
      finalActiveIds = new Set(
        [...finalActiveIds].filter((id) => {
          const app = appliances.find((a) => a.id === id);
          return app?.priority !== 'critical';
        }),
      );
    }
  }

  const unmetDemandW = Math.max(0, totalRequestedW - servedDemandW);

  // Exclusive battery charge/discharge + surplus allocation (FR-EMS-07).
  const netSurplusW = availablePvW - servedDemandW;
  const exclusive = resolveExclusiveBatteryPowers(
    netSurplusW > 0
      ? Math.min(netSurplusW, maxChargeHeadroomW)
      : netSurplusW < 0
        ? -Math.min(-netSurplusW, dischargeAboveReserveW)
        : 0,
  );

  const remainingSurplusW = Math.max(0, netSurplusW - exclusive.requestedChargePower);
  const toGridExportW = observation.gridAvailable
    ? Math.min(remainingSurplusW, limits.exportLimitWatts)
    : 0;
  const curtailedW = Math.max(0, remainingSurplusW - toGridExportW);
  const surplusResidualWh =
    netSurplusW > 0
      ? Math.abs(
          intervalWattHours(watts(netSurplusW), dtMinutes) -
            (intervalWattHours(watts(exclusive.requestedChargePower), dtMinutes) +
              intervalWattHours(watts(toGridExportW), dtMinutes) +
              intervalWattHours(watts(curtailedW), dtMinutes)),
        )
      : 0;

  const dispatch: ApplianceDispatch[] = appliances.map((app) => ({
    applianceId: app.id,
    enabled: finalActiveIds.has(app.id) && (reqMap.get(app.id) ?? 0) > 0,
  }));

  const hilTiers = projectApplianceTierIndicators(appliances, finalActiveIds);
  const priorShedSet = new Set<Priority>(input.priorShedState?.shedPriorities ?? []);
  const shedEvents: SimulationEventInput[] = [];
  for (const app of appliances) {
    if ((reqMap.get(app.id) ?? 0) <= 0) continue;
    const wasShed = priorShedSet.has(app.priority);
    const isNowShed = shedPriorities.has(app.priority) && !protectedIds.has(app.id);
    if (!wasShed && isNowShed) {
      shedEvents.push({
        kind: 'appliance-stopped',
        timestamp: observation.step.start,
        stepIndex: observation.step.index,
        source: 'scheduler',
        entityId: `appliance:${app.id}`,
        previousState: 'on',
        nextState: 'off',
        payload: { reason: 'safety' },
      });
    } else if (wasShed && !isNowShed) {
      shedEvents.push({
        kind: 'appliance-started',
        timestamp: observation.step.start,
        stepIndex: observation.step.index,
        source: 'scheduler',
        entityId: `appliance:${app.id}`,
        previousState: 'off',
        nextState: 'on',
        payload: { reason: 'scheduled' },
      });
    }
  }
  const reasonCode =
    unmetCriticalDemandW > 0
      ? 'CRITICAL_UNMET_DEMAND'
      : finalShedIds.length > 0
        ? shedPriorities.size > (input.priorShedState?.shedPriorities.length ?? 0)
          ? 'PRIORITY_LOAD_SHED'
          : 'HYSTERESIS_HOLD'
        : netSurplusW > 0
          ? exclusive.requestedChargePower > 0
            ? 'PV_SURPLUS_CHARGE'
            : 'PV_SURPLUS_EXPORT_CURTAIL'
          : 'BATTERY_DISCHARGE_SUPPORT';

  const explanation = createDecisionExplanation({
    sequence: input.explanationSequence ?? 0,
    stepIndex: observation.step.index,
    timestamp: observation.step.start,
    controller: 'baseline',
    reasonCode,
    trigger:
      unmetCriticalDemandW > 0
        ? 'critical_supply_shortfall'
        : finalShedIds.length > 0
          ? 'reserve_or_capacity_guard'
          : netSurplusW > 0
            ? 'pv_surplus'
            : 'net_load_deficit',
    forecastInputs: {
      availablePvWatts: availablePvW,
      forecastLoadWatts: watts(totalRequestedW),
      stateOfCharge: soc,
      gridAvailable: observation.gridAvailable,
      importPriceTndPerKwh: observation.importPriceTndPerKwh,
    },
    activeConstraints: [
      `reserve_soc>=${reserveSoc.toFixed(2)}`,
      `hysteresis_restore>=${restoreSoc.toFixed(2)}`,
      observation.gridAvailable ? `grid_import<=${limits.importLimitWatts}W` : 'grid_islanded',
      emergencyOverride ? 'emergency_override' : 'tier1_critical_protected',
    ],
    alternativesConsidered: [
      {
        action: finalShedIds.length > 0 ? 'keep_all_loads_active' : 'shed_flexible_loads',
        rejectedReason:
          finalShedIds.length > 0
            ? 'Would violate reserve SOC or supply capacity limit'
            : 'Supply and reserve SOC are sufficient without shedding',
      },
    ],
    chosenAction:
      finalShedIds.length > 0
        ? `shed[${finalShedIds.join(',')}],charge=${Math.round(exclusive.requestedChargePower)}W,discharge=${Math.round(exclusive.requestedDischargePower)}W`
        : `serve_all,charge=${Math.round(exclusive.requestedChargePower)}W,discharge=${Math.round(exclusive.requestedDischargePower)}W`,
    affectedEntityIds: [
      ...(finalShedIds.length > 0
        ? finalShedIds.map((id) => `appliance:${id}`)
        : ['household:all']),
    ],
    expectedEffect:
      unmetCriticalDemandW > 0
        ? `Critical unmet demand recorded (${Math.round(unmetCriticalDemandW)} W)`
        : `Serve ${Math.round(servedDemandW)} W while maintaining reserve SOC`,
  });

  return {
    dispatch,
    nextShedState: { shedPriorities: [...shedPriorities] },
    shedApplianceIds: finalShedIds,
    servedDemandWatts: watts(servedDemandW),
    unmetDemandWatts: watts(unmetDemandW),
    unmetCriticalDemandWatts: watts(unmetCriticalDemandW),
    unmetCriticalEnergyWh: intervalWattHours(watts(unmetCriticalDemandW), dtMinutes),
    requestedBatteryChargePower: exclusive.requestedChargePower,
    requestedBatteryDischargePower: exclusive.requestedDischargePower,
    hilTiers,
    shedEvents,
    surplusAllocation: {
      pvToLoadWatts: watts(Math.min(availablePvW, servedDemandW)),
      toBatteryChargeWatts: exclusive.requestedChargePower,
      toGridExportWatts: watts(toGridExportW),
      curtailedWatts: watts(curtailedW),
      residualWh: surplusResidualWh,
    },
    explanation,
  };
}

/**
 * Emits a strictly bounded <= 5V Wokwi HIL downlink command directly from a
 * baseline step's shared Tier 1–3 projection (`06.3`, `CON-15`, `FR-EMB-08`).
 */
export function buildHilTierCommandFromBaseline(
  decision: BaselineStepDecision,
  options: {
    readonly tiltDeg: number;
    readonly stowed: boolean;
    readonly enable?: boolean;
    readonly issuedMs?: number;
  },
): WokwiDownlinkCommand {
  const safeEnable = Boolean(options.enable);
  const clampedTilt = Math.max(0, Math.min(90, Math.round(options.tiltDeg * 10) / 10));
  return {
    schema_version: '0.1.0',
    enable: safeEnable,
    low_voltage_only: true,
    tilt_deg: clampedTilt,
    stow: options.stowed,
    tier1: decision.hilTiers.tier1CriticalActive,
    tier2: decision.hilTiers.tier2FlexibleActive,
    tier3: decision.hilTiers.tier3DiscretionaryActive,
    issued_ms: options.issuedMs ?? decision.explanation.timestamp,
  };
}

/** Wraps the baseline rule controller into the standard `Scheduler` port (`AC-04`). */
export function createBaselineScheduler(config: {
  readonly baselinePolicy: BaselinePolicy;
  readonly limits: BaselineHardwareLimits;
}): Scheduler {
  let shedState: BaselineShedState = { shedPriorities: [] };
  let sequence = 0;

  return {
    decide(input: SchedulerInput): SchedulerOutput {
      const requestedPowerByApplianceW: Record<string, number> = {};
      for (const app of input.appliances) {
        requestedPowerByApplianceW[app.id] =
          app.profile === 'duty_cycle'
            ? app.rated_power_w * (app.duty_cycle ?? 0.35)
            : app.rated_power_w;
      }
      const res = evaluateBaselineStep({
        policy: config.baselinePolicy,
        observation: input.observation,
        appliances: input.appliances,
        requestedPowerByApplianceW,
        limits: config.limits,
        priorShedState: shedState,
        explanationSequence: sequence++,
      });
      shedState = res.nextShedState;
      return {
        dispatch: res.dispatch,
        requestedBatteryChargePower: res.requestedBatteryChargePower,
        requestedBatteryDischargePower: res.requestedBatteryDischargePower,
      };
    },
  };
}
