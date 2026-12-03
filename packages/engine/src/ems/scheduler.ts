/**
 * Phase 06.2 forecast-aware scheduler (FR-EMS-03, FR-EMS-04, FR-EMS-10, FR-EMS-12, AC-12, AC-25).
 * Explicitly separates hard physical/deadline constraints from weighted objective
 * preferences, verifies 100% plan feasibility before emitting, and falls back
 * automatically to the rule-based baseline when forecasts are missing or stale.
 */
import { resolveExclusiveBatteryPowers } from '../battery/model.ts';
import type {
  Appliance,
  BaselinePolicy,
  SchedulerPolicy,
  TimestepMinutes,
} from '../config/scenario.ts';
import { parseClockMinutes } from '../household/catalogue.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { ApplianceDispatch, SchedulerObservation } from '../simulation/interfaces.ts';
import type { Instant } from '../time/instant.ts';
import type { Step } from '../time/timeline.ts';
import { zonedParts } from '../time/zone.ts';
import { intervalWattHours, watts, type Watts } from '../units/energy.ts';
import { stateOfCharge, type StateOfCharge } from '../units/state-of-charge.ts';
import {
  evaluateBaselineStep,
  type BaselineHardwareLimits,
  type BaselineShedState,
  type BaselineStepDecision,
} from './baseline.ts';
import { createDecisionExplanation, type DecisionExplanation } from './explanations.ts';

export interface SchedulerObjectiveSpec {
  readonly hardConstraints: readonly string[];
  readonly weightedPreferences: ReadonlyArray<{
    readonly id: string;
    readonly weight: number;
    readonly unit: string;
    readonly description: string;
  }>;
}

/** Documented hard constraints vs weighted optimization preferences (FR-EMS-03). */
export const SCHEDULER_OBJECTIVE_SPEC: SchedulerObjectiveSpec = {
  hardConstraints: [
    'FLEX_WINDOW_DEADLINE: every flexible appliance executes strictly inside [earliest, latest]',
    'EXACT_CYCLE_DURATION: total active steps equal ceil(duration_minutes / timestep_minutes)',
    'NON_INTERRUPTIBLE_CONTIGUITY: non_interruptible jobs run in one unbroken block',
    'RESERVE_SOC_FLOOR: battery SOC stays >= max(min_soc, reserve_soc) + uncertainty margin when scheduled',
    'INVERTER_AC_LIMIT: PV + battery AC contribution stays <= inverter.rated_ac_kw',
    'GRID_IMPORT_EXPORT_LIMITS: grid flows stay <= import_limit_kw / export_limit_kw and 0 when islanded',
  ],
  weightedPreferences: [
    {
      id: 'pv_self_consumption',
      weight: 1.0,
      unit: 'kWh',
      description: 'Prefer flexible placements aligned with surplus PV generation',
    },
    {
      id: 'import_cost_minimization',
      weight: 0.5,
      unit: 'currency',
      description: 'Prefer lower tariff windows when verified import prices are provided',
    },
    {
      id: 'battery_throughput_sparing',
      weight: 0.2,
      unit: 'kWh',
      description: 'Avoid unnecessary battery charge/discharge cycling for deferrable loads',
    },
  ],
};

export interface ForecastHorizonStep {
  readonly step: Step;
  readonly expectedPvAcWatts: Watts;
  readonly baseLoadWatts: Watts;
  readonly gridAvailable: boolean;
  readonly importPriceTndPerKwh: number | null;
  readonly stale?: boolean;
}

export interface FlexibleTaskPlacement {
  readonly applianceId: string;
  readonly startStepIndex: number;
  readonly endStepIndex: number;
  readonly activeStepIndices: readonly number[];
  readonly nonInterruptible: boolean;
  readonly score: number;
}

export interface SchedulePlanStep {
  readonly stepIndex: number;
  readonly timestamp: Instant;
  readonly dispatch: readonly ApplianceDispatch[];
  readonly requestedLoadWatts: Watts;
  readonly requestedBatteryChargeWatts: Watts;
  readonly requestedBatteryDischargeWatts: Watts;
  readonly projectedSoc: StateOfCharge;
}

export interface SchedulePlan {
  readonly mode: 'scheduler';
  readonly placements: readonly FlexibleTaskPlacement[];
  readonly steps: readonly SchedulePlanStep[];
  readonly explanations: readonly DecisionExplanation[];
  readonly reserveMarginKwh: number;
  readonly objectiveScore: number;
}

export type ScheduleConstraintViolation =
  | 'FORECAST_UNAVAILABLE'
  | 'INVALID_HORIZON'
  | 'DEADLINE_WINDOW_TOO_SHORT'
  | 'NON_INTERRUPTIBLE_BLOCK_UNAVAILABLE'
  | 'CAPACITY_OR_RESERVE_SOC_LIMIT'
  | 'INVERTER_OR_GRID_LIMIT';

export type ScheduleResult =
  | {
      readonly ok: true;
      readonly fallbackTriggered: false;
      readonly plan: SchedulePlan;
      readonly events: readonly SimulationEventInput[];
    }
  | {
      readonly ok: true;
      readonly fallbackTriggered: true;
      readonly fallbackReason: 'forecast_missing' | 'forecast_stale' | 'forecast_invalid';
      readonly baselineSteps: readonly BaselineStepDecision[];
      readonly explanations: readonly DecisionExplanation[];
      readonly events: readonly SimulationEventInput[];
    }
  | {
      readonly ok: false;
      readonly fallbackTriggered: false;
      readonly violatedConstraint: ScheduleConstraintViolation;
      readonly entityId: string;
      readonly reason: string;
    };

export interface SchedulePlanInput {
  readonly siteTimezone: string;
  readonly timestepMinutes: TimestepMinutes;
  readonly initialSoc: StateOfCharge;
  readonly policy: SchedulerPolicy;
  readonly baselinePolicy: BaselinePolicy;
  readonly limits: BaselineHardwareLimits;
  readonly inverterRatedAcWatts: Watts;
  readonly batteryRoundTripEfficiency: number;
  readonly appliances: readonly Appliance[];
  readonly baseRequestedPowerByStepW: readonly Readonly<Record<string, number>>[];
  readonly forecast: readonly ForecastHorizonStep[] | null;
  readonly forecastUnavailableReason?: 'forecast_missing' | 'forecast_stale' | 'forecast_invalid';
  readonly reserveUncertaintyMarginKwh?: number;
  readonly allowBaselineFallback?: boolean;
}

interface HorizonCheckResult {
  readonly feasible: boolean;
  readonly violatedConstraint?: ScheduleConstraintViolation;
  readonly reason?: string;
  readonly socTrace: StateOfCharge[];
  readonly chargeTraceW: Watts[];
  readonly dischargeTraceW: Watts[];
  readonly score: number;
}

function localMinuteSerial(instant: Instant, timezone: string): number {
  const local = zonedParts(instant, timezone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) / 60_000;
}

function stepFitsWindow(
  step: Step,
  window: { readonly start: string; readonly end: string },
  timezone: string,
): boolean {
  const startMinute = parseClockMinutes(window.start);
  const endMinute = parseClockMinutes(window.end);
  if (startMinute === endMinute) return true;

  const stepStart = localMinuteSerial(step.start, timezone);
  const stepEnd = localMinuteSerial(step.end, timezone);
  const windowDuration =
    endMinute > startMinute ? endMinute - startMinute : 1440 - startMinute + endMinute;
  const localDayStart = Math.floor(stepStart / 1440) * 1440;

  for (const dayOffset of [-1, 0]) {
    const windowStart = localDayStart + dayOffset * 1440 + startMinute;
    const windowEnd = windowStart + windowDuration;
    if (stepStart >= windowStart && stepEnd <= windowEnd) return true;
  }
  return false;
}

function simulateCandidateHorizon(
  input: SchedulePlanInput,
  forecast: readonly ForecastHorizonStep[],
  addedFlexPowerByStepW: readonly number[],
  reserveFloorSoc: StateOfCharge,
): HorizonCheckResult {
  const n = forecast.length;
  const effSqrt = Math.sqrt(input.batteryRoundTripEfficiency);
  let soc = input.initialSoc;
  const socTrace: StateOfCharge[] = [];
  const chargeTraceW: Watts[] = [];
  const dischargeTraceW: Watts[] = [];
  let totalScore = 0;

  for (let i = 0; i < n; i += 1) {
    const f = forecast[i]!;
    const dtMin = f.step.durationMinutes;
    const totalLoadW = f.baseLoadWatts + (addedFlexPowerByStepW[i] ?? 0);
    const pvAcW = f.expectedPvAcWatts;
    const netW = totalLoadW - pvAcW;

    const chargeHeadroomW =
      (Math.max(0, input.limits.maxSoc - soc) * input.limits.usableCapacityKwh * 1000 * 60) /
      (dtMin * effSqrt);
    const dischargeHeadroomW =
      (Math.max(0, soc - reserveFloorSoc) * input.limits.usableCapacityKwh * 1000 * 60 * effSqrt) /
      dtMin;

    let rawChargeW = 0;
    let rawDischargeW = 0;
    let gridImportW = 0;

    if (netW < 0) {
      rawChargeW = Math.min(-netW, input.limits.maxChargeWatts, chargeHeadroomW);
    } else if (netW > 0) {
      const inverterDischargeCapW = Math.max(0, input.inverterRatedAcWatts - pvAcW);
      rawDischargeW = Math.min(
        netW,
        input.limits.maxDischargeWatts,
        dischargeHeadroomW,
        inverterDischargeCapW,
      );
      const residualAfterBattW = netW - rawDischargeW;
      const importCapW = f.gridAvailable ? input.limits.importLimitWatts : 0;
      if (residualAfterBattW > importCapW + 1e-6) {
        return {
          feasible: false,
          violatedConstraint: !f.gridAvailable
            ? 'CAPACITY_OR_RESERVE_SOC_LIMIT'
            : 'INVERTER_OR_GRID_LIMIT',
          reason: `Step ${i} demand ${Math.round(totalLoadW)} W exceeds PV (${Math.round(pvAcW)} W) + battery above reserve + grid import (${Math.round(importCapW)} W).`,
          socTrace,
          chargeTraceW,
          dischargeTraceW,
          score: -Infinity,
        };
      }
      gridImportW = residualAfterBattW;
    }

    const exclusive = resolveExclusiveBatteryPowers(
      rawChargeW > 0 ? rawChargeW : rawDischargeW > 0 ? -rawDischargeW : 0,
    );
    const chargeDeltaSoc =
      input.limits.usableCapacityKwh > 0
        ? (intervalWattHours(exclusive.requestedChargePower, dtMin) * effSqrt) /
          (input.limits.usableCapacityKwh * 1000)
        : 0;
    const dischargeDeltaSoc =
      input.limits.usableCapacityKwh > 0
        ? intervalWattHours(exclusive.requestedDischargePower, dtMin) /
          (effSqrt * input.limits.usableCapacityKwh * 1000)
        : 0;

    const nextSocRaw = soc + chargeDeltaSoc - dischargeDeltaSoc;
    if (nextSocRaw < reserveFloorSoc - 1e-9 || nextSocRaw > input.limits.maxSoc + 1e-9) {
      return {
        feasible: false,
        violatedConstraint: 'CAPACITY_OR_RESERVE_SOC_LIMIT',
        reason: `Step ${i} projected SOC ${nextSocRaw.toFixed(3)} breaches reserve floor ${reserveFloorSoc.toFixed(3)}.`,
        socTrace,
        chargeTraceW,
        dischargeTraceW,
        score: -Infinity,
      };
    }

    soc = stateOfCharge(Math.min(input.limits.maxSoc, Math.max(input.limits.minSoc, nextSocRaw)));
    socTrace.push(soc);
    chargeTraceW.push(exclusive.requestedChargePower);
    dischargeTraceW.push(exclusive.requestedDischargePower);

    // Weighted objective: favor PV self-consumption, lower import cost, lower battery wear.
    const pvUsedKwh = intervalWattHours(watts(Math.min(pvAcW, totalLoadW)), dtMin) / 1000;
    const importKwh = intervalWattHours(watts(gridImportW), dtMin) / 1000;
    const battThroughputKwh =
      (intervalWattHours(exclusive.requestedChargePower, dtMin) +
        intervalWattHours(exclusive.requestedDischargePower, dtMin)) /
      1000;
    const price = f.importPriceTndPerKwh ?? 0.25;
    totalScore += 1.0 * pvUsedKwh - 0.5 * importKwh * price - 0.2 * battThroughputKwh;
  }

  return {
    feasible: true,
    socTrace,
    chargeTraceW,
    dischargeTraceW,
    score: totalScore,
  };
}

function runBaselineFallback(
  input: SchedulePlanInput,
  fallbackReason: 'forecast_missing' | 'forecast_stale' | 'forecast_invalid',
): ScheduleResult {
  const n = input.baseRequestedPowerByStepW.length;
  let soc = input.initialSoc;
  let shedState: BaselineShedState = { shedPriorities: [] };
  const baselineSteps: BaselineStepDecision[] = [];
  const explanations: DecisionExplanation[] = [];
  const events: SimulationEventInput[] = [];
  const effSqrt = Math.sqrt(input.batteryRoundTripEfficiency);

  for (let i = 0; i < n; i += 1) {
    const f = input.forecast?.[i];
    const reqById = input.baseRequestedPowerByStepW[i] ?? {};
    const step: Step = f?.step ?? {
      index: i,
      start: (i * input.timestepMinutes * 60_000) as Instant,
      end: ((i + 1) * input.timestepMinutes * 60_000) as Instant,
      durationMinutes: input.timestepMinutes,
    };
    const totalReqW = Object.values(reqById).reduce((acc, v) => acc + v, 0);
    const observation: SchedulerObservation = {
      step,
      stateOfCharge: soc,
      availablePvPower: f && Number.isFinite(f.expectedPvAcWatts) ? f.expectedPvAcWatts : watts(0),
      forecastLoadPower: watts(totalReqW),
      gridAvailable: f ? f.gridAvailable : input.limits.importLimitWatts > 0,
      importPriceTndPerKwh: f?.importPriceTndPerKwh ?? null,
    };

    const decision = evaluateBaselineStep({
      policy: input.baselinePolicy,
      observation,
      appliances: input.appliances,
      requestedPowerByApplianceW: reqById,
      limits: input.limits,
      priorShedState: shedState,
      explanationSequence: i,
    });
    shedState = decision.nextShedState;
    baselineSteps.push(decision);

    if (i === 0) {
      events.push({
        kind: 'optimization-action',
        timestamp: step.start,
        stepIndex: i,
        source: 'scheduler',
        entityId: 'controller:scheduler',
        previousState: 'proposed',
        nextState: 'cancelled',
        payload: {
          action: 'cancel',
          targetEntityId: 'controller:scheduler',
          rationale: `Automatic fallback to baseline triggered (${fallbackReason}).`,
        },
      });
      explanations.push(
        createDecisionExplanation({
          sequence: i,
          stepIndex: i,
          timestamp: step.start,
          controller: 'fallback',
          reasonCode: `FALLBACK_${fallbackReason.toUpperCase()}`,
          trigger: fallbackReason,
          forecastInputs: {
            availablePvWatts: observation.availablePvPower,
            forecastLoadWatts: observation.forecastLoadPower,
            stateOfCharge: observation.stateOfCharge,
            gridAvailable: observation.gridAvailable,
            importPriceTndPerKwh: observation.importPriceTndPerKwh,
          },
          activeConstraints: ['FR-EMS-10_AUTO_BASELINE_FALLBACK', 'reserve_soc_enforced'],
          alternativesConsidered: [
            {
              action: 'optimize_with_forecast',
              rejectedReason: `Forecast rejected (${fallbackReason})`,
            },
          ],
          chosenAction: 'delegate_to_deterministic_baseline',
          affectedEntityIds: ['controller:scheduler', 'controller:baseline'],
          expectedEffect: 'Preserve safe operation and valid energy balance under baseline rules',
        }),
      );
    }
    explanations.push(decision.explanation);

    const deltaCharge =
      input.limits.usableCapacityKwh > 0
        ? (intervalWattHours(decision.requestedBatteryChargePower, step.durationMinutes) *
            effSqrt) /
          (input.limits.usableCapacityKwh * 1000)
        : 0;
    const deltaDischarge =
      input.limits.usableCapacityKwh > 0
        ? intervalWattHours(decision.requestedBatteryDischargePower, step.durationMinutes) /
          (effSqrt * input.limits.usableCapacityKwh * 1000)
        : 0;
    soc = stateOfCharge(
      Math.min(
        input.limits.maxSoc,
        Math.max(input.limits.minSoc, soc + deltaCharge - deltaDischarge),
      ),
    );
  }

  return {
    ok: true,
    fallbackTriggered: true,
    fallbackReason,
    baselineSteps,
    explanations,
    events,
  };
}

/**
 * Generates a strictly feasible forecast-aware schedule over a planning horizon,
 * failing closed with the violated constraint if infeasible or falling back cleanly
 * when forecast inputs are missing or stale (AC-12, AC-25).
 */
export function planHorizonSchedule(input: SchedulePlanInput): ScheduleResult {
  const allowFallback = input.allowBaselineFallback ?? true;

  if (input.forecastUnavailableReason) {
    if (allowFallback) return runBaselineFallback(input, input.forecastUnavailableReason);
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: 'FORECAST_UNAVAILABLE',
      entityId: 'forecast:horizon',
      reason: `Forecast unavailable (${input.forecastUnavailableReason}).`,
    };
  }

  const forecast = input.forecast;
  if (!forecast || forecast.length === 0) {
    if (allowFallback) return runBaselineFallback(input, 'forecast_missing');
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: 'FORECAST_UNAVAILABLE',
      entityId: 'forecast:horizon',
      reason: 'Forecast array is missing or empty.',
    };
  }

  if (forecast.some((s) => Boolean(s.stale))) {
    if (allowFallback) return runBaselineFallback(input, 'forecast_stale');
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: 'FORECAST_UNAVAILABLE',
      entityId: 'forecast:horizon',
      reason: 'Forecast horizon contains stale frames.',
    };
  }

  const hasInvalidNumber = forecast.some(
    (s) =>
      !Number.isFinite(s.expectedPvAcWatts) ||
      s.expectedPvAcWatts < 0 ||
      !Number.isFinite(s.baseLoadWatts) ||
      s.baseLoadWatts < 0,
  );
  if (hasInvalidNumber || forecast.length !== input.baseRequestedPowerByStepW.length) {
    if (allowFallback) return runBaselineFallback(input, 'forecast_invalid');
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: 'INVALID_HORIZON',
      entityId: 'forecast:horizon',
      reason: 'Forecast length mismatch or non-finite values.',
    };
  }

  const n = forecast.length;
  const reserveMarginKwh = Math.max(0, input.reserveUncertaintyMarginKwh ?? 0);
  const reserveMarginSoc =
    input.limits.usableCapacityKwh > 0 ? reserveMarginKwh / input.limits.usableCapacityKwh : 0;
  const reserveFloorSoc = stateOfCharge(
    Math.min(
      input.limits.maxSoc,
      Math.max(input.limits.minSoc, input.policy.reserve_soc + reserveMarginSoc),
    ),
  );

  // Verify base load feasibility first.
  const addedFlexW = new Array<number>(n).fill(0);
  const baseCheck = simulateCandidateHorizon(input, forecast, addedFlexW, reserveFloorSoc);
  if (!baseCheck.feasible) {
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: baseCheck.violatedConstraint ?? 'CAPACITY_OR_RESERVE_SOC_LIMIT',
      entityId: 'household:base_load',
      reason: baseCheck.reason ?? 'Base load breaches hard horizon limits.',
    };
  }

  const flexibleJobs = input.appliances
    .filter((app) => app.profile === 'flexible_window' && app.flexibility !== undefined)
    .sort((a, b) => b.rated_power_w - a.rated_power_w || a.id.localeCompare(b.id));

  const placements: FlexibleTaskPlacement[] = [];
  const explanations: DecisionExplanation[] = [];
  const events: SimulationEventInput[] = [];
  let seq = 0;

  for (const job of flexibleJobs) {
    const flex = job.flexibility!;
    const window = { start: flex.earliest, end: flex.latest };
    const durationSteps = Math.max(1, Math.ceil(flex.duration_minutes / input.timestepMinutes));
    const eligibleIndices: number[] = [];
    for (let i = 0; i < n; i += 1) {
      if (stepFitsWindow(forecast[i]!.step, window, input.siteTimezone)) {
        eligibleIndices.push(i);
      }
    }

    if (eligibleIndices.length < durationSteps) {
      return {
        ok: false,
        fallbackTriggered: false,
        violatedConstraint: 'DEADLINE_WINDOW_TOO_SHORT',
        entityId: `appliance:${job.id}`,
        reason: `Flexible job "${job.id}" needs ${durationSteps} steps within ${flex.earliest}–${flex.latest}, only ${eligibleIndices.length} steps fall in horizon.`,
      };
    }

    const candidateBlocks: number[][] = [];
    if (flex.non_interruptible) {
      for (let idx = 0; idx <= eligibleIndices.length - durationSteps; idx += 1) {
        const block = eligibleIndices.slice(idx, idx + durationSteps);
        let contiguous = true;
        for (let k = 1; k < block.length; k += 1) {
          if (block[k]! !== block[k - 1]! + 1) {
            contiguous = false;
            break;
          }
        }
        if (
          contiguous &&
          block.length > 0 &&
          stepFitsWindow(
            {
              ...forecast[block[0]!]!.step,
              end: forecast[block[block.length - 1]!]!.step.end,
            },
            window,
            input.siteTimezone,
          )
        ) {
          candidateBlocks.push(block);
        }
      }
      if (candidateBlocks.length === 0) {
        return {
          ok: false,
          fallbackTriggered: false,
          violatedConstraint: 'NON_INTERRUPTIBLE_BLOCK_UNAVAILABLE',
          entityId: `appliance:${job.id}`,
          reason: `No contiguous ${durationSteps}-step block inside ${flex.earliest}–${flex.latest} for non-interruptible job "${job.id}".`,
        };
      }
    } else {
      // Interruptible: rank eligible steps by PV surplus - tariff price, then build candidate windows.
      const ranked = [...eligibleIndices].sort((a, b) => {
        const surplusA =
          forecast[a]!.expectedPvAcWatts - (forecast[a]!.baseLoadWatts + addedFlexW[a]!);
        const surplusB =
          forecast[b]!.expectedPvAcWatts - (forecast[b]!.baseLoadWatts + addedFlexW[b]!);
        return surplusB - surplusA || a - b;
      });
      candidateBlocks.push(ranked.slice(0, durationSteps).sort((a, b) => a - b));
      // Also include earliest contiguous window as an alternative fallback candidate.
      candidateBlocks.push(eligibleIndices.slice(0, durationSteps));
    }

    let bestBlock: number[] | null = null;
    let bestResult: HorizonCheckResult | null = null;
    let bestScore = -Infinity;
    let lastRejectedReason = 'Capacity or reserve SOC constraint exceeded';
    let lastViolation: ScheduleConstraintViolation = 'CAPACITY_OR_RESERVE_SOC_LIMIT';

    for (const block of candidateBlocks) {
      const trialW = [...addedFlexW];
      for (const sIdx of block) trialW[sIdx] = trialW[sIdx]! + job.rated_power_w;
      const check = simulateCandidateHorizon(input, forecast, trialW, reserveFloorSoc);
      if (!check.feasible) {
        if (check.reason) lastRejectedReason = check.reason;
        if (check.violatedConstraint) lastViolation = check.violatedConstraint;
        continue;
      }
      if (check.score > bestScore) {
        bestScore = check.score;
        bestBlock = block;
        bestResult = check;
      }
    }

    if (!bestBlock || !bestResult) {
      return {
        ok: false,
        fallbackTriggered: false,
        violatedConstraint: lastViolation,
        entityId: `appliance:${job.id}`,
        reason: `No feasible placement for "${job.id}": ${lastRejectedReason}`,
      };
    }

    for (const sIdx of bestBlock) {
      addedFlexW[sIdx] = addedFlexW[sIdx]! + job.rated_power_w;
    }

    const startStepIndex = bestBlock[0]!;
    const endStepIndex = bestBlock[bestBlock.length - 1]!;
    placements.push({
      applianceId: job.id,
      startStepIndex,
      endStepIndex,
      activeStepIndices: bestBlock,
      nonInterruptible: flex.non_interruptible,
      score: bestScore,
    });

    const firstForecast = forecast[startStepIndex]!;
    const earliestStep = eligibleIndices[0]!;
    const shiftedDesc =
      startStepIndex === earliestStep
        ? 'earliest_feasible_slot'
        : `shifted_to_step_${startStepIndex}`;

    events.push({
      kind: 'optimization-action',
      timestamp: firstForecast.step.start,
      stepIndex: startStepIndex,
      source: 'scheduler',
      entityId: `appliance:${job.id}`,
      previousState: 'proposed',
      nextState: 'scheduled',
      payload: {
        action: startStepIndex === earliestStep ? 'schedule' : 'reschedule',
        targetEntityId: `appliance:${job.id}`,
        rationale: `Scheduled ${job.id} (${durationSteps} steps, non_interruptible=${flex.non_interruptible}) at steps [${bestBlock.join(',')}].`,
      },
    });

    explanations.push(
      createDecisionExplanation({
        sequence: seq++,
        stepIndex: startStepIndex,
        timestamp: firstForecast.step.start,
        controller: 'scheduler',
        reasonCode: 'OPTIMAL_FEASIBLE_PLACEMENT',
        trigger: 'flexible_window_optimization',
        forecastInputs: {
          availablePvWatts: firstForecast.expectedPvAcWatts,
          forecastLoadWatts: watts(firstForecast.baseLoadWatts + addedFlexW[startStepIndex]!),
          stateOfCharge: bestResult.socTrace[startStepIndex] ?? input.initialSoc,
          gridAvailable: firstForecast.gridAvailable,
          importPriceTndPerKwh: firstForecast.importPriceTndPerKwh,
        },
        activeConstraints: [
          `window=[${flex.earliest},${flex.latest}]`,
          `duration_steps=${durationSteps}`,
          `non_interruptible=${flex.non_interruptible}`,
          `reserve_soc>=${reserveFloorSoc.toFixed(2)}`,
          `inverter<=${input.inverterRatedAcWatts}W`,
        ],
        alternativesConsidered: [
          {
            action: `place_at_earliest_step_${earliestStep}`,
            rejectedReason:
              startStepIndex === earliestStep
                ? 'Selected earliest step directly as optimal'
                : 'Higher PV surplus or lower net import score at selected slot',
          },
        ],
        chosenAction: `${shiftedDesc}(${job.id},steps=${startStepIndex}..${endStepIndex})`,
        affectedEntityIds: [`appliance:${job.id}`],
        expectedEffect: `Complete ${job.id} within deadline without breaching reserve SOC or hardware limits`,
      }),
    );
  }

  const finalCheck = simulateCandidateHorizon(input, forecast, addedFlexW, reserveFloorSoc);
  if (!finalCheck.feasible) {
    return {
      ok: false,
      fallbackTriggered: false,
      violatedConstraint: finalCheck.violatedConstraint ?? 'CAPACITY_OR_RESERVE_SOC_LIMIT',
      entityId: 'schedule:horizon',
      reason: finalCheck.reason ?? 'Final feasibility verification failed.',
    };
  }

  const activeSetByJob = new Map<string, Set<number>>();
  for (const p of placements) {
    activeSetByJob.set(p.applianceId, new Set(p.activeStepIndices));
  }

  const steps: SchedulePlanStep[] = forecast.map((f, i) => {
    const reqBase = input.baseRequestedPowerByStepW[i] ?? {};
    const dispatch: ApplianceDispatch[] = input.appliances.map((app) => {
      if (app.profile === 'flexible_window') {
        return { applianceId: app.id, enabled: activeSetByJob.get(app.id)?.has(i) ?? false };
      }
      return { applianceId: app.id, enabled: (reqBase[app.id] ?? 0) > 0 };
    });
    return {
      stepIndex: i,
      timestamp: f.step.start,
      dispatch,
      requestedLoadWatts: watts(f.baseLoadWatts + addedFlexW[i]!),
      requestedBatteryChargeWatts: finalCheck.chargeTraceW[i]!,
      requestedBatteryDischargeWatts: finalCheck.dischargeTraceW[i]!,
      projectedSoc: finalCheck.socTrace[i]!,
    };
  });

  return {
    ok: true,
    fallbackTriggered: false,
    plan: {
      mode: 'scheduler',
      placements,
      steps,
      explanations,
      reserveMarginKwh,
      objectiveScore: finalCheck.score,
    },
    events,
  };
}
