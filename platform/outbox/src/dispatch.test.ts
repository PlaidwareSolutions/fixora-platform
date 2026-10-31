import { describe, expect, test } from 'vitest';

import {
  claimDueEvents,
  envelopeFromRow,
  markPublished,
  parkEvent,
  readDispatchFailures,
  recordDispatchFailure,
  retryParked,
} from './dispatch.js';
import {
  CLAIM_DUE_EVENTS_SQL,
  MARK_PUBLISHED_SQL,
  PARK_EVENT_SQL,
  READ_DISPATCH_FAILURES_SQL,
  RECORD_DISPATCH_FAILURE_SQL,
  RESOLVE_JOB_FAILURE_SQL,
  RETRY_PARKED_SQL,
} from './dispatch-sql.js';
import { createRecordingTransaction } from './testing.js';

const ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001';
const NOW = new Date('2026-10-31T12:00:00.000Z');
const row = {
  id: ID,
  event_type: 'fixora.customer_identity.consent_granted',
  event_version: 1,
  aggregate_type: 'User',
  aggregate_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
  payload_json: {
    user_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
    consent_type: 'marketing_email',
  },
  metadata_json: {
    producer: 'customer-identity',
    schema: 'fixora.customer_identity.consent_granted.v1',
  },
  occurred_at: new Date('2026-10-31T09:15:00.000Z'),
  recorded_at: new Date('2026-10-31T09:15:00.250Z'),
  correlation_id: '7c1d3e5f-2a4b-4c6d-8e0f-00000000e100',
  causation_id: null,
  market_id: null,
  actor_type: 'homeowner',
  actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e020',
  attempt_count: 2,
  last_error: 'QUEUE_PUBLISH_FAILED',
  next_attempt_at: new Date('2026-10-31T11:59:00.000Z'),
};

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('the row to envelope mapping', () => {
  test('rebuilds exactly the stored envelope with RFC 3339 UTC times and frozen objects', () => {
    const envelope = envelopeFromRow(row);
    expect(envelope).toEqual({
      event_id: ID,
      event_type: row.event_type,
      event_version: 1,
      aggregate_type: 'User',
      aggregate_id: row.aggregate_id,
      occurred_at: '2026-10-31T09:15:00.000Z',
      recorded_at: '2026-10-31T09:15:00.250Z',
      actor_type: 'homeowner',
      actor_id: row.actor_id,
      market_id: null,
      correlation_id: row.correlation_id,
      causation_id: null,
      payload: row.payload_json,
      metadata: row.metadata_json,
    });
    expect(Object.isFrozen(envelope)).toBe(true);
    expect(Object.isFrozen(envelope.payload)).toBe(true);
    expect(() => envelopeFromRow({ ...row, payload_json: 'text' })).toThrow(TypeError);
    expect(() => envelopeFromRow({ ...row, occurred_at: 'yesterday' })).toThrow(TypeError);
  });
});

describe('the dispatch row operations', () => {
  test('claimDueEvents sends the claim with the clock and limit and maps the rows', async () => {
    const { tx, calls } = createRecordingTransaction({ rows: [row] });
    const claimed = await claimDueEvents(tx, { now: NOW, limit: 50 });
    expect(calls).toEqual([{ sql: CLAIM_DUE_EVENTS_SQL, params: [NOW.toISOString(), 50] }]);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ attemptCount: 2, lastError: 'QUEUE_PUBLISH_FAILED' });
    expect(claimed[0]?.nextAttemptAt?.toISOString()).toBe('2026-10-31T11:59:00.000Z');
    expect(claimed[0]?.envelope.event_id).toBe(ID);
    expect(Object.isFrozen(claimed)).toBe(true);
  });

  test('markPublished, recordDispatchFailure, parkEvent and retryParked send their statements and report the row count', async () => {
    const one = createRecordingTransaction({ rowCount: 1 });
    expect(await markPublished(one.tx, ID, NOW)).toBe(true);
    expect(
      await recordDispatchFailure(one.tx, ID, { code: 'QUEUE_PUBLISH_FAILED', nextAttemptAt: NOW }),
    ).toBe(true);
    expect(await parkEvent(one.tx, ID, { code: 'UNKNOWN', parkedAt: NOW })).toBe(true);
    expect(await retryParked(one.tx, ID)).toBe(true);
    expect(one.calls.map((c) => c.sql)).toEqual([
      MARK_PUBLISHED_SQL,
      RECORD_DISPATCH_FAILURE_SQL,
      PARK_EVENT_SQL,
      RETRY_PARKED_SQL,
      RESOLVE_JOB_FAILURE_SQL,
    ]);
    expect(one.calls[0]?.params).toEqual([ID, NOW.toISOString()]);
    expect(one.calls[1]?.params).toEqual([ID, 'QUEUE_PUBLISH_FAILED', NOW.toISOString()]);
    expect(one.calls[2]?.params).toEqual([ID, 'UNKNOWN', NOW.toISOString()]);
    expect(one.calls[4]?.params).toEqual(['outbox-dispatch', ID]);
    const none = createRecordingTransaction({ rowCount: 0 });
    expect(await markPublished(none.tx, ID, NOW)).toBe(false);
    expect(await retryParked(none.tx, ID)).toBe(false);
    expect(none.calls).toHaveLength(2); // no resolve when nothing was parked
  });

  test('readDispatchFailures maps the visibility rows', async () => {
    const { tx, calls } = createRecordingTransaction({
      rows: [
        {
          id: ID,
          event_type: row.event_type,
          attempt_count: 3,
          last_error: 'QUEUE_PUBLISH_FAILED',
          next_attempt_at: null,
          parked_at: NOW,
          recorded_at: row.recorded_at,
          correlation_id: row.correlation_id,
        },
      ],
    });
    const failures = await readDispatchFailures(tx, { limit: 10 });
    expect(calls[0]).toEqual({ sql: READ_DISPATCH_FAILURES_SQL, params: [10] });
    expect(failures[0]).toMatchObject({
      eventId: ID,
      attemptCount: 3,
      lastError: 'QUEUE_PUBLISH_FAILED',
      nextAttemptAt: null,
      parkedAt: NOW,
    });
  });

  test('refuses a bad transaction, event id, code, date or limit before any statement', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    expect(await rejection(claimDueEvents({} as never, { now: NOW, limit: 1 }))).toBeInstanceOf(
      TypeError,
    );
    expect(await rejection(claimDueEvents(tx, { now: new Date('nope'), limit: 1 }))).toBeInstanceOf(
      TypeError,
    );
    expect(await rejection(claimDueEvents(tx, { now: NOW, limit: 0 }))).toBeInstanceOf(TypeError);
    expect(await rejection(claimDueEvents(tx, { now: NOW, limit: 1001 }))).toBeInstanceOf(
      TypeError,
    );
    expect(await rejection(markPublished(tx, 'evt-1', NOW))).toBeInstanceOf(TypeError);
    expect(await rejection(markPublished(tx, ID.toUpperCase(), NOW))).toBeInstanceOf(TypeError);
    expect(
      await rejection(recordDispatchFailure(tx, ID, { code: 'failed: boom', nextAttemptAt: NOW })),
    ).toBeInstanceOf(TypeError);
    expect(
      await rejection(
        recordDispatchFailure(tx, ID, { code: 'UNKNOWN', nextAttemptAt: 'later' as never }),
      ),
    ).toBeInstanceOf(TypeError);
    expect(await rejection(parkEvent(tx, ID, { code: '', parkedAt: NOW }))).toBeInstanceOf(
      TypeError,
    );
    expect(await rejection(readDispatchFailures(tx, { limit: -1 }))).toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });
});
