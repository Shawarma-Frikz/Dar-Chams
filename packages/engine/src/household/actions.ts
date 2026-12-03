/**
 * Phase 05.5 user household mutation controls & preset switching (FR-LOD-06, FR-LOD-07).
 * Mutates immutable Household and runtime state cleanly, logs deterministic events,
 * and rejects invalid edits with an explicit violated constraint.
 */
import type { Appliance, Household, Priority, TimeWindow } from '../config/scenario.ts';
import type { SimulationEventInput } from '../simulation/events.ts';
import type { Instant } from '../time/instant.ts';
import { createHouseholdPreset, parseClockMinutes, type HouseholdPresetName } from './catalogue.ts';
import {
  transitionApplianceState,
  type ApplianceRuntimeState,
  type ApplianceTransitionRecord,
} from './state-machine.ts';

export type UserHouseholdAction =
  | {
      readonly kind: 'toggle_device';
      readonly applianceId: string;
      readonly enabled: boolean;
      readonly timestamp: Instant;
      readonly stepIndex: number;
      readonly emergencyOverride?: boolean;
    }
  | {
      readonly kind: 'edit_schedule';
      readonly applianceId: string;
      readonly window: TimeWindow;
      readonly timestamp: Instant;
      readonly stepIndex: number;
    }
  | {
      readonly kind: 'set_priority';
      readonly applianceId: string;
      readonly priority: Priority;
      readonly timestamp: Instant;
      readonly stepIndex: number;
    }
  | {
      readonly kind: 'apply_preset';
      readonly preset: HouseholdPresetName;
      readonly timestamp: Instant;
      readonly stepIndex: number;
    };

export type UserActionOutcome =
  | {
      readonly ok: true;
      readonly household: Household;
      readonly runtimeStates?: readonly ApplianceRuntimeState[];
      readonly event: SimulationEventInput;
      readonly transition?: ApplianceTransitionRecord;
    }
  | {
      readonly ok: false;
      readonly household: Household;
      readonly violatedConstraint: string;
      readonly reason: string;
    };

const VALID_PRIORITIES: readonly Priority[] = [
  'critical',
  'important',
  'flexible',
  'discretionary',
];
const VALID_PRESETS: readonly HouseholdPresetName[] = [
  'economical',
  'typical',
  'high-consumption',
  'high-flexibility',
];

export function applyUserHouseholdAction(
  household: Household,
  action: UserHouseholdAction,
  runtimeStates: readonly ApplianceRuntimeState[] = [],
): UserActionOutcome {
  if (action.kind === 'apply_preset') {
    if (!VALID_PRESETS.includes(action.preset)) {
      return {
        ok: false,
        household,
        violatedConstraint: 'INVALID_HOUSEHOLD_PRESET',
        reason: `Unknown preset "${String(action.preset)}".`,
      };
    }
    const nextHousehold = createHouseholdPreset(action.preset);
    return {
      ok: true,
      household: nextHousehold,
      event: {
        kind: 'optimization-action',
        timestamp: action.timestamp,
        stepIndex: action.stepIndex,
        source: 'user',
        entityId: `household:${nextHousehold.preset}`,
        previousState: 'proposed',
        nextState: 'scheduled',
        payload: {
          action: 'reschedule',
          targetEntityId: `household:${nextHousehold.preset}`,
          rationale: `User switched household preset to ${nextHousehold.preset}.`,
        },
      },
    };
  }

  const targetIndex = household.appliances.findIndex((a) => a.id === action.applianceId);
  if (targetIndex === -1) {
    return {
      ok: false,
      household,
      violatedConstraint: 'UNKNOWN_APPLIANCE_ID',
      reason: `Appliance "${action.applianceId}" does not exist in household.`,
    };
  }
  const target: Appliance = household.appliances[targetIndex]!;

  if (action.kind === 'toggle_device') {
    if (!target.controllable && !action.enabled && !action.emergencyOverride) {
      return {
        ok: false,
        household,
        violatedConstraint: 'NON_CONTROLLABLE_CRITICAL_LOAD',
        reason: `Appliance "${target.id}" is non-controllable and cannot be toggled off manually without emergencyOverride.`,
      };
    }

    const toggleEvent: SimulationEventInput = action.enabled
      ? {
          kind: 'appliance-started',
          timestamp: action.timestamp,
          stepIndex: action.stepIndex,
          source: 'user',
          entityId: `appliance:${target.id}`,
          previousState: 'off',
          nextState: 'on',
          payload: { reason: 'manual' },
        }
      : {
          kind: 'appliance-stopped',
          timestamp: action.timestamp,
          stepIndex: action.stepIndex,
          source: 'user',
          entityId: `appliance:${target.id}`,
          previousState: 'on',
          nextState: 'off',
          payload: { reason: 'manual' },
        };

    const existing = runtimeStates.find((r) => r.applianceId === target.id);
    if (existing) {
      const nextState = action.enabled ? 'running' : 'off';
      if (existing.state !== nextState) {
        const tr = transitionApplianceState(existing, nextState, {
          timestamp: action.timestamp,
          stepIndex: action.stepIndex,
          reason: 'manual',
          emergencyOverride: action.emergencyOverride,
        });
        if (!tr.ok) {
          return {
            ok: false,
            household,
            violatedConstraint: tr.violatedConstraint,
            reason: tr.reason,
          };
        }
        const nextRuntime = runtimeStates.map((r) => (r.applianceId === target.id ? tr.next : r));
        return {
          ok: true,
          household,
          runtimeStates: nextRuntime,
          transition: tr.event,
          event: toggleEvent,
        };
      }
    }

    return {
      ok: true,
      household,
      event: toggleEvent,
    };
  }

  if (action.kind === 'edit_schedule') {
    if (!target.controllable) {
      return {
        ok: false,
        household,
        violatedConstraint: 'NON_CONTROLLABLE_APPLIANCE',
        reason: `Appliance "${target.id}" is non-controllable and cannot have its schedule window rewritten.`,
      };
    }
    try {
      const startMinute = parseClockMinutes(action.window.start);
      const endMinute = parseClockMinutes(action.window.end);
      if (target.flexibility) {
        const windowMinutes =
          startMinute === endMinute
            ? 1440
            : endMinute > startMinute
              ? endMinute - startMinute
              : 1440 - startMinute + endMinute;
        if (target.flexibility.duration_minutes > windowMinutes) {
          return {
            ok: false,
            household,
            violatedConstraint: 'FLEXIBLE_WINDOW_TOO_SHORT',
            reason: `Updated window is ${windowMinutes} minutes, shorter than ${target.flexibility.duration_minutes}-minute appliance cycle.`,
          };
        }
      }
    } catch (error) {
      return {
        ok: false,
        household,
        violatedConstraint: 'INVALID_TIME_WINDOW',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    const updatedAppliance: Appliance =
      target.profile === 'flexible_window' && target.flexibility
        ? {
            ...target,
            flexibility: {
              ...target.flexibility,
              earliest: action.window.start,
              latest: action.window.end,
            },
          }
        : {
            ...target,
            profile: 'schedule',
            schedule: { start: action.window.start, end: action.window.end },
          };
    const nextHousehold: Household = {
      ...household,
      appliances: household.appliances.map((a, idx) =>
        idx === targetIndex ? updatedAppliance : a,
      ),
    };
    return {
      ok: true,
      household: nextHousehold,
      event: {
        kind: 'optimization-action',
        timestamp: action.timestamp,
        stepIndex: action.stepIndex,
        source: 'user',
        entityId: `appliance:${target.id}`,
        previousState: 'proposed',
        nextState: 'scheduled',
        payload: {
          action: 'reschedule',
          targetEntityId: `appliance:${target.id}`,
          rationale: `User updated window to ${action.window.start}–${action.window.end}.`,
        },
      },
    };
  }

  if (!VALID_PRIORITIES.includes(action.priority)) {
    return {
      ok: false,
      household,
      violatedConstraint: 'INVALID_PRIORITY',
      reason: `Priority "${String(action.priority)}" must be one of critical, important, flexible, discretionary.`,
    };
  }

  const nextHousehold: Household = {
    ...household,
    appliances: household.appliances.map((a, idx) =>
      idx === targetIndex ? { ...a, priority: action.priority } : a,
    ),
  };

  return {
    ok: true,
    household: nextHousehold,
    event: {
      kind: 'optimization-action',
      timestamp: action.timestamp,
      stepIndex: action.stepIndex,
      source: 'user',
      entityId: `appliance:${target.id}`,
      previousState: 'proposed',
      nextState: 'scheduled',
      payload: {
        action: 'reschedule',
        targetEntityId: `appliance:${target.id}`,
        rationale: `User set priority of ${target.id} to ${action.priority}.`,
      },
    },
  };
}
