import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import {
  EXPIRE_DELIVERED_EVENTS_SQL,
  EXPIRE_RESOLVED_FAILURES_SQL,
  OLDEST_DELIVERED_OVERDUE_SQL,
  OLDEST_RESOLVED_OVERDUE_SQL,
  RESOLVE_JOB_FAILURE_SQL,
  UPSERT_JOB_FAILURE_SQL,
} from './dispatch-sql.js';
import {
  DELIVERED_OUTBOX_RETENTION,
  type ExpiryInput,
  type ExpiryOperation,
  RESOLVED_JOB_FAILURE_RETENTION,
  createDeliveredOutboxRetention,
  createResolvedJobFailureRetention,
} from './retention.js';
import { createRecordingTransaction } from './testing.js';

const RETENTION_ID = 'c4be69ce-95d0-43c4-a059-98de6da62645';
const ANONYMOUS_ID = '3f11deb8-70c5-46aa-8167-64685a2bc44b';
const OTHER_JOB_ID = '9a0e2c4b-6d8f-4a1c-8e3b-00000000d007';
const USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000d070';
const UNREGISTERED_ID = '5e3d2c1b-0a9f-4b8e-9c7d-00000000d071';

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
const input = (actor: unknown, batchSize = 500) =>
  ({ actor, asOf, cutoff, batchSize }) as unknown as ExpiryInput;
const retentionActor = { type: 'system', id: RETENTION_ID };

const cases: [
  string,
  ExpiryOperation,
  (o: { registry: SystemActorRegistry }) => ExpiryOperation,
  string,
  string,
][] = [
  [
    'DELIVERED_OUTBOX_RETENTION',
    DELIVERED_OUTBOX_RETENTION,
    createDeliveredOutboxRetention,
    EXPIRE_DELIVERED_EVENTS_SQL,
    OLDEST_DELIVERED_OVERDUE_SQL,
  ],
  [
    'RESOLVED_JOB_FAILURE_RETENTION',
    RESOLVED_JOB_FAILURE_RETENTION,
    createResolvedJobFailureRetention,
    EXPIRE_RESOLVED_FAILURES_SQL,
    OLDEST_RESOLVED_OVERDUE_SQL,
  ],
];

describe.each(cases)('%s (FIX-DATA-007 D4)', (_name, exported, create, expireSql, oldestSql) => {
  test('AC-13: every actor but retention-expiry is refused before any statement', async () => {
    const operation = create({ registry: testRegistry });
    for (const actor of [
      { type: 'user', id: USER_ID },
      { type: 'anonymous', id: ANONYMOUS_ID },
      { type: 'system', id: UNREGISTERED_ID },
      { type: 'system', id: OTHER_JOB_ID },
      { type: 'user', id: RETENTION_ID },
      { type: 'operator', id: RETENTION_ID },
      undefined,
    ]) {
      const recording = createRecordingTransaction();
      await expect(
        operation.expire(recording.tx, input(actor)),
        JSON.stringify(actor),
      ).rejects.toThrow(/actor must be the system actor retention-expiry/);
      expect(recording.calls).toEqual([]);
    }
    for (const actor of [
      { type: 'user', id: USER_ID },
      { type: 'anonymous', id: ANONYMOUS_ID },
    ]) {
      const recording = createRecordingTransaction();
      await expect(exported.expire(recording.tx, input(actor))).rejects.toThrow(TypeError);
      expect(recording.calls).toEqual([]);
    }
  });

  test('retention-expiry deletes one bounded batch past the cutoff and reports the count only', async () => {
    const recording = createRecordingTransaction({ rowCount: 7 });
    expect(await exported.expire(recording.tx, input(retentionActor))).toEqual({ deleted: 7 });
    expect(recording.calls).toEqual([{ sql: expireSql, params: [cutoff.toISOString(), 500] }]);
    const viaRegistry = create({ registry: testRegistry });
    expect(
      await viaRegistry.expire(
        createRecordingTransaction({ rowCount: 0 }).tx,
        input(retentionActor),
      ),
    ).toEqual({ deleted: 0 });
  });

  test('invalid times, batch sizes or transactions are programming errors before any statement', async () => {
    for (const bad of [
      { ...input(retentionActor), asOf: new Date(Number.NaN) },
      { ...input(retentionActor), cutoff: new Date(asOf.getTime() + 1) },
      input(retentionActor, 0),
      input(retentionActor, 10_001),
    ]) {
      const recording = createRecordingTransaction();
      await expect(exported.expire(recording.tx, bad)).rejects.toThrow(TypeError);
      expect(recording.calls).toEqual([]);
    }
    await expect(exported.expire({} as never, input(retentionActor))).rejects.toThrow(TypeError);
  });

  test('oldestOverdue reports when the oldest overdue row became due, or null', async () => {
    const anchor = new Date('2026-09-01T00:00:00.000Z');
    const some = createRecordingTransaction({ rows: [{ anchor }] });
    expect(await exported.oldestOverdue(some.tx, { asOf, cutoff })).toEqual(
      new Date('2026-10-01T00:00:00.000Z'),
    );
    expect(some.calls).toEqual([{ sql: oldestSql, params: [cutoff.toISOString()] }]);
    const none = createRecordingTransaction({ rows: [{ anchor: null }] });
    expect(await exported.oldestOverdue(none.tx, { asOf, cutoff })).toBeNull();
  });
});

describe('the retention statements', () => {
  test('delete delivered rows and resolved records only, bounded, skipping locked rows', () => {
    expect(EXPIRE_DELIVERED_EVENTS_SQL).toBe(
      'DELETE FROM platform.outbox_events WHERE id IN (SELECT id FROM platform.outbox_events WHERE published_at IS NOT NULL AND published_at <= $1 ORDER BY published_at LIMIT $2 FOR UPDATE SKIP LOCKED)',
    );
    expect(EXPIRE_RESOLVED_FAILURES_SQL).toBe(
      "DELETE FROM platform.job_failures WHERE id IN (SELECT id FROM platform.job_failures WHERE status = 'resolved' AND resolved_at <= $1 ORDER BY resolved_at LIMIT $2 FOR UPDATE SKIP LOCKED)",
    );
    for (const sql of [
      EXPIRE_DELIVERED_EVENTS_SQL,
      EXPIRE_RESOLVED_FAILURES_SQL,
      OLDEST_DELIVERED_OVERDUE_SQL,
      OLDEST_RESOLVED_OVERDUE_SQL,
    ]) {
      expect(sql).not.toMatch(/interval|RETURNING|parked_at|'open'/);
    }
  });

  test('AC-08: resolution records resolved_at; reopening a record clears it', () => {
    expect(RESOLVE_JOB_FAILURE_SQL).toBe(
      "UPDATE platform.job_failures SET status = 'resolved', resolved_at = now() WHERE job_type = $1 AND job_id = $2 AND status = 'open'",
    );
    expect(UPSERT_JOB_FAILURE_SQL).toMatch(
      /DO UPDATE SET [^;]*status = 'open', resolved_at = NULL RETURNING last_error_code$/,
    );
  });
});
