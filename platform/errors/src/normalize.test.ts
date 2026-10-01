import { describe, expect, test } from 'vitest';

import { AppError } from './app-error.js';
import { defineError } from './definition.js';
import { INTERNAL_UNEXPECTED, isAppError, toAppError } from './normalize.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const SECRET_LIKE = `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`;
const TOKEN_LIKE = 'not-a-real-secret-7f6e5d';

const scopeConflict = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
});

/** A value whose mere inspection throws: a Proxy with a throwing prototype trap. */
function hostile(): object {
  return new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error(`trap: ${TOKEN_LIKE}`);
      },
      get() {
        throw new Error(`trap: ${TOKEN_LIKE}`);
      },
      has() {
        throw new Error(`trap: ${TOKEN_LIKE}`);
      },
    },
  );
}

describe('INTERNAL_UNEXPECTED', () => {
  test('is the only built-in definition: INTERNAL, 500, not retryable, owned here (S-7)', () => {
    expect(INTERNAL_UNEXPECTED).toEqual({
      code: 'INTERNAL_UNEXPECTED',
      category: 'INTERNAL',
      status: 500,
      retryable: false,
      message: 'An unexpected error occurred.',
      owner: 'FIX-PLAT-003',
      description:
        'Fallback for a thrown value that is not an AppError. The value is kept on cause and never serialised.',
    });
    expect(Object.isFrozen(INTERNAL_UNEXPECTED)).toBe(true);
  });
});

describe('isAppError', () => {
  test('is true for an AppError only', () => {
    expect(isAppError(new AppError(scopeConflict))).toBe(true);
    expect(isAppError(new Error('x'))).toBe(false);
    const lookAlike = {
      name: 'AppError',
      definition: scopeConflict,
      code: 'SCOPE_VERSION_CONFLICT',
      category: 'CONFLICT',
      status: 409,
      retryable: false,
      message: scopeConflict.message,
      details: undefined,
    };
    expect(isAppError(lookAlike)).toBe(false);
    for (const value of [null, undefined, 'SCOPE_VERSION_CONFLICT', 409, [], {}]) {
      expect(isAppError(value)).toBe(false);
    }
  });

  test('treats a value whose inspection throws as not an AppError', () => {
    expect(isAppError(hostile())).toBe(false);
  });
});

describe('toAppError', () => {
  test('returns an AppError unchanged', () => {
    const error = new AppError(scopeConflict, { details: { current_scope_version_id: 'a1b2' } });
    expect(toAppError(error)).toBe(error);
  });

  test('normalises every other value to the same INTERNAL_UNEXPECTED body (guardrail 2)', () => {
    const inputs: unknown[] = [
      new Error(`connection refused: ${SECRET_LIKE}`),
      new TypeError(`bad token ${TOKEN_LIKE}`),
      `raw string ${TOKEN_LIKE}`,
      null,
      undefined,
      42,
      true,
      { code: 'LOOKS_LIKE_A_CODE', message: TOKEN_LIKE, retryable: true, status: 200 },
      [TOKEN_LIKE],
      hostile(),
    ];
    const bodies = inputs.map((input) => {
      const error = toAppError(input);
      expect(error).toBeInstanceOf(AppError);
      expect(error.definition).toBe(INTERNAL_UNEXPECTED);
      expect(error.status).toBe(500);
      expect(error.retryable).toBe(false);
      expect(error.details).toBeUndefined();
      expect('cause' in error).toBe(true);
      expect(error.cause).toBe(input);
      return JSON.stringify(error);
    });
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toBe(
      '{"code":"INTERNAL_UNEXPECTED","message":"An unexpected error occurred.","retryable":false}',
    );
  });

  test('never lets the original message, name or stack into the serialised form (AC-01)', () => {
    const original = new RangeError(`pool exhausted for ${SECRET_LIKE}`);
    const error = toAppError(original);
    const serialised = JSON.stringify({ error, nested: [error] });
    for (const leak of [
      'password',
      'pool exhausted',
      'RangeError',
      'cause',
      'stack',
      original.message,
    ]) {
      expect(serialised).not.toContain(leak);
    }
    expect(error.message).toBe('An unexpected error occurred.');
    expect(error.cause).toBe(original);
  });
});
