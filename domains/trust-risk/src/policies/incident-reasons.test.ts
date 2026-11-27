import { readFileSync } from 'node:fs';

import { isPolicyDefinition } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import {
  INCIDENT_REASONS_POLICY_NAME,
  contextSchema,
  incidentReasonsPolicy,
} from './incident-reasons.js';

/**
 * FIX-RISK-007 decision D-2 (OD-W5-14): the structure of the incident reason list policy. It holds
 * no reason code: the list is the founder and counsel's, a version's value only. The logic refuses
 * an empty list and an entry that is not an upper-case token.
 */

describe('FIX-RISK-007 the incident reason list policy definition', () => {
  const evaluate = (codes: readonly string[]) =>
    incidentReasonsPolicy.evaluate({ subjectKind: 'incident' }, { reasonCodes: codes });

  test('is declared with definePolicy under its name, with exactly one list parameter', () => {
    expect(isPolicyDefinition(incidentReasonsPolicy)).toBe(true);
    expect(incidentReasonsPolicy.name).toBe(INCIDENT_REASONS_POLICY_NAME);
    expect(incidentReasonsPolicy.parameters).toEqual({ reasonCodes: 'string-list' });
    expect(() =>
      createDeclaredPolicies([{ definition: incidentReasonsPolicy, contextSchema }]),
    ).not.toThrow();
  });

  test('a non-empty list of tokens is published; an empty list is denied', () => {
    expect(evaluate(['TEST_REASON_A'])).toEqual({
      outcome: 'allow',
      reasons: ['REASON_LIST_PUBLISHED'],
    });
    expect(evaluate([])).toEqual({ outcome: 'deny', reasons: ['REASON_LIST_EMPTY'] });
  });

  test('an entry that is not an upper-case token is denied as invalid', () => {
    const invalid = { outcome: 'deny', reasons: ['REASON_LIST_INVALID'] };
    expect(evaluate(['A', ' '])).toEqual(invalid);
    expect(evaluate(['lower_case'])).toEqual(invalid);
    expect(evaluate(['1ABC'])).toEqual(invalid);
    expect(evaluate(['A B'])).toEqual(invalid);
    expect(evaluate(['A'.repeat(65)])).toEqual(invalid);
    expect(evaluate(['A'.repeat(64), 'B_2'])).toMatchObject({ outcome: 'allow' });
  });

  test('the source holds no value: no single-quoted string literal beyond the structure', () => {
    const source = readFileSync(new URL('./incident-reasons.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = [...code.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]);
    expect(new Set(literals)).toEqual(
      new Set([
        '@fixora/platform-policy',
        'object',
        'subjectKind',
        'string',
        'incident',
        'trust-risk.incident-reasons',
        'trust-risk',
        'The closed list of reason codes a staff member may open an incident with, as the founder and counsel approve it. An empty list or an entry that is not an upper-case token is refused.',
        'string-list',
        'REASON_LIST_PUBLISHED',
        'REASON_LIST_EMPTY',
        'REASON_LIST_INVALID',
        'deny',
        'allow',
      ]),
    );
  });
});
