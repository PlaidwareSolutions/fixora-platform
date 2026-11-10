import { readFileSync } from 'node:fs';

import { isPolicyDefinition } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import {
  DELETION_VETO_WINDOW_POLICY_NAME,
  contextSchema,
  deletionVetoWindowPolicy,
} from './deletion-veto-window.js';

/**
 * FIX-DIAG-008 (ADR-0017): the structure of the deletion veto window policy. The length is a
 * version parameter (the founder's initial 24 hours is activated by the owner); this module holds
 * no length, and a value below one whole hour is refused.
 */
describe('the deletion veto window policy definition', () => {
  const evaluate = (hours: number) =>
    deletionVetoWindowPolicy.evaluate(
      { subjectKind: 'deletion-intent' },
      { vetoWindowHours: hours },
    );

  test('is declared with definePolicy under its name with one integer parameter', () => {
    expect(isPolicyDefinition(deletionVetoWindowPolicy)).toBe(true);
    expect(deletionVetoWindowPolicy.name).toBe(DELETION_VETO_WINDOW_POLICY_NAME);
    expect(deletionVetoWindowPolicy.parameters).toEqual({ vetoWindowHours: 'integer' });
    expect(() =>
      createDeclaredPolicies([{ definition: deletionVetoWindowPolicy, contextSchema }]),
    ).not.toThrow();
  });

  test('a positive whole number of hours is published; zero and below are denied', () => {
    expect(evaluate(1)).toEqual({ outcome: 'allow', reasons: ['VETO_WINDOW_PUBLISHED'] });
    expect(evaluate(0)).toEqual({ outcome: 'deny', reasons: ['VETO_WINDOW_INVALID'] });
    expect(evaluate(-3)).toEqual({ outcome: 'deny', reasons: ['VETO_WINDOW_INVALID'] });
  });

  test('the module holds no window length: no digit appears outside the one-hour floor and comments', () => {
    const code = readFileSync(new URL('./deletion-veto-window.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const numbers = [...code.matchAll(/\b\d+\b/g)].map((match) => match[0]);
    expect(numbers).toEqual(['1']);
  });
});
