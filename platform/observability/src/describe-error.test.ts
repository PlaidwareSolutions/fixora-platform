import { AppError, INTERNAL_UNEXPECTED, defineError } from '@fixora/platform-errors';
import { describe, expect, expectTypeOf, test } from 'vitest';

import { type DescribedError, describeError } from './describe-error.js';
import { REDACTED } from './normalize.js';
import type { LogFields } from './record.js';

const NOT_A_REAL_SECRET = 'not-a-real-secret-value';

const SCOPE_VERSION_CONFLICT = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
});

/** A code spelled like one category but declared in another: the log reports the declaration (PLAT-003 S-3). */
const PAYMENT_PROVIDER_DOWN = defineError({
  code: 'PAYMENT_PROVIDER_DOWN',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The payment provider is temporarily unavailable.',
  owner: 'FIX-COM-001',
});

const LEAKS = [NOT_A_REAL_SECRET, 'connection refused', '"cause"', '"stack"', 'RangeError', 'at '];

describe('describeError (S-10 as amended)', () => {
  test('logs the public-safe facts of an AppError and nothing of its cause', () => {
    const cause = new Error(`connection refused: postgres://app:${NOT_A_REAL_SECRET}@db/fixora`);
    const error = new AppError(SCOPE_VERSION_CONFLICT, {
      details: { current_scope_version_id: 'sv-2', token: NOT_A_REAL_SECRET },
      cause,
    });
    const described = describeError(error);
    expect(described).toEqual({
      error_code: 'SCOPE_VERSION_CONFLICT',
      error: {
        code: 'SCOPE_VERSION_CONFLICT',
        category: 'CONFLICT',
        status: 409,
        retryable: false,
        owner: 'FIX-API-004',
        message: 'The scope changed before this approval was processed.',
        details: { current_scope_version_id: 'sv-2', token: REDACTED },
      },
    });
    expect(Object.isFrozen(described)).toBe(true);
    expect(Object.isFrozen(described.error)).toBe(true);
    const serialised = JSON.stringify(described);
    for (const leak of LEAKS) expect(serialised).not.toContain(leak);
    expectTypeOf(described).toEqualTypeOf<DescribedError>();
  });

  test('names the refused fields the contract knows and only counts the names a caller made up', () => {
    const described = (fields: readonly string[], unknownFields: readonly string[]) =>
      describeError(
        new AppError(SCOPE_VERSION_CONFLICT, {
          details: { fields: [...fields], problem: 'P' },
          unknownFields,
        }),
      ).error.details;
    expect(described(['email', 'made up', 'zip'], ['made up'])).toEqual({
      fields: ['email', 'zip'],
      unknown_fields: 1,
      problem: 'P',
    });
    expect(described(['made up', 'other'], ['made up', 'other'])).toEqual({
      fields: [],
      unknown_fields: 2,
      problem: 'P',
    });
    expect(described(['email'], [])).toEqual({ fields: ['email'], problem: 'P' });
  });

  test('reports the declared category, never one inferred from the code text', () => {
    expect(describeError(new AppError(PAYMENT_PROVIDER_DOWN)).error.category).toBe('PROVIDER');
    expect(describeError(new AppError(PAYMENT_PROVIDER_DOWN)).error).not.toHaveProperty('details');
  });

  test('an unknown thrown value logs INTERNAL_UNEXPECTED without the value, its message, class or stack', () => {
    const values: unknown[] = [
      new RangeError(`bad input ${NOT_A_REAL_SECRET}`),
      new Error('connection refused', { cause: NOT_A_REAL_SECRET }),
      NOT_A_REAL_SECRET,
      { message: NOT_A_REAL_SECRET, stack: 'at somewhere' },
      null,
      undefined,
      42,
      new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error(NOT_A_REAL_SECRET);
          },
        },
      ),
    ];
    const expected = {
      error_code: 'INTERNAL_UNEXPECTED',
      error: {
        code: 'INTERNAL_UNEXPECTED',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        owner: 'FIX-PLAT-003',
        message: INTERNAL_UNEXPECTED.message,
      },
    };
    for (const value of values) {
      const described = describeError(value);
      expect(described).toEqual(expected);
      const serialised = JSON.stringify(described);
      for (const leak of LEAKS) expect(serialised).not.toContain(leak);
    }
  });

  test('spreads into log fields', () => {
    const fields: LogFields = {
      ...describeError(new AppError(SCOPE_VERSION_CONFLICT)),
      work_order_id: 'wo',
    };
    expect(fields.error_code).toBe('SCOPE_VERSION_CONFLICT');
    expect(fields.work_order_id).toBe('wo');
  });
});
