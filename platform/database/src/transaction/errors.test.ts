import { createErrorCatalog } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { DATABASE_ERRORS } from '../errors.js';
import { MIGRATION_ERRORS } from '../migrations/errors.js';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  TRANSACTION_ERRORS,
} from './errors.js';

describe('the FIX-DATA-003 transaction error definitions (S-6)', () => {
  test('exactly four definitions, INTERNAL, owned by FIX-DATA-003, with the approved statuses and retryability', () => {
    expect(TRANSACTION_ERRORS).toEqual([
      DATABASE_STATEMENT_FAILED,
      DATABASE_CONSTRAINT_VIOLATION,
      DATABASE_SERIALIZATION_FAILURE,
      DATABASE_COMMIT_UNKNOWN,
    ]);
    expect(
      TRANSACTION_ERRORS.map(({ code, category, status, retryable, owner }) => ({
        code,
        category,
        status,
        retryable,
        owner,
      })),
    ).toEqual([
      {
        code: 'DATABASE_STATEMENT_FAILED',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        owner: 'FIX-DATA-003',
      },
      {
        code: 'DATABASE_CONSTRAINT_VIOLATION',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        owner: 'FIX-DATA-003',
      },
      {
        code: 'DATABASE_SERIALIZATION_FAILURE',
        category: 'INTERNAL',
        status: 503,
        retryable: true,
        owner: 'FIX-DATA-003',
      },
      {
        code: 'DATABASE_COMMIT_UNKNOWN',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        owner: 'FIX-DATA-003',
      },
    ]);
  });

  test('the commit-unknown message says reconciliation is required and is never marked retryable', () => {
    expect(DATABASE_COMMIT_UNKNOWN.retryable).toBe(false);
    expect(DATABASE_COMMIT_UNKNOWN.message).toMatch(/unknown/);
    expect(DATABASE_COMMIT_UNKNOWN.message).toMatch(/reconciled/);
  });

  test('the definitions are frozen and compose with the other database definitions into one catalog', () => {
    for (const definition of TRANSACTION_ERRORS) expect(Object.isFrozen(definition)).toBe(true);
    const catalog = createErrorCatalog([
      ...DATABASE_ERRORS,
      ...MIGRATION_ERRORS,
      ...TRANSACTION_ERRORS,
    ]);
    expect(catalog.get('DATABASE_COMMIT_UNKNOWN')).toBe(DATABASE_COMMIT_UNKNOWN);
    expect(catalog.codes).toHaveLength(13); // FIX-DEP-008: DATABASE_MIGRATION_AHEAD
  });
});
