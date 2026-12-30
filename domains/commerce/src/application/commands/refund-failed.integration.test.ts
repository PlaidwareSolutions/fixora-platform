import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook, registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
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
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  usd,
  type TestApplication,
} from './application.test-support.js';
import { certainlyBack, isGivenBack } from './given-back.js';

/**
 * G-COM-005-37: a refund that the provider answered as paid and that failed there afterwards. A report alone moves
 * nothing; the homeowner reads that it is being checked; two people take the record back by the provider's own
 * record; then it is owed, and it can be refunded again, never more than was charged and never twice. $125.50 were
 * charged. Test amounts and references only.
 */
const AT = new Date('2026-12-28T09:59:58.000Z');
const FIFTY = usd(5_000n);
const THIRD_STAFF = randomUUID();

type Status = 'SUCCEEDED' | 'DECLINED' | 'PENDING';
interface Shown {
  readonly providerReference: string;
  readonly status: Status;
  readonly amount: Money;
}
interface Asked {
  readonly paymentId: string;
  readonly refundId: string;
  readonly ask: FollowUp;
  readonly reference: string;
}

describe('G-COM-005-37: a refund that failed after it was recorded as paid', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: TestApplication;
  let appended: CommerceOutboxEventInput[] = [];
  const payers = new Map<string, string>();
  const payerOf = (paymentId: string): string => String(payers.get(paymentId));
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  beforeEach(() => {
    world = newWorld();
    // a provider of its own for each test: a report that names no request counts for the whole provider
    fake = createScriptedPaymentProvider({ provider: `scripted-${randomUUID().slice(0, 8)}` });
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const answer = (status: Status, reference: string | null, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const sent = () => fake.scripts.refund.callCount;
  const openKinds = async (id: string) =>
    (await paymentOf(id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind)
      .sort();

  const later = () => {
    world.now = new Date(world.now.getTime() + 60_000);
  };
  async function askRefund(paymentId: string, actor = STAFF, minor = 5_000): Promise<Asked> {
    later();
    const { version } = await paymentOf(paymentId);
    const refund = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(actor),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: minor, currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return {
      paymentId,
      refundId: String(refund.data.refund_id),
      ask: followUpOf(refund),
      reference: `re_${randomUUID().slice(0, 12)}`,
    };
  }
  async function captured(): Promise<string> {
    const job = seedJob(world);
    const charge = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', charge, job.price));
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
    const { version } = await paymentOf(payment.id);
    const charged = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(charged))).toMatchObject({ kind: 'APPLIED' });
    payers.set(payment.id, job.payerUserId);
    return payment.id;
  }

  const listed = (...refunds: Shown[]) => succeed({ complete: true, refunds });
  const shown = (providerReference: string, status: Status, amount = FIFTY): Shown => ({
    providerReference,
    status,
    amount,
  });
  async function ask(of: Asked, actor: string) {
    const { version } = await paymentOf(of.paymentId);
    const read = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'READ',
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );
    return app.providerCalls.advance(followUpOf(read), { resolverUserId: actor });
  }
  async function closeItems(
    paymentId: string,
    actor: string,
    kinds?: readonly string[],
  ): Promise<void> {
    for (const item of (await paymentOf(paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN' || kinds?.includes(item.kind) === false) continue;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(actor),
          paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }
  async function refusal(paymentId: string, actor = STAFF, minor = 5_000) {
    const before = [(await paymentOf(paymentId)).refunds.length, sent()];
    const error = await appRejection(askRefund(paymentId, actor, minor));
    expect([(await paymentOf(paymentId)).refunds.length, sent()]).toEqual(before);
    return error.details;
  }
  async function report(data: Parameters<typeof paymentWebhookData>[0]): Promise<void> {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      return app.providerWebhooks.record(tx, delivery);
    });
  }
  const reported = (of: Asked, outcome: 'CONFIRMED' | 'DECLINED', amount: Money | null) =>
    report({
      subject: 'REFUND',
      outcome,
      providerReference: of.reference,
      amount,
      occurredAt: AT,
      operationId: of.ask.operationId,
    });

  const requestOf = async (of: Asked) => {
    const found = (await paymentOf(of.paymentId)).intents.find(
      (i) => i.operation_id === of.ask.operationId,
    );
    if (found === undefined) throw new Error('the request is not shown');
    return found;
  };
  async function confirm(
    of: Asked,
    actor = OTHER_STAFF,
    action: 'CONFIRM' | 'CONFIRM_NOT_TAKEN' = 'CONFIRM',
  ) {
    later();
    const { version } = await paymentOf(of.paymentId);
    const request = await requestOf(of);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action,
        reason: 'the provider shows it',
        expectedVersion: version,
        providerReadId:
          action === 'CONFIRM' ? request.provider_read?.id : request.not_taken?.read?.id,
      }),
    );
  }
  const refused = async (work: Promise<unknown>) => (await appRejection(work)).details;
  const refundOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).refunds.find((r) => r.id === of.refundId);
  const stateOf = async (of: Asked) => (await paymentOf(of.paymentId)).state;
  const wire = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
  const TOO_MUCH = { rule: 'REFUND_EXCEEDS_REFUNDABLE' };
  const pay = async (of: Asked, amount: Money) => {
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, amount));
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({ kind: 'APPLIED' });
  };

  const takeBacks = async (of: Asked) =>
    (
      await inTx((tx) =>
        tx.query('SELECT 1 FROM commerce.refund_take_backs WHERE refund_id = $1', [of.refundId]),
      )
    ).rows.length;
  const chargeOf = async (paymentId: string) =>
    String(
      (
        await inTx((tx) =>
          tx.query<{ ref: string }>(
            'SELECT provider_reference AS ref FROM commerce.payment_captures WHERE payment_id = $1',
            [paymentId],
          ),
        )
      ).rows[0]?.ref,
    );

  /** A refund the provider answered as paid. */
  async function paid(minor = 5_000, paymentId?: string, actor = STAFF): Promise<Asked> {
    const of = await askRefund(paymentId ?? (await captured()), actor, minor);
    await pay(of, usd(BigInt(minor)));
    return of;
  }
  /** A person asks, and the provider shows that refund like this, and these others in its list. */
  async function look(
    of: Asked,
    status: Status,
    {
      actor = STAFF,
      amount = FIFTY,
      others = [] as readonly Shown[],
      fee = undefined as { readonly taken: Money; readonly returned: Money } | null | undefined,
    } = {},
  ) {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status,
        providerReference: of.reference,
        amount,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(
      succeed({
        complete: true,
        refunds: [
          ...(status === 'DECLINED' ? [] : [shown(of.reference, status, amount)]),
          ...others,
        ],
        ...(fee === undefined ? {} : { platformFee: fee }),
      }),
    );
    return ask(of, actor);
  }
  /** What the payer reads. */
  const payerSees = async (of: Asked) => {
    const seen = await app.queries.getPayment(
      { kind: 'payer', userId: payerOf(of.paymentId) },
      of.paymentId,
    );
    return seen.refunds.find((r) => r.id === of.refundId);
  };
  const failedLater = async (of: Asked, amount = FIFTY) => {
    await reported(of, 'DECLINED', amount);
    await look(of, 'DECLINED', { amount });
    await confirm(of);
  };
  const eventsOf = () =>
    appended.filter((e) => e.event_type === 'fixora.commerce.refund_completed').length;

  test('a report alone moves nothing: the homeowner reads that it is being checked, and nothing else is refunded', async () => {
    const of = await paid();
    expect(await payerSees(of)).not.toHaveProperty('in_question');
    await reported(of, 'CONFIRMED', FIFTY);
    await reported(of, 'DECLINED', FIFTY);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    expect(await payerSees(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    expect(await refusal(of.paymentId, OTHER_STAFF, 1_000)).toEqual({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
    // nothing was asked yet, so there is nothing to confirm, and the alert does not go away instead
    expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    expect(await refused(closeItems(of.paymentId, OTHER_STAFF))).toEqual({
      reason: 'CONFIRMATION_WAITING',
    });
  });

  test('one asks, another confirms: it is owed again, a new refund is possible once, and never more than was charged', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    expect(await look(of, 'DECLINED')).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
    });
    expect(await requestOf(of)).toMatchObject({
      provider_read: { found: 'DECLINED' },
      refund_failed: { read_by_user_id: STAFF },
      refund_shown: null,
    });
    // a read moves nothing either
    expect(await payerSees(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    expect(await refused(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });

    const told = eventsOf();
    await confirm(of);
    expect(await stateOf(of)).toBe('CAPTURED');
    expect(await refundOf(of)).toMatchObject({
      status: 'REQUESTED',
      completed_at: null,
      not_paid: 'OWED',
    });
    expect(await refundOf(of)).not.toHaveProperty('in_question');
    expect(await payerSees(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    expect(await requestOf(of)).not.toHaveProperty('refund_failed');
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
    expect(eventsOf()).toBe(told);
    // the same press once more
    expect(await refused(confirm(of))).toHaveProperty('reason');

    // the whole charge is free again, and not a cent more
    expect(await refusal(of.paymentId, OTHER_STAFF, 12_551)).toMatchObject(TOO_MUCH);
    const next = await paid(5_000, of.paymentId, THIRD_STAFF);
    expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
    expect(await payerSees(of)).toBeUndefined();
    expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED', covered: true });
    expect(eventsOf()).toBe(2);
    expect(await refusal(next.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
  });

  test.each(['before', 'after'])(
    'another one was made by hand in its place, and is recorded %s that is settled: it covers it, and nothing is sent again',
    async (when) => {
      const of = await paid();
      const byHand = shown(`re_${randomUUID().slice(0, 12)}`, 'SUCCEEDED');
      await reported(of, 'DECLINED', FIFTY);
      later();
      await look(of, 'DECLINED', { others: [byHand] });
      const record = async () => {
        later();
        const { version, found_refunds: found } = await paymentOf(of.paymentId);
        await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            operationId: found?.[0]?.operation_id,
            action: 'RECORD_FOUND_REFUND',
            reason: 'made by hand at the provider',
            expectedVersion: version,
            providerReadId: found?.[0]?.id,
          }),
        );
      };
      if (when === 'before') await record();
      await confirm(of);
      if (when === 'after') await record();
      await look(of, 'DECLINED', { others: [byHand] });
      await closeItems(of.paymentId, THIRD_STAFF);
      expect(await refundOf(of)).toMatchObject({ covered: true });
      expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
      expect(
        (await paymentOf(of.paymentId)).refunds.filter((r) => r.status === 'COMPLETED'),
      ).toMatchObject([{ amount: wire(5_000) }]);
    },
  );

  test.each([
    ['all of a declined one, and another one', 5_000, 5_000, 5_000],
    ['all of a smaller declined one, and another one', 2_000, 2_000, 5_000],
    ['a declined one, a part is left of it, and another one', 2_000, 4_000, 3_000],
    ['a declined one, a part is left of it, and one asked for later', 2_000, 4_000, 5_000],
  ])(
    'one made by hand covers %s fails later: each is shown as it is, and what is owed has an item',
    async (what, minor, byHandMinor, owedOf) => {
      const paymentId = await captured();
      const isLater = what.endsWith('later');
      const first = isLater ? undefined : await paid(5_000, paymentId);
      const declined = await askRefund(paymentId, STAFF, minor);
      fake.scripts.refund.script(answer('DECLINED', null, null));
      await app.providerCalls.advance(declined.ask);
      const hand = usd(BigInt(byHandMinor));
      const byHand = shown(`re_${randomUUID().slice(0, 12)}`, 'SUCCEEDED', hand);
      const askList = async () => {
        later();
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'REFUND',
            status: 'DECLINED',
            providerReference: declined.reference,
            amount: null,
            occurredAt: AT,
          }),
        );
        const others = first === undefined ? [] : [shown(first.reference, 'SUCCEEDED')];
        fake.scripts.listRefunds.script(listed(...others, byHand));
        await ask(declined, STAFF);
        later();
      };
      await askList();
      const { version, found_refunds: found } = await paymentOf(paymentId);
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId,
          operationId: found?.[0]?.operation_id,
          action: 'RECORD_FOUND_REFUND',
          reason: 'made by hand at the provider',
          expectedVersion: version,
          providerReadId: found?.[0]?.id,
        }),
      );
      await closeItems(paymentId, THIRD_STAFF);
      expect(await openKinds(paymentId)).toEqual([]);
      expect(await refundOf(declined)).toMatchObject({ not_paid: 'CLOSED', covered: true });

      if (isLater) await askList();
      const of = first ?? (await paid(5_000, paymentId, randomUUID()));
      later();
      await reported(of, 'DECLINED', FIFTY);
      await look(of, 'DECLINED', { others: [byHand] });
      await confirm(of);
      // what the one made by hand was for stays given back; only the one that failed now is owed
      expect(await refundOf(declined)).toMatchObject({ not_paid: 'CLOSED', covered: true });
      expect(await payerSees(declined)).toBeUndefined();
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('covered');
      expect(await payerSees(of)).toMatchObject({ not_paid: 'OWED' });
      // of the one that failed: the item of the declined one was another kind
      expect(await openKinds(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      expect((await refundOf(of))?.still_owed_amount ?? wire(5_000)).toEqual(wire(owedOf));
    },
  );

  test("G-COM-005-41: staff see Fixora's fee as the provider shows it, after the refund failed too; the payer never does", async () => {
    const of = await paid();
    const feeOf = async () => (await paymentOf(of.paymentId)).provider_platform_fee;
    expect(await feeOf()).toBeUndefined();
    await reported(of, 'DECLINED', null);
    const payouts = async () => (await paymentOf(of.paymentId)).payouts;
    const before = await payouts();
    // the share that went back with the refund does not come back when the refund fails
    await look(of, 'DECLINED', { fee: { taken: usd(3_000n), returned: usd(500n) } });
    const shownFee = {
      taken_amount: wire(3_000),
      returned_amount: wire(500),
      kept_amount: wire(2_500),
      read_at: expect.any(String) as string,
    };
    expect(await feeOf()).toEqual(shownFee);
    await confirm(of);
    expect((await refundOf(of))?.status).not.toBe('COMPLETED');
    expect(await feeOf()).toEqual(shownFee);
    expect(await payouts()).toEqual(before);
    expect(
      await app.queries.getPayment({ kind: 'payer', userId: payerOf(of.paymentId) }, of.paymentId),
    ).not.toHaveProperty('provider_platform_fee');
  });

  test('G-COM-005-41: a later list without the fee takes nothing away, a later one with it replaces it', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', null);
    const kept = async () =>
      (await paymentOf(of.paymentId)).provider_platform_fee?.kept_amount.amount_minor;
    await look(of, 'DECLINED', { fee: { taken: usd(3_000n), returned: usd(500n) } });
    await look(of, 'DECLINED');
    expect(await kept()).toBe(2_500);
    await look(of, 'DECLINED', { fee: { taken: usd(3_000n), returned: usd(0n) } });
    expect(await kept()).toBe(3_000);
    for (const change of [
      'UPDATE commerce.refund_fee_readings SET returned_minor = 0',
      'DELETE FROM commerce.refund_fee_readings',
      'TRUNCATE commerce.refund_fee_readings',
    ]) {
      await expect(inTx((tx) => tx.query(change))).rejects.toThrow();
    }
    // the database itself never keeps more returned than taken, and another payment reads nothing of this
    const other = await paid();
    await reported(other, 'DECLINED', null);
    await look(other, 'DECLINED');
    expect((await paymentOf(other.paymentId)).provider_platform_fee).toBeUndefined();
    await expect(
      inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.refund_fee_readings (refund_check_id, currency, taken_minor, returned_minor)
           SELECT max(id), 'USD', 100, 101 FROM commerce.refund_checks WHERE payment_id = $1`,
          [other.paymentId],
        ),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'refund_fee_readings_returned_within' } });
  });

  test('the record names both people, the reason, the read and what was taken back', async () => {
    const of = await paid();
    const completed = (await refundOf(of))?.completed_at;
    await failedLater(of);
    const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
      (row) => row.resource_id === of.paymentId && row.action === 'payment.refund.take-back',
    );
    expect(audited).toMatchObject([
      {
        reason: 'the provider shows it',
        before_summary: { state: 'PARTIALLY_REFUNDED' },
        after_summary: {
          state: 'CAPTURED',
          refund_id: of.refundId,
          recorded_as_paid_at: completed,
          read_by_user_id: STAFF,
          confirmed_by_user_id: OTHER_STAFF,
        },
      },
    ]);
  });

  test('without any report a recorded refund is not asked about; a later "paid" report changes nothing', async () => {
    const of = await paid();
    const before = fake.scripts.getPaymentStatus.callCount;
    await ask(of, STAFF).catch(() => undefined);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(before);
    await reported(of, 'CONFIRMED', FIFTY);
    expect(await openKinds(of.paymentId)).toEqual([]);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
  });

  test('the provider still shows it as paid: nothing to confirm, and the alert can be closed', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    await look(of, 'SUCCEEDED');
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    expect(await requestOf(of)).not.toHaveProperty('refund_failed');
    expect(await refused(confirm(of))).toEqual({ reason: 'RESOLVED' });
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
    expect(await payerSees(of)).not.toHaveProperty('in_question');
    // and a new report that it failed opens it again
    await reported(of, 'DECLINED', FIFTY);
    expect(await payerSees(of)).toMatchObject({ in_question: true });
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
  });

  test('G-COM-005-39: a report that it failed counts, although the clock was set back after it was seen as paid', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    await look(of, 'SUCCEEDED');
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await payerSees(of)).not.toHaveProperty('in_question');
    await inTx((tx) => clockWasAhead(tx, of.paymentId));
    await reported(of, 'DECLINED', FIFTY);
    expect(await payerSees(of)).toMatchObject({ in_question: true });
    // looks by the version before the counter during a deploy: neither says that it was paid, and nobody can confirm
    // that it failed
    for (const status of ['SUCCEEDED', 'DECLINED'] as const) {
      await look(of, status);
      await inTx((tx) => keptByOldVersion(tx, of.ask));
      expect(await payerSees(of)).toMatchObject({ in_question: true });
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    }
    // a report that it was paid, after the read that a person is about to confirm, stops that too
    await look(of, 'DECLINED');
    await inTx((tx) => clockWasAhead(tx, of.paymentId));
    await reported(of, 'CONFIRMED', FIFTY);
    expect(await refused(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
  });

  test.each(['PENDING', 'nothing', 'another refund'] as const)(
    'the record shows %s: nobody can confirm that it failed',
    async (kind) => {
      const of = await paid();
      await reported(of, 'DECLINED', FIFTY);
      if (kind === 'PENDING') await look(of, 'PENDING');
      else {
        fake.scripts.getPaymentStatus.script(
          kind === 'nothing'
            ? succeed({ found: false })
            : succeed({
                found: true,
                subject: 'REFUND',
                status: 'DECLINED',
                providerReference: `re_${randomUUID().slice(0, 12)}`,
                amount: FIFTY,
                occurredAt: AT,
              }),
        );
        fake.scripts.listRefunds.script(listed());
        await ask(of, STAFF);
      }
      expect(await requestOf(of)).not.toHaveProperty('refund_failed');
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    },
  );

  test('a report that it was paid, after the read and before the confirmation, stops it', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    await look(of, 'DECLINED');
    await reported(of, 'CONFIRMED', FIFTY);
    expect(await refused(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    // asked once more, the provider says the same: now it can be confirmed
    await look(of, 'DECLINED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
  });

  test('a report that it was paid after all reaches a person, stops other refunds, and two people record it again', async () => {
    const of = await paid();
    await failedLater(of);
    const events = eventsOf();
    await reported(of, 'CONFIRMED', FIFTY);
    await reported(of, 'CONFIRMED', FIFTY);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    expect(await openKinds(of.paymentId)).toEqual([
      'PROVIDER_ANSWER_CONFLICT',
      'PROVIDER_NOT_APPLIED',
    ]);
    // the payer reads that a person checks it, not that the card provider is waited for
    expect(await payerSees(of)).toMatchObject({ status: 'REQUESTED', in_question: true });
    expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toMatchObject({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
    await look(of, 'SUCCEEDED');
    // whoever took it back does not judge it once more; anybody else does
    expect(await refused(confirm(of, OTHER_STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
    await confirm(of, THIRD_STAFF);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
    expect(await payerSees(of)).not.toHaveProperty('in_question');
    expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
    expect(await openKinds(of.paymentId)).toEqual([]);
    expect(eventsOf()).toBe(events + 1);
    // it failed once more: the same way out again
    await reported(of, 'DECLINED', FIFTY);
    await look(of, 'DECLINED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    expect(await stateOf(of)).toBe('CAPTURED');
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
  });

  test('the same news once more after it was settled opens nothing', async () => {
    const of = await paid();
    await failedLater(of);
    await reported(of, 'DECLINED', FIFTY);
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
  });

  test('paid after all beside its replacement: together never above the charge, and a person has it', async () => {
    const of = await paid(8_000);
    await failedLater(of, usd(8_000n));
    await paid(8_000, of.paymentId, THIRD_STAFF);
    await reported(of, 'CONFIRMED', usd(8_000n));
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
    // it counts again, so nothing more fits
    expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toMatchObject(TOO_MUCH);
    await look(of, 'SUCCEEDED', { amount: usd(8_000n) });
    await expect(confirm(of)).rejects.toBeDefined();
    const total = (await paymentOf(of.paymentId)).refunds
      .filter((r) => r.status === 'COMPLETED')
      .reduce((sum, r) => sum + r.amount.amount_minor, 0);
    expect(total).toBe(8_000);
  });

  test('the whole charge given back in two refunds, one failed: only that one is taken back', async () => {
    const first = await paid();
    const second = await paid(7_550, first.paymentId, OTHER_STAFF);
    expect(await stateOf(first)).toBe('REFUNDED');
    await reported(second, 'DECLINED', usd(7_550n));
    await look(second, 'DECLINED', {
      amount: usd(7_550n),
      others: [shown(first.reference, 'SUCCEEDED')],
    });
    await confirm(second);
    expect(await stateOf(first)).toBe('PARTIALLY_REFUNDED');
    expect(await refundOf(first)).toMatchObject({ status: 'COMPLETED' });
    expect(await refundOf(first)).not.toHaveProperty('in_question');
    expect(await refundOf(second)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    expect(await refusal(first.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
    await paid(7_550, first.paymentId, THIRD_STAFF);
    expect(await stateOf(first)).toBe('REFUNDED');
  });

  test('nobody counts on a refund that is said to have failed: the whole charge does not read as given back', async () => {
    const first = await paid();
    await paid(7_550, first.paymentId, OTHER_STAFF);
    const runtime = runtimeFor(db(), world, fake.providers);
    const back = () =>
      inTx(async (tx) => {
        const payment = await runtime.payments.loadPayment(tx, first.paymentId);
        if (payment === undefined) throw new Error('no payment');
        return [
          await isGivenBack(runtime, tx, payment),
          (await certainlyBack(runtime, tx, payment)).amountMinor,
        ];
      });
    expect(await back()).toEqual([true, 12_550n]);
    await reported(first, 'DECLINED', FIFTY);
    expect(await stateOf(first)).toBe('REFUNDED');
    expect(await back()).toEqual([false, 7_550n]);
    await look(first, 'DECLINED');
    await confirm(first);
    expect(await back()).toEqual([false, 7_550n]);
  });

  test('a refund that was paid beside it before does not cover the one that failed', async () => {
    const first = await paid();
    const beside = await paid(7_550, first.paymentId, OTHER_STAFF);
    await reported(first, 'DECLINED', FIFTY);
    await look(first, 'DECLINED', {
      others: [shown(beside.reference, 'SUCCEEDED', usd(7_550n))],
    });
    await confirm(first);
    expect(await payerSees(first)).toMatchObject({ not_paid: 'OWED' });
    expect(await refundOf(first)).not.toHaveProperty('covered');
    await paid(5_000, first.paymentId, THIRD_STAFF);
    expect(await payerSees(first)).toBeUndefined();
    expect(await refundOf(first)).toMatchObject({ covered: true, not_paid: 'CLOSED' });
    expect(await openKinds(first.paymentId)).toEqual([]);
  });

  test('it is sent again and declined: all of it is still owed beside the one that was paid before, and it goes out', async () => {
    const later = () => {
      world.now = new Date(world.now.getTime() + 60_000);
    };
    const sendAgain = async (of: Asked, actor: string): Promise<Asked> => {
      const { version } = await paymentOf(of.paymentId);
      const answered = await inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          refundId: of.refundId,
          expectedVersion: version,
          reason: 'it failed at the provider',
        }),
      );
      return {
        ...of,
        ask: followUpOf(answered),
        reference: `re_${randomUUID().slice(0, 12)}`,
        refundId: String((answered.data as { refund_id?: string }).refund_id),
      };
    };
    const first = await paid(4_500);
    later();
    const beside = await paid(2_500, first.paymentId, OTHER_STAFF);
    const others = [shown(beside.reference, 'SUCCEEDED', usd(2_500n))];
    later();
    await reported(first, 'DECLINED', usd(4_500n));
    await look(first, 'DECLINED', { amount: usd(4_500n), others });
    await confirm(first);
    later();
    const again = await sendAgain(first, THIRD_STAFF);
    fake.scripts.refund.script(answer('DECLINED', again.reference, null));
    await app.providerCalls.advance(again.ask);
    expect(await refundOf(again)).toMatchObject({ not_paid: 'OWED' });
    expect(await refundOf(again)).not.toHaveProperty('still_owed_amount');
    await look(again, 'DECLINED', { amount: usd(4_500n), others });
    later();
    await pay(await sendAgain(again, THIRD_STAFF), usd(4_500n));
    expect(await refusal(first.paymentId, THIRD_STAFF, 5_551)).toMatchObject(TOO_MUCH);
  });

  test('both of two refunds fail: the payment goes back to charged', async () => {
    const first = await paid();
    const second = await paid(7_550, first.paymentId, OTHER_STAFF);
    await reported(first, 'DECLINED', FIFTY);
    await reported(second, 'DECLINED', usd(7_550n));
    await look(second, 'DECLINED', { amount: usd(7_550n) });
    await confirm(second);
    // the other one is still to be settled, and holds every new refund
    expect(await refusal(first.paymentId, THIRD_STAFF, 1_000)).toMatchObject({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
    await look(first, 'DECLINED');
    await confirm(first);
    expect(await stateOf(first)).toBe('CAPTURED');
    // the provider's list did not agree while the other one was open, so its alert waits for a person
    expect(await payerSees(second)).toMatchObject({ in_question: true });
    await closeItems(first.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
    // one was never asked for in place of the other, so both are owed
    expect(await payerSees(first)).toMatchObject({ not_paid: 'OWED' });
    expect(await payerSees(second)).toMatchObject({ not_paid: 'OWED' });
    // and one new refund is no answer to both
    await paid(7_550, first.paymentId, THIRD_STAFF);
    expect(await payerSees(first)).toBeUndefined();
    expect(await payerSees(second)).toMatchObject({ not_paid: 'OWED' });
    await paid(5_000, first.paymentId, THIRD_STAFF);
    expect(await payerSees(second)).toBeUndefined();
    expect(await stateOf(first)).toBe('REFUNDED');
  });

  test('a refund that was confirmed with another amount than asked can fail too', async () => {
    const of = await askRefund(await captured(), STAFF, 6_000);
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
    await app.providerCalls.advance(of.ask);
    await look(of, 'SUCCEEDED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
    await failedLater(of);
    // what is owed is what was asked for
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', amount: wire(6_000) });
    expect(await refundOf(of)).not.toHaveProperty('asked_amount');
    expect(await stateOf(of)).toBe('CAPTURED');
  });

  test('a dispute that is opened in between: the record can still be put right, and no refund is sent', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    await report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      amount: usd(12_550n),
      occurredAt: AT,
      dispute: { stage: 'OPENED', disputedReference: await chargeOf(of.paymentId) },
    });
    await look(of, 'DECLINED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    const before = sent();
    await expect(askRefund(of.paymentId, THIRD_STAFF)).rejects.toBeDefined();
    expect(sent()).toBe(before);
  });

  describe('G-COM-002-26: a refund that was paid while the bank’s dispute was being reported', () => {
    /** The dispute arrives while the refund is on its way, and the provider pays the refund. */
    async function besideDispute(minor = 5_000): Promise<Asked> {
      const of = await askRefund(await captured(), STAFF, minor);
      fake.scripts.refund.script(answer('SUCCEEDED', of.reference, usd(BigInt(minor))));
      const { gateway, payouts } = fake.providers;
      const providers = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            await report({
              subject: 'DISPUTE',
              outcome: 'CONFIRMED',
              providerReference: `dp_${randomUUID().slice(0, 12)}`,
              amount: usd(12_550n),
              occurredAt: AT,
              dispute: { stage: 'OPENED', disputedReference: await chargeOf(of.paymentId) },
            });
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      await composeFor(db(), world, providers, { outbox }).providerCalls.advance(of.ask);
      expect(await stateOf(of)).toBe('DISPUTED');
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
      return of;
    }

    test('one person asks the provider and another one records it: the payment stays disputed', async () => {
      const of = await besideDispute();
      const events = eventsOf();
      await look(of, 'SUCCEEDED');
      // the read alone records nothing
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
      expect((await requestOf(of)).refund_shown).toMatchObject({
        amount: wire(5_000),
        needs_second_person: true,
        read_by_user_id: STAFF,
      });
      expect(await refused(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });

      await confirm(of);
      expect(await stateOf(of)).toBe('DISPUTED');
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
      expect(await payerSees(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
      expect(eventsOf()).toBe(events + 1);
      expect(
        appended.findLast((e) => e.event_type === 'fixora.commerce.refund_completed')?.payload,
      ).toMatchObject({ refund_id: of.refundId, payment_state: 'PARTIALLY_REFUNDED' });
      // nothing new becomes possible: no refund is asked for beside the dispute, and nothing was sent
      const before = sent();
      await expect(askRefund(of.paymentId, THIRD_STAFF)).rejects.toBeDefined();
      expect(sent()).toBe(before);
    });

    test('the provider’s list was not read to its end: nobody records it yet', async () => {
      const of = await besideDispute();
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'REFUND',
          status: 'SUCCEEDED',
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        }),
      );
      fake.scripts.listRefunds.script(succeed({ complete: false }));
      await ask(of, STAFF);
      expect((await requestOf(of)).refund_shown).toBeNull();
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    });

    test('the provider paid the whole charge for it: not offered and refused, as on a charged payment', async () => {
      const of = await besideDispute();
      await look(of, 'SUCCEEDED', { amount: usd(12_550n) });
      expect((await requestOf(of)).refund_shown).toBeNull();
      expect(await refused(confirm(of))).toMatchObject({
        precondition: 'FULL_REFUND_FROM_CAPTURED',
      });
      expect(await stateOf(of)).toBe('DISPUTED');
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    });

    test('it fails afterwards: two people take the record back, and the payment stays disputed', async () => {
      const of = await besideDispute();
      await look(of, 'SUCCEEDED');
      await confirm(of);
      later();
      await reported(of, 'DECLINED', FIFTY);
      expect(await payerSees(of)).toMatchObject({ in_question: true });
      await look(of, 'DECLINED');
      expect(await refused(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      await confirm(of);
      expect(await takeBacks(of)).toBe(1);
      expect(await stateOf(of)).toBe('DISPUTED');
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    });
  });

  test('two staff confirm at once: it is taken back once, with one record and one item', async () => {
    for (let round = 0; round < 4; round += 1) {
      const of = await paid();
      await reported(of, 'DECLINED', FIFTY);
      await look(of, 'DECLINED');
      const results = await Promise.allSettled([
        confirm(of, OTHER_STAFF),
        confirm(of, THIRD_STAFF),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await stateOf(of)).toBe('CAPTURED');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      expect(await takeBacks(of)).toBe(1);
    }
  });

  test('a confirmation and a "paid" report at once: the report is never lost', async () => {
    for (let round = 0; round < 6; round += 1) {
      const of = await paid();
      await reported(of, 'DECLINED', FIFTY);
      await look(of, 'DECLINED');
      await Promise.allSettled([confirm(of), reported(of, 'CONFIRMED', FIFTY)]);
      const refund = await refundOf(of);
      // either the report came first, and nothing was taken back, or a person is told of it
      expect(refund?.status === 'COMPLETED' ? refund.in_question : true).toBe(true);
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
      expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toMatchObject({
        precondition: 'EARLIER_ANSWER_IN_CONFLICT',
      });
    }
  });

  /** The provider reports, under the request of this refund, that another refund of its own was paid. */
  const reportedOther = (of: Asked, providerReference: string) =>
    report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference,
      amount: FIFTY,
      occurredAt: AT,
      operationId: of.ask.operationId,
    });

  test.each(['as recorded', 'different', 'incomplete'] as const)(
    'another refund at the provider was reported as paid under the same request: it still counts (its list is %s)',
    async (list) => {
      const of = await paid();
      const other = `re_${randomUUID().slice(0, 12)}`;
      await reportedOther(of, other);
      await reported(of, 'DECLINED', FIFTY);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'REFUND',
          status: 'DECLINED',
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        }),
      );
      fake.scripts.listRefunds.script(
        succeed({
          complete: list !== 'incomplete',
          refunds: list === 'different' ? [shown(other, 'SUCCEEDED')] : [],
        }),
      );
      await ask(of, STAFF);
      await confirm(of);
      // what was said about the other one is not settled by taking this one back
      expect(await refundOf(of)).not.toHaveProperty('not_paid');
      expect(await payerSees(of)).toMatchObject({ status: 'REQUESTED', in_question: true });
      expect(await refusal(of.paymentId, THIRD_STAFF, 12_000)).toMatchObject(TOO_MUCH);
      // also once a person closed what is open
      await closeItems(of.paymentId, THIRD_STAFF);
      expect(await refusal(of.paymentId, STAFF, 12_000)).toMatchObject(TOO_MUCH);
      expect(await refusal(of.paymentId, THIRD_STAFF, 12_000)).toMatchObject(TOO_MUCH);
      // and once the regular check looked at the report
      await app.jobs.reconcileProviderFacts({ now: new Date(world.now.getTime() + 60_000) });
      expect(await refusal(of.paymentId, THIRD_STAFF, 12_000)).toMatchObject(TOO_MUCH);
    },
  );

  test("the call's own late answer named another refund: taking the first one back does not settle that", async () => {
    const of = await askRefund(await captured());
    let answerNow: () => void = () => undefined;
    let started: () => void = () => undefined;
    const gate = new Promise<void>((done) => (answerNow = done));
    const sending = new Promise<void>((done) => (started = done));
    const { gateway, payouts } = fake.providers;
    const slow = registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        refund: async (...args: Parameters<typeof gateway.refund>) => {
          started();
          await gate;
          return gateway.refund(...args);
        },
      }),
      payouts,
    });
    fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, FIFTY));
    const call = composeFor(db(), world, slow, { outbox }).providerCalls.advance(of.ask);
    await sending;
    await reported(of, 'CONFIRMED', FIFTY);
    answerNow();
    await call;
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    await failedLater(of);
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
    expect(await payerSees(of)).toMatchObject({ in_question: true });
    expect(await refusal(of.paymentId, THIRD_STAFF, 12_000)).toMatchObject({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
  });

  test('an alert that tells of another refund stays open when this one is recorded, and when it is taken back', async () => {
    const of = await askRefund(await captured());
    fake.scripts.refund.script(answer('DECLINED', null, null));
    await app.providerCalls.advance(of.ask);
    const other = `re_${randomUUID().slice(0, 12)}`;
    await reportedOther(of, other);
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
    await look(of, 'SUCCEEDED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    expect(await refusal(of.paymentId, THIRD_STAFF, 7_550)).toMatchObject({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
    await failedLater(of);
    expect(await openKinds(of.paymentId)).toEqual([
      'PROVIDER_ANSWER_CONFLICT',
      'PROVIDER_NOT_APPLIED',
    ]);
  });

  test('the alert was closed before anybody could check it: nothing else is refunded until it is settled', async () => {
    const of = await paid();
    // asked for before the news came
    const waiting = await askRefund(of.paymentId, OTHER_STAFF, 1_000);
    await reported(of, 'DECLINED', FIFTY);
    // as a release before this one let a person do
    await inTx((tx) =>
      tx.query(
        `UPDATE commerce.reconciliation_items
            SET status = 'RESOLVED', resolved_at = now(), resolved_by_user_id = $2, version = version + 1
          WHERE payment_id = $1 AND status = 'OPEN'`,
        [of.paymentId, STAFF],
      ),
    );
    expect(await openKinds(of.paymentId)).toEqual([]);
    expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', in_question: true });
    const calls = sent();
    await app.providerCalls.advance(waiting.ask);
    expect(sent()).toBe(calls);
    expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toMatchObject({
      precondition: 'EARLIER_REFUND_NOT_CHECKED',
    });
    // staff still have the way out: ask the provider, and another person confirms
    await look(of, 'DECLINED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'OWED' });
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_NOT_APPLIED');
  });

  test('the same, and the provider shows it as paid: it is settled, and another refund goes out', async () => {
    const of = await paid();
    await reported(of, 'DECLINED', FIFTY);
    await inTx((tx) =>
      tx.query(
        `UPDATE commerce.reconciliation_items
            SET status = 'RESOLVED', resolved_at = now(), resolved_by_user_id = $2, version = version + 1
          WHERE payment_id = $1 AND status = 'OPEN'`,
        [of.paymentId, STAFF],
      ),
    );
    await look(of, 'SUCCEEDED');
    expect(await refundOf(of)).not.toHaveProperty('in_question');
    await paid(1_000, of.paymentId, THIRD_STAFF);
    expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
  });

  test('the database itself lets a refund leave "paid" only with the row of two people about that very record', async () => {
    const of = await paid();
    const other = await paid();
    const undo = (id: string) =>
      `UPDATE commerce.refunds SET status = 'REQUESTED', completed_at = NULL WHERE id = '${id}'`;
    const run = (sql: string, values: unknown[] = []) =>
      handle.inTx((tx) => tx.query(sql, values as never));
    await expect(run(undo(of.refundId))).rejects.toMatchObject({
      cause: { constraint: 'refunds_completed_fixed' },
    });
    await reported(of, 'DECLINED', FIFTY);
    await look(of, 'DECLINED');
    const readId = String((await requestOf(of)).provider_read?.id);
    const completedAt = String((await refundOf(of))?.completed_at);
    const insert = (by: string, readBy: string, at = completedAt) =>
      `INSERT INTO commerce.refund_take_backs (provider_read_id, refund_id, payment_id, operation_id,
         read_by_user_id, confirmed_by_user_id, completed_at, taken_back_at, read_at)
       VALUES ('${readId}', '${of.refundId}', '${of.paymentId}', '${of.ask.operationId}', '${readBy}', '${by}', '${at}', '${at}', now())`;
    await expect(run(insert(STAFF, STAFF))).rejects.toBeDefined();
    // the first person is the one of the read, not anybody the writer names
    await expect(run(insert(STAFF, OTHER_STAFF))).rejects.toBeDefined();
    // a row about another completion does not open this one
    await expect(
      handle.inTx(async (tx) => {
        await tx.query(insert(OTHER_STAFF, STAFF, '2026-01-01T00:00:00Z'));
        await tx.query(undo(of.refundId));
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'refunds_completed_fixed' } });
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    await expect(run(undo(other.refundId))).rejects.toBeDefined();
    for (const statement of [
      'UPDATE commerce.refund_take_backs SET read_at = now()',
      'DELETE FROM commerce.refund_take_backs',
      'TRUNCATE commerce.refund_take_backs',
    ]) {
      await expect(run(statement)).rejects.toBeDefined();
    }
  });

  /** Seen in the sandbox on 2026-12-29: after a refund failed there, every further one of that charge is refused. */
  test.each(['sent again', 'asked for anew'] as const)(
    'G-COM-005-40: once it failed, it is %s and refused each time: nothing repeats, and it stays owed with an open item',
    async (how) => {
      const first = await paid();
      await failedLater(first);
      // the last one that was asked for; whoever confirmed the failure does not ask
      let last = first;
      for (const actor of [THIRD_STAFF, STAFF]) {
        later();
        if (how === 'asked for anew') last = await askRefund(first.paymentId, actor);
        else {
          const { version } = await paymentOf(first.paymentId);
          const again = await inTx((tx) =>
            app.commands.retryDeclinedRefund(tx, {
              actor: person(actor),
              paymentId: first.paymentId,
              refundId: last.refundId,
              expectedVersion: version,
              reason: 'the customer still waits',
            }),
          );
          last = {
            ...last,
            refundId: String(again.data.refund_id),
            ask: followUpOf(again),
          };
        }
        const before = sent();
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        await app.providerCalls.advance(last.ask);
        expect(sent()).toBe(before + 1);
        // neither the same step again nor the two sweeps send anything
        await app.providerCalls.advance(last.ask);
        await app.jobs.reconcilePayments({ now: sweepLater() });
        await app.jobs.reconcileProviderFacts({ now: sweepLater() });
        expect(sent()).toBe(before + 1);

        expect(await stateOf(first)).toBe('CAPTURED');
        expect(await openKinds(first.paymentId)).toContain('PROVIDER_NOT_APPLIED');
        // the homeowner reads one refund that is still owed, not two and not that it is on its way
        const seen = (
          await app.queries.getPayment(
            { kind: 'payer', userId: payerOf(first.paymentId) },
            first.paymentId,
          )
        ).refunds;
        expect(seen).toMatchObject([{ id: last.refundId, not_paid: 'OWED', amount: wire(5_000) }]);
        // what the next one needs first: a look at the provider's list
        fake.scripts.getPaymentStatus.script(succeed({ found: false }));
        fake.scripts.listRefunds.script(listed());
        await ask(last, OTHER_STAFF);
      }
      expect(eventsOf()).toBe(1);
      expect(await refusal(first.paymentId, THIRD_STAFF, 12_551)).toMatchObject(TOO_MUCH);
    },
  );

  /**
   * A repeat under the same id gives the provider's FIRST answer back unchanged (seen in the sandbox on
   * 2026-12-29), so "paid" or "pending" may be older than a report that the refund failed.
   */
  describe('an answer that is older than the report', () => {
    const REPLAYS = ['SUCCEEDED', 'PENDING'] as const;
    const tell = (
      of: Asked,
      outcome: 'CONFIRMED' | 'DECLINED',
      names: 'request' | 'refund',
      occurredAt = AT,
    ) =>
      report({
        subject: 'REFUND',
        outcome,
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt,
        ...(names === 'request' ? { operationId: of.ask.operationId } : {}),
      });
    /** The first try found the provider out of reach. */
    const unreached = async () => {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(of.ask);
      return of;
    };
    /** The same request goes out again and gets this answer, while `meanwhile` happens. */
    async function repeated(
      of: Asked,
      status: Status,
      meanwhile: () => Promise<void> = () => Promise.resolve(),
    ) {
      const { gateway, payouts } = fake.providers;
      const providers = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            await meanwhile();
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      const using = composeFor(db(), world, providers, { outbox });
      const { version } = await paymentOf(of.paymentId);
      const again = await inTx((tx) =>
        using.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'SEND_AGAIN',
          reason: 'the provider works again',
          expectedVersion: version,
        }),
      );
      fake.scripts.refund.script(answer(status, of.reference, FIFTY));
      await using.providerCalls.advance(followUpOf(again), { resolverUserId: OTHER_STAFF });
    }
    const sweep = () => app.jobs.reconcileProviderFacts({ now: sweepLater() });

    test.each(
      (['request', 'refund'] as const).flatMap((names) =>
        (['before', 'meanwhile'] as const).flatMap((when) =>
          REPLAYS.map((status) => [names, when, status] as const),
        ),
      ),
    )(
      'it failed, reported by the name of the %s (%s), and the repeat says %s: it is never recorded as paid, and two people end it',
      async (names, when, status) => {
        const of = await unreached();
        if (when === 'before') await tell(of, 'DECLINED', names);
        if (when === 'before' && names === 'request') {
          // the report ended the request: nothing goes out again
          expect(await refused(repeated(of, status))).toEqual({ reason: 'NOTHING_TO_SEND' });
          expect(sent()).toBe(1);
        } else {
          await repeated(of, status, () =>
            when === 'meanwhile' ? tell(of, 'DECLINED', names) : Promise.resolve(),
          );
          expect(sent()).toBe(2);
        }
        const conflict = sent() === 2 && status === 'SUCCEEDED';
        const unpaid = async () => {
          expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', completed_at: null });
          expect(await stateOf(of)).toBe('CAPTURED');
          expect(eventsOf()).toBe(0);
        };
        await unpaid();
        // a person is told at once
        expect(await openKinds(of.paymentId)).toEqual(
          conflict
            ? ['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_NOT_APPLIED']
            : ['PROVIDER_NOT_APPLIED'],
        );
        await sweep();
        await unpaid();
        expect(await refusal(of.paymentId, THIRD_STAFF)).toHaveProperty('precondition');

        await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, 23 * 3_600));
        const failed = succeed({
          found: true as const,
          subject: 'REFUND' as const,
          status: 'DECLINED' as const,
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        });
        fake.scripts.getPaymentStatus.script(failed, failed);
        fake.scripts.listRefunds.script(listed(), listed());
        await ask(of, STAFF);
        await unpaid();
        expect(await refused(confirm(of, STAFF, 'CONFIRM_NOT_TAKEN'))).toEqual({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
        expect(await payerSees(of)).toMatchObject({ not_paid: 'OWED' });
        await paid(5_000, of.paymentId, THIRD_STAFF);
        expect(await refusal(of.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
      },
    );

    test.each(REPLAYS)(
      'the same, but the provider shows it as paid when a person looks: nobody can say that it took nothing (%s)',
      async (status) => {
        const of = await unreached();
        await repeated(of, status, () => tell(of, 'DECLINED', 'request'));
        await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, 23 * 3_600));
        const shownPaid = succeed({
          found: true as const,
          subject: 'REFUND' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        });
        fake.scripts.getPaymentStatus.script(shownPaid, shownPaid);
        const list = listed(shown(of.reference, 'SUCCEEDED'));
        fake.scripts.listRefunds.script(list, list);
        await ask(of, STAFF);
        expect((await requestOf(of)).not_taken?.read?.nothing_taken).not.toBe(true);
        expect(await refused(confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN'))).toBeDefined();
        expect(await refusal(of.paymentId, THIRD_STAFF)).toHaveProperty('precondition');
      },
    );

    test.each(['request', 'refund'] as const)(
      'it was reported as paid, by the name of the %s, and the repeat says PENDING: it stays paid',
      async (names) => {
        const of = await unreached();
        await repeated(of, 'PENDING', () => tell(of, 'CONFIRMED', names));
        await sweep();
        expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
        expect(await payerSees(of)).not.toHaveProperty('in_question');
        expect(eventsOf()).toBe(1);
        expect(await refusal(of.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
      },
    );

    /** The provider's record of the refund, as a person's next question finds it. */
    const lookLate = async (of: Asked, status: Status) => {
      await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, 23 * 3_600));
      const found = succeed({
        found: true as const,
        subject: 'REFUND' as const,
        status,
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
      });
      fake.scripts.getPaymentStatus.script(found, found);
      const list = listed(...(status === 'DECLINED' ? [] : [shown(of.reference, status)]));
      fake.scripts.listRefunds.script(list, list);
      await ask(of, STAFF);
    };

    test('two people settled that it took nothing: the failure reported before, and told again, opens nothing', async () => {
      const of = await unreached();
      await tell(of, 'DECLINED', 'refund');
      await repeated(of, 'SUCCEEDED');
      await lookLate(of, 'DECLINED');
      await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
      await closeItems(of.paymentId, OTHER_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
      const open = await openKinds(of.paymentId);
      expect(open).not.toContain('PROVIDER_ANSWER_CONFLICT');
      // the first report is looked at only now, and the provider repeats it
      await sweep();
      await tell(of, 'DECLINED', 'request');
      await tell(of, 'DECLINED', 'refund');
      await sweep();
      expect(await openKinds(of.paymentId)).toEqual(open);
      await paid(5_000, of.paymentId, THIRD_STAFF);
      // "paid after all" still reaches a person
      await tell(of, 'CONFIRMED', 'request');
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
    });

    test('two people settled that it was paid: the failure reported before that opens nothing, a later one does', async () => {
      const of = await unreached();
      await tell(of, 'DECLINED', 'refund');
      // G-COM-005-39: the clock was ahead then, and is set back before anybody looks
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          `UPDATE commerce.provider_events SET created_at = created_at + interval '1 hour'
            WHERE provider_object_reference = $1`,
          [of.reference],
        );
      });
      await repeated(of, 'SUCCEEDED');
      await lookLate(of, 'SUCCEEDED');
      await confirm(of, OTHER_STAFF);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
      // what is left is the look at the provider's whole list, which did not agree before this was recorded
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      await sweep();
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      await closeItems(of.paymentId, THIRD_STAFF);
      expect(await payerSees(of)).not.toHaveProperty('in_question');
      await sweep();
      expect(await openKinds(of.paymentId)).toEqual([]);
      await tell(of, 'DECLINED', 'request');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await payerSees(of)).toMatchObject({ in_question: true });
    });

    test.each([
      ['first', -60_000],
      ['last', 60_000],
    ] as const)(
      'reported by the name of the refund alone as failed and as paid, which happened %s, and answered as pending: never recorded as paid',
      async (_when, byMs) => {
        const of = await unreached();
        // both come before the answer says which refund it is, so they wait for the regular check
        await repeated(of, 'PENDING', async () => {
          await tell(of, 'DECLINED', 'refund');
          await tell(of, 'CONFIRMED', 'refund', new Date(AT.getTime() + byMs));
        });
        await sweep();
        await sweep();
        expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', completed_at: null });
        expect(eventsOf()).toBe(0);
        expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
        expect(await refusal(of.paymentId, THIRD_STAFF)).toHaveProperty('precondition');
      },
    );

    test('no answer at all: the request is not sent a second time, so no old answer can come', async () => {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      await app.providerCalls.advance(of.ask);
      await tell(of, 'DECLINED', 'request');
      expect(await refused(repeated(of, 'SUCCEEDED'))).toEqual({ reason: 'NOTHING_TO_SEND' });
      await app.providerCalls.advance(of.ask);
      expect(sent()).toBe(1);
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    });
  });
});
