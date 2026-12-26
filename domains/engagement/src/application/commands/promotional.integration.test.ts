import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { PROMOTIONAL_CATALOGUE } from '../../domain/value-objects/catalogue.js';
import {
  constraintOf,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { CAMPAIGN_SEND_CONSUMER, CONSUMER_NEEDS_PERSON_ACTION } from './consumers.js';
import { ERASURE_CONSUMERS } from './erasure.js';
import {
  SETTINGS,
  STAFF,
  type World,
  actorOf,
  consumerNamed,
  deliver,
  envelope,
  inContext,
  newId,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';

/**
 * FIX-ENG-007 Part A on real PostgreSQL (plan D-3 to D-6, D-12): the consumer of
 * CAMPAIGN_SEND_REQUESTED records one promotional send per campaign recipient and one PROMOTIONAL
 * notice per configured channel, reading no consent at creation; the delivery recheck decides; the
 * send settles once, and the settling NOTIFICATION_DELIVERED or NOTIFICATION_FAILED v2 carries the
 * outcome Growth reads. Off (the default everywhere) refuses every promotional notice, and a refusal
 * never escalates to a person.
 */

const PERMIT = () =>
  Promise.resolve({
    policyName: 'growth.promotional-contact',
    policyVersion: 1,
    decision: 'PERMIT',
    reasonCodes: [],
    evaluatedAt: new Date(),
  });

describe('FIX-ENG-007 Part A: promotional delivery from Growth', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let off: World | undefined;
  let live: World | undefined;
  let undecided: World | undefined;
  const offWorld = (): World => (off ??= newWorld(db));
  // TEST mode with a permitting policy: the full recheck runs
  const testWorld = (): World =>
    (live ??= newWorld(db, {
      promotionalDelivery: 'TEST',
      promotionalPolicy: { evaluate: PERMIT },
    }));
  // TEST mode with no policy version (main's port): undecided refuses
  const undecidedWorld = (): World => (undecided ??= newWorld(db, { promotionalDelivery: 'TEST' }));
  const consumer = (w: World) => consumerNamed(w.worker.consumers, CAMPAIGN_SEND_CONSUMER);
  const entry = PROMOTIONAL_CATALOGUE[0];
  if (entry === undefined) throw new Error('no promotional entry');

  const sendEvent = (recipient: string, overrides: Record<string, unknown> = {}) =>
    envelope(CONSUMED_EVENT_TYPES.CAMPAIGN_SEND_REQUESTED, {
      campaign_recipient_id: newId(),
      campaign_id: newId(),
      campaign_run_id: newId(),
      recipient_user_id: recipient,
      property_id: newId(),
      campaign_type: entry.campaignType,
      requested_at: '2026-12-08T09:02:00.000Z',
      ...overrides,
    });
  const sendsFor = (recipient: string) =>
    inTx((tx: Transaction) =>
      tx.query<{
        id: string;
        campaign_recipient_id: string;
        settled_outcome: string | null;
        settled_at: Date | null;
      }>(
        `SELECT id, campaign_recipient_id, settled_outcome, settled_at
           FROM engagement.promotional_sends WHERE recipient_user_id = $1`,
        [recipient],
      ),
    ).then((r) => r.rows);
  const noticesFor = (recipient: string) =>
    inTx((tx: Transaction) =>
      tx.query<{
        id: string;
        channel: string;
        state: string;
        message_class: string;
        final_reason: string | null;
        related_record_type: string;
        related_record_id: string;
      }>(
        `SELECT id, channel, state, message_class, final_reason, related_record_type,
                related_record_id
           FROM engagement.notifications WHERE recipient_user_id = $1 ORDER BY channel`,
        [recipient],
      ),
    ).then((r) => r.rows);
  const needsPerson = async (eventId: string) =>
    (await readAuditEvents(db(), { actorId: actorOf(CAMPAIGN_SEND_CONSUMER).id }))
      .filter((r) => r.resource_id === eventId && r.action === CONSUMER_NEEDS_PERSON_ACTION)
      .map((r) => r.reason);

  const SENDER = actorOf('engagement.send-notification');
  const RETRIER = actorOf('engagement.retry-delivery');

  test('no promotional template: recorded once for a person, no send and no notice (runs first)', async () => {
    const recipient = newId();
    const event = sendEvent(recipient);
    expect(await deliver(db, consumer(offWorld()), event)).toMatchObject({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await needsPerson(event.event_id)).toEqual(['ENGAGEMENT_TEMPLATE_NOT_CONFIGURED']);
    expect(await sendsFor(recipient)).toEqual([]);
    expect(await noticesFor(recipient)).toEqual([]);
  });

  test('an unknown campaign type is recorded for a person; nothing is created', async () => {
    const recipient = newId();
    const event = sendEvent(recipient, { campaign_type: 'NOT_A_CAMPAIGN' });
    expect(await deliver(db, consumer(offWorld()), event)).toMatchObject({ outcome: 'applied' });
    expect(await needsPerson(event.event_id)).toEqual(['CAMPAIGN_TYPE_UNKNOWN']);
    expect(await sendsFor(recipient)).toEqual([]);
  });

  test('D-3: one send and one queued PROMOTIONAL notice per configured channel; a replay, a concurrent delivery and a second event for the same recipient create nothing more', async () => {
    await inContext(() =>
      inTx((tx) =>
        offWorld().app.commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: entry.templateKey,
          channel: 'IN_APP',
          subject: 'A seasonal reminder',
          body: 'A seasonal reminder from Fixora.',
        }),
      ),
    );
    const recipient = newId();
    const event = sendEvent(recipient);
    const c = consumer(offWorld());
    const [a, b] = await Promise.all([deliver(db, c, event), deliver(db, c, event)]);
    expect([a.outcome, b.outcome].sort()).toEqual(['applied', 'duplicate']);
    const again = sendEvent(recipient, {
      campaign_recipient_id: (event.payload as { campaign_recipient_id: string })
        .campaign_recipient_id,
    });
    expect(await deliver(db, c, again)).toMatchObject({ outcome: 'applied', result: 'skipped' });
    expect(await inContext(() => inTx((tx) => c.handle(tx, event)))).toBe('skipped');
    const sends = await sendsFor(recipient);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.settled_outcome).toBeNull();
    const notices = await noticesFor(recipient);
    expect(notices).toEqual([
      expect.objectContaining({
        channel: 'IN_APP',
        state: 'QUEUED',
        message_class: 'PROMOTIONAL',
        related_record_type: 'CAMPAIGN_RECIPIENT',
        related_record_id: sends[0]?.campaign_recipient_id,
      }),
    ]);
    // the EMAIL channel has no promotional template: one row for a person, for that channel
    expect(await needsPerson(event.event_id)).toEqual(['ENGAGEMENT_TEMPLATE_NOT_CONFIGURED']);
    // settle it (off) so later runs of other worlds see no open promotional notice
    await runJob(offWorld().worker.sendNotificationJob);
  });

  test('D-12 off (the default): the recheck refuses; the send settles REFUSED; NOTIFICATION_FAILED v2 never escalates', async () => {
    const recipient = newId();
    offWorld().answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    const event = sendEvent(recipient);
    await deliver(db, consumer(offWorld()), event);
    await runJob(offWorld().worker.sendNotificationJob);
    const [notice] = await noticesFor(recipient);
    expect(notice).toMatchObject({ state: 'FAILED_FINAL', final_reason: 'NOT_ELIGIBLE' });
    // FIX-VS-011: the default itself refuses, not a later step (an application composed with no mode)
    const [refused] = (await readAuditEvents(db(), { actorId: SENDER.id })).filter(
      (r) => r.resource_id === notice?.id,
    );
    expect(refused?.after_summary).toMatchObject({
      eligibility_reason: 'PROMOTIONAL_DELIVERY_OFF',
    });
    const [send] = await sendsFor(recipient);
    expect(send?.settled_outcome).toBe('REFUSED');
    const events = await readOutboxEvents(db(), { aggregateId: notice?.id ?? '' });
    const failed = events.find((e) => e.event_type === 'fixora.engagement.notification_failed');
    expect(failed?.event_version).toBe(2);
    expect(failed?.payload_json).toMatchObject({
      final: true,
      escalate: false,
      final_reason: 'NOT_ELIGIBLE',
      message_class: 'PROMOTIONAL',
      campaign_recipient_id: send?.campaign_recipient_id,
      campaign_send_outcome: 'REFUSED',
    });
    // D-8 (review major 1): a refusal waits for nobody, so the FAILED_FINAL backlog does not count it
    const health = await inTx((tx: Transaction) =>
      offWorld().app.runtime.notifications.readNotificationHealth(tx),
    );
    expect(health.filter((row) => row.backlog === 'FAILED_FINAL')).toEqual([]);
  });

  test('D-4: test mode, recorded consent, enabled preference and a permitting policy: delivered in-app, settled DELIVERED', async () => {
    const recipient = newId();
    testWorld().answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(testWorld()), sendEvent(recipient));
    await runJob(testWorld().worker.sendNotificationJob);
    const [notice] = await noticesFor(recipient);
    expect(notice?.state).toBe('DELIVERED');
    const [send] = await sendsFor(recipient);
    expect(send?.settled_outcome).toBe('DELIVERED');
    const delivered = (await readOutboxEvents(db(), { aggregateId: notice?.id ?? '' })).find(
      (e) => e.event_type === 'fixora.engagement.notification_delivered',
    );
    expect(delivered?.event_version).toBe(2);
    expect(delivered?.payload_json).toMatchObject({
      message_class: 'PROMOTIONAL',
      campaign_recipient_id: send?.campaign_recipient_id,
      campaign_send_outcome: 'DELIVERED',
    });
  });

  test.each([
    [
      'no recorded consent (the in-app basis is not a marketing consent)',
      { consent: 'NOT_REQUIRED', preference: 'ENABLED' },
    ],
    ['the preference not enabled', { consent: 'GRANTED', preference: 'NOT_SET' }],
  ] as const)('D-4: test mode with %s: refused, settled REFUSED', async (_, answer) => {
    const recipient = newId();
    testWorld().answers.set(recipient, answer);
    await deliver(db, consumer(testWorld()), sendEvent(recipient));
    await runJob(testWorld().worker.sendNotificationJob);
    expect((await noticesFor(recipient))[0]?.state).toBe('FAILED_FINAL');
    expect((await sendsFor(recipient))[0]?.settled_outcome).toBe('REFUSED');
  });

  test('D-4 step 5: no policy version (main) is undecided and refuses', async () => {
    const recipient = newId();
    undecidedWorld().answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(undecidedWorld()), sendEvent(recipient));
    await runJob(undecidedWorld().worker.sendNotificationJob);
    expect((await noticesFor(recipient))[0]?.state).toBe('FAILED_FINAL');
    expect((await sendsFor(recipient))[0]?.settled_outcome).toBe('REFUSED');
  });

  const attemptsFor = (id: string) =>
    inTx((tx: Transaction) => testWorld().app.runtime.notifications.listDeliveryAttempts(tx, id));

  /** One queued promotional notice, sent once and answered FAILED_TRANSIENT, now `RETRYING`. */
  async function retrying(w: World): Promise<{ id: string; recipient: string }> {
    const recipient = newId();
    w.answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(w), sendEvent(recipient));
    const id = (await noticesFor(recipient))[0]?.id ?? '';
    const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
    await uow((tx) =>
      w.app.commands.sendMessage(tx, { actor: SENDER, operationId: newId(), notificationId: id }),
    );
    const open = (await attemptsFor(id)).at(-1);
    await uow((tx) =>
      w.app.commands.recordDeliveryStatus(tx, {
        actor: SENDER,
        operationId: newId(),
        notificationId: id,
        deliveryAttemptId: open?.id ?? '',
        outcome: 'FAILED_TRANSIENT',
      }),
    );
    await runJob(w.worker.retryDeliveryJob);
    expect((await noticesFor(recipient))[0]?.state).toBe('RETRYING');
    return { id, recipient };
  }
  const send = (w: World, id: string) =>
    inContext(() =>
      w.app.deliverInApp({ actor: SENDER, operationId: newId(), notificationId: id }),
    );
  const retry = (w: World, id: string) =>
    inContext(() =>
      w.app.retryDelivery.resendInApp({
        actor: RETRIER,
        operationId: newId(),
        notificationId: id,
        retryPolicy: SETTINGS.retry.retryPolicy,
      }),
    );

  // Constitution section 24: "immediately before delivery" holds for every attempt, not the first only
  test.each([
    [
      'the consent withdrawn',
      { consent: 'NOT_GRANTED', preference: 'ENABLED' },
      'CONSENT_NOT_GRANTED',
    ],
    [
      'the preference switched off',
      { consent: 'GRANTED', preference: 'DISABLED' },
      'PREFERENCE_NOT_ENABLED',
    ],
    ['marketing suppressed', null, 'SUPPRESSED'],
  ] as const)(
    'FIX-VS-011: a retry rechecks again: %s after the first attempt ends it NOT_ELIGIBLE, with no second attempt and nobody escalated to',
    async (_name, answer, reason) => {
      const w = testWorld();
      const { id, recipient } = await retrying(w);
      if (answer === null) {
        await inContext(() =>
          inTx((tx) =>
            w.app.commands.createSuppression(tx, {
              actor: STAFF,
              operationId: newId(),
              userId: recipient,
              channel: 'IN_APP',
              reasonCode: 'COMPLAINT',
            }),
          ),
        );
      } else w.answers.set(recipient, answer);
      await retry(w, id);
      expect((await noticesFor(recipient))[0]).toMatchObject({
        state: 'FAILED_FINAL',
        final_reason: 'NOT_ELIGIBLE',
      });
      expect(await attemptsFor(id)).toHaveLength(1);
      expect((await sendsFor(recipient))[0]?.settled_outcome).toBe('REFUSED');
      const last = (await readOutboxEvents(db(), { aggregateId: id })).at(-1);
      expect(last?.payload_json).toMatchObject({ final: true, escalate: false });
      const [refused] = (await readAuditEvents(db(), { actorId: RETRIER.id })).filter(
        (r) => r.resource_id === id && r.action === 'engagement.notification.failed-final',
      );
      expect(refused?.after_summary).toMatchObject({ eligibility_reason: reason });
    },
  );

  test('FIX-VS-011: a retry whose facts still permit is sent (the three refusals above are live)', async () => {
    const { id, recipient } = await retrying(testWorld());
    await retry(testWorld(), id);
    expect((await noticesFor(recipient))[0]?.state).toBe('DELIVERED');
    expect(await attemptsFor(id)).toHaveLength(2);
  });

  test('FIX-VS-011: the promotional policy cannot be read: nothing is sent, the notice stays QUEUED and goes once the policy answers', async () => {
    let down = true;
    const w = newWorld(db, {
      promotionalDelivery: 'TEST',
      promotionalPolicy: {
        evaluate: () => (down ? Promise.reject(new Error('the policy is down')) : PERMIT()),
      },
    });
    const recipient = newId();
    w.answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(w), sendEvent(recipient));
    const id = (await noticesFor(recipient))[0]?.id ?? '';
    await expect(send(w, id)).rejects.toMatchObject({ code: 'ENGAGEMENT_PORT_UNAVAILABLE' });
    expect((await noticesFor(recipient))[0]?.state).toBe('QUEUED');
    expect(await attemptsFor(id)).toEqual([]);
    down = false;
    await send(w, id);
    expect((await noticesFor(recipient))[0]?.state).toBe('DELIVERED');
  });

  test('FIX-VS-011: two campaigns for one person are decided one after the other, so the second policy read sees the first send', async () => {
    let reading = 0;
    let most = 0;
    const sentWhenRead: number[] = [];
    const recipient = newId();
    const w = newWorld(db, {
      promotionalDelivery: 'TEST',
      promotionalPolicy: {
        evaluate: async () => {
          reading += 1;
          most = Math.max(most, reading);
          // long enough for the other send to reach its own read if nothing held it back
          await new Promise((resolve) => setTimeout(resolve, 400));
          const sent = (await noticesFor(recipient)).filter((n) => n.state !== 'QUEUED');
          sentWhenRead.push(sent.length);
          reading -= 1;
          return PERMIT();
        },
      },
    });
    w.answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(w), sendEvent(recipient));
    await deliver(db, consumer(w), sendEvent(recipient));
    const ids = (await noticesFor(recipient)).map((n) => n.id);
    expect(ids).toHaveLength(2);
    await Promise.all(ids.map((id) => send(w, id)));
    expect(most).toBe(1);
    expect(sentWhenRead).toEqual([0, 1]);
  });

  test('FIX-VS-011: a template of the campaign that is not marked promotional is never used: recorded for a person, no notice on its channel', async () => {
    await inContext(() =>
      inTx(async (tx) => {
        const { templates } = offWorld().app.runtime;
        const template = await templates.createTemplate(tx, {
          templateKey: entry.templateKey,
          channel: 'EMAIL',
          messageClass: 'TRANSACTIONAL',
        });
        await templates.appendTemplateVersion(tx, template.id, template.version, {
          subjectText: 'A service notice',
          bodyText: 'A service notice.',
        });
      }),
    );
    const recipient = newId();
    const event = sendEvent(recipient);
    await deliver(db, consumer(offWorld()), event);
    expect((await noticesFor(recipient)).map((n) => n.channel)).toEqual(['IN_APP']);
    expect(await needsPerson(event.event_id)).toEqual(['ENGAGEMENT_TEMPLATE_NOT_CONFIGURED']);
    await runJob(offWorld().worker.sendNotificationJob);
  });

  test("D-14: the erasure pass deletes the person's promotional sends; a send request for a person under erasure creates nothing", async () => {
    const w = offWorld();
    const erasure = (name: keyof typeof ERASURE_CONSUMERS) =>
      consumerNamed(w.worker.erasureConsumers, ERASURE_CONSUMERS[name]);
    const recipient = newId();
    await deliver(db, consumer(w), sendEvent(recipient));
    await runJob(w.worker.sendNotificationJob);
    expect(await sendsFor(recipient)).toHaveLength(1);
    const intent = newId();
    await deliver(
      db,
      erasure('deletionDue'),
      envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
        user_id: recipient,
        effective_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    await deliver(
      db,
      erasure('erasureRequested'),
      envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
        intent_id: intent,
        generation: 1,
        user_id: recipient,
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    await deliver(
      db,
      erasure('cleared'),
      envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
        intent_id: intent,
        generation: 1,
        source_domain: 'customer-identity',
        window_ends_at: new Date(Date.now() - 60_000).toISOString(),
        decided_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    // under way once cleared (FIX-ENG-004 review M-3): a later send request for the person is skipped, nothing written
    expect(await deliver(db, consumer(w), sendEvent(recipient))).toMatchObject({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await sendsFor(recipient)).toHaveLength(1);
    await inContext(() => w.worker.runErasureHardDeletePass({ batchSize: 50 }));
    expect(await sendsFor(recipient)).toEqual([]);
    expect(await noticesFor(recipient)).toEqual([]);
  });

  test('D-5: a send row is never deleted or re-settled outside the erasure pass', async () => {
    const recipient = newId();
    await deliver(db, consumer(offWorld()), sendEvent(recipient));
    await runJob(offWorld().worker.sendNotificationJob);
    const [send] = await sendsFor(recipient);
    if (send === undefined) throw new Error('no send');
    await expect(
      inTx((tx: Transaction) =>
        tx.query('DELETE FROM engagement.promotional_sends WHERE id = $1', [send.id]),
      ),
    ).rejects.toSatisfy((e) => constraintOf(e) === 'promotional_sends_no_delete');
    await expect(
      inTx((tx: Transaction) =>
        tx.query(
          "UPDATE engagement.promotional_sends SET settled_outcome = 'DELIVERED' WHERE id = $1",
          [send.id],
        ),
      ),
    ).rejects.toSatisfy((e) => constraintOf(e) === 'promotional_sends_settled_fixed');
    expect((await sendsFor(recipient))[0]?.settled_outcome).toBe('REFUSED');
    // a promotional notice is created only for a recorded send (review minor 4)
    await expect(
      inContext(() =>
        inTx((tx: Transaction) =>
          offWorld().app.commands.createNotification(tx, {
            actor: { type: 'system', id: actorOf(CAMPAIGN_SEND_CONSUMER).id },
            recipientUserId: recipient,
            notificationType: entry.notificationType,
            channel: 'IN_APP',
            relatedRecordId: newId(),
            sourceEventId: newId(),
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: 'ENGAGEMENT_REQUEST_INVALID' });
  });
});
