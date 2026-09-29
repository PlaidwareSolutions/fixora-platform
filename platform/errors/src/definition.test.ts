import { describe, expect, expectTypeOf, test } from 'vitest';

import {
  type ErrorDefinition,
  ErrorDefinitionError,
  type ErrorDefinitionInput,
  TAXONOMY_CODES,
  type TaxonomyFinding,
  defineError,
  formatTaxonomyFinding,
} from './definition.js';

/** The example of API & Contract Specification section 6, defined with its explicit category. */
const SCOPE_VERSION_CONFLICT: ErrorDefinitionInput = {
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
};

/** Hands an arbitrary value to `defineError` the way a JavaScript caller could. */
function raw(input: unknown): ErrorDefinitionInput {
  return input as ErrorDefinitionInput;
}

function capture(run: () => unknown): ErrorDefinitionError {
  try {
    run();
  } catch (error) {
    if (error instanceof ErrorDefinitionError) return error;
    throw error;
  }
  throw new Error('expected an ErrorDefinitionError');
}

describe('defineError', () => {
  test('returns a frozen definition with every declared value (AC-01)', () => {
    const definition = defineError(SCOPE_VERSION_CONFLICT);
    expect(definition).toEqual({ ...SCOPE_VERSION_CONFLICT, description: undefined });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(() => {
      (definition as { status: number }).status = 500;
    }).toThrow(TypeError);
    expectTypeOf(definition).toEqualTypeOf<ErrorDefinition>();
  });

  test('keeps a description when given', () => {
    const definition = defineError({ ...SCOPE_VERSION_CONFLICT, description: 'stale approval' });
    expect(definition.description).toBe('stale approval');
  });

  test('takes the category from the property only, never from the code text (S-3)', () => {
    // A code that carries a category-like prefix ...
    expect(
      defineError({
        code: 'PAYMENT_AUTHORIZATION_FAILED',
        category: 'PAYMENT',
        status: 422,
        retryable: false,
        message: 'The payment could not be authorised.',
        owner: 'FIX-COM-000',
      }).category,
    ).toBe('PAYMENT');
    // ... one that carries none ...
    expect(
      defineError({
        code: 'CONSENT_REQUIRED',
        category: 'POLICY',
        status: 403,
        retryable: false,
        message: 'Consent is required before this action.',
        owner: 'FIX-ID-000',
      }).category,
    ).toBe('POLICY');
    // ... and one whose prefix names a different category than the property: the property wins,
    // because nothing is inferred from the text.
    expect(
      defineError({
        code: 'AUTH_CHECK_UNAVAILABLE',
        category: 'PROVIDER',
        status: 503,
        retryable: true,
        message: 'The identity provider is temporarily unavailable.',
        owner: 'FIX-PLAT-004',
      }).category,
    ).toBe('PROVIDER');
  });

  test('rejects a malformed code (TAXONOMY_CODE_INVALID)', () => {
    const error = capture(() => defineError({ ...SCOPE_VERSION_CONFLICT, code: 'scope_conflict' }));
    expect(error.findings).toEqual([
      {
        code: 'TAXONOMY_CODE_INVALID',
        errorCode: '*',
        message:
          'code must be uppercase letters and digits in underscore-separated segments, starting with a letter',
        owner: 'FIX-API-004',
      },
    ]);
  });

  test('rejects a category outside the twelve, at compile time and at runtime', () => {
    const error = capture(() =>
      defineError({
        ...SCOPE_VERSION_CONFLICT,
        // @ts-expect-error a category must be one of ERROR_CATEGORIES
        category: 'RATE_LIMIT',
      }),
    );
    expect(error.findings.map((finding) => finding.code)).toEqual(['TAXONOMY_CATEGORY_UNKNOWN']);
    expect(error.findings[0]?.errorCode).toBe('SCOPE_VERSION_CONFLICT');
    expect(error.findings[0]?.message).toContain('AUTH, VALIDATION, POLICY');
  });

  test('rejects a status outside the error statuses, at compile time and at runtime', () => {
    const error = capture(() =>
      defineError({
        ...SCOPE_VERSION_CONFLICT,
        // @ts-expect-error a status must be one of ERROR_STATUSES
        status: 418,
      }),
    );
    expect(error.findings.map((finding) => finding.code)).toEqual(['TAXONOMY_STATUS_UNSUPPORTED']);
    expect(error.findings[0]?.message).toBe(
      'status must be one of 400, 401, 403, 404, 409, 422, 429, 500, 502, 503',
    );
  });

  test('rejects a non-boolean retryable, a blank message and a missing owner', () => {
    expect(
      capture(() => defineError(raw({ ...SCOPE_VERSION_CONFLICT, retryable: 'yes' }))).findings.map(
        (finding) => finding.code,
      ),
    ).toEqual(['TAXONOMY_RETRYABLE_INVALID']);
    for (const message of ['', '   ', undefined, 42]) {
      expect(
        capture(() => defineError(raw({ ...SCOPE_VERSION_CONFLICT, message }))).findings.map(
          (finding) => finding.code,
        ),
      ).toEqual(['TAXONOMY_MESSAGE_EMPTY']);
    }
    for (const owner of ['', ' ', undefined]) {
      const error = capture(() => defineError(raw({ ...SCOPE_VERSION_CONFLICT, owner })));
      expect(error.findings.map((finding) => finding.code)).toEqual(['TAXONOMY_OWNER_MISSING']);
      expect(error.findings[0]?.owner).toBeUndefined();
    }
    expect(() =>
      // @ts-expect-error owner is required
      defineError({ code: 'X', category: 'INTERNAL', status: 500, retryable: false, message: 'x' }),
    ).toThrow(ErrorDefinitionError);
  });

  test('reports every problem of one definition together, in one error', () => {
    const error = capture(() =>
      defineError(
        raw({
          code: 'bad code',
          category: 'nope',
          status: 200,
          retryable: 1,
          message: '',
          owner: '',
        }),
      ),
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ErrorDefinitionError');
    expect(error.findings.map((finding) => finding.code)).toEqual([
      'TAXONOMY_CODE_INVALID',
      'TAXONOMY_CATEGORY_UNKNOWN',
      'TAXONOMY_STATUS_UNSUPPORTED',
      'TAXONOMY_RETRYABLE_INVALID',
      'TAXONOMY_MESSAGE_EMPTY',
      'TAXONOMY_OWNER_MISSING',
    ]);
    expect(error.findings.every((finding) => finding.errorCode === '*')).toBe(true);
    expect(error.message).toMatch(/^error definition invalid \(6 findings\)\n/);
    for (const finding of error.findings) {
      expect(error.message).toContain(`  ${formatTaxonomyFinding(finding)}`);
    }
  });

  test('rejects a value that is not an object at all', () => {
    for (const input of [undefined, null, 'SCOPE_VERSION_CONFLICT', 409, []]) {
      const error = capture(() => defineError(raw(input)));
      expect(error.findings).toEqual([
        {
          code: 'TAXONOMY_CODE_INVALID',
          errorCode: '*',
          message:
            'a definition is an object with code, category, status, retryable, message and owner',
          owner: undefined,
        },
      ]);
    }
  });
});

describe('ErrorDefinitionError', () => {
  const finding: TaxonomyFinding = {
    code: 'TAXONOMY_DUPLICATE_CODE',
    errorCode: 'SCOPE_VERSION_CONFLICT',
    message: 'code is already defined in this catalog by FIX-API-004',
    owner: 'FIX-SVC-000',
  };

  test('the taxonomy codes are stable and frozen', () => {
    expect(TAXONOMY_CODES).toEqual([
      'TAXONOMY_CODE_INVALID',
      'TAXONOMY_CATEGORY_UNKNOWN',
      'TAXONOMY_STATUS_UNSUPPORTED',
      'TAXONOMY_RETRYABLE_INVALID',
      'TAXONOMY_MESSAGE_EMPTY',
      'TAXONOMY_OWNER_MISSING',
      'TAXONOMY_DUPLICATE_CODE',
    ]);
    expect(Object.isFrozen(TAXONOMY_CODES)).toBe(true);
  });

  test('formats a finding as code, error code, message and owner', () => {
    expect(formatTaxonomyFinding(finding)).toBe(
      'TAXONOMY_DUPLICATE_CODE [SCOPE_VERSION_CONFLICT]: code is already defined in this catalog by FIX-API-004 (owner FIX-SVC-000)',
    );
    expect(formatTaxonomyFinding({ ...finding, owner: undefined })).toBe(
      'TAXONOMY_DUPLICATE_CODE [SCOPE_VERSION_CONFLICT]: code is already defined in this catalog by FIX-API-004',
    );
  });

  test('uses the singular for one finding and carries frozen copies', () => {
    const error = new ErrorDefinitionError([finding]);
    expect(error.message).toBe(
      `error definition invalid (1 finding)\n  ${formatTaxonomyFinding(finding)}`,
    );
    expect(Object.isFrozen(error.findings)).toBe(true);
    expect(error.findings[0]).not.toBe(finding);
    expect(Object.isFrozen(error.findings[0])).toBe(true);
  });
});
