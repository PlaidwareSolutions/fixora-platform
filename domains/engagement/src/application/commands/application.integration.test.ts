import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type ContactFactsAnswer,
  type EngagementApplication,
  type NeedsPersonFlag,
  type TransitionSink,
  composeEngagementApplication,
} from '../../contracts/application.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  appRejection,
  constraintOf,
  createTemplateWithVersion,
  newId,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { templateRepository } from '../../infrastructure/repositories/template-repository.js';

/**
 * FIX-ENG-002 against a real PostgreSQL (plan section 8): the commands and queries composed as the
 * API composes them, with a scripted Customer & Identity port (the real adapter is proven by the API
 * route suite). AC-1: a notice for a person without the needed consent or preference is created but
 * never delivered, and the reason is recorded. AC-2: a port failure or timeout sends nothing.
 * AC-3 (inbox scope) is proven here at the query and again over HTTP in `apps/api`.
 */

const CONSUMER = '5d9b8a51-6f0e-4c39-9c51-2a9d2f0e7a11';
const REGISTRY: SystemActorRegistry = Object.freeze({
  version: 1,
  entries: Object.freeze([
    Object.freeze({
      key: 'engagement.test-consumer',
      actor_id: CONSUMER,
      kind: 'consumer' as const,
      owner: 'FIX-ENG-002',
      since: 1,
      description: 'A test consumer of the FIX-ENG-002 suite.',
    }),
  ]),
});
const SYSTEM = Object.freeze({ type: 'system' as const, id: CONSUMER });
const STAFF = Object.freeze({ type: 'user' as const, userId: newId() });
const BODY_NEEDLE = 'NEEDLE-body-wording-3c9e';

describe('FIX-ENG-002: the Engagement application on real PostgreSQL', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  // every unit of work runs as a request or job does: with a correlation context (the audit writer needs it)
  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: `request-${newId()}` }, fn);
  const uow = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => run(() => inTx(work));
  const deliver = (input: Parameters<EngagementApplication['deliverInApp']>[0]) =>
    run(() => a().deliverInApp(input));

  // the scripted Customer & Identity answer per user; absent: GRANTED and ENABLED
  const answers = new Map<string, ContactFactsAnswer | Error | 'malformed'>();
  const asked: { userId: string; channel: string; topic: string }[] = [];
  const records: TransitionRecord[] = [];
  const flags: NeedsPersonFlag[] = [];
  const sink: TransitionSink = Object.freeze({
    kind: 'PENDING' as const,
    record: (_tx: Transaction, list: readonly TransitionRecord[]) => {
      records.push(...list);
      return Promise.resolve();
    },
    flag: (_tx: Transaction, flag: NeedsPersonFlag) => {
      flags.push(flag);
      return Promise.resolve();
    },
  });
  const logs = createMemorySink();
  let app: EngagementApplication | undefined;
  const a = (): EngagementApplication => {
    app ??= composeEngagementApplication({
      database: db(),
      logger: createLogger({
        identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
        sink: logs,
      }),
      contactFacts: {
        contactFacts(request) {
          asked.push(request);
          const answer = answers.get(request.userId);
          if (answer instanceof Error) return Promise.reject(answer);
          if (answer === 'malformed') {
            return Promise.resolve({ consent: 'MAYBE', preference: 42 } as never);
          }
          // the production in-app answer: no consent is required or claimed (OD-ENG-002-01)
          return Promise.resolve(answer ?? { consent: 'NOT_REQUIRED', preference: 'ENABLED' });
        },
      },
      transitions: sink,
      systemActors: REGISTRY,
    });
    return app;
  };

  /** The catalogue template of DIAGNOSTIC_RESULT_READY on in-app, created once. */
  let templateReady = false;
  async function ensureTemplate(): Promise<void> {
    if (templateReady) return;
    await uow((tx) =>
      a().commands.createTemplateVersion(tx, {
        actor: STAFF,
        operationId: newId(),
        templateKey: 'DIAGNOSTIC_RESULT_READY',
        channel: 'IN_APP',
        subject: 'Your result is ready',
        body: `You have an update in Fixora. ${BODY_NEEDLE}`,
      }),
    );
    templateReady = true;
  }

  async function createQueued(recipient = newId()) {
    await ensureTemplate();
    const created = await uow((tx) =>
      a().commands.createNotification(tx, {
        actor: SYSTEM,
        recipientUserId: recipient,
        notificationType: 'DIAGNOSTIC_RESULT_READY',
        channel: 'IN_APP',
        relatedRecordId: newId(),
        sourceEventId: newId(),
      }),
    );
    const id = created.aggregateId;
    await uow((tx) =>
      a().commands.queueNotification(tx, {
        actor: SYSTEM,
        operationId: newId(),
        notificationId: id,
      }),
    );
    return { id, recipient };
  }

  /** The audit rows of one resource, read through the platform reader by the actors that may write them. */
  const auditRows = async (resourceId: string, ...actors: string[]) => {
    const rows = (
      await Promise.all(
        [CONSUMER, STAFF.userId, ...actors].map((actorId) => readAuditEvents(db(), { actorId })),
      )
    )
      .flat()
      .filter((row) => row.resource_id === resourceId)
      .sort(
        (x, y) =>
          x.occurred_at.getTime() - y.occurred_at.getTime() || (x.audit_id < y.audit_id ? -1 : 1),
      );
    return rows.map((row) => ({
      action: row.action,
      after: row.after_summary as Record<string, unknown>,
    }));
  };
  const attemptsOf = (id: string) =>
    uow((tx) => notificationRepository.listDeliveryAttempts(tx, id));
  const load = (id: string) => uow((tx) => notificationRepository.loadNotification(tx, id));

  test('the in-app path: created, queued, sent, delivered after the commit; the inbox shows it with its own wording; read once', async () => {
    const { id, recipient } = await createQueued();
    const delivered = await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
    expect(delivered.outcome).toBe('changed');
    expect(delivered.data.notification.state).toBe('DELIVERED');
    expect((await attemptsOf(id)).map((x) => x.outcomeCode)).toEqual(['DELIVERED']);
    // FIX-ENG-004 D-2: the creation record (no machine move: empty from and to) comes first
    expect(records.filter((r) => r.aggregateId === id).map((r) => r.to)).toEqual([
      '',
      'QUEUED',
      'SENT',
      'DELIVERED',
    ]);
    // the live read named the recipient, the notice's channel and its catalogue topic
    expect(asked.at(-1)).toEqual({
      userId: recipient,
      channel: 'IN_APP',
      topic: 'service_updates',
    });
    const page = await a().queries.getNotifications(recipient);
    expect(page.next_after).toBeNull();
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0]).toMatchObject({
      id,
      notification_type: 'DIAGNOSTIC_RESULT_READY',
      topic: 'service_updates',
      subject: 'Your result is ready',
      read_at: null,
    });
    expect(page.notifications[0]?.related_record?.type).toBe('DIAGNOSTIC_CASE');
    expect(await a().queries.getUnreadNotificationCount(recipient)).toEqual({ unread_count: 1 });
    const version = page.notifications[0]?.version;
    const read = await uow((tx) =>
      a().commands.markNotificationRead(tx, {
        actor: { type: 'user', userId: recipient },
        operationId: newId(),
        notificationId: id,
        ...(version === undefined ? {} : { expectedVersion: version }),
      }),
    );
    expect(read.outcome).toBe('changed');
    expect(await a().queries.getUnreadNotificationCount(recipient)).toEqual({ unread_count: 0 });
    const again = await uow((tx) =>
      a().commands.markNotificationRead(tx, {
        actor: { type: 'user', userId: recipient },
        operationId: newId(),
        notificationId: id,
      }),
    );
    expect(again.outcome).toBe('unchanged');
    expect(again.data.notification.read_at).toBe(read.data.notification.read_at);
    // the audit trail names the moves and no person, wording or address
    const audits = await auditRows(id, recipient);
    expect(audits.map((row) => row.action)).toEqual([
      'engagement.notification.created',
      'engagement.notification.queued',
      'engagement.notification.sent',
      'engagement.notification.delivery-recorded',
      'engagement.notification.read',
    ]);
    expect(JSON.stringify(audits)).not.toContain(recipient);
    expect(JSON.stringify(audits)).not.toContain(BODY_NEEDLE);
    // review m1: the send records WHY it was permitted, never a consent nobody gave
    expect(
      audits.find((row) => row.action === 'engagement.notification.sent')?.after,
    ).toMatchObject({
      consent_basis: 'NOT_REQUIRED',
    });
    expect(records.find((r) => r.aggregateId === id && r.to === 'SENT')?.consentBasis).toBe(
      'NOT_REQUIRED',
    );
  });

  test('a recorded consent is carried as such; a withheld send is audited once per notice and reason, however often it is retried', async () => {
    const consenting = newId();
    answers.set(consenting, { consent: 'GRANTED', preference: 'ENABLED' });
    const ok = await createQueued(consenting);
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: ok.id });
    expect(records.find((r) => r.aggregateId === ok.id && r.to === 'SENT')?.consentBasis).toBe(
      'RECORDED_CONSENT',
    );
    const quiet = newId();
    answers.set(quiet, { consent: 'NOT_REQUIRED', preference: 'NOT_SET' });
    const { id } = await createQueued(quiet);
    for (let i = 0; i < 3; i += 1) {
      const sent = await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
      expect(sent.outcome).toBe('withheld');
    }
    const withheld = (await auditRows(id)).filter(
      (row) => row.action === 'engagement.notification.withheld',
    );
    expect(withheld).toHaveLength(1);
    // another reason is its own row
    answers.set(quiet, { consent: 'NOT_GRANTED', preference: 'ENABLED' });
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
    expect(
      (await auditRows(id)).filter((row) => row.action === 'engagement.notification.withheld'),
    ).toHaveLength(2);
  });

  test.each([
    [
      'consent not granted',
      { consent: 'NOT_GRANTED', preference: 'ENABLED' },
      'CONSENT_NOT_GRANTED',
    ],
    [
      'consent undecided (OD-W7-12)',
      { consent: 'UNDECIDED', preference: 'ENABLED' },
      'CONSENT_NOT_GRANTED',
    ],
    [
      'no preference stored (off by default)',
      { consent: 'GRANTED', preference: 'NOT_SET' },
      'PREFERENCE_NOT_ENABLED',
    ],
    [
      'preference switched off',
      { consent: 'GRANTED', preference: 'DISABLED' },
      'PREFERENCE_NOT_ENABLED',
    ],
    ['an answer the port does not know', 'malformed' as const, 'CONSENT_NOT_GRANTED'],
  ])(
    'AC-1: %s: created and queued, never delivered, the reason recorded, nothing in the inbox',
    async (_name, answer, reason) => {
      const recipient = newId();
      answers.set(recipient, answer);
      const { id } = await createQueued(recipient);
      const sent = await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
      expect(sent.outcome).toBe('withheld');
      expect(sent.data.withheld_reason).toBe(reason);
      expect((await load(id))?.state).toBe('QUEUED');
      expect(await attemptsOf(id)).toEqual([]);
      const withheld = (await auditRows(id)).find(
        (row) => row.action === 'engagement.notification.withheld',
      );
      expect(withheld?.after).toMatchObject({ state: 'QUEUED', reason });
      expect((await a().queries.getNotifications(recipient)).notifications).toEqual([]);
    },
  );

  test('AC-1: a suppression recorded by staff withholds every later send on the channel (no lift, OD-ENG-001-03)', async () => {
    const recipient = newId();
    const suppression = await uow((tx) =>
      a().commands.createSuppression(tx, {
        actor: STAFF,
        operationId: newId(),
        userId: recipient,
        channel: 'IN_APP',
        reasonCode: 'COMPLAINT',
      }),
    );
    expect(suppression.outcome).toBe('created');
    expect(Object.keys(suppression.data).sort()).toEqual([
      'channel',
      'effective_at',
      'id',
      'reason_code',
    ]);
    expect(JSON.stringify(await auditRows(suppression.aggregateId))).not.toContain(recipient);
    const { id } = await createQueued(recipient);
    const sent = await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
    expect([sent.outcome, sent.data.withheld_reason]).toEqual(['withheld', 'SUPPRESSED']);
  });

  test('AC-1, OD-W7-10: an email notice is withheld for want of a quiet-hours configuration', async () => {
    const id = await uow(async (tx) => {
      const { templateVersion } = await createTemplateWithVersion(tx, 'EMAIL');
      const n = await notificationRepository.createNotification(tx, {
        recipientUserId: newId(),
        notificationType: 'DIAGNOSTIC_RESULT_READY',
        channel: 'EMAIL',
        templateVersionId: templateVersion.id,
      });
      return n.id;
    });
    await uow((tx) =>
      a().commands.queueNotification(tx, {
        actor: SYSTEM,
        operationId: newId(),
        notificationId: id,
      }),
    );
    const sent = await uow((tx) =>
      a().commands.sendMessage(tx, { actor: SYSTEM, operationId: newId(), notificationId: id }),
    );
    // FIX-ENG-006 D-12: as merged (no email switch-on record) the EMAIL preference is ignored, which
    // refuses before quiet hours are read; the quiet-hours refusal itself is proved with a switch-on
    // record by failures.integration and email-channel.integration
    expect([sent.outcome, sent.data.withheld_reason]).toEqual([
      'withheld',
      'PREFERENCE_NOT_ENABLED',
    ]);
    expect(await attemptsOf(id)).toEqual([]);
  });

  test('AC-2: a port failure and a port timeout send nothing and write nothing', async () => {
    for (const failure of [
      new Error('the decision pool refused'),
      new Error('timeout exceeded when trying to connect'),
    ]) {
      const recipient = newId();
      answers.set(recipient, failure);
      const { id } = await createQueued(recipient);
      const before = await load(id);
      const refused = await appRejection(
        deliver({ actor: SYSTEM, operationId: newId(), notificationId: id }),
      );
      expect([refused.code, refused.retryable]).toEqual(['ENGAGEMENT_PORT_UNAVAILABLE', true]);
      expect(await load(id)).toEqual(before);
      expect(await attemptsOf(id)).toEqual([]);
      expect((await auditRows(id)).map((row) => row.action)).toEqual([
        'engagement.notification.created',
        'engagement.notification.queued',
      ]);
      // review m9: one closed line, the cause kept on the error, no person in the log
      const line = logs.records
        .filter((x) => x.message === 'engagement contact facts unavailable')
        .at(-1);
      expect(line).toMatchObject({
        operation: 'SendMessage',
        aggregate_id: id,
        error_class: 'Error',
      });
      expect(JSON.stringify(line)).not.toContain(recipient);
      expect((refused.cause as Error).message).toBe(failure.message);
    }
  });

  test('AC-2: with no port composed, a send fails closed', async () => {
    const bare = composeEngagementApplication({
      database: db(),
      logger: createLogger({
        identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
        sink: createMemorySink(),
      }),
      transitions: sink,
      systemActors: REGISTRY,
    });
    const { id } = await createQueued();
    const refused = await appRejection(
      run(() => bare.deliverInApp({ actor: SYSTEM, operationId: newId(), notificationId: id })),
    );
    expect(refused.code).toBe('ENGAGEMENT_PORT_UNAVAILABLE');
    expect((await load(id))?.state).toBe('QUEUED');
  });

  test('the catalogue holds: an unknown type, an email notice and no template are refused before anything is written', async () => {
    const recipient = newId();
    const unknown = await appRejection(
      uow((tx) =>
        a().commands.createNotification(tx, {
          actor: SYSTEM,
          recipientUserId: recipient,
          notificationType: 'MARKETING_OFFER',
          channel: 'IN_APP',
          sourceEventId: newId(),
        }),
      ),
    );
    expect([unknown.code, unknown.details]).toEqual([
      'ENGAGEMENT_REQUEST_INVALID',
      { fields: ['notification_type'] },
    ]);
    const email = await appRejection(
      uow((tx) =>
        a().commands.createNotification(tx, {
          actor: SYSTEM,
          recipientUserId: recipient,
          notificationType: 'WORK_COMPLETED',
          channel: 'EMAIL',
          sourceEventId: newId(),
        }),
      ),
    );
    expect(email.details).toEqual({ fields: ['channel'] });
    const noTemplate = await appRejection(
      uow((tx) =>
        a().commands.createNotification(tx, {
          actor: SYSTEM,
          recipientUserId: recipient,
          notificationType: 'PRIVACY_EXPORT_READY',
          channel: 'IN_APP',
          sourceEventId: newId(),
        }),
      ),
    );
    expect(noTemplate.code).toBe('ENGAGEMENT_TEMPLATE_NOT_CONFIGURED');
    // a user actor is the caller's error, never a pass
    await expect(
      uow((tx) =>
        a().commands.createNotification(tx, {
          actor: { type: 'user', userId: recipient },
          recipientUserId: recipient,
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          sourceEventId: newId(),
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('templates: only catalogue keys on their channels; versions append; a stale expected_version writes nothing', async () => {
    const bad = await appRejection(
      uow((tx) =>
        a().commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: 'NOT_IN_CATALOGUE',
          channel: 'IN_APP',
          body: 'x',
        }),
      ),
    );
    expect(bad.details).toEqual({ fields: ['template_key'] });
    const email = await appRejection(
      uow((tx) =>
        a().commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: 'WORK_COMPLETED',
          channel: 'EMAIL',
          body: 'x',
        }),
      ),
    );
    expect(email.details).toEqual({ fields: ['channel'] });
    const first = await uow((tx) =>
      a().commands.createTemplateVersion(tx, {
        actor: STAFF,
        operationId: newId(),
        templateKey: 'WORK_COMPLETED',
        channel: 'IN_APP',
        body: 'Your job is complete.',
      }),
    );
    expect([first.outcome, first.data.template_version.version_number]).toEqual(['created', 1]);
    const stale = await appRejection(
      uow((tx) =>
        a().commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: 'WORK_COMPLETED',
          channel: 'IN_APP',
          body: 'Second.',
          expectedVersion: first.data.version - 1,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const second = await uow((tx) =>
      a().commands.createTemplateVersion(tx, {
        actor: STAFF,
        operationId: newId(),
        templateKey: 'WORK_COMPLETED',
        channel: 'IN_APP',
        body: 'Second.',
        expectedVersion: first.data.version,
      }),
    );
    expect(second.data.template_version.version_number).toBe(2);
    // review m3: once the template exists expected_version is required
    const unversioned = await appRejection(
      uow((tx) =>
        a().commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: 'WORK_COMPLETED',
          channel: 'IN_APP',
          body: 'Third.',
        }),
      ),
    );
    expect(unversioned.details).toEqual({ fields: ['expected_version'] });
    // two appends at one version: exactly one wins
    const racing = await Promise.allSettled(
      ['Race A.', 'Race B.'].map((body) =>
        uow((tx) =>
          a().commands.createTemplateVersion(tx, {
            actor: STAFF,
            operationId: newId(),
            templateKey: 'WORK_COMPLETED',
            channel: 'IN_APP',
            body,
            expectedVersion: second.data.version,
          }),
        ),
      ),
    );
    expect(racing.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const lost = racing.find((x) => x.status === 'rejected');
    expect(lost?.reason).toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    const audit = (await auditRows(first.aggregateId)).map((row) => JSON.stringify(row));
    expect(audit.join()).not.toMatch(/Your job is complete|Second\./);
  });

  test('invariant 4: a notice renders the version it was created with, after a newer one is appended', async () => {
    const { id, recipient } = await createQueued();
    const current = await uow((tx) =>
      templateRepository.findTemplate(tx, 'DIAGNOSTIC_RESULT_READY', 'IN_APP'),
    );
    await uow((tx) =>
      a().commands.createTemplateVersion(tx, {
        expectedVersion: current?.version ?? 1,
        actor: STAFF,
        operationId: newId(),
        templateKey: 'DIAGNOSTIC_RESULT_READY',
        channel: 'IN_APP',
        body: 'A newer wording.',
      }),
    );
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
    const [item] = (await a().queries.getNotifications(recipient)).notifications;
    expect(item?.body).toContain(BODY_NEEDLE);
  });

  test('idempotency: an event replay, a replayed operation id and an id reused for another command', async () => {
    await ensureTemplate();
    const event = newId();
    const recipient = newId();
    const input = {
      actor: SYSTEM,
      recipientUserId: recipient,
      notificationType: 'DIAGNOSTIC_RESULT_READY',
      channel: 'IN_APP',
      sourceEventId: event,
    };
    const first = await uow((tx) => a().commands.createNotification(tx, input));
    const replay = await uow((tx) => a().commands.createNotification(tx, input));
    expect([first.outcome, replay.outcome]).toEqual(['created', 'unchanged']);
    expect(replay.aggregateId).toBe(first.aggregateId);
    const op = newId();
    const queued = await uow((tx) =>
      a().commands.queueNotification(tx, {
        actor: SYSTEM,
        operationId: op,
        notificationId: first.aggregateId,
      }),
    );
    const again = await uow((tx) =>
      a().commands.queueNotification(tx, {
        actor: SYSTEM,
        operationId: op,
        notificationId: first.aggregateId,
      }),
    );
    expect([queued.outcome, again.outcome]).toEqual(['changed', 'unchanged']);
    expect(again.data.notification.version).toBe(queued.data.notification.version);
    const mismatch = await appRejection(
      uow((tx) =>
        a().commands.sendMessage(tx, {
          actor: SYSTEM,
          operationId: op,
          notificationId: first.aggregateId,
        }),
      ),
    );
    expect(mismatch.code).toBe('ENGAGEMENT_IDEMPOTENCY_MISMATCH');
  });

  test('concurrency: two sends of one notice at one version: exactly one hands an attempt to the channel', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id } = await createQueued();
      const results = await Promise.allSettled([
        uow((tx) =>
          a().commands.sendMessage(tx, { actor: SYSTEM, operationId: newId(), notificationId: id }),
        ),
        uow((tx) =>
          a().commands.sendMessage(tx, { actor: SYSTEM, operationId: newId(), notificationId: id }),
        ),
      ]);
      const won = results.filter((r) => r.status === 'fulfilled' && r.value.outcome === 'changed');
      expect(won).toHaveLength(1);
      expect(await attemptsOf(id)).toHaveLength(1);
      expect((await load(id))?.state).toBe('SENT');
    }
  });

  test('RecordDeliveryStatus: an unmappable answer keeps SENT and flags a person; a transient failure moves to FAILED; outcomes are written once', async () => {
    const one = await createQueued();
    const sent = await uow((tx) =>
      a().commands.sendMessage(tx, { actor: SYSTEM, operationId: newId(), notificationId: one.id }),
    );
    const attempt = sent.data.delivery_attempt_id ?? '';
    const unknown = await uow((tx) =>
      a().commands.recordDeliveryStatus(tx, {
        actor: SYSTEM,
        operationId: newId(),
        notificationId: one.id,
        deliveryAttemptId: attempt,
        outcome: 'UNKNOWN',
        providerReference: 'NEEDLE-provider-ref-77',
      }),
    );
    expect([unknown.data.notification.state, unknown.data.needs_person]).toEqual(['SENT', true]);
    expect(flags.at(-1)).toEqual({
      aggregate: 'Notification',
      aggregateId: one.id,
      deliveryAttemptId: attempt,
      reason: 'OUTCOME_UNRESOLVED',
      escalate: true,
    });
    const status = await a().queries.getDeliveryStatus(one.id);
    expect(status.awaiting).toBe('NEEDS_PERSON');
    expect(JSON.stringify(status)).not.toContain('NEEDLE-provider-ref-77');
    const twice = await appRejection(
      uow((tx) =>
        a().commands.recordDeliveryStatus(tx, {
          actor: SYSTEM,
          operationId: newId(),
          notificationId: one.id,
          deliveryAttemptId: attempt,
          outcome: 'DELIVERED',
        }),
      ),
    );
    expect(twice.code).toBe('ENGAGEMENT_WRITE_CONFLICT');
    expect((await load(one.id))?.state).toBe('SENT');
    const two = await createQueued();
    const sent2 = await uow((tx) =>
      a().commands.sendMessage(tx, { actor: SYSTEM, operationId: newId(), notificationId: two.id }),
    );
    const failed = await uow((tx) =>
      a().commands.recordDeliveryStatus(tx, {
        actor: SYSTEM,
        operationId: newId(),
        notificationId: two.id,
        deliveryAttemptId: sent2.data.delivery_attempt_id,
        outcome: 'FAILED_TRANSIENT',
      }),
    );
    expect(failed.data.notification.state).toBe('FAILED');
    const garbage = await appRejection(
      uow((tx) =>
        a().commands.recordDeliveryStatus(tx, {
          actor: SYSTEM,
          operationId: newId(),
          notificationId: two.id,
          deliveryAttemptId: sent2.data.delivery_attempt_id,
          outcome: 'ACCEPTED',
        }),
      ),
    );
    expect(garbage.details).toEqual({ fields: ['outcome'] });
  });

  test('AC-3 at the query: another person never reads or marks a notice; unknown, foreign and undelivered answer alike', async () => {
    const mine = await createQueued();
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: mine.id });
    const queued = await createQueued(mine.recipient);
    const stranger = newId();
    expect((await a().queries.getNotifications(stranger)).notifications).toEqual([]);
    const answersOf = [];
    for (const [actor, id] of [
      [stranger, mine.id],
      [mine.recipient, newId()],
      [mine.recipient, queued.id],
    ] as const) {
      const refused = await appRejection(
        uow((tx) =>
          a().commands.markNotificationRead(tx, {
            actor: { type: 'user', userId: actor },
            operationId: newId(),
            notificationId: id,
          }),
        ),
      );
      answersOf.push({ code: refused.code, details: refused.details, message: refused.message });
    }
    expect(new Set(answersOf.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(answersOf[0]?.code).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    // a cursor of another person's notice is refused exactly as an unknown one
    const foreign = await appRejection(a().queries.getNotifications(stranger, { after: mine.id }));
    const unknown = await appRejection(a().queries.getNotifications(stranger, { after: newId() }));
    expect([foreign.code, foreign.details]).toEqual([unknown.code, unknown.details]);
  });

  test('the inbox pages newest first with next_after', async () => {
    const recipient = newId();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { id } = await createQueued(recipient);
      await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
      ids.push(id);
    }
    const first = await a().queries.getNotifications(recipient, { limit: 2 });
    expect(first.notifications).toHaveLength(2);
    expect(first.next_after).toBe(first.notifications[1]?.id);
    const second = await a().queries.getNotifications(recipient, {
      limit: 2,
      after: first.next_after ?? '',
    });
    expect(second.notifications).toHaveLength(1);
    expect(second.next_after).toBeNull();
    expect([...first.notifications, ...second.notifications].map((n) => n.id).sort()).toEqual(
      [...ids].sort(),
    );
    const over = await appRejection(a().queries.getNotifications(recipient, { limit: 51 }));
    expect(over.details).toEqual({ fields: ['limit'] });
  });

  test('the read mark is held by the schema: written once, only on a delivered in-app notice', async () => {
    const { id } = await createQueued();
    const loaded = await load(id);
    const onQueued = await rejection(
      uow((tx) =>
        notificationRepository.markNotificationRead(tx, id, loaded?.version ?? 1, new Date()),
      ),
    );
    expect(constraintOf(onQueued)).toBe('notifications_read_delivered_check');
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: id });
    const delivered = await load(id);
    const marked = await uow((tx) =>
      notificationRepository.markNotificationRead(tx, id, delivered?.version ?? 1, new Date()),
    );
    const rewrite = await rejection(
      uow((tx) => notificationRepository.markNotificationRead(tx, id, marked.version, new Date())),
    );
    expect(constraintOf(rewrite)).toBe('notifications_read_fixed');
    const other = await createQueued();
    await deliver({ actor: SYSTEM, operationId: newId(), notificationId: other.id });
    const early = await rejection(
      uow((tx) =>
        tx.query(
          `UPDATE engagement.notifications SET read_at = created_at - interval '1 minute' WHERE id = $1`,
          [other.id],
        ),
      ),
    );
    expect(constraintOf(early)).toBe('notifications_read_order_check');
  });

  test('reviews: one request per job; submission refused until the questions exist; another person reads nothing', async () => {
    const workOrder = newId();
    const person = newId();
    const requested = await uow((tx) =>
      a().commands.requestReview(tx, {
        actor: SYSTEM,
        workOrderId: workOrder,
        requestedOfUserId: person,
      }),
    );
    const again = await uow((tx) =>
      a().commands.requestReview(tx, {
        actor: SYSTEM,
        workOrderId: workOrder,
        requestedOfUserId: person,
      }),
    );
    expect([requested.outcome, again.outcome]).toEqual(['created', 'unchanged']);
    const other = await appRejection(
      uow((tx) =>
        a().commands.requestReview(tx, {
          actor: SYSTEM,
          workOrderId: workOrder,
          requestedOfUserId: newId(),
        }),
      ),
    );
    expect(other.code).toBe('ENGAGEMENT_REVIEW_ALREADY_REQUESTED');
    const stranger = await appRejection(
      uow((tx) =>
        a().commands.submitReview(tx, {
          actor: { type: 'user', userId: newId() },
          operationId: newId(),
          reviewId: requested.aggregateId,
          expectedVersion: 1,
          answers: {},
        }),
      ),
    );
    expect(stranger.code).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    expect((await a().queries.getReview(person, requested.aggregateId)).state).toBe('REQUESTED');
    const unknown = await appRejection(a().queries.getReview(newId(), requested.aggregateId));
    expect(unknown.code).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
  });

  test('FIX-HO-014 P4-3, P4-5: the person asked submits the founder form once; replay, stale version, bad answers, a second submission and anyone else write nothing', async () => {
    const workOrder = newId();
    const person = newId();
    const requested = await uow((tx) =>
      a().commands.requestReview(tx, {
        actor: SYSTEM,
        workOrderId: workOrder,
        requestedOfUserId: person,
      }),
    );
    const id = requested.aggregateId;
    const actor = { type: 'user' as const, userId: person };
    const submit = (input: { operationId?: string; expectedVersion?: number; answers: unknown }) =>
      uow((tx) =>
        a().commands.submitReview(tx, {
          actor,
          reviewId: id,
          operationId: input.operationId ?? newId(),
          answers: input.answers,
          ...(input.expectedVersion === undefined
            ? {}
            : { expectedVersion: input.expectedVersion }),
        }),
      );
    // the read by work order: the person asked only; anyone else and an unknown work order alike
    const read = await a().queries.getReviewForWorkOrder(person, workOrder);
    expect(read).toEqual({
      id,
      work_order_id: workOrder,
      state: 'REQUESTED',
      requested_at: expect.any(String) as string,
      submitted_at: null,
      answers: {
        arrived_in_window: null,
        work_explained: null,
        problem_fixed: null,
        area_left_clean: null,
        would_book_again: null,
      },
      version: 1,
    });
    for (const [who, wo] of [
      [newId(), workOrder],
      [person, newId()],
    ] as const) {
      expect((await appRejection(a().queries.getReviewForWorkOrder(who, wo))).code).toBe(
        'ENGAGEMENT_ACTOR_NOT_PERMITTED',
      );
    }
    // answers outside the form, before any write
    for (const [answers, field] of [
      [{ problem_fixed: 'GREAT' }, 'answers.problem_fixed'],
      [{ arrived_in_window: 'MAYBE' }, 'answers.arrived_in_window'],
      [{ would_book_again: null }, 'answers.would_book_again'],
      [{ comment: 'free text' }, 'answers'],
      [{ stars: 5 }, 'answers'],
      ['YES', 'answers'],
    ] as const) {
      const bad = await appRejection(submit({ expectedVersion: 1, answers }));
      expect([bad.code, bad.details], JSON.stringify(answers)).toEqual([
        'ENGAGEMENT_REQUEST_INVALID',
        { fields: [field] },
      ]);
    }
    // a stale version conflicts
    expect((await appRejection(submit({ expectedVersion: 2, answers: {} }))).code).toBe(
      'VERSION_CONFLICT',
    );
    const before = records.length;
    const operationId = newId();
    const answers = { arrived_in_window: 'YES', problem_fixed: 'TOO_EARLY_TO_TELL' };
    const first = await submit({ operationId, expectedVersion: 1, answers });
    expect(first.outcome).toBe('changed');
    expect(first.data).toMatchObject({
      state: 'SUBMITTED',
      version: 2,
      answers: { ...read.answers, ...answers },
    });
    expect(records.slice(before)).toEqual([
      expect.objectContaining({
        aggregate: 'Review',
        operation: 'submitReview',
        aggregateId: id,
        from: 'REQUESTED',
        to: 'SUBMITTED',
      }),
    ]);
    // the same operation again answers as it is, and writes nothing
    const replay = await submit({ operationId, expectedVersion: 1, answers });
    expect([replay.outcome, replay.data]).toEqual(['unchanged', first.data]);
    expect(records.length).toBe(before + 1);
    // no double feedback: a new submission is refused, whatever its version or answers
    for (const expectedVersion of [1, 2]) {
      const again = await appRejection(
        submit({ expectedVersion, answers: { problem_fixed: 'YES' } }),
      );
      expect(again.code).toBe('ENGAGEMENT_INVALID_STATE_TRANSITION');
    }
    expect(await a().queries.getReviewForWorkOrder(person, workOrder)).toEqual(first.data);
    // the audit row names the state and version only, never an answer
    const audit = (await auditRows(id, person)).filter(
      (r) => r.action === 'engagement.review.submitted',
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/TOO_EARLY|arrived|answer/);
  });

  test('the staff delivery status of an unknown notice is not found', async () => {
    const missing = await appRejection(a().queries.getDeliveryStatus(newId()));
    expect(missing.code).toBe('ENGAGEMENT_NOTIFICATION_NOT_FOUND');
    // a template created by the suite is the catalogue's (the read used the repository directly)
    const found = await uow((tx) =>
      templateRepository.findTemplate(tx, 'DIAGNOSTIC_RESULT_READY', 'IN_APP'),
    );
    expect(found?.templateKey).toBe('DIAGNOSTIC_RESULT_READY');
  });
});
