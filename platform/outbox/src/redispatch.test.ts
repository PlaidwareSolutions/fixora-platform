import { describe, expect, test } from 'vitest';

import { readOpenJobFailureKeys, readWatchedEvents, settleRedispatch } from './redispatch.js';
import { createRecordingTransaction } from './testing.js';

const ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001';
const at = new Date('2026-11-04T12:00:00.000Z');
const row = {
  id: ID,
  event_type: 'fixora.home_intelligence.property_created',
  event_version: 1,
  aggregate_type: 'Property',
  aggregate_id: '0f6a9a3e-6c2b-4f0e-9b1a-00000000a001',
  payload_json: { property_id: 'p' },
  metadata_json: {},
  occurred_at: at,
  recorded_at: at,
  correlation_id: 'c1',
  causation_id: null,
  market_id: null,
  actor_type: 'user',
  actor_id: 'u1',
  attempt_count: 0,
  last_error: null,
  next_attempt_at: null,
  published_at: new Date('2026-11-04T12:00:01.000Z'),
};

describe('readWatchedEvents', () => {
  test('starts at the epoch and the nil uuid, resumes after a position, and returns the stored envelope with its publication time', async () => {
    const { tx, calls } = createRecordingTransaction({ rows: [row] });
    const [first] = await readWatchedEvents(tx, { limit: 10 });
    expect(first?.envelope.event_id).toBe(ID);
    expect(first?.envelope.payload).toEqual({ property_id: 'p' });
    expect(first?.publishedAt.toISOString()).toBe('2026-11-04T12:00:01.000Z');
    expect(calls[0]?.params).toEqual([
      '1970-01-01T00:00:00.000Z',
      '00000000-0000-0000-0000-000000000000',
      10,
    ]);
    await readWatchedEvents(tx, { limit: 5, after: { publishedAt: at, eventId: ID } });
    expect(calls[1]?.params).toEqual([at.toISOString(), ID, 5]);
    expect(calls[0]?.sql).toContain('redispatch_settled_at IS NULL');
    expect(calls[0]?.sql).toContain('ORDER BY published_at, id');
  });

  test('refuses a bad transaction, limit or position', async () => {
    const { tx } = createRecordingTransaction();
    await expect(readWatchedEvents({} as never, { limit: 1 })).rejects.toThrow(TypeError);
    await expect(readWatchedEvents(tx, { limit: 0 })).rejects.toThrow(TypeError);
    await expect(
      readWatchedEvents(tx, { limit: 1, after: { publishedAt: at, eventId: 'x' } }),
    ).rejects.toThrow(TypeError);
  });
});

describe('settleRedispatch', () => {
  test('marks only published, unsettled rows and reports the count; nothing is sent for no ids', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 2 });
    expect(await settleRedispatch(tx, [ID, ID], at)).toBe(2);
    expect(calls[0]?.sql).toContain('published_at IS NOT NULL AND redispatch_settled_at IS NULL');
    expect(calls[0]?.sql).not.toContain('SET published_at');
    expect(await settleRedispatch(tx, [], at)).toBe(0);
    expect(calls).toHaveLength(1);
    await expect(settleRedispatch(tx, ['x'], at)).rejects.toThrow(TypeError);
    await expect(settleRedispatch(tx, [ID], new Date('x'))).rejects.toThrow(TypeError);
  });
});

describe('readOpenJobFailureKeys', () => {
  test('answers jobType|jobId keys of open rows and sends nothing for empty inputs', async () => {
    const { tx, calls } = createRecordingTransaction({ rows: [{ job_type: 'a', job_id: ID }] });
    expect([...(await readOpenJobFailureKeys(tx, { jobTypes: ['a'], jobIds: [ID] }))]).toEqual([
      `a|${ID}`,
    ]);
    expect(calls[0]?.sql).toContain("status = 'open'");
    expect((await readOpenJobFailureKeys(tx, { jobTypes: [], jobIds: [ID] })).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
});
