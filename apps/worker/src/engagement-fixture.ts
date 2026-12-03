import type { PromotionalContactPolicyPort } from '@fixora/domain-engagement/application';

import { FIXTURE_NAMES } from './fixture-config.js';

/** The Engagement side of the fixture composition (FIX-PLAT-011; see `fixture-config.ts`). */
/** The Engagement side: a promotional contact policy that permits, under the fixture name. */
export function createEngagementPromotionalFixture(
  clock: () => Date = () => new Date(),
): PromotionalContactPolicyPort {
  return Object.freeze({
    evaluate: () =>
      Promise.resolve({
        policyName: FIXTURE_NAMES.frequency,
        policyVersion: 1,
        decision: 'PERMIT',
        reasonCodes: [],
        evaluatedAt: clock(),
      }),
  });
}
