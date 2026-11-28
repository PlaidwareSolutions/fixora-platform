import type { EventEnvelope } from '@fixora/event-types';
import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { consumeOnce } from '@fixora/platform-idempotency';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { createClaimOpenedConsumer } from './claim-opened-consumer.js';

/**
 * FIX-RISK-009 decision D-13 (W6-C6) on PostgreSQL: Supply's CLAIM_OPENED consumer, run the way the
 * consumer runner runs it (`consumeOnce` in one transaction), applies once and is a duplicate after;
 * it writes no row in any `supply` table, so no eligibility or other consequence can follow from it.
 */

function envelope(eventId = newId()): EventEnvelope {
  return {
    event_id: eventId,
    event_type: 'fixora.trust_risk.claim_opened',
    event_version: 1,
    aggregate_type: 'Claim',
    aggregate_id: newId(),
    occurred_at: '2026-11-27T12:00:00.000Z',
    recorded_at: '2026-11-27T12:00:00.100Z',
    actor_type: 'user',
    actor_id: newId(),
    market_id: null,
    correlation_id: newId(),
    causation_id: null,
    payload: {
      claim_id: newId(),
      work_order_id: newId(),
      service_request_id: newId(),
      incident_id: null,
      status: 'OPEN',
    },
    metadata: { producer: 'trust-risk', schema: 'fixora.trust_risk.claim_opened.v1' },
  };
}

describe('FIX-RISK-009 D-13: supply.claim-opened against the database', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const consumer = createClaimOpenedConsumer();
  const deliver = (event: EventEnvelope) =>
    db().transaction((tx) =>
      consumeOnce(tx, { consumer: consumer.name, event }, (inner) => consumer.handle(inner, event)),
    );

  /** The row count of every `supply` table (the unit test proves the handler never touches its transaction). */
  const counts = async (): Promise<Record<string, number>> =>
    db().transaction(async (tx) => {
      const tables = (
        await tx.query<{ name: string }>(
          "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = 'supply' ORDER BY tablename",
        )
      ).rows.map((row) => row.name);
      const result: Record<string, number> = {};
      for (const table of tables) {
        const row = (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0];
        result[table] = Number(row?.n ?? 0);
      }
      return result;
    });

  test('a delivery is applied once (the handler reports skipped), a redelivery is a duplicate, and nothing in supply changes', async () => {
    const before = await counts();
    expect(Object.keys(before).length).toBeGreaterThan(5);
    const event = envelope();
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'skipped' });
    expect(await deliver(event)).toEqual({ outcome: 'duplicate' });
    expect(await counts()).toEqual(before);
  });
});
