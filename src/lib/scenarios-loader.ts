/** Validated scenario bundle for static server components (zero runtime schema bypass). */
import type { Scenario } from '@dar-chams/engine';
import { scenarioValidator } from '@/lib/config/validator';

import dustDoc from '../../scenarios/tunis-dust-v1.json' with { type: 'json' };
import offgridDoc from '../../scenarios/tunis-offgrid-v1.json' with { type: 'json' };
import trackingDoc from '../../scenarios/tunis-tracking-v1.json' with { type: 'json' };
import typicalDoc from '../../scenarios/tunis-typical-v1.json' with { type: 'json' };

function requireValid(doc: unknown, label: string): Scenario {
  const checked = scenarioValidator.check(doc);
  if (!checked.ok) {
    throw new Error(`Committed scenario "${label}" failed validation at build time.`);
  }
  return checked.scenario;
}

export const VALIDATED_SCENARIOS: readonly Scenario[] = [
  requireValid(typicalDoc, 'tunis-typical-v1'),
  requireValid(dustDoc, 'tunis-dust-v1'),
  requireValid(trackingDoc, 'tunis-tracking-v1'),
  requireValid(offgridDoc, 'tunis-offgrid-v1'),
];
