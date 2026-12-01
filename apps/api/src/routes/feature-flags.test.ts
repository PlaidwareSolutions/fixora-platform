import { describe, expect, test } from 'vitest';

import { featureFlagRoutes } from './feature-flags.js';

/**
 * FIX-PLAT-010 (plan D-10; review item 2): the permission each feature flag route requires, the
 * resource it is checked on and its staff rules, pinned per operation so a swapped key fails here.
 */

const refused = () => Promise.reject(new Error('not called'));
const routes = featureFlagRoutes({
  listFeatureFlags: refused,
  commands: {
    proposeFlagRollout: refused,
    approveFlagRollout: refused,
    declineFlagRollout: refused,
  },
});

describe('FIX-PLAT-010 the feature flag route table', () => {
  test('each route requires exactly its own permission (D-10)', () => {
    expect(
      routes.map((route) => [
        route.method,
        route.operationId,
        route.access?.permission.key,
        route.access?.recentAuthentication === true,
      ]),
    ).toEqual([
      ['GET', 'listFeatureFlags', 'feature-flag.read', false],
      ['POST', 'proposeFeatureFlagRollout', 'feature-flag.propose', true],
      ['POST', 'approveFeatureFlagRollout', 'feature-flag.decide', true],
      ['POST', 'declineFeatureFlagRollout', 'feature-flag.decide', false],
    ]);
  });

  test('every route carries the staff session rules (two factor kinds, the staff session age)', () => {
    for (const route of routes) {
      expect(route.access, route.operationId).toMatchObject({
        requiredFactors: 'multi',
        sessionAge: 'staff',
      });
    }
  });
});
