import { readFileSync } from 'node:fs';

import { isPolicyDefinition } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import {
  CLAIM_OUTCOMES_POLICY_NAME,
  contextSchema,
  claimOutcomesPolicy,
} from './claim-outcomes.js';

/**
 * FIX-RISK-009 decision D-3 (OD-W6-16): the structure of the claim outcome list policy. It holds
 * no outcome code: the list is the founder, counsel and the broker's, a version's value only. It refuses
 * an empty list and an entry that is not an upper-case token.
 */

describe('FIX-RISK-009 the claim outcome list policy definition', () => {
  const evaluate = (codes: readonly string[]) =>
    claimOutcomesPolicy.evaluate({ subjectKind: 'claim' }, { outcomeCodes: codes });

  test('is declared with definePolicy under its name, with exactly one list parameter', () => {
    expect(isPolicyDefinition(claimOutcomesPolicy)).toBe(true);
    expect(claimOutcomesPolicy.name).toBe(CLAIM_OUTCOMES_POLICY_NAME);
    expect(claimOutcomesPolicy.parameters).toEqual({ outcomeCodes: 'string-list' });
    expect(() =>
      createDeclaredPolicies([{ definition: claimOutcomesPolicy, contextSchema }]),
    ).not.toThrow();
  });

  test('a non-empty list of tokens is published; an empty list is denied', () => {
    expect(evaluate(['TEST_OUTCOME_A'])).toEqual({
      outcome: 'allow',
      reasons: ['OUTCOME_LIST_PUBLISHED'],
    });
    expect(evaluate([])).toEqual({ outcome: 'deny', reasons: ['OUTCOME_LIST_EMPTY'] });
  });

  test('an entry that is not an upper-case token is denied as invalid', () => {
    const invalid = { outcome: 'deny', reasons: ['OUTCOME_LIST_INVALID'] };
    expect(evaluate(['A', ' '])).toEqual(invalid);
    expect(evaluate(['lower_case'])).toEqual(invalid);
    expect(evaluate(['1ABC'])).toEqual(invalid);
    expect(evaluate(['A B'])).toEqual(invalid);
    expect(evaluate(['A'.repeat(65)])).toEqual(invalid);
    expect(evaluate(['A'.repeat(64), 'B_2'])).toMatchObject({ outcome: 'allow' });
  });

  test('the source holds no value: no single-quoted string literal beyond the structure', () => {
    const source = readFileSync(new URL('./claim-outcomes.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = [...code.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]);
    expect(new Set(literals)).toEqual(
      new Set([
        '@fixora/platform-policy',
        'object',
        'subjectKind',
        'string',
        'claim',
        'trust-risk.claim-outcomes',
        'trust-risk',
        'The closed list of outcome codes a staff member may decide a claim with, as the founder, counsel and the broker approve it. An empty list or an entry that is not an upper-case token is refused.',
        'string-list',
        'OUTCOME_LIST_PUBLISHED',
        'OUTCOME_LIST_EMPTY',
        'OUTCOME_LIST_INVALID',
        'deny',
        'allow',
      ]),
    );
  });
});
