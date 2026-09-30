import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { LOCK_SQL, MIGRATION_LOCK_NAMESPACE, UNLOCK_SQL, advisoryLockKeys } from './lock.js';

const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;

describe('advisory lock keys (FIX-DATA-002 S-7)', () => {
  test('are derived from the documented namespace and pinned', () => {
    expect(MIGRATION_LOCK_NAMESPACE).toBe('fixora.platform.schema_versions');
    expect(advisoryLockKeys()).toEqual([223420008, 1213066210]);
    expect(Object.isFrozen(advisoryLockKeys())).toBe(true);
  });

  test('match an independent SHA-256 computation: the first eight digest bytes as two big-endian int32', () => {
    const digest = createHash('sha256').update(MIGRATION_LOCK_NAMESPACE, 'utf8').digest();
    expect(digest.toString('hex').startsWith('0d511e68484debe2')).toBe(true);
    expect(advisoryLockKeys()).toEqual([digest.readInt32BE(0), digest.readInt32BE(4)]);
  });

  test('are 32-bit signed integers and change with the namespace', () => {
    const other = advisoryLockKeys('other');
    expect(other).toEqual([-651589104, -776965288]);
    for (const key of [...advisoryLockKeys(), ...other]) {
      expect(Number.isInteger(key)).toBe(true);
      expect(key).toBeGreaterThanOrEqual(INT32_MIN);
      expect(key).toBeLessThanOrEqual(INT32_MAX);
    }
    expect(advisoryLockKeys('other')).toEqual(other);
  });

  test('refuse an empty or non-string namespace', () => {
    expect(() => advisoryLockKeys('')).toThrow(TypeError);
    expect(() => advisoryLockKeys(undefined as unknown as string)).not.toThrow();
    expect(() => advisoryLockKeys(7 as unknown as string)).toThrow(TypeError);
  });

  test('the SQL uses the two-key try-lock form with bound parameters and never waits', () => {
    expect(LOCK_SQL).toBe('SELECT pg_try_advisory_lock($1, $2) AS locked');
    expect(UNLOCK_SQL).toBe('SELECT pg_advisory_unlock($1, $2) AS unlocked');
    expect(LOCK_SQL).not.toMatch(/pg_advisory_lock\(/);
    expect(LOCK_SQL).not.toMatch(/\d{5,}/);
  });
});
