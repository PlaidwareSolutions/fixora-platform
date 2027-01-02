import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { createMemorySink, runWithContext } from '@fixora/platform-observability';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import {
  type PaymentDisputeStage,
  readPaymentWebhook,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedOutcome,
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  PayoutFollowUp,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { payoutReleaseIntentRepository } from '../../infrastructure/repositories/payout-release-repository.js';
import {
  paymentRepository,
  payoutOutcomeReviewRepository,
  payoutRepository,
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/repositories.js';
import { COMMERCE_SYSTEM_ACTORS, RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import { reconcileProviderFactsSweep } from './provider-sweep.js';
import { createTellOfUndecidedPay } from './undecided-pay.js';
import {
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  clockWasAhead,
  keptByOldVersion,
  composeFor,
  followUpOf,
  newWorld,
  person,
  racedDatabase,
  runtimeFor,
  seedJob,
  seenUnpaid,
  settleOpenCaptures,
  seedProfile,
  usd,
  seedPayeeReference,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * FIX-COM-002 Part 12 (owner decision 2026-12-02, OD-W6-13; plan P12-D1 to P12-D8) on a real
 * PostgreSQL with the scripted provider: a verified dispute webhook is recorded on the payment whose
 * capture it disputes and handed to a staff member; the provider's closing report records the
 * outcome. Nothing is sent to the provider. Test amounts and test references only.
 */
const WEBHOOK_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-webhook'];
const AT = new Date('2026-12-02T09:59:58.000Z');
/** An opening dated before the closing, as the provider sends it. */
const BEFORE = new Date(AT.getTime() - 60_000);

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
      readonly reference: string | null;
      readonly charge: string | null;
      readonly stage: PaymentDisputeStage;
      readonly amount: Money | null;
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      /** The provider's own time of the report; `AT` when the test does not care. */
      readonly at?: Date;
    },
    provider: string = fake.providers.provider,
    receipt = true,
    /** Runs while the report is recorded and not committed yet. */
    beforeCommit: () => Promise<void> = () => Promise.resolve(),
  ) {
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'DISPUTE',
        outcome: input.outcome ?? 'CONFIRMED',
        providerReference: input.reference,
        amount: input.amount,
        occurredAt: input.at ?? AT,
        dispute: { stage: input.stage, disputedReference: input.charge },
      }),
    );
    return inTx(async (tx) => {
      // as the API pipeline does, in the same transaction: the sweep restores only a receipted fact
      if (receipt) await recordTestWebhookReceipt(tx, provider, eventId);
      const recorded = await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, provider),
      );
      await beforeCommit();
      return recorded;
    });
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
      const opened = { reference, charge, stage: 'OPENED', amount: job.price } as const;
      await dispute(`${evt}_1`, { ...opened, at: BEFORE });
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
          closeAlert(app, tx, {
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

    // G-COM-005-5: a second dispute on a payment already disputed is recorded, not refused; more
    // than was captured is refused for it too
    await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price });
    expect(
      await dispute(`${evt}_2`, {
        reference: `${reference}b`,
        charge,
        stage: 'OPENED',
        amount: job.price,
      }),
    ).toMatchObject({ disposition: 'APPLIED' });
    expect(
      await dispute(`${evt}_2over`, {
        reference: `${reference}c`,
        charge,
        stage: 'OPENED',
        amount: over,
      }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).disputes).toHaveLength(2);
    // another outcome for a dispute already resolved
    await dispute(`${evt}_3`, { reference, charge, stage: 'CLOSED_WON', amount: job.price });
    expect(
      await dispute(`${evt}_4`, { reference, charge, stage: 'CLOSED_LOST', amount: job.price }),
    ).toMatchObject({ disposition: 'RECONCILIATION' });
    const { disputes } = await app.queries.getPaymentAsStaff(paymentId);
    expect(disputes.map((d) => `${d.status} ${String(d.outcome)}`).sort()).toEqual([
      'OPENED null',
      'RESOLVED WON',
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
  /** What a staff command that lost a race answers: the payment had moved. */
  const LOST_RACE = ['VERSION_CONFLICT', 'COMMERCE_WRITE_CONFLICT'];
  /** G-COM-005-3: two receipts at once; the payment is locked first, so neither may be refused. */
  async function together(
    first: () => ReturnType<typeof dispute>,
    second: () => ReturnType<typeof dispute>,
  ) {
    const outcomes = await Promise.all([first(), second()]);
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
      await dispute(`${evt}_1`, { ...report, stage: 'OPENED', at: BEFORE });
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
        closeAlert(app, tx, {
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
    const refusal = settled.find((one) => one.status === 'rejected');
    expect(refusal?.reason).toMatchObject({ code: 'VERSION_CONFLICT' });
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

  test('G-COM-005-5: two different disputes at once on one payment: both are recorded, each with its own item', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { charge, stage: 'OPENED', amount: job.price } as const;
    expect(
      await together(
        () => dispute(`${evt}_1`, { ...report, reference }),
        () => dispute(`${evt}_2`, { ...report, reference: `${reference}b` }),
      ),
    ).toEqual(['APPLIED', 'APPLIED']);
    const now = await picture(paymentId);
    expect(now).toMatchObject({ state: 'DISPUTED', audit: 2 });
    expect(now.disputes).toHaveLength(2);
    expect(now.items.map((i) => i.kind)).toEqual(['DISPUTE_OPENED', 'DISPUTE_OPENED']);
    expect(ofType('dispute_opened')).toHaveLength(2);
  });

  const askRefund = async (paymentId: string, minor: bigint, userId: string = STAFF) => {
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    const { version } = await app.queries.getPaymentAsStaff(paymentId);
    return inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(userId),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: Number(minor), currency: 'USD' },
        reason: 'test refund',
      }),
    );
  };
  const refund = async (paymentId: string, minor: bigint) => {
    const asked = await askRefund(paymentId, minor);
    fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 8)}`, usd(minor)));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  };

  // no arrow leads from a refunded payment to DISPUTED (OD-COM-003-03): a person gets the report
  test.each([
    ['partly', 'PARTIALLY_REFUNDED'],
    ['fully', 'REFUNDED'],
  ] as const)(
    'FIX-COM-005 Part 2b: a dispute on a %s refunded payment moves nothing and reaches a person',
    async (_name, state) => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      await refund(paymentId, 500n);
      if (state === 'REFUNDED') await refund(paymentId, job.price.amountMinor - 500n);
      const before = await picture(paymentId);
      expect(before.state).toBe(state);
      expect(
        await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
      ).toMatchObject({ disposition: 'RECONCILIATION' });
      const after = await picture(paymentId);
      expect(after).toMatchObject({ state, version: before.version, disputes: [], audit: 0 });
      expect(after.items.map((i) => i.kind)).toEqual(['PROVIDER_FACT_REFUSED']);
      expect(ofType('dispute_opened')).toEqual([]);
    },
  );

  /** Races a report with a staff command; the report is never the one refused (G-COM-005-3). */
  async function raced(report: () => ReturnType<typeof dispute>, command: () => Promise<unknown>) {
    const [reported, commanded] = await Promise.allSettled([report(), command()]);
    if (reported.status === 'rejected') throw reported.reason;
    return {
      outcome: reported.value,
      refusedWith:
        commanded.status === 'rejected'
          ? (await appRejection(Promise.reject(commanded.reason as Error))).code
          : null,
    };
  }

  test('FIX-COM-005 Part 2b: a dispute racing a refund request: the dispute is recorded, and at most the one refund is asked for', async () => {
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const { outcome, refusedWith } = await raced(
        () => dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
        () => askRefund(paymentId, 500n),
      );
      expect(outcome).toMatchObject({ disposition: 'APPLIED' });
      const staff = await app.queries.getPaymentAsStaff(paymentId);
      expect(staff.state).toBe('DISPUTED');
      expect(staff.disputes).toHaveLength(1);
      expect(staff.refunds).toHaveLength(refusedWith === null ? 1 : 0);
      if (refusedWith !== null) {
        // the last one: the payment was read before the report and the reports after it
        expect([
          ...LOST_RACE,
          'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
          'COMMERCE_PRECONDITION_NOT_MET',
        ]).toContain(refusedWith);
      }
      // once disputed, no refund is taken
      expect((await appRejection(askRefund(paymentId, 500n))).code).toBe(
        'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
      );
    }
  });

  /** Hands the captures earlier tests left without a payout to a person, so a run sees only its own. */
  const drainCaptures = (): Promise<void> => inTx(settleOpenCaptures);

  const captureRead = (job: Job, charge: string) =>
    succeed({
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: charge,
      amount: job.price,
      occurredAt: AT,
      processingFee: usd(300n),
    });
  const payoutOf = async (paymentId: string) =>
    (
      await rows<{ id: string; version: number }>(
        'SELECT id, version FROM commerce.payouts WHERE payment_id = $1',
        [paymentId],
      )
    )[0];

  /** The payout of a captured payment, with every condition of OD-W6-07 option A favourable. */
  async function payable(job: Job, paymentId: string, charge: string) {
    const later = new Date(Date.now() + 3_600_000);
    fake.scripts.getPaymentStatus.script(captureRead(job, charge));
    await app.jobs.createCapturePayouts({ now: later });
    world.policies.set('commerce.payout-release', {
      version: 1,
      values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
    });
    world.risk.set(job.payeeOrganizationId, 'CLEAR');
    await inTx(async (tx) => {
      await consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId: randomUUID(),
        workOrderId: job.workOrderId,
        eventId: randomUUID(),
        occurredAt: new Date(world.now.getTime() - 3_600_000),
      });
      await seedPayeeReference(tx, job, fake.providers.provider);
    });
    const payout = await payoutOf(paymentId);
    if (payout === undefined) throw new Error('no payout');
    const evaluated = await inTx((tx) =>
      app.commands.evaluatePayoutEligibility(tx, {
        actor: person(STAFF),
        payoutId: payout.id,
        expectedVersion: payout.version,
      }),
    );
    const release = () =>
      inTx((tx) =>
        app.commands.releasePayout(tx, {
          actor: person(STAFF),
          payoutId: payout.id,
          expectedVersion: evaluated.data.payout.version,
          reason: 'test release',
        }),
      );
    const stateNow = async () =>
      (
        await rows<{ state: string }>('SELECT state FROM commerce.payouts WHERE id = $1', [
          payout.id,
        ])
      )[0]?.state;
    return { evaluated, release, stateNow };
  }

  test('FIX-COM-005 Part 2b: a dispute racing a payout release: the release was asked first, or it is refused', async () => {
    await quietUnmatched();
    await drainCaptures();
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
      expect(evaluated.data.payout.state).toBe('HOLD');
      const { outcome, refusedWith } = await raced(
        () => dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
        release,
      );
      expect(outcome).toMatchObject({ disposition: 'APPLIED' });
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
      if (refusedWith === null) {
        expect(await stateNow()).toBe('RELEASE_PENDING');
      } else {
        expect(refusedWith).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
        expect(await stateNow()).toBe('HOLD');
        expect((await appRejection(release())).details).toMatchObject({
          reasons: expect.arrayContaining(['DISPUTE_RECORDED']) as unknown,
        });
      }
    }
  });

  test('G-COM-005-3: a dispute racing the answer of a refund already asked: neither is lost, and each order ends as its rule says', async () => {
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = await askRefund(paymentId, 500n);
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(500n)));
      const [reported, advanced] = await Promise.all([
        dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
        app.providerCalls.advance(followUpOf(asked)),
      ]);
      const { state } = await app.queries.getPaymentAsStaff(paymentId);
      // the refund first: no arrow leads to DISPUTED; the dispute first: a person gets the refund
      const refundFirst = state === 'PARTIALLY_REFUNDED';
      expect(reported).toMatchObject({ disposition: refundFirst ? 'RECONCILIATION' : 'APPLIED' });
      expect(advanced.kind).toBe(refundFirst ? 'APPLIED' : 'RECONCILIATION');
      // G-COM-002-26: the dispute first, before the send: nothing was sent
      const sent = fake.scripts.refund.callCount;
      const kinds = (await itemsOf(paymentId)).map((i) => i.kind);
      expect(kinds.includes('PROVIDER_CALL_NOT_SENT')).toBe(sent === 0);
      expect(sent).toBeLessThanOrEqual(1);
      if (refundFirst) expect(sent).toBe(1);
      fake.scripts.refund.reset();
    }
  });

  test('G-COM-005-3: a dispute racing the creation of the payout: the dispute is recorded, and the payout is set up and not eligible', async () => {
    await drainCaptures();
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      fake.scripts.getPaymentStatus.script(captureRead(job, charge));
      const [reported] = await Promise.all([
        dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
        app.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) }),
      ]);
      expect(reported).toMatchObject({ disposition: 'APPLIED' });
      const payout = await payoutOf(paymentId);
      const kinds = (await itemsOf(paymentId)).map((i) => i.kind).sort();
      // whichever locks the payment first, the other waits for it: the payout is always set up
      if (payout === undefined) throw new Error('no payout');
      expect(kinds).toEqual(['DISPUTE_OPENED']);
      const evaluated = await inTx((tx) =>
        app.commands.evaluatePayoutEligibility(tx, {
          actor: person(STAFF),
          payoutId: payout.id,
          expectedVersion: payout.version,
        }),
      );
      expect(evaluated.data.eligibility?.reasons).toContain('DISPUTE_RECORDED');
    }
  });

  test('FIX-COM-005 Part 2b: a payout already held is refused its release once a dispute is recorded', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const { release, stateNow } = await payable(job, paymentId, charge);
    expect(await stateNow()).toBe('HOLD');
    await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price });
    const refusal = await appRejection(release());
    expect(refusal.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
    expect(refusal.details).toEqual({ reasons: ['PAYMENT_NOT_CAPTURED', 'DISPUTE_RECORDED'] });
    expect(await stateNow()).toBe('HOLD');
    expect(fake.scripts.createPayout.callCount).toBe(0);
  });

  /**
   * A capture that the provider is working on: it was sent and not yet answered, so no capture holds the charge.
   * `answered` lets the provider answer and applies it. (A report that comes before the call is sent stops the
   * call instead: G-COM-005-24, `kept-holds.integration.test.ts`.)
   */
  async function captureAsked(job: Job, charge: string, hold = charge) {
    const paymentId = await authorized(job, hold);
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
    fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
    const { promise: sent, resolve: arrive } = Promise.withResolvers<undefined>();
    const { promise: replied, resolve: reply } = Promise.withResolvers<undefined>();
    const gateway = Object.freeze({
      ...fake.gateway,
      capture: async (...args: Parameters<typeof fake.gateway.capture>) => {
        arrive(undefined);
        await replied;
        return fake.gateway.capture(...args);
      },
    });
    const providers = registerPaymentProviders({ gateway, payouts: fake.payouts });
    const call = composeFor(db(), world, providers, { outbox }).providerCalls.advance(
      followUpOf(asked),
    );
    await Promise.race([sent, call]);
    const answered = async () => {
      reply(undefined);
      expect(await call).toMatchObject({ kind: 'APPLIED' });
    };
    return { paymentId, answered };
  }
  const sweepAfter = (minutes: number) =>
    app.jobs.reconcileProviderFacts({ now: new Date(world.now.getTime() + minutes * 60_000) });
  const sweptOf = async (eventId: string) =>
    (
      await rows<{ outcome: string; awaiting_code: string | null }>(
        `SELECT s.outcome, s.awaiting_code FROM commerce.provider_event_fact_sweeps s
           JOIN commerce.provider_events e ON e.id = s.provider_event_id
          WHERE e.provider_event_id = $1`,
        [eventId],
      )
    )[0];

  test('G-COM-005-2: a dispute reported before its capture is recorded stops the payout at once, and is joined to its payment by the next run', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    expect(
      await dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
    ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
    await answered();

    // before any run joins it: the payment shows no dispute, and the payout is refused already
    expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
      state: 'CAPTURED',
      disputes: [],
    });
    const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
    expect(evaluated.data.eligibility).toMatchObject({
      eligible: false,
      reasons: ['DISPUTE_RECORDED'],
    });
    await app.jobs.evaluatePayouts();
    expect(await stateNow()).toBe('NOT_ELIGIBLE');

    // the next run, with no margin to wait for, applies it as a live report is applied
    await sweepAfter(0);
    expect(await sweptOf(`${evt}_1`)).toEqual({ outcome: 'APPLIED', awaiting_code: null });
    const staff = await app.queries.getPaymentAsStaff(paymentId);
    expect(staff.state).toBe('DISPUTED');
    expect(staff.disputes).toEqual([expect.objectContaining({ status: 'OPENED', outcome: null })]);
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({
        kind: 'DISPUTE_OPENED',
        status: 'OPEN',
        provider_event_id: (await eventRow(`${evt}_1`))?.id,
      }),
    ]);
    expect(ofType('dispute_opened')).toEqual([
      expect.objectContaining({
        actor_type: 'system',
        actor_id: RECONCILE_PROVIDER_FACTS_ACTOR.id,
        aggregate_id: paymentId,
      }),
    ]);
    expect((await appRejection(release())).code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    expect(await stateNow()).toBe('NOT_ELIGIBLE');
    expect(fake.scripts.createPayout.callCount).toBe(0);

    // a second run, and the same dispute reported again, change nothing
    // (a report another test left behind may get its own item in the same run: it names no payment)
    const published = () =>
      appended.filter((e) => JSON.stringify(e.payload).includes(paymentId)).length;
    const count = published();
    await sweepAfter(30);
    expect(
      await dispute(`${evt}_2`, { reference, charge, stage: 'UPDATED', amount: job.price }),
    ).toMatchObject({ disposition: 'KEPT' });
    expect(published()).toBe(count);
    expect(await itemsOf(paymentId)).toHaveLength(1);
  });

  test('G-COM-005-2: an opening, an update and a closing all reported early end as the closed dispute, whatever order they came in', async () => {
    for (const order of [
      ['OPENED', 'UPDATED', 'CLOSED_LOST'],
      ['CLOSED_LOST', 'UPDATED', 'OPENED'],
    ] as const) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      for (const stage of order) {
        expect(
          await dispute(`${evt}_${stage}`, { reference, charge, stage, amount: job.price }),
        ).toMatchObject({ disposition: 'KEPT' });
      }
      await answered();
      await Promise.all([sweepAfter(0), sweepAfter(0)]);
      const staff = await app.queries.getPaymentAsStaff(paymentId);
      expect(staff.state).toBe('DISPUTED');
      expect(staff.disputes).toEqual([
        expect.objectContaining({ status: 'RESOLVED', outcome: 'LOST' }),
      ]);
      expect((await itemsOf(paymentId)).map((i) => i.kind).sort()).toEqual([
        'DISPUTE_CLOSED',
        'DISPUTE_OPENED',
      ]);
      for (const stage of order) {
        expect((await sweptOf(`${evt}_${stage}`))?.outcome).toMatch(/^(ALREADY_)?APPLIED$/);
      }
    }
  });

  test('G-COM-005-2: while no capture holds the charge the report stays open and is counted; a capture recorded long after still joins it', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    const waiting = async (minutes: number) =>
      (await sweepAfter(minutes)).outcomes.fact_awaiting_unmatched_dispute ?? 0;
    const others = await waiting(11);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    expect(await waiting(5)).toBe(0);
    expect(await waiting(11)).toBe(others + 1);
    expect(await sweptOf(evt)).toBeUndefined();
    await sweepAfter(60 * 24 * 7);
    expect(await sweptOf(evt)).toBeUndefined();
    await answered();
    expect(await waiting(11)).toBe(others);
    expect(await sweptOf(evt)).toMatchObject({ outcome: 'APPLIED' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
  });

  test("G-COM-005-2: a dispute racing its capture's answer is never lost", async () => {
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      const [reported] = await Promise.all([
        dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price }),
        answered(),
      ]);
      expect(reported).toMatchObject({ kind: 'RECORDED' });
      await sweepAfter(0);
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
      expect((await itemsOf(paymentId)).map((i) => i.kind)).toEqual(['DISPUTE_OPENED']);
    }
  });

  /** The payout evaluated again by a person. */
  const evaluatedAgain = async (paymentId: string) => {
    const payout = await payoutOf(paymentId);
    if (payout === undefined) throw new Error('no payout');
    const { data } = await inTx((tx) =>
      app.commands.evaluatePayoutEligibility(tx, {
        actor: person(STAFF),
        payoutId: payout.id,
        expectedVersion: payout.version,
      }),
    );
    return data.eligibility;
  };
  const closeItem = async (paymentId: string) => {
    const [item] = await itemsOf(paymentId);
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId,
        reconciliationItemId: item?.id ?? '',
        reason: 'checked at the provider: no dispute of this charge',
        expectedVersion: 1,
      }),
    );
  };
  /** The payout is refused for the report; a staff member closes its one item, and it is eligible. */
  async function heldUntilClosed(
    job: Job,
    paymentId: string,
    charge: string,
    kind = 'PROVIDER_FACT_REFUSED',
  ) {
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
    expect((await itemsOf(paymentId)).map((i) => i.kind)).toEqual([kind]);
    const { evaluated } = await payable(job, paymentId, charge);
    expect(evaluated.data.eligibility).toMatchObject({
      eligible: false,
      reasons: ['DISPUTE_RECORDED'],
    });
    await closeItem(paymentId);
    expect(await evaluatedAgain(paymentId)).toMatchObject({ eligible: true, reasons: [] });
  }

  test.each([
    ['above the capture', false],
    ['above the capture', true],
    ['with no amount', false],
    ['with no amount', true],
  ] as const)(
    'G-COM-005-2: a report the rules refuse (%s; before the capture: %s) stops the payout until a staff member closes its item',
    async (kind, early) => {
      await drainCaptures();
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      const amount = kind === 'with no amount' ? null : usd(job.price.amountMinor + 1n);
      const report = () => dispute(evt, { reference, charge, stage: 'OPENED', amount });
      if (early) await report();
      await answered();
      if (!early) expect(await report()).toMatchObject({ disposition: 'RECONCILIATION' });
      await sweepAfter(0);
      await heldUntilClosed(job, paymentId, charge);
    },
  );

  test.each([false, true])(
    'G-COM-005-2: a report the provider does not confirm (before the capture: %s) reaches a person and stops nothing',
    async (early) => {
      await quietUnmatched();
      await drainCaptures();
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      const report = () =>
        dispute(evt, { reference, charge, stage: 'OPENED', amount: null, outcome: 'DECLINED' });
      if (early) await report();
      await answered();
      if (!early) await report();
      const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
      expect(evaluated.data.eligibility).toMatchObject({ eligible: true, reasons: [] });
      await sweepAfter(0);
      expect(await itemsOf(paymentId)).toEqual([
        expect.objectContaining({ kind: 'PROVIDER_FACT_REFUSED', status: 'OPEN' }),
      ]);
      await release();
      expect(await stateNow()).toBe('RELEASE_PENDING');
    },
  );

  /** One run of the sweep whose reads of the kept facts fail `failures` times, then work. */
  const failingSweep = (failures: number, error: () => Error, minutes = 0, only?: string) => {
    let left = failures;
    return reconcileProviderFactsSweep(
      {
        ...runtimeFor(db(), world, fake.providers),
        providerEvents: {
          ...providerEventRepository,
          recordFactSweep: (tx, record) => {
            if (
              left > 0 &&
              record.reason === null &&
              (only === undefined || record.providerEventId === only)
            ) {
              left -= 1;
              return Promise.reject(error());
            }
            return providerEventRepository.recordFactSweep(tx, record);
          },
        },
      },
      { now: new Date(world.now.getTime() + minutes * 60_000) },
    );
  };
  const lostConnection = () => new Error('connection terminated');

  test('G-COM-005-2: one failure of the sweep is tried again by the next run, which joins the dispute', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    await answered();
    expect((await failingSweep(1, lostConnection)).outcomes).toMatchObject({
      fact_failed: 1,
      fact_dispute_retried_later: 1,
    });
    // the failed attempt left nothing behind
    expect(await sweptOf(evt)).toBeUndefined();
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
    expect(await itemsOf(paymentId)).toEqual([]);
    await sweepAfter(0);
    expect(await sweptOf(evt)).toEqual({ outcome: 'APPLIED', awaiting_code: null });
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
  });

  test('G-COM-005-2: a sweep that keeps failing hands the dispute to a person on its payment at the fifth attempt', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    await answered();
    // a run every five minutes, two of them at once: only a failure half an hour after the last counts
    const id = (await eventRow(evt))?.id;
    const failing = (minutes: number) => failingSweep(1, lostConnection, minutes, id);
    for (let minutes = 0; minutes < 120; minutes += 5) {
      await failing(minutes);
      if (minutes === 60) {
        await Promise.all([failing(minutes), failing(minutes)]);
      }
      expect(await sweptOf(evt), String(minutes)).toBeUndefined();
      expect(await itemsOf(paymentId)).toEqual([]);
    }
    await failing(120);
    expect(await sweptOf(evt)).toEqual({
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'SWEEP_FAILED',
    });
    const [item] = await itemsOf(paymentId);
    expect(item?.provider_event_id).toBe((await eventRow(evt))?.id);
    // and it is not tried again
    await sweepAfter(150);
    // the dispute may be real: no refund until a person closed the item
    expect((await appRejection(askRefund(paymentId, 500n))).details).toEqual({
      precondition: 'DISPUTE_REPORTED',
    });
    await heldUntilClosed(job, paymentId, charge, 'DISPUTE_NOT_RECORDED');
  });

  test('G-COM-005-2: a clock that was once a year ahead does not stop a failing sweep from telling a person', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    await answered();
    const id = (await eventRow(evt))?.id;
    await failingSweep(1, lostConnection, 365 * 24 * 60, id);
    for (const minutes of [0, 30, 60]) await failingSweep(1, lostConnection, minutes, id);
    expect(await sweptOf(evt)).toBeUndefined();
    await failingSweep(1, lostConnection, 90, id);
    expect(await sweptOf(evt)).toMatchObject({ awaiting_code: 'SWEEP_FAILED' });
    expect((await itemsOf(paymentId)).map((i) => i.kind)).toEqual(['DISPUTE_NOT_RECORDED']);
  });

  test('G-COM-005-7: a dispute that names no charge reaches a person as an item of its own; no payment has it, and no payout is released', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    await dispute(evt, { reference, charge: null, stage: 'OPENED', amount: job.price });
    await sweepAfter(11);
    await sweepAfter(30);
    expect(await unmatchedOf([evt])).toEqual([
      expect.objectContaining({ kind: 'UNMATCHED_DISPUTE', status: 'OPEN', payment_id: null }),
    ]);
    expect(await itemsOf(paymentId)).toEqual([]);
    // option C (docs/implementation/G-COM-004-9-plan.md 4): the payout itself is in order, and it waits
    const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
    expect(evaluated.data.eligibility).toMatchObject({ eligible: true, reasons: [] });
    expect((await appRejection(release())).details).toEqual({
      precondition: 'UNMATCHED_DISPUTE_OPEN',
    });
    expect(await stateNow()).toBe('HOLD');
  });

  test('G-COM-005-2: a dispute whose receipt is gone is never applied: its payment gets an item', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price }, undefined, false);
    await answered();
    await sweepAfter(0);
    expect(await sweptOf(evt)).toEqual({ outcome: 'AWAITING_PERSON', awaiting_code: 'NO_RECEIPT' });
    expect((await appRejection(askRefund(paymentId, 500n))).details).toEqual({
      precondition: 'DISPUTE_REPORTED',
    });
    await heldUntilClosed(job, paymentId, charge, 'DISPUTE_NOT_RECORDED');
  });

  test('G-COM-006-2: a report resent after its marker is gone is a DUPLICATE to Commerce, and its new marker lets the first record be applied', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    const report = { reference, charge, stage: 'OPENED', amount: job.price } as const;
    // no marker is what the retention job leaves
    expect(await dispute(evt, report, undefined, false)).toMatchObject({ disposition: 'KEPT' });
    const first = await eventRow(evt);
    // resent with another amount: Commerce keeps and applies what it recorded first
    expect(await dispute(evt, { ...report, amount: usd(1n) })).toEqual({ kind: 'DUPLICATE' });
    expect(await eventRow(evt)).toEqual(first);
    await answered();
    await sweepAfter(0);
    const { state, disputes } = await app.queries.getPaymentAsStaff(paymentId);
    expect(state).toBe('DISPUTED');
    expect(disputes.map((one) => one.amount)).toEqual([
      { amount_minor: Number(job.price.amountMinor), currency: 'USD' },
    ]);
  });

  test('G-COM-005-2: no refund is taken while a dispute of the charge waits to be joined', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    await answered();
    const refusal = await appRejection(askRefund(paymentId, 500n));
    expect(refusal.code).toBe('COMMERCE_PRECONDITION_NOT_MET');
    expect(refusal.details).toEqual({ precondition: 'DISPUTE_REPORTED' });
    expect((await app.queries.getPaymentAsStaff(paymentId)).refunds).toEqual([]);
    await sweepAfter(0);
    expect((await appRejection(askRefund(paymentId, 500n))).code).toBe(
      'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
    );
  });

  describe('G-COM-002-26: a dispute reported after staff asked for a refund, before it is sent', () => {
    const NOT_SENT = {
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      resolved: true,
    };
    const kindsOf = async (paymentId: string) =>
      (await itemsOf(paymentId)).map((i) => i.kind).sort();
    const notRefundable = async (paymentId: string) => {
      expect((await appRejection(askRefund(paymentId, 500n))).details).toEqual({
        precondition: 'DISPUTE_REPORTED',
      });
    };

    test('the dispute is recorded: the refund is not sent, now or later, and a person is told', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
      expect(await app.providerCalls.advance(asked)).toMatchObject({
        kind: 'RESOLVED',
      });
      expect(fake.scripts.refund.callCount).toBe(0);
      expect(await kindsOf(paymentId)).toEqual(['DISPUTE_OPENED', 'PROVIDER_CALL_NOT_SENT']);
      expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
        state: 'DISPUTED',
        refunds: [{ status: 'REQUESTED' }],
      });
    });

    test('also when the dispute has ended: the payment stays disputed', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      await dispute(evt, { reference, charge, stage: 'CLOSED_LOST', amount: job.price });
      expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
      expect(fake.scripts.refund.callCount).toBe(0);
    });

    const CHECKER = randomUUID();
    const CLOSER = randomUUID();
    /** One person closes every open item that is not of a request still open. */
    async function closeDisputes(paymentId: string, only?: string, userId: string = CLOSER) {
      for (const item of (await app.queries.getPaymentAsStaff(paymentId)).reconciliation_items) {
        if (item.status !== 'OPEN' || item.kind === 'PROVIDER_NOT_APPLIED') continue;
        if (only !== undefined && item.kind !== only) continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(userId),
            paymentId,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'looked at with the provider',
          }),
        );
      }
    }
    type Listed = readonly [string, 'OPEN' | 'WON' | 'LOST' | 'OTHER', bigint];
    /** Another person asks the provider for its list; `null`: it was not read to its end. */
    const listOf = (disputes: readonly Listed[] | null) =>
      succeed(
        disputes === null
          ? { complete: false as const }
          : {
              complete: true as const,
              disputes: disputes.map(([providerReference, standing, minor]) => ({
                providerReference,
                standing,
                amount: usd(minor),
              })),
            },
      );
    const askCheck = async (paymentId: string, userId: string = CHECKER) => {
      const { version } = await app.queries.getPaymentAsStaff(paymentId);
      const { checkFollowUp } = await inTx((tx) =>
        app.commands.checkPaymentDisputes(tx, {
          actor: person(userId),
          paymentId,
          expectedVersion: version,
          reason: 'the report was refused',
        }),
      );
      return checkFollowUp;
    };
    async function checkList(
      paymentId: string,
      disputes: readonly Listed[] | null,
      userId: string = CHECKER,
    ) {
      fake.scripts.listDisputes.script(listOf(disputes));
      return app.disputeChecks.run(await askCheck(paymentId, userId));
    }
    /** Two checks that overlap: `first` starts first, and is saved before or after the empty list of the other. */
    async function overlapping(paymentId: string, first: readonly Listed[], savedFirst: boolean) {
      const slowCheck = (disputes: readonly Listed[]) => {
        const slow = createScriptedPaymentProvider({ provider: fake.providers.provider });
        slow.scripts.listDisputes.script(listOf(disputes));
        let answer_: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (answer_ = resolve));
        let reads: () => void = () => undefined;
        const reading = new Promise<void>((resolve) => (reads = resolve));
        const gateway = Object.freeze({
          ...slow.gateway,
          listDisputes: async (...args: Parameters<typeof slow.gateway.listDisputes>) => {
            reads();
            await held;
            return slow.gateway.listDisputes(...args);
          },
        });
        const providers = registerPaymentProviders({ gateway, payouts: slow.payouts });
        const { disputeChecks } = composeFor(db(), world, providers, { outbox });
        return {
          reading,
          answer: () => {
            answer_();
          },
          run: disputeChecks.run,
        };
      };
      const checks = [];
      for (const list of [first, []]) {
        const one = slowCheck(list);
        const ended = one.run(await askCheck(paymentId));
        await one.reading;
        checks.push({ answer: one.answer, ended });
      }
      for (const one of savedFirst ? checks : [...checks].reverse()) {
        one.answer();
        await one.ended;
      }
    }
    /** Why each refund of the payment was closed instead of sent, as the audit keeps it. */
    const whyNotSent = async (paymentId: string) =>
      (
        await readAuditEvents(db(), {
          actorId: COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'],
        })
      )
        .filter((row) => row.resource_id === paymentId && row.action === 'payment.refund.not-sent')
        .map((row) => (row.after_summary as { reason_code: string }).reason_code);
    const waitsForCheck = async (paymentId: string) => {
      for (const userId of [STAFF, CLOSER, CHECKER]) {
        expect((await appRejection(askRefund(paymentId, 500n, userId))).details).toEqual({
          precondition: 'DISPUTE_REPORTED',
        });
      }
      expect((await app.queries.getPaymentAsStaff(paymentId)).dispute_return).toMatchObject({
        undecided: true,
      });
    };
    const needsThird = async (paymentId: string) => {
      for (const userId of [CLOSER, CHECKER]) {
        expect((await appRejection(askRefund(paymentId, 1n, userId))).details).toEqual({
          precondition: 'SECOND_PERSON_NEEDED',
        });
      }
    };

    test('the rules refuse the report (it names no amount): not sent until a check at the provider shows no dispute, then asked for again by a third person', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
      expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
      expect(fake.scripts.refund.callCount).toBe(0);
      await notRefundable(paymentId);

      // the check alone frees nothing while an item is open, and closing it alone does not either
      expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
      await notRefundable(paymentId);
      await closeDisputes(paymentId);
      await needsThird(paymentId);
      await refund(paymentId, job.price.amountMinor - 1n);
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('a partly refunded payment, which can never read DISPUTED: the next refund is not sent', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      await refund(paymentId, 500n);
      const asked = followUpOf(await askRefund(paymentId, 600n));
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('PARTIALLY_REFUNDED');
      expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
      expect(fake.scripts.refund.callCount).toBe(1);
      await notRefundable(paymentId);
    });

    describe('G-COM-005-34: the dispute of a partly refunded payment', () => {
      /** 500 of the charge were given back, then a dispute was reported to its end, and its items were closed. */
      async function closedReports(stage: PaymentDisputeStage = 'CLOSED_LOST', disputed?: bigint) {
        const job = seedJob(world);
        const amount = disputed === undefined ? job.price : usd(disputed);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        await refund(paymentId, 500n);
        await dispute(evt, { reference, charge, stage: 'OPENED', amount });
        await dispute(`${evt}_end`, { reference, charge, stage, amount });
        await closeDisputes(paymentId);
        await waitsForCheck(paymentId);
        return { job, paymentId, charge, reference, evt, rest: job.price.amountMinor - 500n };
      }

      test('the bank gave the rest back: closing the items frees nothing, and nothing more can be refunded', async () => {
        const { paymentId, reference, rest } = await closedReports();
        expect(await checkList(paymentId, [[reference, 'LOST', rest]])).toBe('LOST');
        await needsThird(paymentId);
        expect((await appRejection(askRefund(paymentId, 1n))).details).toMatchObject({
          rule: 'REFUND_EXCEEDS_REFUNDABLE',
        });
        expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
          state: 'PARTIALLY_REFUNDED',
          recorded_charge: false,
          dispute_return: { undecided: false, amount: { amount_minor: Number(rest) } },
        });
        expect(fake.scripts.refund.callCount).toBe(1);
      });

      test('the bank gave a part back: exactly what is left can be refunded, and not a cent more', async () => {
        const { paymentId, reference, rest } = await closedReports();
        await checkList(paymentId, [[reference, 'LOST', 700n]]);
        expect((await appRejection(askRefund(paymentId, rest - 699n))).details).toMatchObject({
          rule: 'REFUND_EXCEEDS_REFUNDABLE',
        });
        await refund(paymentId, rest - 700n);
      });

      test.each([
        ['the provider shows it won', 'WON'],
        ['the provider shows that an inquiry ended', 'OTHER'],
        ['the provider shows no dispute at all', null],
      ] as const)(
        '%s: the whole rest can be refunded by a third person',
        async (_name, standing) => {
          const { paymentId, reference, rest } = await closedReports(
            standing === null ? 'OPENED' : 'CLOSED_WON',
          );
          await checkList(paymentId, standing === null ? [] : [[reference, standing, rest]]);
          await needsThird(paymentId);
          await refund(paymentId, rest);
          expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('REFUNDED');
        },
      );

      test('a check that does not say how it ended frees nothing', async () => {
        const { paymentId, reference, rest } = await closedReports();
        for (const [list, finding] of [
          [[[reference, 'OPEN', rest]], 'OPEN'],
          [null, 'NOT_READ'],
          [[['dp_other', 'WON', rest]], 'UNKNOWN_DISPUTE'],
        ] as const) {
          expect(await checkList(paymentId, list)).toBe(finding);
          await waitsForCheck(paymentId);
        }
      });

      test.each(['CLOSED_LOST', 'FUNDS_WITHDRAWN'] as const)(
        'a report said %s: a list without any dispute does not take that back',
        async (stage) => {
          const { paymentId } = await closedReports(stage);
          expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
          await waitsForCheck(paymentId);
          // nor does asking the same again
          expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
          await waitsForCheck(paymentId);
          expect(fake.scripts.refund.callCount).toBe(1);
        },
      );

      test.each([
        ['the check just before it', []],
        ['an older check, with a win listed since', [[null, 'WON']]],
        ['an older check, with a list that could not be read since', [null]],
      ] as const)(
        'a loss that %s listed is not taken back by a list without any dispute',
        async (_name, between) => {
          const { paymentId, reference, rest } = await closedReports('OPENED');
          expect(await checkList(paymentId, [[reference, 'LOST', rest]])).toBe('LOST');
          for (const list of between) {
            await checkList(paymentId, list === null ? null : [[reference, 'WON', rest]]);
          }
          expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
          await waitsForCheck(paymentId);
          expect(fake.scripts.refund.callCount).toBe(1);
        },
      );

      test.each([true, false])(
        'a loss and an empty list from two checks that overlap: nothing is settled (the loss saved first: %s)',
        async (savedFirst) => {
          const { paymentId, reference, rest } = await closedReports('OPENED');
          await overlapping(paymentId, [[reference, 'LOST', rest]], savedFirst);
          await waitsForCheck(paymentId);
          expect(fake.scripts.refund.callCount).toBe(1);
        },
      );

      test('a loss listed beside a dispute that is open or unknown is not taken back either', async () => {
        for (const other of [
          ['', 'OPEN'],
          ['_unknown', 'WON'],
        ] as const) {
          const { paymentId, reference, rest } = await closedReports('OPENED');
          await checkList(paymentId, [
            [`${reference}${other[0]}`, other[1], rest],
            [`${reference}_lost`, 'LOST', rest],
          ]);
          await checkList(paymentId, []);
          await waitsForCheck(paymentId);
        }
      });

      describe('(b) the provider never shows a dispute that was reported: what is in no dispute can be refunded', () => {
        const leftAside = async (paymentId: string) =>
          (await app.queries.getPaymentAsStaff(paymentId)).dispute_left_aside;

        test('the reported amount stays aside, a third person asks for the rest, and not a cent more', async () => {
          const { paymentId, rest } = await closedReports('CLOSED_LOST', 700n);
          expect(await leftAside(paymentId)).toBeNull();
          expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
          expect(await leftAside(paymentId)).toEqual({ amount_minor: 700, currency: 'USD' });
          await needsThird(paymentId);
          expect((await appRejection(askRefund(paymentId, rest - 699n))).details).toMatchObject({
            rule: 'REFUND_EXCEEDS_REFUNDABLE',
          });
          await refund(paymentId, rest - 700n);
          // what the bank gave back is still not known, so what was left aside waits
          expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
            state: 'PARTIALLY_REFUNDED',
            dispute_return: { undecided: true, amount: { amount_minor: 0 } },
            dispute_left_aside: null,
          });
          await waitsForCheck(paymentId);
        });

        test('a refund that gave back more than was asked for counts with what it gave back: nothing is left to refund', async () => {
          const { paymentId, rest } = await closedReports('CLOSED_LOST', 700n);
          await checkList(paymentId, []);
          const asked = followUpOf(await askRefund(paymentId, 300n));
          const given = {
            status: 'SUCCEEDED' as const,
            providerReference: 're_all',
            amount: usd(rest),
          };
          fake.scripts.refund.script(succeed({ ...given, occurredAt: AT }));
          await app.providerCalls.advance(asked);
          fake.scripts.getPaymentStatus.script(
            succeed({ found: true, subject: 'REFUND', ...given, occurredAt: AT }),
          );
          fake.scripts.listRefunds.script(succeed({ complete: true, refunds: [given] }));
          const settle = async (userId: string, action: 'READ' | 'CONFIRM') => {
            const { version, intents } = await app.queries.getPaymentAsStaff(paymentId);
            return inTx((tx) =>
              app.commands.reconcilePayment(tx, {
                actor: person(userId),
                paymentId,
                operationId: asked.operationId,
                action,
                reason: 'the provider shows another amount',
                expectedVersion: version,
                providerReadId: intents.find((i) => i.operation_id === asked.operationId)
                  ?.provider_read?.id,
              }),
            );
          };
          await app.providerCalls.advance(followUpOf(await settle(STAFF, 'READ')), {
            resolverUserId: STAFF,
          });
          await settle(OTHER_STAFF, 'CONFIRM');
          expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
            state: 'REFUNDED',
            dispute_return: { undecided: true },
            dispute_left_aside: null,
          });
        });

        test('the highest amount that was reported of each dispute counts, all of them together', async () => {
          const { paymentId, charge, reference, evt, rest } = await closedReports('OPENED', 700n);
          for (const [id, of, minor] of [
            ['raised', reference, 900n],
            ['second', `${reference}_2`, 50n],
          ] as const) {
            await dispute(`${evt}_${id}`, {
              reference: of,
              charge,
              stage: 'UPDATED',
              amount: usd(minor),
            });
          }
          await closeDisputes(paymentId);
          // one of the two is shown, the other is not
          await checkList(paymentId, [[`${reference}_2`, 'WON', 50n]]);
          expect((await leftAside(paymentId))?.amount_minor).toBe(950);
          await refund(paymentId, rest - 950n);
        });

        test('a list that lacked one of two is not taken back by a list without any: the amounts stay aside', async () => {
          const { paymentId, charge, reference, evt } = await closedReports('OPENED', 700n);
          const second = `${reference}_2`;
          await dispute(`${evt}_2`, {
            reference: second,
            charge,
            stage: 'OPENED',
            amount: usd(50n),
          });
          await closeDisputes(paymentId);
          await checkList(paymentId, [[second, 'WON', 50n]]);
          await checkList(paymentId, []);
          expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
            dispute_return: { undecided: true },
            dispute_left_aside: { amount_minor: 750 },
          });
        });

        test('a report between the question and the send: nothing leaves', async () => {
          const { paymentId, charge, reference, evt } = await closedReports('CLOSED_LOST', 700n);
          await checkList(paymentId, []);
          const asked = followUpOf(await askRefund(paymentId, 600n));
          await dispute(`${evt}_late`, {
            reference,
            charge,
            stage: 'CLOSED_LOST',
            amount: usd(700n),
          });
          expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
          await closeDisputes(paymentId);
          await waitsForCheck(paymentId);
          expect(fake.scripts.refund.callCount).toBe(1);
        });

        test('a newer check that was not read to its end: nothing is refunded until the next one', async () => {
          const { paymentId, rest } = await closedReports('CLOSED_LOST', 700n);
          await checkList(paymentId, []);
          expect(await checkList(paymentId, null)).toBe('NOT_READ');
          expect(await leftAside(paymentId)).toBeNull();
          await waitsForCheck(paymentId);
          await checkList(paymentId, []);
          await refund(paymentId, rest - 700n);
        });

        test('the provider refuses the refund: a person has it, and it is not sent again by itself', async () => {
          const { paymentId, rest } = await closedReports('CLOSED_LOST', 700n);
          await checkList(paymentId, []);
          const asked = followUpOf(await askRefund(paymentId, rest - 700n));
          fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
          await app.providerCalls.advance(asked);
          expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'RESOLVED' });
          await sweepAfter(120);
          expect(fake.scripts.refund.callCount).toBe(2);
          const open = (await itemsOf(paymentId)).filter((item) => item.status === 'OPEN');
          expect(open.map((item) => item.kind)).toEqual(['PROVIDER_NOT_APPLIED']);
          // no further refund is asked for before somebody looked at this one at the provider
          expect((await appRejection(askRefund(paymentId, 1n))).details).toEqual({
            precondition: 'EARLIER_REFUND_NOT_CHECKED',
          });
        });

        test('an open item about a dispute holds everything back', async () => {
          const { paymentId, charge, reference, evt } = await closedReports('CLOSED_LOST', 700n);
          await dispute(`${evt}_again`, { reference, charge, stage: 'UPDATED', amount: usd(700n) });
          await checkList(paymentId, []);
          expect(await leftAside(paymentId)).toBeNull();
          await waitsForCheck(paymentId);
        });

        // one test for each case: together they come near the time that one test may take
        test.each([
          { name: 'the lost one open again', seen: [['', 'OPEN', 700n]] },
          { name: 'the lost one alone', seen: [['', 'LOST', 700n]] },
          {
            name: 'the lost one won, and one that nobody reported',
            seen: [
              ['', 'WON', 700n],
              ['_unknown', 'WON', 1n],
            ],
          },
          { name: 'the open one lost, for more', seen: [['_2', 'LOST', 51n]] },
        ] as const)(
          'a check that ever showed more than the reports tell of ($name): nothing is refunded',
          async ({ seen }) => {
            const { paymentId, charge, reference, evt } = await closedReports('CLOSED_LOST', 700n);
            await dispute(`${evt}_2`, {
              reference: `${reference}_2`,
              charge,
              stage: 'OPENED',
              amount: usd(50n),
            });
            await closeDisputes(paymentId);
            const twice = seen[0][0] === '' && seen.length === 1;
            await checkList(paymentId, [
              ...seen.map(
                ([id, standing, minor]) => [`${reference}${id}`, standing, minor] as const,
              ),
              ...(twice ? [[`${reference}_2`, 'WON', 50n] as const] : []),
            ]);
            await checkList(paymentId, []);
            expect(await leftAside(paymentId)).toBeNull();
            await waitsForCheck(paymentId);
          },
        );
      });

      test.each(['asked the provider about the dispute', 'closed the item about it'] as const)(
        'whoever asked for a refund that was never tried then %s: it is not sent, and another person asks for it',
        async (did) => {
          const { job, paymentId, charge, reference, evt, rest } =
            await closedReports('CLOSED_WON');
          const won = [[reference, 'WON', rest]] as const;
          await checkList(paymentId, won);
          const asked = followUpOf(await askRefund(paymentId, 600n));
          if (did === 'closed the item about it') {
            await dispute(`${evt}_again`, {
              reference,
              charge,
              stage: 'CLOSED_WON',
              amount: job.price,
            });
            await closeDisputes(paymentId, undefined, STAFF);
            await checkList(paymentId, won);
          } else await checkList(paymentId, won, STAFF);
          expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
          expect(fake.scripts.refund.callCount).toBe(1);
          // the refund could leave: the record says that the person was the reason
          expect(await whyNotSent(paymentId)).toEqual(['SAME_PERSON']);
          expect((await appRejection(askRefund(paymentId, 600n))).details).toEqual({
            precondition: 'SECOND_PERSON_NEEDED',
          });
          await askRefund(paymentId, 600n, OTHER_STAFF);
        },
      );

      test('any report after the check: nobody knows again', async () => {
        const { job, paymentId, charge, reference, evt } = await closedReports('OPENED');
        await checkList(paymentId, []);
        const asked = followUpOf(await askRefund(paymentId, 600n));
        await dispute(`${evt}_late`, {
          reference,
          charge,
          stage: 'CLOSED_LOST',
          amount: job.price,
        });
        expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
        expect(await whyNotSent(paymentId)).toEqual(['DISPUTE']);
        await closeDisputes(paymentId);
        await waitsForCheck(paymentId);
        expect(fake.scripts.refund.callCount).toBe(1);
      });

      test('a refund that was not sent: the payer is promised nothing while a dispute leaves open what is owed', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        const asked = followUpOf(await askRefund(paymentId, 500n));
        const told = async () => {
          const { refunds, dispute_return } = await app.queries.getPayment(
            { kind: 'payer', userId: job.payerUserId },
            paymentId,
          );
          // one refund by itself reads the same as in the list
          for (const refund of refunds) {
            const viewer = { kind: 'payer' as const, userId: job.payerUserId };
            expect(await app.queries.getRefund(viewer, paymentId, refund.id)).toEqual(refund);
          }
          return { notPaid: refunds.map((r) => r.not_paid), dispute_return };
        };
        await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
        expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
        expect(await told()).toEqual({ notPaid: ['CLOSED'], dispute_return: null });
        // the bank gave a part back; an empty list after it settles nothing; the provider shows it as won
        for (const [list, answer_] of [
          [[[reference, 'LOST', 700n]], 'CLOSED'],
          [[], 'CLOSED'],
          [[[reference, 'WON', 700n]], 'OWED'],
        ] as const) {
          await checkList(paymentId, list);
          for (const item of await itemsOf(paymentId)) {
            if (item.status === 'OPEN' && item.kind === 'PROVIDER_FACT_REFUSED') {
              await inTx((tx) =>
                closeAlert(app, tx, {
                  actor: person(CLOSER),
                  paymentId,
                  reconciliationItemId: item.id,
                  expectedVersion: 1,
                  reason: 'looked at with the provider',
                }),
              );
            }
          }
          expect((await told()).notPaid).toEqual([answer_]);
        }
      });

      test('a refund that was not sent, and the provider shows no dispute at all: it is still owed', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        const asked = followUpOf(await askRefund(paymentId, 500n));
        await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
        expect(await app.providerCalls.advance(asked)).toMatchObject(NOT_SENT);
        await checkList(paymentId, []);
        // the item of the refund that was not sent stays open: closing it would say that it is not owed
        await closeDisputes(paymentId, 'PROVIDER_FACT_REFUSED');
        const { refunds } = await app.queries.getPayment(
          { kind: 'payer', userId: job.payerUserId },
          paymentId,
        );
        expect(refunds.map((r) => r.not_paid)).toEqual(['OWED']);
      });

      describe('FIX-COM-005 box 4: the pay waits only because a rule is missing', () => {
        const workDone = (job: Job) =>
          inTx((tx) =>
            consumedFactRepository.recordServiceFact(tx, {
              kind: 'WORK_COMPLETED',
              subjectId: randomUUID(),
              workOrderId: job.workOrderId,
              eventId: randomUUID(),
              occurredAt: new Date(world.now.getTime() - 3_600_000),
            }),
          );
        /** A charge whose payout is set up and waits; nobody said yet that the work is completed. */
        async function charged() {
          await drainCaptures();
          const job = seedJob(world);
          const { charge, reference, evt } = refs();
          const paymentId = await captured(job, charge);
          fake.scripts.getPaymentStatus.script(captureRead(job, charge));
          await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) });
          expect(await payoutOf(paymentId)).toBeDefined();
          const report = (stage: PaymentDisputeStage, minutes = 0) =>
            dispute(`${evt}_${stage}`, {
              reference,
              charge,
              stage,
              amount: job.price,
              at: new Date(AT.getTime() + minutes * 60_000),
            });
          return { job, charge, reference, paymentId, report };
        }
        /** What the regular check leaves open about the pay of this payment, after two runs. */
        async function told(paymentId: string) {
          for (let run = 0; run < 2; run += 1) {
            const { outcomes, interrupted } = await app.jobs.tellOfUndecidedPay({ batch: 1 });
            expect(outcomes.undecided_pay_failed).toBeUndefined();
            expect(interrupted).toBe(false);
          }
          return rows<{ id: string; kind: string; payout_id: string | null; status: string }>(
            `SELECT id, kind, payout_id, status FROM commerce.reconciliation_items
              WHERE payment_id = $1 AND kind LIKE 'PAY_WAITS_%' ORDER BY detected_at, id`,
            [paymentId],
          );
        }
        const kindsTold = async (paymentId: string) =>
          (await told(paymentId)).map((i) => `${i.kind}:${i.status}`);
        const closeTold = async (paymentId: string) => {
          const open = (await told(paymentId)).find((i) => i.status === 'OPEN');
          return inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(CLOSER),
              paymentId,
              reconciliationItemId: open?.id ?? '',
              expectedVersion: 1,
              reason: 'looked at with the commerce lead',
            }),
          );
        };
        const stays = async (paymentId: string) => {
          expect((await appRejection(closeTold(paymentId))).details).toEqual({
            reason: 'PAY_UNDECIDED',
          });
        };

        test('a refund was paid before the company was: one item that names the payout and stays; it moves nothing', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          expect(await told(paymentId)).toEqual([]);
          await refund(paymentId, 500n);
          const before = await app.queries.getPaymentAsStaff(paymentId);
          const payout = await payoutOf(paymentId);
          expect(await told(paymentId)).toEqual([
            {
              id: expect.any(String) as unknown,
              kind: 'PAY_WAITS_REFUND_PAID',
              payout_id: payout?.id,
              status: 'OPEN',
            },
          ]);
          await stays(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          expect(await payoutOf(paymentId)).toEqual(payout);
          expect(await app.queries.getPaymentAsStaff(paymentId)).toEqual({
            ...before,
            reconciliation_items: expect.any(Array) as unknown,
          });
          // the whole charge given back answers the question no more than a part of it
          await refund(paymentId, job.price.amountMinor - 500n);
          expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('REFUNDED');
          await stays(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
        });

        test('nobody said that the work is completed: another question, so no item before the completion is on record', async () => {
          const { job, paymentId } = await charged();
          await refund(paymentId, 500n);
          expect(await told(paymentId)).toEqual([]);
          await workDone(job);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
        });

        test('a refund that was only asked for, or declined, is none that was paid; the item stops no second try of one', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          const retry = await declinedRefund(paymentId);
          expect(await told(paymentId)).toEqual([]);
          await inTx((tx) => seenUnpaid(tx, paymentId));
          fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID()}`, usd(500n)));
          expect(await app.providerCalls.advance(followUpOf(await retry()))).toMatchObject({
            kind: 'APPLIED',
          });
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          const second = await declinedRefund(paymentId);
          await inTx((tx) => seenUnpaid(tx, paymentId));
          fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID()}`, usd(500n)));
          expect(await app.providerCalls.advance(followUpOf(await second()))).toMatchObject({
            kind: 'APPLIED',
          });
        });

        /** The money of a declined refund, given back another way: what the first person records, then the second. */
        async function givenBackOutside(paymentId: string) {
          await declinedRefund(paymentId);
          await inTx((tx) => seenUnpaid(tx, paymentId));
          const seen = async () => {
            const { version, refunds } = await app.queries.getPaymentAsStaff(paymentId);
            return { version, refund: refunds.at(-1) };
          };
          const by = async (staff: string) => ({
            actor: person(staff),
            paymentId,
            refundId: (await seen()).refund?.id,
            expectedVersion: (await seen()).version,
            reason: 'the card could not take it',
          });
          const asked = await by(STAFF);
          await inTx((tx) =>
            app.commands.proposeRefundOutside(tx, {
              ...asked,
              amount: { amount_minor: 500, currency: 'USD' },
              givenBackOn: world.now.toISOString().slice(0, 10),
              reference: 'TEST-REF 17',
            }),
          );
          return async () => {
            const confirmed = await by(OTHER_STAFF);
            const recordId = (await seen()).refund?.outside_records?.at(-1)?.id;
            await inTx((tx) => app.commands.confirmRefundOutside(tx, { ...confirmed, recordId }));
          };
        }

        test('money of a declined refund that was given back another way is told once two people recorded it', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          const confirm = await givenBackOutside(paymentId);
          // one person's word counts for nothing
          expect(await told(paymentId)).toEqual([]);
          await confirm();
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          await stays(paymentId);
        });

        test('one person recorded such money, and a dispute was won since: the payment is looked at, and nobody is told', async () => {
          const { job, paymentId, report } = await charged();
          await workDone(job);
          await givenBackOutside(paymentId);
          await report('OPENED');
          await report('CLOSED_WON', 1);
          await closeDisputes(paymentId);
          expect(await told(paymentId)).toEqual([]);
          expect(
            await inTx((tx) =>
              payoutRepository.listPaymentsWithUndecidedPay(tx, {
                waiting: ['NOT_ELIGIBLE', 'HOLD'],
                toldBy: ['PAY_WAITS_REFUND_PAID'],
                limit: 500,
              }),
            ),
          ).toContain(paymentId);
        });

        test('the only refund is reported as failed afterwards: its cause is gone, and the item can be closed', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          const asked = followUpOf(await askRefund(paymentId, 500n));
          const refundReference = `re_${randomUUID().slice(0, 12)}`;
          fake.scripts.refund.script(answer('SUCCEEDED', refundReference, usd(500n)));
          await app.providerCalls.advance(asked);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          await stays(paymentId);
          const verified = await verifiedPaymentWebhook(
            `evt_${randomUUID()}`,
            paymentWebhookData({
              subject: 'REFUND',
              outcome: 'DECLINED',
              providerReference: refundReference,
              amount: usd(500n),
              occurredAt: new Date(AT.getTime() + 60_000),
              operationId: asked.operationId,
            }),
          );
          await inTx(async (tx) =>
            app.providerWebhooks.record(
              tx,
              await readPaymentWebhook(tx, verified, fake.providers.provider),
            ),
          );
          await closeTold(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:RESOLVED']);
        });

        test('another refund whose answer was lost turns out as paid: it waits for a second person on an item of its own', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          await refund(paymentId, 500n);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          const asked = followUpOf(await askRefund(paymentId, 600n));
          fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
          await app.providerCalls.advance(asked);
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true as const,
              subject: 'REFUND' as const,
              status: 'SUCCEEDED' as const,
              providerReference: `re_${randomUUID().slice(0, 12)}`,
              amount: usd(600n),
              occurredAt: AT,
            }),
          );
          const { version } = await app.queries.getPaymentAsStaff(paymentId);
          const read = await inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(STAFF),
              paymentId,
              operationId: asked.operationId,
              action: 'READ',
              reason: 'was it paid',
              expectedVersion: version,
            }),
          );
          await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
          const { intents } = await app.queries.getPaymentAsStaff(paymentId);
          const [told_] = await told(paymentId);
          expect(told_?.status).toBe('OPEN');
          const own = intents.find((i) => i.operation_id === asked.operationId);
          expect(own?.reconciliation_item_id).toEqual(expect.any(String));
          expect(own?.reconciliation_item_id).not.toBe(told_?.id);
        });

        test('the bank decided for the homeowner: told once the items of the dispute are closed', async () => {
          const { job, paymentId, report } = await charged();
          await workDone(job);
          await report('OPENED');
          await report('CLOSED_LOST', 1);
          // a person still has the dispute
          expect(await told(paymentId)).toEqual([]);
          await closeDisputes(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_LOST:OPEN']);
          await stays(paymentId);
        });

        test('the bank decided for Fixora, and a refund was asked for and never paid: no rule is missing, and nobody is told', async () => {
          const { job, paymentId, report } = await charged();
          await workDone(job);
          const asked = await askRefund(paymentId, 500n);
          await report('OPENED');
          await app.providerCalls.advance(followUpOf(asked));
          await report('CLOSED_WON', 1);
          await closeDisputes(paymentId);
          expect(await told(paymentId)).toEqual([]);
        });

        test('an inquiry of the bank ended without a decision: the payout stays refused, and one item says so, never that it was lost', async () => {
          const { job, reference, paymentId, report } = await charged();
          await workDone(job);
          await report('OPENED');
          await report('CLOSED_OTHER', 1);
          expect(await told(paymentId)).toEqual([]);
          await closeDisputes(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_UNSETTLED:OPEN']);
          await stays(paymentId);
          // the provider's own list says the same: only a win lets the payout go
          await checkList(paymentId, [[reference, 'OTHER', job.price.amountMinor]]);
          await closeDisputes(paymentId, 'DISPUTE_CLOSED');
          await stays(paymentId);
          expect(await checkList(paymentId, [[reference, 'WON', job.price.amountMinor]])).toBe(
            'ALL_WON',
          );
          await closeTold(paymentId);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_UNSETTLED:RESOLVED']);
        });

        test.each([
          ['is still open', []],
          ['was won, and a report dated after it does not agree', ['CLOSED_WON', 'UPDATED']],
        ] as const)(
          'the items are closed and the dispute %s: the payout is refused, so one item stays',
          async (_name, after) => {
            const { job, paymentId, report } = await charged();
            await workDone(job);
            await report('OPENED');
            for (const [i, stage] of after.entries()) await report(stage, i + 1);
            await closeDisputes(paymentId);
            expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_UNSETTLED:OPEN']);
            await stays(paymentId);
            // the bank decides for the homeowner after all: the first item stays the only one until it is closed
            if (after.length > 0) return;
            await report('CLOSED_LOST', 5);
            await closeDisputes(paymentId, 'DISPUTE_CLOSED');
            await closeTold(paymentId);
            expect((await kindsTold(paymentId)).sort()).toEqual([
              'PAY_WAITS_DISPUTE_LOST:OPEN',
              'PAY_WAITS_DISPUTE_UNSETTLED:RESOLVED',
            ]);
          },
        );

        test('both hold: the lost dispute is told alone, and the refund follows once a check shows that nothing was lost', async () => {
          const { job, reference, paymentId, report } = await charged();
          await workDone(job);
          const asked = await askRefund(paymentId, 500n);
          await report('OPENED');
          await app.providerCalls.advance(followUpOf(asked));
          await report('CLOSED_LOST', 1);
          await closeDisputes(paymentId);
          // as two people record it from the provider's record: the refund had been paid as well
          await rows(
            `UPDATE commerce.refunds SET status = 'COMPLETED', completed_at = clock_timestamp() + interval '1 day', provider_reference = 're_both'
              WHERE payment_id = $1`,
            [paymentId],
          );
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_LOST:OPEN']);
          await stays(paymentId);
          expect(await checkList(paymentId, [[reference, 'WON', job.price.amountMinor]])).toBe(
            'ALL_WON',
          );
          // the first one is still open: no second one beside it
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_DISPUTE_LOST:OPEN']);
          await closeTold(paymentId);
          expect((await kindsTold(paymentId)).sort()).toEqual([
            'PAY_WAITS_DISPUTE_LOST:RESOLVED',
            'PAY_WAITS_REFUND_PAID:OPEN',
          ]);
          await stays(paymentId);
        });

        test('a dispute check holds the payout back: that has its own item, and the refund adds none', async () => {
          const { job, reference, paymentId, report } = await charged();
          await workDone(job);
          await refund(paymentId, 500n);
          await report('OPENED');
          await closeDisputes(paymentId);
          expect(await checkList(paymentId, [[reference, 'LOST', 700n]])).toBe('LOST');
          expect((await itemsOf(paymentId)).filter((i) => i.status === 'OPEN')).toMatchObject([
            { kind: 'SWEEP_ADVANCE_FAILED' },
          ]);
          expect(await told(paymentId)).toEqual([]);
        });

        test('the refund was told first, and a later check shows a lost dispute: that opens its own item all the same', async () => {
          const { job, reference, paymentId, report } = await charged();
          await workDone(job);
          await refund(paymentId, 500n);
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          await report('OPENED');
          // the item of the pay stays; the one of the report is closed
          await closeDisputes(paymentId, 'PROVIDER_FACT_REFUSED');
          const open = async () =>
            (await itemsOf(paymentId)).filter((i) => i.status === 'OPEN').map((i) => i.kind);
          expect(await open()).toEqual(['PAY_WAITS_REFUND_PAID']);
          expect(await checkList(paymentId, [[reference, 'LOST', 700n]])).toBe('LOST');
          expect((await open()).sort()).toEqual(['PAY_WAITS_REFUND_PAID', 'SWEEP_ADVANCE_FAILED']);
          // once, also when the check says so again
          expect(await checkList(paymentId, [[reference, 'LOST', 700n]])).toBe('LOST');
          expect(await open()).toHaveLength(2);
        });

        test('two workers look at the same moment: one item', async () => {
          const { job, paymentId } = await charged();
          await workDone(job);
          await refund(paymentId, 500n);
          let runs: Promise<unknown> = Promise.resolve();
          await inTx(async (tx) => {
            await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [paymentId]);
            runs = Promise.all([app.jobs.tellOfUndecidedPay(), app.jobs.tellOfUndecidedPay()]);
            // both have read which payments to look at, and wait for this one
            await vi.waitFor(async () => {
              await tx.query('SELECT pg_stat_clear_snapshot()');
              const { rows: waits } = await tx.query(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%commerce.payments%'",
              );
              expect(waits).toHaveLength(2);
            }, 20_000);
          });
          await runs;
          expect(await kindsTold(paymentId)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
        });

        test('a run that is stopped goes on from there, and one payment that fails keeps no other from being told', async () => {
          const first = await charged();
          await workDone(first.job);
          await refund(first.paymentId, 500n);
          const second = await charged();
          await workDone(second.job);
          await refund(second.paymentId, 500n);
          const ids = [first.paymentId, second.paymentId].sort();
          const real = runtimeFor(db(), world, fake.providers);
          const job = createTellOfUndecidedPay({
            ...real,
            payoutRecords: payoutRepository,
            consumedFacts: consumedFactRepository,
            releaseIntents: payoutReleaseIntentRepository,
            payoutReviews: payoutOutcomeReviewRepository,
            riskHolds: undefined,
            reconciliation: {
              ...real.reconciliation,
              createReconciliationItem: (tx, item) =>
                item.paymentId === ids[0]
                  ? Promise.reject(new Error('connection terminated'))
                  : real.reconciliation.createReconciliationItem(tx, item),
            },
          });
          expect(await job({ shouldStop: () => true })).toEqual({
            examined: 0,
            outcomes: {},
            interrupted: true,
          });
          const { outcomes } = await job();
          expect(outcomes).toMatchObject({ undecided_pay_failed: 1 });
          expect(outcomes.undecided_pay_item_pay_waits_refund_paid).toBeGreaterThanOrEqual(1);
          expect(await kindsTold(ids[0] ?? '')).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
          expect(await kindsTold(ids[1] ?? '')).toEqual(['PAY_WAITS_REFUND_PAID:OPEN']);
        });
      });

      describe('the payout of a payment whose dispute only a check shows', () => {
        /** A payout that waits for release; then a report that the rules refuse, and its item is closed. */
        async function heldPayout() {
          await quietUnmatched();
          await drainCaptures();
          const job = seedJob(world);
          const { charge, reference, evt } = refs();
          const paymentId = await captured(job, charge);
          const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
          expect(evaluated.data.payout.state).toBe('HOLD');
          await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
          const about = async () =>
            (await itemsOf(paymentId)).filter((i) => i.kind === 'SWEEP_ADVANCE_FAILED');
          return { job, charge, reference, evt, paymentId, release, stateNow, about };
        }
        const refusedRelease = async (release: () => Promise<unknown>) => {
          expect((await appRejection(release())).details).toMatchObject({
            reasons: ['DISPUTE_RECORDED'],
          });
        };
        const closeOf = (paymentId: string, item: { id: string } | undefined) =>
          inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(CLOSER),
              paymentId,
              reconciliationItemId: item?.id ?? '',
              expectedVersion: 1,
              reason: 'looked at with the provider',
            }),
          );

        test('lost: nobody can release it, an item tells of it, and it stays until a check shows nothing given back', async () => {
          const { job, reference, paymentId, release, stateNow, about } = await heldPayout();
          const price = job.price.amountMinor;
          expect(await checkList(paymentId, [[reference, 'LOST', price]])).toBe('LOST');
          // the item about the dispute is open and tells of it
          expect(await about()).toEqual([]);
          await refusedRelease(release);
          await closeDisputes(paymentId);
          await refusedRelease(release);
          const [item, ...more] = await about();
          expect(more).toEqual([]);
          expect(item).toMatchObject({ status: 'OPEN' });
          expect((await appRejection(closeOf(paymentId, item))).details).toEqual({
            reason: 'PAYOUT_STUCK',
          });
          // another check that settles nothing opens no second one
          await checkList(paymentId, []);
          await refusedRelease(release);
          expect(await about()).toHaveLength(1);

          expect(await checkList(paymentId, [[reference, 'WON', price]])).toBe('ALL_WON');
          await closeOf(paymentId, item);
          expect((await about()).map((i) => i.status)).toEqual(['RESOLVED']);
          await release();
          expect(await stateNow()).toBe('RELEASE_PENDING');
        });

        test('the item of the dispute was closed before the check: the check itself tells of the payout', async () => {
          const { reference, paymentId, release, about } = await heldPayout();
          await closeDisputes(paymentId);
          expect(await about()).toEqual([]);
          expect(await checkList(paymentId, [[reference, 'LOST', 1n]])).toBe('LOST');
          await refusedRelease(release);
          expect((await about()).map((i) => i.status)).toEqual(['OPEN']);
        });

        test.each([
          ['open', 'OPEN'],
          ['not read', null],
        ] as const)('the check found the dispute %s: refused too', async (_name, standing) => {
          const { reference, paymentId, release, about } = await heldPayout();
          await closeDisputes(paymentId);
          await checkList(paymentId, standing === null ? null : [[reference, standing, 1n]]);
          await refusedRelease(release);
          expect((await about()).map((i) => i.status)).toEqual(['OPEN']);
        });

        test('the provider shows no dispute, and nothing ever said otherwise: it can be released', async () => {
          const { paymentId, release, stateNow, about } = await heldPayout();
          await checkList(paymentId, []);
          await closeDisputes(paymentId);
          expect(await about()).toEqual([]);
          await release();
          expect(await stateNow()).toBe('RELEASE_PENDING');
        });

        test.each([true, false])(
          'a loss and an empty list from two checks that overlap: refused, and told of (the loss saved first: %s)',
          async (savedFirst) => {
            const { reference, paymentId, release, about } = await heldPayout();
            await closeDisputes(paymentId);
            await overlapping(paymentId, [[reference, 'LOST', 1n]], savedFirst);
            await refusedRelease(release);
            expect((await about()).map((i) => i.status)).toEqual(['OPEN']);
          },
        );

        test('closing an item takes the payment before the item, as the commands that close it under the payment', async () => {
          const { paymentId } = await heldPayout();
          const [item] = await itemsOf(paymentId);
          let closing: Promise<unknown> = Promise.resolve();
          await inTx(async (tx) => {
            await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [paymentId]);
            closing = closeOf(paymentId, item);
            await vi.waitFor(async () => {
              await tx.query('SELECT pg_stat_clear_snapshot()');
              const { rows: waits } = await tx.query(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%commerce.payments%'",
              );
              expect(waits).toHaveLength(1);
            }, 20_000);
            // free: whoever holds the payment can close the item
            await tx.query(
              'SELECT 1 FROM commerce.reconciliation_items WHERE id = $1 FOR UPDATE NOWAIT',
              [item?.id ?? ''],
            );
          });
          await closing;
          expect((await itemsOf(paymentId))[0]?.status).toBe('RESOLVED');
        });

        test('a report after a good check, and its item closed: refused again, and told of', async () => {
          const { charge, reference, evt, paymentId, release, about } = await heldPayout();
          await checkList(paymentId, []);
          await closeDisputes(paymentId);
          await dispute(`${evt}_late`, { reference, charge, stage: 'CLOSED_LOST', amount: null });
          await closeDisputes(paymentId);
          await refusedRelease(release);
          expect((await about()).map((i) => i.status)).toEqual(['OPEN']);
        });

        test('set up only after the check: the regular check of payouts tells of it, once', async () => {
          await drainCaptures();
          const job = seedJob(world);
          const { charge, reference, evt } = refs();
          const paymentId = await captured(job, charge);
          await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
          await closeDisputes(paymentId);
          await checkList(paymentId, [[reference, 'LOST', 1n]]);
          expect(await itemsOf(paymentId)).toHaveLength(1);
          const { evaluated } = await payable(job, paymentId, charge);
          expect(evaluated.data.eligibility?.reasons).toEqual(['DISPUTE_RECORDED']);
          await app.jobs.evaluatePayouts();
          await app.jobs.evaluatePayouts();
          expect((await itemsOf(paymentId)).map((i) => `${i.kind} ${i.status}`).sort()).toEqual([
            'PROVIDER_FACT_REFUSED RESOLVED',
            'SWEEP_ADVANCE_FAILED OPEN',
          ]);
        });

        test('the last two items about the dispute closed at once: one item tells of the payout', async () => {
          const { charge, reference, evt, paymentId, about } = await heldPayout();
          await dispute(`${evt}_2`, { reference, charge, stage: 'CLOSED_LOST', amount: null });
          await checkList(paymentId, [[reference, 'LOST', 1n]]);
          const open = (await itemsOf(paymentId)).filter((i) => i.status === 'OPEN');
          expect(open).toHaveLength(2);
          await Promise.all(open.map((item) => closeOf(paymentId, item)));
          expect((await about()).map((i) => i.status)).toEqual(['OPEN']);
        });
      });

      test('a payment without a report says nothing of it, and there is nothing to ask', async () => {
        const job = seedJob(world);
        const { charge } = refs();
        const paymentId = await captured(job, charge);
        await refund(paymentId, 500n);
        expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
          recorded_charge: false,
          dispute_return: null,
        });
        expect((await appRejection(checkList(paymentId, []))).details).toEqual({
          reason: 'NOT_DISPUTED',
        });
      });
    });

    test('the provider did not take the first try: it is not tried again', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(asked);
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      expect(await app.providerCalls.advance(asked)).toMatchObject({
        kind: 'RECONCILIATION',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await kindsOf(paymentId)).toEqual(['DISPUTE_OPENED', 'PROVIDER_NOT_APPLIED']);
    });

    describe('the provider did not take the first try, and the dispute was only reported', () => {
      const isOpen = (of: { resolution: string | null }) => of.resolution === null;
      const requestOf = async (operationId: string) => {
        const [row] = await rows<{ resolution: string | null }>(
          'SELECT resolution FROM commerce.provider_call_intents WHERE operation_id = $1',
          [operationId],
        );
        if (row === undefined) throw new Error('no request');
        return row;
      };
      const openItems = async (paymentId: string) =>
        (await app.queries.getPaymentAsStaff(paymentId)).reconciliation_items.filter(
          (item) => item.status === 'OPEN',
        );
      const close = (paymentId: string, item: { readonly id: string; readonly version: number }) =>
        inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'no dispute of this charge at the provider',
          }),
        );
      const askAgain = async (
        paymentId: string,
        operationId: string,
        action: 'READ' | 'SEND_AGAIN',
        userId: string = OTHER_STAFF,
      ) => {
        const { version } = await app.queries.getPaymentAsStaff(paymentId);
        const read = await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(userId),
            paymentId,
            operationId,
            action,
            reason: 'send it again',
            expectedVersion: version,
          }),
        );
        const { gateway, payouts } = fake.providers;
        const providers = registerPaymentProviders({
          gateway: Object.freeze({
            ...gateway,
            refund: (...args: Parameters<typeof gateway.refund>) => {
              sentUnder.push(args[0].operationId);
              return gateway.refund(...args);
            },
          }),
          payouts,
        });
        return composeFor(db(), world, providers).providerCalls.advance(followUpOf(read), {
          resolverUserId: userId,
        });
      };
      /** The ids under which `askAgain` sent a refund. */
      const sentUnder: string[] = [];
      /** A refund tried `tries` times and never taken, and then a dispute report without an amount. */
      async function triedThenReported(tries: number) {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        const minor = job.price.amountMinor - 1n;
        const asked = followUpOf(await askRefund(paymentId, minor));
        for (let n = 0; n < tries; n += 1) {
          fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
          await app.providerCalls.advance(asked);
        }
        await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
        return { job, charge, reference, evt, paymentId, minor, asked };
      }

      test.each([1, 2])(
        'tried %i time(s): the request stays open, and a third person sends it once a check settled the dispute and its item is closed',
        async (tries) => {
          const { paymentId, minor, asked, evt } = await triedThenReported(tries);
          for (let again = 0; again < 2; again += 1) {
            expect(await app.providerCalls.advance(asked)).toMatchObject({
              kind: 'RECONCILIATION',
              resolved: false,
            });
          }
          expect(fake.scripts.refund.callCount).toBe(tries);
          expect(isOpen(await requestOf(asked.operationId))).toBe(true);

          // staff close what they can: the item of the request stays for as long as it is open
          const items = await openItems(paymentId);
          expect(items.map((i) => i.kind).sort()).toEqual([
            'PROVIDER_FACT_REFUSED',
            'PROVIDER_NOT_APPLIED',
          ]);
          for (const item of items) {
            if (item.kind === 'PROVIDER_FACT_REFUSED') await close(paymentId, item);
            else {
              expect((await appRejection(close(paymentId, item))).details).toEqual({
                reason: 'INTENT_OPEN',
              });
            }
          }
          expect((await openItems(paymentId)).map((i) => i.kind)).toEqual(['PROVIDER_NOT_APPLIED']);

          // the same request goes out again, under its own id: the provider pays it at most once
          fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(minor)));
          // a question never sends it, and whoever closed the item of the dispute does not send it either
          await askAgain(paymentId, asked.operationId, 'READ');
          expect(fake.scripts.refund.callCount).toBe(tries);
          // closing the item does not say whether the bank gave the money back (G-COM-005-34)
          const unchecked = askAgain(paymentId, asked.operationId, 'SEND_AGAIN');
          expect((await appRejection(unchecked)).details).toEqual({
            precondition: 'DISPUTE_REPORTED',
          });
          expect(await checkList(paymentId, [])).toBe('MISSING_DISPUTE');
          // the refund could leave now, but whoever asked for it closed that item: it is not sent by itself, and
          // the request stays open for another person
          const providerWasAsked = fake.scripts.refund.callCount;
          expect(await app.providerCalls.advance(asked)).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: false,
          });
          expect(fake.scripts.refund.callCount).toBe(providerWasAsked);
          expect(isOpen(await requestOf(asked.operationId))).toBe(true);
          expect(await whyNotSent(paymentId)).toEqual([]);
          const byTheCloser = askAgain(paymentId, asked.operationId, 'SEND_AGAIN', STAFF);
          expect((await appRejection(byTheCloser)).details).toEqual({
            precondition: 'SECOND_PERSON_NEEDED',
          });
          expect(await askAgain(paymentId, asked.operationId, 'SEND_AGAIN')).toMatchObject({
            kind: 'APPLIED',
          });
          expect(fake.scripts.refund.callCount).toBe(tries + 1);
          expect(sentUnder.splice(0)).toEqual([asked.operationId]);
          expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
            state: 'PARTIALLY_REFUNDED',
            refunds: [{ status: 'COMPLETED' }],
          });
          expect(await openItems(paymentId)).toEqual([]);
        },
      );

      /** G-COM-002-29: before the provider's record proves it. Its end by two people: `refund-shown.integration`. */
      test('a real dispute of a partly refunded payment: no single person ends the waiting refund, and it is not sent', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        await refund(paymentId, 500n);
        const second = await askRefund(paymentId, 600n);
        const asked = followUpOf(second);
        fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
        await app.providerCalls.advance(asked);
        await dispute(evt, { reference, charge, stage: 'CLOSED_LOST', amount: job.price });
        expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('PARTIALLY_REFUNDED');
        const before = fake.scripts.refund.callCount;
        expect(await askAgain(paymentId, asked.operationId, 'READ')).toMatchObject({
          resolved: false,
        });
        const sending = askAgain(paymentId, asked.operationId, 'SEND_AGAIN');
        expect((await appRejection(sending)).details).toEqual({
          precondition: 'DISPUTE_REPORTED',
        });
        expect(fake.scripts.refund.callCount).toBe(before);

        const items = await openItems(paymentId);
        const own = items.find((item) => item.kind === 'PROVIDER_NOT_APPLIED');
        if (own === undefined) throw new Error('the refund has no item');
        expect((await appRejection(close(paymentId, own))).details).toEqual({
          reason: 'INTENT_OPEN',
        });
        const { version } = await app.queries.getPaymentAsStaff(paymentId);
        const withdrawn = inTx((tx) =>
          app.commands.withdrawUnsentRefund(tx, {
            actor: person(STAFF),
            paymentId,
            refundId: String(second.data.refund_id),
            expectedVersion: version,
            reason: 'the bank gave the money back',
          }),
        );
        expect((await appRejection(withdrawn)).details).toEqual({
          precondition: 'REFUND_SENT',
        });
        expect(items.filter((item) => item.kind !== 'PROVIDER_NOT_APPLIED')).not.toEqual([]);
        sentUnder.splice(0);
      });

      /** G-COM-002-32: the item of the first try says that nothing was taken, so the payment gets its own. */
      test('sent again and paid while a dispute is being recorded: an item of its own says the money went out, also once the old one is closed', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        const asked = followUpOf(await askRefund(paymentId, 500n));
        fake.scripts.refund.script(
          scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
          answer('SUCCEEDED', `re_${evt}`, usd(500n)),
        );
        await app.providerCalls.advance(asked);
        const { gateway, payouts } = fake.providers;
        const providers = registerPaymentProviders({
          gateway: Object.freeze({
            ...gateway,
            refund: async (...args: Parameters<typeof gateway.refund>) => {
              await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
              return gateway.refund(...args);
            },
          }),
          payouts,
        });
        await composeFor(db(), world, providers).providerCalls.advance(asked);
        expect(fake.scripts.refund.callCount).toBe(2);
        expect(await kindsOf(paymentId)).toEqual([
          'DISPUTE_OPENED',
          'PROVIDER_FACT_REFUSED',
          'PROVIDER_NOT_APPLIED',
        ]);
        for (const item of await openItems(paymentId)) {
          if (item.kind !== 'PROVIDER_FACT_REFUSED') await close(paymentId, item);
        }
        expect(await openItems(paymentId)).toMatchObject([{ kind: 'PROVIDER_FACT_REFUSED' }]);
        // a late second advance finds the request ended and opens nothing more
        await composeFor(db(), world, providers).providerCalls.advance(asked);
        expect(await openItems(paymentId)).toHaveLength(1);
        expect(await app.queries.getPaymentAsStaff(paymentId)).toMatchObject({
          state: 'DISPUTED',
          refunds: [{ status: 'REQUESTED' }],
        });
      });

      test('the dispute is recorded after all: the open request is closed and never sent', async () => {
        const { job, charge, reference, evt, paymentId, asked } = await triedThenReported(1);
        await app.providerCalls.advance(asked);
        await dispute(`${evt}_2`, { reference, charge, stage: 'UPDATED', amount: job.price });
        expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
        expect(await app.providerCalls.advance(asked)).toMatchObject({ resolved: true });
        expect(isOpen(await requestOf(asked.operationId))).toBe(false);
        expect(fake.scripts.refund.callCount).toBe(1);
      });
    });

    /** A refund the provider declined, and the command that sends it again. */
    async function declinedRefund(paymentId: string) {
      const first = await askRefund(paymentId, 500n);
      fake.scripts.refund.script(
        succeed({
          status: 'DECLINED',
          providerReference: `re_${randomUUID().slice(0, 8)}`,
          amount: usd(500n),
          occurredAt: AT,
        }),
      );
      await app.providerCalls.advance(followUpOf(first));
      return async () => {
        const { version } = await app.queries.getPaymentAsStaff(paymentId);
        return inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(STAFF),
            paymentId,
            refundId: String(first.data.refund_id),
            expectedVersion: version,
            reason: 'the bank said try again',
          }),
        );
      };
    }

    test('a refund sent in place of a declined one is not sent either', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const retry = await declinedRefund(paymentId);
      await inTx((tx) => seenUnpaid(tx, paymentId));
      const again = followUpOf(await retry());
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      expect(await app.providerCalls.advance(again)).toMatchObject(NOT_SENT);
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('a declined refund is not taken again while a refused report waits for a person', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const retry = await declinedRefund(paymentId);
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: null });
      expect((await appRejection(retry())).details).toEqual({ precondition: 'DISPUTE_REPORTED' });
    });

    test('a report the provider does not confirm, or one about another charge, stops no refund', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      const report = { reference, stage: 'OPENED', amount: job.price } as const;
      await dispute(`${evt}_1`, { ...report, charge, outcome: 'DECLINED' });
      await dispute(`${evt}_2`, { ...report, charge: `${charge}x` });
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(500n)));
      expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
      await refund(paymentId, 600n);
    });

    test('the report is being recorded while the refund is about to be sent: the send waits and is stopped', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      let recorded: () => void = () => undefined;
      let commit: () => void = () => undefined;
      const isRecorded = new Promise<void>((done) => (recorded = done));
      const mayCommit = new Promise<void>((done) => (commit = done));
      const reporting = dispute(
        evt,
        { reference, charge, stage: 'OPENED', amount: job.price },
        fake.providers.provider,
        true,
        () => {
          recorded();
          return mayCommit;
        },
      );
      await isRecorded;
      const sending = app.providerCalls.advance(asked);
      await new Promise((done) => setTimeout(done, 200));
      expect(fake.scripts.refund.callCount).toBe(0);
      commit();
      await reporting;
      expect(await sending).toMatchObject(NOT_SENT);
      expect(fake.scripts.refund.callCount).toBe(0);
    });

    describe('the report is being saved while its charge is recorded: it finds no payment to lock', () => {
      const waiting = () =>
        rows<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event = 'advisory' AND query LIKE '%commerce.dispute-reports%'`,
        );
      const waits = () =>
        vi.waitFor(
          async () => {
            expect(await waiting()).toHaveLength(1);
          },
          {
            timeout: 20_000,
            interval: 50,
          },
        );
      /** Everything in `meanwhile` happens before the report commits, outside its transaction. */
      async function whileReporting(
        report: (beforeCommit: () => Promise<void>) => ReturnType<typeof dispute>,
        meanwhile: () => Promise<void>,
      ) {
        let begin = (): void => undefined;
        // started here, because a send never runs inside another transaction
        const doing = new Promise<void>((resolve) => (begin = resolve)).then(meanwhile);
        await report(() => {
          begin();
          return doing;
        });
      }

      test('the refund waits for it and is not sent', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        // a report that names the hold itself locks the payment, and the charge waits for it (G-COM-005-24)
        const { paymentId, answered } = await captureAsked(job, charge, `${charge}_hold`);
        let sending: ReturnType<typeof app.providerCalls.advance> | undefined;
        await whileReporting(
          (beforeCommit) =>
            dispute(
              evt,
              { reference, charge, stage: 'OPENED', amount: job.price },
              undefined,
              true,
              beforeCommit,
            ),
          async () => {
            await answered();
            // the report is not saved yet, so nothing refuses the request
            sending = app.providerCalls.advance(followUpOf(await askRefund(paymentId, 500n)));
            await waits();
          },
        );
        expect((await eventRow(evt))?.payment_id).toBeNull();
        expect(await sending).toMatchObject(NOT_SENT);
        expect(fake.scripts.refund.callCount).toBe(0);
        await notRefundable(paymentId);
      });

      test('a charge that is sent meanwhile does not wait', async () => {
        const { charge, reference, evt } = refs();
        await whileReporting(
          (beforeCommit) =>
            dispute(
              evt,
              { reference, charge, stage: 'OPENED', amount: usd(500n) },
              undefined,
              true,
              beforeCommit,
            ),
          async () => {
            const other = seedJob(world);
            const paymentId = await captured(other, `${charge}x`);
            expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
          },
        );
      });

      test('the wait is cut off: nothing is sent, the request stays open, and the sweep gives it to a person', async () => {
        const job = seedJob(world);
        const { charge, evt, reference } = refs();
        const paymentId = await captured(job, charge);
        const asked = followUpOf(await askRefund(paymentId, 500n));
        await whileReporting(
          (beforeCommit) =>
            dispute(
              evt,
              { reference, charge: `${charge}x`, stage: 'OPENED', amount: usd(500n) },
              undefined,
              true,
              beforeCommit,
            ),
          async () => {
            const sending = app.providerCalls.advance(asked).then(
              () => 'answered',
              () => 'cut off',
            );
            await waits();
            await rows('SELECT pg_cancel_backend($1)', [(await waiting())[0]?.pid]);
            expect(await sending).toBe('cut off');
          },
        );
        expect(fake.scripts.refund.callCount).toBe(0);
        const open = async () =>
          (
            await rows<{ resolution: string | null }>(
              'SELECT resolution FROM commerce.provider_call_intents WHERE operation_id = $1',
              [asked.operationId],
            )
          )[0]?.resolution;
        expect(await open()).toBeNull();
        await app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 60 * 60_000) });
        expect(await kindsOf(paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
        expect(await open()).toBeNull();
        expect(fake.scripts.refund.callCount).toBe(0);
      });

      test('a report that comes once the refund is claimed waits for the claim: the refund goes out once', async () => {
        const job = seedJob(world);
        const { charge, reference, evt } = refs();
        const paymentId = await captured(job, charge);
        const asked = followUpOf(await askRefund(paymentId, 500n));
        let reporting: ReturnType<typeof dispute> | undefined;
        let locked = false;
        const raced = composeFor(
          // the first statement after the lock, when the claim holds it
          racedDatabase(
            racedDatabase(db(), /commerce\.dispute-reports/, () => {
              locked = true;
              return Promise.resolve();
            }),
            /./,
            async () => {
              if (!locked || reporting !== undefined) return;
              reporting = dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
              await waits();
            },
          ),
          world,
          fake.providers,
        );
        fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(500n)));
        await raced.providerCalls.advance(asked);
        expect(await reporting).toMatchObject({ kind: 'RECORDED' });
        expect(fake.scripts.refund.callCount).toBe(1);
      });

      test('reports, refunds and other reports of many payments at once: nobody waits for ever', async () => {
        const all = [];
        for (let n = 0; n < 8; n += 1) {
          const job = seedJob(world);
          const { charge, reference, evt } = refs();
          const paymentId = await captured(job, charge);
          all.push({
            job,
            charge,
            reference,
            evt,
            asked: followUpOf(await askRefund(paymentId, 500n)),
          });
        }
        for (const { evt } of all) {
          fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(500n)));
        }
        const done = await Promise.allSettled(
          all.flatMap(({ job, charge, reference, evt, asked }) => [
            app.providerCalls.advance(asked),
            dispute(`${evt}_1`, { reference, charge, stage: 'OPENED', amount: job.price }),
            dispute(`${evt}_2`, {
              reference: `${reference}x`,
              charge: null,
              stage: 'OPENED',
              amount: null,
            }),
          ]),
        );
        expect(done.filter((one) => one.status === 'rejected')).toEqual([]);
      });
    });

    test('reported while the provider is working on it: it was sent once, and a person is told', async () => {
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const paymentId = await captured(job, charge);
      const asked = followUpOf(await askRefund(paymentId, 500n));
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${evt}`, usd(500n)));
      const { gateway, payouts } = fake.providers;
      const providers = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      const working = composeFor(db(), world, providers);
      expect(await working.providerCalls.advance(asked)).toMatchObject({ kind: 'RECONCILIATION' });
      await app.providerCalls.advance(asked);
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await kindsOf(paymentId)).toEqual(['DISPUTE_OPENED', 'PROVIDER_FACT_REFUSED']);
    });
  });

  test('G-COM-005-2: a dispute whose charge never matches is listed for a person after the margin, and still joins a later capture', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    const id = (await eventRow(evt))?.id;
    const listed = async () =>
      (
        await inTx((tx) =>
          providerEventRepository.listFactsAwaitingPerson(tx, {
            limit: 1000,
            unmatchedBefore: new Date(world.now.getTime() + 1),
          }),
        )
      ).filter((fact) => fact.providerEventId === id);
    const unmatched = async (minutes: number) =>
      (await sweepAfter(minutes)).outcomes.fact_awaiting_unmatched_dispute ?? 0;
    const others = await unmatched(9);
    expect(await unmatched(11)).toBeGreaterThan(others);
    expect(await listed()).toEqual([{ providerEventId: id, reason: 'DISPUTE', since: world.now }]);
    await answered();
    await sweepAfter(60 * 24 + 1);
    expect(await listed()).toEqual([]);
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
  });

  test('G-COM-002-31: an unmatched dispute whose item cannot be written counts as one nobody was told of', async () => {
    const { charge, reference, evt } = refs();
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: usd(500n) });
    const real = runtimeFor(db(), world, fake.providers);
    const failing = {
      ...real,
      reconciliation: {
        ...real.reconciliation,
        createReconciliationItem: () => Promise.reject(new Error('connection terminated')),
      },
    };
    const now = new Date(world.now.getTime() + (60 * 24 + 1) * 60_000);
    const { outcomes } = await reconcileProviderFactsSweep(failing, { now });
    expect(outcomes.fact_handoff_failed).toBeGreaterThanOrEqual(1);
    expect(outcomes.fact_handoff_failed).toBe(outcomes.fact_failed);
    // the next run tells a person
    expect((await reconcileProviderFactsSweep(real, { now })).outcomes).toMatchObject({
      unmatched_dispute_item_opened: outcomes.fact_failed,
    });
  });

  /** The items about no payment that the provider's reports with these event ids opened. */
  const unmatchedOf = (eventIds: readonly string[]) =>
    rows<{
      id: string;
      kind: string;
      status: string;
      payment_id: string | null;
      payout_id: string | null;
      version: number;
      difference_minor: string;
    }>(
      `SELECT i.id, i.kind, i.status, i.payment_id, i.payout_id, i.version,
              i.difference_minor::text AS difference_minor
         FROM commerce.reconciliation_items i
         JOIN commerce.provider_events e ON e.id = i.provider_event_id
        WHERE e.provider_event_id = ANY($1) AND i.kind LIKE 'UNMATCHED_%'
        ORDER BY i.detected_at, i.id`,
      [eventIds],
    );
  /** A dispute kept with no payment although its capture is recorded: the race the sweep joins. */
  async function recordKeptDispute(
    tx: Transaction,
    input: { readonly eventId: string; readonly reference: string; readonly charge: string },
  ): Promise<void> {
    await recordTestWebhookReceipt(tx, fake.providers.provider, input.eventId);
    const event = await providerEventRepository.recordProviderEvent(tx, {
      provider: fake.providers.provider,
      providerEventId: input.eventId,
      eventKind: 'DISPUTE_CONFIRMED',
      providerObjectReference: input.reference,
      occurredAt: AT,
      receivedAt: world.now,
    });
    await providerEventRepository.recordProviderEventFact(tx, {
      providerEventId: event.id,
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      amount: usd(500n),
      echoedOperationId: null,
      namedRequest: null,
      payeeProviderReferenceId: null,
      ask: { kind: 'NONE' },
      dispute: { stage: 'OPENED', disputedReference: input.charge },
      needsConfirmation: false,
      disposition: 'KEPT',
      reconciliationItemId: null,
      recordedAt: world.now,
    });
  }
  const closeUnmatched = (
    item: { readonly id: string; readonly version: number } | undefined,
    userId: string = STAFF,
  ) =>
    inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(userId),
        reconciliationItemId: item?.id,
        reason: 'looked at the provider: no charge of ours yet',
        expectedVersion: item?.version,
      }),
    );
  const DAY = 60 * 24 + 1;
  /**
   * Ends what earlier tests left: a report that no payment has stops every payout (G-COM-005-7). At the time of
   * the latest one, because some tests move their clock.
   */
  const quietUnmatched = async () => {
    const [latest] = await rows<{ at: Date | null }>(
      'SELECT max(recorded_at) AS at FROM commerce.provider_event_facts',
    );
    const now = world.now;
    world.now = new Date(Math.max(now.getTime(), latest?.at?.getTime() ?? 0));
    const stops = () => inTx((tx) => reconciliationRepository.hasUnmatchedDispute(tx));
    // one run tells of a hundred reports at most; a report that stops nothing yet gets its item too
    for (let run = 0; run === 0 || (run < 5 && (await stops())); run += 1) {
      await sweepAfter(DAY);
      const open = await rows<{ id: string; version: number }>(
        "SELECT id, version FROM commerce.reconciliation_items WHERE kind = 'UNMATCHED_DISPUTE' AND status = 'OPEN'",
      );
      for (const left of open) await closeUnmatched(left);
    }
    // whatever was reported, staff can always end the stop
    expect(await stops()).toBe(false);
    world.now = now;
  };

  test('G-COM-005-7: the staff view of any payout says so at once and until the item is closed; the release is refused until then', async () => {
    const openOnes = () =>
      rows<{ id: string; version: number }>(
        "SELECT id, version FROM commerce.reconciliation_items WHERE kind = 'UNMATCHED_DISPUTE' AND status = 'OPEN'",
      );
    await quietUnmatched();
    await drainCaptures();
    const job = seedJob(world);
    const { charge } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await answered();
    const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
    const warned = async () =>
      (await app.queries.getPayoutAsStaff(evaluated.data.payout.id)).unmatched_dispute_open;
    expect(await warned()).toBe(false);
    // a dispute of a charge that Fixora does not know, reported about another job
    const unknown = refs();
    await dispute(unknown.evt, {
      reference: unknown.reference,
      charge: unknown.charge,
      stage: 'OPENED',
      amount: usd(500n),
    });
    const refused = async () => {
      expect((await appRejection(release())).details).toEqual({
        precondition: 'UNMATCHED_DISPUTE_OPEN',
      });
      expect(await stateNow()).toBe('HOLD');
    };
    // no item yet: that takes some minutes, and neither the warning nor the stop waits for it
    expect(await openOnes()).toHaveLength(0);
    expect(await warned()).toBe(true);
    await refused();
    // an item of another kind tells nobody about the dispute; the test writes it
    const other = await inTx(async (tx) =>
      reconciliationRepository.createReconciliationItem(tx, {
        id: randomUUID(),
        kind: 'UNMATCHED_REFUND',
        providerEventId: (await eventRow(unknown.evt))?.id ?? '',
        difference: usd(0n),
        detectedAt: world.now,
      }),
    );
    await closeUnmatched(other);
    expect(await warned()).toBe(true);

    await sweepAfter(9);
    expect(await openOnes()).toHaveLength(0);
    await sweepAfter(11);
    expect(await openOnes()).toHaveLength(1);
    expect(await warned()).toBe(true);
    await refused();
    await closeUnmatched((await openOnes())[0]);
    expect(await warned()).toBe(false);
    await release();
    expect(await stateNow()).toBe('RELEASE_PENDING');
    // the provider reports the same dispute again: nobody has looked at that
    world.now = new Date(world.now.getTime() + 1000);
    await dispute(`${unknown.evt}_2`, {
      reference: unknown.reference,
      charge: unknown.charge,
      stage: 'UPDATED',
      amount: usd(500n),
    });
    expect(await warned()).toBe(true);
    await quietUnmatched();
  });

  test.each([
    ['names no charge', null, 'CONFIRMED', true],
    ['the provider declined', 'charge', 'DECLINED', false],
  ] as const)('G-COM-005-7: a report that %s', async (_name, which, outcome, expected) => {
    await quietUnmatched();
    const job = seedJob(world);
    const { charge } = refs();
    const { paymentId, answered } = await captureAsked(job, charge);
    await answered();
    const { evaluated } = await payable(job, paymentId, charge);
    const unknown = refs();
    await dispute(unknown.evt, {
      reference: unknown.reference,
      charge: which === null ? null : unknown.charge,
      stage: 'OPENED',
      amount: usd(500n),
      outcome,
    });
    const view = await app.queries.getPayoutAsStaff(evaluated.data.payout.id);
    expect(view.unmatched_dispute_open).toBe(expected);
    await quietUnmatched();
  });

  test.each([false, true])(
    'G-COM-005-7: a payment gets the dispute (its item was opened: %s): other payouts warn no more, and its own stays refused',
    async (told) => {
      await quietUnmatched();
      await drainCaptures();
      const other = seedJob(world);
      const otherRefs = refs();
      const asked = await captureAsked(other, otherRefs.charge);
      await asked.answered();
      const ready = await payable(other, asked.paymentId, otherRefs.charge);
      const warned = async () =>
        (await app.queries.getPayoutAsStaff(ready.evaluated.data.payout.id)).unmatched_dispute_open;

      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      if (told) await sweepAfter(DAY);
      expect(await warned()).toBe(true);

      await answered();
      const own = await payable(job, paymentId, charge);
      // before any run joined it, and after
      for (const joined of [false, true]) {
        if (joined) await sweepAfter(DAY);
        expect(await sweptOf(evt)).toEqual(
          joined ? expect.objectContaining({ outcome: 'APPLIED' }) : undefined,
        );
        expect(await warned()).toBe(false);
        expect((await evaluatedAgain(paymentId))?.reasons).toContain('DISPUTE_RECORDED');
        await appRejection(own.release());
      }
      // the item itself stays with a person
      const items = await unmatchedOf([evt]);
      expect(items.map((item) => item.status)).toEqual(told ? ['OPEN'] : []);
    },
  );

  test.each([true, false])(
    'G-COM-004-9 D-4: the item of an unmatched dispute (closed before a late capture: %s) never lets that payout go',
    async (closed) => {
      await drainCaptures();
      const job = seedJob(world);
      const { charge, reference, evt } = refs();
      const { paymentId, answered } = await captureAsked(job, charge);
      await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
      await sweepAfter(DAY);
      const [item] = await unmatchedOf([evt]);
      expect(item).toMatchObject({ kind: 'UNMATCHED_DISPUTE', status: 'OPEN', payment_id: null });
      // the report itself is not concluded and names no item: that is what keeps it blocking
      expect(await sweptOf(evt)).toBeUndefined();
      if (closed) await closeUnmatched(item);

      // the capture arrives late: the payout is refused before any run joins the dispute
      await answered();
      const { evaluated, release, stateNow } = await payable(job, paymentId, charge);
      expect(evaluated.data.eligibility).toMatchObject({
        eligible: false,
        reasons: ['DISPUTE_RECORDED'],
      });
      await app.jobs.evaluatePayouts();
      expect(await stateNow()).toBe('NOT_ELIGIBLE');
      expect((await appRejection(askRefund(paymentId, 500n))).details).toEqual({
        precondition: 'DISPUTE_REPORTED',
      });

      // and after a run joined it
      await sweepAfter(DAY);
      expect(await sweptOf(evt)).toMatchObject({ outcome: 'APPLIED' });
      expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('DISPUTED');
      expect((await evaluatedAgain(paymentId))?.reasons).toContain('DISPUTE_RECORDED');
      await appRejection(release());
      expect(await stateNow()).toBe('NOT_ELIGIBLE');
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect((await itemsOf(paymentId)).map((i) => i.kind)).toEqual(['DISPUTE_OPENED']);
      expect(await unmatchedOf([evt])).toHaveLength(1);
    },
  );

  test('G-COM-004-9 D-4: a dispute that names its charge and is concluded with no payment never names its item, so closing it does not free the payout', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    // reported while no capture is found (as before the capture), and concluded by a run that still
    // cannot find it
    const blind = {
      ...runtimeFor(db(), world, fake.providers),
      payments: { ...paymentRepository, lockPaymentOfCapture: () => Promise.resolve(undefined) },
    };
    await inTx((tx) => recordKeptDispute(tx, { eventId: evt, reference, charge }));
    await reconcileProviderFactsSweep(blind, { now: new Date(world.now.getTime() + 11 * 60_000) });
    expect(await sweptOf(evt)).toEqual({ outcome: 'AWAITING_PERSON', awaiting_code: 'DISPUTE' });
    const [item] = await unmatchedOf([evt]);
    await closeUnmatched(item);
    const { evaluated } = await payable(job, paymentId, charge);
    expect(evaluated.data.eligibility?.reasons).toContain('DISPUTE_RECORDED');
  });

  test('G-COM-004-9 row 6: many runs, runs at once and more reports of one unmatched dispute open one item', async () => {
    const { charge, reference, evt } = refs();
    const report = (step: string) =>
      dispute(`${evt}_${step}`, { reference, charge, stage: 'UPDATED', amount: usd(500n) });
    const all = ['1', '2', '3'].map((step) => `${evt}_${step}`);
    await report('1');
    await report('2');
    await sweepAfter(9);
    expect(await unmatchedOf(all)).toEqual([]);
    await Promise.all([sweepAfter(DAY), sweepAfter(DAY), sweepAfter(DAY)]);
    await sweepAfter(DAY + 5);
    const [item, ...more] = await unmatchedOf(all);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ payout_id: null, difference_minor: '0' });
    await closeUnmatched(item);
    await sweepAfter(DAY + 10);
    expect(await unmatchedOf(all)).toHaveLength(1);

    // a later step of the dispute, reported after the item was opened, is news: one new item
    world.now = new Date(world.now.getTime() + 60_000);
    await report('3');
    await sweepAfter(DAY);
    await sweepAfter(DAY + 5);
    expect((await unmatchedOf(all)).map((i) => i.status)).toEqual(['RESOLVED', 'OPEN']);
  });

  test('G-COM-004-9 D-3: an open item covers a later step of the same dispute; a dispute of another provider with that reference gets its own', async () => {
    const { charge, reference, evt } = refs();
    const step = (n: number, provider?: string) =>
      dispute(
        `${evt}_${String(n)}`,
        { reference, charge, stage: 'UPDATED', amount: usd(500n) },
        provider,
      );
    await step(1);
    await sweepAfter(DAY);
    expect(await unmatchedOf([`${evt}_1`])).toHaveLength(1);
    // reported an hour after the item was opened, and nobody has closed the item
    world.now = new Date(world.now.getTime() + 2 * DAY * 60_000);
    await step(2);
    await sweepAfter(DAY);
    expect(await unmatchedOf([`${evt}_1`, `${evt}_2`])).toHaveLength(1);
    await step(3, 'another-provider');
    await sweepAfter(DAY);
    expect(await unmatchedOf([`${evt}_3`])).toHaveLength(1);
  });

  test('G-COM-004-9 D-3: a dispute without a reference of its own is covered by its own item on every later run', async () => {
    const { charge, evt } = refs();
    await dispute(evt, { reference: null, charge, stage: 'OPENED', amount: usd(500n) });
    for (const minutes of [DAY, DAY + 5, DAY + 10]) await sweepAfter(minutes);
    const [item, ...more] = await unmatchedOf([evt]);
    expect(more).toEqual([]);
    await closeUnmatched(item);
    await sweepAfter(DAY + 15);
    expect(await unmatchedOf([evt])).toHaveLength(1);
  });

  test('G-COM-004-9: a report whose payment is known opens no unmatched item, also when its receipt is gone', async () => {
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, charge, stage: 'OPENED', amount: job.price } as const;
    expect(await dispute(evt, report, undefined, false)).toMatchObject({ disposition: 'APPLIED' });
    await sweepAfter(11);
    expect(await sweptOf(evt)).toEqual({ outcome: 'AWAITING_PERSON', awaiting_code: 'NO_RECEIPT' });
    expect(await unmatchedOf([evt])).toEqual([]);
    expect((await itemsOf(paymentId)).map((item) => item.kind)).toEqual(['DISPUTE_OPENED']);
  });

  test('G-COM-004-9: a run whose list is older than another run concludes nothing twice', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const { answered } = await captureAsked(job, charge);
    await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
    await dispute(`${evt}_none`, { reference: null, charge: null, stage: 'OPENED', amount: null });
    const ids = [(await eventRow(evt))?.id ?? '', (await eventRow(`${evt}_none`))?.id ?? ''];
    const real = runtimeFor(db(), world, fake.providers);
    const read = await Promise.all(
      ids.map((id) => inTx((tx) => providerEventRepository.loadSweepFact(tx, id))),
    );
    const before = read.flatMap((fact) => (fact === undefined ? [] : [fact]));
    // the other run: the charge is recorded, the dispute joined, the other report with a person
    await answered();
    await sweepAfter(DAY);
    const stale = {
      ...real,
      providerEvents: {
        ...providerEventRepository,
        listSweepFacts: () => Promise.resolve(before),
        listUntoldDisputes: () => Promise.resolve(ids),
        // what this run read first; the read under the lock is the real one
        loadSweepFact: (
          tx: Transaction,
          id: string,
          options?: Parameters<typeof providerEventRepository.loadSweepFact>[2],
        ) =>
          options?.lock === true
            ? providerEventRepository.loadSweepFact(tx, id, options)
            : Promise.resolve(before.find((fact) => fact.event.id === id)),
      },
    };
    const { outcomes } = await reconcileProviderFactsSweep(stale, {
      now: new Date(world.now.getTime() + DAY * 60_000),
    });
    expect(outcomes).toMatchObject({ fact_already_swept: 2 });
    expect(outcomes.fact_failed).toBeUndefined();
    expect(outcomes.unmatched_dispute_item_opened).toBeUndefined();
    expect(await unmatchedOf([evt])).toEqual([]);
    expect(await unmatchedOf([`${evt}_none`])).toHaveLength(1);
  });

  test('G-COM-005-2: a dispute of another charge, or of another provider, stops nothing', async () => {
    await drainCaptures();
    const job = seedJob(world);
    const { charge, reference, evt } = refs();
    const paymentId = await captured(job, charge);
    const report = { reference, stage: 'OPENED', amount: job.price } as const;
    await dispute(evt, { ...report, charge: `${charge}x` });
    await dispute(evt, { ...report, charge }, 'another-provider');
    await sweepAfter(11);
    const { evaluated } = await payable(job, paymentId, charge);
    expect(evaluated.data.eligibility).toMatchObject({ eligible: true, reasons: [] });
  });

  // ---- the ended-dispute amendment of 2026-12-24 (test money): a dispute the homeowner lost ------
  describe('G-COM-005-2, ended disputes: the payout of a payment whose dispute has ended', () => {
    const BOTH = ['PAYMENT_NOT_CAPTURED', 'DISPUTE_RECORDED'];
    /** The provider's times: opened an hour before `AT`, closed half an hour before it. */
    const OPENED_AT = -60;
    const CLOSED_AT = -30;
    const minutesFrom = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);

    /** A captured payment and its payout; the first report may come before the capture (`early`). */
    async function withPayout(
      early?: (send: ReturnType<typeof reports>) => Promise<void>,
      evaluatesTo = early === undefined ? 'HOLD' : 'NOT_ELIGIBLE',
      beforeHold?: (send: ReturnType<typeof reports>) => Promise<void>,
      quiet = true,
    ) {
      // a dispute that an earlier test left without a payment stops every payout
      if (quiet) await quietUnmatched();
      await drainCaptures();
      const job = seedJob(world);
      const send = reports(job);
      if (beforeHold !== undefined) await beforeHold(send);
      const { paymentId, answered } = await captureAsked(job, send.charge);
      if (early !== undefined) await early(send);
      await answered();
      const { evaluated, stateNow } = await payable(job, paymentId, send.charge);
      expect(evaluated.data.payout.state).toBe(evaluatesTo);
      const version = async () => (await payoutOf(paymentId))?.version ?? 0;
      const payoutId = evaluated.data.payout.id;
      const asked = async (
        command: 'releasePayout' | 'retryFailedPayout' | 'startPayoutAgain' | 'repeatPayoutRelease',
        userId: string,
      ) => {
        const expectedVersion = await version();
        return inTx((tx) =>
          app.commands[command](tx, {
            actor: person(userId),
            payoutId,
            expectedVersion,
            reason: 'test',
          }),
        );
      };
      return {
        ...send,
        job,
        paymentId,
        payoutId,
        stateNow,
        release: (userId: string = STAFF) => asked('releasePayout', userId),
        retry: (userId: string = STAFF) => asked('retryFailedPayout', userId),
        startAgain: (userId: string = STAFF) => asked('startPayoutAgain', userId),
        repeat: (userId: string) => asked('repeatPayoutRelease', userId),
      };
    }
    function reports(job: Job) {
      const { charge, reference, evt } = refs();
      let n = 0;
      const report = (
        stage: PaymentDisputeStage,
        minutes: number,
        input: {
          readonly reference?: string;
          readonly receipt?: boolean;
          readonly charge?: null;
          readonly amount?: null;
        } = {},
      ) =>
        dispute(
          `${evt}_${String((n += 1))}`,
          {
            reference: input.reference ?? reference,
            charge: input.charge === null ? null : charge,
            stage,
            amount: input.amount === null ? null : job.price,
            at: minutesFrom(minutes),
          },
          undefined,
          input.receipt ?? true,
        );
      return { job, charge, reference, evt, report };
    }
    /** A staff member closes every open item about the payment (or of one kind), with a reason. */
    async function closeAll(paymentId: string, kind?: string, userId: string = OTHER_STAFF) {
      for (const item of await itemsOf(paymentId)) {
        if (item.status !== 'OPEN' || (kind !== undefined && item.kind !== kind)) continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(userId),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'looked at with the provider',
            expectedVersion: 1,
          }),
        );
      }
    }
    type Ready = Awaited<ReturnType<typeof withPayout>>;
    async function ended(ready: Ready, stage: PaymentDisputeStage = 'CLOSED_WON') {
      await ready.report('OPENED', OPENED_AT);
      expect(await ready.report(stage, CLOSED_AT)).toMatchObject({ disposition: 'APPLIED' });
    }
    async function sendOf(ready: Ready, userId?: string): Promise<PayoutFollowUp> {
      const { followUp } = await ready.release(userId);
      if (followUp === undefined) throw new Error('the release named no follow-up');
      return followUp;
    }
    async function refused(ready: Ready, reasons: readonly string[] = BOTH) {
      const refusal = await appRejection(ready.release());
      expect(refusal.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      expect(refusal.details).toEqual({ reasons });
      expect(await ready.stateNow()).toBe('HOLD');
      expect(fake.scripts.createPayout.callCount).toBe(0);
    }

    test('the homeowner lost and every item is closed: a person releases it; the payment stays DISPUTED and no refund becomes possible', async () => {
      const ready = await withPayout();
      await ended(ready);
      // 2d: the items are still with a person
      await refused(ready);
      await closeAll(ready.paymentId);
      // no job releases it
      await app.jobs.evaluatePayouts();
      expect(await ready.stateNow()).toBe('HOLD');
      const followUp = await sendOf(ready);
      expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      const reference = `po_${randomUUID().slice(0, 8)}`;
      fake.scripts.createPayout.script(
        succeed({ status: 'PENDING', providerReference: reference, amount: null, occurredAt: AT }),
      );
      expect(await app.payoutCalls.advance(followUp)).toMatchObject({ kind: 'WAITING' });
      expect(fake.scripts.createPayout.callCount).toBe(1);
      expect((await app.queries.getPaymentAsStaff(ready.paymentId)).state).toBe('DISPUTED');
      expect((await appRejection(askRefund(ready.paymentId, 500n))).code).toBe(
        'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
      );
    });

    test('reports that agree with the result do not refuse it, also when they arrive late', async () => {
      const ready = await withPayout();
      await ended(ready);
      await ready.report('FUNDS_REINSTATED', CLOSED_AT + 5);
      await ready.report('CLOSED_WON', CLOSED_AT + 6);
      // dated before the closing, received after it
      await ready.report('UPDATED', CLOSED_AT - 5);
      await ready.report('FUNDS_WITHDRAWN', CLOSED_AT - 6);
      await closeAll(ready.paymentId);
      await ready.release();
      expect(await ready.stateNow()).toBe('RELEASE_PENDING');
    });

    test.each(['CLOSED_LOST', 'CLOSED_OTHER'] as const)(
      'closed %s: refused, whatever a person closes',
      async (stage) => {
        const ready = await withPayout();
        await ended(ready, stage);
        await closeAll(ready.paymentId);
        await refused(ready);
      },
    );

    test('still open: refused, also after its item is closed', async () => {
      const ready = await withPayout();
      await ready.report('OPENED', OPENED_AT);
      await closeAll(ready.paymentId);
      await refused(ready);
    });

    test.each([
      ['a second dispute', 'OPENED', CLOSED_AT + 5, 'second', 'APPLIED'],
      ['an older second dispute', 'OPENED', OPENED_AT - 5, 'second', 'APPLIED'],
      ['another outcome', 'CLOSED_LOST', CLOSED_AT + 5, 'same', 'RECONCILIATION'],
      ['an update dated after the closing', 'UPDATED', CLOSED_AT + 5, 'same', 'KEPT'],
      ['an opening dated with the closing', 'OPENED', CLOSED_AT, 'same', 'KEPT'],
      ['money taken after the closing', 'FUNDS_WITHDRAWN', CLOSED_AT + 5, 'same', 'KEPT'],
    ] as const)(
      'the homeowner lost, then %s is reported: refused, also after every item is closed',
      async (_name, stage, minutes, which, disposition) => {
        const ready = await withPayout();
        await ended(ready);
        expect(
          await ready.report(stage, minutes, {
            reference: which === 'second' ? `${ready.reference}b` : ready.reference,
          }),
        ).toMatchObject({ disposition });
        await closeAll(ready.paymentId);
        await refused(ready);
      },
    );

    const kindsOf = async (paymentId: string) =>
      (await itemsOf(paymentId)).map((item) => item.kind).sort();

    test.each([
      ['UPDATED', CLOSED_AT],
      ['UPDATED', CLOSED_AT + 5],
      ['FUNDS_WITHDRAWN', CLOSED_AT + 5],
    ] as const)(
      'a late update after the win (%s, %i): one item tells a person',
      async (stage, minutes) => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        const answer = await ready.report(stage, minutes);
        expect(answer).toMatchObject({ disposition: 'KEPT' });
        const open = (await itemsOf(ready.paymentId)).filter((item) => item.status === 'OPEN');
        expect(open.map((item) => item.kind)).toEqual(['PROVIDER_FACT_REFUSED']);
        expect(answer).toMatchObject({ reconciliationItemId: open[0]?.id });
        await closeAll(ready.paymentId);
        await refused(ready);
      },
    );

    test('an update that came first, dated with the win: the closing tells a person too', async () => {
      const ready = await withPayout();
      await ready.report('OPENED', OPENED_AT);
      await ready.report('UPDATED', CLOSED_AT);
      expect(await kindsOf(ready.paymentId)).toEqual(['DISPUTE_OPENED']);
      await ready.report('CLOSED_WON', CLOSED_AT);
      expect(await kindsOf(ready.paymentId)).toEqual([
        'DISPUTE_CLOSED',
        'DISPUTE_OPENED',
        'PROVIDER_FACT_REFUSED',
      ]);
      await closeAll(ready.paymentId);
      await refused(ready);
    });

    test.each([
      ['UPDATED', 'CLOSED_WON'],
      ['CLOSED_WON', 'UPDATED'],
    ] as const)(
      'all reported before the capture, %s then %s in the same second: the sweep opens one such item',
      async (...stages) => {
        const ready = await withPayout(async ({ report }) => {
          await report('OPENED', OPENED_AT);
          for (const stage of stages) await report(stage, CLOSED_AT);
        });
        await sweepAfter(0);
        expect(await kindsOf(ready.paymentId)).toEqual([
          'DISPUTE_CLOSED',
          'DISPUTE_OPENED',
          'PROVIDER_FACT_REFUSED',
        ]);
        await closeAll(ready.paymentId);
        await evaluatedAgain(ready.paymentId);
        expect(await ready.stateNow()).toBe('NOT_ELIGIBLE');
      },
    );

    test('no such item without a win, or for a report dated before it', async () => {
      const won = await withPayout();
      await ended(won);
      await won.report('UPDATED', CLOSED_AT - 5);
      await won.report('FUNDS_REINSTATED', CLOSED_AT + 5);
      const lost = await withPayout();
      await ended(lost, 'CLOSED_LOST');
      await lost.report('UPDATED', CLOSED_AT + 5);
      for (const { paymentId } of [won, lost]) {
        expect(await kindsOf(paymentId)).toEqual(['DISPUTE_CLOSED', 'DISPUTE_OPENED']);
      }
    });

    test('one report that opens two items: closing only the closing one does not free the payout', async () => {
      const ready = await withPayout();
      // the closing is the first report Fixora gets of this dispute
      await ready.report('CLOSED_WON', CLOSED_AT);
      expect(await kindsOf(ready.paymentId)).toEqual(['DISPUTE_CLOSED', 'DISPUTE_OPENED']);
      await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
      await refused(ready);
      await closeAll(ready.paymentId);
      await ready.release();
      expect(await ready.stateNow()).toBe('RELEASE_PENDING');
    });

    // each is dated before the closing and agrees with it: only that it was not recorded refuses
    test.each([['names no amount, so is refused', { amount: null }, 'RECONCILIATION']] as const)(
      'a report of the same dispute that %s keeps it refused',
      async (_n, input, disposition) => {
        const ready = await withPayout();
        await ended(ready);
        expect(await ready.report('UPDATED', CLOSED_AT - 5, input)).toMatchObject({ disposition });
        await closeAll(ready.paymentId);
        await refused(ready);
      },
    );

    test('G-COM-005-8: a report of the recorded dispute that names no charge is joined to its payment by the dispute', async () => {
      const ready = await withPayout();
      await ended(ready);
      const before = await ready.report('UPDATED', CLOSED_AT - 5, { charge: null });
      expect(before).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
      await closeAll(ready.paymentId);
      // it agrees with the win: nothing is refused. One that does not is told to a person
      expect(await ready.report('UPDATED', CLOSED_AT + 5, { charge: null })).toMatchObject({
        disposition: 'KEPT',
        reconciliationItemId: expect.any(String) as string,
      });
      await refused(ready);
    });

    test('G-COM-005-8: another provider with the same reference is another dispute: its report joins no payment', async () => {
      const ready = await withPayout();
      await ended(ready);
      expect(
        await dispute(
          `${ready.evt}_other`,
          {
            reference: ready.reference,
            charge: null,
            stage: 'UPDATED',
            amount: ready.job.price,
            at: minutesFrom(CLOSED_AT + 5),
          },
          'another-provider',
        ),
      ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
      await closeAll(ready.paymentId);
      // no payment has it, so it holds every payout until a person looked (G-COM-005-7)
      expect((await appRejection(ready.release())).details).toEqual({
        precondition: 'UNMATCHED_DISPUTE_OPEN',
      });
      await quietUnmatched();
      await ready.release();
      expect(await ready.stateNow()).toBe('RELEASE_PENDING');
    });

    test('G-COM-005-8: a second win dated before the first makes an update in between contradict it: a person is told, once', async () => {
      const ready = await withPayout();
      await ended(ready);
      await ready.report('UPDATED', CLOSED_AT - 5);
      expect(await kindsOf(ready.paymentId)).not.toContain('PROVIDER_FACT_REFUSED');
      expect(await ready.report('CLOSED_WON', CLOSED_AT - 10)).toMatchObject({
        disposition: 'ALREADY_APPLIED',
        reconciliationItemId: expect.any(String) as string,
      });
      await ready.report('CLOSED_WON', CLOSED_AT - 11);
      const told = (await kindsOf(ready.paymentId)).filter((k) => k === 'PROVIDER_FACT_REFUSED');
      expect(told).toHaveLength(1);
      await closeAll(ready.paymentId);
      await refused(ready);
    });

    describe('G-COM-005-5: a second dispute, and the staff check of every dispute', () => {
      const THIRD_STAFF = randomUUID();
      const CHECKER = randomUUID();
      const secondOf = (ready: Ready) => ({ reference: `${ready.reference}b` });
      type Standing = 'OPEN' | 'WON' | 'LOST' | 'OTHER';
      const listed = (...disputes: readonly (readonly [string, Standing])[]) =>
        succeed({
          complete: true,
          disputes: disputes.map(([providerReference, standing]) => ({
            providerReference,
            standing,
            amount: usd(500n),
          })),
        });
      const ask = async (ready: Ready, userId: string = CHECKER) => {
        const { version } = await app.queries.getPaymentAsStaff(ready.paymentId);
        const asked = await inTx((tx) =>
          app.commands.checkPaymentDisputes(tx, {
            actor: person(userId),
            paymentId: ready.paymentId,
            expectedVersion: version,
            reason: 'the reports disagree',
          }),
        );
        return asked.checkFollowUp;
      };
      const check = async (ready: Ready, answer_: ScriptedOutcome<unknown>, userId?: string) => {
        fake.scripts.listDisputes.script(answer_);
        return app.disputeChecks.run(await ask(ready, userId));
      };
      const shown = async (ready: Ready) =>
        (await app.queries.getPaymentAsStaff(ready.paymentId)).dispute_check;
      /** A check during which `meanwhile` happens, after the provider answered and before the finding. */
      const during = async (
        ready: Ready,
        answer_: ScriptedOutcome<unknown>,
        meanwhile: () => Promise<unknown>,
      ) => {
        fake.scripts.listDisputes.script(answer_);
        const gateway = Object.freeze({
          ...fake.gateway,
          listDisputes: async (...args: Parameters<typeof fake.gateway.listDisputes>) => {
            const read = await fake.gateway.listDisputes(...args);
            await meanwhile();
            return read;
          },
        });
        const providers = registerPaymentProviders({ gateway, payouts: fake.payouts });
        return composeFor(db(), world, providers, { outbox }).disputeChecks.run(await ask(ready));
      };
      /** A report received now, and saved only when the returned function is called. */
      const received = async (
        ready: Pick<Ready, 'job' | 'reference' | 'charge'>,
        stage: PaymentDisputeStage,
        minutes: number,
      ) => {
        const eventId = `evt_${randomUUID().slice(0, 8)}`;
        const verified = await verifiedPaymentWebhook(
          eventId,
          paymentWebhookData({
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            providerReference: ready.reference,
            amount: ready.job.price,
            occurredAt: minutesFrom(minutes),
            dispute: { stage, disputedReference: ready.charge },
          }),
        );
        const { provider } = fake.providers;
        return async (tx: Transaction) => {
          await recordTestWebhookReceipt(tx, provider, eventId);
          return app.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
        };
      };
      /** Won, then reported lost, with every item closed: nothing but a check ends it. */
      async function inDoubt() {
        const ready = await withPayout();
        await ended(ready);
        await ready.report('CLOSED_LOST', CLOSED_AT + 5);
        await closeAll(ready.paymentId);
        await refused(ready);
        return ready;
      }

      test('a second dispute is recorded beside the first, and the payout goes only when both ended won', async () => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        expect(await ready.report('OPENED', CLOSED_AT + 5, secondOf(ready))).toMatchObject({
          disposition: 'APPLIED',
        });
        expect(ofType('dispute_opened')).toHaveLength(2);
        const staff = await app.queries.getPaymentAsStaff(ready.paymentId);
        expect(staff.state).toBe('DISPUTED');
        // opened at one instant of the test clock, so their order is not part of the claim
        expect(staff.disputes.map((d) => `${d.status} ${String(d.outcome)}`).sort()).toEqual([
          'OPENED null',
          'RESOLVED WON',
        ]);
        await closeAll(ready.paymentId);
        await refused(ready);
        await ready.report('CLOSED_WON', CLOSED_AT + 20, secondOf(ready));
        await refused(ready);
        await closeAll(ready.paymentId);
        await ready.release();
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test('an update of an open second dispute does not contradict the win of the first: nobody is told', async () => {
        const ready = await withPayout();
        await ended(ready);
        await ready.report('OPENED', CLOSED_AT + 5, secondOf(ready));
        expect(await ready.report('UPDATED', CLOSED_AT + 6, secondOf(ready))).toMatchObject({
          disposition: 'KEPT',
          reconciliationItemId: null,
        });
        expect(await kindsOf(ready.paymentId)).not.toContain('PROVIDER_FACT_REFUSED');
      });

      test('a second dispute that was lost keeps it refused, also after a check', async () => {
        const ready = await withPayout();
        await ended(ready);
        await ready.report('OPENED', CLOSED_AT + 5, secondOf(ready));
        await ready.report('CLOSED_LOST', CLOSED_AT + 20, secondOf(ready));
        await closeAll(ready.paymentId);
        await refused(ready);
        expect(
          await check(ready, listed([ready.reference, 'WON'], [`${ready.reference}b`, 'LOST'])),
        ).toBe('LOST');
        await refused(ready);
      });

      test('a changed outcome ends through the check: the provider shows it won, and another person releases', async () => {
        const ready = await inDoubt();
        const sent = appended.length;
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        // it asked about the one charge, sent nothing else, moved nothing and published nothing
        expect(fake.sentInputs('listDisputes')).toEqual([{ disputedReference: ready.charge }]);
        expect(appended.length).toBe(sent);
        const staff = await app.queries.getPaymentAsStaff(ready.paymentId);
        expect(staff.state).toBe('DISPUTED');
        expect(staff.dispute_check).toEqual({
          allows_payout: true,
          finding: 'ALL_WON',
          checked_at: expect.any(String) as string,
        });
        const refusal = await appRejection(ready.release(CHECKER));
        expect(refusal.details).toEqual({ precondition: 'SECOND_PERSON_NEEDED' });
        expect(await ready.stateNow()).toBe('HOLD');
        await ready.release(THIRD_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test.each([
        ['an update in the same second as the win', 'UPDATED', CLOSED_AT, {}],
        ['an update after the win', 'UPDATED', CLOSED_AT + 5, {}],
        ['a report that states no amount', 'UPDATED', CLOSED_AT - 5, { amount: null }],
      ] as const)('%s ends through the check', async (_name, stage, minutes, input) => {
        const ready = await withPayout();
        await ended(ready);
        await ready.report(stage, minutes, input);
        await closeAll(ready.paymentId);
        await refused(ready);
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        await ready.release(THIRD_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test.each([
        ['OPEN', (r: string) => listed([r, 'OPEN'])],
        ['LOST', (r: string) => listed([r, 'LOST'])],
        ['OTHER', (r: string) => listed([r, 'OTHER'])],
        ['UNKNOWN_DISPUTE', (r: string) => listed([r, 'WON'], [`${r}x`, 'WON'])],
        ['MISSING_DISPUTE', () => listed()],
        ['NOT_READ', () => succeed({ complete: false })],
        ['NOT_READ', () => scriptedFailure(PROVIDER_UNAVAILABLE, 'listDisputes')],
        ['NOT_READ', () => succeed({ complete: true })],
      ] as const)(
        'a check that found %s keeps the payout refused, and staff see why',
        async (finding, answer_) => {
          const ready = await inDoubt();
          expect(await check(ready, answer_(ready.reference))).toBe(finding);
          expect(await shown(ready)).toMatchObject({ finding });
          await refused(ready);
          // asked again later, when the provider shows it won
          expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
          await ready.release(THIRD_STAFF);
          expect(await ready.stateNow()).toBe('RELEASE_PENDING');
        },
      );

      test('a later check that finds a loss takes the release away again', async () => {
        const ready = await inDoubt();
        await check(ready, listed([ready.reference, 'WON']));
        await check(ready, listed([ready.reference, 'LOST']));
        await refused(ready);
      });

      test('two checks at once: the one that started last decides, whichever answers last', async () => {
        const ready = await inDoubt();
        let answerFirst: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (answerFirst = resolve));
        const started = await ask(ready);
        let first: Promise<unknown> = Promise.resolve();
        const slow = createScriptedPaymentProvider({ provider: fake.providers.provider });
        const reading = new Promise<void>((resolve) => {
          slow.scripts.listDisputes.script(listed([ready.reference, 'WON']));
          const gateway = Object.freeze({
            ...slow.gateway,
            listDisputes: async (...args: Parameters<typeof slow.gateway.listDisputes>) => {
              resolve();
              await held;
              return slow.gateway.listDisputes(...args);
            },
          });
          const providers = registerPaymentProviders({ gateway, payouts: slow.payouts });
          first = composeFor(db(), world, providers, { outbox }).disputeChecks.run(started);
        });
        await reading;
        expect(await check(ready, listed([ready.reference, 'LOST']))).toBe('LOST');
        answerFirst();
        expect(await first).toBe('ALL_WON');
        expect(await shown(ready)).toMatchObject({ finding: 'LOST' });
        await refused(ready);
      });
      test('G-COM-005-39: the clock is set back: the newer check is the latest, and a report after it is news', async () => {
        const ready = await inDoubt();
        await check(ready, listed([ready.reference, 'WON']));
        await inTx((tx) => clockWasAhead(tx, ready.paymentId));
        expect(await check(ready, listed([ready.reference, 'LOST']))).toBe('LOST');
        expect(await shown(ready)).toMatchObject({ finding: 'LOST' });
        await refused(ready);

        const other = await inDoubt();
        await check(other, listed([other.reference, 'WON']));
        await inTx((tx) => clockWasAhead(tx, other.paymentId));
        await other.report('UPDATED', CLOSED_AT + 30);
        await closeAll(other.paymentId);
        await refused(other);
      });
      test('G-COM-005-39: a check that the version before the counter makes during a deploy ends the one before it, and allows nothing itself', async () => {
        const ready = await inDoubt();
        for (const result of ['LOST', 'WON'] as const) {
          await check(ready, listed([ready.reference, 'WON']));
          await check(ready, listed([ready.reference, result]));
          await inTx((tx) => keptByOldVersion(tx, ready));
          expect(await shown(ready)).toMatchObject({ finding: 'NOT_READ', allows_payout: false });
          await refused(ready);
        }
      });
      test.each([
        ['open', 'UPDATED', 'same'],
        ['lost', 'CLOSED_LOST', 'same'],
        ['a new dispute', 'OPENED', 'second'],
        ['a new dispute, already won', 'CLOSED_WON', 'second'],
      ] as const)(
        'a report received while the provider is being read (%s): refused, although the list showed it won',
        async (_name, stage, which) => {
          const ready = await inDoubt();
          const finding = await during(ready, listed([ready.reference, 'WON']), () =>
            ready.report(stage, CLOSED_AT + 30, which === 'second' ? secondOf(ready) : {}),
          );
          // the person who asked reads why: the list did not hold still, or lacks the new dispute
          expect(finding).toBe(which === 'second' ? 'MISSING_DISPUTE' : 'NOT_READ');
          expect(await shown(ready)).toMatchObject({ finding, allows_payout: false });
          await closeAll(ready.paymentId);
          await refused(ready);
        },
      );

      test.each([
        ['UPDATED', 'KEPT', CLOSED_AT + 30],
        // dated before the win, and received only now
        ['UPDATED', 'KEPT', CLOSED_AT - 5],
        ['CLOSED_LOST', 'RECONCILIATION', CLOSED_AT + 30],
      ] as const)(
        'a report between the check and the release (%s, %s, %i): an item tells a person, and it is refused also after the item is closed, until a new check',
        async (stage, disposition, minutes) => {
          const ready = await inDoubt();
          await check(ready, listed([ready.reference, 'WON']));
          expect(await ready.report(stage, minutes)).toMatchObject({
            disposition,
            reconciliationItemId: expect.any(String) as string,
          });
          await refused(ready);
          await closeAll(ready.paymentId);
          await refused(ready);
          await check(ready, listed([ready.reference, 'WON']));
          await ready.release(THIRD_STAFF);
          expect(await ready.stateNow()).toBe('RELEASE_PENDING');
        },
      );

      test('a report received before the check and saved after it: the check did not see it, so it is refused until a new check', async () => {
        const ready = await inDoubt();
        const second = secondOf(ready).reference;
        const verified = await verifiedPaymentWebhook(
          `evt_${randomUUID().slice(0, 8)}`,
          paymentWebhookData({
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            providerReference: second,
            amount: ready.job.price,
            occurredAt: new Date(AT.getTime() + (CLOSED_AT + 30) * 60_000),
            dispute: { stage: 'CLOSED_WON', disputedReference: ready.charge },
          }),
        );
        const provider = fake.providers.provider;
        await inTx(async (tx) => {
          // the row's time is this transaction's start; the provider's list does not show it yet
          await tx.query('SELECT now()');
          expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
          await app.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
        });
        await closeAll(ready.paymentId);
        await refused(ready);
        expect(await check(ready, listed([ready.reference, 'WON'], [second, 'WON']))).toBe(
          'ALL_WON',
        );
        await ready.release(THIRD_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      // E-27 (review of #826): a payout is never refused while staff read ALL_WON and nobody is told
      test('a report during the read that contradicts nothing by its time (dated before the win): the finding says that the check does not count', async () => {
        const ready = await inDoubt();
        const told = await kindsOf(ready.paymentId);
        expect(
          await during(ready, listed([ready.reference, 'WON']), () =>
            ready.report('UPDATED', CLOSED_AT - 5),
          ),
        ).toBe('NOT_READ');
        expect(await kindsOf(ready.paymentId)).toEqual(told);
        await refused(ready);
        await check(ready, listed([ready.reference, 'WON']));
        await ready.release(THIRD_STAFF);
      });

      test('a report during the read that agrees with the win: the check counts', async () => {
        const ready = await inDoubt();
        expect(
          await during(ready, listed([ready.reference, 'WON']), () =>
            ready.report('FUNDS_REINSTATED', CLOSED_AT + 30),
          ),
        ).toBe('ALL_WON');
        expect(await shown(ready)).toMatchObject({ allows_payout: true });
        await ready.release(THIRD_STAFF);
      });

      test.each(['CLOSED_WON', 'FUNDS_REINSTATED'] as const)(
        'a report that agrees (%s), received before the check and saved after its finding: a person is told, once',
        async (stage) => {
          const ready = await inDoubt();
          const save = await received(ready, stage, CLOSED_AT + 1);
          await inTx(async (tx) => {
            // the row's time is this transaction's start
            await tx.query('SELECT now()');
            expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
            expect(await save(tx)).toMatchObject({
              reconciliationItemId: expect.any(String) as string,
            });
          });
          expect(await shown(ready)).toMatchObject({ finding: 'ALL_WON', allows_payout: false });
          // the payout is refused already, so the next one tells nobody again
          expect(await ready.report('UPDATED', CLOSED_AT + 30)).toMatchObject({
            reconciliationItemId: null,
          });
          await closeAll(ready.paymentId);
          await refused(ready);
          await check(ready, listed([ready.reference, 'WON']));
          await ready.release(THIRD_STAFF);
        },
      );

      test('the first closing of a dispute, received before the check and saved after it: its own item says only that it was won, so another one tells a person', async () => {
        const ready = await withPayout();
        await ready.report('OPENED', OPENED_AT);
        await closeAll(ready.paymentId);
        const save = await received(ready, 'CLOSED_WON', CLOSED_AT);
        await inTx(async (tx) => {
          await tx.query('SELECT now()');
          expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
          await save(tx);
        });
        const open = (await itemsOf(ready.paymentId)).filter((i) => i.status === 'OPEN');
        expect(open.map((i) => i.kind).sort()).toEqual(['DISPUTE_CLOSED', 'PROVIDER_FACT_REFUSED']);
        await closeAll(ready.paymentId);
        await refused(ready);
      });

      test('the sweep joins a report the check had seen: it takes nothing away, and nobody is told', async () => {
        const ready = await withPayout(async ({ report }) => {
          await report('OPENED', OPENED_AT);
          await report('CLOSED_WON', CLOSED_AT);
          await report('UPDATED', CLOSED_AT + 5);
        });
        const late = await eventRow(`${ready.evt}_3`);
        await failingSweep(1, lostConnection, 0, late?.id);
        expect(await sweptOf(`${ready.evt}_3`)).toBeUndefined();
        expect((await app.queries.getPaymentAsStaff(ready.paymentId)).state).toBe('DISPUTED');
        await closeAll(ready.paymentId);
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        const told = await kindsOf(ready.paymentId);
        await sweepAfter(0);
        expect(await sweptOf(`${ready.evt}_3`)).toMatchObject({ outcome: 'ALREADY_APPLIED' });
        expect(await kindsOf(ready.paymentId)).toEqual(told);
        expect(await shown(ready)).toMatchObject({ finding: 'ALL_WON', allows_payout: true });
      });

      test('the sweep joins a report the check had not seen (received before the capture, saved after the check): a person is told', async () => {
        let commit: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => (commit = resolve));
        let saving: Promise<unknown> = Promise.resolve();
        // saved before Fixora knows the hold: from then on such a report and the payment wait for each other
        const saveLate = async (send: Pick<Ready, 'job' | 'reference' | 'charge'>) => {
          const save = await received(send, 'UPDATED', CLOSED_AT + 5);
          await new Promise<void>((saved, failed) => {
            saving = inTx(async (tx) => {
              expect(await save(tx)).toMatchObject({ disposition: 'KEPT' });
              saved();
              await mayCommit;
            }).catch(failed);
          });
        };
        const ready = await withPayout(undefined, 'HOLD', saveLate);
        await ended(ready);
        await closeAll(ready.paymentId);
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        commit();
        await saving;
        const told = (await kindsOf(ready.paymentId)).length;
        await sweepAfter(0);
        const open = (await itemsOf(ready.paymentId)).filter((i) => i.status === 'OPEN');
        expect(open.map((i) => i.kind)).toEqual(['PROVIDER_FACT_REFUSED']);
        expect(await kindsOf(ready.paymentId)).toHaveLength(told + 1);
        expect(await shown(ready)).toMatchObject({ allows_payout: false });
      });

      test('a report being saved while the finding is made: the finding waits for it', async () => {
        const ready = await inDoubt();
        const save = await received(ready, 'UPDATED', CLOSED_AT - 5);
        let commit: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => (commit = resolve));
        let saving: Promise<unknown> = Promise.resolve();
        const finding = await during(ready, listed([ready.reference, 'WON']), async () => {
          await new Promise<void>((saved, failed) => {
            saving = inTx(async (tx) => {
              await save(tx);
              saved();
              await mayCommit;
            }).catch(failed);
          });
          setTimeout(commit, 500);
        });
        await saving;
        expect(finding).toBe('NOT_READ');
      });

      test('a loss reported again after a check that found it won is not silent', async () => {
        const ready = await withPayout();
        await ended(ready, 'CLOSED_LOST');
        await closeAll(ready.paymentId);
        await check(ready, listed([ready.reference, 'WON']));
        expect(await ready.report('CLOSED_LOST', CLOSED_AT)).toMatchObject({
          disposition: 'ALREADY_APPLIED',
          reconciliationItemId: expect.any(String) as string,
        });
        await closeAll(ready.paymentId);
        await refused(ready);
      });

      test('a report after the check that agrees (the money returned, the win again) refuses nothing', async () => {
        const ready = await inDoubt();
        await check(ready, listed([ready.reference, 'WON']));
        await ready.report('FUNDS_REINSTATED', CLOSED_AT + 30);
        expect(await ready.report('CLOSED_WON', CLOSED_AT + 31)).toMatchObject({
          disposition: 'ALREADY_APPLIED',
          reconciliationItemId: null,
        });
        await ready.release(THIRD_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test.each([
        ['a report that disagrees', (ready: Ready) => ready.report('UPDATED', CLOSED_AT + 30)],
        [
          'a check that finds a loss',
          (ready: Ready) => check(ready, listed([ready.reference, 'LOST'])),
        ],
        [
          'the releaser asking for a check',
          (ready: Ready) => check(ready, listed([ready.reference, 'WON']), THIRD_STAFF),
        ],
      ] as const)(
        '%s between the release and the call to the provider: nothing is sent',
        async (_name, meanwhile) => {
          const ready = await inDoubt();
          await check(ready, listed([ready.reference, 'WON']));
          const followUp = await sendOf(ready, THIRD_STAFF);
          await meanwhile(ready);
          expect(await app.payoutCalls.advance(followUp)).toMatchObject({
            kind: 'RECONCILIATION',
            reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          });
          expect(fake.scripts.createPayout.callCount).toBe(0);
        },
      );

      test('one payout is sent after a check, and a second release is refused', async () => {
        const ready = await inDoubt();
        await check(ready, listed([ready.reference, 'WON']));
        const followUp = await sendOf(ready, THIRD_STAFF);
        fake.scripts.createPayout.script(
          succeed({
            status: 'PENDING',
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            amount: null,
            occurredAt: AT,
          }),
        );
        await app.payoutCalls.advance(followUp);
        await app.payoutCalls.advance(followUp);
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect((await appRejection(ready.release(OTHER_STAFF))).code).toBe(
          'COMMERCE_INVALID_STATE_TRANSITION',
        );
      });

      // the rules of G-COM-005-9 and this check, joined: each way to send a payout knows who asked
      const pending = () =>
        succeed({
          status: 'PENDING',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amount: null,
          occurredAt: AT,
        });
      const needsAnother = async (asked: Promise<unknown>) => {
        expect((await appRejection(asked)).details).toEqual({
          precondition: 'SECOND_PERSON_NEEDED',
        });
      };

      test('G-COM-005-9 (D): a payout withheld for a contradicting report starts again after a check, never by whoever asked for it', async () => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        const first = await sendOf(ready);
        await ready.report('CLOSED_LOST', CLOSED_AT + 5);
        expect(await app.payoutCalls.advance(first)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        await closeAll(ready.paymentId, 'PROVIDER_FACT_REFUSED');
        const refusal = await appRejection(ready.startAgain(THIRD_STAFF));
        expect(refusal.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        await needsAnother(ready.startAgain(CHECKER));
        const { followUp } = await ready.startAgain(THIRD_STAFF);
        if (followUp === undefined) throw new Error('no follow-up');
        fake.scripts.createPayout.script(pending());
        expect((await app.payoutCalls.advance(followUp)).kind).toBe('WAITING');
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test.each([
        ['another person', CHECKER],
        ['the person who released', STAFF],
      ] as const)(
        'G-COM-005-9, G-COM-005-23: "send again" after a check that %s asked for: a third person sends it once',
        async (_who, checker) => {
          const ready = await withPayout();
          const first = await sendOf(ready, STAFF);
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
          await app.payoutCalls.advance(first);
          await ended(ready);
          await closeAll(ready.paymentId, 'DISPUTE_OPENED');
          await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
          expect(await check(ready, listed([ready.reference, 'WON']), checker)).toBe('ALL_WON');
          await needsAnother(ready.repeat(checker));
          await needsAnother(ready.repeat(STAFF));
          // nobody starts it again under a new id, as the first request may have arrived
          expect((await appRejection(ready.startAgain(THIRD_STAFF))).details).toEqual({
            precondition: 'EARLIER_REQUEST_UNDECIDED',
          });
          const { followUp } = await ready.repeat(THIRD_STAFF);
          if (followUp === undefined) throw new Error('no follow-up');
          expect(followUp.operationId).toBe(first.operationId);
          fake.scripts.createPayout.script(pending());
          expect((await app.payoutCalls.advance(followUp)).kind).toBe('WAITING');
          await app.payoutCalls.advance(followUp);
          expect(fake.scripts.createPayout.callCount).toBe(2);
        },
      );

      test('G-COM-005-23: the releaser closed the item but has not committed: the press still sees it open and is refused', async () => {
        const ready = await withPayout();
        const first = await sendOf(ready, STAFF);
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
        await app.payoutCalls.advance(first);
        await ended(ready);
        await closeAll(ready.paymentId, 'DISPUTE_OPENED');
        const item = (await itemsOf(ready.paymentId)).find(
          (one) => one.kind === 'DISPUTE_CLOSED' && one.status === 'OPEN',
        );
        await inTx(async (tx) => {
          await closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: ready.paymentId,
            reconciliationItemId: item?.id ?? '',
            reason: 'looked at with the provider',
            expectedVersion: 1,
          });
          expect((await appRejection(ready.repeat(THIRD_STAFF))).code).toBe(
            'COMMERCE_PAYOUT_NOT_ELIGIBLE',
          );
        });
        // committed: a press now comes after the judgement
        const { followUp } = await ready.repeat(THIRD_STAFF);
        if (followUp === undefined) throw new Error('no follow-up');
        fake.scripts.createPayout.script(pending());
        expect((await app.payoutCalls.advance(followUp)).kind).toBe('WAITING');
        expect(fake.scripts.createPayout.callCount).toBe(2);
      });

      test('G-COM-005-23: the releaser asks for another check between the press and the send: nothing goes out', async () => {
        const ready = await withPayout();
        const first = await sendOf(ready, STAFF);
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
        await app.payoutCalls.advance(first);
        await ended(ready);
        await closeAll(ready.paymentId, 'DISPUTE_OPENED');
        await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
        expect(await check(ready, listed([ready.reference, 'WON']), STAFF)).toBe('ALL_WON');
        const { followUp } = await ready.repeat(THIRD_STAFF);
        if (followUp === undefined) throw new Error('no follow-up');
        expect(await check(ready, listed([ready.reference, 'WON']), STAFF)).toBe('ALL_WON');
        expect((await app.payoutCalls.advance(followUp)).kind).toBe('RECONCILIATION');
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      // the rules of G-COM-002-20 part 2 and this check, joined
      /** A payout the provider reports itself; only the payout's own data names our request. */
      const namedReport = async (
        ready: Ready,
        request: string,
        outcome: 'CONFIRMED' | 'DECLINED',
      ) => {
        const { provider } = fake.providers;
        const eventId = `evt_${randomUUID().slice(0, 8)}`;
        const verified = await verifiedPaymentWebhook(
          eventId,
          paymentWebhookData({
            subject: 'PAYOUT_PAID',
            outcome,
            providerReference: `po_unknown_${ready.payoutId.slice(0, 8)}`,
            amount: outcome === 'CONFIRMED' ? ready.job.price : null,
            occurredAt: minutesFrom(outcome === 'CONFIRMED' ? 1 : 2),
            named: { request, account: `acct_${ready.job.payeeOrganizationId.slice(0, 12)}` },
          }),
        );
        return inTx(async (tx) => {
          await recordTestWebhookReceipt(tx, provider, eventId);
          return app.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
        });
      };

      test('G-COM-002-20: after a check that found it won, a payout report that only names our request stops a start again, also once that payout is reported failed', async () => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        const first = await sendOf(ready);
        await ready.report('CLOSED_LOST', CLOSED_AT + 5);
        await app.payoutCalls.advance(first);
        await closeAll(ready.paymentId, 'PROVIDER_FACT_REFUSED');
        await namedReport(ready, first.operationId, 'CONFIRMED');
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        const undecided = async () => {
          expect((await appRejection(ready.startAgain(THIRD_STAFF))).details).toEqual({
            precondition: 'EARLIER_REQUEST_UNDECIDED',
          });
        };
        await undecided();
        // Fixora never sent the request, so any report about it is unexplained: a person looks first
        await namedReport(ready, first.operationId, 'DECLINED');
        await undecided();
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      test('G-COM-002-20: after a check that found it won, a payout report that only names our request still stops "send again"', async () => {
        const ready = await withPayout();
        const first = await sendOf(ready, STAFF);
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
        await app.payoutCalls.advance(first);
        await ended(ready);
        await closeAll(ready.paymentId, 'DISPUTE_OPENED');
        await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
        await namedReport(ready, first.operationId, 'CONFIRMED');
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        expect((await appRejection(ready.repeat(THIRD_STAFF))).details).toEqual({
          precondition: 'PROVIDER_REPORTED',
        });
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test('G-COM-005-13: withdrawing a refund that was never sent ends the refund alone: the dispute stays as doubtful as it was, and its items stay open', async () => {
        const ready = await withPayout();
        const asked = await askRefund(ready.paymentId, 500n);
        // as a server before G-COM-005-6 closed it: the request is over and nothing was sent
        const itemId = randomUUID();
        await inTx(async (tx) => {
          await tx.query(
            `INSERT INTO commerce.reconciliation_items
               (id, kind, payment_id, currency, difference_minor, detected_at)
             VALUES ($1, 'WORK_ORDER_NOT_CHARGEABLE', $2, 'USD', 0, $3)`,
            [itemId, ready.paymentId, world.now],
          );
          await tx.query(
            `UPDATE commerce.provider_call_intents
                SET resolution = 'RECONCILIATION', resolved_at = $3, reconciliation_item_id = $2
              WHERE operation_id = $1`,
            [followUpOf(asked).operationId, itemId, world.now],
          );
        });
        await ended(ready);
        await ready.report('CLOSED_LOST', CLOSED_AT + 5);
        const { version } = await app.queries.getPaymentAsStaff(ready.paymentId);
        await inTx((tx) =>
          app.commands.withdrawUnsentRefund(tx, {
            actor: person(THIRD_STAFF),
            paymentId: ready.paymentId,
            refundId: String(asked.data.refund_id),
            expectedVersion: version,
            reason: 'it was never sent',
          }),
        );
        const staff = await app.queries.getPaymentAsStaff(ready.paymentId);
        expect(staff.state).toBe('DISPUTED');
        expect(staff.refunds).toMatchObject([{ failed_at: expect.any(String) as string }]);
        const open = (await itemsOf(ready.paymentId)).filter((item) => item.status === 'OPEN');
        expect(open.map((item) => item.kind).sort()).toEqual([
          'DISPUTE_CLOSED',
          'DISPUTE_OPENED',
          'PROVIDER_FACT_REFUSED',
        ]);
        await closeAll(ready.paymentId);
        // G-COM-005-28: the withdrawn refund gave nothing back, so only the dispute refuses
        await refused(ready, ['PAYMENT_NOT_CAPTURED', 'DISPUTE_RECORDED']);
        // the check ends the doubt about the dispute, and nothing else is left
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        // who withdrew a refund judged no dispute
        const judged = (userId: string) =>
          inTx((tx) => reconciliationRepository.closedDisputeItem(tx, ready.paymentId, userId));
        expect(await judged(THIRD_STAFF)).toBe(false);
        expect(await judged(CHECKER)).toBe(true);
        // so that person may release the payout, and it is asked for once
        expect((await sendOf(ready, THIRD_STAFF)).operationId).toEqual(expect.any(String));
      });

      test.each([
        ['was never tried', 0, 'PROVIDER_CALL_NOT_SENT'],
        ['was tried once and not taken', 1, 'PROVIDER_NOT_APPLIED'],
      ])(
        'G-COM-002-26: a check that finds every dispute won frees no waiting refund that %s, and the payout stays refused for that refund (G-COM-005-28)',
        async (_name, tries, told) => {
          const ready = await withPayout();
          const asked = followUpOf(await askRefund(ready.paymentId, 500n));
          if (tries > 0) {
            fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
            await app.providerCalls.advance(asked);
          }
          await ended(ready);
          // the item of the refund itself closes only once its request is over
          await closeAll(ready.paymentId, 'DISPUTE_OPENED');
          await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
          expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
          expect(await app.providerCalls.advance(asked)).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: true,
          });
          expect(fake.scripts.refund.callCount).toBe(tries);
          const open = (await itemsOf(ready.paymentId)).filter((item) => item.status === 'OPEN');
          expect(open.map((item) => item.kind)).toEqual([told]);
          await refused(ready, ['REFUND_RECORDED']);
          // refused for its state, which is final: no report is left to be dealt with
          expect((await appRejection(askRefund(ready.paymentId, 500n))).code).toBe(
            'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
          );
        },
      );

      test('G-COM-002-26: a refund that was paid while the dispute was being reported: after a check that finds it won, the payout stays refused', async () => {
        const ready = await withPayout();
        const asked = followUpOf(await askRefund(ready.paymentId, 500n));
        fake.scripts.refund.script(answer('SUCCEEDED', `re_${ready.reference}`, usd(500n)));
        const { gateway, payouts } = fake.providers;
        const providers = registerPaymentProviders({
          gateway: Object.freeze({
            ...gateway,
            refund: async (...args: Parameters<typeof gateway.refund>) => {
              await ready.report('OPENED', OPENED_AT);
              return gateway.refund(...args);
            },
          }),
          payouts,
        });
        await composeFor(db(), world, providers, { outbox }).providerCalls.advance(asked);
        await ready.report('CLOSED_WON', CLOSED_AT);
        await closeAll(ready.paymentId);
        expect(await check(ready, listed([ready.reference, 'WON']))).toBe('ALL_WON');
        // that money did go out, whatever the refund's own record says (G-COM-005-28 must not free it)
        await refused(ready, ['REFUND_RECORDED']);
        // two people record it from the provider's record, and it stays refused for that refund
        const providerRefund = `re_${ready.reference}`;
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'REFUND',
            status: 'SUCCEEDED',
            providerReference: providerRefund,
            amount: usd(500n),
            occurredAt: AT,
          }),
        );
        fake.scripts.listRefunds.script(
          succeed({
            complete: true,
            refunds: [
              { providerReference: providerRefund, status: 'SUCCEEDED', amount: usd(500n) },
            ],
          }),
        );
        const settle = async (userId: string, action: 'READ' | 'CONFIRM') => {
          const { version, intents } = await app.queries.getPaymentAsStaff(ready.paymentId);
          const request = intents.find((i) => i.operation_id === asked.operationId);
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(userId),
              paymentId: ready.paymentId,
              operationId: asked.operationId,
              action,
              reason: 'the provider shows it as paid',
              expectedVersion: version,
              ...(action === 'READ' ? {} : { providerReadId: request?.provider_read?.id }),
            }),
          );
        };
        const read = await settle(CHECKER, 'READ');
        await app.providerCalls.advance(followUpOf(read), { resolverUserId: CHECKER });
        expect((await appRejection(settle(CHECKER, 'CONFIRM'))).details).toEqual({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await settle(OTHER_STAFF, 'CONFIRM');
        expect(await app.queries.getPaymentAsStaff(ready.paymentId)).toMatchObject({
          state: 'DISPUTED',
          refunds: [{ status: 'COMPLETED' }],
        });
        await refused(ready, ['REFUND_RECORDED']);
        expect(fake.scripts.refund.callCount).toBe(1);
      });

      test('G-COM-005-12: a dispute that waited for a charge recorded from the provider’s record joins it, and the check asks about that charge', async () => {
        await drainCaptures();
        const job = seedJob(world);
        const { charge, reference, report } = reports(job);
        const paymentId = await authorized(job, charge);
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        const versionNow = async () => (await app.queries.getPaymentAsStaff(paymentId)).version;
        const beforeCharge = await versionNow();
        const charged = followUpOf(
          await inTx((tx) =>
            app.commands.capturePayment(tx, {
              reason: 'the work is done',
              actor: person(STAFF),
              paymentId,
              expectedVersion: beforeCharge,
            }),
          ),
        );
        fake.scripts.capture.script(
          succeed({
            status: 'DECLINED',
            providerReference: charge,
            amount: null,
            occurredAt: AT,
          }),
        );
        await app.providerCalls.advance(charged);
        await report('OPENED', OPENED_AT);
        await report('CLOSED_WON', CLOSED_AT);
        const checkNow = async () => {
          const expectedVersion = await versionNow();
          return inTx((tx) =>
            app.commands.checkPaymentDisputes(tx, {
              actor: person(CHECKER),
              paymentId,
              expectedVersion,
              reason: 'test',
            }),
          );
        };
        // nothing is recorded as charged yet: no dispute of this payment, so nothing to check
        expect((await appRejection(checkNow())).details).toEqual({ reason: 'NOT_DISPUTED' });
        const reconcile = async (action: 'READ' | 'CONFIRM', providerReadId?: string) => {
          const expectedVersion = await versionNow();
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(STAFF),
              paymentId,
              operationId: charged.operationId,
              action,
              reason: 'looked at the provider',
              expectedVersion,
              ...(providerReadId === undefined ? {} : { providerReadId }),
            }),
          );
        };
        fake.scripts.getPaymentStatus.script(captureRead(job, charge));
        await app.providerCalls.advance(followUpOf(await reconcile('READ')), {
          resolverUserId: STAFF,
        });
        const read = (await app.queries.getPaymentAsStaff(paymentId)).intents.find(
          (i) => i.operation_id === charged.operationId,
        )?.provider_read;
        expect(read?.found).toBe('SUCCEEDED');
        await reconcile('CONFIRM', String(read?.id));
        await sweepAfter(0);
        const staff = await app.queries.getPaymentAsStaff(paymentId);
        expect(staff.state).toBe('DISPUTED');
        expect(staff.disputes).toMatchObject([{ status: 'RESOLVED', outcome: 'WON' }]);
        fake.scripts.listDisputes.script(listed([reference, 'WON']));
        expect(await app.disputeChecks.run((await checkNow()).checkFollowUp)).toBe('ALL_WON');
        expect(fake.sentInputs('listDisputes')).toEqual([{ disputedReference: charge }]);
      });

      test('G-COM-005-15: a dispute about a wrong hold that was ended is no dispute of that payment: nothing to check, and a person is told', async () => {
        const job = seedJob(world);
        const { charge, evt, report } = reports(job);
        await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
        const { payment } = (
          await inTx((tx) =>
            app.commands.createPayment(tx, {
              actor: person(job.payerUserId),
              workOrderId: job.workOrderId,
            }),
          )
        ).data;
        const versionNow = async () => (await app.queries.getPaymentAsStaff(payment.id)).version;
        const held = followUpOf(
          await inTx((tx) =>
            app.commands.authorizePayment(tx, {
              actor: person(job.payerUserId),
              paymentId: payment.id,
              expectedVersion: payment.version,
              paymentMethodReference: 'pm_test_1',
            }),
          ),
        );
        fake.scripts.authorize.script(answer('SUCCEEDED', charge, usd(job.price.amountMinor - 1n)));
        await app.providerCalls.advance(held);
        const reconcile = async (action: 'READ' | 'CONFIRM', providerReadId?: string) => {
          const expectedVersion = await versionNow();
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(STAFF),
              paymentId: payment.id,
              operationId: held.operationId,
              action,
              reason: 'looked at the provider',
              expectedVersion,
              ...(providerReadId === undefined ? {} : { providerReadId }),
            }),
          );
        };
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'CAPTURE',
            status: 'DECLINED',
            providerReference: charge,
            amount: null,
            occurredAt: AT,
          }),
        );
        await app.providerCalls.advance(followUpOf(await reconcile('READ')), {
          resolverUserId: STAFF,
        });
        const read = (await app.queries.getPaymentAsStaff(payment.id)).intents[0]?.provider_read;
        await reconcile('CONFIRM', String(read?.id));
        const over = await app.queries.getPaymentAsStaff(payment.id);
        expect(over.state).toBe('AUTH_FAILED');

        await report('OPENED', OPENED_AT);
        await sweepAfter(24 * 60 + 1);
        const after = await app.queries.getPaymentAsStaff(payment.id);
        expect(after).toMatchObject({ state: over.state, version: over.version, disputes: [] });
        expect(await unmatchedOf([`${evt}_1`])).toHaveLength(1);
        const refusal = await appRejection(
          inTx((tx) =>
            app.commands.checkPaymentDisputes(tx, {
              actor: person(CHECKER),
              paymentId: payment.id,
              expectedVersion: over.version,
              reason: 'test',
            }),
          ),
        );
        expect(refusal.details).toEqual({ reason: 'NOT_DISPUTED' });
        expect(fake.scripts.listDisputes.callCount).toBe(0);
      });

      test('who may ask: never the payer or a member of the paid company; only for a disputed payment, at its version, with a reason', async () => {
        const ready = await inDoubt();
        const { version } = await app.queries.getPaymentAsStaff(ready.paymentId);
        const asked = (input: Record<string, unknown>) =>
          appRejection(
            inTx((tx) =>
              app.commands.checkPaymentDisputes(tx, {
                actor: person(CHECKER),
                paymentId: ready.paymentId,
                expectedVersion: version,
                reason: 'the reports disagree',
                ...input,
              }),
            ),
          );
        const member = randomUUID();
        world.memberships.set(member, [ready.job.payeeOrganizationId]);
        for (const userId of [ready.job.payerUserId, member]) {
          expect((await asked({ actor: person(userId) })).code).toBe(
            'COMMERCE_ACTOR_NOT_PERMITTED',
          );
        }
        expect((await asked({ expectedVersion: version - 1 })).code).toBe('VERSION_CONFLICT');
        expect((await asked({ reason: '' })).code).toBe('COMMERCE_REQUEST_INVALID');
        const paymentId = await captured(seedJob(world), refs().charge);
        const plain = await app.queries.getPaymentAsStaff(paymentId);
        const refusal = await asked({ paymentId, expectedVersion: plain.version });
        expect(refusal.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
        expect(refusal.details).toEqual({ reason: 'NOT_DISPUTED' });
        expect(await app.disputeChecks.run({ paymentId, askedByUserId: CHECKER })).toBeUndefined();
        expect(fake.scripts.listDisputes.callCount).toBe(0);
      });

      test('no provider reference in the staff view, the audit row or the log', async () => {
        const ready = await inDoubt();
        const logged = createMemorySink();
        app = composeFor(db(), world, fake.providers, { outbox, logSink: logged });
        const asked = await check(
          ready,
          listed([ready.reference, 'WON'], [`${ready.reference}x`, 'OPEN']),
        );
        expect(asked).toBe('UNKNOWN_DISPUTE');
        await check(ready, scriptedFailure(PROVIDER_UNAVAILABLE, 'listDisputes'));
        const audit = (await readAuditEvents(db(), { actorId: CHECKER })).filter(
          (row) => row.resource_id === ready.paymentId,
        );
        expect(audit.map((row) => row.action)).toEqual([
          'payment.dispute.check',
          'payment.dispute.check',
        ]);
        const kept = await rows('SELECT * FROM commerce.dispute_checks WHERE payment_id = $1', [
          ready.paymentId,
        ]);
        expect(kept).toHaveLength(2);
        const written = JSON.stringify([
          await app.queries.getPaymentAsStaff(ready.paymentId),
          audit,
          kept.map((row) => ({ ...(row as object) })),
          logged.records,
        ]);
        expect(written).not.toContain(ready.reference);
        expect(written).not.toContain(ready.charge);
      });

      test('a kept check never changes and is never deleted', async () => {
        const ready = await inDoubt();
        await check(ready, listed([ready.reference, 'LOST']));
        for (const sql of [
          "UPDATE commerce.dispute_checks SET finding = 'ALL_WON' WHERE payment_id = $1",
          'DELETE FROM commerce.dispute_checks WHERE payment_id = $1',
        ]) {
          await expect(rows(sql, [ready.paymentId])).rejects.toThrow();
        }
        expect(await shown(ready)).toMatchObject({ finding: 'LOST' });
      });
    });

    test('a refund asked before the dispute still refuses it, for the refund alone', async () => {
      const ready = await withPayout();
      await askRefund(ready.paymentId, 500n);
      await ended(ready);
      await closeAll(ready.paymentId);
      await refused(ready, ['REFUND_RECORDED']);
    });

    test('a dispute joined by the sweep and won: evaluated eligible; a contradicting report before the release refuses it', async () => {
      const ready = await withPayout(async ({ report }) => {
        await report('OPENED', OPENED_AT);
      });
      await sweepAfter(0);
      expect(await ready.report('CLOSED_WON', CLOSED_AT)).toMatchObject({ disposition: 'APPLIED' });
      expect(await evaluatedAgain(ready.paymentId)).toMatchObject({
        eligible: false,
        reasons: BOTH,
      });
      await closeAll(ready.paymentId);
      expect(await evaluatedAgain(ready.paymentId)).toMatchObject({ eligible: true, reasons: [] });
      expect(await ready.stateNow()).toBe('HOLD');
      await ready.report('CLOSED_LOST', CLOSED_AT + 5);
      await refused(ready);
    });

    test.each([
      'its receipt is lost',
      'its receipt is lost, and it names another dispute',
      'the sweep failed five times',
    ] as const)(
      'one early report that was never applied (%s) keeps it refused after its item is closed',
      async (why) => {
        const lost = why !== 'the sweep failed five times';
        const ready = await withPayout(async ({ report, reference }) => {
          await report('OPENED', OPENED_AT, {
            receipt: !lost,
            reference: why.endsWith('another dispute') ? `${reference}b` : reference,
          });
        });
        const eventId = `${ready.evt}_1`;
        const id = (await eventRow(eventId))?.id;
        if (lost) await sweepAfter(0);
        else {
          for (let run = 0; run < 5; run += 1) {
            await failingSweep(1, lostConnection, run * 30, id);
          }
        }
        expect(await sweptOf(eventId)).toMatchObject({ outcome: 'AWAITING_PERSON' });
        expect(await ready.report('CLOSED_WON', CLOSED_AT)).toMatchObject({
          disposition: 'APPLIED',
        });
        await closeAll(ready.paymentId);
        expect(await evaluatedAgain(ready.paymentId)).toMatchObject({
          eligible: false,
          reasons: BOTH,
        });
      },
    );

    test.each([
      ['another outcome', 'CLOSED_LOST', 'same'],
      ['a second dispute', 'OPENED', 'second'],
      ['an update dated after the closing', 'UPDATED', 'same'],
    ] as const)(
      '%s between the release and the call to the provider: nothing is sent and a person gets an item',
      async (_name, stage, which) => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        const followUp = await sendOf(ready);
        await ready.report(stage, CLOSED_AT + 5, {
          reference: which === 'second' ? `${ready.reference}b` : ready.reference,
        });
        expect(await app.payoutCalls.advance(followUp)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
      },
    );

    test.each([false, true])(
      'a retry of a failed payout reads the dispute again (contradicted meanwhile: %s)',
      async (contradicted) => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId);
        const followUp = await sendOf(ready);
        fake.scripts.createPayout.script(
          succeed({
            status: 'DECLINED',
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            amount: null,
            occurredAt: AT,
          }),
        );
        await app.payoutCalls.advance(followUp);
        expect(await ready.stateNow()).toBe('FAILED');
        if (contradicted) {
          await ready.report('CLOSED_LOST', CLOSED_AT + 5);
          await closeAll(ready.paymentId);
          const refusal = await appRejection(ready.retry());
          expect(refusal.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
          expect(refusal.details).toEqual({ reasons: BOTH });
          expect(await ready.stateNow()).toBe('FAILED');
        } else {
          await ready.retry();
          expect(await ready.stateNow()).toBe('RELEASE_PENDING');
        }
        expect(fake.scripts.createPayout.callCount).toBe(1);
      },
    );

    test('G-COM-005-9 (D): a payout withheld for a dispute starts again once the contractor won, by another person than the one who closed the alerts', async () => {
      const ready = await withPayout();
      const first = await sendOf(ready);
      await ready.report('OPENED', OPENED_AT);
      expect(await app.payoutCalls.advance(first)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      const notEligible = async () => {
        expect((await appRejection(ready.startAgain())).code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      };
      await notEligible();
      expect(await ready.report('CLOSED_WON', CLOSED_AT)).toMatchObject({ disposition: 'APPLIED' });
      // won, but the alerts are still open
      await notEligible();
      await closeAll(ready.paymentId, 'DISPUTE_OPENED');
      await closeAll(ready.paymentId, 'DISPUTE_CLOSED');
      expect((await appRejection(ready.startAgain(OTHER_STAFF))).details).toEqual({
        precondition: 'SECOND_PERSON_NEEDED',
      });
      const { followUp } = await ready.startAgain();
      if (followUp === undefined) throw new Error('no follow-up');
      expect(fake.scripts.createPayout.callCount).toBe(0);
      fake.scripts.createPayout.script(
        succeed({
          status: 'PENDING',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amount: null,
          occurredAt: AT,
        }),
      );
      expect((await app.payoutCalls.advance(followUp)).kind).toBe('WAITING');
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    // G-COM-005-4 (part-owner's answer of 2026-12-24): whoever closed an item about a dispute of the
    // payment sends neither its payout nor a retry of it
    describe('G-COM-005-4: two people', () => {
      const THIRD_STAFF = randomUUID();
      const secondPerson = async (asked: Promise<unknown>) => {
        const refusal = await appRejection(asked);
        expect(refusal.code).toBe('COMMERCE_PRECONDITION_NOT_MET');
        // which rule, and nobody's name or id
        expect(refusal.details).toEqual({ precondition: 'SECOND_PERSON_NEEDED' });
      };
      const evaluated = async (ready: Ready) => {
        if ((await ready.stateNow()) === 'NOT_ELIGIBLE') {
          expect(await evaluatedAgain(ready.paymentId)).toMatchObject({ eligible: true });
        }
        expect(await ready.stateNow()).toBe('HOLD');
      };

      test.each([
        ['DISPUTE_OPENED', ended],
        ['DISPUTE_CLOSED', ended],
        [
          'PROVIDER_FACT_REFUSED',
          async (ready: Ready) => {
            expect(await ready.report('OPENED', OPENED_AT, { amount: null })).toMatchObject({
              disposition: 'RECONCILIATION',
            });
          },
        ],
      ] as const)(
        'whoever closed a %s item is refused the release; another person releases',
        async (kind, reported) => {
          const ready = await withPayout();
          await reported(ready);
          await closeAll(ready.paymentId, kind, STAFF);
          await closeAll(ready.paymentId);
          await evaluated(ready);
          await secondPerson(ready.release(STAFF));
          expect(await ready.stateNow()).toBe('HOLD');
          await ready.release(THIRD_STAFF);
          expect(await ready.stateNow()).toBe('RELEASE_PENDING');
        },
      );

      test('whoever closed a DISPUTE_NOT_RECORDED item is refused the release; another person releases', async () => {
        const ready = await withPayout(async ({ report }) => {
          await report('OPENED', OPENED_AT, { receipt: false });
        });
        await sweepAfter(0);
        const open = (await itemsOf(ready.paymentId)).map((item) => item.kind);
        expect(open).toEqual(['DISPUTE_NOT_RECORDED']);
        await closeAll(ready.paymentId, 'DISPUTE_NOT_RECORDED', STAFF);
        await evaluated(ready);
        await secondPerson(ready.release(STAFF));
        await ready.release(OTHER_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test('two items closed by two people: each is refused, a third person releases', async () => {
        const ready = await withPayout();
        await ended(ready);
        await closeAll(ready.paymentId, 'DISPUTE_OPENED', STAFF);
        await closeAll(ready.paymentId, 'DISPUTE_CLOSED', OTHER_STAFF);
        await secondPerson(ready.release(STAFF));
        await secondPerson(ready.release(OTHER_STAFF));
        await ready.release(THIRD_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test('an item about something else, or about another payment, refuses nobody', async () => {
        const other = await withPayout();
        await ended(other);
        await closeAll(other.paymentId, undefined, STAFF);
        const ready = await withPayout();
        await inTx((tx) =>
          reconciliationRepository.createReconciliationItem(tx, {
            id: randomUUID(),
            kind: 'PROVIDER_FACT_REFUSED',
            paymentId: ready.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          }),
        );
        await closeAll(ready.paymentId, undefined, STAFF);
        await ready.release(STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      /**
       * G-COM-004-9 (review of #772): the dispute waited a day for its charge, so its item names no
       * payment. The capture then arrived, the dispute was joined, and the homeowner lost it.
       */
      async function endedAfterUnmatched(closedEarly: boolean, closer: string) {
        const early: string[] = [];
        const ready = await withPayout(async ({ report, evt }) => {
          await report('OPENED', OPENED_AT);
          early.push(`${evt}_1`);
          await sweepAfter(DAY);
          if (closedEarly) await closeUnmatched((await unmatchedOf(early))[0], closer);
        });
        await sweepAfter(0);
        await ready.report('CLOSED_WON', CLOSED_AT);
        await closeAll(ready.paymentId, undefined, OTHER_STAFF);
        if (!closedEarly) {
          // the payment's own items are closed; the item without a payment still holds the payout
          expect(await evaluatedAgain(ready.paymentId)).toMatchObject({ eligible: false });
          await closeUnmatched((await unmatchedOf(early))[0], closer);
        }
        expect((await unmatchedOf(early)).map((item) => item.status)).toEqual(['RESOLVED']);
        await evaluated(ready);
        return ready;
      }

      test.each([
        ['before the charge arrived', true],
        ['last, after the dispute ended', false],
      ] as const)(
        'whoever closed the UNMATCHED_DISPUTE item %s is refused the release and a retry; another person does both',
        async (_when, closedEarly) => {
          const ready = await endedAfterUnmatched(closedEarly, STAFF);
          await secondPerson(ready.release(STAFF));
          expect(await ready.stateNow()).toBe('HOLD');
          const followUp = await sendOf(ready, THIRD_STAFF);
          fake.scripts.createPayout.script(
            succeed({
              status: 'DECLINED',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              amount: null,
              occurredAt: AT,
            }),
          );
          await app.payoutCalls.advance(followUp);
          expect(await ready.stateNow()).toBe('FAILED');
          await secondPerson(ready.retry(STAFF));
          await ready.retry(THIRD_STAFF);
          expect(await ready.stateNow()).toBe('RELEASE_PENDING');
        },
      );

      test('an UNMATCHED_DISPUTE item closed by the releaser between the release and the call: nothing is sent', async () => {
        const ready = await withPayout();
        const followUp = await sendOf(ready, STAFF);
        await ended(ready);
        await closeAll(ready.paymentId, undefined, OTHER_STAFF);
        // no path opens this item once the charge is recorded, so the test writes it
        const report = await eventRow(`${ready.evt}_1`);
        const item = await inTx((tx) =>
          reconciliationRepository.createReconciliationItem(tx, {
            id: randomUUID(),
            kind: 'UNMATCHED_DISPUTE',
            providerEventId: report?.id ?? '',
            difference: usd(0n),
            detectedAt: world.now,
          }),
        );
        await closeUnmatched(item, STAFF);
        expect(await app.payoutCalls.advance(followUp)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      describe('G-COM-005-7, option C: while a dispute matches no payment, no payout is sent', () => {
        const STOPPED = { precondition: 'UNMATCHED_DISPUTE_OPEN' };
        const NOT_SENT = {
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        };
        /** A dispute of a charge that Fixora does not know; `look`: a person closes its item. */
        const unknownDispute = () => {
          const { charge, reference, evt } = refs();
          return {
            report: (beforeCommit?: () => Promise<void>) =>
              dispute(
                evt,
                { reference, charge, stage: 'OPENED', amount: usd(500n) },
                undefined,
                true,
                beforeCommit,
              ),
            look: async () => {
              await sweepAfter(11);
              await closeUnmatched((await unmatchedOf([evt]))[0], OTHER_STAFF);
            },
          };
        };
        const stopped = async (asked: Promise<unknown>) => {
          expect((await appRejection(asked)).details).toEqual(STOPPED);
        };
        const calls = () => fake.scripts.createPayout.callCount;
        const pays = async (result: { readonly followUp?: PayoutFollowUp }, sends: number) => {
          if (result.followUp === undefined) throw new Error('no follow-up');
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              amount: null,
              occurredAt: AT,
            }),
          );
          expect((await app.payoutCalls.advance(result.followUp)).kind).toBe('WAITING');
          expect(calls()).toBe(sends);
        };
        const waitsForLock = () =>
          vi.waitFor(
            async () => {
              const [found] = await rows<{ waits: boolean }>(
                `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                   AND wait_event = 'advisory' AND query LIKE '%commerce.dispute-reports%') AS waits`,
              );
              expect(found?.waits).toBe(true);
            },
            { timeout: 20_000, interval: 50 },
          );

        test('reported between the release and the send: nothing is sent; once a person looked, the payout is started again and paid once', async () => {
          const ready = await withPayout();
          const first = await sendOf(ready);
          const unknown = unknownDispute();
          await unknown.report();
          expect(await app.payoutCalls.advance(first)).toMatchObject(NOT_SENT);
          // neither the same request again nor a sweep sends it
          expect((await app.payoutCalls.advance(first)).kind).toBe('RESOLVED');
          await app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 60 * 60_000) });
          await stopped(ready.startAgain());
          expect(calls()).toBe(0);
          await unknown.look();
          await pays(await ready.startAgain(), 1);
        });

        test('a retry of a failed payout waits too, and goes on afterwards', async () => {
          const ready = await withPayout();
          fake.scripts.createPayout.script(
            succeed({
              status: 'DECLINED',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              amount: null,
              occurredAt: AT,
            }),
          );
          await app.payoutCalls.advance(await sendOf(ready));
          expect(await ready.stateNow()).toBe('FAILED');
          const unknown = unknownDispute();
          await unknown.report();
          await stopped(ready.retry());
          expect(await ready.stateNow()).toBe('FAILED');
          await unknown.look();
          await pays(await ready.retry(), 2);
        });

        test('"send again" waits too, at the press and before the send; asked again afterwards it goes out once', async () => {
          const ready = await withPayout();
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
          await app.payoutCalls.advance(await sendOf(ready, STAFF));
          const one = unknownDispute();
          await one.report();
          await stopped(ready.repeat(THIRD_STAFF));
          await one.look();
          const { followUp } = await ready.repeat(THIRD_STAFF);
          if (followUp === undefined) throw new Error('no follow-up');
          const other = unknownDispute();
          await other.report();
          expect(await app.payoutCalls.advance(followUp)).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: true,
          });
          expect(calls()).toBe(1);
          await other.look();
          await pays(await ready.repeat(THIRD_STAFF), 2);
        });

        test('a report being saved while the send is claimed: the claim waits for it and sends nothing', async () => {
          const ready = await withPayout();
          const first = await sendOf(ready);
          const unknown = unknownDispute();
          let begin = (): void => undefined;
          // asked for here, because a send never runs inside another transaction
          const sending = new Promise<void>((resolve) => {
            begin = resolve;
          }).then(() => app.payoutCalls.advance(first));
          await unknown.report(async () => {
            begin();
            await waitsForLock();
          });
          expect(await sending).toMatchObject(NOT_SENT);
          expect(calls()).toBe(0);
          await unknown.look();
          await pays(await ready.startAgain(), 1);
        });

        test('a report that comes once the send is claimed waits for the claim: that payout goes on, the next one does not', async () => {
          const ready = await withPayout();
          const first = await sendOf(ready);
          const unknown = unknownDispute();
          let reporting: ReturnType<typeof unknown.report> | undefined;
          let asked = 0;
          const raced = composeFor(
            racedDatabase(db(), /WHERE f\.subject = 'DISPUTE' AND NOT/, async () => {
              // the first is the check before the claim, the second the one inside it, under the lock
              asked += 1;
              if (asked !== 2) return;
              reporting = unknown.report();
              await waitsForLock();
            }),
            world,
            fake.providers,
          );
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              amount: null,
              occurredAt: AT,
            }),
          );
          expect((await raced.payoutCalls.advance(first)).kind).toBe('WAITING');
          expect(calls()).toBe(1);
          expect(await reporting).toMatchObject({ kind: 'RECORDED', disposition: 'KEPT' });
          const next = await withPayout(undefined, 'HOLD', undefined, false);
          await stopped(next.release());
          await unknown.look();
        });

        test.each([
          ['names no charge', false],
          ['names a charge that Fixora does not know', true],
        ] as const)(
          'a second report of a dispute that %s, after its item was opened: staff can always end the stop',
          async (_name, namesCharge) => {
            const ready = await withPayout();
            const { charge, reference, evt } = refs();
            const step = (n: number) =>
              dispute(`${evt}_${String(n)}`, {
                reference,
                charge: namesCharge ? charge : null,
                stage: n === 1 ? 'OPENED' : 'UPDATED',
                amount: usd(500n),
              });
            const open = async () =>
              (await unmatchedOf([`${evt}_1`, `${evt}_2`])).filter(
                (item) => item.status === 'OPEN',
              );
            await step(1);
            await sweepAfter(11);
            expect(await open()).toHaveLength(1);
            world.now = new Date(world.now.getTime() + 60 * 60_000);
            await step(2);
            await sweepAfter(11);
            // the second report shares the open item
            const [item, ...more] = await open();
            expect(more).toEqual([]);
            await closeUnmatched(item, OTHER_STAFF);
            if (namesCharge) {
              // it was never concluded, so it gets an item of its own, and payouts wait for that one too
              await stopped(ready.release());
              await sweepAfter(11);
              const [next] = await open();
              await closeUnmatched(next, OTHER_STAFF);
            }
            await sweepAfter(30);
            expect(await open()).toEqual([]);
            await pays(await ready.release(), 1);
          },
        );

        test('a payment gets the dispute: its own payout stays refused, every other one goes on, with the item still open', async () => {
          const ready = await withPayout();
          const job = seedJob(world);
          const { charge, reference, evt } = refs();
          const { answered } = await captureAsked(job, charge);
          await dispute(evt, { reference, charge, stage: 'OPENED', amount: job.price });
          await sweepAfter(11);
          await stopped(ready.release());
          await answered();
          expect((await unmatchedOf([evt])).map((item) => item.status)).toEqual(['OPEN']);
          await pays(await ready.release(), 1);
        });
      });

      test('an UNMATCHED_DISPUTE item about another charge, or one another person closed, refuses nobody', async () => {
        const { charge, reference, evt } = refs();
        await dispute(evt, { reference, charge, stage: 'OPENED', amount: usd(500n) });
        await sweepAfter(DAY);
        await closeUnmatched((await unmatchedOf([evt]))[0], STAFF);
        const ready = await endedAfterUnmatched(false, OTHER_STAFF);
        await ready.release(STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test('a retry: whoever closed an item is refused, another person retries', async () => {
        const ready = await withPayout();
        const followUp = await sendOf(ready);
        fake.scripts.createPayout.script(
          succeed({
            status: 'DECLINED',
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            amount: null,
            occurredAt: AT,
          }),
        );
        await app.payoutCalls.advance(followUp);
        await ended(ready);
        await closeAll(ready.paymentId, undefined, STAFF);
        await secondPerson(ready.retry(STAFF));
        expect(await ready.stateNow()).toBe('FAILED');
        await ready.retry(OTHER_STAFF);
        expect(await ready.stateNow()).toBe('RELEASE_PENDING');
      });

      test.each([
        ['the releaser', STAFF, 'NONE', 0],
        // G-COM-004-3 beside it: what is known refuses for good; only an unanswered read waits
        ['the releaser, and no answer about claims', STAFF, 'UNKNOWN', 0],
        ['another person, and no answer about claims', OTHER_STAFF, 'UNKNOWN', 0],
        ['another person', OTHER_STAFF, 'NONE', 1],
      ] as const)(
        'a dispute reported and closed between the release and the call to the provider, by %s',
        async (_who, closer, claims, calls) => {
          const ready = await withPayout();
          const followUp = await sendOf(ready, STAFF);
          await ended(ready);
          await closeAll(ready.paymentId, undefined, closer);
          world.claims.set(ready.job.workOrderId, claims);
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              amount: null,
              occurredAt: AT,
            }),
          );
          expect(await app.payoutCalls.advance(followUp)).toMatchObject(
            calls === 1
              ? { kind: 'WAITING' }
              : {
                  kind: 'RECONCILIATION',
                  reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
                  resolved: closer === STAFF,
                },
          );
          expect(fake.scripts.createPayout.callCount).toBe(calls);
        },
      );
    });
  });
});
