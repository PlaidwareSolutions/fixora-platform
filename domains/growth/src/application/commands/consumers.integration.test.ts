import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  PERMIT,
  type Scheduled,
  type Staff,
  TEST_FRESHNESS,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelope,
  job,
  newStaff,
  running,
  withContext,
} from './application.test-support.js';
import { CONTACT_CONSUMERS, ERASURE_CONSUMERS } from './consumers.js';

/**
 * FIX-GROW-004 Part A plan D-5, D-6 (AC-3; specification section 17) on a real PostgreSQL: a
 * person's marketing consent withdrawal, or marketing switched off, suppresses every pending
 * recipient of theirs in every campaign, each with its `CAMPAIGN_RECIPIENT_SUPPRESSED` event and
 * audit row, in the delivery's transaction; anything else is acknowledged with no write; a
 * redelivery writes nothing (the marker and the state); a requested send is not touched.
 */
const APPLIED = { outcome: 'applied', result: 'applied' };
const SKIPPED = { outcome: 'applied', result: 'skipped' };

describe('FIX-GROW-004: the contact consumers', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let w: WorkerHarness;
  let people: Staff;
  beforeEach(() => {
    w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(w.scripted);
  });

  const consentConsumer = () =>
    consumerNamed(w.worker.consumers, CONTACT_CONSUMERS.consentWithdrawn);
  const preferenceConsumer = () =>
    consumerNamed(w.worker.consumers, CONTACT_CONSUMERS.preferenceChanged);

  const consentEvent = (userId: string, consentType = 'marketing') =>
    envelope(CONSUMED_EVENT_TYPES.CONSENT_WITHDRAWN, {
      user_id: userId,
      household_id: null,
      consent_type: consentType,
      scope: 'marketing',
      status: 'withdrawn',
      policy_or_terms_version: 'v1',
      effective_at: '2026-12-01T12:00:00.000Z',
    });
  const preferenceEvent = (userId: string, topic: string, enabled: boolean) =>
    envelope(CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED, {
      user_id: userId,
      channel: 'in_app',
      topic,
      enabled,
    });

  async function recipientFor(run: Scheduled, userId: string) {
    const propertyId = randomUUID();
    w.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    return recipient.id;
  }
  const state = async (id: string) => (await w.app.queries.getRecipientStatus(id)).state;
  const evaluate = (recipientId: string) =>
    inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, { actor: job, recipientId, operationId: randomUUID() }),
    );

  test("AC-3: a marketing withdrawal suppresses the person's CANDIDATE and ELIGIBLE recipients in every campaign, each with its event and audit row", async () => {
    const person = randomUUID();
    const first = await running(w.app, inTx, people);
    const second = await running(w.app, inTx, people);
    const candidate = await recipientFor(first, person);
    const eligible = await recipientFor(second, person);
    w.scripted.frequency = PERMIT;
    await evaluate(eligible);
    expect(await state(eligible)).toBe('ELIGIBLE');
    const someoneElse = await recipientFor(first, randomUUID());

    expect(await deliver(handle.db(), consentConsumer(), consentEvent(person))).toEqual(APPLIED);
    expect(await state(candidate)).toBe('SUPPRESSED');
    expect(await state(eligible)).toBe('SUPPRESSED');
    expect(await state(someoneElse)).toBe('CANDIDATE');
    for (const id of [candidate, eligible]) {
      const status = await w.app.queries.getRecipientStatus(id);
      expect(status.reason_code).toBe('CONSENT_NOT_GRANTED');
      const events = await readOutboxEvents(handle.db(), { aggregateId: id });
      const suppressed = events.filter(
        (e) => e.event_type === 'fixora.growth.campaign_recipient_suppressed',
      );
      expect(suppressed).toHaveLength(1);
      expect(suppressed[0]?.actor_id).toBe(
        systemActorId(CONTACT_CONSUMERS.consentWithdrawn, SYSTEM_ACTORS),
      );
      expect(suppressed[0]?.payload_json).toMatchObject({ reason_code: 'CONSENT_NOT_GRANTED' });
    }
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(CONTACT_CONSUMERS.consentWithdrawn, SYSTEM_ACTORS),
    });
    const rows = audit.filter((a) => [candidate, eligible].includes(a.resource_id ?? ''));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.action).toBe('growth.recipient.suppress_recipient');
      expect(JSON.stringify(row)).not.toContain(person);
    }
  });

  test('D-6: a redelivery is skipped by the marker; a second event for the same person finds nothing pending', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    const event = consentEvent(person);
    expect(await deliver(handle.db(), consentConsumer(), event)).toEqual(APPLIED);
    expect(await deliver(handle.db(), consentConsumer(), event)).toEqual({ outcome: 'duplicate' });
    expect(await deliver(handle.db(), consentConsumer(), consentEvent(person))).toEqual(SKIPPED);
    const events = await readOutboxEvents(handle.db(), { aggregateId: id });
    expect(events).toHaveLength(1);
  });

  test('D-6 out of order: a withdrawal before the recipient exists writes nothing and the later evaluation reads consent live; a marker-less redelivery and a later opt-out change nothing', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    // the withdrawal arrives before the audience job has created the person's recipient
    expect(await deliver(handle.db(), consentConsumer(), consentEvent(person))).toEqual(SKIPPED);
    const id = await recipientFor(run, person);
    w.scripted.contact.set(`${person}/in_app`, { consent: 'NOT_GRANTED', preference: 'ENABLED' });
    w.scripted.frequency = PERMIT;
    await evaluate(id);
    expect(await w.app.queries.getRecipientStatus(id)).toMatchObject({
      state: 'SUPPRESSED',
      reason_code: 'CONSENT_NOT_GRANTED',
    });

    // the same withdrawal redelivered with its marker lost, then an opt-out arriving later:
    // the person has nothing pending, so the state answers and nothing more is written
    const event = consentEvent(person);
    await withContext(() => handle.db().transaction((tx) => consentConsumer().handle(tx, event)));
    expect(
      await deliver(handle.db(), preferenceConsumer(), preferenceEvent(person, 'marketing', false)),
    ).toEqual(SKIPPED);
    expect(await w.app.queries.getRecipientStatus(id)).toMatchObject({
      state: 'SUPPRESSED',
      reason_code: 'CONSENT_NOT_GRANTED',
    });
    const suppressed = (await readOutboxEvents(handle.db(), { aggregateId: id })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_recipient_suppressed',
    );
    expect(suppressed).toHaveLength(1);
  });

  test('another consent type, a person with no recipient, and a requested send are left alone', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    expect(
      await deliver(handle.db(), consentConsumer(), consentEvent(person, 'media_capture')),
    ).toEqual(SKIPPED);
    expect(await state(id)).toBe('CANDIDATE');
    expect(await deliver(handle.db(), consentConsumer(), consentEvent(randomUUID()))).toEqual(
      SKIPPED,
    );

    // FIX-ID-010: a withdrawn voice input consent is not Growth's
    expect(
      await deliver(handle.db(), consentConsumer(), consentEvent(person, 'voice_input')),
    ).toEqual(SKIPPED);
    expect(await state(id)).toBe('CANDIDATE');

    // a send already requested is Engagement's to recheck (invariant 2): no arrow, no write
    w.scripted.frequency = PERMIT;
    await evaluate(id);
    await inTx((tx) =>
      w.app.commands.requestCampaignSend(tx, {
        actor: job,
        recipientId: id,
        operationId: randomUUID(),
      }),
    );
    expect(await state(id)).toBe('SEND_REQUESTED');
    expect(await deliver(handle.db(), consentConsumer(), consentEvent(person))).toEqual(SKIPPED);
    expect(await state(id)).toBe('SEND_REQUESTED');
  });

  test('AC-3: marketing switched off on any channel suppresses with PREFERENCE_OPTED_OUT; another topic or switching on writes nothing', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    expect(
      await deliver(handle.db(), preferenceConsumer(), preferenceEvent(person, 'service', false)),
    ).toEqual(SKIPPED);
    expect(
      await deliver(handle.db(), preferenceConsumer(), preferenceEvent(person, 'marketing', true)),
    ).toEqual(SKIPPED);
    expect(await state(id)).toBe('CANDIDATE');
    expect(
      await deliver(handle.db(), preferenceConsumer(), preferenceEvent(person, 'marketing', false)),
    ).toEqual(APPLIED);
    const status = await w.app.queries.getRecipientStatus(id);
    expect(status).toMatchObject({ state: 'SUPPRESSED', reason_code: 'PREFERENCE_OPTED_OUT' });
  });

  test('a payload without its person is a contract fault: the delivery fails and nothing is written', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    const bad = envelope(CONSUMED_EVENT_TYPES.CONSENT_WITHDRAWN, { consent_type: 'marketing' });
    await expect(deliver(handle.db(), consentConsumer(), bad)).rejects.toThrow(TypeError);
    expect(await state(id)).toBe('CANDIDATE');
  });
  test('D-6: a preference change redelivered is skipped by the marker; with its marker lost it finds nothing pending', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    const event = preferenceEvent(person, 'marketing', false);
    expect(await deliver(handle.db(), preferenceConsumer(), event)).toEqual(APPLIED);
    expect(await deliver(handle.db(), preferenceConsumer(), event)).toEqual({
      outcome: 'duplicate',
    });
    expect(
      await withContext(() =>
        handle.db().transaction((tx) => preferenceConsumer().handle(tx, event)),
      ),
    ).toBe('skipped');
    const events = await readOutboxEvents(handle.db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.growth.campaign_recipient_suppressed',
    ]);
  });

  // the erasure consumers' duplicate and generation handling (review finding 3) ------------------

  const erasureConsumer = (name: string) => consumerNamed(w.worker.erasureConsumers, name);
  const erasureRequested = (userId: string, intentId: string, generation: number) =>
    envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
      intent_id: intentId,
      generation,
      user_id: userId,
      requested_at: '2026-12-01T12:00:00.000Z',
    });
  const decision = (type: 'cleared' | 'vetoed', intentId: string, generation: number) =>
    type === 'cleared'
      ? envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
          intent_id: intentId,
          generation,
          source_domain: 'customer-identity',
          decided_at: '2026-12-01T12:00:00.000Z',
          window_ends_at: '2999-01-01T00:00:00.000Z',
        })
      : envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
          intent_id: intentId,
          generation,
          source_domain: 'customer-identity',
          decided_at: '2026-12-01T12:00:00.000Z',
        });
  const handleOnce = (name: string, event: ReturnType<typeof envelope>) =>
    withContext(() => handle.db().transaction((tx) => erasureConsumer(name).handle(tx, event)));
  const intentOf = (accountIntentId: string) =>
    inTx((tx) => erasureRepository.findIntentByAccountIntent(tx, accountIntentId));
  /** The audit rows of a tombstone across the four erasure consumers' actors, by action. */
  const erasureRows = async (intentId: string) => {
    const rows = [];
    for (const key of Object.values(ERASURE_CONSUMERS)) {
      const audit = await readAuditEvents(handle.db(), {
        actorId: systemActorId(key, SYSTEM_ACTORS),
      });
      rows.push(...audit.filter((a) => a.resource_id === intentId));
    }
    return rows;
  };
  const erasureAudit = async (intentId: string) =>
    (await erasureRows(intentId)).map((a) => a.action).sort();

  test('D-6: ACCOUNT_ERASURE_REQUESTED redelivered is skipped by the marker and, with its marker lost, by the generation; nothing more is suppressed or audited', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const id = await recipientFor(run, person);
    const accountIntent = randomUUID();
    const event = erasureRequested(person, accountIntent, 1);
    const name = ERASURE_CONSUMERS.erasureRequested;
    expect(await deliver(handle.db(), erasureConsumer(name), event)).toEqual(APPLIED);
    expect(await state(id)).toBe('SUPPRESSED');
    expect(await deliver(handle.db(), erasureConsumer(name), event)).toEqual({
      outcome: 'duplicate',
    });
    expect(await handleOnce(name, event)).toBe('skipped');
    const intent = await intentOf(accountIntent);
    expect(intent).toMatchObject({ phase: 'REQUESTED', generation: 1 });
    expect(await erasureAudit(intent?.id ?? '')).toEqual(['growth.erasure.requested']);
    const suppressed = (await readOutboxEvents(handle.db(), { aggregateId: id })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_recipient_suppressed',
    );
    expect(suppressed).toHaveLength(1);
  });

  test('D-6: a veto redelivered is skipped by the marker and, with its marker lost, by the phase', async () => {
    const person = randomUUID();
    const accountIntent = randomUUID();
    await deliver(
      handle.db(),
      erasureConsumer(ERASURE_CONSUMERS.erasureRequested),
      erasureRequested(person, accountIntent, 1),
    );
    const name = ERASURE_CONSUMERS.vetoed;
    const veto = decision('vetoed', accountIntent, 1);
    expect(await deliver(handle.db(), erasureConsumer(name), veto)).toEqual(APPLIED);
    expect(await deliver(handle.db(), erasureConsumer(name), veto)).toEqual({
      outcome: 'duplicate',
    });
    expect(await handleOnce(name, veto)).toBe('skipped');
    const intent = await intentOf(accountIntent);
    expect(intent).toMatchObject({ phase: 'VETOED', generation: 1 });
    expect(await erasureAudit(intent?.id ?? '')).toEqual([
      'growth.erasure.requested',
      'growth.erasure.vetoed',
    ]);
  });

  test('D-7: ACCOUNT_ERASURE_REQUESTED with a higher generation re-opens a VETOED tombstone (REQUESTED, no window, no decision); the older generation is then skipped', async () => {
    const person = randomUUID();
    const accountIntent = randomUUID();
    const requested = ERASURE_CONSUMERS.erasureRequested;
    await deliver(
      handle.db(),
      erasureConsumer(requested),
      erasureRequested(person, accountIntent, 1),
    );
    await deliver(
      handle.db(),
      erasureConsumer(ERASURE_CONSUMERS.vetoed),
      decision('vetoed', accountIntent, 1),
    );
    const vetoed = await intentOf(accountIntent);
    expect(vetoed).toMatchObject({ phase: 'VETOED', generation: 1 });
    expect(vetoed?.decidedAt).not.toBeNull();

    expect(
      await deliver(
        handle.db(),
        erasureConsumer(requested),
        erasureRequested(person, accountIntent, 2),
      ),
    ).toEqual(APPLIED);
    const reopened = await intentOf(accountIntent);
    expect(reopened).toMatchObject({
      id: vetoed?.id,
      phase: 'REQUESTED',
      generation: 2,
      erasableFrom: null,
      decidedAt: null,
    });
    const row = (await erasureRows(vetoed?.id ?? '')).find(
      (a) => a.action === 'growth.erasure.reopened',
    );
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(person);
    // the generation-1 request redelivered without its marker, and a generation-1 clearance, are
    // stale; the generation-2 clearance applies
    expect(await handleOnce(requested, erasureRequested(person, accountIntent, 1))).toBe('skipped');
    expect(
      await deliver(
        handle.db(),
        erasureConsumer(ERASURE_CONSUMERS.cleared),
        decision('cleared', accountIntent, 1),
      ),
    ).toEqual(SKIPPED);
    expect(
      await deliver(
        handle.db(),
        erasureConsumer(ERASURE_CONSUMERS.cleared),
        decision('cleared', accountIntent, 2),
      ),
    ).toEqual(APPLIED);
    expect(await intentOf(accountIntent)).toMatchObject({ phase: 'CLEARED', generation: 2 });
  });

  test('D-6 out of order: a generation-2 request before the generation-1 veto is the retryable GROWTH_ERASURE_OUT_OF_ORDER and writes nothing; retried after the veto it re-opens', async () => {
    const person = randomUUID();
    const accountIntent = randomUUID();
    const requested = ERASURE_CONSUMERS.erasureRequested;
    await deliver(
      handle.db(),
      erasureConsumer(requested),
      erasureRequested(person, accountIntent, 1),
    );
    const before = await intentOf(accountIntent);
    const early = erasureRequested(person, accountIntent, 2);
    const error = await appRejection(deliver(handle.db(), erasureConsumer(requested), early));
    expect(error.code).toBe('GROWTH_ERASURE_OUT_OF_ORDER');
    expect(error.retryable).toBe(true);
    expect(await intentOf(accountIntent)).toEqual(before);
    expect(await erasureAudit(before?.id ?? '')).toEqual(['growth.erasure.requested']);

    await deliver(
      handle.db(),
      erasureConsumer(ERASURE_CONSUMERS.vetoed),
      decision('vetoed', accountIntent, 1),
    );
    // the marker was not kept for the refused delivery: the redelivery applies
    expect(await deliver(handle.db(), erasureConsumer(requested), early)).toEqual(APPLIED);
    expect(await intentOf(accountIntent)).toMatchObject({ phase: 'REQUESTED', generation: 2 });
  });
});
