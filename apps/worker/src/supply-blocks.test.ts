import { describe, expect, test } from 'vitest';

import { createEligibilityBlockPort } from './supply-blocks.js';

/*
 * FIX-RISK-010 D-9 and D-14: the adapter that feeds Supply's `EligibilityBlockPort` from Trust &
 * Risk's block reader. It asks for the technician and its contractor in one read, passes `CLEAR` and
 * `BLOCKED` through and turns anything else, a rejection included, into `UNKNOWN`, so an unreadable
 * state refuses (Supply's pure check treats BLOCKED and UNKNOWN both as a problem). `fixora-api`
 * holds the same mapping and the same tests (`apps/api/src/composition/supply-blocks.test.ts`).
 */

const SUBJECT = {
  technicianId: '5e7d1c2b-3a4f-4b6c-9d8e-000000005121',
  contractorId: '5e7d1c2b-3a4f-4b6c-9d8e-000000005111',
};

describe('FIX-RISK-010 the Supply block adapter of fixora-worker', () => {
  test('asks for the technician and the contractor in one read', async () => {
    const asked: unknown[] = [];
    const adapter = createEligibilityBlockPort({
      stateOf: (request) => {
        asked.push(request);
        return Promise.resolve({ state: 'CLEAR', reasonCodes: [] });
      },
    });
    expect(await adapter.blockStateOf(SUBJECT)).toBe('CLEAR');
    expect(asked).toEqual([
      {
        subjects: [
          { type: 'technician', id: SUBJECT.technicianId },
          { type: 'contractor', id: SUBJECT.contractorId },
        ],
      },
    ]);
  });

  test.each([
    ['CLEAR', 'CLEAR'],
    ['BLOCKED', 'BLOCKED'],
    ['UNKNOWN', 'UNKNOWN'],
    ['clear', 'UNKNOWN'],
    ['', 'UNKNOWN'],
    [undefined, 'UNKNOWN'],
  ])('the reader answer %s is the port answer %s', async (state, expected) => {
    const adapter = createEligibilityBlockPort({
      stateOf: () => Promise.resolve({ state, reasonCodes: [] } as never),
    });
    expect(await adapter.blockStateOf(SUBJECT)).toBe(expected);
  });

  test('a rejection is UNKNOWN, never CLEAR', async () => {
    const adapter = createEligibilityBlockPort({
      stateOf: () => Promise.reject(new Error('trust and risk is down')),
    });
    expect(await adapter.blockStateOf(SUBJECT)).toBe('UNKNOWN');
  });

  test('a throw before the promise is UNKNOWN too', async () => {
    const adapter = createEligibilityBlockPort({
      stateOf: () => {
        throw new Error('synchronous failure');
      },
    });
    expect(await adapter.blockStateOf(SUBJECT)).toBe('UNKNOWN');
  });
});
