import { describe, expect, test } from 'vitest';

import {
  RECORDED_EVENT_TYPES_LIMIT,
  readNewestRecordedEventOfTypes,
  readRecordedEventsOfTypes,
} from './recorded-events.js';
import { createRecordingTransaction } from './testing.js';

const ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e101';
const MARKET = '0f6a9a3e-6c2b-4f0e-9b1a-00000000a101';
const TYPES = [
  'fixora.diagnosis_ai.safety_escalated',
  'fixora.marketplace_fulfillment.job_offered',
];
const at = new Date('2026-12-01T12:00:00.123Z');

describe('FIX-INT-004 D-6: the replay read of recorded events', () => {
  test('starts at the epoch and the nil uuid, resumes after a position, and returns only the reference, type, instant and market', async () => {
    const { tx, calls } = createRecordingTransaction({
      rows: [
        {
          id: ID,
          event_type: TYPES[0],
          occurred_at: at,
          market_id: MARKET,
          payload_json: { user_id: 'never read' },
        },
      ],
    });
    const first = await readRecordedEventsOfTypes(tx, { eventTypes: TYPES, limit: 10 });
    expect(first).toEqual([{ eventId: ID, eventType: TYPES[0], occurredAt: at, marketId: MARKET }]);
    expect(calls[0]?.params).toEqual([
      TYPES,
      '1970-01-01T00:00:00.000Z',
      '00000000-0000-0000-0000-000000000000',
      10,
    ]);
    await readRecordedEventsOfTypes(tx, {
      eventTypes: TYPES,
      after: { occurredAt: at, eventId: ID },
      limit: 5,
    });
    expect(calls[1]?.params).toEqual([TYPES, at.toISOString(), ID, 5]);
    // the statement names no payload, actor or metadata column, and changes nothing
    expect(calls[0]?.sql).toMatch(
      /^SELECT id, event_type, date_trunc\('milliseconds', occurred_at\)/,
    );
    expect(calls[0]?.sql).not.toMatch(/payload|metadata|actor|UPDATE|DELETE|INSERT/);
    expect(calls[0]?.sql).not.toMatch(/published_at/);
  });

  test('the newest event of the types, or undefined when there is none', async () => {
    const some = createRecordingTransaction({ rows: [{ id: ID, occurred_at: at.toISOString() }] });
    expect(await readNewestRecordedEventOfTypes(some.tx, { eventTypes: TYPES })).toEqual({
      eventId: ID,
      occurredAt: at,
    });
    expect(some.calls[0]?.params).toEqual([TYPES]);
    const none = createRecordingTransaction({ rows: [] });
    expect(await readNewestRecordedEventOfTypes(none.tx, { eventTypes: TYPES })).toBeUndefined();
  });

  test('refuses a non-transaction, malformed event types, a bad limit, a bad position and an unreadable instant', async () => {
    const { tx, calls } = createRecordingTransaction();
    const read = (options: unknown, on: unknown = tx) =>
      readRecordedEventsOfTypes(on as never, options as never);
    await expect(read({ eventTypes: TYPES, limit: 1 }, {})).rejects.toThrow(/tx must be/);
    for (const eventTypes of [
      [],
      'fixora.a.b',
      ['SAFETY_ESCALATED'],
      ["fixora.a.b'; DROP"],
      Array.from({ length: RECORDED_EVENT_TYPES_LIMIT + 1 }, (_, i) => `fixora.a.b${String(i)}`),
    ]) {
      await expect(read({ eventTypes, limit: 1 })).rejects.toThrow(/eventTypes must be/);
      await expect(
        readNewestRecordedEventOfTypes(tx, { eventTypes: eventTypes as never }),
      ).rejects.toThrow(/eventTypes must be/);
    }
    await expect(read({ eventTypes: TYPES, limit: 0 })).rejects.toThrow(/limit/);
    await expect(read({ eventTypes: TYPES, limit: 1001 })).rejects.toThrow(/limit/);
    await expect(
      read({ eventTypes: TYPES, limit: 1, after: { occurredAt: at, eventId: 'x' } }),
    ).rejects.toThrow(/after must hold/);
    await expect(
      read({ eventTypes: TYPES, limit: 1, after: { occurredAt: new Date(NaN), eventId: ID } }),
    ).rejects.toThrow(/after must hold/);
    expect(calls).toEqual([]);
    const bad = createRecordingTransaction({
      rows: [{ id: ID, event_type: TYPES[0], occurred_at: 'yesterday', market_id: null }],
    });
    await expect(read({ eventTypes: TYPES, limit: 1 }, bad.tx)).rejects.toThrow(
      /occurred_at is not a timestamp/,
    );
  });
});
