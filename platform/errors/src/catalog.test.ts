import { describe, expect, test } from 'vitest';

import { createErrorCatalog } from './catalog.js';
import {
  type ErrorDefinition,
  ErrorDefinitionError,
  type ErrorDefinitionInput,
  defineError,
} from './definition.js';
import { INTERNAL_UNEXPECTED } from './normalize.js';

const scopeConflictInput: ErrorDefinitionInput = {
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-API-004',
};
const scopeConflict = defineError(scopeConflictInput);

const providerTimeoutInput: ErrorDefinitionInput = {
  code: 'PROVIDER_TIMEOUT',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'A provider did not answer in time.',
  owner: 'FIX-PLAT-008',
};
const providerTimeout = defineError(providerTimeoutInput);

describe('createErrorCatalog', () => {
  test('composes definitions from several packages, in order, frozen, with lookup by code', () => {
    const catalog = createErrorCatalog([INTERNAL_UNEXPECTED, scopeConflict, providerTimeout]);
    expect(catalog.codes).toEqual([
      'INTERNAL_UNEXPECTED',
      'SCOPE_VERSION_CONFLICT',
      'PROVIDER_TIMEOUT',
    ]);
    expect(catalog.definitions).toEqual([INTERNAL_UNEXPECTED, scopeConflict, providerTimeout]);
    expect(catalog.get('PROVIDER_TIMEOUT')).toBe(providerTimeout);
    expect(catalog.has('PROVIDER_TIMEOUT')).toBe(true);
    expect(catalog.get('PROVIDER_TIMEOUT_X')).toBeUndefined();
    expect(catalog.has('provider_timeout')).toBe(false);
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog.codes)).toBe(true);
    expect(Object.isFrozen(catalog.definitions)).toBe(true);
  });

  test('an empty catalog is valid', () => {
    const catalog = createErrorCatalog([]);
    expect(catalog.codes).toEqual([]);
    expect(catalog.has('INTERNAL_UNEXPECTED')).toBe(false);
  });

  test('keeps one entry when the same definition object is listed twice', () => {
    const catalog = createErrorCatalog([INTERNAL_UNEXPECTED, scopeConflict, INTERNAL_UNEXPECTED]);
    expect(catalog.codes).toEqual(['INTERNAL_UNEXPECTED', 'SCOPE_VERSION_CONFLICT']);
  });

  test('rejects two distinct definitions with the same code (TAXONOMY_DUPLICATE_CODE)', () => {
    const competing = defineError({ ...scopeConflictInput, status: 422, owner: 'FIX-SVC-000' });
    expect(() => createErrorCatalog([scopeConflict, competing])).toThrow(ErrorDefinitionError);
    expect(() => createErrorCatalog([scopeConflict, competing])).toThrow(
      'TAXONOMY_DUPLICATE_CODE [SCOPE_VERSION_CONFLICT]: code is already defined in this catalog by FIX-API-004 (owner FIX-SVC-000)',
    );
  });

  test('rejects a hand-built object that never passed defineError', () => {
    const forged = {
      code: 'forged',
      category: 'INTERNAL',
      status: 500,
      retryable: false,
      message: 'x',
      owner: 'FIX-PLAT-003',
      description: undefined,
    } as ErrorDefinition;
    expect(() => createErrorCatalog([INTERNAL_UNEXPECTED, forged])).toThrow(
      'TAXONOMY_CODE_INVALID [*]',
    );
  });

  test('reports every problem of the composition together', () => {
    const competing = defineError({ ...providerTimeoutInput, owner: 'FIX-DATA-004' });
    const forged = { code: 'X' } as ErrorDefinition;
    let caught: unknown;
    try {
      createErrorCatalog([providerTimeout, forged, competing]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ErrorDefinitionError);
    const { findings } = caught as ErrorDefinitionError;
    expect(findings.map((finding) => finding.code)).toEqual([
      'TAXONOMY_CATEGORY_UNKNOWN',
      'TAXONOMY_STATUS_UNSUPPORTED',
      'TAXONOMY_RETRYABLE_INVALID',
      'TAXONOMY_MESSAGE_EMPTY',
      'TAXONOMY_OWNER_MISSING',
      'TAXONOMY_DUPLICATE_CODE',
    ]);
  });
});
