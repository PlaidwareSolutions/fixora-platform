import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type AuditEventRow, readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { literalsOf } from '../../infrastructure/repositories/boundary-scan.test-support.js';
import {
  NEEDLE_PROVIDER,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS } from '../queries/workflow-health.js';
import {
  UNSUBSCRIBE_PURPOSE,
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
} from '../../domain/value-objects/unsubscribe-token.js';
import { CAMPAIGN_SEND_CONSUMER, NOTICE_CONSUMERS } from './consumers.js';
import {
  SETTINGS,
  STAFF,
  type World,
  consumerNamed,
  deliver,
  envelope,
  inContext,
  newId,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';
import { ERASURE_CONSUMERS } from './erasure.js';
import { retryNotificationCommand } from './notification-commands.js';
import { ENGAGEMENT_ACTOR_IDS, RETRIER, SENDER, noticeAt } from './proving.test-support.js';

/**
 * FIX-ENG-005 plan D-9 (specification section 15: "audit payloads summarize change without copying
 * unnecessary sensitive content"; section 18): one lifecycle on real PostgreSQL that writes every
 * audit action the domain's sources name (the inventory is two-way: a source scan of `src/` finds
 * exactly these 22), then the forbidden-content scan of every row and every log line: no template
 * wording, no provider reference, no recipient or suppressed person's id outside the actor field of
 * the person's own action, no free text in any summary.
 */
const AUDIT_ACTIONS = Object.freeze([
  'engagement.notification.created',
  'engagement.notification.queued',
  'engagement.notification.sent',
  'engagement.notification.withheld',
  'engagement.notification.delivery-recorded',
  'engagement.notification.read',
  'engagement.notification.retry-scheduled',
  'engagement.notification.failed-final',
  'engagement.notification.needs-person',
  'engagement.notification.stale-sent',
  'engagement.message-template.version-created',
  'engagement.suppression.created',
  'engagement.review.requested',
  'engagement.review.submitted',
  'engagement.consumer.needs-person',
  'engagement.erasure.requested',
  'engagement.erasure.linked',
  'engagement.erasure.reopened',
  'engagement.erasure.cleared',
  'engagement.erasure.vetoed',
  'engagement.erasure.deleted',
  'engagement.privacy_export.section_written',
  // FIX-ENG-007 Part A
  'engagement.promotional.request-recorded',
  'engagement.notification.refused-promotional',
  'engagement.promotional.settled',
  // FIX-ENG-007 Part B
  'engagement.unsubscribe.applied',
  'engagement.marketing-opt-out.forwarded',
  'engagement.marketing-opt-out.stale',
  // FIX-ENG-008
  'engagement.referral.created',
  'engagement.referral.shared',
  'engagement.referral.attributed',
  // FIX-VS-010 plan section 12
  'engagement.notification.delivery-drill',
]);
// the unsubscribe token's purpose claim shares the dotted shape; it is a claim, not an action
const NOT_ACTIONS = new Set<string>([UNSUBSCRIBE_PURPOSE]);

const SUBJECT_NEEDLE = 'NEEDLE-subject-wording-51ad';
const BODY_NEEDLE = 'NEEDLE-body wording 9c2e';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

describe('FIX-ENG-005: the Engagement audit inventory and the forbidden-content scan', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const app = () => world().app;

  test('the inventory: the audit actions the sources write are exactly the 32 this suite proves', () => {
    const found = new Set<string>();
    // G-ENG-005-3: the workflow health gauges share the dotted shape; they are metrics, not actions
    const metrics = new Set(ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS.map(({ name }) => name));
    for (const file of sources(SRC)) {
      for (const literal of literalsOf(readFileSync(file, 'utf8'))) {
        // an action has two dots (`engagement.<resource>.<verb>`); actor keys and file names have one
        if (
          /^engagement\.[a-z_-]+\.[a-z_-]+$/.test(literal) &&
          !metrics.has(literal) &&
          !NOT_ACTIONS.has(literal)
        ) {
          found.add(literal);
        }
      }
    }
    expect([...found].sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  test('one lifecycle writes every action; no row and no log line carries wording, a provider reference, a person or free text', async () => {
    const people: string[] = [];
    const person = () => {
      const id = newId();
      people.push(id);
      return id;
    };
    // the template wording a platform administrator writes (FIX-ENG-002 D-4), with needles
    for (const key of [
      'DIAGNOSTIC_RESULT_READY',
      'TECHNICIAN_ASSIGNED',
      'APPOINTMENT_SCHEDULED',
      'SCOPE_CHANGE_REQUESTED',
      'WORK_COMPLETED',
      'REQUEST_CLOSED_BEFORE_WORK',
      'HOMEOWNER_QUESTION_ASKED',
      'PAYEE_SETUP_REQUESTED',
      'PRIVACY_EXPORT_READY',
    ]) {
      const version = await uow(
        async (tx) => (await app().runtime.templates.findTemplate(tx, key, 'IN_APP'))?.version,
      );
      await uow((tx) =>
        app().commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: key,
          channel: 'IN_APP',
          subject: SUBJECT_NEEDLE,
          body: BODY_NEEDLE,
          ...(version === undefined ? {} : { expectedVersion: version }),
        }),
      );
    }
    // created, queued, sent, delivery-recorded, read
    const reader = person();
    const delivered = await noticeAt(world(), inTx, 'DELIVERED', reader);
    await uow((tx) =>
      app().commands.markNotificationRead(tx, {
        actor: { type: 'user', userId: reader },
        operationId: newId(),
        notificationId: delivered.id,
      }),
    );
    // withheld
    const quiet = person();
    const withheld = await noticeAt(world(), inTx, 'QUEUED', quiet);
    world().answers.set(quiet, { consent: 'NOT_REQUIRED', preference: 'DISABLED' });
    await inContext(() =>
      app().deliverInApp({ actor: SENDER, operationId: newId(), notificationId: withheld.id }),
    );
    // retry-scheduled, a resend, then failed-final; the provider reference rides on an answer
    const failing = await noticeAt(world(), inTx, 'RETRYING', person());
    const again = await uow((tx) =>
      retryNotificationCommand(app().runtime, tx, {
        actor: RETRIER,
        operationId: newId(),
        notificationId: failing.id,
        retryPolicy: SETTINGS.retry.retryPolicy,
      }),
    );
    await uow((tx) =>
      app().commands.recordDeliveryStatus(tx, {
        actor: SENDER,
        operationId: newId(),
        notificationId: failing.id,
        deliveryAttemptId: again.data.delivery_attempt_id,
        outcome: 'FAILED_PERMANENT',
        providerReference: NEEDLE_PROVIDER,
      }),
    );
    await inContext(() =>
      app().retryDelivery.decideFailed({
        actor: RETRIER,
        operationId: newId(),
        notificationId: failing.id,
        retryPolicy: SETTINGS.retry.retryPolicy,
      }),
    );
    // needs-person: an answer that can never be mapped
    const unresolved = await noticeAt(world(), inTx, 'SENT', person());
    await uow((tx) =>
      app().commands.recordDeliveryStatus(tx, {
        actor: SENDER,
        operationId: newId(),
        notificationId: unresolved.id,
        deliveryAttemptId: unresolved.attemptId,
        outcome: 'UNKNOWN',
        providerReference: NEEDLE_PROVIDER,
      }),
    );
    // stale-sent: an attempt left open past the configured age
    await noticeAt(world(), inTx, 'SENT', person());
    world().now = new Date(world().now.getTime() + SETTINGS.retry.staleSentAfterMs + 60_000);
    await runJob(world().worker.sendNotificationJob);
    // suppression.created, review.requested, review.submitted (the answers never in a row)
    const suppressed = person();
    await uow((tx) =>
      app().commands.createSuppression(tx, {
        actor: STAFF,
        operationId: newId(),
        userId: suppressed,
        channel: 'EMAIL',
        reasonCode: 'COMPLAINT',
      }),
    );
    const reviewer = person();
    const requestedReview = await uow((tx) =>
      app().commands.requestReview(tx, {
        actor: SENDER,
        workOrderId: newId(),
        requestedOfUserId: reviewer,
      }),
    );
    await uow((tx) =>
      app().commands.submitReview(tx, {
        actor: { type: 'user', userId: reviewer },
        operationId: newId(),
        reviewId: requestedReview.aggregateId,
        expectedVersion: requestedReview.data.version,
        answers: { work_explained: 'PARTLY', problem_fixed: 'TOO_EARLY_TO_TELL' },
      }),
    );
    // consumer.needs-person: an event about a record nobody owns
    await deliver(
      db,
      consumerNamed(world().worker.consumers, NOTICE_CONSUMERS.TECHNICIAN_ASSIGNED),
      envelope(CONSUMED_EVENT_TYPES.TECHNICIAN_ASSIGNED, {
        assignment_id: newId(),
        service_request_id: newId(),
        technician_id: newId(),
        job_offer_id: null,
        assignment_source: 'MANUAL_DISPATCH',
        assigned_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    // the export section
    const exporter = person();
    await noticeAt(world(), inTx, 'DELIVERED', exporter);
    await deliver(
      db,
      world().worker.privacyExportConsumer({
        storage: createPrivacyExportStorage(createMemoryObjectBytesStore()),
        storageTimeoutMs: 5_000,
        exportState: () => Promise.resolve('open'),
      }),
      envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_REQUESTED, {
        export_id: newId(),
        user_id: exporter,
        requested_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    // the erasure participant: requested, linked, cleared, deleted; vetoed and reopened
    const erasure = (name: keyof typeof ERASURE_CONSUMERS) =>
      consumerNamed(world().worker.erasureConsumers, ERASURE_CONSUMERS[name]);
    const requested = (user: string, intent: string, generation = 1) =>
      envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
        intent_id: intent,
        generation,
        user_id: user,
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-25T12:00:00.000Z',
      });
    const erased = person();
    await noticeAt(world(), inTx, 'DELIVERED', erased);
    const intent = newId();
    await deliver(
      db,
      erasure('deletionDue'),
      envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
        user_id: erased,
        effective_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    await deliver(db, erasure('erasureRequested'), requested(erased, intent));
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
    await inContext(() => world().worker.runErasureHardDeletePass({ batchSize: 50 }));
    const held = person();
    const heldIntent = newId();
    await deliver(db, erasure('erasureRequested'), requested(held, heldIntent));
    await deliver(
      db,
      erasure('vetoed'),
      envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
        intent_id: heldIntent,
        generation: 1,
        source_domain: 'customer-identity',
        decided_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    await deliver(db, erasure('erasureRequested'), requested(held, heldIntent, 2));

    // FIX-ENG-007: a promotional send (off, the default): request-recorded, refused-promotional,
    // settled
    await uow((tx) =>
      app().commands.createTemplateVersion(tx, {
        actor: STAFF,
        operationId: newId(),
        templateKey: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
        channel: 'IN_APP',
        subject: SUBJECT_NEEDLE,
        body: BODY_NEEDLE,
      }),
    );
    await deliver(
      db,
      consumerNamed(world().worker.consumers, CAMPAIGN_SEND_CONSUMER),
      envelope(CONSUMED_EVENT_TYPES.CAMPAIGN_SEND_REQUESTED, {
        campaign_recipient_id: newId(),
        campaign_id: newId(),
        campaign_run_id: newId(),
        recipient_user_id: person(),
        property_id: newId(),
        campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
        requested_at: '2026-12-08T09:02:00.000Z',
      }),
    );
    await runJob(world().worker.sendNotificationJob);

    // FIX-ENG-007 Part B: the person uses the unsubscribe link of that notice (applied); the
    // forward to Customer & Identity fails past the stale age (stale), then succeeds (forwarded)
    const promoted = people.at(-1) ?? '';
    const promotionalNotice = await uow(
      async (tx) =>
        (
          await tx.query<{ id: string }>(
            `SELECT id FROM engagement.notifications
             WHERE recipient_user_id = $1 AND message_class = 'PROMOTIONAL'`,
            [promoted],
          )
        ).rows[0]?.id,
    );
    if (promotionalNotice === undefined) throw new Error('no promotional notice');
    const keyring = readUnsubscribeKeyring(
      `k1:${createHash('sha256').update('audit suite key').digest('base64')}`,
    );
    let identityDown = true;
    const linked = newWorld(db, {
      extra: {
        unsubscribeLinks: { keyring, lifetimeSeconds: 3600, baseUrl: null, postUrl: null },
        marketingOptOut: {
          recordMarketingOptOut: () =>
            identityDown ? Promise.reject(new Error('unavailable')) : Promise.resolve(undefined),
        },
      },
    });
    const unsubscribeToken = issueUnsubscribeToken(keyring, {
      notificationId: promotionalNotice,
      issuedAt: linked.now,
      lifetimeSeconds: 3600,
    });
    await inContext(() => linked.app.unsubscribeFromMarketing({ token: unsubscribeToken }));
    await inContext(() =>
      linked.app.unsubscribeFromMarketing({ token: `${unsubscribeToken}x` }),
    ).catch(() => undefined);
    linked.now = new Date(linked.now.getTime() + 3_600_000);
    await runJob(linked.worker.marketingOptOutForwardJob);
    identityDown = false;
    await runJob(linked.worker.marketingOptOutForwardJob);
    // B20: the token, whole or in part, reaches no log line (applied or refused)
    const linkedLog = JSON.stringify(linked.logs.records);
    expect(linkedLog).toContain('engagement unsubscribe link');
    for (const part of [unsubscribeToken, ...unsubscribeToken.split('.').slice(2), promoted]) {
      expect(linkedLog).not.toContain(part);
    }

    // FIX-ENG-008: a referral created and shared by its referrer, then attributed to a second
    // person's sign-up; that person is in `people`, so the scan below proves no row and no log line
    // names them (OD-W9-09 option B: the referrer is never told who joined)
    const referrer = person();
    const made = await uow((tx) =>
      app().commands.createReferral(tx, { actor: { type: 'user', userId: referrer } }),
    );
    await uow((tx) =>
      app().commands.markReferralShared(tx, { actor: { type: 'user', userId: referrer } }),
    );
    const attribution = await uow((tx) =>
      app().commands.attributeReferral(tx, {
        actor: SENDER,
        reference: made.data.reference,
        referredUserId: person(),
        sourceEventId: newId(),
        attributedAt: world().now,
      }),
    );
    expect(attribution).toEqual({ outcome: 'ATTRIBUTED' });

    // FIX-VS-010 plan section 12: a staff member makes the test customer's notice fail; that customer
    // is in `people`, so the scan below proves the drill's three rows and its log line never name them
    const drilled = person();
    const drillWorld = newWorld(db, {
      extra: { deliveryDrill: { environment: 'staging', recipientUserId: drilled } },
    });
    const drillRecord = newId();
    const waiting = await uow((tx) =>
      drillWorld.app.commands.createNotification(tx, {
        actor: SENDER,
        recipientUserId: drilled,
        notificationType: 'WORK_COMPLETED',
        channel: 'IN_APP',
        relatedRecordId: drillRecord,
        sourceEventId: newId(),
      }),
    );
    await uow((tx) =>
      drillWorld.app.commands.queueNotification(tx, {
        actor: SENDER,
        operationId: newId(),
        notificationId: waiting.aggregateId,
      }),
    );
    await uow((tx) =>
      drillWorld.app.commands.failNotificationForDrill(tx, {
        actor: STAFF,
        recipientUserId: drilled,
        notificationType: 'WORK_COMPLETED',
        relatedRecordId: drillRecord,
        reasonCode: 'STAGING_RUN_1',
      }),
    );
    const drillLog = JSON.stringify(drillWorld.logs.records);
    expect(drillLog).toContain('FailNotificationForDrill');
    expect(drillLog).not.toContain(drilled);

    // every row of every actor that may write one
    const rows: AuditEventRow[] = [];
    for (const actorId of [...ENGAGEMENT_ACTOR_IDS, STAFF.userId, ...people]) {
      rows.push(...(await readAuditEvents(db(), { actorId })));
    }
    expect([...new Set(rows.map((r) => r.action))].sort()).toEqual([...AUDIT_ACTIONS].sort());
    // FIX-HO-014 P4-3: the submission's row holds the state and version only, never a question
    const submittedRows = rows.filter((r) => r.action === 'engagement.review.submitted');
    expect(submittedRows.map((r) => r.after_summary)).toEqual([{ state: 'SUBMITTED', version: 2 }]);
    const question =
      /^(answer_)?(arrived_in_window|work_explained|problem_fixed|area_left_clean|would_book_again)$/;
    for (const row of rows) {
      for (const part of [row.before_summary, row.after_summary]) {
        if (part === null) continue;
        for (const key of Object.keys(part as Record<string, unknown>)) {
          expect(question.test(key), `${row.action}.${key}`).toBe(false);
        }
      }
    }

    // the feedback answers (FIX-HO-014 P4-3) never reach a row or a log line
    const forbidden = [
      SUBJECT_NEEDLE,
      BODY_NEEDLE,
      'NEEDLE',
      NEEDLE_PROVIDER,
      'PARTLY',
      'TOO_EARLY_TO_TELL',
      // FIX-ENG-008: the share reference is the referrer's to see, never an audit or log value
      made.data.reference,
      ...people,
    ];
    const problems: string[] = [];
    for (const row of rows) {
      const summary = JSON.stringify([
        row.resource_type,
        row.resource_id,
        row.before_summary,
        row.after_summary,
        row.reason,
      ]);
      for (const needle of forbidden) {
        if (summary.includes(needle)) problems.push(`${row.action} carries ${needle.slice(0, 12)}`);
      }
      // the actor is a registered Engagement actor, the staff member, or the person acting on their own notice
      const ownAction =
        (row.action === 'engagement.notification.read' && row.actor_id === reader) ||
        (row.action === 'engagement.review.submitted' && row.actor_id === reviewer) ||
        (['engagement.referral.created', 'engagement.referral.shared'].includes(row.action) &&
          row.actor_id === referrer);
      if (
        !ENGAGEMENT_ACTOR_IDS.includes(row.actor_id) &&
        row.actor_id !== STAFF.userId &&
        !ownAction
      ) {
        problems.push(`${row.action} by an unexpected actor`);
      }
      // closed values only: ids, codes, states, versions, counts, flags, instants; never free text
      for (const part of [row.before_summary, row.after_summary]) {
        if (part === null) continue;
        for (const [key, value] of Object.entries(part as Record<string, unknown>)) {
          const closed =
            value === null ||
            typeof value === 'number' ||
            typeof value === 'boolean' ||
            (typeof value === 'string' && !/\s/.test(value) && value.length <= 64);
          if (!closed) problems.push(`${row.action}.${key} is not a closed value`);
        }
      }
      if (row.reason !== null && !/^[A-Z][A-Z0-9_]*$/.test(row.reason)) {
        problems.push(`${row.action} reason is not a code`);
      }
    }
    // the log lines of the application and the worker (specification section 18)
    const logs = JSON.stringify(world().logs.records);
    for (const needle of forbidden) {
      if (logs.includes(needle)) problems.push(`a log line carries ${needle.slice(0, 12)}`);
    }
    expect(problems).toEqual([]);
  });

  test('a refusal writes no audit row, and a replay writes no second one', async () => {
    const recipient = newId();
    const { id } = await noticeAt(world(), inTx, 'DELIVERED', recipient);
    const count = async () =>
      (await readAuditEvents(db(), { actorId: recipient })).filter((r) => r.resource_id === id)
        .length;
    // another person's mark is refused, and writes nothing under either actor
    const other = newId();
    await expect(
      uow((tx) =>
        app().commands.markNotificationRead(tx, {
          actor: { type: 'user', userId: other },
          operationId: newId(),
          notificationId: id,
        }),
      ),
    ).rejects.toMatchObject({ code: 'ENGAGEMENT_ACTOR_NOT_PERMITTED' });
    expect(await readAuditEvents(db(), { actorId: other })).toEqual([]);
    const op = newId();
    const mark = () =>
      uow((tx) =>
        app().commands.markNotificationRead(tx, {
          actor: { type: 'user', userId: recipient },
          operationId: op,
          notificationId: id,
        }),
      );
    await mark();
    await mark();
    expect(await count()).toBe(1);
  });
});
