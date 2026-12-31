import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type ContactFactsAnswer,
  type EngagementApplication,
  composeEngagementApplication,
} from '../../contracts/application.js';
import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import {
  createTemplateWithVersion,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { preferenceProjectionRepository } from '../../infrastructure/repositories/preference-projection-repository.js';
import {
  NOTICE_CONSUMERS,
  PREFERENCE_CHANGED_CONSUMER,
  CAMPAIGN_SEND_CONSUMER,
  REFERRAL_ATTRIBUTION_CONSUMER,
  REVIEW_REQUEST_CONSUMER,
} from './consumers.js';
import {
  decideFailedNotificationCommand,
  retryNotificationCommand,
} from './notification-commands.js';
import {
  SETTINGS,
  STAFF,
  type World,
  consumerNamed,
  contracts,
  deliver,
  ensureCatalogueTemplates,
  envelope,
  inContext,
  newId,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';
import { ERASURE_CONSUMERS } from './erasure.js';
import { PRIVACY_EXPORT_CONSUMER } from './privacy-export-section.js';
import {
  CONSUMER,
  RETRIER,
  SENDER,
  fingerprint,
  noticeAt,
  refusedWith,
  stateOf,
} from './proving.test-support.js';

/**
 * FIX-ENG-005 plan D-7, D-8, D-10 to D-12 on real PostgreSQL, with the real outbox and scripted
 * Customer & Identity and recipient ports: every consent and preference failure sends nothing; the
 * configuration a decision reads fails closed and is recorded; the provider-ambiguity stub, the
 * final failure and the OD-W7-19 placeholder (a FAILED_FINAL notice is moved or resent by nothing);
 * stale versions, replays and concurrent pairs; and every one of the twelve consumers delivered
 * twice, concurrently and without its marker, out of order and poisoned. Every refusal names its
 * exact code and leaves the nothing-written fingerprint unchanged.
 */
const READERS = { audit: readAuditEvents, outbox: readOutboxEvents };
const SENT = 'fixora.engagement.notification_sent';
const FAILED = 'fixora.engagement.notification_failed';

const REFUSING: readonly (readonly [string, ContactFactsAnswer, string])[] = [
  ['consent withdrawn', { consent: 'NOT_GRANTED', preference: 'ENABLED' }, 'CONSENT_NOT_GRANTED'],
  ['consent never granted', { consent: 'UNDECIDED', preference: 'ENABLED' }, 'CONSENT_NOT_GRANTED'],
  [
    'preference never set',
    { consent: 'NOT_REQUIRED', preference: 'NOT_SET' },
    'PREFERENCE_NOT_ENABLED',
  ],
  [
    'preference switched off',
    { consent: 'NOT_REQUIRED', preference: 'DISABLED' },
    'PREFERENCE_NOT_ENABLED',
  ],
  ['an answer nobody knows', { consent: 'MAYBE', preference: 'YES' }, 'CONSENT_NOT_GRANTED'],
];
const FAILING: readonly (readonly [string, Error])[] = [
  ['the port rejects', new Error('the decision pool refused')],
  ["the pool's acquire timeout", new Error('timeout exceeded when trying to connect')],
];

describe('FIX-ENG-005: the Engagement failure battery', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const fp = (users: readonly string[] = []) => fingerprint(db, READERS, users);
  const attempts = (id: string) => uow((tx) => notificationRepository.listDeliveryAttempts(tx, id));
  const events = async (id: string) =>
    (await readOutboxEvents(db(), { aggregateId: id })).map((e) => e.event_type);
  const at = (stage: Parameters<typeof noticeAt>[2], recipient?: string) =>
    noticeAt(world(), inTx, stage, recipient);
  const app = () => world().app;
  const logger = () =>
    createLogger({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      sink: createMemorySink(),
    });
  /** An application composed as production composes it, with one dependency replaced. */
  const composed = (deps: Partial<Parameters<typeof composeEngagementApplication>[0]>) =>
    composeEngagementApplication({
      database: db(),
      logger: logger(),
      outbox: createOutbox({ contracts }),
      clock: () => world().now,
      ...deps,
    });
  const deliverWith = (a: EngagementApplication, id: string, actor = SENDER) =>
    inContext(() => a.deliverInApp({ actor, operationId: newId(), notificationId: id }));
  const auditOf = async (id: string, actorId: string) =>
    (await readAuditEvents(db(), { actorId })).filter((r) => r.resource_id === id);

  // ---- D-7: consent and preference -----------------------------------------------------------

  describe('consent and preference: every failure mode sends nothing', () => {
    test.each(REFUSING)(
      'at the first send, %s (with a projection that lags and says enabled): withheld with its reason, no attempt, no send event, nothing in the inbox',
      async (_name, answer, reason) => {
        const { id, recipient } = await at('QUEUED');
        await uow((tx) =>
          tx.query(
            `INSERT INTO engagement.preference_projections (user_id, channel, topic, enabled, source_occurred_at)
             VALUES ($1, 'IN_APP', 'service_updates', true, now())`,
            [recipient],
          ),
        );
        world().answers.set(recipient, answer);
        const sent = await deliverWith(app(), id);
        expect([sent.outcome, sent.data.withheld_reason]).toEqual(['withheld', reason]);
        expect(await stateOf(inTx, id)).toBe('QUEUED');
        expect(await attempts(id)).toEqual([]);
        expect(await events(id)).not.toContain(SENT);
        const inbox = await inContext(() => app().queries.getNotifications(recipient));
        expect(inbox.notifications).toEqual([]);
        // the job never retries it (OD-ENG-003-01 placeholder C)
        await runJob(world().worker.sendNotificationJob);
        expect(await attempts(id)).toEqual([]);
      },
    );

    test.each(FAILING)(
      'at the first send, %s: ENGAGEMENT_PORT_UNAVAILABLE (retryable) and nothing written',
      async (_name, failure) => {
        const { id, recipient } = await at('QUEUED');
        world().answers.set(recipient, failure);
        const before = await fp([recipient]);
        expect(await refusedWith(deliverWith(app(), id))).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
        expect(await fp([recipient])).toBe(before);
      },
    );

    test('at the first send, with no port composed: ENGAGEMENT_PORT_UNAVAILABLE and nothing written', async () => {
      const { id, recipient } = await at('QUEUED');
      const before = await fp([recipient]);
      const bare = composed({});
      expect(await refusedWith(deliverWith(bare, id))).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
      expect(await fp([recipient])).toBe(before);
    });

    test('a suppression of the channel: withheld SUPPRESSED, nothing sent', async () => {
      const { id, recipient } = await at('QUEUED');
      await uow((tx) =>
        app().commands.createSuppression(tx, {
          actor: STAFF,
          operationId: newId(),
          userId: recipient,
          channel: 'IN_APP',
          reasonCode: 'COMPLAINT',
        }),
      );
      const sent = await deliverWith(app(), id);
      expect(sent.data.withheld_reason).toBe('SUPPRESSED');
      expect(await attempts(id)).toEqual([]);
    });

    test.each(REFUSING)(
      'at the retry, %s: the retry is abandoned FAILED_FINAL (NOT_ELIGIBLE), escalated, and no second attempt or send event exists',
      async (_name, answer) => {
        const { id, recipient } = await at('RETRYING');
        world().answers.set(recipient, answer);
        const done = await inContext(() =>
          app().retryDelivery.resendInApp({
            actor: RETRIER,
            operationId: newId(),
            notificationId: id,
            retryPolicy: SETTINGS.retry.retryPolicy,
          }),
        );
        expect(done.data.notification.state).toBe('FAILED_FINAL');
        expect(await attempts(id)).toHaveLength(1);
        const all = await events(id);
        expect(all.filter((e) => e === SENT)).toHaveLength(1);
        const last = (await readOutboxEvents(db(), { aggregateId: id })).at(-1);
        expect(last?.payload_json).toMatchObject({
          final: true,
          final_reason: 'NOT_ELIGIBLE',
          escalate: true,
        });
      },
    );

    test.each(FAILING)(
      'at the retry, %s: ENGAGEMENT_PORT_UNAVAILABLE, the notice stays RETRYING, nothing written',
      async (_name, failure) => {
        const { id, recipient } = await at('RETRYING');
        world().answers.set(recipient, failure);
        const before = await fp([recipient]);
        expect(
          await refusedWith(
            inContext(() =>
              app().retryDelivery.resendInApp({
                actor: RETRIER,
                operationId: newId(),
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
              }),
            ),
          ),
        ).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
        expect(await fp([recipient])).toBe(before);
        expect(await stateOf(inTx, id)).toBe('RETRYING');
      },
    );

    test('at creation: a person who cannot read in-app notices gets no notice; a preference that is off still gets one created, and the send withholds it; a port failure is retried with nothing written', async () => {
      await ensureCatalogueTemplates(app(), inTx);
      const c = consumerNamed(world().worker.consumers, NOTICE_CONSUMERS.PRIVACY_EXPORT_READY);
      const noticesOf = (user: string) =>
        uow((tx) =>
          tx.query<{ id: string; state: string }>(
            'SELECT id, state FROM engagement.notifications WHERE recipient_user_id = $1',
            [user],
          ),
        ).then((r) => r.rows);
      const ready = (user: string) =>
        envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_READY, {
          export_id: newId(),
          user_id: user,
          ready_at: '2026-11-25T12:00:00.000Z',
        });
      for (const [name, answer, reason] of REFUSING) {
        const user = newId();
        world().answers.set(user, answer);
        expect((await deliver(db, c, ready(user))).outcome, name).toBe('applied');
        const notices = await noticesOf(user);
        if (reason === 'CONSENT_NOT_GRANTED') {
          expect(notices, name).toEqual([]);
        } else {
          // D-6: the preference is the send's recheck, never read at creation
          expect(
            notices.map((n) => n.state),
            name,
          ).toEqual(['QUEUED']);
          const id = notices[0]?.id ?? '';
          expect((await deliverWith(app(), id)).data.withheld_reason, name).toBe(reason);
          expect(await attempts(id), name).toEqual([]);
        }
      }
      for (const [name, failure] of FAILING) {
        const user = newId();
        world().answers.set(user, failure);
        const before = await fp([user]);
        expect(await refusedWith(deliver(db, c, ready(user))), name).toBe(
          'ENGAGEMENT_PORT_UNAVAILABLE',
        );
        expect(await fp([user]), name).toBe(before);
      }
    });
  });

  // ---- D-8: configuration a decision reads -----------------------------------------------------

  describe('policy versions: configuration a decision reads fails closed and is recorded', () => {
    test('quiet hours (OD-W7-10), none configured: an email notice is withheld QUIET_HOURS_UNCONFIGURED; an in-app notice is not held', async () => {
      // FIX-ENG-006 D-12: an EMAIL preference counts only after a switch-on record (none on main),
      // so this proof composes a test record and a preference changed after it
      const recipient = newId();
      const id = await uow(async (tx) => {
        const { templateVersion } = await createTemplateWithVersion(tx, 'EMAIL');
        const n = await notificationRepository.createNotification(tx, {
          recipientUserId: recipient,
          notificationType: 'WORK_COMPLETED',
          channel: 'EMAIL',
          templateVersionId: templateVersion.id,
        });
        await preferenceProjectionRepository.projectPreference(tx, {
          userId: recipient,
          channel: 'EMAIL',
          topic: 'service_updates',
          enabled: true,
          sourceOccurredAt: new Date('2026-11-02T00:00:00.000Z'),
        });
        return n.id;
      });
      const switchedOn = composed({
        contactFacts: {
          contactFacts: () => Promise.resolve({ consent: 'NOT_REQUIRED', preference: 'ENABLED' }),
        },
        emailSwitchOn: { switchedOnAt: '2026-11-01T00:00:00.000Z', decisionRecord: 'test only' },
      });
      await uow((tx) =>
        switchedOn.commands.queueNotification(tx, {
          actor: CONSUMER,
          operationId: newId(),
          notificationId: id,
        }),
      );
      const sent = await uow((tx) =>
        switchedOn.commands.sendMessage(tx, {
          actor: SENDER,
          operationId: newId(),
          notificationId: id,
        }),
      );
      expect([sent.outcome, sent.data.withheld_reason]).toEqual([
        'withheld',
        'QUIET_HOURS_UNCONFIGURED',
      ]);
      expect(await attempts(id)).toEqual([]);
      const inApp = await at('QUEUED');
      expect((await deliverWith(app(), inApp.id)).data.notification.state).toBe('DELIVERED');
    });

    test('quiet hours: any value (a version nobody decided, an unknown answer) is refused and writes nothing; a failing read is ENGAGEMENT_PORT_UNAVAILABLE and writes nothing', async () => {
      const facts = {
        contactFacts: () => Promise.resolve({ consent: 'NOT_REQUIRED', preference: 'ENABLED' }),
      };
      for (const value of [{ version: 2, start: '21:00' }, 'UNKNOWN', 0]) {
        const { id, recipient } = await at('QUEUED');
        const before = await fp([recipient]);
        const configured = composed({
          contactFacts: facts,
          quietHours: { current: () => Promise.resolve(value as never) },
        });
        expect(await refusedWith(deliverWith(configured, id))).toMatch(
          /TypeError: .*no quiet-hours shape is decided, OD-W7-10/,
        );
        expect(await fp([recipient])).toBe(before);
      }
      const { id, recipient } = await at('QUEUED');
      const before = await fp([recipient]);
      const failing = composed({
        contactFacts: facts,
        quietHours: { current: () => Promise.reject(new Error('configuration unreadable')) },
      });
      expect(await refusedWith(deliverWith(failing, id))).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
      expect(await fp([recipient])).toBe(before);
    });

    test.each([
      ['none configured', null],
      ['a malformed value', { policyName: 'Not A Name', policyVersion: 0, maxAttempts: -1 }],
      ['an unknown shape', 'three attempts'],
    ])(
      'retry settings, %s: no retry; the final failure RETRY_POLICY_UNCONFIGURED, escalated, naming no settings',
      async (_name, retryPolicy) => {
        const { id } = await at('FAILED');
        const done = await inContext(() =>
          app().retryDelivery.decideFailed({
            actor: RETRIER,
            operationId: newId(),
            notificationId: id,
            retryPolicy,
          }),
        );
        expect(done.data.notification.state).toBe('FAILED_FINAL');
        const rows = await auditOf(id, RETRIER.id);
        expect(rows.map((r) => [r.action, r.after_summary])).toEqual([
          [
            'engagement.notification.failed-final',
            expect.objectContaining({
              reason: 'RETRY_POLICY_UNCONFIGURED',
              escalate: true,
              retry_settings: null,
              retry_settings_version: null,
            }),
          ],
        ]);
      },
    );

    test('retry settings, a changed version: each recorded decision, the final one included, names the settings version it used, the earlier one keeps its own', async () => {
      const v1 = SETTINGS.retry.retryPolicy;
      const v2 = { ...v1, policyVersion: v1.policyVersion + 1 };
      const { id } = await at('FAILED');
      const decide = (retryPolicy: unknown) =>
        inContext(() =>
          app().retryDelivery.decideFailed({
            actor: RETRIER,
            operationId: newId(),
            notificationId: id,
            retryPolicy,
          }),
        );
      // the resend under a version, with a channel that fails instead of answering
      const resendFailing = async (retryPolicy: unknown) => {
        const resent = await uow((tx) =>
          retryNotificationCommand(app().runtime, tx, {
            actor: RETRIER,
            operationId: newId(),
            notificationId: id,
            retryPolicy,
          }),
        );
        await uow((tx) =>
          app().commands.recordDeliveryStatus(tx, {
            actor: SENDER,
            operationId: newId(),
            notificationId: id,
            deliveryAttemptId: resent.data.delivery_attempt_id,
            outcome: 'FAILED_TRANSIENT',
          }),
        );
      };
      await decide(v1);
      await resendFailing(v2);
      await decide(v2);
      // a final decision under v2 (a one-attempt budget, spent): the failed-final row names v2
      await resendFailing(v2);
      const final = await decide({ ...v2, maxAttempts: 1 });
      expect(final.data.notification.state).toBe('FAILED_FINAL');
      const rows = (await auditOf(id, RETRIER.id)).map((r) => [
        r.action,
        (r.after_summary as Record<string, unknown>).retry_settings,
        (r.after_summary as Record<string, unknown>).retry_settings_version,
      ]);
      expect(rows).toEqual([
        ['engagement.notification.retry-scheduled', v1.policyName, v1.policyVersion],
        ['engagement.notification.sent', v2.policyName, v2.policyVersion],
        ['engagement.notification.retry-scheduled', v2.policyName, v2.policyVersion],
        ['engagement.notification.sent', v2.policyName, v2.policyVersion],
        ['engagement.notification.failed-final', v2.policyName, v2.policyVersion],
      ]);
    });
  });

  // ---- D-11: provider ambiguity, the final failure and the OD-W7-19 placeholder --------------

  describe('provider ambiguity and the OD-W7-19 fallback', () => {
    test('an answer not yet received stays SENT, awaited; an UNKNOWN answer stays SENT and flags a person once; an answer is written once', async () => {
      const open = await at('SENT');
      const status = await inContext(() => app().queries.getDeliveryStatus(open.id));
      expect([status.state, status.awaiting]).toEqual(['SENT', 'AWAIT_ANSWER']);
      const answer = (outcome: string) =>
        uow((tx) =>
          app().commands.recordDeliveryStatus(tx, {
            actor: SENDER,
            operationId: newId(),
            notificationId: open.id,
            deliveryAttemptId: open.attemptId,
            outcome,
          }),
        );
      const unknown = await answer('UNKNOWN');
      expect([unknown.data.notification.state, unknown.data.needs_person]).toEqual(['SENT', true]);
      const flagged = (await auditOf(open.id, SENDER.id)).filter(
        (r) => r.action === 'engagement.notification.needs-person',
      );
      expect(flagged).toHaveLength(1);
      const after = await inContext(() => app().queries.getDeliveryStatus(open.id));
      expect([after.state, after.awaiting]).toEqual(['SENT', 'NEEDS_PERSON']);
      // provider ambiguity never becomes assumed success: a later DELIVERED on that attempt is refused
      const before = await fp([open.recipient]);
      expect(await refusedWith(answer('DELIVERED'))).toBe('ENGAGEMENT_WRITE_CONFLICT');
      expect(await fp([open.recipient])).toBe(before);
    });

    test('OD-W7-19: retry exhaustion ends FAILED_FINAL, escalated and recorded; then nothing moves or resends it, the jobs leave it, and the staff read shows it', async () => {
      const { id, recipient } = await at('FAILED');
      const done = await inContext(() =>
        app().retryDelivery.decideFailed({
          actor: RETRIER,
          operationId: newId(),
          notificationId: id,
          retryPolicy: { ...SETTINGS.retry.retryPolicy, maxAttempts: 1 },
        }),
      );
      expect(done.data.notification.state).toBe('FAILED_FINAL');
      // the recorded resolution of the placeholder: the final reason, escalated, in the audit row and the event
      expect((await auditOf(id, RETRIER.id)).map((r) => [r.action, r.after_summary])).toEqual([
        [
          'engagement.notification.failed-final',
          expect.objectContaining({ reason: 'RETRY_BUDGET_EXHAUSTED', escalate: true }),
        ],
      ]);
      const failed = (await readOutboxEvents(db(), { aggregateId: id })).filter(
        (e) => e.event_type === FAILED,
      );
      expect(failed.at(-1)?.payload_json).toMatchObject({
        final: true,
        final_reason: 'RETRY_BUDGET_EXHAUSTED',
        escalate: true,
      });
      const lastAttempt = (await attempts(id)).at(-1)?.id;
      const before = await fp([recipient]);
      const tries: [string, () => Promise<unknown>][] = [
        [
          'queueNotification',
          () =>
            uow((tx) =>
              app().commands.queueNotification(tx, {
                actor: CONSUMER,
                operationId: newId(),
                notificationId: id,
              }),
            ),
        ],
        [
          'sendMessage',
          () =>
            uow((tx) =>
              app().commands.sendMessage(tx, {
                actor: SENDER,
                operationId: newId(),
                notificationId: id,
              }),
            ),
        ],
        ['deliverInApp', () => deliverWith(app(), id)],
        [
          'recordDeliveryStatus',
          () =>
            uow((tx) =>
              app().commands.recordDeliveryStatus(tx, {
                actor: SENDER,
                operationId: newId(),
                notificationId: id,
                deliveryAttemptId: lastAttempt,
                outcome: 'DELIVERED',
              }),
            ),
        ],
        [
          'decideFailed',
          () =>
            inContext(() =>
              app().retryDelivery.decideFailed({
                actor: RETRIER,
                operationId: newId(),
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
              }),
            ),
        ],
        [
          'resendInApp',
          () =>
            inContext(() =>
              app().retryDelivery.resendInApp({
                actor: RETRIER,
                operationId: newId(),
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
              }),
            ),
        ],
        [
          'markNotificationRead',
          () =>
            uow((tx) =>
              app().commands.markNotificationRead(tx, {
                actor: { type: 'user', userId: recipient },
                operationId: newId(),
                notificationId: id,
              }),
            ),
        ],
      ];
      const got: Record<string, string> = {};
      for (const [name, attempt] of tries) got[name] = await refusedWith(attempt());
      expect(got).toEqual({
        queueNotification: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
        sendMessage: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
        deliverInApp: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
        recordDeliveryStatus: 'ENGAGEMENT_WRITE_CONFLICT',
        decideFailed: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
        resendInApp: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
        markNotificationRead: 'ENGAGEMENT_ACTOR_NOT_PERMITTED',
      });
      expect(await fp([recipient])).toBe(before);
      // the jobs leave it: its row, attempts, audit rows and events are unchanged by a run of each
      const own = async () =>
        JSON.stringify([
          await uow((tx) => notificationRepository.loadNotification(tx, id)),
          await attempts(id),
          await events(id),
          (await auditOf(id, SENDER.id)).length,
          (await auditOf(id, RETRIER.id)).length,
        ]);
      const mine = await own();
      await runJob(world().worker.sendNotificationJob);
      await runJob(world().worker.retryDeliveryJob);
      expect(await own()).toBe(mine);
      const status = await inContext(() => app().queries.getDeliveryStatus(id));
      expect([status.state, status.awaiting]).toEqual(['FAILED_FINAL', null]);
    });

    test('a permanent failure ends FAILED_FINAL at once (FAILURE_PERMANENT), escalated', async () => {
      const { id, attemptId } = await at('SENT');
      await uow((tx) =>
        app().commands.recordDeliveryStatus(tx, {
          actor: SENDER,
          operationId: newId(),
          notificationId: id,
          deliveryAttemptId: attemptId,
          outcome: 'FAILED_PERMANENT',
        }),
      );
      await runJob(world().worker.retryDeliveryJob);
      expect(await stateOf(inTx, id)).toBe('FAILED_FINAL');
      expect((await auditOf(id, RETRIER.id)).map((r) => r.after_summary)).toEqual([
        expect.objectContaining({ reason: 'FAILURE_PERMANENT', escalate: true }),
      ]);
    });
  });

  // ---- D-12: stale versions, replays, concurrent pairs -----------------------------------------

  describe('stale versions, replays and concurrent pairs', () => {
    test('a stale expected_version on every command that takes one: VERSION_CONFLICT and nothing written', async () => {
      const cases: [
        string,
        Parameters<typeof noticeAt>[2],
        (id: string, r: string) => Promise<unknown>,
      ][] = [
        [
          'queueNotification',
          'CREATED',
          (id) =>
            uow((tx) =>
              app().commands.queueNotification(tx, {
                actor: CONSUMER,
                operationId: newId(),
                notificationId: id,
                expectedVersion: 99,
              }),
            ),
        ],
        [
          'sendMessage',
          'QUEUED',
          (id) =>
            uow((tx) =>
              app().commands.sendMessage(tx, {
                actor: SENDER,
                operationId: newId(),
                notificationId: id,
                expectedVersion: 99,
              }),
            ),
        ],
        [
          'markNotificationRead',
          'DELIVERED',
          (id, r) =>
            uow((tx) =>
              app().commands.markNotificationRead(tx, {
                actor: { type: 'user', userId: r },
                operationId: newId(),
                notificationId: id,
                expectedVersion: 99,
              }),
            ),
        ],
        [
          'decideFailed',
          'FAILED',
          (id) =>
            uow((tx) =>
              decideFailedNotificationCommand(app().runtime, tx, {
                actor: RETRIER,
                operationId: newId(),
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
                expectedVersion: 99,
              }),
            ),
        ],
        [
          'resendInApp',
          'RETRYING',
          (id) =>
            uow((tx) =>
              retryNotificationCommand(app().runtime, tx, {
                actor: RETRIER,
                operationId: newId(),
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
                expectedVersion: 99,
              }),
            ),
        ],
      ];
      for (const [name, stage, run] of cases) {
        const { id, recipient } = await at(stage);
        const before = await fp([recipient]);
        expect(await refusedWith(run(id, recipient)), name).toBe('VERSION_CONFLICT');
        expect(await fp([recipient]), name).toBe(before);
      }
      // the SENT notice's answer
      const sent = await at('SENT');
      const before = await fp([sent.recipient]);
      expect(
        await refusedWith(
          uow((tx) =>
            app().commands.recordDeliveryStatus(tx, {
              actor: SENDER,
              operationId: newId(),
              notificationId: sent.id,
              deliveryAttemptId: sent.attemptId,
              outcome: 'DELIVERED',
              expectedVersion: 99,
            }),
          ),
        ),
      ).toBe('VERSION_CONFLICT');
      expect(await fp([sent.recipient])).toBe(before);
      // a template version under a stale template version
      await ensureCatalogueTemplates(app(), inTx);
      const t = await fp();
      expect(
        await refusedWith(
          uow((tx) =>
            app().commands.createTemplateVersion(tx, {
              actor: STAFF,
              operationId: newId(),
              templateKey: 'WORK_COMPLETED',
              channel: 'IN_APP',
              body: 'You have an update in Fixora.',
              expectedVersion: 99,
            }),
          ),
        ),
      ).toBe('VERSION_CONFLICT');
      expect(await fp()).toBe(t);
    });

    test('an idempotent replay of every command changes nothing and writes no second audit or event row; an id reused for another command is ENGAGEMENT_IDEMPOTENCY_MISMATCH', async () => {
      const replays: [
        string,
        Parameters<typeof noticeAt>[2] | 'NONE',
        (id: string, r: string, op: string) => Promise<{ outcome: string }>,
      ][] = [
        [
          'queueNotification',
          'CREATED',
          (id, _r, op) =>
            uow((tx) =>
              app().commands.queueNotification(tx, {
                actor: CONSUMER,
                operationId: op,
                notificationId: id,
              }),
            ),
        ],
        [
          'sendMessage',
          'QUEUED',
          (id, _r, op) =>
            uow((tx) =>
              app().commands.sendMessage(tx, {
                actor: SENDER,
                operationId: op,
                notificationId: id,
              }),
            ),
        ],
        [
          'markNotificationRead',
          'DELIVERED',
          (id, r, op) =>
            uow((tx) =>
              app().commands.markNotificationRead(tx, {
                actor: { type: 'user', userId: r },
                operationId: op,
                notificationId: id,
              }),
            ),
        ],
        [
          'decideFailed',
          'FAILED',
          (id, _r, op) =>
            inContext(() =>
              app().retryDelivery.decideFailed({
                actor: RETRIER,
                operationId: op,
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
              }),
            ),
        ],
        [
          'resendInApp',
          'RETRYING',
          (id, _r, op) =>
            inContext(() =>
              app().retryDelivery.resendInApp({
                actor: RETRIER,
                operationId: op,
                notificationId: id,
                retryPolicy: SETTINGS.retry.retryPolicy,
              }),
            ),
        ],
        [
          'createSuppression',
          'NONE',
          (_id, r, op) =>
            uow((tx) =>
              app().commands.createSuppression(tx, {
                actor: STAFF,
                operationId: op,
                userId: r,
                channel: 'EMAIL',
                reasonCode: 'COMPLAINT',
              }),
            ),
        ],
      ];
      for (const [name, stage, run] of replays) {
        const f = stage === 'NONE' ? { id: newId(), recipient: newId() } : await at(stage);
        const op = newId();
        const first = await run(f.id, f.recipient, op);
        expect(first.outcome, name).not.toBe('unchanged');
        const after = await fp([f.recipient]);
        const again = await run(f.id, f.recipient, op);
        expect(again.outcome, name).toBe('unchanged');
        expect(await fp([f.recipient]), name).toBe(after);
      }
      // the source-event key and the one review per job
      await ensureCatalogueTemplates(app(), inTx);
      const event = newId();
      const recipient = newId();
      const create = () =>
        uow((tx) =>
          app().commands.createNotification(tx, {
            actor: CONSUMER,
            recipientUserId: recipient,
            notificationType: 'WORK_COMPLETED',
            channel: 'IN_APP',
            relatedRecordId: newId(),
            sourceEventId: event,
          }),
        );
      expect((await create()).outcome).toBe('created');
      const once = await fp([recipient]);
      expect((await create()).outcome).toBe('unchanged');
      expect(await fp([recipient])).toBe(once);
      const workOrder = newId();
      const ask = (who: string) =>
        uow((tx) =>
          app().commands.requestReview(tx, {
            actor: CONSUMER,
            workOrderId: workOrder,
            requestedOfUserId: who,
          }),
        );
      expect((await ask(recipient)).outcome).toBe('created');
      const asked = await fp([recipient]);
      expect((await ask(recipient)).outcome).toBe('unchanged');
      expect(await refusedWith(ask(newId()))).toBe('ENGAGEMENT_REVIEW_ALREADY_REQUESTED');
      expect(await fp([recipient])).toBe(asked);
      // a template version replayed under its operation id
      const version = await uow(
        async (tx) =>
          (await app().runtime.templates.findTemplate(tx, 'WORK_COMPLETED', 'IN_APP'))?.version,
      );
      const op = newId();
      const append = () =>
        uow((tx) =>
          app().commands.createTemplateVersion(tx, {
            actor: STAFF,
            operationId: op,
            templateKey: 'WORK_COMPLETED',
            channel: 'IN_APP',
            body: 'You have an update in Fixora.',
            ...(version === undefined ? {} : { expectedVersion: version }),
          }),
        );
      expect((await append()).outcome).toBe('created');
      const appended = await fp();
      expect((await append()).outcome).toBe('unchanged');
      expect(await fp()).toBe(appended);
      // one operation id, two commands on one notice
      const q = await at('CREATED');
      const reused = newId();
      await uow((tx) =>
        app().commands.queueNotification(tx, {
          actor: CONSUMER,
          operationId: reused,
          notificationId: q.id,
        }),
      );
      const queued = await fp([q.recipient]);
      expect(
        await refusedWith(
          uow((tx) =>
            app().commands.sendMessage(tx, {
              actor: SENDER,
              operationId: reused,
              notificationId: q.id,
            }),
          ),
        ),
      ).toBe('ENGAGEMENT_IDEMPOTENCY_MISMATCH');
      expect(await fp([q.recipient])).toBe(queued);
    });

    test('concurrent pairs: two first sends hand one attempt to the channel; two read marks write one; two queue moves queue once', async () => {
      const s = await at('QUEUED');
      await Promise.allSettled([deliverWith(app(), s.id), deliverWith(app(), s.id)]);
      expect(await attempts(s.id)).toHaveLength(1);
      expect((await events(s.id)).filter((e) => e === SENT)).toHaveLength(1);
      const d = await at('DELIVERED');
      const mark = () =>
        uow((tx) =>
          app().commands.markNotificationRead(tx, {
            actor: { type: 'user', userId: d.recipient },
            operationId: newId(),
            notificationId: d.id,
          }),
        );
      await Promise.allSettled([mark(), mark()]);
      expect(
        (await auditOf(d.id, d.recipient)).filter(
          (r) => r.action === 'engagement.notification.read',
        ),
      ).toHaveLength(1);
      const c = await at('CREATED');
      const queue = () =>
        uow((tx) =>
          app().commands.queueNotification(tx, {
            actor: CONSUMER,
            operationId: newId(),
            notificationId: c.id,
          }),
        );
      const settled = await Promise.allSettled([queue(), queue()]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await auditOf(c.id, CONSUMER.id)).filter(
          (r) => r.action === 'engagement.notification.queued',
        ),
      ).toHaveLength(1);
    });
  });

  // ---- D-10: every consumer: duplicates, out of order, poison ---------------------------------

  describe('duplicate delivery of every consumed event', () => {
    const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
    const exportConsumer = () =>
      world().worker.privacyExportConsumer({
        storage,
        storageTimeoutMs: 5_000,
        exportState: () => Promise.resolve('open'),
      });
    const all = () => [
      ...world().worker.consumers,
      ...world().worker.erasureConsumers,
      exportConsumer(),
    ];
    const named = (name: string) => consumerNamed(all(), name);

    /** One delivery each consumer applies, with what it needs prepared (owners, a linked intent). */
    async function scenario(
      name: string,
    ): Promise<{ event: ReturnType<typeof envelope>; users: string[] }> {
      await ensureCatalogueTemplates(app(), inTx);
      const user = newId();
      const record = newId();
      const request = newId();
      const owners = world().owners;
      const T = CONSUMED_EVENT_TYPES;
      const link = async (intent: string) =>
        deliver(
          db,
          named(ERASURE_CONSUMERS.erasureRequested),
          envelope(T.ACCOUNT_ERASURE_REQUESTED, {
            intent_id: intent,
            generation: 1,
            user_id: user,
            trigger: 'ACCOUNT_DELETION',
            requested_at: '2026-11-25T12:00:00.000Z',
          }),
        );
      switch (name) {
        case NOTICE_CONSUMERS.DIAGNOSTIC_RESULT_READY:
          owners.set(record, user);
          return {
            users: [user],
            event: envelope(T.DIAGNOSTIC_RESULT_READY, {
              diagnostic_case_id: record,
              case_version: 3,
              status: 'CUSTOMER_DECISION',
              recommendation_id: newId(),
              source_type: 'AI',
              analysis_id: null,
              review_id: null,
              finality: 'PRELIMINARY',
            }),
          };
        case NOTICE_CONSUMERS.TECHNICIAN_ASSIGNED:
          owners.set(record, user);
          return {
            users: [user],
            event: envelope(T.TECHNICIAN_ASSIGNED, {
              assignment_id: newId(),
              service_request_id: record,
              technician_id: newId(),
              job_offer_id: null,
              assignment_source: 'MANUAL_DISPATCH',
              assigned_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.APPOINTMENT_SCHEDULED:
          owners.set(request, user);
          return {
            users: [user],
            event: envelope(T.APPOINTMENT_SCHEDULED, {
              appointment_id: record,
              service_request_id: request,
              assignment_id: newId(),
              technician_id: newId(),
              window_starts_at: '2026-11-26T12:00:00.000Z',
              window_ends_at: '2026-11-26T14:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.SCOPE_CHANGE_REQUESTED:
          owners.set(record, request);
          owners.set(request, user);
          return {
            users: [user],
            event: envelope(T.SCOPE_CHANGE_REQUESTED, {
              scope_change_id: newId(),
              work_order_id: record,
              base_scope_version_id: newId(),
              proposed_scope_version_id: newId(),
              requested_by_technician_id: newId(),
              requested_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.WORK_COMPLETED:
          owners.set(request, user);
          return {
            users: [user],
            event: envelope(T.WORK_COMPLETED, {
              work_order_id: record,
              service_request_id: request,
              assignment_id: newId(),
              technician_id: newId(),
              technician_completion_id: newId(),
              policy_decision_id: null,
              evidence_ids: [],
              completed_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.REQUEST_CLOSED_BEFORE_WORK:
          owners.set(record, user);
          return {
            users: [user],
            event: envelope(T.REQUEST_CLOSED_BEFORE_WORK, {
              service_request_id: record,
              state: 'CANCELLED',
              reason_code: 'HOMEOWNER_NOT_REACHED',
              closed_at: '2026-12-28T12:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.HOMEOWNER_QUESTION_ASKED:
          owners.set(record, user);
          return {
            users: [user],
            event: envelope(T.HOMEOWNER_QUESTION_ASKED, {
              service_request_id: record,
              asked_at: '2026-12-30T12:00:00.000Z',
            }),
          };
        case NOTICE_CONSUMERS.PAYEE_SETUP_REQUESTED: {
          // two administrators: a redelivery writes a second notice for neither
          const second = newId();
          world().administrators.set(record, [user, second]);
          return {
            users: [user, second],
            event: envelope(T.PAYEE_SETUP_REQUESTED, {
              payee_organization_id: record,
              requested_at: '2026-12-30T12:00:00.000Z',
            }),
          };
        }
        case NOTICE_CONSUMERS.PRIVACY_EXPORT_READY:
          return {
            users: [user],
            event: envelope(T.PRIVACY_EXPORT_READY, {
              export_id: record,
              user_id: user,
              ready_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case PREFERENCE_CHANGED_CONSUMER:
          return {
            users: [user],
            event: envelope(T.COMMUNICATION_PREFERENCE_CHANGED, {
              user_id: user,
              channel: 'in_app',
              topic: 'service_updates',
              enabled: true,
            }),
          };
        case PRIVACY_EXPORT_CONSUMER:
          await at('DELIVERED', user);
          return {
            users: [user],
            event: envelope(T.PRIVACY_EXPORT_REQUESTED, {
              export_id: record,
              user_id: user,
              requested_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case ERASURE_CONSUMERS.deletionDue:
          return {
            users: [user],
            event: envelope(T.USER_DELETION_DUE, {
              user_id: user,
              effective_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case ERASURE_CONSUMERS.erasureRequested:
          return {
            users: [user],
            event: envelope(T.ACCOUNT_ERASURE_REQUESTED, {
              intent_id: record,
              generation: 1,
              user_id: user,
              trigger: 'ACCOUNT_DELETION',
              requested_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case ERASURE_CONSUMERS.cleared:
          await link(record);
          return {
            users: [user],
            event: envelope(T.TRUST_RISK_DELETION_CLEARED, {
              intent_id: record,
              generation: 1,
              source_domain: 'customer-identity',
              window_ends_at: new Date(Date.now() + 3_600_000).toISOString(),
              decided_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case ERASURE_CONSUMERS.vetoed:
          await link(record);
          return {
            users: [user],
            event: envelope(T.TRUST_RISK_DELETION_VETOED, {
              intent_id: record,
              generation: 1,
              source_domain: 'customer-identity',
              decided_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case REVIEW_REQUEST_CONSUMER:
          owners.set(record, request);
          owners.set(request, user);
          return {
            users: [user],
            event: envelope(T.CUSTOMER_SIGNED_OFF, {
              customer_signoff_id: newId(),
              work_order_id: record,
              technician_completion_id: newId(),
              signed_off_by_user_id: newId(),
              recorded_for_homeowner: false,
              signed_off_at: '2026-11-25T12:00:00.000Z',
            }),
          };
        case CAMPAIGN_SEND_CONSUMER:
          // FIX-ENG-007 D-3: one promotional template version on IN_APP (once per database)
          try {
            await uow((tx) =>
              app().commands.createTemplateVersion(tx, {
                actor: STAFF,
                operationId: newId(),
                templateKey: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
                channel: 'IN_APP',
                subject: 'A seasonal reminder',
                body: 'A seasonal reminder from Fixora.',
              }),
            );
          } catch {
            // already created by an earlier scenario
          }
          return {
            users: [user],
            event: envelope(T.CAMPAIGN_SEND_REQUESTED, {
              campaign_recipient_id: record,
              campaign_id: newId(),
              campaign_run_id: newId(),
              recipient_user_id: user,
              property_id: newId(),
              campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
              requested_at: '2026-12-08T09:02:00.000Z',
            }),
          };
        case REFERRAL_ATTRIBUTION_CONSUMER: {
          // FIX-ENG-008 Part B: a sign-up through another person's referral link
          const referral = await uow((tx) =>
            app().commands.createReferral(tx, { actor: { type: 'user', userId: record } }),
          );
          return {
            users: [user, record],
            event: envelope(
              T.USER_REGISTERED,
              {
                user_id: user,
                account_status: 'PENDING_VERIFICATION',
                user_version: 1,
                referral_reference: referral.data.reference,
              },
              { event_version: 2 },
            ),
          };
        }
        default:
          throw new Error(`no scenario for ${name}`);
      }
    }

    const CONSUMERS = [
      ...Object.values(NOTICE_CONSUMERS),
      PREFERENCE_CHANGED_CONSUMER,
      REVIEW_REQUEST_CONSUMER,
      CAMPAIGN_SEND_CONSUMER,
      REFERRAL_ATTRIBUTION_CONSUMER,
      PRIVACY_EXPORT_CONSUMER,
      ...Object.values(ERASURE_CONSUMERS),
    ];

    test('the battery covers every consumer the worker composes (18), and nothing else', () => {
      expect([...CONSUMERS].sort()).toEqual(
        all()
          .map((c) => c.name)
          .sort(),
      );
      expect(CONSUMERS).toHaveLength(18);
    });

    test.each(CONSUMERS)(
      '%s: a concurrent pair applies once, a duplicate is a duplicate, a marker-less redelivery changes nothing',
      async (name) => {
        const c = named(name);
        const { event, users } = await scenario(name);
        const pair = await Promise.all([deliver(db, c, event), deliver(db, c, event)]);
        expect(pair.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate']);
        expect(pair.find((r) => r.outcome === 'applied')).toMatchObject({ result: 'applied' });
        const once = await fp(users);
        expect((await deliver(db, c, event)).outcome).toBe('duplicate');
        // a delivery past the marker's horizon reaches the handler with no marker at all
        const again = await uow((tx) => c.handle(tx, event));
        // the referral consumer answers one effect for every event (FIX-ENG-008 review M1); the
        // unchanged fingerprint below is what proves the redelivery wrote nothing
        expect(again).toBe(name === REFERRAL_ATTRIBUTION_CONSUMER ? 'applied' : 'skipped');
        expect(await fp(users)).toBe(once);
      },
    );

    test('out of order: an older preference after a newer one is skipped; an erasure decision before its request is retried with nothing written; a clearance after a veto does not undo it', async () => {
      const user = newId();
      const c = named(PREFERENCE_CHANGED_CONSUMER);
      const change = (enabled: boolean, at: string) =>
        envelope(
          CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED,
          { user_id: user, channel: 'in_app', topic: 'service_updates', enabled },
          { occurred_at: at },
        );
      expect(await deliver(db, c, change(false, '2026-11-25T13:00:00.000Z'))).toMatchObject({
        result: 'applied',
      });
      expect(await deliver(db, c, change(true, '2026-11-25T12:00:00.000Z'))).toMatchObject({
        result: 'skipped',
      });
      // the marker of the skipped delivery is the only row it adds; the projection is unchanged
      const projection = await uow((tx) =>
        tx.query<{ enabled: boolean }>(
          'SELECT enabled FROM engagement.preference_projections WHERE user_id = $1',
          [user],
        ),
      );
      expect(projection.rows).toEqual([{ enabled: false }]);
      const intent = newId();
      const before = await fp();
      const cleared = envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
        intent_id: intent,
        generation: 1,
        source_domain: 'customer-identity',
        window_ends_at: '2026-11-25T12:00:00.000Z',
        decided_at: '2026-11-25T12:00:00.000Z',
      });
      expect(await refusedWith(deliver(db, named(ERASURE_CONSUMERS.cleared), cleared))).toBe(
        'ENGAGEMENT_ERASURE_OUT_OF_ORDER',
      );
      const vetoed = envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
        intent_id: intent,
        generation: 1,
        source_domain: 'customer-identity',
        decided_at: '2026-11-25T12:00:00.000Z',
      });
      expect(await refusedWith(deliver(db, named(ERASURE_CONSUMERS.vetoed), vetoed))).toBe(
        'ENGAGEMENT_ERASURE_OUT_OF_ORDER',
      );
      expect(await fp()).toBe(before);
      // linked, then vetoed; a clearance arriving after the veto is skipped and undoes nothing
      const erasing = newId();
      expect(
        await deliver(
          db,
          named(ERASURE_CONSUMERS.erasureRequested),
          envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
            intent_id: intent,
            generation: 1,
            user_id: erasing,
            trigger: 'ACCOUNT_DELETION',
            requested_at: '2026-11-25T12:00:00.000Z',
          }),
        ),
      ).toMatchObject({ result: 'applied' });
      expect(await deliver(db, named(ERASURE_CONSUMERS.vetoed), vetoed)).toMatchObject({
        result: 'applied',
      });
      const phase = () =>
        uow((tx) =>
          tx.query<{ phase: string }>(
            'SELECT phase FROM engagement.erasure_intents WHERE account_intent_id = $1',
            [intent],
          ),
        );
      expect((await phase()).rows).toEqual([{ phase: 'VETOED' }]);
      const vetoedOnce = await fp([erasing]);
      expect(await deliver(db, named(ERASURE_CONSUMERS.cleared), cleared)).toMatchObject({
        result: 'skipped',
      });
      expect((await phase()).rows).toEqual([{ phase: 'VETOED' }]);
      expect(await fp([erasing])).toBe(vetoedOnce);
    });

    test.each(CONSUMERS)(
      '%s: a poison payload (no field it needs) is refused before anything is written, and no marker is kept',
      async (name) => {
        const c = named(name);
        const poison = envelope(c.eventType, { unexpected: 'x' });
        const before = await fp();
        expect(await refusedWith(deliver(db, c, poison))).toMatch(/^TypeError: /);
        expect(await fp()).toBe(before);
      },
    );
  });
});
