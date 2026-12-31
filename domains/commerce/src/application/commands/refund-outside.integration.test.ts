import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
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
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import {
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  settleOpenCaptures,
  usd,
  type TestApplication,
  closeAlert,
  confirmAlertAs,
} from './application.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { openUnlinkedItem } from './advance.js';
import { certainlyBack } from './given-back.js';
import { refundsThatMayTakeMoney } from './refund-unpaid.js';

/**
 * G-COM-005-40: the provider did not pay a refund out, and staff gave the money back another way. One person writes
 * it down, another one confirms it. Fixora sends nothing by it, never records more than is owed, and tells a person
 * when the provider says later that it paid after all. $125.50 were charged. Test amounts and references only.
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

describe('G-COM-005-40: a refund given back another way than by the provider', () => {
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
        closeAlert(app, tx, {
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
    { actor = STAFF, amount = FIFTY, others = [] as readonly Shown[] } = {},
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
      listed(...(status === 'DECLINED' ? [] : [shown(of.reference, status, amount)]), ...others),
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
  /** Refused by the provider at its only try, and seen as refused there by a person. */
  async function declined(
    minor = 5_000,
    paymentId?: string,
    others: readonly Shown[] = [],
  ): Promise<Asked> {
    const of = await askRefund(paymentId ?? (await captured()), STAFF, minor);
    fake.scripts.refund.script(answer('DECLINED', of.reference, null));
    await app.providerCalls.advance(of.ask);
    await look(of, 'DECLINED', { amount: usd(BigInt(minor)), others });
    return of;
  }
  const propose = async (of: Asked, minor = 5_000, actor = STAFF, more: object = {}) => {
    later();
    const { version } = await paymentOf(of.paymentId);
    return inTx((tx) =>
      app.commands.proposeRefundOutside(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        refundId: of.refundId,
        expectedVersion: version,
        amount: wire(minor),
        givenBackOn: world.now.toISOString().slice(0, 10),
        reference: 'TEST-REF 17',
        reason: 'the card could not take it',
        ...more,
      }),
    );
  };
  const recordsOf = async (of: Asked) => (await refundOf(of))?.outside_records ?? [];
  const confirmOutside = async (
    of: Asked,
    actor = OTHER_STAFF,
    recordId?: string,
    more: { readonly amount?: unknown } = {},
  ) => {
    later();
    const { version } = await paymentOf(of.paymentId);
    const id = recordId ?? (await recordsOf(of)).at(-1)?.id;
    return inTx((tx) =>
      app.commands.confirmRefundOutside(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        refundId: of.refundId,
        recordId: id,
        expectedVersion: version,
        reason: 'seen in the bank account',
        ...more,
      }),
    );
  };
  const withdraw = async (of: Asked, actor = STAFF, recordId?: string) => {
    later();
    const { version } = await paymentOf(of.paymentId);
    const id = recordId ?? (await recordsOf(of)).at(-1)?.id;
    return inTx((tx) =>
      app.commands.withdrawRefundOutside(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        refundId: of.refundId,
        recordId: id,
        expectedVersion: version,
        reason: 'it was another customer',
      }),
    );
  };
  const givenOutside = async (of: Asked, minor = 5_000) => {
    await propose(of, minor);
    await confirmOutside(of);
  };
  const paymentRow = (of: Asked) =>
    inTx(async (tx) => {
      const payment = await runtimeFor(db(), world, fake.providers).payments.loadPayment(
        tx,
        of.paymentId,
      );
      if (payment === undefined) throw new Error('no payment');
      return payment;
    });
  const backOf = async (of: Asked) => {
    const payment = await paymentRow(of);
    return inTx((tx) => certainlyBack(runtimeFor(db(), world, fake.providers), tx, payment));
  };
  const holdsPayout = async (of: Asked) => {
    const payment = await paymentRow(of);
    const counted = await inTx((tx) =>
      refundsThatMayTakeMoney(runtimeFor(db(), world, fake.providers), tx, payment),
    );
    return counted.length > 0;
  };

  test.each(['declined', 'failed after it was recorded as paid'] as const)(
    '%s: one writes it down, another confirms; nothing is sent, nothing is owed any more, and it leaves no second time',
    async (kind) => {
      const of = kind === 'declined' ? await declined() : await paid();
      if (kind !== 'declined') await failedLater(of);
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      const [calls, state] = [sent(), await stateOf(of)];
      await propose(of);
      // the first person's word counts for nothing
      expect(await refundOf(of)).toMatchObject({
        not_paid: 'OWED',
        outside_records: [
          { standing: 'WAITING', reference: 'TEST-REF 17', proposed_by_user_id: STAFF },
        ],
      });
      expect(await refundOf(of)).not.toHaveProperty('given_back_outside');
      expect(await payerSees(of)).not.toHaveProperty('outside_records');
      expect(await payerSees(of)).not.toHaveProperty('given_back_outside');
      expect(await refused(confirmOutside(of, STAFF))).toEqual({
        precondition: 'SECOND_PERSON_NEEDED',
      });

      await confirmOutside(of);
      const day = world.now.toISOString().slice(0, 10);
      const told = [{ amount: wire(5_000), given_back_on: day }];
      expect(await refundOf(of)).toMatchObject({
        status: 'REQUESTED',
        not_paid: 'CLOSED',
        covered: true,
        given_back: true,
        given_back_outside: told,
        outside_records: [{ standing: 'CONFIRMED', confirmed_by_user_id: OTHER_STAFF }],
      });
      const seen = await payerSees(of);
      expect(seen).toMatchObject({ not_paid: 'CLOSED', given_back_outside: told });
      expect(seen).not.toHaveProperty('outside_records');
      expect(JSON.stringify(seen)).not.toContain('TEST-REF');
      expect(await openKinds(of.paymentId)).toEqual([]);
      // Fixora moved nothing, and the payment stands as it did
      expect([sent(), await stateOf(of)]).toEqual([calls, state]);
      expect(await backOf(of)).toEqual(FIFTY);
      expect(await holdsPayout(of)).toBe(true);

      // the rest of the charge can still be refunded, and not a cent more
      expect(await refusal(of.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
      expect(await refused(propose(of, 1))).toEqual({ precondition: 'REFUND_NOT_OWED' });
      await paid(7_550, of.paymentId, THIRD_STAFF);
      expect(await payerSees(of)).toMatchObject({ given_back_outside: told });
    },
  );

  test('a part: the rest stays owed, and a new refund gives it back', async () => {
    const of = await declined();
    await givenOutside(of, 2_000);
    expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED', still_owed_amount: wire(3_000) });
    expect(await payerSees(of)).toMatchObject({
      not_paid: 'OWED',
      still_owed_amount: wire(3_000),
      given_back_outside: [{ amount: wire(2_000) }],
    });
    expect(await openKinds(of.paymentId)).not.toEqual([]);
    const { version } = await paymentOf(of.paymentId);
    // the whole amount does not go out again
    expect(
      await refused(
        inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.paymentId,
            refundId: of.refundId,
            expectedVersion: version,
            reason: 'once more',
          }),
        ),
      ),
    ).toEqual({ precondition: 'REFUND_PARTLY_COVERED' });
    expect(await refused(propose(of, 3_001))).toEqual({ precondition: 'MORE_THAN_OWED' });
    await paid(3_000, of.paymentId, THIRD_STAFF);
    expect(await refundOf(of)).toMatchObject({ covered: true, given_back: true });
    // and the payer reads that nothing of it is left
    expect(await payerSees(of)).toMatchObject({ not_paid: 'CLOSED', covered: true });
    // 20.00 another way and 30.00 to the card: 75.50 are left
    expect(await refusal(of.paymentId, THIRD_STAFF, 7_551)).toMatchObject(TOO_MUCH);
  });

  test('two records give it back together, and the database never holds more than the refund', async () => {
    const of = await declined();
    await givenOutside(of, 2_000);
    await givenOutside(of, 3_000);
    expect(await refundOf(of)).toMatchObject({ covered: true });
    const [first] = await recordsOf(of);
    const more = inTx(async (tx) => {
      const id = randomUUID();
      await tx.query(
        `INSERT INTO commerce.refund_outside_records
           (id, refund_id, payment_id, currency, amount_minor, given_back_on, reference,
            proposed_by_user_id, proposed_at)
         SELECT $2, refund_id, payment_id, currency, 1, given_back_on, reference,
                proposed_by_user_id, proposed_at
           FROM commerce.refund_outside_records WHERE id = $1`,
        [String(first?.id), id],
      );
      await tx.query(
        `INSERT INTO commerce.refund_outside_decisions
           (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
         VALUES ($1, $2, $3, 'CONFIRMED', $4, now())`,
        [id, of.refundId, STAFF, OTHER_STAFF],
      );
    });
    await expect(more).rejects.toMatchObject({
      cause: { constraint: 'refund_outside_decisions_amount' },
    });
  });

  test('the database refuses one person for both, a refund recorded as paid, and every change', async () => {
    const of = await declined();
    await propose(of);
    const [record] = await recordsOf(of);
    const confirmedBy = (by: string) =>
      inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.refund_outside_decisions
             (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
           VALUES ($1, $2, $3, 'CONFIRMED', $4, now())`,
          [String(record?.id), of.refundId, STAFF, by],
        ),
      );
    await expect(confirmedBy(STAFF)).rejects.toMatchObject({
      cause: { constraint: 'refund_outside_decisions_two_people_check' },
    });
    await confirmOutside(of);
    for (const sql of [
      'UPDATE commerce.refund_outside_records SET amount_minor = 1',
      'DELETE FROM commerce.refund_outside_decisions',
      'TRUNCATE commerce.refund_outside_decisions',
    ]) {
      await expect(inTx((tx) => tx.query(sql))).rejects.toThrow();
    }
    const done = await paid();
    await expect(
      inTx(async (tx) => {
        const id = randomUUID();
        await tx.query(
          `INSERT INTO commerce.refund_outside_records
             (id, refund_id, payment_id, currency, amount_minor, given_back_on, reference,
              proposed_by_user_id, proposed_at)
           VALUES ($1, $2, $3, 'USD', 1, '2026-12-28', 'x', $4, now())`,
          [id, done.refundId, done.paymentId, STAFF],
        );
        await tx.query(
          `INSERT INTO commerce.refund_outside_decisions
             (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
           VALUES ($1, $2, $3, 'CONFIRMED', $4, now())`,
          [id, done.refundId, STAFF, OTHER_STAFF],
        );
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'refund_outside_decisions_owed' } });
  });

  test('a newer record takes the place of one that nobody confirmed', async () => {
    const of = await declined();
    await propose(of, 5_000);
    const [wrong] = await recordsOf(of);
    await propose(of, 4_000);
    expect(await refused(confirmOutside(of, OTHER_STAFF, wrong?.id))).toEqual({
      precondition: 'OUTSIDE_RECORD_REPLACED',
    });
    await confirmOutside(of);
    expect(await refused(confirmOutside(of))).toEqual({ precondition: 'OUTSIDE_RECORD_REPLACED' });
    expect((await recordsOf(of)).map((r) => r.standing)).toEqual(['REPLACED', 'CONFIRMED']);
    expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(1_000) });
  });

  test('the second person names the amount on the screen: another one is refused and the record still waits', async () => {
    const of = await declined();
    await propose(of, 4_000);
    const seen = (amount: unknown, actor = OTHER_STAFF) =>
      confirmOutside(of, actor, undefined, { amount });
    for (const other of [wire(3_999), wire(5_000)]) {
      expect(await refused(seen(other))).toEqual({ precondition: 'AMOUNT_NOT_AS_SEEN' });
    }
    for (const unreadable of [
      null,
      4_000,
      '40.00',
      { currency: 'USD' },
      { ...wire(4_000), currency: 'EUR' },
    ]) {
      expect(await appRejection(seen(unreadable))).toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['amount'] },
      });
    }
    expect(await refused(seen(wire(3_999), STAFF))).toEqual({
      precondition: 'SECOND_PERSON_NEEDED',
    });
    const [waiting] = await recordsOf(of);
    expect(waiting).toMatchObject({ standing: 'WAITING', amount: wire(4_000) });
    expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
    // written down again with another amount: the id is judged first
    await propose(of, 3_000);
    expect(
      await refused(confirmOutside(of, OTHER_STAFF, waiting?.id, { amount: wire(4_000) })),
    ).toEqual({ precondition: 'OUTSIDE_RECORD_REPLACED' });
    expect(await refused(seen(wire(4_000)))).toEqual({ precondition: 'AMOUNT_NOT_AS_SEEN' });
    await seen(wire(3_000));
    expect((await recordsOf(of)).map((r) => r.standing)).toEqual(['REPLACED', 'CONFIRMED']);
    expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(2_000) });
    expect(await refused(seen(wire(3_000)))).toEqual({ precondition: 'OUTSIDE_RECORD_REPLACED' });
  });

  const WAITS = { precondition: 'OUTSIDE_RECORD_WAITING' };
  const sendAgain = async (of: Asked, actor = THIRD_STAFF) => {
    later();
    const { version } = await paymentOf(of.paymentId);
    return inTx((tx) =>
      app.commands.retryDeclinedRefund(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        refundId: of.refundId,
        expectedVersion: version,
        reason: 'once more',
      }),
    );
  };
  /** A record that no command wrote, as if it came in between: the commands refuse it there. */
  const writtenBehind = (of: Asked) =>
    inTx((tx) =>
      tx.query(
        `INSERT INTO commerce.refund_outside_records
           (id, refund_id, payment_id, currency, amount_minor, given_back_on, reference,
            proposed_by_user_id, proposed_at)
         VALUES ($1, $2, $3, 'USD', 1000, '2026-12-28', 'x', $4, now())`,
        [randomUUID(), of.refundId, of.paymentId, STAFF],
      ),
    );

  test('while a record waits, no refund of the payment is asked for or sent again, whoever asks and whatever the amount', async () => {
    const of = await declined();
    await propose(of, 2_000);
    for (const [actor, minor] of [
      [STAFF, 5_000],
      [OTHER_STAFF, 3_000],
      [THIRD_STAFF, 1],
    ] as const) {
      expect(await refusal(of.paymentId, actor, minor)).toEqual(WAITS);
    }
    const calls = sent();
    expect(await refused(sendAgain(of))).toEqual(WAITS);
    expect(sent()).toBe(calls);
    // another payment is not held by it
    await paid();
    // once it counts, only what is left goes out
    await confirmOutside(of);
    expect(await refused(sendAgain(of))).toEqual({ precondition: 'REFUND_PARTLY_COVERED' });
    await paid(3_000, of.paymentId, THIRD_STAFF);
  });

  test.each([
    ['whoever wrote it', STAFF],
    ['another person', OTHER_STAFF],
  ] as const)(
    'withdrawn by %s: it stays, counts for nothing, and the refund goes out',
    async (_n, by) => {
      const of = await declined();
      await propose(of);
      const calls = sent();
      await withdraw(of, by);
      expect(sent()).toBe(calls);
      expect(await recordsOf(of)).toMatchObject([
        {
          standing: 'WITHDRAWN',
          withdrawn_by_user_id: by,
          confirmed_by_user_id: null,
          confirmed_at: null,
        },
      ]);
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('given_back_outside');
      expect(await payerSees(of)).not.toHaveProperty('outside_records');
      const DECIDED = { precondition: 'OUTSIDE_RECORD_REPLACED' };
      expect(await refused(withdraw(of, by))).toEqual(DECIDED);
      expect(await refused(confirmOutside(of, THIRD_STAFF))).toEqual(DECIDED);
      const audited = (await readAuditEvents(db(), { actorId: by })).filter(
        (row) =>
          row.resource_id === of.paymentId && row.action === 'payment.refund.outside.withdraw',
      );
      expect(audited).toMatchObject([
        {
          reason: 'it was another customer',
          after_summary: { proposed_by_user_id: STAFF, withdrawn_by_user_id: by },
        },
      ]);
      await sendAgain(of);
    },
  );

  test('withdrawing: never the payer or the company, only the newest record, and a confirmed one stays', async () => {
    const of = await declined();
    const { payeeOrganizationId } = await paymentRow(of);
    world.memberships.set(THIRD_STAFF, [payeeOrganizationId]);
    await propose(of, 1_000);
    const [older] = await recordsOf(of);
    await propose(of, 2_000);
    for (const by of [payerOf(of.paymentId), THIRD_STAFF]) {
      expect((await appRejection(withdraw(of, by))).code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    }
    const REPLACED = { precondition: 'OUTSIDE_RECORD_REPLACED' };
    expect(await refused(withdraw(of, STAFF, older?.id))).toEqual(REPLACED);
    await confirmOutside(of);
    expect(await refused(withdraw(of))).toEqual(REPLACED);
    expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(3_000) });
    // the database holds it as well: a record is decided once
    const [, record] = await recordsOf(of);
    await expect(
      inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.refund_outside_decisions
             (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
           VALUES ($1, $2, $3, 'WITHDRAWN', $3, now())`,
          [String(record?.id), of.refundId, STAFF],
        ),
      ),
    ).rejects.toThrow();
  });

  test('withdrawn: the older one that it had replaced does not wait again', async () => {
    const of = await declined();
    await propose(of, 1_000);
    await propose(of, 2_000);
    await withdraw(of);
    expect((await recordsOf(of)).map((r) => r.standing)).toEqual(['REPLACED', 'WITHDRAWN']);
    await sendAgain(of);
  });

  test.each(['withdrawn', 'replaced'] as const)(
    'the clock runs behind and the earlier record is %s: the new one is the newest, and it waits',
    async (before) => {
      const of = await declined();
      await propose(of, 2_000);
      const [first] = await recordsOf(of);
      if (before === 'withdrawn') await withdraw(of);
      world.now = new Date(world.now.getTime() - 10 * 60_000);
      await propose(of, 1_000);
      const records = await recordsOf(of);
      expect(records.map((r) => [r.id === first?.id, r.standing])).toEqual([
        [true, before === 'withdrawn' ? 'WITHDRAWN' : 'REPLACED'],
        [false, 'WAITING'],
      ]);
      expect(await refusal(of.paymentId, THIRD_STAFF, 5_000)).toEqual(WAITS);
      expect(await refused(sendAgain(of))).toEqual(WAITS);
      await confirmOutside(of);
      expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(4_000) });
    },
  );

  test('the provider paid after all while a record waits: it stays shown, holds every refund, and only withdrawing settles it', async () => {
    const of = await declined();
    await propose(of);
    await reported(of, 'CONFIRMED', FIFTY);
    await look(of, 'SUCCEEDED');
    await confirm(of);
    expect(await refundOf(of)).toMatchObject({
      status: 'COMPLETED',
      outside_records: [{ standing: 'WAITING' }],
    });
    expect(await refused(confirmOutside(of))).toEqual({ precondition: 'REFUND_NOT_REQUESTED' });
    expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toEqual(WAITS);
    await withdraw(of);
    await paid(1_000, of.paymentId, THIRD_STAFF);
  });

  test('a refund is on its way: no record is written, whichever refund it is about', async () => {
    const of = await declined();
    const next = await askRefund(of.paymentId, THIRD_STAFF, 1_000);
    const UNDECIDED = { precondition: 'EARLIER_REQUEST_UNDECIDED' };
    expect(await refused(propose(of, 4_000))).toEqual(UNDECIDED);
    expect(await refused(propose(next, 1_000))).toEqual({ precondition: 'REFUND_NOT_OWED' });
    // sent, and its answer is not known
    fake.scripts.refund.script(answer('PENDING', next.reference, usd(1_000n)));
    await app.providerCalls.advance(next.ask);
    expect(await refused(propose(of, 4_000))).toEqual(UNDECIDED);
    expect(await recordsOf(of)).toEqual([]);
  });

  test('a record and a refund at once: one of them is refused', async () => {
    const of = await declined();
    const settled = await Promise.allSettled([
      propose(of),
      askRefund(of.paymentId, THIRD_STAFF, 5_000),
    ]);
    expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
    const { refunds } = await paymentOf(of.paymentId);
    expect((await recordsOf(of)).length + refunds.length).toBe(2);
  });

  test('a record that came in between: the refund that was asked for is not sent, and nobody can press it through', async () => {
    const of = await declined();
    const next = await askRefund(of.paymentId, THIRD_STAFF);
    await writtenBehind(of);
    const { version } = await paymentOf(of.paymentId);
    expect(
      await refused(
        inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            operationId: next.ask.operationId,
            action: 'SEND_AGAIN',
            reason: 'send it',
            expectedVersion: version,
          }),
        ),
      ),
    ).toEqual(WAITS);
    const calls = sent();
    fake.scripts.refund.script(answer('SUCCEEDED', next.reference, FIFTY));
    await app.providerCalls.advance(next.ask);
    expect(sent()).toBe(calls);
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_CALL_NOT_SENT');
    const actorId = COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'];
    const audited = (await readAuditEvents(db(), { actorId })).filter(
      (row) =>
        row.action === 'payment.refund.not-sent' &&
        (row.after_summary as Record<string, unknown>).operation_id === next.ask.operationId,
    );
    expect(audited).toMatchObject([{ after_summary: { reason_code: 'OUTSIDE_RECORD_WAITING' } }]);
  });

  describe('beside a refund that Fixora never asked for (FIX-COM-005 box 4)', () => {
    const byHand = (minor: number) =>
      shown(`re_${randomUUID().slice(0, 12)}`, 'SUCCEEDED', usd(BigInt(minor)));
    const recordFound = async (of: Asked, actor = OTHER_STAFF) => {
      later();
      const payment = await paymentOf(of.paymentId);
      const found = payment.found_refunds?.[0];
      if (found === undefined) throw new Error('nothing was found');
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          operationId: found.operation_id,
          action: 'RECORD_FOUND_REFUND',
          reason: 'made by hand at the provider',
          expectedVersion: payment.version,
          providerReadId: found.id,
        }),
      );
    };

    test('while a record waits it is not recorded, because it may be the same money; once that is settled it is', async () => {
      const of = await declined();
      await propose(of);
      await look(of, 'DECLINED', { others: [byHand(2_000)] });
      expect(await refused(recordFound(of))).toEqual({ precondition: 'OUTSIDE_RECORD_WAITING' });
      expect((await paymentOf(of.paymentId)).refunds).toHaveLength(1);
      await withdraw(of);
      await recordFound(of);
      expect((await paymentOf(of.paymentId)).refunds).toMatchObject([
        { id: of.refundId },
        { status: 'COMPLETED', amount: wire(2_000) },
      ]);
    });

    test.each([
      ['one cent more than is left', 7_551, false],
      ['exactly what is left', 7_550, true],
    ] as const)(
      'what was given back another way counts against the charge: %s',
      async (_name, minor, fits) => {
        const of = await declined();
        await givenOutside(of);
        await look(of, 'DECLINED', { others: [byHand(minor)] });
        if (!fits) {
          expect(await refused(recordFound(of))).toEqual(TOO_MUCH);
          expect((await paymentOf(of.paymentId)).refunds).toHaveLength(1);
          return;
        }
        await recordFound(of);
        expect((await paymentOf(of.paymentId)).refunds).toHaveLength(2);
        expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
      },
    );

    test('G-COM-005-42: a part was given back another way, one made by hand covered the rest and failed: exactly the rest is owed again, and only that can be written down', async () => {
      const of = await declined();
      await givenOutside(of, 2_000);
      const hand = byHand(3_000);
      await look(of, 'DECLINED', { others: [hand] });
      await recordFound(of);
      expect((await appRejection(propose(of, 1))).details).toEqual({
        precondition: 'REFUND_NOT_OWED',
      });
      later();
      await look(of, 'DECLINED', { others: [{ ...hand, status: 'DECLINED' }] });
      later();
      const payment = await paymentOf(of.paymentId);
      const failed = payment.failed_found_refunds?.[0];
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(THIRD_STAFF),
          paymentId: of.paymentId,
          operationId: failed?.operation_id,
          action: 'TAKE_BACK_FOUND_REFUND',
          reason: 'the provider shows it as failed',
          expectedVersion: payment.version,
          providerReadId: failed?.id,
        }),
      );
      await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
      expect(await refundOf(of)).toMatchObject({
        not_paid: 'OWED',
        still_owed_amount: wire(3_000),
      });
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
      // called paid once more: nothing is written down until people know
      later();
      await look(of, 'DECLINED', { others: [hand] });
      expect(await refused(propose(of, 3_000, OTHER_STAFF))).toEqual({
        precondition: 'REFUND_NOT_OWED',
      });
      later();
      await look(of, 'DECLINED', { others: [{ ...hand, status: 'DECLINED' }] });
      await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
      expect(await refused(propose(of, 3_001, OTHER_STAFF))).toEqual({
        precondition: 'MORE_THAN_OWED',
      });
      await propose(of, 3_000, OTHER_STAFF);
      await confirmOutside(of, THIRD_STAFF);
      expect(await refundOf(of)).toMatchObject({ given_back_outside: [{}, {}] });
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect((await payerSees(of))?.still_owed_amount ?? wire(0)).toEqual(wire(0));
    });

    describe('G-COM-005-47: written down after that refund was recorded', () => {
      /** 50.00 is owed, and one made by hand was recorded that covers `minor` of it at most. */
      const covered = async (minor = 5_000) => {
        const of = await declined();
        const hand = byHand(minor);
        await look(of, 'DECLINED', { others: [hand] });
        await recordFound(of);
        // not before a person looked at the alert about it
        expect(await refused(propose(of))).toEqual({ precondition: 'REFUND_NOT_OWED' });
        await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
        // as for every refund: somebody looks at the provider's list again, and another person goes on
        expect(await refused(propose(of, 1))).toEqual({
          precondition: 'EARLIER_REFUND_NOT_CHECKED',
        });
        later();
        await look(of, 'DECLINED', { others: [hand] });
        expect(await refused(propose(of, 1))).toEqual({ precondition: 'SECOND_PERSON_NEEDED' });
        return { of, hand };
      };
      const takeBackFailed = async (of: Asked) => {
        later();
        const payment = await paymentOf(of.paymentId);
        const failed = payment.failed_found_refunds?.[0];
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.paymentId,
            operationId: failed?.operation_id,
            action: 'TAKE_BACK_FOUND_REFUND',
            reason: 'the provider shows it as failed',
            expectedVersion: payment.version,
            providerReadId: failed?.id,
          }),
        );
      };
      const takeBack = async (of: Asked, hand: Shown) => {
        later();
        await look(of, 'DECLINED', { others: [{ ...hand, status: 'DECLINED' }] });
        return takeBackFailed(of);
      };

      test('two people record it, nothing is sent, the payout stays held, and all of both counts against the charge', async () => {
        const { of } = await covered();
        expect(await refundOf(of)).toMatchObject({
          not_paid: 'CLOSED',
          covered: true,
          outside_limit_amount: wire(5_000),
        });
        expect(await payerSees(of)).toBeUndefined();
        expect(await openKinds(of.paymentId)).toEqual([]);
        const [calls, state] = [sent(), await stateOf(of)];

        expect(await refused(propose(of, 5_001, OTHER_STAFF))).toEqual({
          precondition: 'MORE_THAN_OWED',
        });
        await propose(of, 5_000, OTHER_STAFF);
        // the first person's word counts for nothing, and no refund goes out beside it
        expect(await backOf(of)).toEqual(FIFTY);
        expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toEqual({
          precondition: 'OUTSIDE_RECORD_WAITING',
        });
        expect(await refused(confirmOutside(of, OTHER_STAFF))).toEqual({
          precondition: 'SECOND_PERSON_NEEDED',
        });
        await confirmOutside(of, THIRD_STAFF);

        expect([sent(), await stateOf(of)]).toEqual([calls, state]);
        expect(await backOf(of)).toEqual(usd(10_000n));
        expect(await holdsPayout(of)).toBe(true);
        expect(await openKinds(of.paymentId)).toEqual([]);
        const shownNow = await refundOf(of);
        expect(shownNow).toMatchObject({ covered: true, given_back: true });
        expect(shownNow).not.toHaveProperty('outside_limit_amount');
        const seen = await payerSees(of);
        expect(seen).toMatchObject({ given_back_outside: [{ amount: wire(5_000) }] });
        expect(seen).not.toHaveProperty('outside_limit_amount');
        // once only, and 25.50 of the charge are left
        expect(await refused(propose(of, 1, OTHER_STAFF))).toEqual({
          precondition: 'REFUND_NOT_OWED',
        });
        expect(await refusal(of.paymentId, THIRD_STAFF, 2_551)).toMatchObject(TOO_MUCH);
      });

      test('a wrong record is withdrawn, and everything stands as before', async () => {
        const { of } = await covered();
        const before = await refundOf(of);
        await propose(of, 5_000, OTHER_STAFF);
        await withdraw(of, OTHER_STAFF);
        expect(await refundOf(of)).toEqual({
          ...before,
          outside_records: [expect.objectContaining({ standing: 'WITHDRAWN' })],
        });
        expect(await backOf(of)).toEqual(FIFTY);
      });

      test('never more than was charged together with it', async () => {
        // 125.50 were charged, and 75.51 of it came back by hand
        const { of } = await covered(7_551);
        expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual(TOO_MUCH);
        await propose(of, 4_999, OTHER_STAFF);
        await confirmOutside(of, THIRD_STAFF);
        expect(await backOf(of)).toEqual(usd(12_550n));
      });

      test('never by the payer, nor while a refund is on its way', async () => {
        const { of } = await covered();
        await appRejection(propose(of, 5_000, payerOf(of.paymentId)));
        await askRefund(of.paymentId, THIRD_STAFF, 1_000);
        expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual({
          precondition: 'EARLIER_REQUEST_UNDECIDED',
        });
        expect(await recordsOf(of)).toEqual([]);
      });

      test('the one made by hand then covers the other refund that was owed when it was recorded, and its item is closed', async () => {
        const paymentId = await captured();
        const first = await declined(5_000, paymentId);
        const second = await declined(2_000, paymentId);
        const hand = byHand(5_000);
        await look(second, 'DECLINED', { others: [hand] });
        await recordFound(second);
        await closeItems(paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
        later();
        await look(first, 'DECLINED', { others: [hand] });
        await look(second, 'DECLINED', { others: [hand] });
        expect(await refundOf(first)).toMatchObject({
          covered: true,
          outside_limit_amount: wire(5_000),
        });
        expect(await refundOf(second)).toMatchObject({ not_paid: 'OWED' });
        expect(await refundOf(second)).not.toHaveProperty('outside_limit_amount');
        expect(await openKinds(paymentId)).toEqual(['PROVIDER_DECLINED']);

        await propose(first, 5_000, OTHER_STAFF);
        expect(await refundOf(second)).toMatchObject({ not_paid: 'OWED' });
        await confirmOutside(first, THIRD_STAFF);
        expect(await refundOf(second)).toMatchObject({
          covered: true,
          outside_limit_amount: wire(2_000),
        });
        expect(await openKinds(paymentId)).toEqual([]);
        expect(await backOf(first)).toEqual(usd(10_000n));
      });

      test.each([
        ['all of it: nothing is owed again', 5_000, 0],
        ['a part of it: only the rest is owed again', 2_000, 3_000],
      ] as const)(
        'it fails later and its record is taken back, after a record of %s',
        async (_name, minor, rest) => {
          const { of, hand } = await covered();
          await propose(of, minor, OTHER_STAFF);
          await confirmOutside(of, THIRD_STAFF);
          await takeBack(of, hand);
          await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
          expect(await backOf(of)).toEqual(usd(BigInt(minor)));
          const now = await refundOf(of);
          expect(now).not.toHaveProperty('outside_limit_amount');
          if (rest === 0) {
            expect(now).toMatchObject({ not_paid: 'CLOSED', covered: true });
            expect(await openKinds(of.paymentId)).toEqual([]);
            expect(await refused(propose(of, 1, OTHER_STAFF))).toEqual({
              precondition: 'REFUND_NOT_OWED',
            });
            return;
          }
          expect(now).toMatchObject({ not_paid: 'OWED', still_owed_amount: wire(rest) });
          expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
        },
      );

      test('while the one made by hand is said to have failed, nothing is written down', async () => {
        const { of, hand } = await covered();
        later();
        await look(of, 'DECLINED', { others: [{ ...hand, status: 'DECLINED' }] });
        await appRejection(propose(of, 5_000, OTHER_STAFF));
        expect(await recordsOf(of)).toEqual([]);
      });

      test('RO-17: one that a person closed as not owed before stays closed, also when one made by hand covers it since', async () => {
        const of = await declined();
        await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_DECLINED']);
        expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual({
          precondition: 'REFUND_NOT_OWED',
        });
        const hand = byHand(5_000);
        later();
        await look(of, 'DECLINED', { others: [hand] });
        await recordFound(of);
        await closeItems(of.paymentId, THIRD_STAFF, ['PROVIDER_ANSWER_CONFLICT']);
        later();
        await look(of, 'DECLINED', { others: [hand] });
        expect(await openKinds(of.paymentId)).toEqual([]);
        expect(await refundOf(of)).not.toHaveProperty('outside_limit_amount');
        expect(await refundOf(of)).not.toHaveProperty('covered_by_hand_amount');
        expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual({
          precondition: 'REFUND_NOT_OWED',
        });
        expect(await backOf(of)).toEqual(FIFTY);
      });

      describe('RO-21: that refund is taken back, and a person had closed the rest as not owed', () => {
        const failed = (one: Shown): Shown => ({ ...one, status: 'DECLINED' });
        const ALERT = ['PROVIDER_ANSWER_CONFLICT'];
        const sweep = () =>
          app.jobs.reconcileProviderFacts({
            now: new Date(world.now.getTime() + 60 * 60_000),
            factBatch: 1000,
            intentBatch: 1000,
          });
        /** The list shows these, and the alerts about it are closed by a person. */
        const settled = async (of: Asked, others: readonly Shown[]) => {
          await closeItems(of.paymentId, THIRD_STAFF, ALERT);
          later();
          await look(of, 'DECLINED', { others });
        };
        /** 30.00 of 50.00 are covered, and a person says that the other 20.00 are not owed. */
        const restClosed = async () => {
          const of = await declined();
          const first = byHand(3_000);
          await look(of, 'DECLINED', { others: [first] });
          await recordFound(of);
          later();
          await closeItems(of.paymentId, THIRD_STAFF);
          expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED' });
          return { of, first };
        };
        const isOwedAgain = async (of: Asked, minor: number) => {
          const owed = { not_paid: 'OWED', still_owed_amount: wire(minor) };
          const staff = await refundOf(of);
          expect(staff).toMatchObject(owed);
          expect(staff).not.toHaveProperty('covered_by_hand_amount');
          expect(await payerSees(of)).toMatchObject(owed);
        };

        test('only what it covered is owed again, once, and it can be written down', async () => {
          const { of, first } = await restClosed();
          await takeBack(of, first);
          await settled(of, [failed(first)]);
          expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
          await isOwedAgain(of, 3_000);
          // the regular check, and one more report that it failed, open no second item
          await sweep();
          await report({
            subject: 'REFUND',
            outcome: 'DECLINED',
            providerReference: first.providerReference,
            amount: first.amount,
            occurredAt: AT,
          });
          await sweep();
          const items = (await paymentOf(of.paymentId)).reconciliation_items;
          expect(items.filter((i) => i.kind === 'PROVIDER_DECLINED')).toHaveLength(2);
          await settled(of, [failed(first)]);

          expect(await refused(propose(of, 3_001, OTHER_STAFF))).toEqual({
            precondition: 'MORE_THAN_OWED',
          });
          await propose(of, 3_000, OTHER_STAFF);
          await confirmOutside(of, THIRD_STAFF);
          expect(await openKinds(of.paymentId)).toEqual([]);
          expect(await refundOf(of)).toMatchObject({ covered: true });
          expect(await backOf(of)).toEqual(usd(3_000n));
          expect(await refused(propose(of, 1, OTHER_STAFF))).toEqual({
            precondition: 'REFUND_NOT_OWED',
          });
        });

        test('it can be refunded again, and never more than was charged', async () => {
          const { of, first } = await restClosed();
          await takeBack(of, first);
          await settled(of, [failed(first)]);
          expect(await refusal(of.paymentId, OTHER_STAFF, 12_551)).toMatchObject(TOO_MUCH);
          const again = await askRefund(of.paymentId, OTHER_STAFF, 3_000);
          await pay(again, usd(3_000n));
          expect(await refundOf(of)).toMatchObject({ covered: true, given_back: true });
          // given back: the payer sees only the refund that was paid
          expect(await payerSees(of)).toBeUndefined();
          expect(await backOf(of)).toEqual(usd(3_000n));
          // 95.50 of the charge are left
          expect(await refusal(of.paymentId, OTHER_STAFF, 9_551)).toMatchObject(TOO_MUCH);
        });

        test.each(['first', 'second'])(
          'a second one covered the closed rest, and both fail, the %s before the other: the rest does not come back',
          async (order) => {
            const { of, first } = await restClosed();
            const second = byHand(2_000);
            await look(of, 'DECLINED', { others: [first, second] });
            await recordFound(of);
            const [one, other] = order === 'first' ? [first, second] : [second, first];
            const takeOne = async (others: readonly Shown[]) => {
              later();
              await look(of, 'DECLINED', { others });
              await takeBackFailed(of);
              await settled(of, others);
            };
            await takeOne([failed(one), other]);
            if (order === 'first') {
              expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
              await isOwedAgain(of, 3_000);
              // what the second one covers was closed as not owed, so it is no room either
              expect(await refused(propose(of, 3_001, OTHER_STAFF))).toEqual({
                precondition: 'MORE_THAN_OWED',
              });
            } else {
              expect(await openKinds(of.paymentId)).toEqual([]);
              expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED' });
            }
            await takeOne([failed(one), failed(other)]);
            expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
            await isOwedAgain(of, 3_000);
            expect(await backOf(of)).toEqual(usd(0n));
          },
        );

        test.each([
          { name: 'all of it', covered: 5_000 },
          { name: 'a part, and a person closed the rest', covered: 3_000 },
        ])(
          'the first one covered $name, the second one stood in for it and fails too: owed again, with an item',
          async ({ covered: minor }) => {
            const of = await declined();
            const [first, second] = [byHand(minor), byHand(6_000)];
            await look(of, 'DECLINED', { others: [first] });
            await recordFound(of);
            later();
            await closeItems(of.paymentId, THIRD_STAFF);
            later();
            await look(of, 'DECLINED', { others: [first, second] });
            await recordFound(of);
            for (const others of [
              [failed(first), second],
              [failed(first), failed(second)],
            ]) {
              // while the second one stands in, nothing is owed and no item says so
              expect(await openKinds(of.paymentId)).toEqual(ALERT);
              later();
              await look(of, 'DECLINED', { others });
              await takeBackFailed(of);
              await settled(of, others);
              if (others[1] === second) {
                expect(await openKinds(of.paymentId)).toEqual([]);
                await look(of, 'DECLINED', { others: [failed(first), failed(second)] });
              }
            }
            expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
            const seen = await refundOf(of);
            expect(seen).toMatchObject({ not_paid: 'OWED' });
            expect(seen?.still_owed_amount ?? wire(5_000)).toEqual(wire(minor));
            expect(await payerSees(of)).toMatchObject({ not_paid: 'OWED' });
            await propose(of, minor, OTHER_STAFF);
            await confirmOutside(of, THIRD_STAFF);
            expect(await backOf(of)).toEqual(usd(BigInt(minor)));
          },
        );

        test('it covered nothing of a refund that a person closed: that one stays as it was', async () => {
          const whole = await declined(4_000);
          const other = await askRefund(whole.paymentId, OTHER_STAFF, 3_000);
          fake.scripts.refund.script(answer('DECLINED', other.reference, null));
          await app.providerCalls.advance(other.ask);
          const first = byHand(1_000);
          const see = async (hand: Shown) => {
            later();
            await look(whole, 'DECLINED', { amount: usd(4_000n), others: [hand] });
            await look(other, 'DECLINED', { amount: usd(3_000n), others: [hand] });
          };
          await see(first);
          await recordFound(whole);
          for (const item of (await paymentOf(whole.paymentId)).reconciliation_items) {
            if (item.refund_id !== other.refundId || item.status !== 'OPEN') continue;
            await inTx((tx) =>
              closeAlert(app, tx, {
                actor: person(THIRD_STAFF),
                paymentId: whole.paymentId,
                reconciliationItemId: item.id,
                reason: 'not owed',
                expectedVersion: item.version,
              }),
            );
          }
          await see(failed(first));
          await takeBackFailed(whole);
          await closeItems(whole.paymentId, THIRD_STAFF, ALERT);
          await see(failed(first));
          expect(await openKinds(whole.paymentId)).toEqual(['PROVIDER_DECLINED']);
          expect(await refundOf(whole)).toMatchObject({ not_paid: 'OWED' });
          expect(await refundOf(whole)).not.toHaveProperty('still_owed_amount');
          const closed = await refundOf(other);
          expect(closed).toMatchObject({ not_paid: 'CLOSED' });
          expect(closed).not.toHaveProperty('covered');
        });

        test('G-COM-005-39: the clock is set back before the person closes the rest: only what it covered is owed again', async () => {
          const of = await declined();
          const first = byHand(3_000);
          await look(of, 'DECLINED', { others: [first] });
          later();
          await recordFound(of);
          const recordedAt = world.now;
          world.now = new Date(recordedAt.getTime() - 30_000);
          await closeItems(of.paymentId, THIRD_STAFF);
          world.now = recordedAt;
          await takeBack(of, first);
          await settled(of, [failed(first)]);
          expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
          await isOwedAgain(of, 3_000);
        });

        test('three were declined, one of them asked for anew, and Fixora paid a part since: all that it covered is owed again, with items', async () => {
          const first = await declined(4_000);
          const { paymentId } = first;
          const declinedToo = async (minor: number) => {
            const one = await askRefund(paymentId, OTHER_STAFF, minor);
            fake.scripts.refund.script(answer('DECLINED', one.reference, null));
            await app.providerCalls.advance(one.ask);
            later();
            await look(one, 'DECLINED', { amount: usd(BigInt(minor)) });
            return one;
          };
          const small = await declinedToo(1_000);
          const anew = await declinedToo(4_000);
          // everybody looks at the first one, so an alert stands there and nothing but the refunds themselves says
          // what is owed for the other two
          const see = async (hand: Shown) => {
            later();
            await look(first, 'DECLINED', { amount: usd(4_000n), others: [hand] });
          };
          // 50.00 are owed. By hand 30.00: all of the small one, and 20.00 of the one that was asked for anew
          const hand = byHand(3_000);
          await see(hand);
          await recordFound(first);
          await closeItems(paymentId, THIRD_STAFF, ALERT);
          await see(hand);
          expect(await refundOf(small)).toMatchObject({ not_paid: 'CLOSED', covered: true });
          expect(await refundOf(anew)).toMatchObject({ still_owed_amount: wire(2_000) });
          await pay(await askRefund(paymentId, OTHER_STAFF, 2_000), usd(2_000n));
          await closeItems(paymentId, THIRD_STAFF);
          expect(await openKinds(paymentId)).toEqual([]);

          await see(failed(hand));
          expect(await refundOf(anew)).toMatchObject({ not_paid: 'CLOSED' });
          await takeBackFailed(first);
          await see(failed(hand));
          await closeItems(paymentId, THIRD_STAFF, ALERT);
          expect(await openKinds(paymentId)).toEqual(['PROVIDER_DECLINED', 'PROVIDER_DECLINED']);
          const whole = await refundOf(small);
          expect(whole).toMatchObject({ not_paid: 'OWED' });
          expect(whole).not.toHaveProperty('still_owed_amount');
          await isOwedAgain(anew, 2_000);
          expect(await refundOf(first)).not.toMatchObject({ not_paid: 'OWED' });
        });

        test('the company was not paid yet: the item about its pay and the one about this refund never say different things', async () => {
          await inTx(settleOpenCaptures);
          const of = await declined();
          const { paymentId } = of;
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true,
              subject: 'CAPTURE',
              status: 'SUCCEEDED',
              providerReference: await chargeOf(paymentId),
              amount: usd(12_550n),
              occurredAt: AT,
              processingFee: usd(300n),
            }),
          );
          await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) });
          await inTx(async (tx) => {
            const { rows } = await tx.query<{ work_order_id: string }>(
              'SELECT work_order_id FROM commerce.payments WHERE id = $1',
              [paymentId],
            );
            return consumedFactRepository.recordServiceFact(tx, {
              kind: 'WORK_COMPLETED',
              subjectId: randomUUID(),
              workOrderId: String(rows[0]?.work_order_id),
              eventId: randomUUID(),
              occurredAt: AT,
            });
          });
          const PAY = ['PAY_WAITS_REFUND_PAID'];
          /** What is open after the regular check looked twice. */
          const afterCheck = async () => {
            for (let run = 0; run < 2; run += 1) {
              const { outcomes } = await app.jobs.tellOfUndecidedPay();
              expect(outcomes.undecided_pay_failed).toBeUndefined();
            }
            return openKinds(paymentId);
          };
          // nothing was given back: only the refund is owed
          expect(await afterCheck()).toEqual(['PROVIDER_DECLINED']);

          const hand = byHand(3_000);
          await look(of, 'DECLINED', { others: [hand] });
          await recordFound(of);
          await closeItems(paymentId, THIRD_STAFF, ALERT);
          expect(await afterCheck()).toEqual([...PAY, 'PROVIDER_DECLINED']);
          // 20.00 are owed, and the item about the pay is no item of that refund
          expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(2_000) });
          await closeItems(paymentId, THIRD_STAFF, ['PROVIDER_DECLINED']);
          expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED' });
          expect(await refused(closeItems(paymentId, THIRD_STAFF, PAY))).toEqual({
            reason: 'PAY_UNDECIDED',
          });

          // the refund made by hand failed: 30.00 are owed again, and nothing was given back any more
          await takeBack(of, hand);
          await settled(of, [failed(hand)]);
          await isOwedAgain(of, 3_000);
          await closeItems(paymentId, THIRD_STAFF, PAY);
          expect(await afterCheck()).toEqual(['PROVIDER_DECLINED']);

          // given back another way: nothing is owed, and the pay waits again
          await propose(of, 3_000, OTHER_STAFF);
          await confirmOutside(of, THIRD_STAFF);
          expect(await afterCheck()).toEqual(PAY);
          expect(await refundOf(of)).toMatchObject({ covered: true });
        });

        test('closed before it was recorded: it stays closed', async () => {
          const of = await declined();
          await closeItems(of.paymentId, THIRD_STAFF);
          const first = byHand(3_000);
          later();
          await look(of, 'DECLINED', { others: [first] });
          await recordFound(of);
          await closeItems(of.paymentId, THIRD_STAFF);
          await takeBack(of, first);
          await settled(of, [failed(first)]);
          expect(await openKinds(of.paymentId)).toEqual([]);
          expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED' });
          expect(await refused(propose(of, 1, OTHER_STAFF))).toEqual({
            precondition: 'REFUND_NOT_OWED',
          });
        });

        test('two refunds lose what one record covered: each is owed again for that, with an item of its own', async () => {
          const whole = await declined(3_000);
          const other = await askRefund(whole.paymentId, OTHER_STAFF, 2_000);
          fake.scripts.refund.script(answer('DECLINED', other.reference, null));
          await app.providerCalls.advance(other.ask);
          // 30.00 of the first one and 10.00 of the other one are covered; the last 10.00 are closed as not owed
          const first = byHand(4_000);
          const see = async (hand: Shown) => {
            later();
            await look(whole, 'DECLINED', { amount: usd(3_000n), others: [hand] });
            await look(other, 'DECLINED', { amount: usd(2_000n), others: [hand] });
          };
          await see(first);
          await recordFound(whole);
          await closeItems(whole.paymentId, THIRD_STAFF);
          await see(first);
          expect(await refundOf(whole)).toMatchObject({ covered: true });
          expect(await refundOf(other)).toMatchObject({ not_paid: 'CLOSED' });
          await see(failed(first));
          await takeBackFailed(whole);
          await closeItems(whole.paymentId, THIRD_STAFF, ALERT);
          await see(failed(first));
          expect(await openKinds(whole.paymentId)).toEqual([
            'PROVIDER_DECLINED',
            'PROVIDER_DECLINED',
          ]);
          expect(await refundOf(whole)).toMatchObject({ not_paid: 'OWED' });
          expect(await refundOf(whole)).not.toHaveProperty('still_owed_amount');
          await isOwedAgain(other, 1_000);
        });
      });

      test('a part is covered: what is still owed and what is covered are told apart', async () => {
        const { of } = await covered(4_000);
        expect(await refundOf(of)).toMatchObject({
          not_paid: 'OWED',
          still_owed_amount: wire(1_000),
          outside_limit_amount: wire(5_000),
          covered_by_hand_amount: wire(4_000),
        });
        await propose(of, 1_000, OTHER_STAFF);
        await confirmOutside(of, THIRD_STAFF);
        // it came off what was owed; the one made by hand covers as much as before
        expect(await refundOf(of)).toMatchObject({
          covered: true,
          outside_limit_amount: wire(4_000),
          covered_by_hand_amount: wire(4_000),
        });
      });

      test('what a refund that Fixora asked for covers can not be written down', async () => {
        const of = await declined();
        await paid(5_000, of.paymentId, THIRD_STAFF);
        expect(await refundOf(of)).not.toHaveProperty('outside_limit_amount');
        expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual({
          precondition: 'REFUND_NOT_OWED',
        });
      });
    });

    test('one that is recorded has no request, so nothing can be written down for it', async () => {
      const of = await declined();
      await look(of, 'DECLINED', { others: [byHand(2_000)] });
      await recordFound(of);
      const refundId = String((await paymentOf(of.paymentId)).refunds.at(-1)?.id);
      expect(refundId).not.toBe(of.refundId);
      const error = await appRejection(propose({ ...of, refundId }, 2_000));
      expect(error.details).toEqual({ precondition: 'REFUND_NOT_REQUESTED' });
    });
  });

  test('two people confirm at once: one record counts once', async () => {
    const of = await declined();
    await propose(of);
    const settled = await Promise.allSettled([
      confirmOutside(of, OTHER_STAFF),
      confirmOutside(of, THIRD_STAFF),
    ]);
    expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
    expect((await refundOf(of))?.given_back_outside).toHaveLength(1);
  });

  test('confirmed while a refund of the whole charge waits to be sent: nothing is sent', async () => {
    const of = await paid();
    await failedLater(of);
    const next = await askRefund(of.paymentId, THIRD_STAFF, 12_000);
    // no command does this while that refund waits; whatever wrote it, the claim counts it
    await writtenBehind(of);
    const [record] = await recordsOf(of);
    expect(await refused(confirmOutside(of))).toHaveProperty('precondition');
    await inTx((tx) =>
      tx.query(
        `INSERT INTO commerce.refund_outside_decisions
           (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
         VALUES ($1, $2, $3, 'CONFIRMED', $4, now())`,
        [String(record?.id), of.refundId, STAFF, OTHER_STAFF],
      ),
    );
    const calls = sent();
    fake.scripts.refund.script(answer('SUCCEEDED', next.reference, usd(12_000n)));
    await app.providerCalls.advance(next.ask);
    expect(sent()).toBe(calls);
  });

  test('the provider says later that it paid after all: a person is told, and nothing more goes out', async () => {
    const of = await declined();
    await givenOutside(of);
    await reported(of, 'CONFIRMED', FIFTY);
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    expect(await refused(propose(of, 1))).toHaveProperty('precondition');
    expect(await refusal(of.paymentId, THIRD_STAFF, 1_000)).toHaveProperty('precondition');
    // what was given back another way is still told
    expect(await refundOf(of)).toMatchObject({ given_back_outside: [{ amount: wire(5_000) }] });
    const alert = (await paymentOf(of.paymentId)).reconciliation_items.find(
      (i) => i.status === 'OPEN',
    );
    if (alert === undefined) throw new Error('no alert');
    // whoever confirmed that had a part in that money, so another person confirms how the alert ended
    expect(
      await appRejection(inTx((tx) => confirmAlertAs(app, tx, person(OTHER_STAFF), alert))),
    ).toMatchObject({ details: { reason: 'OWN_ACT' } });
  });

  test('whoever confirmed money given back another way for one refund had a part in the others of that payment', async () => {
    const of = await declined();
    const other = await declined(1_000, of.paymentId);
    await givenOutside(of);
    await reported(other, 'CONFIRMED', usd(1_000n));
    const alert = (await paymentOf(of.paymentId)).reconciliation_items.find(
      (i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT',
    );
    if (alert === undefined) throw new Error('no alert');
    expect(
      await appRejection(inTx((tx) => confirmAlertAs(app, tx, person(OTHER_STAFF), alert))),
    ).toMatchObject({ details: { reason: 'OWN_ACT' } });
  });

  test('refused: the payer, a member of the company, a refund that was paid, never sent, or closed as not owed', async () => {
    const of = await declined();
    expect((await appRejection(propose(of, 5_000, payerOf(of.paymentId)))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    const { payeeOrganizationId } = await paymentRow(of);
    world.memberships.set(THIRD_STAFF, [payeeOrganizationId]);
    expect((await appRejection(propose(of, 5_000, THIRD_STAFF))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    await propose(of);
    for (const by of [payerOf(of.paymentId), THIRD_STAFF]) {
      expect((await appRejection(confirmOutside(of, by))).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
    }
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await refused(propose(of))).toEqual({ precondition: 'REFUND_NOT_OWED' });
    expect(await refused(confirmOutside(of))).toEqual({ precondition: 'REFUND_NOT_OWED' });
    expect(await refused(propose(await paid()))).toEqual({ precondition: 'REFUND_NOT_REQUESTED' });
    const waiting = await askRefund(await captured());
    expect(await refused(propose(waiting))).toEqual({ precondition: 'REFUND_NOT_OWED' });
  });

  test('the payer is refused as the payer before anything else is said, also about a refund that does not exist', async () => {
    const of = await declined();
    const unknown = { ...of, refundId: randomUUID() };
    expect((await appRejection(propose(unknown))).code).toBe('COMMERCE_REFUND_NOT_FOUND');
    expect((await appRejection(propose(unknown, 5_000, payerOf(of.paymentId)))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
  });

  test('a refund that was closed before it was sent is owed, and still not written down: it can be sent', async () => {
    const of = await askRefund(await captured());
    const itemId = randomUUID();
    await inTx(async (tx) => {
      await tx.query(
        `INSERT INTO commerce.reconciliation_items
           (id, kind, payment_id, currency, difference_minor, detected_at)
         VALUES ($1, 'PROVIDER_CALL_NOT_SENT', $2, 'USD', 0, $3)`,
        [itemId, of.paymentId, world.now],
      );
      await tx.query(
        `UPDATE commerce.provider_call_intents
            SET resolution = 'RECONCILIATION', resolved_at = $3, reconciliation_item_id = $2
          WHERE operation_id = $1`,
        [of.ask.operationId, itemId, world.now],
      );
    });
    expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
    expect(await refused(propose(of))).toEqual({ precondition: 'REFUND_NEVER_SENT' });
    expect(await recordsOf(of)).toEqual([]);
  });

  test('whoever confirmed that the refund took nothing does not write this down, and another person does', async () => {
    const of = await paid();
    await failedLater(of);
    expect(await refused(propose(of, 5_000, OTHER_STAFF))).toEqual({
      precondition: 'SECOND_PERSON_NEEDED',
    });
    await propose(of, 5_000, THIRD_STAFF);
    await confirmOutside(of, STAFF);
    expect(await refundOf(of)).toMatchObject({ covered: true });
  });

  test('a dispute was reported: nothing is written down and nothing confirmed', async () => {
    const of = await declined();
    await propose(of);
    await report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      amount: usd(12_550n),
      occurredAt: AT,
      dispute: { stage: 'OPENED', disputedReference: await chargeOf(of.paymentId) },
    });
    expect((await appRejection(propose(of))).code).toMatch(/^COMMERCE_/);
    expect((await appRejection(confirmOutside(of))).code).toMatch(/^COMMERCE_/);
    expect(await refundOf(of)).not.toHaveProperty('given_back_outside');
  });

  test('a dispute the payment does not show was reported: the bank may be taking that money, so nothing is written down', async () => {
    const paidPart = await paid(2_000);
    const of = await declined(5_000, paidPart.paymentId, [
      shown(paidPart.reference, 'SUCCEEDED', usd(2_000n)),
    ]);
    await propose(of);
    await report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      amount: usd(10_550n),
      occurredAt: AT,
      dispute: { stage: 'OPENED', disputedReference: await chargeOf(of.paymentId) },
    });
    const REPORTED = { precondition: 'DISPUTE_REPORTED' };
    expect((await appRejection(propose(of))).details).toEqual(REPORTED);
    expect((await appRejection(confirmOutside(of))).details).toEqual(REPORTED);
    expect(await refundOf(of)).not.toHaveProperty('given_back_outside');
  });

  test.each([
    ['something of the charge is left', 6_000, { amount_minor: 6_000 }],
    ['nothing is left', 7_000, null],
  ] as const)(
    'beside an amount left aside for a dispute, %s: money given back another way counts there as well',
    async (_name, disputed, aside) => {
      const paidPart = await paid(2_000);
      const { paymentId } = paidPart;
      const of = await declined(5_000, paymentId, [
        shown(paidPart.reference, 'SUCCEEDED', usd(2_000n)),
      ]);
      await propose(of, 4_000);
      await confirmOutside(of);
      await report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID().slice(0, 12)}`,
        amount: usd(BigInt(disputed)),
        occurredAt: AT,
        dispute: { stage: 'CLOSED_LOST', disputedReference: await chargeOf(paymentId) },
      });
      const checker = randomUUID();
      await closeItems(paymentId, checker, ['PROVIDER_FACT_REFUSED']);
      // the provider's whole list does not show that dispute
      fake.scripts.listDisputes.script(succeed({ complete: true, disputes: [] }));
      const { version } = await paymentOf(paymentId);
      const { checkFollowUp } = await inTx((tx) =>
        app.commands.checkPaymentDisputes(tx, {
          actor: person(checker),
          paymentId,
          expectedVersion: version,
          reason: 'the report was refused',
        }),
      );
      expect(await app.disputeChecks.run(checkFollowUp)).toBe('MISSING_DISPUTE');
      // the charge is $125.50; $20 and $40 are back already
      expect(await paymentOf(paymentId)).toMatchObject({ dispute_left_aside: aside });
      if (aside === null) {
        expect(await refused(propose(of, 1))).toEqual({ precondition: 'DISPUTE_REPORTED' });
        return;
      }
      expect((await appRejection(propose(of, 551))).details).toMatchObject({
        rule: 'REFUND_EXCEEDS_REFUNDABLE',
      });
      await propose(of, 550);
      await confirmOutside(of);
      expect(await paymentOf(paymentId)).toMatchObject({ dispute_left_aside: null });
    },
  );

  test.each([
    ['tomorrow', { givenBackOn: '2999-01-01' }, 'given_back_on'],
    ['long before the refund', { givenBackOn: '2020-01-01' }, 'given_back_on'],
    ['no real day', { givenBackOn: '2026-02-30' }, 'given_back_on'],
    ['no reference', { reference: '  ' }, 'reference'],
    ['a card number', { reference: '4242 4242 4242 4242' }, 'reference'],
    ['a long reference', { reference: 'x'.repeat(101) }, 'reference'],
    ['no reason', { reason: '' }, 'reason'],
  ] as const)('refused as typed: %s', async (_name, input, field) => {
    const of = await declined();
    const error = await appRejection(propose(of, 5_000, STAFF, input));
    expect(error).toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: [field] },
    });
    expect(await recordsOf(of)).toEqual([]);
  });

  test('the audit names both people and the record, never the reference', async () => {
    const of = await declined();
    await givenOutside(of);
    const [record] = await recordsOf(of);
    const audited = [
      ...(await readAuditEvents(db(), { actorId: STAFF })),
      ...(await readAuditEvents(db(), { actorId: OTHER_STAFF })),
    ].filter(
      (row) => row.resource_id === of.paymentId && row.action.startsWith('payment.refund.outside'),
    );
    expect(audited).toMatchObject([
      { action: 'payment.refund.outside.propose', reason: 'the card could not take it' },
      {
        action: 'payment.refund.outside.confirm',
        after_summary: {
          refund_id: of.refundId,
          outside_record_id: record?.id,
          proposed_by_user_id: STAFF,
          confirmed_by_user_id: OTHER_STAFF,
        },
      },
    ]);
    expect(JSON.stringify(audited)).not.toContain('TEST-REF');
  });

  describe('G-COM-005-49: what came first is counted, whatever the clock says', () => {
    const HOUR = 60 * 60_000;
    const setBack = (): void => {
      world.now = new Date(world.now.getTime() - HOUR);
    };
    const ALERT = ['PROVIDER_ANSWER_CONFLICT'];
    /** Asked for on the same payment and declined, and a person looked at it. */
    const declinedToo = (paymentId: string, minor: number): Promise<Asked> => {
      later();
      return declined(minor, paymentId);
    };
    const found = (minor: number): Shown =>
      shown(`re_${randomUUID().slice(0, 12)}`, 'SUCCEEDED', usd(BigInt(minor)));
    const failed = (one: Shown): Shown => ({ ...one, status: 'DECLINED' });
    const see = async (of: Asked, minor: number, ...others: readonly Shown[]) => {
      later();
      await look(of, 'DECLINED', { amount: usd(BigInt(minor)), others });
    };
    const settle = async (of: Asked, action: 'RECORD_FOUND_REFUND' | 'TAKE_BACK_FOUND_REFUND') => {
      later();
      const payment = await paymentOf(of.paymentId);
      const list =
        action === 'RECORD_FOUND_REFUND' ? payment.found_refunds : payment.failed_found_refunds;
      const one = list?.[0];
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(action === 'RECORD_FOUND_REFUND' ? OTHER_STAFF : THIRD_STAFF),
          paymentId: of.paymentId,
          operationId: one?.operation_id,
          action,
          reason: 'the provider shows it',
          expectedVersion: payment.version,
          providerReadId: one?.id,
        }),
      );
    };
    /** Closes the open items about this refund only. */
    const closeItemOf = async (of: Asked, count = Infinity) => {
      const items = (await paymentOf(of.paymentId)).reconciliation_items.filter(
        (i) => i.status === 'OPEN' && i.refund_id === of.refundId && !ALERT.includes(i.kind),
      );
      for (const item of items.slice(0, count)) {
        await inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'not owed',
            expectedVersion: item.version,
          }),
        );
      }
    };
    /** What staff read as owed, in cents; the refunds of which nothing is owed are left out. */
    const owedOf = async (...all: readonly Asked[]): Promise<readonly (number | null)[]> =>
      Promise.all(
        all.map(async (of) => {
          const one = await refundOf(of);
          return one?.not_paid === 'OWED'
            ? (one.still_owed_amount ?? one.amount).amount_minor
            : null;
        }),
      );
    const itemsOf = async (of: Asked) =>
      (await paymentOf(of.paymentId)).reconciliation_items.filter(
        (i) => i.status === 'OPEN' && i.refund_id === of.refundId && !ALERT.includes(i.kind),
      ).length;
    /** The provider paid it after all, and two people recorded that. */
    const paidAfterAll = async (of: Asked, minor: number) => {
      const amount = usd(BigInt(minor));
      later();
      await reported(of, 'CONFIRMED', amount);
      await look(of, 'SUCCEEDED', { amount });
      await confirm(of);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
    };

    describe('the clock is set back by an hour, and every step goes on', () => {
      test('a refund is paid', async () => {
        const of = await askRefund(await captured());
        setBack();
        await pay(of, FIFTY);
        const refund = await refundOf(of);
        expect(refund).toMatchObject({ status: 'COMPLETED' });
        expect(Date.parse(String(refund?.completed_at))).toBeLessThan(
          Date.parse(String(refund?.requested_at)),
        );
      });

      test('a request about a hold or a charge still ends no earlier than it was asked for', async () => {
        const { paymentId } = await askRefund(await captured());
        const endedBefore = (operation: string) =>
          inTx((tx) =>
            tx.query(
              `INSERT INTO commerce.provider_call_intents
               SELECT (jsonb_populate_record(i, jsonb_build_object('operation_id', gen_random_uuid(),
                 'resolution', 'APPLIED', 'resolved_at', i.asked_at - interval '1 hour'))).*
                 FROM commerce.provider_call_intents i
                WHERE i.payment_id = $1 AND i.provider_operation = $2`,
              [paymentId, operation],
            ),
          );
        for (const operation of ['authorize', 'capture']) {
          await expect(endedBefore(operation)).rejects.toMatchObject({
            cause: { constraint: 'provider_call_intents_resolution_shape_check' },
          });
        }
        await expect(endedBefore('refund')).resolves.toBeDefined();
      });

      test('a declined one is sent again', async () => {
        const of = await declined();
        setBack();
        const { version } = await paymentOf(of.paymentId);
        await inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            refundId: of.refundId,
            expectedVersion: version,
            reason: 'the account works again',
          }),
        );
        const failedAt = (await refundOf(of))?.failed_at;
        expect(failedAt).toBe(world.now.toISOString());
        expect(await openKinds(of.paymentId)).toEqual([]);
      });

      test('the record of a paid one is taken back: it is owed since then, beside one paid before', async () => {
        const of = await paid();
        const before = await paid(2_000, of.paymentId);
        await reported(of, 'DECLINED', FIFTY);
        await look(of, 'DECLINED', {
          others: [shown(before.reference, 'SUCCEEDED', usd(2_000n))],
        });
        setBack();
        await confirm(of);
        expect(await owedOf(of)).toEqual([5_000]);
        expect(await itemsOf(of)).toBe(1);
      });

      test('two made by hand fail one after the other, the clock set back before each: only what they covered is owed', async () => {
        const of = await declined();
        const [first, second] = [found(3_000), found(1_000)];
        await see(of, 5_000, first);
        await settle(of, 'RECORD_FOUND_REFUND');
        await see(of, 5_000, first, second);
        await settle(of, 'RECORD_FOUND_REFUND');
        await closeItems(of.paymentId, THIRD_STAFF);
        expect(await owedOf(of)).toEqual([null]);
        for (const [others, owed] of [
          [[failed(first), second], 3_000],
          [[failed(first), failed(second)], 4_000],
        ] as const) {
          await see(of, 5_000, ...others);
          setBack();
          await settle(of, 'TAKE_BACK_FOUND_REFUND');
          await closeItems(of.paymentId, THIRD_STAFF, ALERT);
          await see(of, 5_000, ...others);
          await closeItems(of.paymentId, THIRD_STAFF, ALERT);
          expect(await owedOf(of)).toEqual([owed]);
          expect(await itemsOf(of)).toBe(1);
        }
      });
    });

    test('its item was closed once a new one had given the money back: that fails later, and one of the two is owed', async () => {
      const first = await declined();
      const second = await paid(5_000, first.paymentId, OTHER_STAFF);
      await closeItemOf(first);
      expect(await openKinds(first.paymentId)).toEqual([]);
      await failedLater(second);
      expect(await owedOf(first, second)).toEqual([null, 5_000]);
      expect(await refundOf(first)).toMatchObject({ covered: true });
      // that one is closed as not owed: nobody ever said that of the first one
      await closeItemOf(second);
      expect(await owedOf(first, second)).toEqual([5_000, null]);
      expect(await itemsOf(first)).toBe(1);
    });

    test('G-COM-005-50: covered and closed, then the one in its place is paid after all for the older one: owed, with an item', async () => {
      const a = await declined(4_000);
      const b = await declinedToo(a.paymentId, 3_000);
      const c = await declinedToo(a.paymentId, 3_000);
      // asked for in the place of the second one, so nothing is left of that when its item is closed
      expect(await owedOf(a, b, c)).toEqual([4_000, null, 3_000]);
      await closeItemOf(b);
      expect(await itemsOf(b)).toBe(0);
      await paidAfterAll(c, 3_000);
      expect(await owedOf(a, b)).toEqual([1_000, 3_000]);
      expect(await itemsOf(b)).toBe(1);
      expect(await itemsOf(a)).toBe(1);
    });

    test('RS-17: two items say that the later one is owed: the earlier one comes back with the last of them, once', async () => {
      const earlier = await declined();
      const instead = await declinedToo(earlier.paymentId, 5_000);
      await closeItemOf(earlier);
      await inTx(async (tx) => {
        const runtime = runtimeFor(db(), world, fake.providers);
        const intents = await runtime.intents.listIntentsForPayment(tx, earlier.paymentId);
        const intent = intents.find((i) => i.operationId === instead.ask.operationId);
        if (intent === undefined) throw new Error('no request');
        await openUnlinkedItem(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', {
          actor: { type: 'user', id: STAFF },
        });
      });
      expect(await itemsOf(instead)).toBe(2);
      await closeItemOf(instead, 1);
      expect(await owedOf(earlier, instead)).toEqual([null, 5_000]);
      expect(await itemsOf(earlier)).toBe(0);
      await closeItemOf(instead);
      expect(await owedOf(earlier, instead)).toEqual([5_000, null]);
      expect(await itemsOf(earlier)).toBe(1);
    });

    test('given back another way and paid after all: staff read at the other one how much is too much, and the payer does not', async () => {
      const a = await declined(4_000);
      const b = await declinedToo(a.paymentId, 3_000);
      await see(a, 4_000);
      await propose(a, 4_000);
      await confirmOutside(a, THIRD_STAFF);
      expect(await refundOf(b)).not.toHaveProperty('overpaid_amount');
      await paidAfterAll(a, 4_000);
      expect(await owedOf(b)).toEqual([3_000]);
      expect(await refundOf(b)).toMatchObject({ overpaid_amount: wire(4_000) });
      expect(await refundOf(a)).not.toHaveProperty('overpaid_amount');
      expect(await payerSees(b)).toMatchObject({ not_paid: 'OWED' });
      expect(await payerSees(b)).not.toHaveProperty('overpaid_amount');
    });

    describe('rows from before the numbers', () => {
      /** As they would be had they been written before the counter began, or after it and before the refunds had one. */
      const withoutNumbers = (paymentId: string, since: 'the counter' | 'this migration') =>
        inTx(async (tx) => {
          // no trigger and no check of a changed row: a row that is older was never numbered
          await tx.query('SET LOCAL session_replication_role = replica');
          const ofPayment = 'refund_id IN (SELECT id FROM commerce.refunds WHERE payment_id = $1)';
          await tx.query(
            'UPDATE commerce.refunds SET requested_no = NULL, ended_no = NULL WHERE payment_id = $1',
            [paymentId],
          );
          await tx.query(
            `UPDATE commerce.refund_outside_decisions SET decided_no = NULL WHERE ${ofPayment}`,
            [paymentId],
          );
          if (since === 'this migration') return;
          for (const change of [
            'provider_call_intents SET asked_no = NULL, changed_no = NULL',
            'reconciliation_items SET opened_no = NULL, closed_no = NULL',
            'found_refund_records SET recorded_no = NULL',
            'refund_take_backs SET read_no = NULL, confirmed_no = NULL',
          ]) {
            await tx.query(`UPDATE commerce.${change} WHERE payment_id = $1`, [paymentId]);
          }
        });

      test.each(['the counter', 'this migration'] as const)(
        'older than %s: the same is owed, and what happens next is counted behind them',
        async (since) => {
          const a = await declined(4_000);
          const b = await declinedToo(a.paymentId, 3_000);
          await see(a, 4_000);
          await propose(a, 1_000);
          await confirmOutside(a, THIRD_STAFF);
          const hand = found(3_500);
          await see(a, 4_000, hand);
          await settle(a, 'RECORD_FOUND_REFUND');
          await closeItems(a.paymentId, THIRD_STAFF, ALERT);
          // 30.00 of the first one and 5.00 of the second one are covered by hand; a person closes the rest of that
          expect(await owedOf(a, b)).toEqual([null, 2_500]);
          later();
          await closeItemOf(b);
          const read = async () => Promise.all([a, b].map(refundOf));
          const before = await read();
          await withoutNumbers(a.paymentId, since);
          expect(await read()).toEqual(before);

          await see(a, 4_000, failed(hand));
          await settle(a, 'TAKE_BACK_FOUND_REFUND');
          await closeItems(a.paymentId, THIRD_STAFF, ALERT);
          await see(a, 4_000, failed(hand));
          await closeItems(a.paymentId, THIRD_STAFF, ALERT);
          expect(await owedOf(a, b)).toEqual([3_000, 500]);
          expect([await itemsOf(a), await itemsOf(b)]).toEqual([1, 1]);
          // one that is asked for now stands behind all of them
          const c = await askRefund(a.paymentId, OTHER_STAFF, 3_000);
          fake.scripts.refund.script(answer('DECLINED', c.reference, null));
          await app.providerCalls.advance(c.ask);
          await see(c, 3_000, failed(hand));
          await closeItems(a.paymentId, THIRD_STAFF, ALERT);
          expect(await owedOf(a, b, c)).toEqual([null, 500, 3_000]);
        },
      );
    });

    describe('two at once: whichever is first, what is owed has an item, and nothing else has one', () => {
      const both = async (...steps: readonly (() => Promise<unknown>)[]) => {
        const done = await Promise.allSettled(steps.map((step) => step()));
        const refusedWith = done.flatMap((one) =>
          one.status === 'rejected' ? [(one.reason as { readonly code?: unknown }).code] : [],
        );
        // refused because the other one came first, and never because the database gave up on it
        for (const code of refusedWith) {
          expect([
            'VERSION_CONFLICT',
            'COMMERCE_PRECONDITION_NOT_MET',
            'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          ]).toContain(code);
        }
        expect(refusedWith.length).toBeLessThan(steps.length);
      };
      const agrees = async (...all: readonly Asked[]) => {
        for (const of of all) {
          const [owed] = await owedOf(of);
          expect(await itemsOf(of)).toBe(owed === null ? 0 : 1);
        }
      };

      test.each([1, 2, 3])(
        'a new refund is asked for, and a person closes the item (%i)',
        async () => {
          const of = await declined();
          const { version } = await paymentOf(of.paymentId);
          await both(
            () =>
              inTx((tx) =>
                app.commands.refundPayment(tx, {
                  actor: person(OTHER_STAFF),
                  paymentId: of.paymentId,
                  expectedVersion: version,
                  amount: wire(5_000),
                  reason: 'the card works again',
                }),
              ),
            () => closeItemOf(of),
          );
          await agrees(of);
        },
      );

      test.each([1, 2, 3])(
        'one made by hand is taken back, and a person closes the rest (%i)',
        async () => {
          const of = await declined();
          const hand = found(3_000);
          await see(of, 5_000, hand);
          await settle(of, 'RECORD_FOUND_REFUND');
          await closeItems(of.paymentId, THIRD_STAFF, ALERT);
          await see(of, 5_000, failed(hand));
          await both(
            () => settle(of, 'TAKE_BACK_FOUND_REFUND'),
            () => closeItemOf(of),
          );
          await closeItems(of.paymentId, THIRD_STAFF, ALERT);
          const [owed] = await owedOf(of);
          // closed first: only what was covered. Taken back first: all of it was owed, and was closed
          expect([3_000, 5_000, null]).toContain(owed);
          await agrees(of);
        },
      );

      test.each([1, 2, 3])(
        'two people confirm what was given back another way, and one is closed as not owed (%i)',
        async () => {
          const of = await declined();
          const instead = await declinedToo(of.paymentId, 5_000);
          await propose(instead, 2_000);
          await both(
            () => confirmOutside(instead, THIRD_STAFF),
            () => closeItemOf(instead),
          );
          await agrees(of, instead);
          const owed = (await owedOf(of, instead)).reduce<number>(
            (all, one) => all + (one ?? 0),
            0,
          );
          expect([3_000, 5_000]).toContain(owed);
        },
      );
    });
  });
});
