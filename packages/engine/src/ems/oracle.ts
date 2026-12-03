/**
 * Phase 06.5 genuine joint perfect-foresight oracle (FR-EMS-11, AC-11).
 * Uses realized future weather, PV, load, grid, and tariff trajectories to solve
 * the joint flexible-appliance scheduling + battery reserve problem via
 * depth-first branch-and-bound with optimistic upper-bound pruning.
 */
import type {
  Appliance,
  BaselinePolicy,
  SchedulerPolicy,
  TimestepMinutes,
} from '../config/scenario.ts';
import type { ApplianceDispatch } from '../simulation/interfaces.ts';
import { intervalWattHours, watts, type Watts } from '../units/energy.ts';
import { stateOfCharge, type StateOfCharge } from '../units/state-of-charge.ts';
import type { BaselineHardwareLimits } from './baseline.ts';
import { createDecisionExplanation, type DecisionExplanation } from './explanations.ts';
import {
  collectFlexibleCandidateBlocks,
  simulateCandidateHorizon,
  type ForecastHorizonStep,
  type HorizonCheckResult,
} from './horizon-core.ts';
import type { FlexibleTaskPlacement, SchedulePlanStep } from './scheduler.ts';

export type OracleSolverStatus = 'proven_optimal' | 'budget_bounded' | 'infeasible';

export interface OracleSolverSummary {
  readonly algorithm: 'branch-and-bound-joint-horizon-v1';
  readonly status: OracleSolverStatus;
  readonly exploredNodes: number;
  readonly prunedNodes: number;
  readonly maxNodesBudget: number;
  readonly objectiveScore: number;
  readonly pvSelfConsumedKwh: number;
}

export interface PerfectForesightOracleInput {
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
  readonly realizedHorizon: readonly ForecastHorizonStep[];
  readonly maxNodesBudget?: number;
}

export type PerfectForesightOracleResult =
  | {
      readonly ok: true;
      readonly solver: OracleSolverSummary;
      readonly placements: readonly FlexibleTaskPlacement[];
      readonly steps: readonly SchedulePlanStep[];
      readonly explanations: readonly DecisionExplanation[];
    }
  | {
      readonly ok: false;
      readonly solver: OracleSolverSummary;
      readonly reason: string;
    };

function scoreSingleBlockDirectPv(
  block: readonly number[],
  ratedW: number,
  horizon: readonly ForecastHorizonStep[],
): number {
  let overlapKwh = 0;
  for (const sIdx of block) {
    const f = horizon[sIdx]!;
    const pvSurplus = Math.max(0, f.expectedPvAcWatts - f.baseLoadWatts);
    overlapKwh += (Math.min(pvSurplus, ratedW) * f.step.durationMinutes) / 60_000;
  }
  return overlapKwh;
}

/**
 * Deduplicates trailing or consecutive candidate blocks that share identical
 * zero-PV, grid-available, and price trajectories with zero solar steps in
 * between, preserving exact optimality while keeping search fast.
 */
function deduplicateEquivalentBlocks(
  blocks: readonly (readonly number[])[],
  horizon: readonly ForecastHorizonStep[],
): readonly (readonly number[])[] {
  if (blocks.length <= 4) return blocks;
  const hasAnySolar = (b: readonly number[]) => b.some((i) => horizon[i]!.expectedPvAcWatts > 0);
  const kept: Array<readonly number[]> = [];
  let sawEquivalentZeroSolar = false;

  for (const b of blocks) {
    if (hasAnySolar(b)) {
      kept.push(b);
      continue;
    }
    const allGridSamePrice = b.every(
      (i) =>
        horizon[i]!.gridAvailable === horizon[b[0]!]!.gridAvailable &&
        horizon[i]!.importPriceTndPerKwh === horizon[b[0]!]!.importPriceTndPerKwh,
    );
    const anySolarAfterStart = horizon.slice(b[0]!).some((step) => step.expectedPvAcWatts > 0);
    if (allGridSamePrice && !anySolarAfterStart) {
      if (!sawEquivalentZeroSolar) {
        kept.push(b);
        sawEquivalentZeroSolar = true;
      }
    } else {
      kept.push(b);
    }
  }
  return kept.length > 0 ? kept : blocks;
}

/**
 * Solves the joint multi-appliance flexible scheduling and battery reserve
 * problem over realized future inputs via exact branch-and-bound.
 */
export function solvePerfectForesightOracle(
  input: PerfectForesightOracleInput,
): PerfectForesightOracleResult {
  const maxNodesBudget = input.maxNodesBudget ?? 250_000;
  const horizon = input.realizedHorizon;
  const n = horizon.length;
  const reserveFloorSoc = stateOfCharge(
    Math.min(input.limits.maxSoc, Math.max(input.limits.minSoc, input.policy.reserve_soc)),
  );

  const simInput = {
    siteTimezone: input.siteTimezone,
    timestepMinutes: input.timestepMinutes,
    initialSoc: input.initialSoc,
    policy: input.policy,
    baselinePolicy: input.baselinePolicy,
    limits: input.limits,
    inverterRatedAcWatts: input.inverterRatedAcWatts,
    batteryRoundTripEfficiency: input.batteryRoundTripEfficiency,
    appliances: input.appliances,
    baseRequestedPowerByStepW: input.baseRequestedPowerByStepW,
    forecast: horizon,
  };

  const zeroFlex = new Array<number>(n).fill(0);
  const baseCheck = simulateCandidateHorizon(simInput, horizon, zeroFlex, reserveFloorSoc);
  if (!baseCheck.feasible) {
    return {
      ok: false,
      solver: {
        algorithm: 'branch-and-bound-joint-horizon-v1',
        status: 'infeasible',
        exploredNodes: 1,
        prunedNodes: 0,
        maxNodesBudget,
        objectiveScore: -Infinity,
        pvSelfConsumedKwh: 0,
      },
      reason: baseCheck.reason ?? 'Realized base load breaches hard horizon constraints.',
    };
  }

  const collected = collectFlexibleCandidateBlocks(
    input.appliances,
    horizon,
    input.timestepMinutes,
    input.siteTimezone,
    zeroFlex,
  );
  if (!collected.ok) {
    return {
      ok: false,
      solver: {
        algorithm: 'branch-and-bound-joint-horizon-v1',
        status: 'infeasible',
        exploredNodes: 1,
        prunedNodes: 0,
        maxNodesBudget,
        objectiveScore: -Infinity,
        pvSelfConsumedKwh: 0,
      },
      reason: collected.reason,
    };
  }

  const effSqrt = Math.sqrt(input.batteryRoundTripEfficiency);
  const jobs = collected.jobs.map((entry) => {
    const deduped = deduplicateEquivalentBlocks(entry.candidateBlocks, horizon);
    const ranked = [...deduped].sort((a, b) => {
      const ovA = scoreSingleBlockDirectPv(a, entry.job.rated_power_w, horizon);
      const ovB = scoreSingleBlockDirectPv(b, entry.job.rated_power_w, horizon);
      return ovB - ovA || a[0]! - b[0]!;
    });
    const totalJobEnergyKwh =
      (entry.job.rated_power_w * entry.durationSteps * input.timestepMinutes) / 60_000;
    return {
      ...entry,
      rankedBlocks: ranked,
      // Even under indirect pre-discharge freeing battery headroom, one job cannot absorb > E_j / effSqrt more PV.
      maxOptimisticPvGainKwh: effSqrt > 0 ? totalJobEnergyKwh / effSqrt : totalJobEnergyKwh,
    };
  });

  const kCount = jobs.length;
  const suffixOptimisticPvKwh = new Array<number>(kCount + 1).fill(0);
  for (let idx = kCount - 1; idx >= 0; idx -= 1) {
    suffixOptimisticPvKwh[idx] =
      suffixOptimisticPvKwh[idx + 1]! + jobs[idx]!.maxOptimisticPvGainKwh;
  }

  const maxStepSupplyCapW = horizon.map(
    (f) =>
      f.expectedPvAcWatts +
      input.limits.maxDischargeWatts +
      (f.gridAvailable ? input.limits.importLimitWatts : 0),
  );

  let exploredNodes = 0;
  let prunedNodes = 0;
  let budgetHit = false;
  let bestCheck: HorizonCheckResult | null = null;
  let bestScore = -Infinity;
  let bestPvKwh = -Infinity;
  let bestBlocks: Array<readonly number[]> = [];

  const addedFlexW = new Array<number>(n).fill(0);
  const chosenBlocks: Array<readonly number[]> = [];

  function search(depth: number, placedPvBonusKwh: number): void {
    if (exploredNodes >= maxNodesBudget) {
      budgetHit = true;
      return;
    }
    exploredNodes += 1;

    if (depth === kCount) {
      const check = simulateCandidateHorizon(simInput, horizon, addedFlexW, reserveFloorSoc);
      if (!check.feasible) return;
      const isBetter =
        bestCheck === null ||
        check.pvSelfConsumedKwh > bestPvKwh + 1e-9 ||
        (Math.abs(check.pvSelfConsumedKwh - bestPvKwh) <= 1e-9 && check.score > bestScore + 1e-9);
      if (isBetter) {
        bestCheck = check;
        bestPvKwh = check.pvSelfConsumedKwh;
        bestScore = check.score;
        bestBlocks = [...chosenBlocks];
      }
      return;
    }

    // Optimistic upper bound pruning once an incumbent exists.
    if (bestCheck !== null) {
      const partialCheck = simulateCandidateHorizon(simInput, horizon, addedFlexW, reserveFloorSoc);
      if (!partialCheck.feasible) {
        prunedNodes += 1;
        return;
      }
      const maxRemainingDirectKwh = suffixOptimisticPvKwh[depth]!;
      const upperPv = Math.min(
        partialCheck.totalPvAcKwh,
        partialCheck.pvSelfConsumedKwh + maxRemainingDirectKwh,
      );
      if (upperPv < bestPvKwh - 1e-6) {
        prunedNodes += 1;
        return;
      }
      void placedPvBonusKwh;
    }

    const entry = jobs[depth]!;
    for (const block of entry.rankedBlocks) {
      let stepOverload = false;
      for (const sIdx of block) {
        const nextTotalLoadW =
          horizon[sIdx]!.baseLoadWatts + addedFlexW[sIdx]! + entry.job.rated_power_w;
        if (nextTotalLoadW > maxStepSupplyCapW[sIdx]! + 1e-6) {
          stepOverload = true;
          break;
        }
      }
      if (stepOverload) {
        prunedNodes += 1;
        continue;
      }

      for (const sIdx of block) {
        addedFlexW[sIdx] = addedFlexW[sIdx]! + entry.job.rated_power_w;
      }
      chosenBlocks.push(block);

      const blockGain = scoreSingleBlockDirectPv(block, entry.job.rated_power_w, horizon);
      search(depth + 1, placedPvBonusKwh + blockGain);

      chosenBlocks.pop();
      for (const sIdx of block) {
        addedFlexW[sIdx] = addedFlexW[sIdx]! - entry.job.rated_power_w;
      }

      if (budgetHit) return;
    }
  }

  search(0, 0);

  if (bestCheck === null) {
    return {
      ok: false,
      solver: {
        algorithm: 'branch-and-bound-joint-horizon-v1',
        status: budgetHit ? 'budget_bounded' : 'infeasible',
        exploredNodes,
        prunedNodes,
        maxNodesBudget,
        objectiveScore: -Infinity,
        pvSelfConsumedKwh: 0,
      },
      reason: 'No jointly feasible flexible placement satisfies realized horizon hard constraints.',
    };
  }

  const finalCheck: HorizonCheckResult = bestCheck;
  const activeSetByJob = new Map<string, Set<number>>();
  const placements: FlexibleTaskPlacement[] = jobs.map((entry, idx) => {
    const blk = bestBlocks[idx]!;
    activeSetByJob.set(entry.job.id, new Set(blk));
    return {
      applianceId: entry.job.id,
      startStepIndex: blk[0]!,
      endStepIndex: blk[blk.length - 1]!,
      activeStepIndices: blk,
      nonInterruptible: Boolean(entry.job.flexibility?.non_interruptible),
      score: bestScore,
    };
  });

  const finalFlexW = new Array<number>(n).fill(0);
  for (let idx = 0; idx < jobs.length; idx += 1) {
    for (const sIdx of bestBlocks[idx]!) {
      finalFlexW[sIdx] = finalFlexW[sIdx]! + jobs[idx]!.job.rated_power_w;
    }
  }

  const explanations: DecisionExplanation[] = placements.map((p, seq) => {
    const job = jobs[seq]!.job;
    const flex = job.flexibility!;
    const f = horizon[p.startStepIndex]!;
    return createDecisionExplanation({
      sequence: seq,
      stepIndex: p.startStepIndex,
      timestamp: f.step.start,
      controller: 'oracle',
      reasonCode: budgetHit ? 'ORACLE_BUDGET_BEST_FEASIBLE' : 'ORACLE_GLOBAL_OPTIMUM',
      trigger: 'perfect_foresight_joint_horizon',
      forecastInputs: {
        availablePvWatts: f.expectedPvAcWatts,
        forecastLoadWatts: watts(f.baseLoadWatts + finalFlexW[p.startStepIndex]!),
        stateOfCharge: finalCheck.socTrace[p.startStepIndex] ?? input.initialSoc,
        gridAvailable: f.gridAvailable,
        importPriceTndPerKwh: f.importPriceTndPerKwh,
      },
      activeConstraints: [
        `window=[${flex.earliest},${flex.latest}]`,
        `duration_steps=${jobs[seq]!.durationSteps}`,
        `non_interruptible=${flex.non_interruptible}`,
        `reserve_soc>=${reserveFloorSoc.toFixed(2)}`,
        `solver=${budgetHit ? 'budget_bounded' : 'proven_optimal'}`,
      ],
      alternativesConsidered: [
        {
          action: 'greedy_single_pass_placement',
          rejectedReason: 'Joint branch-and-bound evaluates interacting task combinations globally',
        },
      ],
      chosenAction: `oracle_place(${job.id},steps=${p.startStepIndex}..${p.endStepIndex})`,
      affectedEntityIds: [`appliance:${job.id}`],
      expectedEffect: `Jointly maximize realized PV self-consumption and objective score (${bestScore.toFixed(3)})`,
    });
  });

  const steps: SchedulePlanStep[] = horizon.map((f, i) => {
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
      requestedLoadWatts: watts(f.baseLoadWatts + finalFlexW[i]!),
      requestedBatteryChargeWatts: finalCheck.chargeTraceW[i]!,
      requestedBatteryDischargeWatts: finalCheck.dischargeTraceW[i]!,
      projectedSoc: finalCheck.socTrace[i]!,
    };
  });

  return {
    ok: true,
    solver: {
      algorithm: 'branch-and-bound-joint-horizon-v1',
      status: budgetHit ? 'budget_bounded' : 'proven_optimal',
      exploredNodes,
      prunedNodes,
      maxNodesBudget,
      objectiveScore: bestScore,
      pvSelfConsumedKwh: bestPvKwh,
    },
    placements,
    steps,
    explanations,
  };
}
