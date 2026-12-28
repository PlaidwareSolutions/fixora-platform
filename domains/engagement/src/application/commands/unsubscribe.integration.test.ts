import { createHash } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EmailChannel, MarketingOptOutPort } from '../../contracts/application.js';
import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { PROMOTIONAL_CATALOGUE } from '../../domain/value-objects/catalogue.js';
import { INTERIM_UNSUBSCRIBE_FOOTER } from '../../domain/value-objects/promotional-switch.js';
import {
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
  verifyUnsubscribeToken,
} from '../../domain/value-objects/unsubscribe-token.js';
import {
  constraintOf,
  createNotification,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { preferenceProjectionRepository } from '../../infrastructure/repositories/preference-projection-repository.js';
import { CAMPAIGN_SEND_CONSUMER } from './consumers.js';
import { handOffEmail } from './email-channel.js';
import { ERASURE_CONSUMERS } from './erasure.js';
import {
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
import {
  MARKETING_OPT_OUT_FORWARDED_ACTION,
  MARKETING_OPT_OUT_FORWARD_JOB,
  MARKETING_OPT_OUT_STALE_ACTION,
  UNSUBSCRIBE_APPLIED_ACTION,
  UNSUBSCRIBE_LINK_ACTOR,
} from './unsubscribe.js';

/**
 * FIX-ENG-007 Part B on real PostgreSQL (plan D-10, D-11, D-14; section 9): a valid unsubscribe link
 * creates MARKETING suppressions and one opt-out request in one transaction and changes nothing a
 * second time; every refusal answers alike and writes nothing; the opt-out is forwarded once to
 * Customer & Identity; a promotional email is never handed off without its marketing sender, link
 * and footer. Break by hand B15 to B19, B21 and B22 fail here.
 */

// test-only signing keys, generated for this file; never a deployment's
const testKey = (label: string) =>
  createHash('sha256').update(`unsubscribe suite ${label}`).digest('base64');
const KEYS = `k2:${testKey('k2')},k1:${testKey('k1')}`;
const keyring = readUnsubscribeKeyring(KEYS);
const LIFETIME = 86_400;
const BASE_URL = 'https://app.fixora.example/unsubscribe';
const POST_URL = 'https://api.fixora.example/api/v1/engagement/unsubscribe/one-click';
const ADDRESS = 'NEEDLE-addr-2c9@example.test';
const INVALID = { code: 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID' };
const PERMIT = () =>
  Promise.resolve({
    policyName: 'growth.promotional-contact',
    policyVersion: 1,
    decision: 'PERMIT',
    reasonCodes: [],
    evaluatedAt: new Date(),
  });

interface Sent {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
  readonly stream?: string;
  readonly listUnsubscribe?: { readonly url: string };
}

describe('FIX-ENG-007 Part B: the marketing unsubscribe link', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const entry = PROMOTIONAL_CATALOGUE[0];
  if (entry === undefined) throw new Error('no promotional entry');
  const forwarded: { userId: string; operationId: string; actorId: string }[] = [];
  let portFails = false;
  const port: MarketingOptOutPort = {
    recordMarketingOptOut(request) {
      if (portFails) return Promise.reject(new Error('Customer & Identity is unavailable'));
      forwarded.push({
        userId: request.userId,
        operationId: request.operationId,
        actorId: request.actor.id,
      });
      return Promise.resolve(undefined);
    },
  };
  const sent: Sent[] = [];
  const channel = (marketingStream: boolean): EmailChannel => ({
    sender: {
      name: 'scripted',
      send: (message) => {
        sent.push({ ...message });
        return Promise.resolve({ providerMessageId: `em_${newId()}` });
      },
    },
    marketingStream,
    limits: { daily: 100, monthly: 1000 },
  });
  const links = { keyring, lifetimeSeconds: LIFETIME, baseUrl: BASE_URL, postUrl: POST_URL };
  const worlds = new Map<string, World>();
  const world = (name: string, build: () => World): World => {
    const existing = worlds.get(name);
    if (existing !== undefined) return existing;
    const made = build();
    worlds.set(name, made);
    return made;
  };
  const address = { deliveryAddress: () => Promise.resolve(ADDRESS as unknown) };
  // TEST mode, a permitting policy, links, the opt-out port and a marketing sender
  const main = (): World =>
    world('main', () =>
      newWorld(db, {
        promotionalDelivery: 'TEST',
        promotionalPolicy: { evaluate: PERMIT },
        extra: {
          unsubscribeLinks: links,
          marketingOptOut: port,
          emailChannel: channel(true),
          deliveryAddress: address,
        },
      }),
    );
  const consumer = (w: World) => consumerNamed(w.worker.consumers, CAMPAIGN_SEND_CONSUMER);
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));

  const sendEvent = (recipient: string) =>
    envelope(CONSUMED_EVENT_TYPES.CAMPAIGN_SEND_REQUESTED, {
      campaign_recipient_id: newId(),
      campaign_id: newId(),
      campaign_run_id: newId(),
      recipient_user_id: recipient,
      property_id: newId(),
      campaign_type: entry.campaignType,
      requested_at: '2026-12-08T09:02:00.000Z',
    });
  const noticesFor = (recipient: string) =>
    inTx((tx: Transaction) =>
      tx.query<{ id: string; channel: string; state: string; final_reason: string | null }>(
        `SELECT id, channel, state, final_reason FROM engagement.notifications
         WHERE recipient_user_id = $1 AND message_class = 'PROMOTIONAL' ORDER BY created_at, channel`,
        [recipient],
      ),
    ).then((r) => r.rows);
  const suppressionsOf = (recipient: string) =>
    inTx((tx: Transaction) =>
      tx.query<{ id: string; channel: string; scope: string; reason_code: string }>(
        `SELECT id, channel, scope, reason_code FROM engagement.suppressions
         WHERE user_id = $1 ORDER BY channel`,
        [recipient],
      ),
    ).then((r) => r.rows);
  const requestsOf = (recipient: string) =>
    inTx((tx: Transaction) =>
      tx.query<{
        id: string;
        requested_at: Date;
        forwarded_at: Date | null;
        stale_flagged_at: Date | null;
      }>(
        `SELECT id, requested_at, forwarded_at, stale_flagged_at
         FROM engagement.marketing_opt_out_requests WHERE user_id = $1`,
        [recipient],
      ),
    ).then((r) => r.rows);
  const appliedAudits = async (noticeId: string) =>
    (await readAuditEvents(db(), { actorId: actorOf(UNSUBSCRIBE_LINK_ACTOR).id })).filter(
      (r) => r.resource_id === noticeId && r.action === UNSUBSCRIBE_APPLIED_ACTION,
    );

  /** A person with a recorded marketing consent who was sent one promotional in-app notice. */
  async function promoted(w: World = main()): Promise<{ recipient: string; noticeId: string }> {
    const recipient = newId();
    w.answers.set(recipient, { consent: 'GRANTED', preference: 'ENABLED' });
    await deliver(db, consumer(w), sendEvent(recipient));
    const notice = (await noticesFor(recipient)).find((n) => n.channel === 'IN_APP');
    if (notice === undefined) throw new Error('no promotional notice');
    return { recipient, noticeId: notice.id };
  }
  const tokenFor = (noticeId: string, w: World = main(), lifetimeSeconds = LIFETIME) =>
    issueUnsubscribeToken(keyring, { notificationId: noticeId, issuedAt: w.now, lifetimeSeconds });
  const unsubscribe = (token: unknown, w: World = main()) =>
    inContext(() => w.app.unsubscribeFromMarketing({ token }));

  beforeAll(async () => {
    for (const ch of ['IN_APP', 'EMAIL'] as const) {
      await uow((tx) =>
        main().app.commands.createTemplateVersion(tx, {
          actor: STAFF,
          operationId: newId(),
          templateKey: entry.templateKey,
          channel: ch,
          subject: 'A seasonal reminder',
          body: 'A seasonal reminder from Fixora.',
        }),
      );
    }
  });

  test('D-10: a valid link suppresses MARKETING on every channel, writes the opt-out request and one audit row, in one transaction', async () => {
    const { recipient, noticeId } = await promoted();
    expect(await unsubscribe(tokenFor(noticeId))).toEqual({ outcome: 'applied' });
    const suppressions = await suppressionsOf(recipient);
    // B17: scope MARKETING only, one per delivery channel
    expect(suppressions.map((s) => [s.channel, s.scope, s.reason_code])).toEqual([
      ['EMAIL', 'MARKETING', 'MARKETING_UNSUBSCRIBE'],
      ['IN_APP', 'MARKETING', 'MARKETING_UNSUBSCRIBE'],
    ]);
    for (const s of suppressions) {
      const events = await readOutboxEvents(db(), { aggregateId: s.id });
      expect(events.map((e) => e.event_type)).toEqual(['fixora.engagement.suppression_created']);
      expect(events[0]?.actor_id).toBe(actorOf(UNSUBSCRIBE_LINK_ACTOR).id);
    }
    // B19: the request, written with the suppressions
    const requests = await requestsOf(recipient);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ forwarded_at: null, stale_flagged_at: null });
    const audits = await appliedAudits(noticeId);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.after_summary).toEqual({ suppressions_created: 2, opt_out_requested: true });
    // no person, token or key in the audit row
    expect(JSON.stringify(audits[0])).not.toContain(recipient);
  });

  test('a replay answers alike and creates nothing; a second link of the same person creates nothing', async () => {
    const { recipient, noticeId } = await promoted();
    const token = tokenFor(noticeId);
    expect(await unsubscribe(token)).toEqual({ outcome: 'applied' });
    const before = [await suppressionsOf(recipient), await requestsOf(recipient)];
    const [a, b] = await Promise.all([unsubscribe(token), unsubscribe(token)]);
    expect([a, b]).toEqual([{ outcome: 'already' }, { outcome: 'already' }]);
    // a second notice of the same person (created before the first click), its own link
    const other = await uow((tx) =>
      tx.query<{ id: string }>(
        `SELECT id FROM engagement.notifications WHERE recipient_user_id = $1
         AND message_class = 'PROMOTIONAL' AND channel = 'EMAIL'`,
        [recipient],
      ),
    );
    expect(await unsubscribe(tokenFor(other.rows[0]?.id ?? ''))).toEqual({ outcome: 'already' });
    expect([await suppressionsOf(recipient), await requestsOf(recipient)]).toEqual(before);
    expect(await appliedAudits(noticeId)).toHaveLength(1);
  });

  test('two links of one person used at the same moment: both answer, one applies, nothing is written twice (review minor 4)', async () => {
    const { recipient } = await promoted();
    const notices = await noticesFor(recipient);
    expect(notices).toHaveLength(2);
    const outcomes = await Promise.all(notices.map((n) => unsubscribe(tokenFor(n.id))));
    expect(outcomes.map((o) => o.outcome).sort()).toEqual(['already', 'applied']);
    expect(await suppressionsOf(recipient)).toHaveLength(2);
    expect(await requestsOf(recipient)).toHaveLength(1);
    const audits = await Promise.all(notices.map((n) => appliedAudits(n.id)));
    expect(audits.flat()).toHaveLength(1);
  });

  test('FIX-VS-011 (G-HO-017-2): a promotional email rechecks the switch-on: a preference from before it is refused, one changed at it is honoured', async () => {
    const switchedOnAt = new Date('2031-06-01T00:00:00.000Z');
    const w = world('switched-on', () =>
      newWorld(db, {
        promotionalDelivery: 'TEST',
        promotionalPolicy: { evaluate: PERMIT },
        extra: {
          unsubscribeLinks: links,
          emailChannel: channel(true),
          deliveryAddress: address,
          emailSwitchOn: { switchedOnAt: switchedOnAt.toISOString(), decisionRecord: 'test' },
        },
      }),
    );
    sent.length = 0;
    for (const [changedAt, reason] of [
      [new Date(switchedOnAt.getTime() - 1), 'PREFERENCE_NOT_ENABLED'],
      [null, 'PREFERENCE_NOT_ENABLED'],
      // the next check: quiet hours still refuse every email (OD-W7-10)
      [switchedOnAt, 'QUIET_HOURS_UNCONFIGURED'],
    ] as const) {
      // Customer & Identity answers "granted and enabled" each time; only the date differs
      const { recipient } = await promoted(w);
      if (changedAt !== null) {
        await uow((tx) =>
          preferenceProjectionRepository.projectPreference(tx, {
            userId: recipient,
            channel: 'EMAIL',
            topic: 'marketing',
            enabled: true,
            sourceOccurredAt: changedAt,
          }),
        );
      }
      await runJob(w.worker.sendNotificationJob);
      const email = (await noticesFor(recipient)).find((n) => n.channel === 'EMAIL');
      expect(email).toMatchObject({ state: 'FAILED_FINAL', final_reason: 'NOT_ELIGIBLE' });
      const [refused] = (
        await readAuditEvents(db(), { actorId: actorOf('engagement.send-notification').id })
      ).filter((r) => r.resource_id === email?.id);
      expect(refused?.after_summary).toMatchObject({ eligibility_reason: reason });
    }
    expect(sent).toEqual([]);
  });

  test('after the click every promotional notice is refused SUPPRESSED and a service notice is still delivered (B17)', async () => {
    const w = main();
    const { recipient, noticeId } = await promoted();
    await unsubscribe(tokenFor(noticeId));
    await runJob(w.worker.sendNotificationJob);
    const promo = await noticesFor(recipient);
    expect(promo.map((n) => [n.channel, n.state, n.final_reason])).toEqual([
      ['EMAIL', 'FAILED_FINAL', 'NOT_ELIGIBLE'],
      ['IN_APP', 'FAILED_FINAL', 'NOT_ELIGIBLE'],
    ]);
    const refusal = (
      await readAuditEvents(db(), { actorId: actorOf('engagement.send-notification').id })
    )
      .filter((r) => r.resource_id === noticeId)
      .at(-1);
    expect(JSON.stringify(refusal)).toContain('SUPPRESSED');
    // a transactional in-app notice of the same person is untouched
    w.answers.set(recipient, { consent: 'NOT_REQUIRED', preference: 'ENABLED' });
    const service = await uow(async (tx) => {
      const created = await createNotification(tx, 'IN_APP', { recipientUserId: recipient });
      await notificationRepository.saveNotification(
        tx,
        testChange({ id: created.id, state: 'QUEUED' as const, version: created.version }),
      );
      return created.id;
    });
    await runJob(w.worker.sendNotificationJob);
    expect((await uow((tx) => notificationRepository.loadNotification(tx, service)))?.state).toBe(
      'DELIVERED',
    );
  });

  test('section 9: every refusal is the one error, and nothing is written (B15, B18)', async () => {
    const w = main();
    const { recipient, noticeId } = await promoted();
    const good = tokenFor(noticeId);
    const [v, k, payload, mac] = good.split('.') as [string, string, string, string];
    const transactional = await uow((tx) => createNotification(tx, 'IN_APP'));
    const otherRing = readUnsubscribeKeyring(`zz:${testKey('zz')}`);
    const expired = issueUnsubscribeToken(keyring, {
      notificationId: noticeId,
      issuedAt: new Date(w.now.getTime() - 2 * LIFETIME * 1000),
      lifetimeSeconds: LIFETIME,
    });
    const refusals: unknown[] = [];
    for (const bad of [
      `${v}.${k}.${payload}.${mac.slice(0, -2)}AA`, // forged
      `${v}.${k}.${payload}`, // truncated
      issueUnsubscribeToken(otherRing, {
        notificationId: noticeId,
        issuedAt: w.now,
        lifetimeSeconds: LIFETIME,
      }),
      expired, // B15
      tokenFor(newId()), // B18: an unknown notice
      tokenFor(transactional.id), // a transactional notice
      '',
      undefined,
      { token: good },
      'x'.repeat(5000),
    ]) {
      const error: unknown = await unsubscribe(bad).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toMatchObject(INVALID);
      refusals.push(JSON.stringify(error));
    }
    // byte-alike: one answer, whatever the reason
    expect(new Set(refusals).size).toBe(1);
    expect(await suppressionsOf(recipient)).toEqual([]);
    expect(await requestsOf(recipient)).toEqual([]);
    expect(await appliedAudits(noticeId)).toEqual([]);
    // without a keyring (no sealed key) every link is refused the same way
    const bare = world('bare', () => newWorld(db, { promotionalDelivery: 'TEST' }));
    await expect(unsubscribe(good, bare)).rejects.toMatchObject(INVALID);
    // the link still works afterwards: a refusal consumed nothing
    expect(await unsubscribe(good)).toEqual({ outcome: 'applied' });
  });

  test('B16: a link issued before the person later switched marketing on changes nothing', async () => {
    const w = main();
    const { recipient, noticeId } = await promoted();
    const token = tokenFor(noticeId);
    const project = (
      channel: 'IN_APP' | 'EMAIL',
      enabled: boolean,
      at: Date,
      topic = 'marketing',
    ) =>
      uow((tx) =>
        preferenceProjectionRepository.projectPreference(tx, {
          userId: recipient,
          channel,
          topic,
          enabled,
          sourceOccurredAt: at,
        }),
      );
    // an opt-in BEFORE the link was issued, a later switch-off and a later service topic do not refuse
    await project('IN_APP', true, new Date(w.now.getTime() - 60_000));
    await project('EMAIL', false, new Date(w.now.getTime() + 60_000));
    await project('IN_APP', true, new Date(w.now.getTime() + 60_000), 'service_updates');
    const twin = await promoted();
    await uow((tx) =>
      preferenceProjectionRepository.projectPreference(tx, {
        userId: twin.recipient,
        channel: 'IN_APP',
        topic: 'marketing',
        enabled: true,
        sourceOccurredAt: new Date(w.now.getTime() - 60_000),
      }),
    );
    expect(await unsubscribe(tokenFor(twin.noticeId))).toEqual({ outcome: 'applied' });
    // the token's issue instant is whole seconds: an opt-in in that same second is not "later"
    // (review minor 2), one a second on is
    const second = Math.floor(w.now.getTime() / 1000) * 1000;
    for (const [offset, refused] of [
      [999, false],
      [1000, true],
    ] as const) {
      const near = await promoted();
      await uow((tx) =>
        preferenceProjectionRepository.projectPreference(tx, {
          userId: near.recipient,
          channel: 'IN_APP',
          topic: 'marketing',
          enabled: true,
          sourceOccurredAt: new Date(second + offset),
        }),
      );
      const attempt = unsubscribe(tokenFor(near.noticeId));
      if (refused) await expect(attempt).rejects.toMatchObject(INVALID);
      else expect(await attempt).toEqual({ outcome: 'applied' });
    }
    // the later opt-in, on any channel
    await project('EMAIL', true, new Date(w.now.getTime() + 120_000));
    await expect(unsubscribe(token)).rejects.toMatchObject(INVALID);
    expect(await suppressionsOf(recipient)).toEqual([]);
    expect(await requestsOf(recipient)).toEqual([]);
  });

  test('D-11: the opt-out is forwarded once; a failed call is retried; an old unforwarded request is surfaced once', async () => {
    const w = main();
    // settle every earlier request of this file first
    portFails = false;
    await runJob(w.worker.marketingOptOutForwardJob);
    forwarded.length = 0;
    const { recipient, noticeId } = await promoted();
    await unsubscribe(tokenFor(noticeId));
    const [request] = await requestsOf(recipient);
    if (request === undefined) throw new Error('no request');
    const actor = actorOf(MARKETING_OPT_OUT_FORWARD_JOB);
    const auditsOf = async (action: string) =>
      (await readAuditEvents(db(), { actorId: actor.id })).filter(
        (r) => r.resource_id === request.id && r.action === action,
      );

    portFails = true;
    expect((await runJob(w.worker.marketingOptOutForwardJob)).outcome).toBe('partial');
    expect((await requestsOf(recipient))[0]).toMatchObject({
      forwarded_at: null,
      stale_flagged_at: null,
    });
    // past the engineering stale age and still failing: surfaced for a person, once
    w.now = new Date(w.now.getTime() + 3_600_000);
    expect((await runJob(w.worker.marketingOptOutForwardJob)).summary).toMatchObject({ stale: 1 });
    expect((await runJob(w.worker.marketingOptOutForwardJob)).summary).toMatchObject({ stale: 0 });
    expect(await auditsOf(MARKETING_OPT_OUT_STALE_ACTION)).toHaveLength(1);
    expect((await requestsOf(recipient))[0]?.stale_flagged_at).not.toBeNull();

    portFails = false;
    const run = await runJob(w.worker.marketingOptOutForwardJob);
    expect(run).toMatchObject({ outcome: 'succeeded', summary: { forwarded: 1, failed: 0 } });
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({ userId: recipient, actorId: actor.id });
    expect((await requestsOf(recipient))[0]?.forwarded_at).not.toBeNull();
    expect(await auditsOf(MARKETING_OPT_OUT_FORWARDED_ACTION)).toHaveLength(1);
    // forwarded: never selected again
    expect((await runJob(w.worker.marketingOptOutForwardJob)).summary).toMatchObject({
      scanned: 0,
    });
    expect(forwarded).toHaveLength(1);
    // the marks are written once and the row is deleted only by the erasure pass
    await expect(
      inTx((tx: Transaction) =>
        tx.query(
          'UPDATE engagement.marketing_opt_out_requests SET forwarded_at = now() WHERE id = $1',
          [request.id],
        ),
      ),
    ).rejects.toSatisfy((e) => constraintOf(e) === 'marketing_opt_out_requests_forwarded_fixed');
    await expect(
      inTx((tx: Transaction) =>
        tx.query('DELETE FROM engagement.marketing_opt_out_requests WHERE id = $1', [request.id]),
      ),
    ).rejects.toSatisfy((e) => constraintOf(e) === 'marketing_opt_out_requests_no_delete');
  });

  test('D-14 (B21): the erasure pass deletes the opt-out request and keeps the suppressions; a link of a person under erasure is refused', async () => {
    const w = main();
    const erasure = (name: keyof typeof ERASURE_CONSUMERS) =>
      consumerNamed(w.worker.erasureConsumers, ERASURE_CONSUMERS[name]);
    const { recipient, noticeId } = await promoted();
    const later = await promoted();
    const token = tokenFor(noticeId);
    await unsubscribe(token);
    expect(await requestsOf(recipient)).toHaveLength(1);
    const records = await uow((tx) => w.app.runtime.erasures.readUserRecords(tx, recipient));
    expect(records.marketingOptOutRequests).toHaveLength(1);
    expect(Object.keys(records.marketingOptOutRequests[0] ?? {}).sort()).toEqual([
      'forwarded_at',
      'id',
      'requested_at',
    ]);
    for (const user of [recipient, later.recipient]) {
      const intent = newId();
      await deliver(
        db,
        erasure('deletionDue'),
        envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
          user_id: user,
          effective_at: '2026-11-25T12:00:00.000Z',
        }),
      );
      await deliver(
        db,
        erasure('erasureRequested'),
        envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
          intent_id: intent,
          generation: 1,
          user_id: user,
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
    }
    // under way: nothing personal may be written, so the link is refused like any other
    await expect(unsubscribe(tokenFor(later.noticeId))).rejects.toMatchObject(INVALID);
    expect(await suppressionsOf(later.recipient)).toEqual([]);
    await inContext(() => w.worker.runErasureHardDeletePass({ batchSize: 50 }));
    expect(await requestsOf(recipient)).toEqual([]);
    expect(await suppressionsOf(recipient)).toHaveLength(2);
    // the notice is gone with the person: the link now names nothing
    await expect(unsubscribe(token)).rejects.toMatchObject(INVALID);
  });

  describe('the promotional email hand-off (D-10, D-12; B22)', () => {
    /** A promotional EMAIL notice SENT with one open attempt (seeded: no command sends email yet). */
    async function sentEmail(w: World): Promise<{ id: string; attemptId: string }> {
      const { recipient } = await promoted(w);
      const email = (await noticesFor(recipient)).find((n) => n.channel === 'EMAIL');
      if (email === undefined) throw new Error('no promotional email notice');
      return uow(async (tx) => {
        const queued = await notificationRepository.loadNotification(tx, email.id);
        if (queued === undefined) throw new Error('no notice');
        const { deliveryAttempt, notificationVersion } =
          await notificationRepository.appendDeliveryAttempt(tx, queued.id, queued.version, {
            attemptedAt: w.now,
          });
        await notificationRepository.saveNotification(
          tx,
          testChange({ id: queued.id, state: 'SENT' as const, version: notificationVersion }),
        );
        return { id: queued.id, attemptId: deliveryAttempt.id };
      });
    }
    const handOff = (w: World, s: { id: string; attemptId: string }) =>
      inContext(() =>
        handOffEmail(w.app.runtime, db(), {
          actor: actorOf('engagement.send-notification'),
          notificationId: s.id,
          deliveryAttemptId: s.attemptId,
        }),
      );
    const reasonOf = async (id: string) =>
      JSON.stringify(
        (await readAuditEvents(db(), { actorId: actorOf('engagement.send-notification').id }))
          .filter((r) => r.resource_id === id)
          .at(-1)?.after_summary,
      );
    const claims = () =>
      inTx((tx: Transaction) =>
        tx.query<{ n: string }>('SELECT count(*)::text AS n FROM engagement.email_send_claims'),
      ).then((r) => r.rows[0]?.n);

    test('refused before the address read and the spend claim without a marketing sender, a link or the footer wording', async () => {
      const extra = (over: object) => ({
        unsubscribeLinks: links,
        emailChannel: channel(true),
        deliveryAddress: {
          deliveryAddress: () => Promise.reject(new Error('the address must not be read')),
        },
        ...over,
      });
      const test_ = (name: string, over: object, mode: 'TEST' | 'LIVE' = 'TEST') =>
        world(name, () =>
          newWorld(db, {
            promotionalDelivery: mode,
            promotionalPolicy: { evaluate: PERMIT },
            extra: extra(over),
          }),
        );
      const before = await claims();
      sent.length = 0;
      for (const [w, reason] of [
        [
          test_('no-stream', { emailChannel: channel(false) }),
          'PROMOTIONAL_EMAIL_STREAM_UNCONFIGURED',
        ],
        [test_('no-links', { unsubscribeLinks: undefined }), 'UNSUBSCRIBE_LINK_UNCONFIGURED'],
        [
          test_('no-lifetime', { unsubscribeLinks: { ...links, lifetimeSeconds: null } }),
          'UNSUBSCRIBE_LINK_UNCONFIGURED',
        ],
        [
          test_('no-page', { unsubscribeLinks: { ...links, baseUrl: null } }),
          'UNSUBSCRIBE_LINK_UNCONFIGURED',
        ],
        [
          test_('no-endpoint', { unsubscribeLinks: { ...links, postUrl: null } }),
          'UNSUBSCRIBE_LINK_UNCONFIGURED',
        ],
        // LIVE: counsel's footer wording is not recorded (OD-W9-22), so nothing leaves
        [test_('live', {}, 'LIVE'), 'UNSUBSCRIBE_LINK_UNCONFIGURED'],
      ] as const) {
        const seeded = await sentEmail(w);
        expect(await handOff(w, seeded), reason).toBe('NOT_HANDED_OFF');
        expect(await reasonOf(seeded.id), reason).toContain(reason);
      }
      expect(sent).toEqual([]);
      expect(await claims()).toBe(before);
    });

    test('handed off on the marketing stream with the link in the body and the one-click endpoint, and that link works', async () => {
      const w = main();
      sent.length = 0;
      const seeded = await sentEmail(w);
      expect(await handOff(w, seeded)).toBe('ACCEPTED');
      expect(sent).toHaveLength(1);
      const [message] = sent;
      expect(message?.stream).toBe('MARKETING');
      expect(message?.to).toBe(ADDRESS);
      const post = new URL(message?.listUnsubscribe?.url ?? '');
      expect(`${post.origin}${post.pathname}`).toBe(POST_URL);
      const token = post.searchParams.get('token');
      expect(verifyUnsubscribeToken(keyring, token, w.now)?.notificationId).toBe(seeded.id);
      // signed under the current key
      expect(token?.startsWith('v1.k2.')).toBe(true);
      expect(message?.text).toBe(
        `A seasonal reminder from Fixora.\n\n${INTERIM_UNSUBSCRIBE_FOOTER}\n${BASE_URL}?token=${token ?? ''}\n`,
      );
      expect(await unsubscribe(token)).toEqual({ outcome: 'applied' });
      // B20: no log line carries the token, a key or the address
      const logged = JSON.stringify(w.logs.records);
      expect(logged).not.toContain(token ?? 'x');
      expect(logged).not.toContain(ADDRESS);
      expect(logged).not.toContain(testKey('k2'));
    });
  });
});
