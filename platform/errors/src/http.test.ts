import { describe, expect, expectTypeOf, test } from 'vitest';

import { AppError } from './app-error.js';
import { defineError } from './definition.js';
import {
  type ErrorEnvelope,
  type ErrorMeta,
  type ErrorResponse,
  isErrorEnvelope,
  isErrorMeta,
  toErrorResponse,
} from './http.js';
import { INTERNAL_UNEXPECTED } from './normalize.js';

const META: ErrorMeta = {
  request_id: '0f4d2b3e-3c1a-4a2b-9d7e-1c2b3a4d5e6f',
  correlation_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
};

const TOKEN_LIKE = 'not-a-real-secret-7f6e5d';

const SCOPE_VERSION_CONFLICT = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
});

/** Hands an arbitrary value to `toErrorResponse` as metadata, the way a JavaScript caller could. */
function meta(value: unknown): ErrorMeta {
  return value as ErrorMeta;
}

describe('toErrorResponse', () => {
  test('produces exactly the envelope of API & Contract Specification section 6 (guardrail 3)', () => {
    const thrown = new AppError(SCOPE_VERSION_CONFLICT, {
      details: { current_scope_version_id: 'uuid' },
    });
    const response = toErrorResponse(thrown, { request_id: 'uuid', correlation_id: 'uuid' });
    expect(response.status).toBe(409);
    expect(response.error).toBe(thrown);
    expect(response.body).toEqual({
      error: {
        code: 'SCOPE_VERSION_CONFLICT',
        message: 'The scope changed before this approval was processed.',
        retryable: false,
        details: {
          current_scope_version_id: 'uuid',
        },
      },
      meta: {
        request_id: 'uuid',
        correlation_id: 'uuid',
      },
    });
    expect(Object.keys(response.body)).toEqual(['error', 'meta']);
    expect(Object.keys(response.body.error)).toEqual(['code', 'message', 'retryable', 'details']);
    expect(Object.keys(response.body.meta)).toEqual(['request_id', 'correlation_id']);
    expect(Object.isFrozen(response)).toBe(true);
    expect(Object.isFrozen(response.body)).toBe(true);
    expect(Object.isFrozen(response.body.error)).toBe(true);
    expect(Object.isFrozen(response.body.meta)).toBe(true);
    expectTypeOf(response).toEqualTypeOf<ErrorResponse>();
  });

  test('omits details when the occurrence carries none', () => {
    const { body } = toErrorResponse(new AppError(SCOPE_VERSION_CONFLICT), META);
    expect(Object.keys(body.error)).toEqual(['code', 'message', 'retryable']);
  });

  test('maps an unknown thrown value to the INTERNAL_UNEXPECTED envelope with the cause kept aside', () => {
    const original = new Error(`boom ${TOKEN_LIKE}`);
    const response = toErrorResponse(original, META);
    expect(response.status).toBe(500);
    expect(response.error.definition).toBe(INTERNAL_UNEXPECTED);
    expect(response.error.cause).toBe(original);
    expect(response.body).toEqual({
      error: {
        code: 'INTERNAL_UNEXPECTED',
        message: 'An unexpected error occurred.',
        retryable: false,
      },
      meta: META,
    });
    expect(JSON.stringify(response.body)).not.toContain(TOKEN_LIKE);
  });

  test('copies only the two identifiers from the metadata object', () => {
    const response = toErrorResponse(
      new AppError(SCOPE_VERSION_CONFLICT),
      meta({ ...META, actor_id: 'user-1', session_token: TOKEN_LIKE }),
    );
    expect(response.body.meta).toEqual(META);
    const serialised = JSON.stringify(response.body);
    expect(serialised).not.toContain('actor_id');
    expect(serialised).not.toContain(TOKEN_LIKE);
  });

  test('does not throw for valid metadata, whatever the thrown value is (S-10)', () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('trap');
        },
      },
    );
    for (const value of [hostile, null, undefined, 'x', 0, Symbol('s'), () => undefined]) {
      expect(() => toErrorResponse(value, META)).not.toThrow();
    }
  });

  test('refuses missing or blank metadata before building any envelope (S-10)', () => {
    for (const invalid of [
      undefined,
      null,
      'uuid',
      {},
      { request_id: META.request_id },
      { correlation_id: META.correlation_id },
      { ...META, request_id: '' },
      { ...META, correlation_id: '   ' },
      { ...META, request_id: 42 },
      { ...META, correlation_id: null },
    ]) {
      expect(() => toErrorResponse(new AppError(SCOPE_VERSION_CONFLICT), meta(invalid))).toThrow(
        TypeError,
      );
      expect(() => toErrorResponse(new AppError(SCOPE_VERSION_CONFLICT), meta(invalid))).toThrow(
        'toErrorResponse: meta.request_id and meta.correlation_id must be non-empty strings',
      );
    }
    // @ts-expect-error both identifiers are required
    expect(() => toErrorResponse(new Error('x'), { request_id: META.request_id })).toThrow(
      TypeError,
    );
  });
});

describe('isErrorMeta', () => {
  test('accepts two non-blank identifiers and rejects everything else', () => {
    expect(isErrorMeta(META)).toBe(true);
    expect(isErrorMeta({ ...META, extra: 1 })).toBe(true);
    for (const value of [
      undefined,
      null,
      {},
      { request_id: 'a' },
      { request_id: '', correlation_id: 'b' },
      { request_id: 'a', correlation_id: ' ' },
      { request_id: 1, correlation_id: 'b' },
      [META.request_id, META.correlation_id],
    ]) {
      expect(isErrorMeta(value)).toBe(false);
    }
  });
});

describe('isErrorEnvelope', () => {
  const envelope = toErrorResponse(
    new AppError(SCOPE_VERSION_CONFLICT, { details: { current_scope_version_id: 'a1b2' } }),
    META,
  ).body;
  const parsed: unknown = JSON.parse(JSON.stringify(envelope));

  test('accepts an envelope after a JSON round trip, with or without details', () => {
    expect(isErrorEnvelope(parsed)).toBe(true);
    if (isErrorEnvelope(parsed)) expectTypeOf(parsed).toEqualTypeOf<ErrorEnvelope>();
    expect(
      isErrorEnvelope(JSON.parse(JSON.stringify(toErrorResponse(new Error('x'), META).body))),
    ).toBe(true);
  });

  test('rejects near misses and success envelopes', () => {
    const error = envelope.error;
    for (const value of [
      undefined,
      null,
      'error',
      {},
      { data: {}, meta: META },
      { error },
      { error, meta: { ...META, request_id: '' } },
      { error: { ...error, code: 'scope_version_conflict' }, meta: META },
      { error: { ...error, retryable: 'false' }, meta: META },
      { error: { code: error.code, retryable: false }, meta: META },
      { error: { ...error, details: ['a'] }, meta: META },
      { error: { ...error, details: 'a' }, meta: META },
      { error: 'SCOPE_VERSION_CONFLICT', meta: META },
    ]) {
      expect(isErrorEnvelope(value)).toBe(false);
    }
  });
});
