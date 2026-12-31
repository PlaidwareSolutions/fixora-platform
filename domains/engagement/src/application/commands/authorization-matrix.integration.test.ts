import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/engagement.test-support.js';
import {
  SETTINGS,
  STAFF,
  type World,
  actorOf,
  ensureCatalogueTemplates,
  inContext,
  newId,
  newWorld,
} from './engagement-app.test-support.js';
import {
  type Stage,
  describeRefusal,
  fingerprint,
  noticeAt,
  refusedWith,
} from './proving.test-support.js';

/**
 * FIX-ENG-005 plan section 4 and D-3: every Engagement command, query and application function
 * against every actor shape on real PostgreSQL. The commands check no permission (the route's
 * `access` did, ADR-0011 S5); they hold the actor's KIND (a registered non-anonymous system actor
 * for the consumers', jobs' and channels' commands, a user for the routed ones) and, for the
 * recipient's own records, PARTICIPATION. Every refusal names its exact error and writes nothing
 * (the fingerprint of every engagement table, the audit rows and the outbox rows). The inventory
 * holds the rows equal to the application's own keys, so a new command without a row fails.
 */
type Shape =
  | 'recipient'
  | 'otherUser'
  | 'staffUser'
  | 'consumer'
  | 'job'
  | 'foreignSystem'
  | 'anonymousSystem'
  | 'unregisteredSystem'
  | 'malformed';

const SHAPES: readonly Shape[] = [
  'recipient',
  'otherUser',
  'staffUser',
  'consumer',
  'job',
  'foreignSystem',
  'anonymousSystem',
  'unregisteredSystem',
  'malformed',
];
const SYSTEMS: readonly Shape[] = ['consumer', 'job', 'foreignSystem'];
const USERS: readonly Shape[] = ['recipient', 'otherUser', 'staffUser'];

const ANONYMOUS_ID = SYSTEM_ACTORS.entries.find((e) => e.kind === 'anonymous')?.actor_id ?? '';
// a registered actor of another domain: accepted by kind (FIX-ENG-002 D-1: "any registered
// non-anonymous system actor"; only the composition root can reach these commands)
const FOREIGN_ID =
  SYSTEM_ACTORS.entries.find((e) => e.kind !== 'anonymous' && !e.key.startsWith('engagement.'))
    ?.actor_id ?? '';

const READERS = { audit: readAuditEvents, outbox: readOutboxEvents };
const SYSTEM_ONLY = /actor must be a registered system actor/;
const USER_ONLY = /actor must be \{ type: 'user', userId \}/;

interface Fixture {
  readonly recipient: string;
  readonly id: string;
  readonly attemptId?: string;
  readonly reviewId?: string;
  readonly workOrderId?: string;
  /** FIX-ENG-008: the reference of the recipient's own referral (stage `REFERRAL`). */
  readonly reference?: string;
}

interface Row {
  /** The application key: `commands.x`, `queries.x`, `deliverInApp`, `retryDelivery.x`. */
  readonly key: string;
  readonly stage: Stage | 'NONE' | 'REVIEW' | 'REFERRAL';
  readonly allow: readonly Shape[];
  /** The outcome of an allowed shape (a result outcome, or the specified refusal after the actor check). */
  readonly allowed: string;
  /** The refusal of a shape that is not allowed (a code, or a `TypeError` pattern). */
  readonly denied: (shape: Shape) => string | RegExp;
  readonly run: (actor: unknown, f: Fixture, userId: string) => Promise<unknown>;
}

describe('FIX-ENG-005: the Engagement command-level authorization matrix', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const app = () => world().app;
  const otherUser = newId();

  function actor(shape: Shape, f: Fixture): unknown {
    switch (shape) {
      case 'recipient':
        return { type: 'user', userId: f.recipient };
      case 'otherUser':
        return { type: 'user', userId: otherUser };
      case 'staffUser':
        return STAFF;
      case 'consumer':
        return actorOf('engagement.work-completed');
      case 'job':
        return actorOf('engagement.send-notification');
      case 'foreignSystem':
        return { type: 'system', id: FOREIGN_ID };
      case 'anonymousSystem':
        return { type: 'system', id: ANONYMOUS_ID };
      case 'unregisteredSystem':
        return { type: 'system', id: newId() };
      case 'malformed':
        return { type: 'user', userId: 'not-a-uuid' };
    }
  }
  /** The user id a query is asked for, by shape (a query takes no actor, only the caller's id). */
  const userIdOf = (shape: Shape, f: Fixture): string =>
    shape === 'recipient' ? f.recipient : shape === 'otherUser' ? otherUser : STAFF.userId;

  /** The reference of a person's own referral, read from the table (FIX-ENG-008). */
  const ownReference = (userId: string): Promise<string | undefined> =>
    uow(
      async (tx) =>
        (
          await tx.query<{ reference: string }>(
            'SELECT reference FROM engagement.referrals WHERE referrer_user_id = $1',
            [userId],
          )
        ).rows[0]?.reference,
    );

  const systemDenied = () => SYSTEM_ONLY;
  const userDenied = () => USER_ONLY;

  const ROWS: readonly Row[] = [
    {
      key: 'commands.createNotification',
      stage: 'NONE',
      allow: SYSTEMS,
      allowed: 'created',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.createNotification(tx, {
            actor: a,
            recipientUserId: f.recipient,
            notificationType: 'WORK_COMPLETED',
            channel: 'IN_APP',
            relatedRecordId: newId(),
            sourceEventId: newId(),
          }),
        ),
    },
    {
      key: 'commands.queueNotification',
      stage: 'CREATED',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.queueNotification(tx, {
            actor: a,
            operationId: newId(),
            notificationId: f.id,
          }),
        ),
    },
    {
      key: 'commands.sendMessage',
      stage: 'QUEUED',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.sendMessage(tx, { actor: a, operationId: newId(), notificationId: f.id }),
        ),
    },
    {
      key: 'commands.recordDeliveryStatus',
      stage: 'SENT',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.recordDeliveryStatus(tx, {
            actor: a,
            operationId: newId(),
            notificationId: f.id,
            deliveryAttemptId: f.attemptId,
            outcome: 'DELIVERED',
          }),
        ),
    },
    {
      key: 'commands.requestReview',
      stage: 'NONE',
      allow: SYSTEMS,
      allowed: 'created',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.requestReview(tx, {
            actor: a,
            workOrderId: newId(),
            requestedOfUserId: f.recipient,
          }),
        ),
    },
    {
      key: 'commands.markNotificationRead',
      stage: 'DELIVERED',
      allow: ['recipient'],
      allowed: 'changed',
      // FIX-ENG-002 D-11: another person, staff included, gets the one non-participant answer
      denied: (shape) =>
        shape === 'otherUser' || shape === 'staffUser'
          ? 'ENGAGEMENT_ACTOR_NOT_PERMITTED'
          : USER_ONLY,
      run: (a, f) =>
        uow((tx) =>
          app().commands.markNotificationRead(tx, {
            actor: a,
            operationId: newId(),
            notificationId: f.id,
          }),
        ),
    },
    {
      // the permission is the route's (`message-template.version.create`, staff, power action)
      key: 'commands.createTemplateVersion',
      stage: 'NONE',
      allow: USERS,
      allowed: 'created',
      denied: userDenied,
      run: async (a) => {
        // once the template exists, a new version names the version its author read (review m3)
        const version = await uow(
          async (tx) =>
            (await app().runtime.templates.findTemplate(tx, 'TECHNICIAN_ASSIGNED', 'IN_APP'))
              ?.version,
        );
        return uow((tx) =>
          app().commands.createTemplateVersion(tx, {
            actor: a,
            operationId: newId(),
            templateKey: 'TECHNICIAN_ASSIGNED',
            channel: 'IN_APP',
            body: 'You have an update in Fixora.',
            ...(version === undefined ? {} : { expectedVersion: version }),
          }),
        );
      },
    },
    {
      // the permission is the route's (`suppression.create`, staff, power action)
      key: 'commands.createSuppression',
      stage: 'NONE',
      allow: USERS,
      allowed: 'created',
      denied: userDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.createSuppression(tx, {
            actor: a,
            operationId: newId(),
            userId: f.recipient,
            channel: 'EMAIL',
            reasonCode: 'COMPLAINT',
          }),
        ),
    },
    {
      // FIX-VS-010 plan section 12: the permission is the route's (`notification.delivery-drill`,
      // staff, power action). This world names no test customer, so the drill is off for everybody;
      // what it does when it is on is `delivery-drill.integration.test.ts`
      key: 'commands.failNotificationForDrill',
      stage: 'QUEUED',
      allow: USERS,
      allowed: 'ENGAGEMENT_DELIVERY_DRILL_OFF',
      denied: userDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.failNotificationForDrill(tx, {
            actor: a,
            recipientUserId: f.recipient,
            notificationType: 'WORK_COMPLETED',
            relatedRecordId: newId(),
            reasonCode: 'MATRIX',
          }),
        ),
    },
    {
      key: 'commands.submitReview',
      stage: 'REVIEW',
      allow: ['recipient'],
      // FIX-HO-014 P4-3: the person asked submits; anyone else, staff included, the one answer
      allowed: 'changed',
      denied: (shape) =>
        shape === 'otherUser' || shape === 'staffUser'
          ? 'ENGAGEMENT_ACTOR_NOT_PERMITTED'
          : USER_ONLY,
      run: (a, f) =>
        uow((tx) =>
          app().commands.submitReview(tx, {
            actor: a,
            operationId: newId(),
            reviewId: f.reviewId,
            expectedVersion: 1,
            answers: { problem_fixed: 'YES' },
          }),
        ),
    },
    {
      key: 'deliverInApp',
      stage: 'QUEUED',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        inContext(() =>
          app().deliverInApp({ actor: a, operationId: newId(), notificationId: f.id }),
        ),
    },
    // FIX-ENG-006 plan D-5: the email send (an in-app fixture: the first send, no hand-off)
    {
      key: 'deliverEmail',
      stage: 'QUEUED',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        inContext(() =>
          app().deliverEmail({ actor: a, operationId: newId(), notificationId: f.id }),
        ),
    },
    // FIX-ENG-006 plan D-8: the delivery webhook's record (an event that changes nothing)
    {
      key: 'processEmailDeliveryWebhook',
      stage: 'NONE',
      allow: SYSTEMS,
      allowed: JSON.stringify('IGNORED'),
      denied: systemDenied,
      run: (a) =>
        uow((tx) =>
          app().processEmailDeliveryWebhook(tx, {
            actor: a,
            providerMessageId: null,
            kind: 'OTHER',
          }),
        ),
    },
    {
      key: 'retryDelivery.decideFailed',
      stage: 'FAILED',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        inContext(() =>
          app().retryDelivery.decideFailed({
            actor: a,
            operationId: newId(),
            notificationId: f.id,
            retryPolicy: SETTINGS.retry.retryPolicy,
          }),
        ),
    },
    {
      key: 'retryDelivery.resendInApp',
      stage: 'RETRYING',
      allow: SYSTEMS,
      allowed: 'changed',
      denied: systemDenied,
      run: (a, f) =>
        inContext(() =>
          app().retryDelivery.resendInApp({
            actor: a,
            operationId: newId(),
            notificationId: f.id,
            retryPolicy: SETTINGS.retry.retryPolicy,
          }),
        ),
    },
    // ---- FIX-ENG-008: the referral. The routed three take no id: each acts on the caller's own ----
    {
      // the permission is the route's (`referral.create`); idempotent per person, so a person who
      // already has one gets it back: the answer is always the caller's own referral
      key: 'commands.createReferral',
      stage: 'NONE',
      allow: USERS,
      allowed: 'own',
      denied: userDenied,
      run: async (a, _f, userId) => {
        const result = await uow((tx) => app().commands.createReferral(tx, { actor: a }));
        if (userId === 'not-a-uuid') return result;
        return (await ownReference(userId)) === result.data.reference ? { outcome: 'own' } : result;
      },
    },
    {
      // the caller's own referral or the not-found answer: never the fixture's, whoever asks
      key: 'commands.markReferralShared',
      stage: 'REFERRAL',
      allow: USERS,
      allowed: 'own',
      denied: userDenied,
      run: async (a, f, userId) => {
        if (userId === 'not-a-uuid') {
          return uow((tx) => app().commands.markReferralShared(tx, { actor: a }));
        }
        const own = await ownReference(userId);
        try {
          const result = await uow((tx) => app().commands.markReferralShared(tx, { actor: a }));
          const mine = result.data.reference === own && result.data.state !== 'CREATED';
          return mine && (userId === f.recipient) === (own === f.reference)
            ? { outcome: 'own' }
            : result;
        } catch (error) {
          if (own === undefined && describeRefusal(error) === 'ENGAGEMENT_REFERRAL_NOT_FOUND') {
            return { outcome: 'own' };
          }
          throw error;
        }
      },
    },
    {
      // the consumer of the sign-up event (Part B): a registered system actor, never a user
      key: 'commands.attributeReferral',
      stage: 'REFERRAL',
      allow: SYSTEMS,
      allowed: 'ATTRIBUTED',
      denied: systemDenied,
      run: (a, f) =>
        uow((tx) =>
          app().commands.attributeReferral(tx, {
            actor: a,
            reference: f.reference,
            referredUserId: newId(),
            sourceEventId: newId(),
            attributedAt: new Date('2026-12-02T12:00:00.000Z'),
          }),
        ),
    },
    // ---- queries: they take the caller's user id (the route's actor), never an actor object ------
    {
      key: 'queries.getNotifications',
      stage: 'DELIVERED',
      allow: USERS,
      allowed: 'scoped',
      denied: () => /GetNotifications: userId must be a lowercase uuid/,
      run: async (_a, f, userId) => {
        const page = await inContext(() => app().queries.getNotifications(userId));
        const ids = page.notifications.map((n) => n.id);
        // the recipient sees the notice; nobody else ever does
        return ids.includes(f.id) === (userId === f.recipient) ? { outcome: 'scoped' } : page;
      },
    },
    {
      key: 'queries.getUnreadNotificationCount',
      stage: 'DELIVERED',
      allow: USERS,
      allowed: 'scoped',
      denied: () => /GetUnreadNotificationCount: userId must be a lowercase uuid/,
      run: async (_a, _f, userId) => {
        const { unread_count: n } = await inContext(() =>
          app().queries.getUnreadNotificationCount(userId),
        );
        const own = await uow(async (tx) =>
          Number(
            (
              await tx.query<{ n: string }>(
                `SELECT count(*) AS n FROM engagement.notifications
                  WHERE recipient_user_id = $1 AND channel = 'IN_APP' AND state = 'DELIVERED' AND read_at IS NULL`,
                [userId],
              )
            ).rows[0]?.n,
          ),
        );
        return n === own ? { outcome: 'scoped' } : { n, own };
      },
    },
    {
      // unscoped by design: staff only, at the route (`notification.delivery-status.read`)
      key: 'queries.getDeliveryStatus',
      stage: 'DELIVERED',
      allow: USERS,
      allowed: 'read',
      denied: () => 'ENGAGEMENT_REQUEST_INVALID',
      run: async (_a, f, userId) => {
        const status = await inContext(() =>
          app().queries.getDeliveryStatus(userId === 'not-a-uuid' ? userId : f.id),
        );
        return status.notification_id === f.id ? { outcome: 'read' } : status;
      },
    },
    {
      key: 'queries.getReview',
      stage: 'REVIEW',
      allow: ['recipient'],
      allowed: 'read',
      denied: () => 'ENGAGEMENT_ACTOR_NOT_PERMITTED',
      run: async (_a, f, userId) => {
        const review = await inContext(() =>
          app().queries.getReview(userId, f.reviewId ?? newId()),
        );
        return review.id === f.reviewId ? { outcome: 'read' } : review;
      },
    },
    {
      // FIX-HO-014 P4-5: the person asked reads their own request of the work order
      key: 'queries.getReviewForWorkOrder',
      stage: 'REVIEW',
      allow: ['recipient'],
      allowed: 'read',
      denied: () => 'ENGAGEMENT_ACTOR_NOT_PERMITTED',
      run: async (_a, f, userId) => {
        const review = await inContext(() =>
          app().queries.getReviewForWorkOrder(userId, f.workOrderId ?? newId()),
        );
        return review.id === f.reviewId ? { outcome: 'read' } : review;
      },
    },
    {
      // FIX-ENG-008 D-5: the caller's own referral or the not-found answer, never the fixture's
      key: 'queries.getReferral',
      stage: 'REFERRAL',
      allow: USERS,
      allowed: 'own',
      denied: () => 'ENGAGEMENT_REQUEST_INVALID',
      run: async (_a, f, userId) => {
        if (userId === 'not-a-uuid') return inContext(() => app().queries.getReferral(userId));
        const own = await ownReference(userId);
        try {
          const referral = await inContext(() => app().queries.getReferral(userId));
          return referral.reference === own && (userId === f.recipient) === (own === f.reference)
            ? { outcome: 'own' }
            : referral;
        } catch (error) {
          if (own === undefined && describeRefusal(error) === 'ENGAGEMENT_REFERRAL_NOT_FOUND') {
            return { outcome: 'own' };
          }
          throw error;
        }
      },
    },
  ];

  const QUERY = (row: Row) => row.key.startsWith('queries.');

  test('the inventory: one row per command, query and application function, and nothing else', () => {
    const a = app();
    expect(Object.keys(a).sort()).toEqual(
      [
        'commands',
        'deliverEmail',
        'deliverInApp',
        'processEmailDeliveryWebhook',
        'queries',
        'retryDelivery',
        'runtime',
        'transitionSink',
        // FIX-ENG-007 D-10: anonymous by design; its authority is the signed token (its own suite)
        'unsubscribeFromMarketing',
      ].sort(),
    );
    const keys = [
      ...Object.keys(a.commands).map((k) => `commands.${k}`),
      ...Object.keys(a.queries).map((k) => `queries.${k}`),
      'deliverInApp',
      'deliverEmail',
      'processEmailDeliveryWebhook',
      ...Object.keys(a.retryDelivery).map((k) => `retryDelivery.${k}`),
    ].sort();
    expect(ROWS.map((r) => r.key).sort()).toEqual(keys);
    // FIX-ENG-006: + deliverEmail, processEmailDeliveryWebhook; FIX-HO-014 Part 4: + getReviewForWorkOrder
    // FIX-ENG-008: + createReferral, markReferralShared, attributeReferral, getReferral
    // FIX-VS-010 plan section 12: + failNotificationForDrill
    expect(keys).toHaveLength(24);
  });

  async function fixture(row: Row): Promise<Fixture> {
    await ensureCatalogueTemplates(app(), inTx);
    if (row.stage === 'NONE') return { recipient: newId(), id: newId() };
    if (row.stage === 'REVIEW') {
      const recipient = newId();
      const workOrderId = newId();
      const review = await uow((tx) =>
        app().commands.requestReview(tx, {
          actor: actorOf('engagement.work-completed'),
          workOrderId,
          requestedOfUserId: recipient,
        }),
      );
      return { recipient, id: newId(), reviewId: review.aggregateId, workOrderId };
    }
    if (row.stage === 'REFERRAL') {
      const recipient = newId();
      const referral = await uow((tx) =>
        app().commands.createReferral(tx, { actor: { type: 'user', userId: recipient } }),
      );
      return { recipient, id: referral.aggregateId, reference: referral.data.reference };
    }
    return noticeAt(world(), inTx, row.stage);
  }

  const outcomeOf = (value: unknown): string =>
    typeof value === 'object' && value !== null && 'outcome' in value
      ? String(value.outcome)
      : JSON.stringify(value);

  const executed = { allow: 0, deny: 0 };

  for (const row of ROWS) {
    test(`${row.key}: allow ${row.allow.join('+')}; every other shape refused with its exact error and nothing written`, async () => {
      const mismatches: string[] = [];
      const f = await fixture(row);
      const before = await fingerprint(db, READERS, [f.recipient, otherUser]);
      const shapes: readonly Shape[] = QUERY(row) ? [...USERS, 'malformed'] : SHAPES;
      for (const shape of shapes) {
        if (row.allow.includes(shape)) continue;
        const userId = shape === 'malformed' ? 'not-a-uuid' : userIdOf(shape, f);
        const got = await refusedWith(row.run(actor(shape, f), f, userId));
        const want = row.denied(shape);
        const ok = typeof want === 'string' ? got === want : want.test(got);
        if (!ok) mismatches.push(`${shape}: ${got} (wanted ${String(want)})`);
        executed.deny += 1;
      }
      expect(await fingerprint(db, READERS, [f.recipient, otherUser])).toBe(before);
      for (const shape of row.allow) {
        const fresh = shape === row.allow[0] ? f : await fixture(row);
        const userId = userIdOf(shape, fresh);
        let got: string;
        try {
          got = outcomeOf(await row.run(actor(shape, fresh), fresh, userId));
        } catch (error) {
          got = describeRefusal(error);
        }
        if (got !== row.allowed) mismatches.push(`ALLOW ${shape}: ${got} (wanted ${row.allowed})`);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell: the counts cannot shrink without this file changing', () => {
    const cells = ROWS.reduce((n, r) => n + (QUERY(r) ? USERS.length + 1 : SHAPES.length), 0);
    const allowed = ROWS.reduce((n, r) => n + r.allow.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(cells - allowed);
  });

  test('D-11 at the command: an unknown id, an e-mail notice and a notice not yet delivered answer exactly as another person does', async () => {
    const delivered = await noticeAt(world(), inTx, 'DELIVERED');
    const queued = await noticeAt(world(), inTx, 'QUEUED', delivered.recipient);
    const mark = (userId: string, id: string) =>
      refusedWith(
        uow((tx) =>
          app().commands.markNotificationRead(tx, {
            actor: { type: 'user', userId },
            operationId: newId(),
            notificationId: id,
          }),
        ),
      );
    const before = await fingerprint(db, READERS, [delivered.recipient]);
    expect(await mark(otherUser, delivered.id)).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    expect(await mark(delivered.recipient, newId())).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    expect(await mark(delivered.recipient, queued.id)).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    const review = (userId: string, id: string) =>
      refusedWith(inContext(() => app().queries.getReview(userId, id)));
    expect(await review(delivered.recipient, newId())).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    // FIX-HO-014 P4-5: a work order with no feedback request answers as another person's does
    expect(
      await refusedWith(
        inContext(() => app().queries.getReviewForWorkOrder(delivered.recipient, newId())),
      ),
    ).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    expect(await fingerprint(db, READERS, [delivered.recipient])).toBe(before);
  });
});
