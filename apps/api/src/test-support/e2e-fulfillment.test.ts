import type { Database } from '@fixora/platform-database';
import { describe, expect, it } from 'vitest';

import { seedFulfillmentWorld } from './e2e-fulfillment.js';

/**
 * FIX-SVC-008 Part B (lead rulings 5 and 6, way (a), condition C-2): the E2E seed carries an existing
 * diagnostic case into the request only when the Diagnosis owner's query places that case on the
 * seeded property; any other case is refused before a transaction opens. No database: the stub
 * fails the test if a refused seed ever opens a transaction.
 */
const PROPERTY = '11111111-1111-4111-8111-111111111111';
const OTHER_PROPERTY = '22222222-2222-4222-8222-222222222222';
const CASE = '33333333-3333-4333-8333-333333333333';
const BASE = {
  contractorId: '44444444-4444-4444-8444-444444444444',
  subjects: [],
  credentialCode: 'FIXTURE',
  expiresInSeconds: 60,
} as const;

/** A database whose transaction records every statement and answers one row for each. */
function recording(): { database: Database; transactions: () => number; inserts: unknown[][] } {
  let opened = 0;
  const inserts: unknown[][] = [];
  const tx = {
    query: (text: string, params: readonly unknown[] = []) => {
      if (text.includes('INSERT INTO fulfillment.service_requests')) inserts.push([...params]);
      return Promise.resolve({ rows: [{ id: 'row', user_id: 'user' }] });
    },
  };
  const database = {
    transaction: <T>(work: (t: typeof tx) => Promise<T>) => {
      opened += 1;
      return work(tx);
    },
  } as unknown as Database;
  return { database, transactions: () => opened, inserts };
}

/** A database that fails the test if a transaction is ever opened. */
const untouchable = {
  transaction: () => {
    throw new Error('a refused seed opened a transaction');
  },
} as unknown as Database;

describe('seedFulfillmentWorld: the optional diagnostic case (FIX-SVC-008 Part B, C-2)', () => {
  it('seedFulfillmentWorld refuses a diagnostic_case_id whose property is not the seeded property', async () => {
    const refused = /seedFulfillmentWorld: the diagnostic case is not on the seeded property/;
    const asked: string[] = [];
    const reader = (answer: string | undefined) => (id: string) => {
      asked.push(id);
      return Promise.resolve(answer);
    };
    // another property's case
    await expect(
      seedFulfillmentWorld(untouchable, {
        ...BASE,
        propertyId: PROPERTY,
        diagnosticCaseId: CASE,
        caseProperty: reader(OTHER_PROPERTY),
      }),
    ).rejects.toThrow(refused);
    // a case id with no seeded property
    await expect(
      seedFulfillmentWorld(untouchable, {
        ...BASE,
        diagnosticCaseId: CASE,
        caseProperty: reader(PROPERTY),
      }),
    ).rejects.toThrow(refused);
    // an unknown case
    await expect(
      seedFulfillmentWorld(untouchable, {
        ...BASE,
        propertyId: PROPERTY,
        diagnosticCaseId: CASE,
        caseProperty: reader(undefined),
      }),
    ).rejects.toThrow(refused);
    // no reader of the case's property
    await expect(
      seedFulfillmentWorld(untouchable, { ...BASE, propertyId: PROPERTY, diagnosticCaseId: CASE }),
    ).rejects.toThrow(refused);
    expect(asked).toEqual([CASE, CASE]);
  });

  it('a diagnostic_case_id on the seeded property is carried into the request insert, and its absence keeps a random id', async () => {
    const carried = recording();
    await seedFulfillmentWorld(carried.database, {
      ...BASE,
      propertyId: PROPERTY,
      diagnosticCaseId: CASE,
      caseProperty: () => Promise.resolve(PROPERTY.toUpperCase()),
    });
    expect(carried.transactions()).toBe(1);
    expect(carried.inserts).toHaveLength(1);
    // (id, requester, property, case, trade, zip, region)
    expect(carried.inserts[0]?.[2]).toBe(PROPERTY);
    expect(carried.inserts[0]?.[3]).toBe(CASE);

    const plain = recording();
    await seedFulfillmentWorld(plain.database, { ...BASE, propertyId: PROPERTY });
    const random = plain.inserts[0]?.[3];
    expect(typeof random).toBe('string');
    expect(random).not.toBe(CASE);
    expect(random).toMatch(/^[0-9a-f-]{36}$/);
  });
});
