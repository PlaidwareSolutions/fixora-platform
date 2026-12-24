import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { type PaymentDisputeStage, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
  CommerceOutbox,
  CommerceOutboxEventInput,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * FIX-COM-002 Part 12 (owner decision 2026-12-02, OD-W6-13; plan P12-D1 to P12-D8) on a real
 * PostgreSQL with the scripted provider: a verified dispute webhook is recorded on the payment whose
 * capture it disputes and handed to a staff member; the provider's closing report records the
 * outcome. Nothing is sent to the provider. Test amounts and test references only.
 */
const WEBHOOK_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-webhook'];
const AT = new Date('2026-12-02T09:59:58.000Z');

describe('FIX-COM-002 Part 12: disputes recorded from the provider and handled by staff', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const ofType = (suffix: string): CommerceOutboxEventInput[] =>
    appended.filter((e) => e.event_type === `fixora.commerce.${suffix}`);
  const answer = (status: 'SUCCEEDED', reference: string, amount: Money) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });

  async function authorized(job: Job, reference: string): Promise<string> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const payment = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment;
    fake.scripts.authorize.script(answer('SUCCEEDED', reference, job.price));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return payment.id;
  }

  /** A captured payment whose capture is recorded under `reference`. */
  async function captured(job: Job, reference: string): Promise<string> {
    const paymentId = await authorized(job, reference);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    const before = await app.queries.getPaymentAsStaff(paymentId);
    const asked = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        reason: 'the work is done',
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
      }),
    );
    fake.scripts.capture.script(answer('SUCCEEDED', reference, job.price));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return paymentId;
  }

  async function dispute(
    eventId: string,
    input: {
      readonly reference: string;
      readonly charge: string | null;
      readonly stage: PaymentDisputeStage;
      readonly amount: Money | null;
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
    },
  ) {
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'DISPUTE',
        outcome: input.outcome ?? 'CONFIRMED',
        providerReference: input.reference,
        amount: input.amount,
        occurredAt: AT,
        dispute: { stage: input.stage, disputedReference: input.charge },
      }),
    );
    return inTx(async (tx) =>
      app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      ),
    );
  }

  const itemsOf = (paymentId: string) =>
    rows<{ id: string; kind: string; provider_event_id: string | null; status: string }>(
      'SELECT id, kind, provider_event_id, status FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY detected_at, id',
      [paymentId],
    );
  const eventRow = async (eventId: string) =>
    (
      await rows<{ id: string; payment_id: string | null; disposition: string }>(
        `SELECT e.id, e.payment_id, f.disposition FROM commerce.provider_events e
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
          WHERE e.provider_event_id = $1`,
        [eventId],
      )
    )[0];
  const refs = () => {
    const tag = randomUUID().slice(0, 8);
    return { charge: `pi_${tag}`, reference: `dp_${tag}`, evt: `evt_${tag}` };
  };

  test('the first report opens the dispute: DISPUTED, DISPUTE_OPENED, one item for staff', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const before = appended.length;
    const outcome = await dispute(`${evt}_1`, {
      reference,
      charge,
      stage: 'OPENED',
      amount: job.price,
    });
    expect(outcome).toMatchObject({ kind: 'RECORDED', disposition: 'APPLIED' });
    const staff = await app.queries.getPaymentAsStaff(paymentId);
    expect(staff.state).toBe('DISPUTED');
    expect(staff.disputes).toEqual([
      expect.objectContaining({ status: 'OPENED', outcome: null, resolved_at: null }),
    ]);
    const event = await eventRow(`${evt}_1`);
    expect(event).toMatchObject({ payment_id: paymentId, disposition: 'APPLIED' });
    const items = await itemsOf(paymentId);
    expect(items).toEqual([
      expect.objectContaining({
        kind: 'DISPUTE_OPENED',
        status: 'OPEN',
        provider_event_id: event?.id,
      }),
    ]);
    expect(outcome).toMatchObject({ reconciliationItemId: items[0]?.id });
    const [opened] = ofType('dispute_opened');
    expect(opened).toMatchObject({
      actor_type: 'system',
      actor_id: WEBHOOK_ACTOR,
      aggregate_id: paymentId,
      payload: {
        payment_id: paymentId,
        work_order_id: job.workOrderId,
        dispute_id: staff.disputes[0]?.id,
        payment_state: 'DISPUTED',
      },
    });
    expect(ofType('reconciliation_exception_created')).toHaveLength(1);
    expect(appended.length).toBe(before + 2);
    const audit = (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
      (row) => row.resource_id === paymentId && row.action === 'payment.dispute.open',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after_summary).toMatchObject({
      state: 'DISPUTED',
      dispute_id: staff.disputes[0]?.id,
    });

    // later reports that close nothing are kept with the payment: no event, no item
    for (const stage of ['UPDATED', 'FUNDS_WITHDRAWN'] as const) {
      expect(
        await dispute(`${evt}_${stage}`, { reference, charge, stage, amount: job.price }),
      ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
      expect((await eventRow(`${evt}_${stage}`))?.payment_id).toBe(paymentId);
    }
    expect(appended.length).toBe(before + 2);
    expect(await itemsOf(paymentId)).toHaveLength(1);
  });

  test.each([
    ['CLOSED_WON', 'WON'],
    ['CLOSED_LOST', 'LOST'],
    ['CLOSED_OTHER', 'OTHER'],
  ] as const)(
    'a %s report records the outcome %s; staff close both items',
    async (stage, expected) => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price });
      const outcome = await dispute(`${evt}_2`, { reference, charge, stage, amount: job.price });
      expect(outcome).toMatchObject({ disposition: 'APPLIED' });
      const staff = await app.queries.getPaymentAsStaff(paymentId);
      // no arrow leaves DISPUTED (FIX-COM-003): the outcome is on the dispute
      expect(staff.state).toBe('DISPUTED');
      expect(staff.disputes).toEqual([
        expect.objectContaining({ status: 'RESOLVED', outcome: expected }),
      ]);
      expect(staff.disputes[0]?.resolved_at).not.toBeNull();
      const [resolved] = ofType('dispute_resolved');
      expect(resolved).toMatchObject({
        actor_id: WEBHOOK_ACTOR,
        aggregate_id: paymentId,
        payload: {
          payment_id: paymentId,
          dispute_id: staff.disputes[0]?.id,
          outcome: expected,
          payment_state: 'DISPUTED',
        },
      });
      const items = await itemsOf(paymentId);
      expect(items.map((i) => i.kind).sort()).toEqual(['DISPUTE_CLOSED', 'DISPUTE_OPENED']);
      const audit = (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
        (row) => row.resource_id === paymentId && row.action === 'payment.dispute.resolve',
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]?.after_summary).toMatchObject({ outcome: expected });

      // the same closing again changes nothing
      const count = appended.length;
      expect(
        await dispute(`${evt}_3`, { reference, charge, stage, amount: job.price }),
      ).toMatchObject({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
      expect(appended.length).toBe(count);
      expect(await itemsOf(paymentId)).toHaveLength(2);

      // a staff member handles each case and closes its item with a reason
      for (const item of items) {
        const closed = await inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'handled at the provider; outcome noted',
            expectedVersion: 1,
          }),
        );
        expect(closed).toMatchObject({
          outcome: 'changed',
          data: { reconciliation_item: { id: item.id, status: 'RESOLVED' } },
        });
      }
      expect((await itemsOf(paymentId)).every((i) => i.status === 'RESOLVED')).toBe(true);
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
    },
  );

  test('a closing report that arrives first opens and resolves the dispute in one receipt', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    expect(
      await dispute(evt, { reference, charge, stage: 'CLOSED_LOST', amount: job.price }),
    ).toMatchObject({ disposition: 'APPLIED' });
    const staff = await app.queries.getPaymentAsStaff(paymentId);
    expect(staff.state).toBe('DISPUTED');
    expect(staff.disputes).toEqual([
      expect.objectContaining({ status: 'RESOLVED', outcome: 'LOST' }),
    ]);
    expect(ofType('dispute_opened')).toHaveLength(1);
    expect(ofType('dispute_resolved')).toHaveLength(1);
    expect((await itemsOf(paymentId)).map((i) => i.kind).sort()).toEqual([
      'DISPUTE_CLOSED',
      'DISPUTE_OPENED',
    ]);
  });

  test('what the rules refuse reaches a person and moves nothing', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    // more than was captured
    const over = usd(job.price.amountMinor + 1n);
    expect(
      await dispute(`${evt}_over`, { reference, charge, stage: 'OPENED', amount: over }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    // no amount
    expect(
      await dispute(`${evt}_none`, { reference, charge, stage: 'OPENED', amount: null }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
    expect((await app.queries.getPaymentAsStaff(paymentId)).disputes).toEqual([]);
    expect((await itemsOf(paymentId)).map((i) => i.kind)).toEqual([
      'PROVIDER_FACT_REFUSED',
      'PROVIDER_FACT_REFUSED',
    ]);
    expect(ofType('dispute_opened')).toHaveLength(0);

    // a second dispute on a payment already disputed
    await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price });
    expect(
      await dispute(`${evt}_2`, {
        reference: `${reference}b`,
        charge,
        stage: 'OPENED',
        amount: job.price,
      }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).disputes).toHaveLength(1);
    // another outcome for a dispute already resolved
    await dispute(`${evt}_3`, { reference, charge, stage: 'CLOSED_WON', amount: job.price });
    expect(
      await dispute(`${evt}_4`, { reference, charge, stage: 'CLOSED_LOST', amount: job.price }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).disputes).toEqual([
      expect.objectContaining({ status: 'RESOLVED', outcome: 'WON' }),
    ]);
    expect(ofType('dispute_resolved')).toHaveLength(1);
  });

  test('a dispute whose charge no capture holds, or that names none, stays KEPT', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await authorized(job, charge);
    const before = appended.length;
    // authorized, not captured: no capture holds the reference
    expect(
      await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
    ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
    expect(
      await dispute(`${evt}_2`, { reference, charge: null, stage: 'OPENED', amount: job.price }),
    ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
    expect((await eventRow(`${evt}_1`))?.payment_id).toBeNull();
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('AUTHORIZED');
    expect(await itemsOf(paymentId)).toEqual([]);
    expect(appended.length).toBe(before);
  });

  // ---- FIX-COM-005 Part 2b: the dispute cells of the failure battery ---------------------------
  /** A payment, its disputes, items, audit rows and every event and provider call so far. */
  const picture = async (paymentId: string) => {
    const staff = await app.queries.getPaymentAsStaff(paymentId);
    return {
      state: staff.state,
      version: staff.version,
      disputes: staff.disputes,
      items: await itemsOf(paymentId),
      audit: (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
        (row) => row.resource_id === paymentId,
      ).length,
      events: appended.length,
      providerCalls: Object.values(fake.scripts).reduce((n, script) => n + script.callCount, 0),
    };
  };
  /** Two receipts at once; one that lost the race rolled back and is delivered again. */
  async function together(
    first: () => ReturnType<typeof dispute>,
    second: () => ReturnType<typeof dispute>,
  ) {
    const settled = await Promise.allSettled([first(), second()]);
    expect(settled.some((one) => one.status === 'fulfilled')).toBe(true);
    const outcomes = [];
    for (const [index, one] of settled.entries()) {
      outcomes.push(
        one.status === 'fulfilled' ? one.value : await (index === 0 ? first() : second()),
      );
    }
    return outcomes.map((one) => (one.kind === 'RECORDED' ? one.disposition : one.kind)).sort();
  }

  test('FIX-COM-005 Part 2b: one delivery redelivered, or its changed body under the same event id, is a duplicate', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, charge, amount: job.price };
    await dispute(`${evt}_1`, { ...report, stage: 'OPENED' });
    const opened = await picture(paymentId);
    expect(await dispute(`${evt}_1`, { ...report, stage: 'OPENED' })).toEqual({
      kind: 'DUPLICATE',
    });
    expect(await dispute(`${evt}_1`, { ...report, stage: 'CLOSED_LOST' })).toEqual({
      kind: 'DUPLICATE',
    });
    expect(await picture(paymentId)).toEqual(opened);
    await dispute(`${evt}_2`, { ...report, stage: 'CLOSED_WON' });
    const closed = await picture(paymentId);
    expect(await dispute(`${evt}_2`, { ...report, stage: 'CLOSED_WON' })).toEqual({
      kind: 'DUPLICATE',
    });
    expect(await picture(paymentId)).toEqual(closed);
  });

  test('FIX-COM-005 Part 2b: two reports of one new dispute at once open it once', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, charge, amount: job.price };
    expect(
      await together(
        () => dispute(`${evt}_1`, { ...report, stage: 'OPENED' }),
        () => dispute(`${evt}_2`, { ...report, stage: 'UPDATED' }),
      ),
    ).toEqual(['APPLIED', 'KEPT']);
    const now = await picture(paymentId);
    expect(now).toMatchObject({ state: 'DISPUTED', audit: 1 });
    expect(now.disputes).toHaveLength(1);
    expect(now.items.map((i) => i.kind)).toEqual(['DISPUTE_OPENED']);
    expect(ofType('dispute_opened')).toHaveLength(1);
  });

  test.each([
    ['the same outcome', 'CLOSED_WON', ['ALREADY_APPLIED', 'APPLIED'], ['DISPUTE_CLOSED']],
    [
      'another outcome',
      'CLOSED_LOST',
      ['APPLIED', 'RECONCILIATION'],
      ['DISPUTE_CLOSED', 'PROVIDER_FACT_REFUSED'],
    ],
  ] as const)(
    'FIX-COM-005 Part 2b: two closing reports at once with %s record one outcome',
    async (_name, stage, dispositions, kinds) => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const report = { reference, charge, amount: job.price };
      await dispute(`${evt}_1`, { ...report, stage: 'OPENED' });
      expect(
        await together(
          () => dispute(`${evt}_2`, { ...report, stage: 'CLOSED_WON' }),
          () => dispute(`${evt}_3`, { ...report, stage }),
        ),
      ).toEqual(dispositions);
      const now = await picture(paymentId);
      expect(now.state).toBe('DISPUTED');
      expect(now.disputes).toEqual([expect.objectContaining({ status: 'RESOLVED' })]);
      expect(now.items.map((i) => i.kind).sort()).toEqual([
        kinds[0],
        'DISPUTE_OPENED',
        ...kinds.slice(1),
      ]);
      expect(ofType('dispute_resolved')).toHaveLength(1);
    },
  );

  test('FIX-COM-005 Part 2b: reports that arrive after the closing never reopen the dispute', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, charge, amount: job.price };
    await dispute(`${evt}_closed`, { ...report, stage: 'CLOSED_LOST' });
    const closed = await picture(paymentId);
    for (const stage of ['OPENED', 'UPDATED', 'FUNDS_WITHDRAWN'] as const) {
      expect(await dispute(`${evt}_${stage}`, { ...report, stage })).toMatchObject({
        disposition: 'KEPT',
        reconciliationItemId: null,
      });
    }
    expect(await picture(paymentId)).toEqual(closed);
    expect(closed.disputes).toEqual([
      expect.objectContaining({ status: 'RESOLVED', outcome: 'LOST' }),
    ]);
  });

  test('FIX-COM-005 Part 2b: a report the provider does not confirm opens and closes nothing; a person gets it', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, charge, amount: job.price };
    expect(
      await dispute(`${evt}_1`, { ...report, stage: 'OPENED', outcome: 'DECLINED' }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await picture(paymentId)).toMatchObject({ state: 'CAPTURED', disputes: [], audit: 0 });
    await dispute(`${evt}_2`, { ...report, stage: 'OPENED' });
    expect(
      await dispute(`${evt}_3`, { ...report, stage: 'CLOSED_WON', outcome: 'DECLINED' }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await picture(paymentId)).disputes).toEqual([
      expect.objectContaining({ status: 'OPENED', outcome: null }),
    ]);
    expect(ofType('dispute_resolved')).toEqual([]);
  });

  test('FIX-COM-005 Part 2b: only the command of a person outside the job closes a dispute item, once; the dispute and the provider are untouched', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price });
    const before = await picture(paymentId);
    const itemId = before.items[0]?.id ?? '';
    const close = (
      actor: Parameters<typeof app.commands.resolveReconciliationItem>[1]['actor'],
      reason = 'handled at the provider',
    ) =>
      inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor,
          paymentId,
          reconciliationItemId: itemId,
          reason,
          expectedVersion: 1,
        }),
      );
    const member = randomUUID();
    world.memberships.set(member, [job.payeeOrganizationId]);
    for (const refused of [person(job.payerUserId), person(member)]) {
      expect((await appRejection(close(refused))).code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    }
    expect((await appRejection(close(person(STAFF), ' '))).code).toBe('COMMERCE_REQUEST_INVALID');
    await expect(close({ type: 'system', id: WEBHOOK_ACTOR })).rejects.toThrow(/user/i);
    expect(await picture(paymentId)).toEqual(before);

    const other = randomUUID();
    const settled = await Promise.allSettled([close(person(STAFF)), close(person(other))]);
    expect(settled.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    const after = await picture(paymentId);
    expect(after.items).toEqual([expect.objectContaining({ id: itemId, status: 'RESOLVED' })]);
    // the item is closed; the dispute stays open until the provider reports its outcome
    expect({ ...after, items: [], events: 0 }).toEqual({ ...before, items: [], events: 0 });
    const winner = settled[0].status === 'fulfilled' ? STAFF : other;
    const closes = [
      ...(await readAuditEvents(db(), { actorId: STAFF })),
      ...(await readAuditEvents(db(), { actorId: other })),
    ].filter(
      (row) =>
        row.resource_id === paymentId && row.action === 'payment.reconciliation-item.resolve',
    );
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({ actor_id: winner, reason: 'handled at the provider' });
    expect(closes[0]?.after_summary).toMatchObject({
      state: 'DISPUTED',
      reconciliation_kind: 'DISPUTE_OPENED',
    });
  });
});
