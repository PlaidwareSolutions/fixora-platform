import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { composeFor, newWorld } from './application.test-support.js';
import type { CommerceConsumedEvent, CommerceEventConsumer } from './consumers.js';

/**
 * FIX-COM-004 Part 1, the consumers of section 10 on a real PostgreSQL (plan D-8 to D-10):
 * a duplicate delivery changes nothing (the runner's marker refuses it first; here the handler is
 * run twice to prove the natural key holds even past the marker's window), a conflicting copy
 * throws for an operator, an open claim holds its work order's payout and its close lifts only
 * that hold, and every hold change is audited under the consumer's registered actor.
 */
describe('FIX-COM-004 Part 1: the Commerce consumers', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  const consumers = (): readonly CommerceEventConsumer[] =>
    composeFor(db(), newWorld(), undefined).consumers;
  const consumer = (name: string): CommerceEventConsumer => {
    const found = consumers().find((c) => c.name === name);
    if (found === undefined) throw new Error(name);
    return found;
  };
  const deliver = (name: string, event: CommerceConsumedEvent) =>
    inTx((tx) => consumer(name).handle(tx, event));

  const envelope = (
    payload: Record<string, unknown>,
    occurredAt = '2026-11-27T15:00:01.000Z',
  ): CommerceConsumedEvent => ({
    event_id: randomUUID(),
    event_type: 'x',
    event_version: 1,
    occurred_at: occurredAt,
    payload,
  });
  const claim = (workOrderId: string, claimId = randomUUID()) => ({
    claim_id: claimId,
    work_order_id: workOrderId,
    service_request_id: randomUUID(),
    incident_id: null,
    status: 'OPEN',
  });
  const holdsOf = (workOrderId: string) =>
    inTx((tx) => consumedFactRepository.openClaimHoldsOf(tx, workOrderId));
  const count = async (sql: string, params: readonly unknown[]): Promise<number> =>
    Number(
      (
        (await inTx(async (tx) => (await tx.query(sql, params as never)).rows))[0] as {
          n: string;
        }
      ).n,
    );

  test('an open claim holds its work order; its close lifts only that hold, never another', async () => {
    const workOrderId = randomUUID();
    const first = claim(workOrderId);
    const second = { ...claim(workOrderId), service_request_id: first.service_request_id };
    const elsewhere = claim(randomUUID());
    expect(await deliver('commerce.claim-opened', envelope(first))).toBe('applied');
    expect(await deliver('commerce.claim-opened', envelope(second))).toBe('applied');
    expect(await deliver('commerce.claim-opened', envelope(elsewhere))).toBe('applied');
    expect((await holdsOf(workOrderId)).map((h) => h.claimId).sort()).toEqual(
      [first.claim_id, second.claim_id].sort(),
    );
    const closed = {
      ...first,
      outcome_code: 'TEST_OUTCOME_A',
      policy_version_id: randomUUID(),
      status: 'CLOSED',
    };
    expect(
      await deliver('commerce.claim-closed', envelope(closed, '2026-11-28T10:00:00.000Z')),
    ).toBe('applied');
    expect((await holdsOf(workOrderId)).map((h) => h.claimId)).toEqual([second.claim_id]);
    expect((await holdsOf(elsewhere.work_order_id)).map((h) => h.claimId)).toEqual([
      elsewhere.claim_id,
    ]);
    const audit = await readAuditEvents(db(), {
      actorId: COMMERCE_SYSTEM_ACTORS['commerce.claim-closed'],
    });
    expect(
      audit.filter((r) => r.resource_id === first.claim_id).map((r) => [r.actor_type, r.action]),
    ).toEqual([['system', 'payout.claim-hold.release']]);
    const placed = await readAuditEvents(db(), {
      actorId: COMMERCE_SYSTEM_ACTORS['commerce.claim-opened'],
    });
    expect(placed.filter((r) => r.resource_id === second.claim_id).map((r) => r.action)).toEqual([
      'payout.claim-hold.place',
    ]);
  });

  test('duplicate deliveries change nothing: no row, no audit row', async () => {
    const workOrderId = randomUUID();
    const opened = claim(workOrderId);
    const event = envelope(opened);
    expect(await deliver('commerce.claim-opened', event)).toBe('applied');
    const audits = async () =>
      (await readAuditEvents(db(), { actorId: COMMERCE_SYSTEM_ACTORS['commerce.claim-opened'] }))
        .length;
    const before = await audits();
    expect(await deliver('commerce.claim-opened', event)).toBe('skipped');
    expect(await deliver('commerce.claim-opened', { ...event, event_id: randomUUID() })).toBe(
      'skipped',
    );
    expect(await audits()).toBe(before);
    expect(
      await count('SELECT count(*) AS n FROM commerce.payout_claim_holds WHERE claim_id = $1', [
        opened.claim_id,
      ]),
    ).toBe(1);
    const close = envelope({
      ...opened,
      status: 'CLOSED',
      outcome_code: 'X',
      policy_version_id: randomUUID(),
    });
    expect(await deliver('commerce.claim-closed', close)).toBe('applied');
    expect(await deliver('commerce.claim-closed', close)).toBe('skipped');
    expect(await holdsOf(workOrderId)).toEqual([]);
  });

  test('a close before its open holds nothing, now or when the open arrives', async () => {
    const workOrderId = randomUUID();
    const opened = claim(workOrderId);
    const closed = {
      ...opened,
      status: 'CLOSED',
      outcome_code: 'X',
      policy_version_id: randomUUID(),
    };
    expect(await deliver('commerce.claim-closed', envelope(closed))).toBe('applied');
    expect(await holdsOf(workOrderId)).toEqual([]);
    expect(await deliver('commerce.claim-opened', envelope(opened))).toBe('applied');
    expect(await holdsOf(workOrderId)).toEqual([]);
    const row = await inTx((tx) => consumedFactRepository.loadClaimHold(tx, opened.claim_id));
    expect(row?.placedAt).toBeInstanceOf(Date);
    expect(row?.releasedAt).toBeInstanceOf(Date);
  });

  test('a conflicting copy (the same claim on another work order) throws for an operator and writes nothing', async () => {
    const opened = claim(randomUUID());
    await deliver('commerce.claim-opened', envelope(opened));
    const moved = { ...opened, work_order_id: randomUUID() };
    await expect(deliver('commerce.claim-opened', envelope(moved))).rejects.toThrow(
      /conflicting copy/,
    );
    expect(await holdsOf(moved.work_order_id)).toEqual([]);
  });

  test('WORK_COMPLETED and CUSTOMER_SIGNED_OFF are recorded once, as Part 2 reads them', async () => {
    const workOrderId = randomUUID();
    const completion = envelope({
      work_order_id: workOrderId,
      service_request_id: randomUUID(),
      assignment_id: randomUUID(),
      technician_id: randomUUID(),
      technician_completion_id: randomUUID(),
      policy_decision_id: null,
      evidence_ids: [],
      completed_at: '2026-11-27T14:00:00.000Z',
    });
    const signoff = envelope({
      customer_signoff_id: randomUUID(),
      work_order_id: workOrderId,
      technician_completion_id: randomUUID(),
      signed_off_by_user_id: randomUUID(),
      recorded_for_homeowner: true,
      signed_off_at: '2026-11-27T16:00:00.000Z',
    });
    expect(await deliver('commerce.work-completed', completion)).toBe('applied');
    expect(await deliver('commerce.work-completed', completion)).toBe('skipped');
    expect(await deliver('commerce.customer-signed-off', signoff)).toBe('applied');
    expect(
      await deliver('commerce.customer-signed-off', { ...signoff, event_id: randomUUID() }),
    ).toBe('skipped');
    const facts = await inTx((tx) => consumedFactRepository.serviceFactsOf(tx, workOrderId));
    expect(facts.map((f) => [f.kind, f.occurredAt.toISOString()])).toEqual([
      ['WORK_COMPLETED', '2026-11-27T14:00:00.000Z'],
      ['CUSTOMER_SIGNED_OFF', '2026-11-27T16:00:00.000Z'],
    ]);
    // the same completion with another instant is a conflicting copy
    const changed = {
      ...completion,
      event_id: randomUUID(),
      payload: { ...completion.payload, completed_at: '2026-11-27T14:30:00.000Z' },
    };
    await expect(deliver('commerce.work-completed', changed)).rejects.toThrow(/conflicting copy/);
  });

  test('the consumers that apply nothing write nothing at all', async () => {
    const counts = () =>
      Promise.all([
        count('SELECT count(*) AS n FROM commerce.payout_claim_holds', []),
        count('SELECT count(*) AS n FROM commerce.work_order_service_facts', []),
        count('SELECT count(*) AS n FROM commerce.payments', []),
      ]);
    const before = await counts();
    for (const name of [
      'commerce.scope-confirmed',
      'commerce.scope-change-approved',
      'commerce.eligibility-block-created',
    ]) {
      expect(await deliver(name, envelope({ work_order_id: randomUUID() }))).toBe('skipped');
    }
    expect(await counts()).toEqual(before);
  });
});
