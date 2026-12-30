import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'MAX_PROVIDER_LABEL_LENGTH',
      'NEVER_CANCELLED',
      'PROVIDER_ERRORS',
      'PROVIDER_FAILURE_OUTCOME',
      'PROVIDER_INVALID_RESPONSE',
      'PROVIDER_OUTCOME_UNKNOWN',
      'PROVIDER_REJECTED',
      'PROVIDER_UNAVAILABLE',
      'accessRefusedFailure',
      'isAccessRefused',
      'isProviderFailure',
      'isProviderLabel',
      'providerFailure',
      'providerOutcome',
    ]);
    expect(Object.isFrozen(entry.NEVER_CANCELLED)).toBe(true);
    expect(entry.NEVER_CANCELLED).toEqual({ aborted: false });
  });

  test('the testing entry exposes exactly the fake and its two outcome builders, and nothing of the root', () => {
    expect(Object.keys(testing).sort()).toEqual(['createScriptedFake', 'fail', 'succeed']);
    expect('createScriptedFake' in entry).toBe(false);
  });
});
