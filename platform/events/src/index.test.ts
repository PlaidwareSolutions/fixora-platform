import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CONTRACTS_DIRECTORY',
      'CONTRACT_FINDING_CODES',
      'EVENT_CONTRACT_VIOLATION',
      'EVENT_ISSUE_CODES',
      'EVENT_TYPE_PATTERN',
      'EventContractsError',
      'REGISTRY_FILE',
      'REGISTRY_SCHEMA_FILE',
      'assembleEventContracts',
      'assertValidEvent',
      'expectedEventType',
      'findRepositoryRoot',
      'formatContractFinding',
      'loadEventContracts',
      'validateEvent',
    ]);
    expect(entry.EVENT_CONTRACT_VIOLATION.category).toBe('INTERNAL');
    expect(entry.EVENT_CONTRACT_VIOLATION.owner).toBe('FIX-EVT-001');
  });

  test('the testing entry exposes the fixture builder and its two schema copies, and nothing of the root', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'FIXTURE_ENVELOPE_SCHEMA',
      'FIXTURE_REGISTRY_SCHEMA',
      'createFixtureEventContracts',
    ]);
    expect('createFixtureEventContracts' in entry).toBe(false);
  });
});
