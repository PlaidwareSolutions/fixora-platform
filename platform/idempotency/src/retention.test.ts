import type { SystemActorRegistry } from '@fixora/platform-events';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  HTTP_IDEMPOTENCY_CLASS_ID,
  HTTP_IDEMPOTENCY_RETENTION,
  HTTP_RECORD_WINDOW,
  createHttpIdempotencyRetention,
  httpRecordWindow,
} from './retention.js';
import { EXPIRE_HTTP_LEGACY_SQL, EXPIRE_HTTP_STAMPED_SQL, OLDEST_HTTP_OVERDUE_SQL } from './sql.js';

const RETENTION_ID = 'c4be69ce-95d0-43c4-a059-98de6da62645';
const ANONYMOUS_ID = '3f11deb8-70c5-46aa-8167-64685a2bc44b';
const OTHER_JOB_ID = '9a0e2c4b-6d8f-4a1c-8e3b-00000000d007';
const USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000d070';
const UNREGISTERED_ID = '5e3d2c1b-0a9f-4b8e-9c7d-00000000d071';

/** The real entries plus a second registered job, so "a system actor that is not retention-expiry" is reachable. */
const testRegistry: SystemActorRegistry = {
  version: SYSTEM_ACTORS.version + 1,
  entries: [
    ...SYSTEM_ACTORS.entries,
    {
      key: 'other-job',
      actor_id: OTHER_JOB_ID,
      kind: 'job',
      owner: 'FIX-DATA-007',
      since: SYSTEM_ACTORS.version + 1,
      description: 'A second job of the retention unit tests.',
    },
  ],
};
const asOf = new Date('2026-11-02T12:00:00.000Z');
const cutoff = new Date('2026-10-03T12:00:00.000Z');
const retentionActor = { type: 'system', id: RETENTION_ID } as const;
const input = (actor: unknown, batchSize = 100) =>
  ({ actor, asOf, cutoff, batchSize }) as Parameters<typeof HTTP_IDEMPOTENCY_RETENTION.expire>[1];

describe('HTTP_IDEMPOTENCY_RETENTION (FIX-DATA-007 D4, D5)', () => {
  test('the window is the registry window of http-idempotency-key', () => {
    expect(HTTP_IDEMPOTENCY_CLASS_ID).toBe('http-idempotency-key');
    expect(HTTP_RECORD_WINDOW).toEqual({ years: 0, days: 30 });
  });

  test('a deferred class has no window (the Ops Fallback); a registry without the class is a programming error', () => {
    expect(httpRecordWindow(RETENTION_CLASSES)).toEqual({ years: 0, days: 30 });
    const deferred = RETENTION_CLASSES.map((entry) =>
      entry.id === HTTP_IDEMPOTENCY_CLASS_ID
        ? {
            id: entry.id,
            owner: entry.owner,
            table: entry.table,
            classification: entry.classification,
            description: entry.description,
            status: 'deferred' as const,
            reason: 'stopped by a reviewed registry change',
            blockedBy: 'a test',
          }
        : entry,
    );
    expect(httpRecordWindow(deferred)).toBeNull();
    expect(() =>
      httpRecordWindow(RETENTION_CLASSES.filter((entry) => entry.id !== HTTP_IDEMPOTENCY_CLASS_ID)),
    ).toThrow(/holds no class http-idempotency-key/);
  });

  test('AC-13: every actor but retention-expiry is refused before any statement', async () => {
    const operation = createHttpIdempotencyRetention({ registry: testRegistry });
    const refused: [string, unknown][] = [
      ['a user', { type: 'user', id: USER_ID }],
      ['the anonymous actor', { type: 'anonymous', id: ANONYMOUS_ID }],
      ['an unregistered system id', { type: 'system', id: UNREGISTERED_ID }],
      ['another registered job', { type: 'system', id: OTHER_JOB_ID }],
      ['retention-expiry as a user', { type: 'user', id: RETENTION_ID }],
      ['no actor', undefined],
    ];
    for (const [name, actor] of refused) {
      const recording = createRecordingTransaction();
      await expect(operation.expire(recording.tx, input(actor)), name).rejects.toThrow(
        /actor must be the system actor retention-expiry/,
      );
      expect(recording.calls, name).toEqual([]);
    }
    const accepted = createRecordingTransaction({ rowCount: 0 });
    expect(await operation.expire(accepted.tx, input(retentionActor))).toEqual({ deleted: 0 });
    // and the uppercase form of the same id
    expect(
      await operation.expire(
        createRecordingTransaction({ rowCount: 0 }).tx,
        input({ type: 'system', id: RETENTION_ID.toUpperCase() }),
      ),
    ).toEqual({ deleted: 0 });
  });

  test('AC-13: the exported operation (the real registry) refuses a user and the anonymous actor', async () => {
    for (const actor of [
      { type: 'user', id: USER_ID },
      { type: 'anonymous', id: ANONYMOUS_ID },
    ]) {
      const recording = createRecordingTransaction();
      await expect(HTTP_IDEMPOTENCY_RETENTION.expire(recording.tx, input(actor))).rejects.toThrow(
        TypeError,
      );
      expect(recording.calls).toEqual([]);
    }
  });

  test('a registry without retention-expiry refuses every actor', async () => {
    const operation = createHttpIdempotencyRetention({
      registry: { version: 1, entries: SYSTEM_ACTORS.entries.slice(0, 1) },
    });
    const recording = createRecordingTransaction();
    await expect(operation.expire(recording.tx, input(retentionActor))).rejects.toThrow(TypeError);
    expect(recording.calls).toEqual([]);
  });

  test('invalid times or batch sizes are programming errors before any statement', async () => {
    const bad = [
      { ...input(retentionActor), asOf: new Date(Number.NaN) },
      { ...input(retentionActor), cutoff: 'yesterday' },
      { ...input(retentionActor), cutoff: new Date(asOf.getTime() + 1) },
      input(retentionActor, 0),
      input(retentionActor, 10_001),
      input(retentionActor, 1.5),
    ];
    for (const value of bad) {
      const recording = createRecordingTransaction();
      await expect(
        HTTP_IDEMPOTENCY_RETENTION.expire(
          recording.tx,
          value as Parameters<typeof HTTP_IDEMPOTENCY_RETENTION.expire>[1],
        ),
      ).rejects.toThrow(TypeError);
      expect(recording.calls).toEqual([]);
    }
    await expect(
      HTTP_IDEMPOTENCY_RETENTION.expire(
        {} as Parameters<typeof HTTP_IDEMPOTENCY_RETENTION.expire>[0],
        input(retentionActor),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('expire deletes stamped records first, then legacy ones within the same batch', async () => {
    const full = createRecordingTransaction({ rowCount: 100 });
    expect(await HTTP_IDEMPOTENCY_RETENTION.expire(full.tx, input(retentionActor))).toEqual({
      deleted: 100,
    });
    expect(full.calls).toEqual([
      { sql: EXPIRE_HTTP_STAMPED_SQL, params: [asOf.toISOString(), 100] },
    ]);
    const calls: { sql: string; params: unknown }[] = [];
    const counts = [40, 25];
    const partial = {
      query(sql: string, params: unknown) {
        calls.push({ sql, params });
        return Promise.resolve({ rows: [], rowCount: counts.shift() ?? 0 });
      },
    } as unknown as Parameters<typeof HTTP_IDEMPOTENCY_RETENTION.expire>[0];
    expect(await HTTP_IDEMPOTENCY_RETENTION.expire(partial, input(retentionActor))).toEqual({
      deleted: 65,
    });
    expect(calls).toEqual([
      { sql: EXPIRE_HTTP_STAMPED_SQL, params: [asOf.toISOString(), 100] },
      { sql: EXPIRE_HTTP_LEGACY_SQL, params: [cutoff.toISOString(), 60] },
    ]);
  });

  test('every statement is bounded, index-shaped, skips locked rows and names only http: records', () => {
    for (const sql of [EXPIRE_HTTP_STAMPED_SQL, EXPIRE_HTTP_LEGACY_SQL]) {
      expect(sql.startsWith('DELETE FROM platform.idempotency_records WHERE')).toBe(true);
      expect(sql).toContain('LIMIT $2 FOR UPDATE SKIP LOCKED');
      expect(sql).toContain("operation LIKE 'http:%'");
      expect(sql).not.toMatch(/RETURNING|interval '|30/);
    }
    expect(EXPIRE_HTTP_STAMPED_SQL).toContain('expires_at IS NOT NULL AND expires_at <= $1');
    expect(EXPIRE_HTTP_LEGACY_SQL).toContain(
      "expires_at IS NULL AND operation LIKE 'http:%' AND created_at <= $1",
    );
    expect(OLDEST_HTTP_OVERDUE_SQL.match(/operation LIKE 'http:%'/g)).toHaveLength(2);
  });

  test('oldestOverdue reports when the oldest overdue record became due', async () => {
    const stamped = new Date('2026-10-30T00:00:00.000Z');
    const legacy = new Date('2026-09-01T00:00:00.000Z'); // due 30 days later, 2026-10-01
    const both = createRecordingTransaction({ rows: [{ stamped, legacy }] });
    expect(await HTTP_IDEMPOTENCY_RETENTION.oldestOverdue(both.tx, { asOf, cutoff })).toEqual(
      new Date('2026-10-01T00:00:00.000Z'),
    );
    expect(both.calls).toEqual([
      { sql: OLDEST_HTTP_OVERDUE_SQL, params: [asOf.toISOString(), cutoff.toISOString()] },
    ]);
    const onlyStamped = createRecordingTransaction({ rows: [{ stamped, legacy: null }] });
    expect(
      await HTTP_IDEMPOTENCY_RETENTION.oldestOverdue(onlyStamped.tx, { asOf, cutoff }),
    ).toEqual(stamped);
    const none = createRecordingTransaction({ rows: [{ stamped: null, legacy: null }] });
    expect(await HTTP_IDEMPOTENCY_RETENTION.oldestOverdue(none.tx, { asOf, cutoff })).toBeNull();
  });
});
