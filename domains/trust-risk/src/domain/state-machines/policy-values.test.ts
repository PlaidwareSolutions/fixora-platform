import { readVersion } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { PolicyConditions } from '../aggregates/policy-version.js';
import type { PolicyScope } from '../value-objects/policy-scope.js';
import {
  EXACT_VALUES,
  OTHER_POLICY,
  PLACEHOLDER_VALUES,
  SAMPLE,
  appError,
  versionIn,
  without,
} from './lifecycle-fixtures.test-support.js';
import { type DeclaredPolicy, POLICY_VALUES_FAULTS, validateValues } from './policy-values.js';

const draft = (conditions: PolicyConditions) => versionIn('DRAFT', { conditions });

function refusal(conditions: PolicyConditions, definition: DeclaredPolicy = SAMPLE) {
  const error = appError(() => validateValues(draft(conditions), definition));
  expect(error.code).toBe('POLICY_VERSION_VALUES_INVALID');
  expect(error.status).toBe(422);
  return error;
}

describe('AC-03 (PE-15): values are validated against the code definition', () => {
  test('the fault set is closed', () => {
    expect(POLICY_VALUES_FAULTS).toEqual([
      'missing-parameter',
      'extra-parameter',
      'wrong-kind',
      'other-policy',
      'value-not-allowed',
    ]);
  });

  test('an exact version passes with no placeholder, as readVersion resolves it', () => {
    const placeholders = validateValues(draft(EXACT_VALUES), SAMPLE);
    expect(placeholders).toEqual([]);
    expect(Object.isFrozen(placeholders)).toBe(true);
    expect(
      readVersion({ policy: SAMPLE.name, version: 'v1', values: EXACT_VALUES }, SAMPLE).kind,
    ).toBe('resolved');
  });

  test('a version with two placeholders passes and lists both in declaration order, as readVersion does', () => {
    const placeholders = validateValues(draft(PLACEHOLDER_VALUES), SAMPLE);
    expect(placeholders).toEqual([
      { parameter: 'limit', decision: 'FD-09' },
      { parameter: 'tags', decision: 'FD-14' },
    ]);
    const reading = readVersion(
      { policy: SAMPLE.name, version: 'v1', values: PLACEHOLDER_VALUES },
      SAMPLE,
    );
    expect(reading).toEqual({ kind: 'unresolved', version: 'v1', decisions: ['FD-09', 'FD-14'] });
    expect(placeholders.map(({ decision }) => decision)).toEqual(
      reading.kind === 'unresolved' ? reading.decisions : [],
    );
  });

  test('missing parameters are named by their declared names, in declaration order', () => {
    const rest = without(EXACT_VALUES, 'limit', 'tags');
    expect(refusal(rest).details).toEqual({
      reason: 'missing-parameter',
      parameters: ['limit', 'tags'],
    });
  });

  test('an extra parameter is reported only as a count, its name never echoed', () => {
    const error = refusal({ ...EXACT_VALUES, secretThreshold: 9, anotherOne: 'x' });
    expect(error.details).toEqual({ reason: 'extra-parameter', extraCount: 2 });
    const serialised = JSON.stringify(error);
    expect(serialised).not.toContain('secretThreshold');
    expect(serialised).not.toContain('anotherOne');
  });

  test('missing is reported before extra', () => {
    const rest = without(EXACT_VALUES, 'limit');
    expect(refusal({ ...rest, undeclared: 1 }).details).toEqual({
      reason: 'missing-parameter',
      parameters: ['limit'],
    });
  });

  const wrongKinds: readonly (readonly [string, string, PolicyConditions[string]])[] = [
    ['number', 'limit', 'two and a half'],
    ['integer', 'count', 1.5],
    ['boolean', 'enabled', 'true'],
    ['string', 'label', Object.freeze(['standard'])],
    ['string-list', 'tags', 'a,b'],
  ];

  test.each(wrongKinds)(
    'a wrongly typed %s parameter is wrong-kind, named, its value not echoed',
    (_kind, name, value) => {
      const error = refusal({ ...EXACT_VALUES, [name]: value });
      expect(error.details).toEqual({ reason: 'wrong-kind', parameters: [name] });
      if (typeof value === 'string') expect(JSON.stringify(error)).not.toContain(value);
    },
  );

  test('every wrongly typed parameter is named, and a placeholder beside them still passes its kind', () => {
    const error = refusal({ ...PLACEHOLDER_VALUES, count: 1.5, enabled: 0 });
    expect(error.details).toEqual({ reason: 'wrong-kind', parameters: ['count', 'enabled'] });
  });

  test("another policy's definition is other-policy", () => {
    expect(refusal(EXACT_VALUES, OTHER_POLICY).details).toEqual({ reason: 'other-policy' });
  });

  test('the stored scope is re-checked with PolicyScope.create (POLICY_SCOPE_INVALID)', () => {
    const malformed = versionIn('DRAFT', {
      scope: { geography: { state: 'US-TX' } } as unknown as PolicyScope,
    });
    const error = appError(() => validateValues(malformed, SAMPLE));
    expect(error.code).toBe('POLICY_SCOPE_INVALID');
    expect(error.details).toEqual({ reason: 'missing-ancestor' });
  });

  test('a definition that definePolicy did not produce is a TypeError', () => {
    expect(() => validateValues(draft(EXACT_VALUES), { ...SAMPLE })).toThrow(TypeError);
  });
});
