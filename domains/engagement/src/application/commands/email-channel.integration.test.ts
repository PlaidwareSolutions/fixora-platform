import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { AppError, defineError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type ContactFactsAnswer,
  type EmailChannel,
  type EngagementApplication,
  composeEngagementApplication,
} from '../../contracts/application.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import type { EmailSwitchOn } from '../../domain/value-objects/email-switch.js';
import {
  createNotification,
  freshKey,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { templateRepository } from '../../infrastructure/repositories/template-repository.js';
import { preferenceProjectionRepository } from '../../infrastructure/repositories/preference-projection-repository.js';
import { actorOf, contracts, inContext } from './engagement-app.test-support.js';
import { emailIdempotencyKey, handOffEmail, processEmailDeliveryFact } from './email-channel.js';

/**
 * FIX-ENG-006 against a real PostgreSQL (plan D-5 to D-12): the email hand-off, the spend guard, the
 * delivery facts and the switch-on basis, with a scripted sender and address port (no test reaches
 * the network: every "send" is counted in memory).
 *
 * Test seam: while OD-W7-10 is open no command can move an `EMAIL` notice into `SENT` (every send is
 * withheld `QUIET_HOURS_UNCONFIGURED`, proved below), so the hand-off suites seed a SENT `EMAIL`
 * notice with an open attempt through the repository and a minted change (the FIX-ENG-003 D-2 test
 * seam); everything after the seed is the production code.
 */
const ADDRESS = 'NEEDLE-addr-7f1@example.test';
const SENDER = actorOf('engagement.send-notification');
const WEBHOOK = actorOf('engagement.email-delivery-webhook');
const def = (code: string) =>
  defineError({
    code,
    category: 'PROVIDER',
    status: 502,
    retryable: false,
    message: 'x',
    owner: 'FIX-ENG-006',
  });
const REJECTED = def('PROVIDER_REJECTED');
const UNAVAILABLE = def('PROVIDER_UNAVAILABLE');
const UNKNOWN = def('PROVIDER_OUTCOME_UNKNOWN');

interface Sent {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

interface Rig {
  readonly app: EngagementApplication;
  readonly calls: Sent[];
  answer: (message: Sent, n: number) => Promise<unknown>;
  address: () => Promise<unknown>;
  facts: ContactFactsAnswer;
  now: Date;
  readonly logs: ReturnType<typeof createMemorySink>;
}

describe('FIX-ENG-006: the email channel over PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const outbox = createOutbox({ contracts });
  let month = 0;

  function rig(
    options: {
      readonly channel?: 'off';
      readonly limits?: EmailChannel['limits'];
      readonly switchOn?: EmailSwitchOn | null;
    } = {},
  ): Rig {
    const logs = createMemorySink();
    // each rig counts in a month of its own, so the spend guard's ledger never mixes suites
    month += 1;
    const r = {
      calls: [] as Sent[],
      answer: (_m: Sent, n: number) =>
        Promise.resolve({ providerMessageId: `em_${newId()}_${String(n)}` }),
      address: () => Promise.resolve(ADDRESS as unknown),
      facts: { consent: 'GRANTED', preference: 'ENABLED' },
      now: new Date(Date.UTC(2031, month, 10, 12)),
      logs,
    } as Rig;
    const emailChannel: EmailChannel = {
      sender: {
        name: 'scripted',
        send: (message) => {
          r.calls.push({ ...message });
          return r.answer(message, r.calls.length);
        },
      },
      limits: options.limits === undefined ? { daily: 100, monthly: 1000 } : options.limits,
    };
    Object.assign(r, {
      app: composeEngagementApplication({
        database: db(),
        logger: createLogger({
          identity: {
            service_name: 'fixora-worker',
            service_version: 't',
            environment: 'development',
          },
          sink: logs,
          level: 'debug',
        }),
        outbox,
        clock: () => r.now,
        contactFacts: { contactFacts: () => Promise.resolve(r.facts) },
        ...(options.channel === 'off' ? {} : { emailChannel }),
        deliveryAddress: { deliveryAddress: () => r.address() },
        ...(options.switchOn === undefined ? {} : { emailSwitchOn: options.switchOn }),
      }),
    });
    return r;
  }

  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));

  /** An EMAIL notice QUEUED (seeded), optionally SENT with one open attempt (seeded, see above). */
  async function seed(
    stage: 'QUEUED' | 'SENT',
    at: Date,
    recipient = newId(),
    template?: { readonly subjectText: string | null },
  ) {
    return uow(async (tx) => {
      const created =
        template === undefined
          ? await createNotification(tx, 'EMAIL', { recipientUserId: recipient })
          : await (async () => {
              const t = await templateRepository.createTemplate(tx, {
                templateKey: freshKey(),
                channel: 'EMAIL',
              });
              const { templateVersion } = await templateRepository.appendTemplateVersion(
                tx,
                t.id,
                t.version,
                { subjectText: template.subjectText, bodyText: 'You have an update in Fixora.' },
              );
              return notificationRepository.createNotification(tx, {
                recipientUserId: recipient,
                notificationType: 'DIAGNOSTIC_RESULT_READY',
                channel: 'EMAIL',
                templateVersionId: templateVersion.id,
              });
            })();
      const queued = await notificationRepository.saveNotification(
        tx,
        testChange({ id: created.id, state: 'QUEUED' as const, version: created.version }),
      );
      if (stage === 'QUEUED') return { id: created.id, recipient, attemptId: '' };
      const { deliveryAttempt, notificationVersion } =
        await notificationRepository.appendDeliveryAttempt(tx, created.id, queued.version, {
          attemptedAt: at,
        });
      await notificationRepository.saveNotification(
        tx,
        testChange({ id: created.id, state: 'SENT' as const, version: notificationVersion }),
      );
      return { id: created.id, recipient, attemptId: deliveryAttempt.id };
    });
  }

  const attemptOf = (id: string) =>
    uow(async (tx) => (await notificationRepository.listDeliveryAttempts(tx, id)).at(-1));
  const stateOf = (id: string) =>
    uow(async (tx) => (await notificationRepository.loadNotification(tx, id))?.state);
  const handOff = (r: Rig, s: { id: string; attemptId: string }) =>
    inContext(() =>
      handOffEmail(r.app.runtime, db(), {
        actor: SENDER,
        notificationId: s.id,
        deliveryAttemptId: s.attemptId,
      }),
    );
  const decide = (r: Rig, id: string) =>
    inContext(() =>
      r.app.retryDelivery.decideFailed({
        actor: actorOf('engagement.retry-delivery'),
        operationId: newId(),
        notificationId: id,
        retryPolicy: null,
      }),
    );
  const auditOf = async (id: string) =>
    (await readAuditEvents(db(), { actorId: SENDER.id })).filter((row) => row.resource_id === id);

  test('as merged (no switch-on record, OD-W7-10 open), an EMAIL send through the command is withheld and the provider is never called', async () => {
    // no switch-on record: the EMAIL preference is ignored (D-12) before quiet hours are reached
    const r = rig();
    const s = await seed('QUEUED', r.now);
    const done = await inContext(() =>
      r.app.deliverEmail({ actor: SENDER, operationId: newId(), notificationId: s.id }),
    );
    expect(done.outcome).toBe('withheld');
    expect(done.data.withheld_reason).toBe('PREFERENCE_NOT_ENABLED');
    // with a switch-on record and a fresh preference, quiet hours still refuse every EMAIL send
    const on = rig({
      switchOn: { switchedOnAt: '2030-01-01T00:00:00.000Z', decisionRecord: 'test' },
    });
    const recipient = newId();
    await uow((tx) =>
      preferenceProjectionRepository.projectPreference(tx, {
        userId: recipient,
        channel: 'EMAIL',
        topic: 'service_updates',
        enabled: true,
        sourceOccurredAt: new Date('2030-02-01T00:00:00.000Z'),
      }),
    );
    const t = await seed('QUEUED', on.now, recipient);
    const again = await inContext(() =>
      on.app.deliverEmail({ actor: SENDER, operationId: newId(), notificationId: t.id }),
    );
    expect(again.data.withheld_reason).toBe('QUIET_HOURS_UNCONFIGURED');
    expect(r.calls).toHaveLength(0);
    expect(on.calls).toHaveLength(0);
  });

  test('accepted: one call with the attempt key, the address and the template; the message id recorded, no outcome', async () => {
    const r = rig();
    const s = await seed('SENT', r.now);
    expect(await handOff(r, s)).toBe('ACCEPTED');
    expect(r.calls).toEqual([
      {
        to: ADDRESS,
        subject: 'You have an update in Fixora',
        text: 'You have an update in Fixora.',
        idempotencyKey: emailIdempotencyKey(s.attemptId),
      },
    ]);
    const attempt = await attemptOf(s.id);
    expect(attempt?.providerReference).toMatch(/^em_/);
    expect(attempt?.outcomeCode).toBeNull();
    expect(await stateOf(s.id)).toBe('SENT');
    // a replay sends nothing again
    expect(await handOff(r, s)).toBe('SKIPPED');
    expect(r.calls).toHaveLength(1);
  });

  test.each([
    ['the channel is off', 'off', 'EMAIL_CHANNEL_OFF', 'FAILED_PERMANENT'],
    ['no verified address', null, 'NO_DELIVERY_ADDRESS', 'FAILED_PERMANENT'],
    ['an empty address', '', 'NO_DELIVERY_ADDRESS', 'FAILED_PERMANENT'],
    ['the address read fails', 'reject', 'ADDRESS_UNAVAILABLE', 'FAILED_TRANSIENT'],
  ] as const)(
    '%s: nothing is sent, the outcome and reason are recorded',
    async (_name, mode, reason, outcome) => {
      const r = rig(mode === 'off' ? { channel: 'off' } : {});
      if (mode !== 'off') {
        r.address = () =>
          mode === 'reject' ? Promise.reject(new Error('down')) : Promise.resolve(mode);
      }
      const s = await seed('SENT', r.now);
      expect(await handOff(r, s)).toBe('NOT_HANDED_OFF');
      expect(r.calls).toHaveLength(0);
      expect((await attemptOf(s.id))?.outcomeCode).toBe(outcome);
      const rows = await auditOf(s.id);
      expect(
        rows.find((row) => row.action === 'engagement.notification.delivery-recorded')
          ?.after_summary,
      ).toMatchObject({
        outcome,
        channel_reason: reason,
      });
      // no email retry setting exists (D-7): the rule ends it FAILED_FINAL, escalated
      await decide(r, s.id);
      expect(await stateOf(s.id)).toBe('FAILED_FINAL');
    },
  );

  test('the provider answers: rejected is permanent, unavailable transient, unknown and unreadable leave the attempt open', async () => {
    const cases = [
      [() => Promise.reject(new AppError(REJECTED)), 'REJECTED', 'FAILED_PERMANENT'],
      [() => Promise.reject(new AppError(UNAVAILABLE)), 'UNAVAILABLE', 'FAILED_TRANSIENT'],
      [() => Promise.reject(new AppError(UNKNOWN)), 'UNKNOWN', null],
      [() => Promise.reject(new Error('socket hang up')), 'UNKNOWN', null],
      // review m-1: the adapter's refusal of a malformed message is permanent, never open
      [
        () => Promise.reject(new TypeError('the message is malformed')),
        'REJECTED',
        'FAILED_PERMANENT',
      ],
      [() => Promise.resolve({ providerMessageId: '' }), 'UNKNOWN', null],
      [() => Promise.resolve(null), 'UNKNOWN', null],
    ] as const;
    for (const [answer, result, outcome] of cases) {
      const r = rig();
      r.answer = answer;
      const s = await seed('SENT', r.now);
      expect(await handOff(r, s)).toBe(result);
      const attempt = await attemptOf(s.id);
      expect(attempt?.outcomeCode ?? null).toBe(outcome);
      if (outcome === null) {
        // a timeout is never delivery and never failure: SENT, open, no reference
        expect(attempt?.providerReference).toBeNull();
        expect(await stateOf(s.id)).toBe('SENT');
      } else {
        await decide(r, s.id);
        expect(await stateOf(s.id)).toBe('FAILED_FINAL');
      }
    }
  });

  test('spend guard: no limits sends nothing; below and at the daily limit sends, above it refuses; the monthly limit across days', async () => {
    const none = rig({ limits: null });
    const s0 = await seed('SENT', none.now);
    expect(await handOff(none, s0)).toBe('NOT_HANDED_OFF');
    expect(none.calls).toHaveLength(0);
    expect(
      none.logs.records.some(
        (l) => l.level === 'error' && l.message === 'engagement email send limit',
      ),
    ).toBe(true);

    const r = rig({ limits: { daily: 2, monthly: 3 } });
    const results: string[] = [];
    for (let i = 0; i < 3; i += 1) results.push(await handOff(r, await seed('SENT', r.now)));
    expect(results).toEqual(['ACCEPTED', 'ACCEPTED', 'NOT_HANDED_OFF']);
    expect(r.calls).toHaveLength(2);
    const refusedRow = (await readAuditEvents(db(), { actorId: SENDER.id })).filter(
      (row) =>
        (row.after_summary as { channel_reason?: string } | null)?.channel_reason ===
        'DAILY_SEND_LIMIT_REACHED',
    );
    expect(refusedRow.length).toBeGreaterThanOrEqual(1);
    // the next UTC day: the month still has one place, then none
    r.now = new Date(r.now.getTime() + 86_400_000);
    expect(await handOff(r, await seed('SENT', r.now))).toBe('ACCEPTED');
    const last = await seed('SENT', r.now);
    expect(await handOff(r, last)).toBe('NOT_HANDED_OFF');
    expect(
      (await auditOf(last.id)).some(
        (row) =>
          (row.after_summary as { channel_reason?: string }).channel_reason ===
          'MONTHLY_SEND_LIMIT_REACHED',
      ),
    ).toBe(true);
    expect(r.calls).toHaveLength(3);
  });

  test('review m-1: a template with an empty subject is refused before any claim or call', async () => {
    const r = rig({ limits: { daily: 1, monthly: 1 } });
    const s = await seed('SENT', r.now, newId(), { subjectText: null });
    expect(await handOff(r, s)).toBe('NOT_HANDED_OFF');
    expect(r.calls).toHaveLength(0);
    expect((await attemptOf(s.id))?.outcomeCode).toBe('FAILED_PERMANENT');
    // the one place of the day is still free
    expect(await handOff(r, await seed('SENT', r.now))).toBe('ACCEPTED');
  });

  test('spend guard under concurrency: five hand-offs at once against a daily limit of two send exactly two', async () => {
    const r = rig({ limits: { daily: 2, monthly: 100 } });
    const seeds = await Promise.all([0, 1, 2, 3, 4].map(() => seed('SENT', r.now)));
    const results = await Promise.all(seeds.map((s) => handOff(r, s)));
    expect(results.filter((x) => x === 'ACCEPTED')).toHaveLength(2);
    expect(r.calls).toHaveLength(2);
  });

  test('delivery facts: delivered once, whatever the number of copies; an unknown message is refused retryable', async () => {
    const r = rig();
    const s = await seed('SENT', r.now);
    await handOff(r, s);
    const ref = (await attemptOf(s.id))?.providerReference ?? '';
    const fact = (
      kind: 'DELIVERED' | 'BOUNCED' | 'COMPLAINED' | 'FAILED' | 'OTHER',
      id: string | null = ref,
    ) =>
      uow((tx) =>
        processEmailDeliveryFact(r.app.runtime, tx, {
          actor: WEBHOOK,
          providerMessageId: id,
          kind,
        }),
      );
    expect(await fact('DELIVERED')).toBe('APPLIED');
    expect(await stateOf(s.id)).toBe('DELIVERED');
    const events = await readOutboxEvents(db(), { aggregateId: s.id });
    const audits = await readAuditEvents(db(), { actorId: WEBHOOK.id });
    // a second copy (another svix-id, the same message and type) changes nothing
    expect(await fact('DELIVERED')).toBe('UNCHANGED');
    expect(await readOutboxEvents(db(), { aggregateId: s.id })).toHaveLength(events.length);
    expect(await readAuditEvents(db(), { actorId: WEBHOOK.id })).toHaveLength(audits.length);
    expect(
      events.filter(
        (e) =>
          e.event_type === 'fixora.engagement.notification_delivered.v1' ||
          e.event_type.includes('notification_delivered'),
      ),
    ).toHaveLength(1);
    expect(await fact('OTHER', null)).toBe('IGNORED');
    let refused: unknown;
    try {
      await fact('DELIVERED', 'em_not_ours');
    } catch (error) {
      refused = error;
    }
    expect((refused as AppError).code).toBe('ENGAGEMENT_DELIVERY_FACT_UNMATCHED');
    expect((refused as AppError).retryable).toBe(true);
  });

  test('a bounce fails the attempt and suppresses the person once; a later send is withheld SUPPRESSED', async () => {
    const r = rig();
    const recipient = newId();
    const s = await seed('SENT', r.now, recipient);
    await handOff(r, s);
    const ref = (await attemptOf(s.id))?.providerReference ?? '';
    const bounce = () =>
      uow((tx) =>
        processEmailDeliveryFact(r.app.runtime, tx, {
          actor: WEBHOOK,
          providerMessageId: ref,
          kind: 'BOUNCED',
        }),
      );
    expect(await bounce()).toBe('APPLIED');
    expect(await bounce()).toBe('UNCHANGED');
    expect((await attemptOf(s.id))?.outcomeCode).toBe('FAILED_PERMANENT');
    const suppressions = await uow((tx) =>
      r.app.runtime.suppressions.listSuppressions(tx, recipient),
    );
    expect(suppressions.map((x) => [x.channel, x.reasonCode])).toEqual([
      ['EMAIL', 'EMAIL_BOUNCED'],
    ]);
    const later = await seed('QUEUED', r.now, recipient);
    const done = await inContext(() =>
      r.app.deliverEmail({ actor: SENDER, operationId: newId(), notificationId: later.id }),
    );
    expect(done.data.withheld_reason).toBe('SUPPRESSED');
    expect(r.calls).toHaveLength(1);
  });

  test('a complaint after delivery suppresses once and leaves the delivered outcome', async () => {
    const r = rig();
    const recipient = newId();
    const s = await seed('SENT', r.now, recipient);
    await handOff(r, s);
    const ref = (await attemptOf(s.id))?.providerReference ?? '';
    const send = (kind: 'DELIVERED' | 'COMPLAINED') =>
      uow((tx) =>
        processEmailDeliveryFact(r.app.runtime, tx, {
          actor: WEBHOOK,
          providerMessageId: ref,
          kind,
        }),
      );
    await send('DELIVERED');
    expect(await send('COMPLAINED')).toBe('APPLIED');
    expect(await send('COMPLAINED')).toBe('UNCHANGED');
    expect(await stateOf(s.id)).toBe('DELIVERED');
    const suppressions = await uow((tx) =>
      r.app.runtime.suppressions.listSuppressions(tx, recipient),
    );
    expect(suppressions.map((x) => x.reasonCode)).toEqual(['EMAIL_COMPLAINED']);
  });

  test('G-HO-017-2: an EMAIL preference stored before the switch-on is ignored; one changed after it counts', async () => {
    const switchedOnAt = new Date('2031-06-01T00:00:00.000Z');
    const record = { switchedOnAt: switchedOnAt.toISOString(), decisionRecord: 'test' };
    const send = async (r: Rig, recipient: string) => {
      const s = await seed('QUEUED', r.now, recipient);
      return (
        await inContext(() =>
          r.app.deliverEmail({ actor: SENDER, operationId: newId(), notificationId: s.id }),
        )
      ).data.withheld_reason;
    };
    const project = (userId: string, at: Date, enabled = true) =>
      uow((tx) =>
        preferenceProjectionRepository.projectPreference(tx, {
          userId,
          channel: 'EMAIL',
          topic: 'service_updates',
          enabled,
          sourceOccurredAt: at,
        }),
      );
    // no switch-on record: ignored whatever is stored
    const noRecord = rig({ switchOn: null });
    const a = newId();
    await project(a, new Date('2031-07-01T00:00:00.000Z'));
    expect(await send(noRecord, a)).toBe('PREFERENCE_NOT_ENABLED');
    const on = rig({ switchOn: record });
    // stored before the switch-on: ignored
    const b = newId();
    await project(b, new Date('2031-05-31T23:59:59.000Z'));
    expect(await send(on, b)).toBe('PREFERENCE_NOT_ENABLED');
    // no projection row at all: ignored
    expect(await send(on, newId())).toBe('PREFERENCE_NOT_ENABLED');
    // changed at or after the switch-on: honoured, so the next check (quiet hours) is reached
    const c = newId();
    await project(c, switchedOnAt);
    expect(await send(on, c)).toBe('QUIET_HOURS_UNCONFIGURED');
    // narrowing only: a disabled answer stays disabled whatever the projection says
    on.facts = { consent: 'GRANTED', preference: 'DISABLED' };
    expect(await send(on, c)).toBe('PREFERENCE_NOT_ENABLED');
    // in-app is untouched
    expect(on.calls).toHaveLength(0);
  });

  test('the address never reaches a log line, an audit row or an event', async () => {
    const r = rig({ limits: { daily: 1, monthly: 1 } });
    const s1 = await seed('SENT', r.now);
    const s2 = await seed('SENT', r.now);
    await handOff(r, s1);
    await handOff(r, s2);
    const ref = (await attemptOf(s1.id))?.providerReference ?? '';
    await uow((tx) =>
      processEmailDeliveryFact(r.app.runtime, tx, {
        actor: WEBHOOK,
        providerMessageId: ref,
        kind: 'BOUNCED',
      }),
    );
    expect(r.calls).toHaveLength(1);
    const text = JSON.stringify([
      r.logs.records,
      await readAuditEvents(db(), { actorId: SENDER.id }),
      await readAuditEvents(db(), { actorId: WEBHOOK.id }),
      await readOutboxEvents(db(), { aggregateId: s1.id }),
      await readOutboxEvents(db(), { aggregateId: s2.id }),
    ]);
    expect(text).not.toContain('NEEDLE-addr');
    expect(text).not.toContain(ref);
  });
});
