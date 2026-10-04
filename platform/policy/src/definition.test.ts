import { describe, expect, test } from 'vitest';

import {
  MAX_POLICY_NAME_LENGTH,
  type PolicyDefinitionInput,
  definePolicy,
  isPolicyDefinition,
} from './definition.js';

const valid: PolicyDefinitionInput = {
  name: 'fixture.sample-limit',
  owner: 'FIX-PLAT-006',
  description: 'Test-only sample policy.',
  parameters: { limit: 'integer', allowed: 'string-list' },
  reasons: ['WITHIN_LIMIT', 'ABOVE_LIMIT'],
  evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
};

describe('definePolicy', () => {
  test('returns a frozen copy; parameters and reasons are frozen copies too', () => {
    const parameters = { limit: 'integer' as const };
    const reasons = ['WITHIN_LIMIT'];
    const definition = definePolicy({ ...valid, parameters, reasons });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.parameters)).toBe(true);
    expect(Object.isFrozen(definition.reasons)).toBe(true);
    expect(definition.parameters).not.toBe(parameters);
    expect(definition.reasons).not.toBe(reasons);
    expect(isPolicyDefinition(definition)).toBe(true);
  });

  test('accepts every parameter kind and a policy with no parameters', () => {
    const definition = definePolicy({
      ...valid,
      parameters: { a: 'number', b: 'integer', c: 'boolean', d: 'string', e: 'string-list' },
    });
    expect(Object.keys(definition.parameters)).toHaveLength(5);
    expect(definePolicy({ ...valid, parameters: {} }).parameters).toEqual({});
  });

  test('refuses every malformed declaration with a TypeError naming the rule', () => {
    const cases: [unknown, string][] = [
      [undefined, 'input must be an object'],
      [{ ...valid, name: 'single' }, 'name must be'],
      [{ ...valid, name: 'Fixture.Sample' }, 'name must be'],
      [{ ...valid, name: `a.${'b'.repeat(MAX_POLICY_NAME_LENGTH)}` }, 'name must be'],
      [{ ...valid, owner: '' }, 'owner must be'],
      [{ ...valid, description: ' ' }, 'description must be'],
      [{ ...valid, parameters: null }, 'parameters must be an object'],
      [{ ...valid, parameters: { limit: 'decimal' } }, 'parameter "limit"'],
      [{ ...valid, parameters: { Limit: 'integer' } }, 'parameter "Limit"'],
      [{ ...valid, reasons: [] }, 'reasons must be'],
      [{ ...valid, reasons: ['within_limit'] }, 'reasons must be'],
      [{ ...valid, reasons: ['A', 'A'] }, 'reasons must be'],
      [{ ...valid, evaluate: 'not a function' }, 'evaluate must be a function'],
    ];
    for (const [input, message] of cases) {
      expect(() => definePolicy(input as PolicyDefinitionInput)).toThrow(TypeError);
      expect(() => definePolicy(input as PolicyDefinitionInput)).toThrow(message);
    }
  });

  test('isPolicyDefinition refuses look-alikes', () => {
    const definition = definePolicy(valid);
    for (const value of [{ ...definition }, valid, 'fixture.sample-limit', null, undefined]) {
      expect(isPolicyDefinition(value)).toBe(false);
    }
  });
});
