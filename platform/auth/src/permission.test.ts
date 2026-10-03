import { describe, expect, test } from 'vitest';

import {
  MAX_PERMISSION_KEY_LENGTH,
  type PermissionDefinition,
  definePermission,
  isPermissionDefinition,
} from './permission.js';

/** Fixture permission; no business permission is declared by this package. */
const valid = {
  key: 'fixture.widget.update',
  owner: 'FIX-PLAT-005',
  description: 'Update a fixture widget.',
};

describe('definePermission', () => {
  test('returns a frozen copy carrying the three fields only', () => {
    const input = { ...valid, extra: 'ignored' };
    const definition = definePermission(input);
    expect(definition).toEqual(valid);
    expect(definition).not.toBe(input);
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.keys(definition).sort()).toEqual(['description', 'key', 'owner']);
  });

  test('accepts two or more lowercase dotted segments up to the bound', () => {
    for (const key of [
      'a.b',
      'fixture.widget-part.update',
      'x1.y2.z3',
      `a.${'b'.repeat(MAX_PERMISSION_KEY_LENGTH - 2)}`,
    ]) {
      expect(definePermission({ ...valid, key }).key).toBe(key);
    }
  });

  test('refuses every malformed declaration with a TypeError naming the rule', () => {
    const cases: [unknown, string][] = [
      [undefined, 'input must be an object'],
      ['fixture.widget.update', 'input must be an object'],
      [{ ...valid, key: 'single' }, 'key must be'],
      [{ ...valid, key: 'Fixture.widget' }, 'key must be'],
      [{ ...valid, key: 'fixture..widget' }, 'key must be'],
      [{ ...valid, key: 'fixture.widget.' }, 'key must be'],
      [{ ...valid, key: '1fixture.widget' }, 'key must be'],
      [{ ...valid, key: 'fixture.*' }, 'key must be'],
      [{ ...valid, key: 'fixture widget.update' }, 'key must be'],
      [{ ...valid, key: `a.${'b'.repeat(MAX_PERMISSION_KEY_LENGTH - 1)}` }, 'key must be'],
      [{ ...valid, key: 42 }, 'key must be'],
      [{ ...valid, owner: '' }, 'owner must be'],
      [{ ...valid, owner: '  ' }, 'owner must be'],
      [{ ...valid, owner: 'o'.repeat(65) }, 'owner must be'],
      [{ ...valid, owner: 'FIX\n' }, 'owner must be'],
      [{ ...valid, description: '' }, 'description must be'],
      [{ ...valid, description: 'd'.repeat(513) }, 'description must be'],
      [{ ...valid, description: undefined }, 'description must be'],
    ];
    for (const [input, rule] of cases) {
      expect(() => definePermission(input as PermissionDefinition)).toThrow(TypeError);
      expect(() => definePermission(input as PermissionDefinition)).toThrow(rule);
    }
  });
});

describe('isPermissionDefinition', () => {
  test('is true only for a definition definePermission produced', () => {
    const definition = definePermission(valid);
    expect(isPermissionDefinition(definition)).toBe(true);
    for (const value of [
      { ...definition },
      Object.freeze({ ...valid }),
      valid.key,
      undefined,
      null,
      42,
      Object.create(definition) as unknown,
    ]) {
      expect(isPermissionDefinition(value)).toBe(false);
    }
  });
});
