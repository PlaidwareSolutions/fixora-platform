import type { Transaction } from '@fixora/platform-database';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  type TelemetryRecord,
} from '@fixora/platform-observability';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { sampleWorkflowHealth } from '../../application/queries/workflow-health.js';
import type { Notification } from '../../domain/aggregates/model.js';
import {
  type NotificationResult,
  dispatchNotification,
  failNotification,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
} from '../../domain/state-machines/notification-operations.js';
import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';
import { createNotification, later, useTestDatabase } from './engagement.test-support.js';
import { notificationRepository as repo } from './notification-repository.js';
import { templateRepository } from './template-repository.js';

/**
 * G-ENG-005-3 against a real PostgreSQL (plan D-1, D-3): `readNotificationHealth` counts, by channel,
 * the notices in `FAILED_FINAL` (oldest by its state change) and the `SENT` notices whose latest
 * attempt holds an answer that can never be mapped (`UNKNOWN`, or a code outside the vocabulary;
 * oldest by that answer). A notice delivered, failed but not final, or `SENT` with its attempt still
 * open is not counted. Every move is a FIX-ENG-003 operation, as the commands make it, except an
 * EMAIL notice's move to SENT, which the rules refuse while no quiet-hours configuration exists.
 */
const POLICY = { policyName: 'engagement.delivery-retry', policyVersion: 1, maxAttempts: 2 };

describe('G-ENG-005-3: the notices waiting for a person, read from the engagement schema', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  const facts = (n: Notification) => ({
    consent: {
      source: 'CUSTOMER_IDENTITY',
      userId: n.recipientUserId,
      channel: n.channel,
      granted: true,
      basis: 'NOT_REQUIRED',
    },
    preference: {
      source: 'CUSTOMER_IDENTITY',
      userId: n.recipientUserId,
      channel: n.channel,
      topic: 'service_updates',
      enabled: true,
    },
    suppressions: [],
    quietHours: null,
  });

  const save = (tx: Transaction, result: NotificationResult) =>
    repo.saveNotification(tx, result.change);

  /** CREATED -> QUEUED -> SENT with one open attempt. */
  async function sent(channel: DeliveryChannel): Promise<Notification> {
    const created = await inTx((tx) => createNotification(tx, channel));
    await inTx((tx) => save(tx, queueNotification(created)));
    return inTx(async (tx) => {
      const loaded = await repo.loadNotification(tx, created.id);
      if (loaded === undefined) throw new Error('missing');
      const { notificationVersion } = await repo.appendDeliveryAttempt(
        tx,
        created.id,
        loaded.version,
        { attemptedAt: later(1) },
      );
      const n = { ...loaded, version: notificationVersion };
      if (channel === 'EMAIL') {
        // only the FIX-ENG-006 channel under a switch-on record moves an EMAIL notice to SENT
        // (the rules refuse it with QUIET_HOURS_UNCONFIGURED), so this row is moved by hand
        const { rows } = await tx.query<{ id: string }>(
          `UPDATE engagement.notifications SET state = 'SENT', state_changed_at = now(),
             version = version + 1 WHERE id = $1 AND version = $2 RETURNING id`,
          [n.id, n.version],
        );
        if (rows.length !== 1) throw new Error('not moved');
        const moved = await repo.loadNotification(tx, n.id);
        if (moved === undefined) throw new Error('missing');
        return moved;
      }
      return save(
        tx,
        dispatchNotification(n, {
          templateVersion: await templateRepository.loadTemplateVersion(tx, n.templateVersionId),
          attempts: await repo.listDeliveryAttempts(tx, n.id),
          facts: facts(n),
        }),
      );
    });
  }

  async function answer(id: string, outcomeCode: string, at: Date): Promise<Notification> {
    return inTx(async (tx) => {
      const n = await repo.loadNotification(tx, id);
      if (n === undefined) throw new Error('missing');
      const open = (await repo.listDeliveryAttempts(tx, id)).at(-1);
      if (open === undefined) throw new Error('no attempt');
      const { notificationVersion } = await repo.recordDeliveryOutcome(tx, id, n.version, {
        deliveryAttemptId: open.id,
        outcomeCode,
        outcomeRecordedAt: at,
      });
      return { ...n, version: notificationVersion };
    });
  }

  /** SENT -> FAILED (a permanent failure), and on to FAILED_FINAL unless `stop`. */
  async function failed(channel: DeliveryChannel, stop = false): Promise<Notification> {
    const n = await sent(channel);
    const answered = await answer(n.id, 'FAILED_PERMANENT', later(2));
    const failedOnce = await inTx(async (tx) =>
      save(
        tx,
        recordDeliveryFailed(answered, { attempts: await repo.listDeliveryAttempts(tx, n.id) }),
      ),
    );
    if (stop) return failedOnce;
    return inTx(async (tx) =>
      save(
        tx,
        failNotification(failedOnce, {
          attempts: await repo.listDeliveryAttempts(tx, n.id),
          retryPolicy: POLICY,
        }),
      ),
    );
  }

  const read = () => inTx((tx) => repo.readNotificationHealth(tx));

  test('an empty schema has no row', async () => {
    expect(await read()).toEqual([]);
  });

  test('counts FAILED_FINAL and NEEDS_PERSON by channel, with the oldest instants, and nothing else', async () => {
    // counted: three final failures, two in-app and one email
    const finalA = await failed('IN_APP');
    const finalB = await failed('IN_APP');
    const finalC = await failed('EMAIL');
    expect([finalA.state, finalB.state, finalC.state]).toEqual([
      'FAILED_FINAL',
      'FAILED_FINAL',
      'FAILED_FINAL',
    ]);
    // counted: two unmapped answers on email (UNKNOWN, and a code outside the vocabulary)
    const unknown = await sent('EMAIL');
    await answer(unknown.id, 'UNKNOWN', later(7));
    const unmapped = await sent('EMAIL');
    await answer(unmapped.id, 'PROVIDER_SAID_MAYBE', later(4));
    // not counted: an open attempt, a delivery, a failure not yet final, a delivered answer not moved
    await sent('IN_APP');
    const delivered = await sent('IN_APP');
    const answered = await answer(delivered.id, 'DELIVERED', later(3));
    await inTx(async (tx) =>
      save(
        tx,
        recordDelivered(answered, { attempts: await repo.listDeliveryAttempts(tx, delivered.id) }),
      ),
    );
    expect((await failed('EMAIL', true)).state).toBe('FAILED');
    const awaitingMove = await sent('EMAIL');
    await answer(awaitingMove.id, 'FAILED_TRANSIENT', later(2));

    const rows = await read();
    const byKey = Object.fromEntries(
      rows.map((row) => [`${row.backlog}/${row.channel}`, row] as const),
    );
    expect(Object.keys(byKey).sort()).toEqual([
      'FAILED_FINAL/EMAIL',
      'FAILED_FINAL/IN_APP',
      'NEEDS_PERSON/EMAIL',
    ]);
    expect(byKey['FAILED_FINAL/IN_APP']?.count).toBe(2);
    expect(byKey['FAILED_FINAL/EMAIL']?.count).toBe(1);
    expect(byKey['NEEDS_PERSON/EMAIL']).toMatchObject({ count: 2, oldestAt: later(4) });
    expect(byKey['FAILED_FINAL/IN_APP']?.oldestAt).toEqual(
      new Date(Math.min(finalA.stateChangedAt.getTime(), finalB.stateChangedAt.getTime())),
    );
    expect(byKey['FAILED_FINAL/EMAIL']?.oldestAt).toEqual(finalC.stateChangedAt);
    expect(Object.isFrozen(rows)).toBe(true);
  });

  /** The count of one backlog and channel now (0 without a row). */
  const countOf = async (backlog: string, channel: DeliveryChannel): Promise<number> =>
    (await read()).find((row) => row.backlog === backlog && row.channel === channel)?.count ?? 0;

  test('only the LATEST attempt decides: an earlier unmapped answer under a later open attempt is not counted (review minor 1)', async () => {
    const before = await countOf('NEEDS_PERSON', 'IN_APP');
    // seeded by hand: no operation resends after an unmapped answer, so the rows are written by SQL
    const created = await inTx((tx) => createNotification(tx, 'IN_APP'));
    await inTx(async (tx) => {
      await tx.query(
        `INSERT INTO engagement.delivery_attempts
           (notification_id, attempt_number, attempted_at, outcome_code, outcome_recorded_at)
         VALUES ($1, 1, $2, 'UNKNOWN', $3), ($1, 2, $4, NULL, NULL)`,
        [created.id, later(1), later(2), later(3)],
      );
      await tx.query(
        `UPDATE engagement.notifications SET state = 'SENT', state_changed_at = now(),
           version = version + 1 WHERE id = $1`,
        [created.id],
      );
    });
    expect(await inTx((tx) => repo.listDeliveryAttempts(tx, created.id))).toMatchObject([
      { attemptNumber: 1, outcomeCode: 'UNKNOWN' },
      { attemptNumber: 2, outcomeCode: null },
    ]);
    expect(await countOf('NEEDS_PERSON', 'IN_APP')).toBe(before);
  });

  test('the worker sample over the real schema: every channel set, and a new failure raises the count (the rise is the signal)', async () => {
    const records: TelemetryRecord[] = [];
    const identity = {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    } as const;
    const sink = createMemorySink();
    const sample = () =>
      sampleWorkflowHealth({
        database: db(),
        logger: createLogger({ identity, sink, level: 'debug' }),
        telemetry: createTelemetry({
          identity,
          exporter: { export: (record) => void records.push(record) },
        }),
      });
    const values = (name: string): Record<string, number> => {
      const last: Record<string, number> = {};
      for (const record of records) {
        if (record.kind === 'metric' && record.name === name) {
          last[record.labels.channel ?? '?'] = record.value;
        }
      }
      return last;
    };
    await sample();
    const finalBefore = values('engagement.notification.failed_final');
    const needsBefore = values('engagement.notification.needs_person');
    expect(Object.keys(finalBefore).sort()).toEqual(['EMAIL', 'IN_APP']);
    // this test's own data: one in-app final failure and one email unmapped answer
    await failed('IN_APP');
    const unknown = await sent('EMAIL');
    await answer(unknown.id, 'UNKNOWN', later(5));
    records.length = 0;
    await sample();
    expect(sink.records).toHaveLength(0);
    expect(values('engagement.notification.failed_final')).toEqual({
      IN_APP: (finalBefore.IN_APP ?? 0) + 1,
      EMAIL: finalBefore.EMAIL ?? 0,
    });
    expect(values('engagement.notification.needs_person')).toEqual({
      IN_APP: needsBefore.IN_APP ?? 0,
      EMAIL: (needsBefore.EMAIL ?? 0) + 1,
    });
    expect(values('engagement.notification.failed_final.oldest_age').IN_APP).toBeGreaterThanOrEqual(
      0,
    );
  });
});
