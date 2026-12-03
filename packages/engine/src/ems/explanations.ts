/**
 * Phase 06.4 decision explanation engine (FR-EMS-08, AC-26).
 * Every baseline, scheduler, oracle or fallback decision stores trigger,
 * observation/forecast inputs, active constraints, alternatives, chosen action,
 * affected entities, and expected effect with zero orphan records.
 */
import type { Instant } from '../time/instant.ts';
import type { StateOfCharge } from '../units/state-of-charge.ts';
import type { Watts } from '../units/energy.ts';

export type DecisionControllerKind = 'baseline' | 'scheduler' | 'oracle' | 'fallback';

export interface DecisionAlternative {
  readonly action: string;
  readonly rejectedReason: string;
}

export interface DecisionForecastSnapshot {
  readonly availablePvWatts: Watts;
  readonly forecastLoadWatts: Watts;
  readonly stateOfCharge: StateOfCharge;
  readonly gridAvailable: boolean;
  readonly importPriceTndPerKwh: number | null;
}

export interface DecisionExplanation {
  readonly id: string;
  readonly stepIndex: number;
  readonly timestamp: Instant;
  readonly controller: DecisionControllerKind;
  readonly reasonCode: string;
  readonly trigger: string;
  readonly forecastInputs: DecisionForecastSnapshot;
  readonly activeConstraints: readonly string[];
  readonly alternativesConsidered: readonly DecisionAlternative[];
  readonly chosenAction: string;
  readonly affectedEntityIds: readonly string[];
  readonly expectedEffect: string;
}

export function createDecisionExplanation(
  input: Omit<DecisionExplanation, 'id'> & { readonly sequence: number },
): DecisionExplanation {
  if (!Number.isSafeInteger(input.stepIndex) || input.stepIndex < 0) {
    throw new RangeError(
      `explanation stepIndex must be non-negative integer, got ${input.stepIndex}`,
    );
  }
  if (!input.trigger.trim() || !input.chosenAction.trim() || !input.expectedEffect.trim()) {
    throw new TypeError(
      'decision explanation trigger, chosenAction and expectedEffect must be non-empty',
    );
  }
  return {
    id: `${input.controller}-${input.stepIndex}-${input.sequence}`,
    stepIndex: input.stepIndex,
    timestamp: input.timestamp,
    controller: input.controller,
    reasonCode: input.reasonCode,
    trigger: input.trigger,
    forecastInputs: input.forecastInputs,
    activeConstraints: [...input.activeConstraints],
    alternativesConsidered: [...input.alternativesConsidered],
    chosenAction: input.chosenAction,
    affectedEntityIds: [...input.affectedEntityIds],
    expectedEffect: input.expectedEffect,
  };
}

/** Validates 100% completeness and entity references for AC-26 traceability. */
export function validateDecisionExplanations(
  records: readonly DecisionExplanation[],
  knownEntityIds?: ReadonlySet<string>,
): { readonly ok: boolean; readonly issues: readonly string[] } {
  const issues: string[] = [];
  for (const r of records) {
    if (!r.trigger || !r.chosenAction || !r.expectedEffect || !r.reasonCode) {
      issues.push(`${r.id}: missing required explanation narrative field`);
    }
    if (r.activeConstraints.length === 0) {
      issues.push(`${r.id}: activeConstraints must not be empty`);
    }
    if (r.alternativesConsidered.length === 0) {
      issues.push(`${r.id}: alternativesConsidered must record at least one rejected alternative`);
    }
    if (knownEntityIds) {
      for (const entityId of r.affectedEntityIds) {
        if (!knownEntityIds.has(entityId)) {
          issues.push(`${r.id}: orphan entity reference "${entityId}"`);
        }
      }
    }
  }
  return { ok: issues.length === 0, issues };
}
