import { describe, expect, test } from 'vitest';

import {
  type FlagDefinition,
  MAX_FLAG_KEY_LENGTH,
  defineFlag,
  isFlagDefinition,
} from './definition.js';

const valid = { key: 'FIXTURE_NEW_FLOW', owner: 'FIX-PLAT-007', description: 'Test-only flag.' };

describe('defineFlag', () => {
  test('returns a frozen copy with the three fields only', () => {
    const definition = defineFlag(valid);
    expect(definition).toEqual(valid);
    expect(Object.isFrozen(definition)).toBe(true);
    expect(isFlagDefinition(definition)).toBe(true);
  });

  test('refuses malformed declarations and any default value', () => {
    const cases: [unknown, string][] = [
      [undefined, 'input must be an object'],
      [{ ...valid, key: 'fixture_new_flow' }, 'key must be'],
      [{ ...valid, key: 'FIXTURE__FLOW' }, 'key must be'],
      [{ ...valid, key: `A${'B'.repeat(MAX_FLAG_KEY_LENGTH)}` }, 'key must be'],
      [{ ...valid, owner: '' }, 'owner must be'],
      [{ ...valid, description: ' ' }, 'description must be'],
      [{ ...valid, default: true }, 'carries no default'],
      [{ ...valid, defaultValue: false }, 'carries no default'],
      [{ ...valid, enabled: true }, 'carries no default'],
    ];
    for (const [input, message] of cases) {
      expect(() => defineFlag(input as FlagDefinition)).toThrow(TypeError);
      expect(() => defineFlag(input as FlagDefinition)).toThrow(message);
    }
  });

  test('isFlagDefinition refuses look-alikes', () => {
    const definition = defineFlag(valid);
    for (const value of [{ ...definition }, valid, valid.key, null]) {
      expect(isFlagDefinition(value)).toBe(false);
    }
  });
});
