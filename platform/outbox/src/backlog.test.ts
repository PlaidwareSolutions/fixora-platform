import { describe, expect, test } from 'vitest';

import { readOutboxBacklog } from './backlog.js';
import { OUTBOX_BACKLOG_SQL } from './sql.js';
import { createRecordingTransaction } from './testing.js';

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('readOutboxBacklog', () => {
  test('sends the one fixed statement and reads the count and the oldest time', async () => {
    const oldest = new Date('2026-10-31T09:15:00.250Z');
    const { tx, calls } = createRecordingTransaction({ rows: [{ unpublished: '3', oldest }] });
    const backlog = await readOutboxBacklog(tx);
    expect(calls.map((call) => call.sql)).toEqual([OUTBOX_BACKLOG_SQL]);
    expect(backlog).toEqual({ unpublished: 3, oldestUnpublishedRecordedAt: oldest });
    expect(Object.isFrozen(backlog)).toBe(true);
  });

  test('an empty backlog is zero and null; a textual timestamp is parsed', async () => {
    const empty = createRecordingTransaction({ rows: [{ unpublished: '0', oldest: null }] });
    expect(await readOutboxBacklog(empty.tx)).toEqual({
      unpublished: 0,
      oldestUnpublishedRecordedAt: null,
    });
    const textual = createRecordingTransaction({
      rows: [{ unpublished: '1', oldest: '2026-10-31T09:15:00.250Z' }],
    });
    expect((await readOutboxBacklog(textual.tx)).oldestUnpublishedRecordedAt?.toISOString()).toBe(
      '2026-10-31T09:15:00.250Z',
    );
  });

  test('refuses a bad transaction or an unexpected row shape instead of guessing', async () => {
    expect(await rejection(readOutboxBacklog({} as never))).toBeInstanceOf(TypeError);
    for (const rows of [
      [],
      [{ unpublished: 3, oldest: null }],
      [{ unpublished: '-1', oldest: null }],
      [{ unpublished: 'many', oldest: null }],
      [{ unpublished: '', oldest: null }],
      [{ unpublished: ' 3 ', oldest: null }],
      [{ unpublished: '1e2', oldest: null }],
      [{ unpublished: '0x10', oldest: null }],
      [{ unpublished: '+4', oldest: null }],
      [{ unpublished: '1', oldest: 42 }],
      [{ unpublished: '1', oldest: 'yesterday' }],
    ]) {
      const { tx } = createRecordingTransaction({ rows });
      expect(await rejection(readOutboxBacklog(tx))).toBeInstanceOf(TypeError);
    }
  });
});
