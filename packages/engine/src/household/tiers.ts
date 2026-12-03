/**
 * Phase 05.4 priority tier classification (FR-LOD-05, CON-15).
 * Maps declared appliance priorities into software shedding tiers and the
 * 3-tier ESP32 Wokwi low-voltage HIL indicators without inference or ML.
 */
import type { Appliance, Priority } from '../config/scenario.ts';

export type ApplianceHilTier = 1 | 2 | 3;

export type ApplianceTierLabel = 'critical' | 'flexible' | 'discretionary';

export interface ApplianceTierClassification {
  readonly applianceId: string;
  readonly priority: Priority;
  readonly hilTier: ApplianceHilTier;
  readonly tierLabel: ApplianceTierLabel;
  readonly protectByDefault: boolean;
}

export interface ApplianceTierProjection {
  readonly tier1CriticalActive: boolean;
  readonly tier2FlexibleActive: boolean;
  readonly tier3DiscretionaryActive: boolean;
  readonly protectedCriticalIds: readonly string[];
  readonly activeIdsByTier: {
    readonly tier1: readonly string[];
    readonly tier2: readonly string[];
    readonly tier3: readonly string[];
  };
}

export const DEFAULT_PRIORITY_SHED_ORDER: readonly Priority[] = [
  'discretionary',
  'flexible',
  'important',
  'critical',
];

const PRIORITY_TO_HIL_TIER: Record<Priority, ApplianceHilTier> = {
  critical: 1,
  important: 2,
  flexible: 2,
  discretionary: 3,
};

const TIER_TO_LABEL: Record<ApplianceHilTier, ApplianceTierLabel> = {
  1: 'critical',
  2: 'flexible',
  3: 'discretionary',
};

/** Maps a scenario-declared Priority strictly to a deterministic HIL tier. */
export function hilTierForPriority(priority: Priority): ApplianceHilTier {
  if (
    priority !== 'critical' &&
    priority !== 'important' &&
    priority !== 'flexible' &&
    priority !== 'discretionary'
  ) {
    throw new RangeError(`invalid appliance priority: ${String(priority)}`);
  }
  return PRIORITY_TO_HIL_TIER[priority];
}

export function classifyApplianceTier(appliance: Appliance): ApplianceTierClassification {
  const hilTier = hilTierForPriority(appliance.priority);
  return {
    applianceId: appliance.id,
    priority: appliance.priority,
    hilTier,
    tierLabel: TIER_TO_LABEL[hilTier],
    protectByDefault: hilTier === 1,
  };
}

/**
 * Resolves the active priority shedding order while asserting Tier 1 critical
 * protection unless emergencyOverride is explicitly requested.
 */
export function resolveShedOrder(
  configuredOrder: readonly Priority[] = DEFAULT_PRIORITY_SHED_ORDER,
  emergencyOverride = false,
): readonly Priority[] {
  const seen = new Set<Priority>();
  const ordered: Priority[] = [];
  for (const p of configuredOrder) {
    hilTierForPriority(p);
    if (!seen.has(p)) {
      seen.add(p);
      ordered.push(p);
    }
  }
  for (const p of DEFAULT_PRIORITY_SHED_ORDER) {
    if (!seen.has(p)) ordered.push(p);
  }
  return emergencyOverride ? ordered : ordered.filter((p) => p !== 'critical');
}

/** Projects active appliance IDs into the 3 software/ESP32 HIL LED tiers. */
export function projectApplianceTierIndicators(
  appliances: readonly Appliance[],
  activeIds: ReadonlySet<string>,
): ApplianceTierProjection {
  const tier1: string[] = [];
  const tier2: string[] = [];
  const tier3: string[] = [];
  const protectedCriticalIds: string[] = [];

  for (const appliance of appliances) {
    const tier = hilTierForPriority(appliance.priority);
    if (tier === 1) protectedCriticalIds.push(appliance.id);
    if (!activeIds.has(appliance.id)) continue;
    if (tier === 1) tier1.push(appliance.id);
    else if (tier === 2) tier2.push(appliance.id);
    else tier3.push(appliance.id);
  }

  return {
    tier1CriticalActive: tier1.length > 0,
    tier2FlexibleActive: tier2.length > 0,
    tier3DiscretionaryActive: tier3.length > 0,
    protectedCriticalIds,
    activeIdsByTier: { tier1, tier2, tier3 },
  };
}
