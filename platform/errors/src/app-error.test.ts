import { describe, expect, expectTypeOf, test } from 'vitest';

import { AppError, type ErrorBody } from './app-error.js';
import { defineError } from './definition.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const SCOPE_VERSION_CONFLICT = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
});

const SECRET_LIKE = `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`;

describe('AppError', () => {
  test('is an Error whose public values come from its definition alone (AC-01)', () => {
    const error = new AppError(SCOPE_VERSION_CONFLICT);
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe('AppError');
    expect(error.definition).toBe(SCOPE_VERSION_CONFLICT);
    expect(error.code).toBe('SCOPE_VERSION_CONFLICT');
    expect(error.category).toBe('CONFLICT');
    expect(error.status).toBe(409);
    expect(error.retryable).toBe(false);
    expect(error.owner).toBe('FIX-API-004');
    expect(error.message).toBe('The scope changed before this approval was processed.');
    expect(error.details).toBeUndefined();
    expect('cause' in error).toBe(false);
    expect(typeof error.stack).toBe('string');
  });

  test('has no per-occurrence message (S-5)', () => {
    // @ts-expect-error the options carry details and cause only; the message is fixed by the definition
    const error = new AppError(SCOPE_VERSION_CONFLICT, { message: 'Something else' });
    expect(error.message).toBe('The scope changed before this approval was processed.');
  });

  test('carries client-visible details as a frozen shallow copy', () => {
    const details = { current_scope_version_id: 'a1b2', attempts: 2, flags: [true, null] };
    const error = new AppError(SCOPE_VERSION_CONFLICT, { details });
    expect(error.details).toEqual(details);
    expect(error.details).not.toBe(details);
    expect(Object.isFrozen(error.details)).toBe(true);
    details.attempts = 3;
    expect(error.details?.attempts).toBe(2);
  });

  test('rejects details that are not JSON data, at compile time', () => {
    // @ts-expect-error an Error is not a JSON object
    new AppError(SCOPE_VERSION_CONFLICT, { details: new Error('internal') });
    // @ts-expect-error a function is not a JSON value
    new AppError(SCOPE_VERSION_CONFLICT, { details: { render: () => 'x' } });
    // @ts-expect-error a Date is not a JSON value
    new AppError(SCOPE_VERSION_CONFLICT, { details: { at: new Date() } });
    // @ts-expect-error undefined is not a JSON value
    new AppError(SCOPE_VERSION_CONFLICT, { details: { missing: undefined } });
  });

  test('the names a caller made up stay in the answer and are marked on the error only', () => {
    const error = new AppError(SCOPE_VERSION_CONFLICT, {
      details: { fields: ['made up'] },
      unknownFields: ['made up'],
    });
    expect(error.unknownFields).toEqual(['made up']);
    expect(Object.isFrozen(error.unknownFields)).toBe(true);
    expect(error.toJSON().details).toEqual({ fields: ['made up'] });
    expect(JSON.stringify(error)).not.toContain('unknownFields');
    expect(new AppError(SCOPE_VERSION_CONFLICT).unknownFields).toEqual([]);
  });

  test('keeps the internal cause on Error.cause only', () => {
    const cause = new Error(`connection refused: ${SECRET_LIKE}`);
    const error = new AppError(SCOPE_VERSION_CONFLICT, { cause });
    expect(error.cause).toBe(cause);
    expect(Object.keys(error)).not.toContain('cause');
    const explicit = new AppError(SCOPE_VERSION_CONFLICT, { cause: undefined });
    expect('cause' in explicit).toBe(true);
    expect(explicit.cause).toBeUndefined();
  });

  test('serialises to the public body only, nested or in arrays, never cause or stack (AC-01)', () => {
    const cause = new Error(`connection refused: ${SECRET_LIKE}`);
    const error = new AppError(SCOPE_VERSION_CONFLICT, {
      details: { current_scope_version_id: 'a1b2' },
      cause,
    });
    const body = error.toJSON();
    expect(body).toEqual({
      code: 'SCOPE_VERSION_CONFLICT',
      message: 'The scope changed before this approval was processed.',
      retryable: false,
      details: { current_scope_version_id: 'a1b2' },
    });
    expect(Object.isFrozen(body)).toBe(true);
    expectTypeOf(body).toEqualTypeOf<ErrorBody>();
    const serialised = JSON.stringify({ nested: error, list: [error] });
    expect(JSON.parse(serialised)).toEqual({ nested: body, list: [body] });
    for (const leak of [
      'password',
      'connection refused',
      '"cause"',
      '"stack"',
      'AppError',
      'FIX-API-004',
      '"CONFLICT"',
      '"category"',
      '"definition"',
      '"owner"',
      '"status"',
    ]) {
      expect(serialised).not.toContain(leak);
    }
  });

  test('omits details from the body when the occurrence carries none', () => {
    const body = new AppError(SCOPE_VERSION_CONFLICT).toJSON();
    expect(Object.keys(body)).toEqual(['code', 'message', 'retryable']);
    expect('details' in body).toBe(false);
  });
});
