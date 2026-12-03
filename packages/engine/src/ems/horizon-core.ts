/**
 * Shared horizon feasibility, time-window matching, and candidate simulation
 * primitives used by both the forecast-aware scheduler (06.2) and the
 * perfect-foresight branch-and-bound oracle (06.5, AC-11, AC-25).
 */
import { resolveExclusiveBatteryPowers } from '../battery/model.ts';
import type {
  Appliance,
  BaselinePolicy,
  SchedulerPolicy,
  TimestepMinutes,
} from '../config/scenario.ts';
import { parseClockMinutes } from '../household/catalogue.ts';
import type { Instant } from '../time/instant.ts';
import type { Step } from '../time/timeline.ts';
import { zonedParts } from '../time/zone.ts';
import { intervalWattHours, watts, type Watts } from '../units/energy.ts';
import { stateOfCharge, type StateOfCharge } from '../units/state-of-charge.ts';
import type { BaselineHardwareLimits } from './baseline.ts';

export interface ForecastHorizonStep {
  readonly step: Step;
  readonly expectedPvAcWatts: Watts;
  readonly baseLoadWatts: Watts;
  readonly gridAvailable: boolean;
  readonly importPriceTndPerKwh: number | null;
  readonly stale?: boolean;
}

export type ScheduleConstraintViolation =
  | 'FORECAST_UNAVAILABLE'
  | 'INVALID_HORIZON'
  | 'DEADLINE_WINDOW_TOO_SHORT'
  | 'NON_INTERRUPTIBLE_BLOCK_UNAVAILABLE'
  | 'CAPACITY_OR_RESERVE_SOC_LIMIT'
  | 'INVERTER_OR_GRID_LIMIT';

export interface HorizonSimInput {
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

export interface HorizonCheckResult {
  readonly feasible: boolean;
  readonly violatedConstraint?: ScheduleConstraintViolation;
  readonly reason?: string;
  readonly socTrace: StateOfCharge[];
  readonly chargeTraceW: Watts[];
  readonly dischargeTraceW: Watts[];
  readonly pvSelfConsumedKwh: number;
  readonly totalPvAcKwh: number;
  readonly score: number;
}

export function localMinuteSerial(instant: Instant, timezone: string): number {
  const local = zonedParts(instant, timezone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) / 60_000;
}

export function stepFitsWindow(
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

export function simulateCandidateHorizon(
  input: HorizonSimInput,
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
  let pvSelfConsumedKwh = 0;
  let totalPvAcKwh = 0;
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
          pvSelfConsumedKwh: 0,
          totalPvAcKwh: 0,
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
        pvSelfConsumedKwh: 0,
        totalPvAcKwh: 0,
        score: -Infinity,
      };
    }

    soc = stateOfCharge(Math.min(input.limits.maxSoc, Math.max(input.limits.minSoc, nextSocRaw)));
    socTrace.push(soc);
    chargeTraceW.push(exclusive.requestedChargePower);
    dischargeTraceW.push(exclusive.requestedDischargePower);

    const stepPvAcKwh = intervalWattHours(watts(pvAcW), dtMin) / 1000;
    const stepPvConsumedW = Math.min(pvAcW, totalLoadW + exclusive.requestedChargePower);
    const stepPvConsumedKwh = intervalWattHours(watts(stepPvConsumedW), dtMin) / 1000;
    totalPvAcKwh += stepPvAcKwh;
    pvSelfConsumedKwh += stepPvConsumedKwh;

    const pvDirectLoadKwh = intervalWattHours(watts(Math.min(pvAcW, totalLoadW)), dtMin) / 1000;
    const importKwh = intervalWattHours(watts(gridImportW), dtMin) / 1000;
    const battThroughputKwh =
      (intervalWattHours(exclusive.requestedChargePower, dtMin) +
        intervalWattHours(exclusive.requestedDischargePower, dtMin)) /
      1000;
    const price = f.importPriceTndPerKwh ?? 0.25;
    totalScore +=
      1.0 * stepPvConsumedKwh +
      0.15 * pvDirectLoadKwh -
      0.5 * importKwh * price -
      0.2 * battThroughputKwh;
  }

  return {
    feasible: true,
    socTrace,
    chargeTraceW,
    dischargeTraceW,
    pvSelfConsumedKwh,
    totalPvAcKwh,
    score: totalScore,
  };
}

export interface FlexibleCandidateCollection {
  readonly ok: true;
  readonly jobs: ReadonlyArray<{
    readonly job: Appliance;
    readonly durationSteps: number;
    readonly eligibleIndices: readonly number[];
    readonly candidateBlocks: readonly (readonly number[])[];
  }>;
}

export interface FlexibleCandidateRejection {
  readonly ok: false;
  readonly violatedConstraint: ScheduleConstraintViolation;
  readonly entityId: string;
  readonly reason: string;
}

export function collectFlexibleCandidateBlocks(
  appliances: readonly Appliance[],
  forecast: readonly ForecastHorizonStep[],
  timestepMinutes: TimestepMinutes,
  siteTimezone: string,
  addedFlexWRef: readonly number[],
): FlexibleCandidateCollection | FlexibleCandidateRejection {
  const n = forecast.length;
  const flexibleJobs = appliances
    .filter((app) => app.profile === 'flexible_window' && app.flexibility !== undefined)
    .sort((a, b) => b.rated_power_w - a.rated_power_w || a.id.localeCompare(b.id));

  const jobs: Array<{
    readonly job: Appliance;
    readonly durationSteps: number;
    readonly eligibleIndices: readonly number[];
    readonly candidateBlocks: readonly (readonly number[])[];
  }> = [];

  for (const job of flexibleJobs) {
    const flex = job.flexibility!;
    const window = { start: flex.earliest, end: flex.latest };
    const durationSteps = Math.max(1, Math.ceil(flex.duration_minutes / timestepMinutes));
    const eligibleIndices: number[] = [];
    for (let i = 0; i < n; i += 1) {
      if (stepFitsWindow(forecast[i]!.step, window, siteTimezone)) {
        eligibleIndices.push(i);
      }
    }

    if (eligibleIndices.length < durationSteps) {
      return {
        ok: false,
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
            siteTimezone,
          )
        ) {
          candidateBlocks.push(block);
        }
      }
      if (candidateBlocks.length === 0) {
        return {
          ok: false,
          violatedConstraint: 'NON_INTERRUPTIBLE_BLOCK_UNAVAILABLE',
          entityId: `appliance:${job.id}`,
          reason: `No contiguous ${durationSteps}-step block inside ${flex.earliest}–${flex.latest} for non-interruptible job "${job.id}".`,
        };
      }
    } else {
      const ranked = [...eligibleIndices].sort((a, b) => {
        const surplusA =
          forecast[a]!.expectedPvAcWatts - (forecast[a]!.baseLoadWatts + (addedFlexWRef[a] ?? 0));
        const surplusB =
          forecast[b]!.expectedPvAcWatts - (forecast[b]!.baseLoadWatts + (addedFlexWRef[b] ?? 0));
        return surplusB - surplusA || a - b;
      });
      candidateBlocks.push(ranked.slice(0, durationSteps).sort((a, b) => a - b));
      candidateBlocks.push(eligibleIndices.slice(0, durationSteps));
    }

    jobs.push({
      job,
      durationSteps,
      eligibleIndices,
      candidateBlocks,
    });
  }

  return { ok: true, jobs };
}
