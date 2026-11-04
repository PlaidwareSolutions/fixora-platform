import { DATABASE_CONSTRAINT_VIOLATION, DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { assertLimit, assertTransaction, toNumber, translateWriteFailure } from './sql.js';
import { UPDATE_CASE_SQL } from './case-repository.js';
import { UPDATE_REVIEW_SQL } from './review-repository.js';
import { versionedUpdateProblems } from '@fixora/platform-database';

describe('FIX-DIAG-001 repository helpers (D-19)', () => {
  test('a call without a Transaction is a TypeError', () => {
    expect(() => {
      assertTransaction(undefined, 'op');
    }).toThrow(TypeError);
    expect(() => {
      assertTransaction({ query: 1 }, 'op');
    }).toThrow(TypeError);
    expect(() => {
      assertTransaction({ query: () => undefined }, 'op');
    }).not.toThrow();
  });

  test('a constraint violation becomes DIAGNOSIS_WRITE_REJECTED with the cause kept; availability is unchanged', () => {
    const cause = new AppError(DATABASE_CONSTRAINT_VIOLATION);
    const translated = translateWriteFailure(cause) as AppError;
    expect(translated.code).toBe('DIAGNOSIS_WRITE_REJECTED');
    expect(translated.cause).toBe(cause);
    const unavailable = new AppError(DATABASE_UNAVAILABLE);
    expect(translateWriteFailure(unavailable)).toBe(unavailable);
  });

  test('numbers and limits', () => {
    expect([toNumber(null), toNumber('0.8734'), toNumber('12')]).toEqual([null, 0.8734, 12]);
    expect(assertLimit(5, 'op')).toBe(5);
    expect(() => assertLimit(0, 'op')).toThrow(TypeError);
    expect(() => assertLimit(1001, 'op')).toThrow(TypeError);
  });

  test('both versioned updates pass the FIX-API-004 static guard', () => {
    expect(versionedUpdateProblems(UPDATE_CASE_SQL)).toEqual([]);
    expect(versionedUpdateProblems(UPDATE_REVIEW_SQL)).toEqual([]);
  });
});
