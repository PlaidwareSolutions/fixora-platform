import { describe, expect, test } from 'vitest';

import { holdsTestValue, relaxesProductionRules } from './deployment-environment.js';

describe('relaxesProductionRules (founder round 25, R25-1)', () => {
  test.each(['development', 'staging'])('%s relaxes the Production rules', (environment) => {
    expect(relaxesProductionRules(environment)).toBe(true);
  });

  test.each([
    ['production', 'production'],
    ['unset', undefined],
    ['null', null],
    ['empty', ''],
    ['another letter case', 'Development'],
    ['another letter case', 'STAGING'],
    ['padded', ' staging'],
    ['an abbreviation', 'dev'],
    ['an unknown name', 'local'],
    ['a number', 1],
    ['an object', { environment: 'development' }],
  ])('%s behaves as Production (fail closed)', (_name, environment) => {
    expect(relaxesProductionRules(environment)).toBe(false);
  });
});

describe('holdsTestValue', () => {
  test('a list entry or a plain string beginning TEST_ is a test value', () => {
    expect(holdsTestValue({ outcomeCodes: ['REAL_A', 'TEST_B'] })).toBe(true);
    expect(holdsTestValue({ label: 'TEST_ONLY' })).toBe(true);
  });

  test.each([' TEST_X', '\tTEST_X', 'test_x', 'Test_X', '  test_lower'])(
    'leading white space and letter case do not hide a test value (%j)',
    (value) => {
      expect(holdsTestValue({ outcomeCodes: ['REAL_A', value] })).toBe(true);
      expect(holdsTestValue({ label: value })).toBe(true);
    },
  );

  test('a version that marks itself a placeholder is one, and only the exact mark counts (G-SVC-006-1)', () => {
    const minimum = { minimumAmountMinor: 5_000, currency: 'USD' };
    expect(holdsTestValue({ ...minimum, placeholder: true })).toBe(true);
    expect(holdsTestValue({ ...minimum, placeholder: false })).toBe(false);
    expect(holdsTestValue({ ...minimum, other: true })).toBe(false);
  });

  test('a version of a policy with a placeholder mark that waits for a decision is one too (G-SVC-006-1)', () => {
    const waits = { kind: 'unresolved', decision: 'OD-W6-05' };
    const minimum = { minimumAmountMinor: 5_000, currency: 'USD', placeholder: false };
    for (const name of Object.keys(minimum)) {
      expect(holdsTestValue({ ...minimum, [name]: waits }), name).toBe(true);
    }
    // other policies fail closed on an active undecided value and may keep it in force
    expect(holdsTestValue({ vetoWindowHours: waits })).toBe(false);
  });

  test('no test value: other prefixes, inner matches, other kinds and placeholders', () => {
    expect(holdsTestValue({ outcomeCodes: ['REAL_A', 'A_TEST_B', 'TESTX', 'a_test_b'] })).toBe(
      false,
    );
    expect(holdsTestValue({ label: 'TESTING', count: 3, on: true })).toBe(false);
    expect(holdsTestValue({ outcomeCodes: { kind: 'unresolved', decision: 'OD-W6-16' } })).toBe(
      false,
    );
    expect(holdsTestValue({})).toBe(false);
  });
});
