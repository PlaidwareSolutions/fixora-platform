import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { DriverQueryError } from '../driver.js';
import {
  definitionForStatementFailure,
  normalizeCommitFailure,
  normalizeStatementFailure,
} from './normalize.js';

/** Looks like driver text; must never appear in an AppError's public form. */
const DRIVER_TEXT =
  'ERROR: duplicate key value violates unique constraint "users_email_key" DETAIL: Key (email)=(someone@example.test) already exists.';

const seam = (kind: 'connection' | 'statement', sqlstate?: string): DriverQueryError =>
  new DriverQueryError({
    kind,
    sqlstate,
    constraint: 'users_email_key',
    schema: 'identity',
    table: 'users',
    cause: new Error(DRIVER_TEXT),
  });

describe('statement-level error normalisation (FIX-DATA-003 S-6)', () => {
  test.each([
    ['connection', '08006', 'DATABASE_UNAVAILABLE'],
    ['connection', undefined, 'DATABASE_UNAVAILABLE'],
    ['statement', '40001', 'DATABASE_SERIALIZATION_FAILURE'],
    ['statement', '40P01', 'DATABASE_SERIALIZATION_FAILURE'],
    ['statement', '55P03', 'DATABASE_SERIALIZATION_FAILURE'],
    ['statement', '23505', 'DATABASE_CONSTRAINT_VIOLATION'],
    ['statement', '23503', 'DATABASE_CONSTRAINT_VIOLATION'],
    ['statement', '23502', 'DATABASE_CONSTRAINT_VIOLATION'],
    ['statement', '23514', 'DATABASE_CONSTRAINT_VIOLATION'],
    ['statement', '23P01', 'DATABASE_CONSTRAINT_VIOLATION'],
    ['statement', '42P01', 'DATABASE_STATEMENT_FAILED'],
    ['statement', '22P02', 'DATABASE_STATEMENT_FAILED'],
    ['statement', '25P02', 'DATABASE_STATEMENT_FAILED'],
    ['statement', '40003', 'DATABASE_STATEMENT_FAILED'],
    ['statement', '57014', 'DATABASE_STATEMENT_FAILED'],
    ['statement', undefined, 'DATABASE_STATEMENT_FAILED'],
  ] as const)('%s kind with SQLSTATE %s maps to %s', (kind, sqlstate, code) => {
    expect(definitionForStatementFailure(seam(kind, sqlstate)).code).toBe(code);
  });

  test('a rejection that is not a seam error is a statement failure', () => {
    expect(definitionForStatementFailure(new Error(DRIVER_TEXT)).code).toBe(
      'DATABASE_STATEMENT_FAILED',
    );
    expect(definitionForStatementFailure('text').code).toBe('DATABASE_STATEMENT_FAILED');
  });

  test('the AppError carries the seam error as cause, no details, and nothing of the driver text', () => {
    const failure = normalizeStatementFailure(seam('statement', '23505'));
    expect(isAppError(failure)).toBe(true);
    expect(failure.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(failure.details).toBeUndefined();
    expect(failure.cause).toBeInstanceOf(DriverQueryError);
    const serialised = JSON.stringify(failure);
    expect(serialised).toBe(
      '{"code":"DATABASE_CONSTRAINT_VIOLATION","message":"A database constraint was violated.","retryable":false}',
    );
    for (const text of [DRIVER_TEXT, 'users_email_key', 'someone@example.test', 'identity']) {
      expect(serialised).not.toContain(text);
      expect(failure.message).not.toContain(text);
    }
  });

  test('a COMMIT whose reply never arrived is DATABASE_COMMIT_UNKNOWN; a server-reported commit failure maps like a statement', () => {
    const unknown = normalizeCommitFailure(seam('connection'));
    expect(unknown.code).toBe('DATABASE_COMMIT_UNKNOWN');
    expect(unknown.retryable).toBe(false);
    expect(unknown.details).toBeUndefined();
    expect(normalizeCommitFailure(seam('statement', '40001')).code).toBe(
      'DATABASE_SERIALIZATION_FAILURE',
    );
    expect(normalizeCommitFailure(seam('statement', '42601')).code).toBe(
      'DATABASE_STATEMENT_FAILED',
    );
    expect(normalizeCommitFailure(new Error(DRIVER_TEXT)).code).toBe('DATABASE_STATEMENT_FAILED');
  });
});
