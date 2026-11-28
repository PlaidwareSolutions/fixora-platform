import { readFileSync } from 'node:fs';

import { isPolicyDefinition } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import {
  COMPLAINT_CATEGORIES_POLICY_NAME,
  contextSchema,
  complaintCategoriesPolicy,
} from './complaint-categories.js';

/**
 * FIX-RISK-008 decision D-3 (OD-W6-15): the structure of the complaint category list policy. It holds
 * no category code: the list is the founder and counsel's, a version's value only. The logic refuses
 * an empty list and an entry that is not an upper-case token.
 */

describe('FIX-RISK-008 the complaint category list policy definition', () => {
  const evaluate = (codes: readonly string[]) =>
    complaintCategoriesPolicy.evaluate({ subjectKind: 'complaint' }, { categoryCodes: codes });

  test('is declared with definePolicy under its name, with exactly one list parameter', () => {
    expect(isPolicyDefinition(complaintCategoriesPolicy)).toBe(true);
    expect(complaintCategoriesPolicy.name).toBe(COMPLAINT_CATEGORIES_POLICY_NAME);
    expect(complaintCategoriesPolicy.parameters).toEqual({ categoryCodes: 'string-list' });
    expect(() =>
      createDeclaredPolicies([{ definition: complaintCategoriesPolicy, contextSchema }]),
    ).not.toThrow();
  });

  test('a non-empty list of tokens is published; an empty list is denied', () => {
    expect(evaluate(['TEST_CATEGORY_A'])).toEqual({
      outcome: 'allow',
      reasons: ['CATEGORY_LIST_PUBLISHED'],
    });
    expect(evaluate([])).toEqual({ outcome: 'deny', reasons: ['CATEGORY_LIST_EMPTY'] });
  });

  test('an entry that is not an upper-case token is denied as invalid', () => {
    const invalid = { outcome: 'deny', reasons: ['CATEGORY_LIST_INVALID'] };
    expect(evaluate(['A', ' '])).toEqual(invalid);
    expect(evaluate(['lower_case'])).toEqual(invalid);
    expect(evaluate(['1ABC'])).toEqual(invalid);
    expect(evaluate(['A B'])).toEqual(invalid);
    expect(evaluate(['A'.repeat(65)])).toEqual(invalid);
    expect(evaluate(['A'.repeat(64), 'B_2'])).toMatchObject({ outcome: 'allow' });
  });

  test('the source holds no value: no single-quoted string literal beyond the structure', () => {
    const source = readFileSync(new URL('./complaint-categories.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = [...code.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]);
    expect(new Set(literals)).toEqual(
      new Set([
        '@fixora/platform-policy',
        'object',
        'subjectKind',
        'string',
        'complaint',
        'trust-risk.complaint-categories',
        'trust-risk',
        'The closed list of category codes a staff member may open a complaint with, as the founder and counsel approve it. An empty list or an entry that is not an upper-case token is refused.',
        'string-list',
        'CATEGORY_LIST_PUBLISHED',
        'CATEGORY_LIST_EMPTY',
        'CATEGORY_LIST_INVALID',
        'deny',
        'allow',
      ]),
    );
  });
});
