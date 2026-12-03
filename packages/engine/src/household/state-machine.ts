/**
 * Phase 05.3 strict appliance state machine (FR-LOD-03, AC-23).
 * Models off, scheduled, running, deferred_shed, completed and unavailable states,
 * rejects invalid transitions and enforces non-interruptible cycle locking.
 */
import type { Appliance } from '../config/scenario.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import {
  addWattHours,
  intervalWattHours,
  watts,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import type { Instant } from '../time/instant.ts';
import type { ApplianceInput, ApplianceModel, ApplianceOutput } from '../simulation/interfaces.ts';

export type ApplianceState =
  'off' | 'scheduled' | 'running' | 'deferred_shed' | 'completed' | 'unavailable';

export type ApplianceTransitionReason =
  | 'scheduled'
  | 'dispatched'
  | 'manual'
  | 'shed'
  | 'deferred'
  | 'cycle_completed'
  | 'fault'
  | 'recovered'
  | 'reset'
  | 'emergency_override';

export const ALL_APPLIANCE_STATES: readonly ApplianceState[] = [
  'off',
  'scheduled',
  'running',
  'deferred_shed',
  'completed',
  'unavailable',
];

export const ALLOWED_APPLIANCE_TRANSITIONS: Record<ApplianceState, readonly ApplianceState[]> = {
  off: ['scheduled', 'running', 'unavailable'],
  scheduled: ['running', 'deferred_shed', 'off', 'unavailable'],
  running: ['completed', 'off', 'deferred_shed', 'unavailable'],
  deferred_shed: ['scheduled', 'running', 'off', 'unavailable'],
  completed: ['off', 'scheduled', 'unavailable'],
  unavailable: ['off'],
};

export interface ApplianceRuntimeState {
  readonly applianceId: string;
  readonly entityId: string;
  readonly state: ApplianceState;
  readonly nonInterruptible: boolean;
  readonly requiredCycleSteps: number;
  readonly elapsedCycleSteps: number;
  readonly minOnSteps: number;
  readonly minOffSteps: number;
  readonly stepsInCurrentState: number;
  readonly cumulativeEnergyWh: WattHours;
}

export interface ApplianceTransitionRecord {
  readonly timestamp: Instant;
  readonly stepIndex: number;
  readonly entityId: string;
  readonly applianceId: string;
  readonly fromState: ApplianceState;
  readonly toState: ApplianceState;
  readonly reason: ApplianceTransitionReason;
  readonly emergencyOverride: boolean;
}

export type ApplianceTransitionResult =
  | {
      readonly ok: true;
      readonly next: ApplianceRuntimeState;
      readonly event: ApplianceTransitionRecord;
    }
  | {
      readonly ok: false;
      readonly current: ApplianceRuntimeState;
      readonly violatedConstraint:
        | 'INVALID_TRANSITION'
        | 'NON_INTERRUPTIBLE_CYCLE'
        | 'MIN_ON_TIME_ACTIVE'
        | 'MIN_OFF_TIME_ACTIVE'
        | 'UNAVAILABLE_REQUIRES_RESET'
        | 'CYCLE_NOT_COMPLETE'
        | 'INVALID_TIMESTAMP';
      readonly reason: string;
    };

export function isNonInterruptibleAppliance(appliance: Appliance): boolean {
  return Boolean(appliance.flexibility?.non_interruptible);
}

export function createApplianceRuntimeState(
  appliance: Appliance,
  timestepMinutes = 15,
  initialState: ApplianceState = 'off',
  options?: { readonly minOnSteps?: number; readonly minOffSteps?: number },
): ApplianceRuntimeState {
  const durationMinutes = appliance.flexibility?.duration_minutes ?? timestepMinutes;
  const requiredCycleSteps = Math.max(1, Math.ceil(durationMinutes / timestepMinutes));
  return {
    applianceId: appliance.id,
    entityId: `appliance:${appliance.id}`,
    state: initialState,
    nonInterruptible: isNonInterruptibleAppliance(appliance),
    requiredCycleSteps,
    elapsedCycleSteps: 0,
    minOnSteps: Math.max(0, Math.floor(options?.minOnSteps ?? 0)),
    minOffSteps: Math.max(0, Math.floor(options?.minOffSteps ?? 0)),
    stepsInCurrentState: 0,
    cumulativeEnergyWh: intervalWattHours(watts(0), 0),
  };
}

/** Validates and applies one appliance state transition; never allows illegal states. */
export function transitionApplianceState(
  current: ApplianceRuntimeState,
  toState: ApplianceState,
  options: {
    readonly timestamp: Instant;
    readonly stepIndex: number;
    readonly reason: ApplianceTransitionReason;
    readonly emergencyOverride?: boolean;
  },
): ApplianceTransitionResult {
  if (
    !Number.isSafeInteger(options.timestamp) ||
    !Number.isSafeInteger(options.stepIndex) ||
    options.stepIndex < 0
  ) {
    return {
      ok: false,
      current,
      violatedConstraint: 'INVALID_TIMESTAMP',
      reason: 'Transition requires a valid integer timestamp and non-negative stepIndex.',
    };
  }

  const emergencyOverride = Boolean(options.emergencyOverride);
  const allowedTargets = ALLOWED_APPLIANCE_TRANSITIONS[current.state];
  if (!allowedTargets || !allowedTargets.includes(toState)) {
    return {
      ok: false,
      current,
      violatedConstraint:
        current.state === 'unavailable' ? 'UNAVAILABLE_REQUIRES_RESET' : 'INVALID_TRANSITION',
      reason: `Transition ${current.state} -> ${toState} is not in ALLOWED_APPLIANCE_TRANSITIONS.`,
    };
  }

  if (current.state === 'running') {
    const cycleIncomplete = current.elapsedCycleSteps < current.requiredCycleSteps;
    if (toState === 'completed' && cycleIncomplete) {
      return {
        ok: false,
        current,
        violatedConstraint: 'CYCLE_NOT_COMPLETE',
        reason: `Appliance ${current.applianceId} has completed ${current.elapsedCycleSteps}/${current.requiredCycleSteps} cycle steps.`,
      };
    }

    if (
      current.nonInterruptible &&
      cycleIncomplete &&
      !emergencyOverride &&
      toState !== 'unavailable'
    ) {
      return {
        ok: false,
        current,
        violatedConstraint: 'NON_INTERRUPTIBLE_CYCLE',
        reason: `Cannot interrupt non-interruptible cycle on ${current.applianceId} (${current.elapsedCycleSteps}/${current.requiredCycleSteps} steps done) without fault or emergencyOverride.`,
      };
    }

    if (
      current.minOnSteps > 0 &&
      current.stepsInCurrentState < current.minOnSteps &&
      !emergencyOverride &&
      toState !== 'completed' &&
      toState !== 'unavailable'
    ) {
      return {
        ok: false,
        current,
        violatedConstraint: 'MIN_ON_TIME_ACTIVE',
        reason: `Minimum on-time hold (${current.stepsInCurrentState}/${current.minOnSteps} steps) active on ${current.applianceId}.`,
      };
    }
  }

  if (
    (current.state === 'off' || current.state === 'deferred_shed') &&
    toState === 'running' &&
    current.minOffSteps > 0 &&
    current.stepsInCurrentState < current.minOffSteps &&
    !emergencyOverride
  ) {
    return {
      ok: false,
      current,
      violatedConstraint: 'MIN_OFF_TIME_ACTIVE',
      reason: `Minimum off-time hold (${current.stepsInCurrentState}/${current.minOffSteps} steps) active on ${current.applianceId}.`,
    };
  }

  const nextElapsed =
    toState === 'off' || toState === 'scheduled' || toState === 'unavailable'
      ? 0
      : current.elapsedCycleSteps;

  const next: ApplianceRuntimeState = {
    ...current,
    state: toState,
    elapsedCycleSteps: nextElapsed,
    stepsInCurrentState: 0,
  };

  return {
    ok: true,
    next,
    event: {
      timestamp: options.timestamp,
      stepIndex: options.stepIndex,
      entityId: current.entityId,
      applianceId: current.applianceId,
      fromState: current.state,
      toState,
      reason: options.reason,
      emergencyOverride,
    },
  };
}

/** Advances an active cycle by one timestep and accumulates exact energy (Wh). */
export function advanceApplianceStep(
  runtime: ApplianceRuntimeState,
  activePower: Watts,
  durationMinutes: number,
  timestamp: Instant,
  stepIndex: number,
): {
  readonly next: ApplianceRuntimeState;
  readonly stepEnergyWh: WattHours;
  readonly completedEvent: ApplianceTransitionRecord | null;
} {
  if (runtime.state !== 'running') {
    return {
      next: {
        ...runtime,
        stepsInCurrentState: runtime.stepsInCurrentState + 1,
      },
      stepEnergyWh: intervalWattHours(watts(0), durationMinutes),
      completedEvent: null,
    };
  }

  const stepEnergyWh = intervalWattHours(activePower, durationMinutes);
  const nextElapsed = runtime.elapsedCycleSteps + 1;
  const updated: ApplianceRuntimeState = {
    ...runtime,
    elapsedCycleSteps: nextElapsed,
    stepsInCurrentState: runtime.stepsInCurrentState + 1,
    cumulativeEnergyWh: addWattHours(runtime.cumulativeEnergyWh, stepEnergyWh),
  };

  if (runtime.nonInterruptible && nextElapsed >= runtime.requiredCycleSteps) {
    const done = transitionApplianceState(updated, 'completed', {
      timestamp,
      stepIndex,
      reason: 'cycle_completed',
    });
    if (done.ok) {
      return { next: done.next, stepEnergyWh, completedEvent: done.event };
    }
  }

  return { next: updated, stepEnergyWh, completedEvent: null };
}

/** Converts an appliance transition into an EventJournal-compatible input where applicable. */
export function toSimulationEventInput(
  record: ApplianceTransitionRecord,
): SimulationEventInput | null {
  if (record.toState === 'running' && record.fromState !== 'running') {
    return {
      kind: 'appliance-started',
      timestamp: record.timestamp,
      stepIndex: record.stepIndex,
      source: record.reason === 'manual' ? 'user' : 'scheduler',
      entityId: record.entityId,
      previousState: 'off',
      nextState: 'on',
      payload: {
        reason:
          record.reason === 'manual'
            ? 'manual'
            : record.emergencyOverride
              ? 'safety'
              : record.reason === 'dispatched'
                ? 'optimized'
                : 'scheduled',
      },
    };
  }
  if (record.fromState === 'running' && record.toState !== 'running') {
    return {
      kind: 'appliance-stopped',
      timestamp: record.timestamp,
      stepIndex: record.stepIndex,
      source: record.reason === 'manual' ? 'user' : 'scheduler',
      entityId: record.entityId,
      previousState: 'on',
      nextState: 'off',
      payload: {
        reason:
          record.reason === 'manual'
            ? 'manual'
            : record.reason === 'shed' || record.reason === 'fault' || record.emergencyOverride
              ? 'safety'
              : record.reason === 'deferred'
                ? 'optimized'
                : 'scheduled',
      },
    };
  }
  return null;
}

/** Implements the stable `ApplianceModel` component port (02.4 / 05.3). */
export function createHouseholdApplianceModel(): ApplianceModel {
  return {
    demand(input: ApplianceInput): ApplianceOutput {
      const dutyFactor =
        input.appliance.profile === 'duty_cycle' ? (input.appliance.duty_cycle ?? 1) : 1;
      const loadPower = input.enabled
        ? watts(input.appliance.rated_power_w * dutyFactor)
        : watts(0);
      return {
        loadPower,
        loadEnergy: intervalWattHours(loadPower, input.step.durationMinutes),
      };
    },
  };
}
