import {
  AppError,
  INTERNAL_UNEXPECTED,
  createErrorCatalog,
  defineError,
  toAppError,
} from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  MAX_PROVIDER_LABEL_LENGTH,
  PROVIDER_ERRORS,
  PROVIDER_FAILURE_OUTCOME,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  accessRefusedFailure,
  isAccessRefused,
  isProviderFailure,
  isProviderLabel,
  providerFailure,
  providerOutcome,
} from './failure.js';

/** Conspicuous, non-secret sentinels: none may ever appear in a message or a serialised error. */
const VENDOR_TEXT = 'fixture-vendor-response-do-not-leak';
const PAYLOAD_LABEL = 'user@example.com';

describe('the four provider failure definitions', () => {
  test('are valid, frozen PROVIDER definitions owned by FIX-PLAT-008 with the approved flags', () => {
    const expected = [
      [PROVIDER_UNAVAILABLE, 'PROVIDER_UNAVAILABLE', 503, true],
      [PROVIDER_REJECTED, 'PROVIDER_REJECTED', 502, false],
      [PROVIDER_OUTCOME_UNKNOWN, 'PROVIDER_OUTCOME_UNKNOWN', 502, false],
      [PROVIDER_INVALID_RESPONSE, 'PROVIDER_INVALID_RESPONSE', 502, false],
    ] as const;
    for (const [definition, code, status, retryable] of expected) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(definition.code).toBe(code);
      expect(definition.category).toBe('PROVIDER');
      expect(definition.status).toBe(status);
      expect(definition.retryable).toBe(retryable);
      expect(definition.owner).toBe('FIX-PLAT-008');
      expect(definition.message.trim()).not.toBe('');
    }
    expect(PROVIDER_ERRORS).toEqual(expected.map(([definition]) => definition));
    expect(Object.isFrozen(PROVIDER_ERRORS)).toBe(true);
  });

  test('compose into one catalog without duplicates, beside definitions of other packages', () => {
    const catalog = createErrorCatalog([...PROVIDER_ERRORS, INTERNAL_UNEXPECTED]);
    expect(catalog.codes).toEqual([
      'PROVIDER_UNAVAILABLE',
      'PROVIDER_REJECTED',
      'PROVIDER_OUTCOME_UNKNOWN',
      'PROVIDER_INVALID_RESPONSE',
      'INTERNAL_UNEXPECTED',
    ]);
  });

  test('carry the outcome: unavailable and rejected were not applied; the other two are unknown', () => {
    expect(PROVIDER_FAILURE_OUTCOME).toEqual({
      PROVIDER_UNAVAILABLE: 'not-applied',
      PROVIDER_REJECTED: 'not-applied',
      PROVIDER_OUTCOME_UNKNOWN: 'unknown',
      PROVIDER_INVALID_RESPONSE: 'unknown',
    });
    expect(Object.isFrozen(PROVIDER_FAILURE_OUTCOME)).toBe(true);
    // An unknown outcome is never retryable by flag: the owning operation reconciles first.
    for (const definition of PROVIDER_ERRORS) {
      const outcome =
        PROVIDER_FAILURE_OUTCOME[definition.code as keyof typeof PROVIDER_FAILURE_OUTCOME];
      if (outcome === 'unknown') expect(definition.retryable).toBe(false);
    }
  });
});

describe('isProviderLabel', () => {
  test('accepts static tokens of letters, digits, ".", "_" and "-", up to 64 characters, as auth provider names do', () => {
    for (const label of [
      'maps',
      'Auth0',
      'geocode.forward',
      'stripe-payments',
      'send_sms',
      'v2.send-sms',
      '0x',
      'a'.repeat(64),
    ]) {
      expect(isProviderLabel(label)).toBe(true);
    }
    expect(MAX_PROVIDER_LABEL_LENGTH).toBe(64);
  });

  test('refuses anything that could carry data: spaces, punctuation, length, non-strings', () => {
    for (const label of [
      'maps geocode',
      'a'.repeat(65),
      PAYLOAD_LABEL,
      '',
      '-maps',
      '.maps',
      '_maps',
      'maps/geocode',
      'maps:geocode',
      'https://example.com',
      42,
      undefined,
      null,
      ['maps'],
    ]) {
      expect(isProviderLabel(label)).toBe(false);
    }
  });
});

describe('providerFailure', () => {
  const labels = { provider: 'maps', operation: 'geocode.forward' };

  test('builds an AppError of the definition with exactly provider, operation and outcome as details', () => {
    const error = providerFailure(PROVIDER_UNAVAILABLE, labels);
    expect(error).toBeInstanceOf(AppError);
    expect(error.definition).toBe(PROVIDER_UNAVAILABLE);
    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    expect(error.details).toEqual({
      provider: 'maps',
      operation: 'geocode.forward',
      outcome: 'not-applied',
    });
    expect(Object.isFrozen(error.details)).toBe(true);
    expect('cause' in error).toBe(false);
    expect(providerOutcome(error)).toBe('not-applied');
    expect(providerOutcome(providerFailure(PROVIDER_OUTCOME_UNKNOWN, labels))).toBe('unknown');
    expect(providerOutcome(providerFailure(PROVIDER_INVALID_RESPONSE, labels))).toBe('unknown');
    expect(providerOutcome(providerFailure(PROVIDER_REJECTED, labels))).toBe('not-applied');
  });

  test('keeps the raw vendor error on cause for the server log and never serialises it', () => {
    const vendor = new Error(VENDOR_TEXT);
    const error = providerFailure(PROVIDER_INVALID_RESPONSE, { ...labels, cause: vendor });
    expect(error.cause).toBe(vendor);
    const serialised = JSON.stringify(error);
    expect(serialised).not.toContain(VENDOR_TEXT);
    expect(serialised).not.toContain('cause');
    expect(JSON.parse(serialised)).toEqual({
      code: 'PROVIDER_INVALID_RESPONSE',
      message: PROVIDER_INVALID_RESPONSE.message,
      retryable: false,
      details: { provider: 'maps', operation: 'geocode.forward', outcome: 'unknown' },
    });
    // An explicit undefined cause is still "a cause was given": the key is set, the value is not.
    const explicit = providerFailure(PROVIDER_REJECTED, { ...labels, cause: undefined });
    expect('cause' in explicit).toBe(true);
    expect(explicit.cause).toBeUndefined();
  });

  test('a refused key or account is told by its cause only: the code and what is serialised stay the same', () => {
    const refused = accessRefusedFailure(labels);
    const plain = providerFailure(PROVIDER_OUTCOME_UNKNOWN, labels);
    expect(isAccessRefused(refused)).toBe(true);
    expect(refused.code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect(JSON.stringify(refused)).toBe(JSON.stringify(plain));
    const vendor = providerFailure(PROVIDER_REJECTED, { ...labels, cause: new Error(VENDOR_TEXT) });
    for (const other of [plain, vendor, refused.cause, { cause: refused.cause }, null]) {
      expect(isAccessRefused(other)).toBe(false);
    }
  });

  test('is what the taxonomy sees: toAppError keeps it, workers read retryable, handlers read status', () => {
    const unavailable = providerFailure(PROVIDER_UNAVAILABLE, labels);
    const unknown = providerFailure(PROVIDER_OUTCOME_UNKNOWN, labels);
    expect(toAppError(unavailable)).toBe(unavailable);
    expect(toAppError(unavailable).retryable).toBe(true);
    expect(toAppError(unknown).retryable).toBe(false);
    expect(unavailable.status).toBe(503);
    expect(unknown.status).toBe(502);
  });

  test('refuses an invalid label with a TypeError that does not repeat the value', () => {
    for (const bad of [PAYLOAD_LABEL, 'maps geocode', 'a'.repeat(65), '', 7]) {
      for (const input of [
        { provider: bad as string, operation: 'geocode' },
        { provider: 'maps', operation: bad as string },
      ]) {
        let caught: unknown;
        try {
          providerFailure(PROVIDER_UNAVAILABLE, input);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(TypeError);
        expect((caught as TypeError).message).not.toContain(PAYLOAD_LABEL);
        expect((caught as TypeError).message).not.toContain('a'.repeat(65));
      }
    }
  });

  test('refuses a definition that is not one of the four by identity, even a field-for-field lookalike', () => {
    const lookalike = defineError({
      code: 'PROVIDER_UNAVAILABLE',
      category: 'PROVIDER',
      status: 503,
      retryable: true,
      message: PROVIDER_UNAVAILABLE.message,
      owner: 'FIX-PLAT-008',
      ...(PROVIDER_UNAVAILABLE.description === undefined
        ? {}
        : { description: PROVIDER_UNAVAILABLE.description }),
    });
    expect(lookalike).toEqual(PROVIDER_UNAVAILABLE);
    expect(() => providerFailure(lookalike, labels)).toThrow(TypeError);
    expect(() => providerFailure(INTERNAL_UNEXPECTED, labels)).toThrow(TypeError);
    expect(() => providerFailure({} as never, labels)).toThrow(TypeError);
  });
});

describe('isProviderFailure', () => {
  test('is true exactly for AppErrors of the four definitions', () => {
    for (const definition of PROVIDER_ERRORS) {
      expect(
        isProviderFailure(providerFailure(definition, { provider: 'p', operation: 'o' })),
      ).toBe(true);
    }
    expect(isProviderFailure(new AppError(INTERNAL_UNEXPECTED))).toBe(false);
    expect(providerOutcome(new AppError(INTERNAL_UNEXPECTED))).toBeUndefined();
    for (const value of [null, undefined, 'PROVIDER_UNAVAILABLE', 0, new Error('x'), {}]) {
      expect(providerOutcome(value)).toBeUndefined();
    }
    expect(isProviderFailure(new Error('PROVIDER_UNAVAILABLE'))).toBe(false);
    expect(
      isProviderFailure({ code: 'PROVIDER_UNAVAILABLE', definition: PROVIDER_UNAVAILABLE }),
    ).toBe(false);
    for (const value of [null, undefined, 'PROVIDER_UNAVAILABLE', 0]) {
      expect(isProviderFailure(value)).toBe(false);
    }
  });

  test('treats a hostile value as "not a provider failure" instead of throwing', () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('trap');
        },
        get() {
          throw new Error('trap');
        },
      },
    );
    expect(isProviderFailure(hostile)).toBe(false);
  });
});
