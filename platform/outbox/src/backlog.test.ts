import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { OUTBOX_BACKLOG_SQL, readOutboxBacklog } from './backlog.js';

function fakeTransaction(rows: readonly QueryRow[]) {
  const calls: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

describe('readOutboxBacklog', () => {
  test('sends the one fixed read and maps the bigint count text and the oldest time', async () => {
    const oldest = new Date('2026-03-01T12:00:01.250Z');
    const { tx, calls } = fakeTransaction([{ unpublished: '3', oldest }]);
    const backlog = await readOutboxBacklog(tx);
    expect(calls).toEqual([{ sql: OUTBOX_BACKLOG_SQL, params: undefined }]);
    expect(OUTBOX_BACKLOG_SQL).toContain('WHERE published_at IS NULL');
    expect(backlog).toEqual({ unpublished: 3, oldestUnpublishedRecordedAt: oldest });
    expect(Object.isFrozen(backlog)).toBe(true);
  });

  test('an empty backlog is zero and null', async () => {
    const { tx } = fakeTransaction([{ unpublished: '0', oldest: null }]);
    expect(await readOutboxBacklog(tx)).toEqual({
      unpublished: 0,
      oldestUnpublishedRecordedAt: null,
    });
  });

  test('refuses an unsafe or malformed count, a non-timestamp, a missing row and a non-transaction', async () => {
    for (const unpublished of ['9007199254740993', '-1', '1.5', 'x', null, -1]) {
      const { tx } = fakeTransaction([{ unpublished, oldest: null }]);
      await expect(readOutboxBacklog(tx)).rejects.toThrow('not a safe non-negative integer');
    }
    for (const oldest of ['2026-03-01T12:00:00Z', new Date(Number.NaN)]) {
      const { tx } = fakeTransaction([{ unpublished: '1', oldest }]);
      await expect(readOutboxBacklog(tx)).rejects.toThrow('not a timestamp');
    }
    await expect(readOutboxBacklog(fakeTransaction([]).tx)).rejects.toThrow('returned no row');
    await expect(readOutboxBacklog({} as Transaction)).rejects.toThrow(TypeError);
  });

  test('a database failure propagates unchanged', async () => {
    const failure = new Error('fixture database failure');
    await expect(readOutboxBacklog({ query: () => Promise.reject(failure) })).rejects.toBe(failure);
  });
});
