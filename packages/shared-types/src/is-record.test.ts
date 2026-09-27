import { describe, expect, test } from 'vitest';

import { isRecord } from './is-record.js';

describe('isRecord', () => {
  test('accepts plain objects', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
  });

  test('rejects null, arrays and primitives', () => {
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);
    expect(isRecord(42)).toBe(false);
    expect(isRecord(true)).toBe(false);
  });

  test('narrows unknown to a string-keyed record', () => {
    const value: unknown = { name: 'fixora' };
    if (isRecord(value)) {
      expect(value.name).toBe('fixora');
    } else {
      throw new Error('expected a record');
    }
  });
});
