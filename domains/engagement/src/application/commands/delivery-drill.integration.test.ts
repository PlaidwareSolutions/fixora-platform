import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import {
  DELIVERY_DRILL_ACTION,
  DELIVERY_DRILL_ACTOR,
  failNotificationForDrillCommand,
} from './delivery-drill.js';
import {
  STAFF,
  type World,
  actorOf,
  ensureCatalogueTemplates,
  inContext,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';
import { fingerprint, refusedWith } from './proving.test-support.js';

/**
 * FIX-VS-010 plan section 12: the delivery failure drill against a real PostgreSQL, the real outbox
 * and the real worker jobs. What it may touch, everything it refuses, and that a refusal at any point
 * leaves every engagement table, audit row and outbox row as it was.
 */
const READERS = { audit: readAuditEvents, outbox: readOutboxEvents };
const CONSUMER = actorOf('engagement.work-completed');
const CHANNEL = actorOf(DELIVERY_DRILL_ACTOR);
const TYPE = 'WORK_COMPLETED';

describe('FIX-VS-010: one notice of the named test customer is made to fail', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const customer = newId();
  let world: World;
  const worldWith = (deliveryDrill?: {
    readonly environment: string;
    readonly recipientUserId: string;
  }) => newWorld(db, { extra: deliveryDrill === undefined ? {} : { deliveryDrill } });

  beforeAll(async () => {
    world = worldWith({ environment: 'staging', recipientUserId: customer });
    await ensureCatalogueTemplates(world.app, (work) => inTx(work));
  });
  beforeEach(() => {
    world.answers.clear();
  });

  async function queued(
    input: { recipient?: string; type?: string; record?: string; queue?: boolean } = {},
  ) {
    const record = input.record ?? newId();
    const created = await uow((tx) =>
      world.app.commands.createNotification(tx, {
        actor: CONSUMER,
        recipientUserId: input.recipient ?? customer,
        notificationType: input.type ?? TYPE,
        channel: 'IN_APP',
        relatedRecordId: record,
        sourceEventId: newId(),
      }),
    );
    if (input.queue !== false) {
      await uow((tx) =>
        world.app.commands.queueNotification(tx, {
          actor: CONSUMER,
          operationId: newId(),
          notificationId: created.aggregateId,
        }),
      );
    }
    return { id: created.aggregateId, record };
  }

  const inputFor = (record: string) => ({
    actor: STAFF as unknown,
    recipientUserId: customer,
    notificationType: TYPE,
    relatedRecordId: record,
    reasonCode: 'STAGING_RUN_1',
  });
  const drill = (record: string, over: Record<string, unknown> = {}, on: World = world) =>
    uow((tx) => on.app.commands.failNotificationForDrill(tx, { ...inputFor(record), ...over }));
  const print = () => fingerprint(db, READERS);
  /** What the drill's own actor and the staff user wrote about one notice. */
  const rowsAbout = async (id: string) =>
    [
      ...(await readAuditEvents(db(), { actorId: CHANNEL.id })),
      ...(await readAuditEvents(db(), { actorId: STAFF.userId })),
    ].filter((r) => r.resource_id === id);
  const stateOf = (id: string) =>
    uow(async (tx) => {
      const n = await world.app.runtime.notifications.loadNotification(tx, id);
      return [n?.state, n?.withheldAt];
    });
  /** The refusal's code and details, and that nothing at all was written. */
  async function refusal(attempt: () => Promise<unknown>) {
    const before = await print();
    const error = (await attempt().catch((e: unknown) => e)) as {
      code?: string;
      details?: unknown;
    };
    expect(await print()).toEqual(before);
    return error;
  }
  const codeOf = async (attempt: () => Promise<unknown>) => (await refusal(attempt)).code;

  test('the notice is sent and fails in one step, three rows say who did what, and the worker ends it as it ends any failure', async () => {
    const { id, record } = await queued();
    const done = await drill(record);
    expect(done.data).toMatchObject({
      notification_id: id,
      notification_type: TYPE,
      state: 'FAILED',
    });
    expect(JSON.stringify(done)).not.toContain(customer);

    const mine = await rowsAbout(id);
    expect(mine.map((r) => [r.action, r.actor_type, r.actor_id]).sort()).toEqual(
      [
        ['engagement.notification.sent', 'system', CHANNEL.id],
        ['engagement.notification.delivery-recorded', 'system', CHANNEL.id],
        [DELIVERY_DRILL_ACTION, 'user', STAFF.userId],
      ].sort(),
    );
    expect(mine.find((r) => r.action === DELIVERY_DRILL_ACTION)?.after_summary).toMatchObject({
      state: 'FAILED',
      reason_code: 'STAGING_RUN_1',
    });
    // the customer is in no audit row (specification section 18)
    expect(JSON.stringify(mine)).not.toContain(customer);

    await runJob(world.worker.retryDeliveryJob);
    expect((await stateOf(id))[0]).toBe('FAILED_FINAL');
    const events = await readOutboxEvents(db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toContain('fixora.engagement.notification_failed');
  });

  test('only the one notice moves: the same customer’s other notices and the same record’s others stay', async () => {
    const { id, record } = await queued();
    const other = await queued();
    const otherType = await queued({ record, type: 'SCOPE_CHANGE_REQUESTED' });
    const elsewhere = await queued({ record, recipient: newId() });
    await drill(record);
    expect((await stateOf(id))[0]).toBe('FAILED');
    for (const untouched of [other, otherType, elsewhere]) {
      expect((await stateOf(untouched.id))[0]).toBe('QUEUED');
    }
  });

  test('off without the setting, and in an environment that is no test environment whatever the composition handed over', async () => {
    const { record } = await queued();
    for (const settings of [
      undefined,
      { environment: 'production', recipientUserId: customer },
      { environment: 'preview', recipientUserId: customer },
    ]) {
      const on = worldWith(settings);
      expect(await codeOf(() => drill(record, {}, on))).toBe('ENGAGEMENT_DELIVERY_DRILL_OFF');
      // a malformed request learns nothing more
      expect(await codeOf(() => drill('x', {}, on))).toBe('ENGAGEMENT_DELIVERY_DRILL_OFF');
    }
  });

  test('a customer who is not the named one is refused, and so is the named one who asks for themself', async () => {
    const other = newId();
    const { record } = await queued({ recipient: other });
    expect(await refusal(() => drill(record, { recipientUserId: other }))).toMatchObject({
      code: 'ENGAGEMENT_DELIVERY_DRILL_REFUSED',
      details: { reason: 'RECIPIENT_NOT_NAMED' },
    });
    const mine = await queued();
    expect(
      await refusal(() => drill(mine.record, { actor: { type: 'user', userId: customer } })),
    ).toMatchObject({ details: { reason: 'ACTOR_IS_RECIPIENT' } });
  });

  test('no notice, one never queued and one withheld are "not there yet"; two are refused', async () => {
    expect(await codeOf(() => drill(newId()))).toBe('ENGAGEMENT_DELIVERY_DRILL_NOT_READY');
    const early = await queued({ queue: false });
    expect(await codeOf(() => drill(early.record))).toBe('ENGAGEMENT_DELIVERY_DRILL_NOT_READY');

    const held = await queued();
    world.answers.set(customer, { consent: 'NOT_REQUIRED', preference: 'DISABLED' });
    await inContext(() =>
      world.app.deliverInApp({
        actor: actorOf('engagement.send-notification'),
        operationId: newId(),
        notificationId: held.id,
      }),
    );
    world.answers.clear();
    expect((await stateOf(held.id))[1]).toBeInstanceOf(Date);
    expect(await codeOf(() => drill(held.record))).toBe('ENGAGEMENT_DELIVERY_DRILL_NOT_READY');

    const record = newId();
    await queued({ record });
    await queued({ record });
    expect(await refusal(() => drill(record))).toMatchObject({
      details: { reason: 'MORE_THAN_ONE' },
    });
  });

  test('a notice the customer switched off is refused and gets no withheld mark; an unknown answer sends nothing', async () => {
    const { id, record } = await queued();
    world.answers.set(customer, { consent: 'NOT_REQUIRED', preference: 'DISABLED' });
    expect(await refusal(() => drill(record))).toMatchObject({ details: { reason: 'WITHHELD' } });
    expect(await stateOf(id)).toEqual(['QUEUED', null]);
    world.answers.set(customer, new Error('timeout exceeded'));
    expect(await codeOf(() => drill(record))).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
  });

  test('a promotional type is refused; an unknown type, a bad id and free text are invalid', async () => {
    expect(
      await refusal(() =>
        drill(newId(), { notificationType: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER' }),
      ),
    ).toMatchObject({ details: { reason: 'PROMOTIONAL' } });
    expect(
      await refusal(() =>
        drill('x', {
          recipientUserId: '*',
          notificationType: 'EVERYTHING',
          reasonCode: 'because of a@example.test',
        }),
      ),
    ).toMatchObject({
      code: 'ENGAGEMENT_REQUEST_INVALID',
      details: {
        fields: ['notification_type', 'reason_code', 'recipient_user_id', 'related_record_id'],
      },
    });
  });

  test('the worker sent it first: nothing changes, whether before the drill looked or between its look and its send', async () => {
    const first = await queued();
    await runJob(world.worker.sendNotificationJob);
    expect((await stateOf(first.id))[0]).toBe('DELIVERED');
    expect(await codeOf(() => drill(first.record))).toBe('ENGAGEMENT_DELIVERY_DRILL_NOT_READY');

    const { id, record } = await queued();
    const { runtime } = world.app;
    let ran = 0;
    const racing = {
      ...runtime,
      notifications: {
        ...runtime.notifications,
        findWaitingNotices: async (
          tx: Transaction,
          match: Parameters<typeof runtime.notifications.findWaitingNotices>[1],
        ) => {
          const found = await runtime.notifications.findWaitingNotices(tx, match);
          // the worker's whole pass, on its own connection
          await runJob(world.worker.sendNotificationJob);
          ran += 1;
          return found;
        },
      },
    };
    const said = await refusedWith(
      uow((tx) => failNotificationForDrillCommand(racing, tx, inputFor(record))),
    );
    expect([ran, said]).toEqual([1, 'VERSION_CONFLICT']);
    expect((await stateOf(id))[0]).toBe('DELIVERED');
    expect(await rowsAbout(id)).toEqual([]);
  });

  test('all of it or none: a fault at the failed answer, or at the row that names the person, undoes the send', async () => {
    const { runtime } = world.app;
    const { id, record } = await queued();
    const faults = [
      {
        ...runtime,
        notifications: {
          ...runtime.notifications,
          recordDeliveryOutcome: () => Promise.reject(new Error('fault: the answer')),
        },
      },
      {
        ...runtime,
        audit: (tx: Transaction, row: Parameters<typeof runtime.audit>[1]) =>
          row.action === DELIVERY_DRILL_ACTION
            ? Promise.reject(new Error('fault: the third row'))
            : runtime.audit(tx, row),
      },
    ];
    for (const faulty of faults) {
      const before = await print();
      await expect(
        uow((tx) => failNotificationForDrillCommand(faulty, tx, inputFor(record))),
      ).rejects.toThrow(/^fault: /);
      expect(await print()).toEqual(before);
      expect((await stateOf(id))[0]).toBe('QUEUED');
    }
    await drill(record);
    expect((await stateOf(id))[0]).toBe('FAILED');
    // a second call finds nothing waiting
    expect(await codeOf(() => drill(record))).toBe('ENGAGEMENT_DELIVERY_DRILL_NOT_READY');
  });
});
