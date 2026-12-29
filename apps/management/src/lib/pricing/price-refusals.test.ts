import { describe, expect, test } from 'vitest';

import { BASE_REFUSAL_COPY } from '../commands/refusals';
import { POLICY_CODES } from '../policies/refusals';
import { priceCopy, placeProblem } from './price-refusals';

/** The codes only a preview or a decision answers: this page asks for neither. */
const NOT_HERE = ['context_invalid', 'policy_unavailable', 'unresolved', 'decision_not_found'];

describe('refusals on the price list (FIX-MGMT-008)', () => {
  test('none speaks of versions, scopes or policies, and each of its own says the next step', () => {
    const own = Object.values(POLICY_CODES)
      .map(({ id }) => id)
      .filter((id) => !NOT_HERE.includes(id));
    for (const id of [...own, 'conflict', 'forbidden'] as const) {
      expect(priceCopy(id).body, id).toContain('Next: ');
    }
    for (const id of [...own, ...(Object.keys(BASE_REFUSAL_COPY) as 'conflict'[])]) {
      const { title, body } = priceCopy(id);
      expect(`${title} ${body}`, id).not.toMatch(/version|scope|policy|\bv\d/i);
    }
    expect(placeProblem('unknown-node')).not.toMatch(/identifier|scope/);
  });
});
