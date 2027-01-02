import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';

import { envelopeFromRow } from './dispatch.js';
import { READ_MATCHING_EVENT_SQL } from './dispatch-sql.js';
import { assertTransaction } from './failures.js';

/**
 * The stored event a delivered job names, or `undefined` when the outbox holds none with the same
 * id, type, version, aggregate and payload. Redis is non-authoritative: a consumer works with the
 * envelope this read returns, never with the job's own copy. `payload_json` is jsonb, so the
 * comparison is semantic (key order and number formatting do not matter), which is what the
 * dispatcher's JSON round trip needs. Published or not: a job can arrive before its row is marked.
 */
export async function readMatchingEvent(
  tx: Transaction,
  delivered: EventEnvelope,
): Promise<EventEnvelope | undefined> {
  assertTransaction(tx, 'readMatchingEvent');
  const result = await tx.query(READ_MATCHING_EVENT_SQL, [
    delivered.event_id,
    delivered.event_type,
    delivered.event_version,
    delivered.aggregate_type,
    delivered.aggregate_id,
    JSON.stringify(delivered.payload),
  ]);
  const row = result.rows[0];
  return row === undefined
    ? undefined
    : envelopeFromRow(row as unknown as Parameters<typeof envelopeFromRow>[0]);
}
