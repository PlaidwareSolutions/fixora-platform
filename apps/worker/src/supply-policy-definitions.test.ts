import { GATED_STEPS, STEP_POLICY_NAMES } from '@fixora/domain-marketplace-supply/application';
import { describe, expect, test } from 'vitest';

import { SUPPLY_POLICY_DEFINITIONS } from './supply-policy-definitions.js';

describe('the Supply policy definitions this deployable declares (FIX-VS-003 Part 2b)', () => {
  test('exactly the policy of each gated onboarding step, each with its context schema', () => {
    const definitions = SUPPLY_POLICY_DEFINITIONS.map(
      (entry) => entry.definition as { readonly name: string; readonly owner: string },
    );
    expect(definitions.map((definition) => definition.name).sort()).toEqual(
      GATED_STEPS.map((step) => STEP_POLICY_NAMES[step]).sort(),
    );
    expect(new Set(definitions.map((definition) => definition.owner))).toEqual(
      new Set(['marketplace-supply']),
    );
    for (const entry of SUPPLY_POLICY_DEFINITIONS) {
      expect(entry.contextSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });
});
