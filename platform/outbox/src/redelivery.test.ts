import { describe, expect, test } from 'vitest';

import {
  EVENT_REDELIVERY_MARGIN_MS,
  completeEventRedelivery,
  isPastRedeliveryDeadline,
  isRedeliveryConsumerName,
  readPendingEventRedeliveries,
  redeliveryAnchor,
  redeliveryDeadline,
  requestEventRedelivery,
} from './redelivery.js';
import { createRecordingTransaction } from './testing.js';

const EVENT = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001';
const USER = '0f6a9a3e-6c2b-4f0e-9b1a-00000000b001';
const REQ = '0f6a9a3e-6c2b-4f0e-9b1a-00000000c001';
const WINDOW = { years: 0, days: 30 };
const published = new Date('2026-11-01T00:00:00.000Z');
const HOUR = 3_600_000;

describe('G-PLAT-EVT-REDELIVER-1 D-6: the redelivery deadline', () => {
  test('is the marker window after publication less one hour; none while the class is deferred', () => {
    expect(EVENT_REDELIVERY_MARGIN_MS).toBe(HOUR);
    expect(redeliveryDeadline(published, WINDOW)?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(redeliveryDeadline(published, { years: 1, days: 0 })?.toISOString()).toBe(
      '2027-10-31T23:00:00.000Z',
    );
    expect(redeliveryDeadline(published, null)).toBeNull();
  });

  test('refuses at and after the deadline, accepts before it; never refuses with no window', () => {
    const deadline = new Date('2026-11-30T23:00:00.000Z');
    expect(isPastRedeliveryDeadline(published, new Date(deadline.getTime() - 1), WINDOW)).toBe(
      false,
    );
    expect(isPastRedeliveryDeadline(published, deadline, WINDOW)).toBe(true);
    expect(isPastRedeliveryDeadline(published, new Date('2030-01-01T00:00:00Z'), null)).toBe(false);
  });

  test('M-1: the anchor is the earlier of recorded_at and published_at', () => {
    const recorded = new Date('2026-11-01T00:00:00.000Z');
    const late = new Date('2026-11-20T00:00:00.000Z');
    expect(redeliveryAnchor(recorded, late)).toBe(recorded);
    expect(redeliveryAnchor(late, recorded)).toBe(recorded);
    expect(() => redeliveryAnchor(new Date('x'), late)).toThrow(TypeError);
  });

  test('n-1: years are added as PostgreSQL adds them (Feb 29 plus one year is Feb 28), then days', () => {
    const leap = new Date('2028-02-29T10:00:00.000Z');
    expect(redeliveryDeadline(leap, { years: 1, days: 0 }, 0)?.toISOString()).toBe(
      '2029-02-28T10:00:00.000Z',
    );
    expect(redeliveryDeadline(leap, { years: 4, days: 0 }, 0)?.toISOString()).toBe(
      '2032-02-29T10:00:00.000Z',
    );
    expect(
      redeliveryDeadline(
        new Date('2026-01-31T00:00:00.000Z'),
        { years: 1, days: 30 },
        0,
      )?.toISOString(),
    ).toBe('2027-03-02T00:00:00.000Z');
  });

  test('refuses a malformed window, date or margin', () => {
    expect(() => redeliveryDeadline(new Date('x'), WINDOW)).toThrow(TypeError);
    expect(() => redeliveryDeadline(published, { years: 0, days: 0 })).toThrow(TypeError);
    expect(() => redeliveryDeadline(published, { years: -1, days: 2 })).toThrow(TypeError);
    expect(() => redeliveryDeadline(published, WINDOW, -1)).toThrow(TypeError);
  });
});

describe('isRedeliveryConsumerName', () => {
  test('is the consumeOnce consumer grammar', () => {
    expect(isRedeliveryConsumerName('commerce.claim-closed')).toBe(true);
    expect(isRedeliveryConsumerName('commerce')).toBe(false);
    expect(isRedeliveryConsumerName('Commerce.claim')).toBe(false);
    expect(isRedeliveryConsumerName(`a.${'b'.repeat(99)}`)).toBe(false);
    expect(isRedeliveryConsumerName(7)).toBe(false);
  });
});

describe('requestEventRedelivery', () => {
  const input = {
    eventId: EVENT,
    consumer: 'commerce.claim-closed',
    requestedByUserId: USER,
    now: new Date('2026-11-10T00:00:00.000Z'),
    markerWindow: WINDOW,
  };

  test('M-1: an event recorded long before it was marked published is refused from recorded_at + window - margin', async () => {
    const recorded = new Date('2026-10-01T00:00:00.000Z');
    const late = createRecordingTransaction({
      rows: [{ recorded_at: recorded, published_at: new Date('2026-10-25T00:00:00.000Z') }],
    });
    expect(
      await requestEventRedelivery(late.tx, {
        ...input,
        now: new Date('2026-10-30T23:00:00.000Z'),
      }),
    ).toEqual({ outcome: 'expired' });
    expect(late.calls).toHaveLength(1);
    expect(late.calls[0]?.sql).toContain('recorded_at, published_at');
  });

  test('an unknown event, an unpublished one and an expired one write nothing', async () => {
    const none = createRecordingTransaction({ rows: [] });
    expect(await requestEventRedelivery(none.tx, input)).toEqual({ outcome: 'event-not-found' });
    const unpublished = createRecordingTransaction({
      rows: [{ recorded_at: published, published_at: null }],
    });
    expect(await requestEventRedelivery(unpublished.tx, input)).toEqual({
      outcome: 'not-published',
    });
    const old = createRecordingTransaction({
      rows: [{ recorded_at: published, published_at: published }],
    });
    expect(
      await requestEventRedelivery(old.tx, {
        ...input,
        now: new Date('2026-11-30T23:00:00.000Z'),
      }),
    ).toEqual({ outcome: 'expired' });
    for (const run of [none, unpublished, old]) expect(run.calls).toHaveLength(1);
  });

  test('inserts with the pending-key conflict rule and answers the inserted request', async () => {
    // the recording transaction answers the same row to both statements: a row means "inserted"
    const pending = createRecordingTransaction({
      rows: [
        {
          recorded_at: published,
          published_at: published,
          id: REQ,
          event_id: EVENT,
          consumer: 'commerce.claim-closed',
          requested_by_user_id: USER,
          requested_at: '2026-11-30T22:59:59.999Z',
          status: 'REQUESTED',
          outcome_code: null,
          completed_at: null,
        },
      ],
    });
    const result = await requestEventRedelivery(pending.tx, {
      ...input,
      now: new Date('2026-11-30T22:59:59.999Z'),
    });
    expect(pending.calls).toHaveLength(2);
    expect(pending.calls[1]?.sql).toContain(
      "ON CONFLICT (event_id, consumer) WHERE status = 'REQUESTED' DO NOTHING",
    );
    expect(pending.calls[1]?.params).toEqual([
      EVENT,
      'commerce.claim-closed',
      USER,
      '2026-11-30T22:59:59.999Z',
    ]);
    expect(result).toEqual({
      outcome: 'requested',
      redelivery: {
        id: REQ,
        eventId: EVENT,
        consumer: 'commerce.claim-closed',
        requestedByUserId: USER,
        requestedAt: new Date('2026-11-30T22:59:59.999Z'),
        status: 'REQUESTED',
        outcomeCode: null,
        completedAt: null,
      },
    });
  });

  test('refuses malformed input before any statement', async () => {
    const { tx, calls } = createRecordingTransaction();
    await expect(requestEventRedelivery(tx, { ...input, eventId: 'x' })).rejects.toThrow(TypeError);
    await expect(requestEventRedelivery(tx, { ...input, consumer: 'one' })).rejects.toThrow(
      TypeError,
    );
    await expect(
      requestEventRedelivery(tx, { ...input, requestedByUserId: EVENT.toUpperCase() }),
    ).rejects.toThrow(TypeError);
    await expect(
      requestEventRedelivery(tx, { ...input, markerWindow: { years: 0, days: 0 } }),
    ).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});

describe('readPendingEventRedeliveries and completeEventRedelivery', () => {
  test('pages the pending requests oldest first from the epoch', async () => {
    const { tx, calls } = createRecordingTransaction({ rows: [] });
    await readPendingEventRedeliveries(tx, { limit: 20 });
    expect(calls[0]?.sql).toContain("status = 'REQUESTED'");
    expect(calls[0]?.sql).toContain('ORDER BY requested_at, id');
    expect(calls[0]?.params).toEqual([
      '1970-01-01T00:00:00.000Z',
      '00000000-0000-0000-0000-000000000000',
      20,
    ]);
    await expect(readPendingEventRedeliveries(tx, { limit: 0 })).rejects.toThrow(TypeError);
  });

  test('writes an outcome once, pairing the status with its code', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const at = new Date('2026-11-10T00:00:01.000Z');
    expect(
      await completeEventRedelivery(tx, {
        redeliveryId: REQ,
        status: 'DELIVERED',
        outcomeCode: null,
        completedAt: at,
      }),
    ).toBe(true);
    expect(calls[0]?.sql).toContain("AND status = 'REQUESTED'");
    await completeEventRedelivery(tx, {
      redeliveryId: REQ,
      status: 'FAILED',
      outcomeCode: 'DATABASE_UNAVAILABLE',
      completedAt: at,
    });
    expect(calls[1]?.params).toEqual([REQ, 'FAILED', 'DATABASE_UNAVAILABLE', at.toISOString()]);
    for (const bad of [
      { status: 'FAILED', outcomeCode: null },
      { status: 'REFUSED', outcomeCode: 'not a code' },
      { status: 'DELIVERED', outcomeCode: 'UNKNOWN' },
      { status: 'REQUESTED', outcomeCode: null },
    ] as const) {
      await expect(
        completeEventRedelivery(tx, { redeliveryId: REQ, completedAt: at, ...bad } as never),
      ).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(2);
  });
});
