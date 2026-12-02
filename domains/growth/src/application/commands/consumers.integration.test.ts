import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/growth.test-support.js';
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
import { CONTACT_CONSUMERS } from './consumers.js';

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
});
