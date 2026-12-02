import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId, validateEvent } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { useTestDatabase } from '../../infrastructure/repositories/growth.test-support.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  PERMIT,
  REASON,
  type Staff,
  TEST_FRESHNESS,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  contracts,
  deliver,
  envelope,
  job,
  newStaff,
  running,
  staff,
  withContext,
} from './application.test-support.js';
import { SEND_OUTCOME_CONSUMERS } from './consumers.js';

/**
 * FIX-GROW-004 Part B (plan section 13; requirement step 4 and its acceptance; FIX-ENG-007 I-2;
 * specification section 17) on a real PostgreSQL. A recipient leaves `SEND_REQUESTED` only on the
 * one event that settles its send: `DELIVERED` moves it to `SENT`, `REFUSED` and `FAILED` to
 * `FAILED` with the matching reason, each with one audit row under the consumer's own actor and no
 * event. Everything else (an event that names no recipient, an attempt that timed out, an outcome
 * the event cannot carry, an unknown recipient, a second outcome) moves nothing and never fails.
 */
const APPLIED = { outcome: 'applied', result: 'applied' };
const SKIPPED = { outcome: 'applied', result: 'skipped' };
const DELIVERED = CONSUMED_EVENT_TYPES.NOTIFICATION_DELIVERED;
const FAILED = CONSUMED_EVENT_TYPES.NOTIFICATION_FAILED;

describe('FIX-GROW-004 Part B: the send-outcome consumers', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let w: WorkerHarness;
  let people: Staff;
  beforeEach(() => {
    w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(w.scripted);
  });

  const delivered = () =>
    consumerNamed(w.worker.sendOutcomeConsumers, SEND_OUTCOME_CONSUMERS.delivered);
  const failed = () => consumerNamed(w.worker.sendOutcomeConsumers, SEND_OUTCOME_CONSUMERS.failed);
  const actorOf = (name: string) => systemActorId(name, SYSTEM_ACTORS);

  const v2 = (eventType: string, payload: Record<string, unknown>) =>
    envelope(eventType, payload, {
      event_version: 2,
      aggregate_type: 'Notification',
      aggregate_id: payload.notification_id as string,
      actor_type: 'system',
      actor_id: actorOf('engagement.send-notification'),
      metadata: { producer: 'engagement', schema: `${eventType}.v2` },
    });
  /** `NOTIFICATION_DELIVERED` v2; with a recipient it is the settling event of a promotional send. */
  const deliveredEvent = (recipientId: string | null, outcome: unknown = 'DELIVERED') =>
    v2(DELIVERED, {
      notification_id: randomUUID(),
      delivery_attempt_id: randomUUID(),
      channel: 'EMAIL',
      delivered_at: '2026-12-02T12:00:00.000Z',
      message_class: recipientId === null ? 'TRANSACTIONAL' : 'PROMOTIONAL',
      campaign_recipient_id: recipientId,
      campaign_send_outcome: recipientId === null ? null : outcome,
    });
  /** `NOTIFICATION_FAILED` v2, final; with a recipient it is the settling event. */
  const failedEvent = (recipientId: string | null, outcome: unknown = 'FAILED') =>
    v2(FAILED, {
      notification_id: randomUUID(),
      delivery_attempt_id: null,
      channel: 'EMAIL',
      final: true,
      outcome_code: null,
      final_reason: outcome === 'REFUSED' ? 'NOT_ELIGIBLE' : 'RETRY_BUDGET_EXHAUSTED',
      escalate: outcome !== 'REFUSED',
      failed_at: '2026-12-02T12:00:00.000Z',
      message_class: 'PROMOTIONAL',
      campaign_recipient_id: recipientId,
      campaign_send_outcome: recipientId === null ? null : outcome,
    });
  /** A failed attempt the retry rule will take up again (a provider timeout): it settles nothing. */
  const attemptFailedEvent = () =>
    v2(FAILED, {
      notification_id: randomUUID(),
      delivery_attempt_id: randomUUID(),
      channel: 'EMAIL',
      final: false,
      outcome_code: 'FAILED_TRANSIENT',
      final_reason: null,
      escalate: false,
      failed_at: '2026-12-02T12:00:00.000Z',
      message_class: 'PROMOTIONAL',
      campaign_recipient_id: null,
      campaign_send_outcome: null,
    });

  async function candidate(): Promise<{ id: string; person: string }> {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const propertyId = randomUUID();
    w.scripted.reachable(person, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: person,
        propertyId,
      }),
    );
    return { id: recipient.id, person };
  }
  /** A recipient whose send was requested, as `ProcessCampaignRecipients` leaves it. */
  async function requested(): Promise<{ id: string; person: string }> {
    const made = await candidate();
    w.scripted.frequency = PERMIT;
    for (const command of ['evaluateRecipient', 'requestCampaignSend'] as const) {
      await inTx((tx) =>
        w.app.commands[command](tx, {
          actor: job,
          recipientId: made.id,
          operationId: randomUUID(),
        }),
      );
    }
    expect((await status(made.id)).state).toBe('SEND_REQUESTED');
    return made;
  }
  const status = (id: string) => w.app.queries.getRecipientStatus(id);
  const eventsOf = async (id: string) =>
    (await readOutboxEvents(handle.db(), { aggregateId: id })).map((e) => e.event_type);
  const auditOf = async (consumer: string, id: string) =>
    (await readAuditEvents(handle.db(), { actorId: actorOf(consumer) })).filter(
      (row) => row.resource_id === id,
    );

  test('the fixtures are valid registered events, version 2', () => {
    const id = randomUUID();
    for (const event of [
      deliveredEvent(id),
      deliveredEvent(null),
      failedEvent(id, 'REFUSED'),
      failedEvent(id, 'FAILED'),
      attemptFailedEvent(),
    ]) {
      expect(validateEvent(contracts, event)).toMatchObject({ ok: true });
    }
  });

  test('DELIVERED on the settling event moves the recipient to SENT, with one audit row under the consumer’s own actor and no event; a duplicate, a concurrent and a marker-less delivery change nothing', async () => {
    const { id, person } = await requested();
    const before = await eventsOf(id);
    const event = deliveredEvent(id);
    const pair = await Promise.all([
      deliver(handle.db(), delivered(), event),
      deliver(handle.db(), delivered(), event),
    ]);
    expect(pair.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate']);
    expect(pair.find((r) => r.outcome === 'applied')).toMatchObject({ result: 'applied' });
    expect(await status(id)).toMatchObject({ state: 'SENT', reason_code: null });
    expect((await deliver(handle.db(), delivered(), event)).outcome).toBe('duplicate');
    // past the marker's horizon the handler runs again: the state answers
    expect(await inTx((tx) => delivered().handle(tx, event))).toBe('skipped');
    // a second settling event for the same recipient (Engagement sends one; a forged one) is not a move
    expect(await deliver(handle.db(), delivered(), deliveredEvent(id))).toEqual(SKIPPED);
    const audit = await auditOf(SEND_OUTCOME_CONSUMERS.delivered, id);
    expect(audit.map((r) => [r.action, r.before_summary, r.after_summary])).toEqual([
      [
        'growth.recipient.record_sent',
        { state: 'SEND_REQUESTED' },
        expect.objectContaining({ state: 'SENT', reason_code: null, send_outcome: 'DELIVERED' }),
      ],
    ]);
    expect(JSON.stringify(audit)).not.toContain(person);
    // section 9 names no sent event: nothing is published
    expect(await eventsOf(id)).toEqual(before);
  });

  test.each([
    ['REFUSED', 'ENGAGEMENT_REFUSED'],
    ['FAILED', 'ENGAGEMENT_FAILED'],
  ])(
    '%s on the settling event moves the recipient to FAILED with %s; a redelivery and a later DELIVERED change nothing',
    async (outcome, reason) => {
      const { id, person } = await requested();
      const before = await eventsOf(id);
      const event = failedEvent(id, outcome);
      expect(await deliver(handle.db(), failed(), event)).toEqual(APPLIED);
      expect(await status(id)).toMatchObject({ state: 'FAILED', reason_code: reason });
      expect((await deliver(handle.db(), failed(), event)).outcome).toBe('duplicate');
      expect(await inTx((tx) => failed().handle(tx, event))).toBe('skipped');
      // out of order or forged: a delivery after the failure never revives the recipient
      expect(await deliver(handle.db(), delivered(), deliveredEvent(id))).toEqual(SKIPPED);
      expect(await status(id)).toMatchObject({ state: 'FAILED', reason_code: reason });
      const audit = await auditOf(SEND_OUTCOME_CONSUMERS.failed, id);
      expect(audit.map((r) => [r.action, r.after_summary])).toEqual([
        [
          'growth.recipient.record_send_failure',
          expect.objectContaining({ state: 'FAILED', reason_code: reason, send_outcome: outcome }),
        ],
      ]);
      expect(JSON.stringify(audit)).not.toContain(person);
      expect(await eventsOf(id)).toEqual(before);
    },
  );

  test('AC-4: a provider timeout never moves a recipient to SENT: a failed attempt, a transactional delivery, a version 1 event and every answer that is not exactly the event’s own outcome leave it SEND_REQUESTED and write nothing', async () => {
    const { id } = await requested();
    const sent = await requested();
    await deliver(handle.db(), delivered(), deliveredEvent(sent.id));
    const audits = async () =>
      (
        await Promise.all(
          Object.values(SEND_OUTCOME_CONSUMERS).map((name) =>
            readAuditEvents(handle.db(), { actorId: actorOf(name) }),
          ),
        )
      ).flat().length;
    const before = await audits();
    const v1 = (eventType: string, payload: Record<string, unknown>) =>
      envelope(eventType, payload);
    const withFields = (event: ReturnType<typeof envelope>, fields: Record<string, unknown>) => ({
      ...event,
      payload: { ...event.payload, ...fields },
    });
    // The first four are events Engagement really publishes. The rest are not valid against the
    // registered schema and the runner refuses them before any consumer; they are fed to the handler
    // here to prove it does not rely on that (defence in depth, review m-3 and m-4).
    const cases: [string, ReturnType<typeof delivered>, ReturnType<typeof envelope>][] = [
      [
        'a transactional delivery that names a recipient',
        delivered(),
        withFields(deliveredEvent(id), { message_class: 'TRANSACTIONAL' }),
      ],
      [
        'a failed attempt, not final, that names a recipient',
        failed(),
        withFields(failedEvent(id), { final: false }),
      ],
      [
        'a failure with no message class',
        failed(),
        withFields(failedEvent(id), { message_class: undefined }),
      ],
      ['a failed attempt (timeout), not final', failed(), attemptFailedEvent()],
      ['a final failure that names no recipient', failed(), failedEvent(null)],
      ['a transactional delivery', delivered(), deliveredEvent(null)],
      [
        'a version 1 delivery',
        delivered(),
        v1(DELIVERED, {
          notification_id: randomUUID(),
          delivery_attempt_id: randomUUID(),
          channel: 'IN_APP',
          delivered_at: '2026-12-02T12:00:00.000Z',
        }),
      ],
      ['a failure code on the delivered event', delivered(), deliveredEvent(id, 'FAILED')],
      ['a refusal code on the delivered event', delivered(), deliveredEvent(id, 'REFUSED')],
      ['a delivered code on the failed event', failed(), failedEvent(id, 'DELIVERED')],
      ['an unknown code', delivered(), deliveredEvent(id, 'ACCEPTED')],
      ['a lower-case code', delivered(), deliveredEvent(id, 'delivered')],
      ['a null code beside a recipient', delivered(), deliveredEvent(id, null)],
      ['a number', failed(), failedEvent(id, 1)],
      ['an object', delivered(), deliveredEvent(id, { kind: 'ACCEPTED' })],
      ['a recipient Growth does not hold', delivered(), deliveredEvent(randomUUID())],
      ['a recipient Growth does not hold, failed', failed(), failedEvent(randomUUID())],
    ];
    for (const [label, consumer, event] of cases) {
      expect(await deliver(handle.db(), consumer, event), label).toEqual(SKIPPED);
      expect((await status(id)).state, label).toBe('SEND_REQUESTED');
    }
    expect(await audits()).toBe(before);
    // and SENT is final against a failure: there is no SENT -> FAILED (FIX-GROW-003 D-5)
    expect(await deliver(handle.db(), failed(), failedEvent(sent.id))).toEqual(SKIPPED);
    expect((await status(sent.id)).state).toBe('SENT');
  });

  test('an outcome for a recipient whose send was never requested moves nothing, whatever its state', async () => {
    const { id } = await candidate();
    expect(await deliver(handle.db(), delivered(), deliveredEvent(id))).toEqual(SKIPPED);
    expect(await deliver(handle.db(), failed(), failedEvent(id))).toEqual(SKIPPED);
    expect((await status(id)).state).toBe('CANDIDATE');
    w.scripted.frequency = PERMIT;
    await inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: id,
        operationId: randomUUID(),
      }),
    );
    expect(await deliver(handle.db(), delivered(), deliveredEvent(id))).toEqual(SKIPPED);
    expect((await status(id)).state).toBe('ELIGIBLE');
  });

  test('a recipient reference that is not a uuid is a contract fault: the delivery fails and nothing is written', async () => {
    const { id } = await requested();
    const good = deliveredEvent(id);
    const bad = { ...good, payload: { ...good.payload, campaign_recipient_id: 'not-a-uuid' } };
    await expect(deliver(handle.db(), delivered(), bad)).rejects.toThrow(TypeError);
    expect((await status(id)).state).toBe('SEND_REQUESTED');
  });

  test('a delivery and a failure racing for one recipient settle it once; the loser is skipped or loses the compare-and-set, and its redelivery changes nothing', async () => {
    const { id } = await requested();
    const contenders = [
      { consumer: delivered(), event: deliveredEvent(id) },
      { consumer: failed(), event: failedEvent(id) },
    ];
    const results = await Promise.allSettled(
      contenders.map((c) => deliver(handle.db(), c.consumer, c.event)),
    );
    const applied = results.filter(
      (r) => r.status === 'fulfilled' && 'result' in r.value && r.value.result === 'applied',
    );
    expect(applied).toHaveLength(1);
    const state = (await status(id)).state;
    const winner = results.findIndex((r) => applied.includes(r));
    expect(state).toBe(winner === 0 ? 'SENT' : 'FAILED');
    for (const [index, result] of results.entries()) {
      if (applied.includes(result)) continue;
      const loser = contenders[index];
      if (loser === undefined) throw new Error('no contender');
      if (result.status === 'rejected') {
        // the compare-and-set lost: the transaction, marker included, rolled back; the runner retries
        expect((result.reason as { code?: string }).code).toBe('GROWTH_WRITE_CONFLICT');
        expect(await deliver(handle.db(), loser.consumer, loser.event)).toEqual(SKIPPED);
      } else {
        expect(result.value).toEqual(SKIPPED);
        expect((await deliver(handle.db(), loser.consumer, loser.event)).outcome).toBe('duplicate');
      }
    }
    expect((await status(id)).state).toBe(state);
    const rows = [
      ...(await auditOf(SEND_OUTCOME_CONSUMERS.delivered, id)),
      ...(await auditOf(SEND_OUTCOME_CONSUMERS.failed, id)),
    ];
    expect(rows).toHaveLength(1);
  });

  test('G-ENG-007-4: a send that is never settled stays SEND_REQUESTED when its campaign completes, and a late outcome is still recorded', async () => {
    const person = randomUUID();
    const run = await running(w.app, inTx, people);
    const propertyId = randomUUID();
    w.scripted.reachable(person, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: person,
        propertyId,
      }),
    );
    w.scripted.frequency = PERMIT;
    for (const command of ['evaluateRecipient', 'requestCampaignSend'] as const) {
      await inTx((tx) =>
        w.app.commands[command](tx, {
          actor: job,
          recipientId: recipient.id,
          operationId: randomUUID(),
        }),
      );
    }
    const completed = await inTx(async (tx) =>
      w.app.commands.completeCampaign(tx, {
        actor: staff(people.approver),
        campaignId: run.campaignId,
        expectedVersion: (await w.app.queries.getCampaign(run.campaignId)).version,
        reason: REASON,
      }),
    );
    expect(completed.data.state).toBe('COMPLETED');
    expect((await status(recipient.id)).state).toBe('SEND_REQUESTED');
    expect(await deliver(handle.db(), delivered(), deliveredEvent(recipient.id))).toEqual(APPLIED);
    expect((await status(recipient.id)).state).toBe('SENT');
  });
});
