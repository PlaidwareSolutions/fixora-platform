import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'AppError',
      'ERROR_CATEGORIES',
      'ERROR_STATUSES',
      'ErrorDefinitionError',
      'INTERNAL_UNEXPECTED',
      'TAXONOMY_CODES',
      'createErrorCatalog',
      'defineError',
      'formatTaxonomyFinding',
      'isAppError',
      'isErrorCategory',
      'isErrorCode',
      'isErrorEnvelope',
      'isErrorMeta',
      'isErrorStatus',
      'toAppError',
      'toErrorResponse',
    ]);
  });
});
