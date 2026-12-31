import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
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
  closeAlert,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  type TestApplication,
} from './application.test-support.js';

/**
 * A refund that the provider shows otherwise than Fixora knows it (FIX-COM-005 boxes 2 and 4): paid with another
 * amount (G-COM-005-17), paid as asked although something said otherwise (G-COM-005-20), sent twice and then
 * declined, or paid under the name of another refund (G-COM-005-13 point 6). Two people settle each; then what is
 * left can be refunded, and never more. $125.50 were charged. Test amounts and references only.
 */
const AT = new Date('2026-12-28T09:59:58.000Z');
const FIFTY = usd(5_000n);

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

describe('a refund that the provider shows otherwise', () => {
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

  async function askRefund(paymentId: string, actor = STAFF, minor = 5_000): Promise<Asked> {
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
    return payment.id;
  }

  type How = 'declined' | 'refused';
  /** The provider answers no, at the only attempt. */
  async function plainNo(how: How, paymentId?: string, minor = 5_000): Promise<Asked> {
    const of = await askRefund(paymentId ?? (await captured()), STAFF, minor);
    fake.scripts.refund.script(
      how === 'declined'
        ? answer('DECLINED', of.reference, null)
        : scriptedFailure(PROVIDER_REJECTED, 'refund'),
    );
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({ resolved: true });
    return of;
  }
  /** What the provider's record shows of that very request when a person asks. */
  const nothingOf = (of: Asked, how: How) =>
    how === 'refused'
      ? succeed({ found: false })
      : succeed({
          found: true,
          subject: 'REFUND',
          status: 'DECLINED',
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        });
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
  /** A staff member checks a refund the provider refused, and the provider shows these refunds. */
  async function check(of: Asked, how: How, refunds: readonly Shown[] = [], actor = STAFF) {
    fake.scripts.getPaymentStatus.script(nothingOf(of, how));
    fake.scripts.listRefunds.script(listed(...refunds));
    return ask(of, actor);
  }
  async function closeItems(paymentId: string, actor: string, only?: Asked): Promise<void> {
    for (const item of (await paymentOf(paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN' || item.refund_id !== (only?.refundId ?? item.refund_id)) continue;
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
  const clearOf = async (of: Asked) => {
    const kept = await inTx((tx) =>
      tx.query<{ clear: boolean }>(
        'SELECT clear FROM commerce.refund_checks WHERE operation_id = $1 ORDER BY id',
        [of.ask.operationId],
      ),
    );
    return kept.rows.map((row) => row.clear);
  };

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

  /** A refund that was asked for and that the provider answered with this amount. */
  async function answered(minor: number, amount: Money, paymentId?: string): Promise<Asked> {
    const of = await askRefund(paymentId ?? (await captured()), STAFF, minor);
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, amount));
    await app.providerCalls.advance(of.ask);
    return of;
  }
  /** STAFF asks, and the provider shows that refund as paid with this amount, and these in its list. */
  async function look(
    of: Asked,
    amount: Money,
    others: readonly Shown[] = [],
    { actor = STAFF, reference = of.reference, whole = true } = {},
  ) {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'SUCCEEDED',
        providerReference: reference,
        amount,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(
      whole
        ? listed(shown(reference, 'SUCCEEDED', amount), ...others)
        : succeed({ complete: false }),
    );
    return ask(of, actor);
  }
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

  describe('G-COM-005-17: paid with another amount than asked', () => {
    test.each([
      ['less', 6_000, 5_000],
      ['more', 5_000, 6_000],
    ] as const)(
      '%s: two people record what the provider gave back, and exactly the rest may follow',
      async (_name, asked, paid) => {
        const of = await answered(asked, usd(BigInt(paid)));
        expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', amount: wire(asked) });
        expect(await refusal(of.paymentId, OTHER_STAFF, 1_000)).toEqual({
          precondition: 'EARLIER_REQUEST_UNDECIDED',
        });
        await look(of, usd(BigInt(paid)));
        expect(await requestOf(of)).toMatchObject({
          provider_read: { found: 'NOTHING' },
          refund_shown: {
            amount: wire(paid),
            needs_second_person: true,
            read_by_user_id: STAFF,
          },
        });
        // whoever asked does not confirm it, and the alert is not closed instead
        expect(await refused(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
        expect(await refused(closeItems(of.paymentId, OTHER_STAFF))).toEqual({
          reason: 'CONFIRMATION_WAITING',
        });
        expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });

        await confirm(of);
        expect(await refundOf(of)).toMatchObject({
          status: 'COMPLETED',
          amount: wire(paid),
          asked_amount: wire(asked),
        });
        expect(await requestOf(of)).toMatchObject({ refund_shown: null });
        expect(await stateOf(of)).toBe('PARTIALLY_REFUNDED');
        expect(await openKinds(of.paymentId)).toEqual([]);

        // $125.50 were charged: what counts is what was given back, not what was asked for
        expect(await refused(askRefund(of.paymentId, STAFF, 12_550 - paid + 1))).toMatchObject(
          TOO_MUCH,
        );
        const rest = await askRefund(of.paymentId, STAFF, 12_550 - paid);
        await pay(rest, usd(BigInt(12_550 - paid)));
        expect(await stateOf(of)).toBe('REFUNDED');
      },
    );

    test('the event and the record name the amount that was given back, and both people', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY);
      await confirm(of);
      expect(
        appended
          .filter((e) => e.event_type === 'fixora.commerce.refund_completed')
          .map((e) => (e.payload as { amount: unknown }).amount),
      ).toEqual([wire(5_000)]);
      const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.paymentId && row.action === 'payment.reconcile.confirm',
      );
      expect(audited).toMatchObject([
        {
          after_summary: {
            refund_id: of.refundId,
            read_by_user_id: STAFF,
            confirmed_by_user_id: OTHER_STAFF,
          },
        },
      ]);
    });

    test('later news of the same amount changes nothing; of the asked amount a person is told', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY);
      await confirm(of);
      await reported(of, 'CONFIRMED', FIFTY);
      expect(await openKinds(of.paymentId)).toEqual([]);
      await reported(of, 'CONFIRMED', usd(6_000n));
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
    });

    test('the provider answers about another refund than the one that was asked about: nobody confirms it', async () => {
      const of = await plainNo('declined');
      await look(of, usd(6_000n), [], { reference: `re_${randomUUID().slice(0, 12)}` });
      expect(await requestOf(of)).toMatchObject({ refund_shown: null });
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED' });
    });

    test('more than was charged is never recorded', async () => {
      const of = await answered(6_000, usd(12_551n));
      await look(of, usd(12_551n));
      expect(await refused(confirm(of))).toMatchObject(TOO_MUCH);
      expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', amount: wire(6_000) });
    });

    test('together with an earlier refund it may not be more than was charged either', async () => {
      const first = await askRefund(await captured(), STAFF, 7_000);
      await pay(first, usd(7_000n));
      const of = await answered(5_000, usd(5_551n), first.paymentId);
      const known = [shown(first.reference, 'SUCCEEDED', usd(7_000n))];
      await look(of, usd(5_551n), known);
      expect(await refused(confirm(of))).toMatchObject(TOO_MUCH);
      // exactly all of it is fine
      await look(of, usd(5_550n), known);
      await confirm(of);
      expect(await stateOf(of)).toBe('REFUNDED');
    });

    test('a report since the read says something else, or the list was not read to its end: not confirmed', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY, [], { whole: false });
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      await look(of, FIFTY);
      await reported(of, 'CONFIRMED', usd(4_000n));
      expect(await refused(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
      // asked again, the provider's record stands
      await look(of, FIFTY);
      await confirm(of);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
    });

    test('only the newest read is confirmed, and one that shows nothing takes the offer back', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY);
      const older = (await requestOf(of)).provider_read?.id;
      await look(of, usd(4_000n));
      const { version } = await paymentOf(of.paymentId);
      expect(
        await refused(
          inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(OTHER_STAFF),
              paymentId: of.paymentId,
              operationId: of.ask.operationId,
              action: 'CONFIRM',
              reason: 'the provider shows it',
              expectedVersion: version,
              providerReadId: older,
            }),
          ),
        ),
      ).toEqual({ reason: 'READ_REPLACED' });
      fake.scripts.getPaymentStatus.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      );
      fake.scripts.listRefunds.script(listed());
      await ask(of, STAFF);
      expect(await requestOf(of)).toMatchObject({ refund_shown: null });
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    });

    test('another refund in the list that nobody knows stays an open question after the confirmation', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY, [shown('re_unknown', 'SUCCEEDED')]);
      await confirm(of);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect((await refusal(of.paymentId, OTHER_STAFF, 1_000))?.precondition).toBe(
        'EARLIER_ANSWER_IN_CONFLICT',
      );
    });

    test('the refund counts in the provider’s list with the amount that was given back', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, FIFTY);
      await confirm(of);
      const second = await plainNo('declined', of.paymentId);
      await check(second, 'declined', [shown(of.reference, 'SUCCEEDED')]);
      expect(await clearOf(second)).toEqual([true]);
      await check(second, 'declined', [shown(of.reference, 'SUCCEEDED', usd(6_000n))]);
      expect(await clearOf(second)).toEqual([true, false]);
    });
  });

  describe('G-COM-005-20: paid exactly as asked, although something said otherwise', () => {
    test('two people settle it', async () => {
      const of = await answered(6_000, FIFTY);
      await look(of, usd(6_000n));
      expect(await requestOf(of)).toMatchObject({
        provider_read: { found: 'SUCCEEDED' },
        refund_shown: { amount: wire(6_000), needs_second_person: true },
      });
      expect(await refused(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      await confirm(of);
      const refund = await refundOf(of);
      expect(refund).toMatchObject({ status: 'COMPLETED', amount: wire(6_000) });
      expect(refund).not.toHaveProperty('asked_amount');
      const rest = await askRefund(of.paymentId, STAFF, 6_550);
      await pay(rest, usd(6_550n));
      expect(await stateOf(of)).toBe('REFUNDED');
    });

    test('nothing says otherwise: one person is enough, as before', async () => {
      const of = await plainNo('declined');
      await look(of, FIFTY);
      expect(await requestOf(of)).toMatchObject({
        refund_shown: { amount: wire(5_000), needs_second_person: false },
      });
      await confirm(of, STAFF);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
    });
  });

  describe('a refund that took nothing of its own', () => {
    const WINDOW = 23 * 3_600;
    const age = (of: Asked, seconds: number) =>
      inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));

    /** Not taken at first, sent again by a person, and then declined. */
    async function sentTwice(minor = 12_000): Promise<Asked> {
      const of = await askRefund(await captured(), STAFF, minor);
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(of.ask);
      const { version } = await paymentOf(of.paymentId);
      const again = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'SEND_AGAIN',
          reason: 'the provider works again',
          expectedVersion: version,
        }),
      );
      fake.scripts.refund.script(answer('DECLINED', of.reference, null));
      await app.providerCalls.advance(followUpOf(again), { resolverUserId: STAFF });
      return of;
    }
    /** The provider's record of that request, twice: for the check of the refund, and for this proof. */
    async function prove(of: Asked, how: How, refunds: readonly Shown[], actor = STAFF) {
      const found =
        how === 'declined'
          ? nothingOf(of, how)
          : succeed({ found: false as const, nothingTaken: true as const });
      fake.scripts.getPaymentStatus.script(found, found);
      fake.scripts.listRefunds.script(listed(...refunds), listed(...refunds));
      return ask(of, actor);
    }

    test.each(['declined', 'refused'] as const)(
      'G-COM-005-17: sent twice and then declined; the provider shows it %s: two people end it, and all of it can be asked for again',
      async (how) => {
        const of = await sentTwice();
        const list = how === 'declined' ? [shown(of.reference, 'DECLINED')] : [];
        await check(of, how, list);
        await closeItems(of.paymentId, OTHER_STAFF);
        // it still counts: the last answer says nothing about the first try
        expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 12_000))).toMatchObject(TOO_MUCH);
        expect(await requestOf(of)).toMatchObject({ not_taken: { read: null } });

        await age(of, WINDOW);
        await prove(of, how, list);
        expect(await requestOf(of)).toMatchObject({
          not_taken: { read: { nothing_taken: true, read_by_user_id: STAFF } },
        });
        expect(await refused(confirm(of, STAFF, 'CONFIRM_NOT_TAKEN'))).toEqual({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
        const second = await askRefund(of.paymentId, STAFF, 12_000);
        await pay(second, usd(12_000n));
        expect(await refused(askRefund(of.paymentId, STAFF, 551))).toMatchObject(TOO_MUCH);
      },
    );

    test('it stays owed until later refunds cover it, each with the amount that was given back', async () => {
      const of = await sentTwice(6_000);
      await age(of, WINDOW);
      await prove(of, 'refused', []);
      await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      world.now = new Date(world.now.getTime() + 60_000);
      // $50 were asked for and $20 given back; $30 more are not the $60 that are owed
      const part = await askRefund(of.paymentId, STAFF, 5_000);
      fake.scripts.refund.script(answer('SUCCEEDED', part.reference, usd(2_000n)));
      await app.providerCalls.advance(part.ask);
      await look(part, usd(2_000n));
      await confirm(part);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      await pay(await askRefund(of.paymentId, STAFF, 3_000), usd(3_000n));
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      await askRefund(of.paymentId, STAFF, 1_000);
      expect(await openKinds(of.paymentId)).toEqual([]);
    });

    test('a report that it was paid: it is not ended', async () => {
      const of = await sentTwice();
      await age(of, WINDOW);
      await prove(of, 'declined', []);
      await reported(of, 'CONFIRMED', usd(12_000n));
      expect(await refused(confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN'))).toEqual({
        reason: 'REPORT_DISAGREES',
      });
    });

    describe('G-COM-002-29: a refund that was tried and not paid is carried to its end', () => {
      const outOfReach = async (of: Asked) => {
        fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
        await app.providerCalls.advance(of.ask);
      };
      const sendAgain = async (of: Asked) => {
        const { version } = await paymentOf(of.paymentId);
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            operationId: of.ask.operationId,
            action: 'SEND_AGAIN',
            reason: 'the provider works again',
            expectedVersion: version,
          }),
        );
      };

      const sendDeclinedAgain = async (of: Asked) => {
        const { version } = await paymentOf(of.paymentId);
        return inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            refundId: of.refundId,
            expectedVersion: version,
            reason: 'it was declined',
          }),
        );
      };

      test('tried twice and never taken, with every item closed: two people end it, and all of it can be asked for again', async () => {
        const of = await askRefund(await captured(), STAFF, 12_000);
        await outOfReach(of);
        const again = await sendAgain(of);
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        await app.providerCalls.advance(followUpOf(again), { resolverUserId: STAFF });
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await openKinds(of.paymentId)).toEqual([]);
        expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 12_000))).toMatchObject(TOO_MUCH);
        await age(of, WINDOW);
        await prove(of, 'refused', []);
        await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
        await pay(await askRefund(of.paymentId, STAFF, 12_000), usd(12_000n));
        expect(await refused(askRefund(of.paymentId, STAFF, 551))).toMatchObject(TOO_MUCH);
      });

      test('tried once, and then an earlier refund turns out to be paid: two people end it, and exactly the rest can go', async () => {
        const first = await plainNo('declined');
        await check(first, 'declined');
        world.now = new Date(world.now.getTime() + 60_000);
        const second = await askRefund(first.paymentId, OTHER_STAFF);
        await outOfReach(second);
        await reported(first, 'CONFIRMED', FIFTY);
        await sendAgain(second).then(
          (again) => app.providerCalls.advance(followUpOf(again), { resolverUserId: STAFF }),
          () => undefined,
        );
        await look(first, FIFTY);
        await confirm(first);
        await age(second, WINDOW);
        const list = [shown(first.reference, 'SUCCEEDED')];
        await prove(second, 'refused', list);
        await prove(second, 'refused', list);
        await confirm(second, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
        expect(await refused(askRefund(first.paymentId, STAFF, 7_551))).toMatchObject(TOO_MUCH);
        await pay(await askRefund(first.paymentId, STAFF, 7_550), usd(7_550n));
        expect(await stateOf(first)).toBe('REFUNDED');
      });

      test('a real dispute of a partly refunded payment: two people end the refund that waits, and nothing more goes out', async () => {
        const first = await askRefund(await captured(), STAFF, 500);
        await pay(first, usd(500n));
        const of = await askRefund(first.paymentId, STAFF, 600);
        await outOfReach(of);
        const charge = await inTx((tx) =>
          tx.query<{ provider_reference: string }>(
            'SELECT provider_reference FROM commerce.payment_captures WHERE payment_id = $1',
            [of.paymentId],
          ),
        );
        await report({
          subject: 'DISPUTE',
          outcome: 'CONFIRMED',
          providerReference: `dp_${randomUUID().slice(0, 12)}`,
          amount: usd(12_550n),
          occurredAt: AT,
          dispute: {
            stage: 'CLOSED_LOST',
            disputedReference: String(charge.rows[0]?.provider_reference),
          },
        });
        const before = sent();
        await age(of, WINDOW);
        const list = [shown(first.reference, 'SUCCEEDED', usd(500n))];
        await prove(of, 'refused', list);
        await prove(of, 'refused', list);
        await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
        expect(sent()).toBe(before);
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await openKinds(of.paymentId)).toEqual([]);
        expect(await refused(askRefund(of.paymentId, STAFF, 100))).toEqual({
          precondition: 'DISPUTE_REPORTED',
        });
      });

      test('declined, and it was too large: closed as not owed, it stops counting, and what is owed goes out', async () => {
        const of = await plainNo('declined', undefined, 10_000);
        await check(of, 'declined');
        expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 5_000))).toMatchObject(TOO_MUCH);
        await closeItems(of.paymentId, OTHER_STAFF);
        world.now = new Date(world.now.getTime() + 60_000);
        await pay(await askRefund(of.paymentId, STAFF, 5_000), FIFTY);
        expect(await openKinds(of.paymentId)).toEqual([]);
        // its record stays, and nobody sends all of it now that a part was given back
        expect(await refundOf(of)).toMatchObject({ status: 'REQUESTED', not_paid: 'CLOSED' });
        expect(await refused(sendDeclinedAgain(of))).toEqual({
          precondition: 'REFUND_PARTLY_COVERED',
        });
        expect(await refused(askRefund(of.paymentId, STAFF, 7_551))).toMatchObject(TOO_MUCH);
      });

      test('closed as not owed, and it turns out to be paid before the smaller one goes out: nothing is sent', async () => {
        const of = await plainNo('declined', undefined, 10_000);
        await check(of, 'declined');
        await closeItems(of.paymentId, OTHER_STAFF);
        const smaller = await askRefund(of.paymentId, STAFF, 5_000);
        await reported(of, 'CONFIRMED', usd(10_000n));
        const before = sent();
        await app.providerCalls.advance(smaller.ask);
        expect(sent()).toBe(before);
        expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
        expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 2_551))).toMatchObject(TOO_MUCH);
      });

      test('closed as not owed by mistake: it can still be sent again, and then it counts', async () => {
        const of = await plainNo('declined', undefined, 10_000);
        await check(of, 'declined');
        await closeItems(of.paymentId, OTHER_STAFF);
        await sendDeclinedAgain(of);
        expect(await refused(askRefund(of.paymentId, STAFF, 2_551))).toMatchObject(TOO_MUCH);
      });
    });

    /** One refund is recorded; the provider shows another one, that it had declined, under the same name. */
    async function sameName() {
      const first = await askRefund(await captured(), STAFF, 5_000);
      await pay(first, FIFTY);
      const of = { ...(await plainNo('refused', first.paymentId)), reference: first.reference };
      const list = [shown(first.reference, 'SUCCEEDED')];
      await look(of, FIFTY);
      return { first, of, list };
    }
    async function provesSameName(of: Asked, list: readonly Shown[], actor = STAFF) {
      const found = succeed({
        found: true as const,
        subject: 'REFUND' as const,
        status: 'SUCCEEDED' as const,
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
      });
      fake.scripts.getPaymentStatus.script(found, found);
      fake.scripts.listRefunds.script(listed(...list), listed(...list));
      return ask(of, actor);
    }

    test('G-COM-005-13 point 6: paid under the name of another refund; two people say that money went back once', async () => {
      const { first, of, list } = await sameName();
      // it is never recorded as a second refund
      expect(await requestOf(of)).toMatchObject({ refund_shown: null });
      expect(await refused(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect(await refused(closeItems(of.paymentId, OTHER_STAFF))).toEqual({
        reason: 'CONFIRMATION_WAITING',
      });
      expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 1_000))).toBeDefined();

      await age(of, WINDOW);
      await provesSameName(of, list);
      expect(await refused(confirm(of, STAFF, 'CONFIRM_NOT_TAKEN'))).toEqual({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
      // this one gave nothing back, so staff still see it as owed until a refund covers it (NT-8)
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      expect(await refundOf(first)).toMatchObject({ status: 'COMPLETED', amount: wire(5_000) });

      // $75.50 are left, and not a cent more
      expect(await refused(askRefund(of.paymentId, STAFF, 7_551))).toMatchObject(TOO_MUCH);
      const rest = await askRefund(of.paymentId, STAFF, 7_550);
      expect(await openKinds(of.paymentId)).toEqual([]);
      await pay(rest, usd(7_550n));
      expect(await stateOf(of)).toBe('REFUNDED');
    });

    test('point 6: a refund in the list that nobody knows, and it is not ended', async () => {
      const { of, list } = await sameName();
      await age(of, WINDOW);
      await provesSameName(of, [...list, shown('re_unknown', 'SUCCEEDED')]);
      expect(await requestOf(of)).toMatchObject({ not_taken: { read: { nothing_taken: false } } });
      expect(await refused(confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN'))).toEqual({
        reason: 'NOTHING_TO_CONFIRM',
      });
    });

    test('point 6: news under another name after it was ended stops every further refund', async () => {
      const { of, list } = await sameName();
      await age(of, WINDOW);
      await provesSameName(of, list);
      await confirm(of, OTHER_STAFF, 'CONFIRM_NOT_TAKEN');
      await reported({ ...of, reference: `re_${randomUUID().slice(0, 12)}` }, 'CONFIRMED', FIFTY);
      expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 1_000))).toMatchObject({
        precondition: expect.stringMatching(/^EARLIER_/) as string,
      });
    });
  });

  test('a declined refund is still owed, but not once the provider shows it as on its way', async () => {
    const of = await plainNo('declined');
    expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'PENDING',
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(listed(shown(of.reference, 'PENDING')));
    await ask(of, STAFF);
    expect(await refundOf(of)).not.toHaveProperty('not_paid');
    // also once a person closed the alert about the two answers: not every alert can be closed meanwhile
    const items = (await paymentOf(of.paymentId)).reconciliation_items;
    const conflict = items.find((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT');
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.paymentId,
        reconciliationItemId: conflict?.id,
        reason: 'looked at it',
        expectedVersion: conflict?.version,
      }),
    );
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_DECLINED');
    expect(await refundOf(of)).not.toHaveProperty('not_paid');
  });

  describe('RS-12: one rule for what is still owed, for the payer, for staff and for the commands', () => {
    const later = () => {
      world.now = new Date(world.now.getTime() + 60_000);
    };
    const sendAgain = async (of: Asked, actor = OTHER_STAFF) => {
      const { version } = await paymentOf(of.paymentId);
      return inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          refundId: of.refundId,
          expectedVersion: version,
          reason: 'it was declined',
        }),
      );
    };
    const COVERED = { precondition: 'REFUND_COVERED' };
    const payerSees = async (of: Asked) => {
      const payment = await inTx((tx) =>
        tx.query<{ payer_user_id: string }>(
          'SELECT payer_user_id FROM commerce.payments WHERE id = $1',
          [of.paymentId],
        ),
      );
      const userId = String(payment.rows[0]?.payer_user_id);
      return (await app.queries.getPayment({ kind: 'payer', userId }, of.paymentId)).refunds;
    };
    const payerReads = async (of: Asked) => {
      const payment = await inTx((tx) =>
        tx.query<{ payer_user_id: string }>(
          'SELECT payer_user_id FROM commerce.payments WHERE id = $1',
          [of.paymentId],
        ),
      );
      const viewer = { kind: 'payer' as const, userId: String(payment.rows[0]?.payer_user_id) };
      const { refunds } = await app.queries.getPayment(viewer, of.paymentId);
      const one = await app.queries.getRefund(viewer, of.paymentId, of.refundId);
      expect(one).not.toHaveProperty('covered');
      return { list: refunds.map((r) => [r.id, r.not_paid ?? r.status]), one: one.not_paid };
    };

    test('a declined refund that another one gave back is owed to nobody and is not sent again', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('covered');
      later();
      const instead = await askRefund(of.paymentId, OTHER_STAFF);
      // on its way counts too, but nothing was given back yet
      expect(await refundOf(of)).not.toHaveProperty('given_back');
      expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED', covered: true });
      expect(await refused(sendAgain(of))).toEqual(COVERED);
      await pay(instead, FIFTY);
      expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED', covered: true });
      expect(await payerReads(of)).toEqual({
        list: [[instead.refundId, 'COMPLETED']],
        one: 'CLOSED',
      });
      const before = sent();
      expect(await refused(sendAgain(of))).toEqual(COVERED);
      expect(sent()).toBe(before);
      // its item waits for a person, who can close it
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refused(sendAgain(of, STAFF))).toEqual(COVERED);
    });

    test('a smaller one does not cover it: what is left stays owed, and all of it is not sent again', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      later();
      await pay(await askRefund(of.paymentId, OTHER_STAFF, 4_999), usd(4_999n));
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('covered');
      expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(1) });
      expect(await refused(sendAgain(of))).toEqual({ precondition: 'REFUND_PARTLY_COVERED' });
    });

    test('the one that was to give it back is declined too: that one is owed, once', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      later();
      const instead = await askRefund(of.paymentId, OTHER_STAFF);
      fake.scripts.refund.script(answer('DECLINED', instead.reference, null));
      await app.providerCalls.advance(instead.ask);
      expect(await refundOf(of)).toMatchObject({ covered: true });
      expect(await refundOf(instead)).toMatchObject({ not_paid: 'OWED' });
      expect(await payerReads(of)).toEqual({ list: [[instead.refundId, 'OWED']], one: 'CLOSED' });
      expect(await refused(sendAgain(of))).toEqual(COVERED);
    });

    test('paid after all, beside the one that was asked for in its place: nothing more is owed', async () => {
      const of = await plainNo('refused');
      await check(of, 'refused');
      later();
      const instead = await askRefund(of.paymentId, OTHER_STAFF);
      later();
      fake.scripts.refund.script(answer('DECLINED', instead.reference, null));
      await app.providerCalls.advance(instead.ask);
      expect(await refundOf(instead)).toMatchObject({ not_paid: 'OWED' });
      later();
      await look(of, FIFTY);
      await confirm(of);
      expect(await refundOf(of)).toMatchObject({ status: 'COMPLETED' });
      expect(await refundOf(instead)).toMatchObject({ not_paid: 'CLOSED', covered: true });
      expect(await refused(sendAgain(instead, STAFF))).toEqual(COVERED);
    });

    test('one that was paid before this one was asked for does not cover it, nor does a larger one paid after all', async () => {
      const first = await plainNo('refused');
      await look(first, FIFTY);
      await confirm(first);
      later();
      // the first one was paid already, so this one is a refund of its own
      const second = await askRefund(first.paymentId, OTHER_STAFF);
      fake.scripts.refund.script(answer('DECLINED', second.reference, null));
      await app.providerCalls.advance(second.ask);
      expect(await refundOf(second)).toMatchObject({ not_paid: 'OWED' });

      const large = await plainNo('refused');
      await check(large, 'refused');
      later();
      const small = await askRefund(large.paymentId, OTHER_STAFF, 3_000);
      fake.scripts.refund.script(answer('DECLINED', small.reference, null));
      await app.providerCalls.advance(small.ask);
      later();
      await look(large, FIFTY);
      await confirm(large);
      // it did not take the place of the larger one, so it may be owed beside it
      expect(await refundOf(small)).toMatchObject({ not_paid: 'OWED' });
    });

    const withdraw = async (of: Asked) => {
      const { version } = await paymentOf(of.paymentId);
      return inTx((tx) =>
        app.commands.withdrawUnsentRefund(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          refundId: of.refundId,
          expectedVersion: version,
          reason: 'another refund gave it back',
        }),
      );
    };
    const auditedRefunds = async (paymentId: string) =>
      (await readAuditEvents(db(), { actorId: OTHER_STAFF }))
        .filter((row) => row.resource_id === paymentId && row.action === 'payment.refund')
        .map((row) => (row.after_summary as Record<string, unknown>).declined_refunds_given_back);
    /** STAFF asks the provider about the declined refunds; its list shows exactly what Fixora recorded. */
    const checkAll = async (paymentId: string) => {
      const paid = await inTx((tx) =>
        tx.query<{ provider_reference: string; amount_minor: string }>(
          `SELECT provider_reference, amount_minor FROM commerce.refunds
           WHERE payment_id = $1 AND status = 'COMPLETED'`,
          [paymentId],
        ),
      );
      const list = paid.rows.map((row) =>
        shown(row.provider_reference, 'SUCCEEDED', usd(BigInt(row.amount_minor))),
      );
      for (const of of declinedOnes.filter((d) => d.paymentId === paymentId)) {
        await check(of, 'declined', list);
      }
    };
    const declinedOnes: Asked[] = [];
    /** One more refund of the payment, declined by the provider at its only try, and checked. */
    const declinedOf = async (paymentId: string, minor: number): Promise<Asked> => {
      later();
      const of = await askRefund(paymentId, STAFF, minor);
      fake.scripts.refund.script(answer('DECLINED', of.reference, null));
      await app.providerCalls.advance(of.ask);
      declinedOnes.push(of);
      await checkAll(paymentId);
      return of;
    };
    const paidOf = async (paymentId: string, minor: number, actor = OTHER_STAFF) => {
      later();
      const of = await askRefund(paymentId, actor, minor);
      await pay(of, usd(BigInt(minor)));
      await checkAll(paymentId);
      return of;
    };
    const payAgain = async (of: Asked, minor: number, actor = OTHER_STAFF): Promise<Asked> => {
      later();
      const answered = await sendAgain(of, actor);
      const again: Asked = {
        ...of,
        ask: followUpOf(answered),
        reference: `re_${randomUUID().slice(0, 12)}`,
        refundId: String((answered.data as { refund_id?: string }).refund_id),
      };
      await pay(again, usd(BigInt(minor)));
      return again;
    };
    const givenBack = async (of: Asked): Promise<number> =>
      (await paymentOf(of.paymentId)).refunds
        .filter((r) => r.status === 'COMPLETED')
        .reduce((sum, r) => sum + r.amount.amount_minor, 0);

    test('two are owed and the amount of one is paid: the other one stays owed, and is paid', async () => {
      const a = await declinedOf(await captured(), 4_500);
      const b = await declinedOf(a.paymentId, 2_500);
      await paidOf(a.paymentId, 4_500);
      expect(await refundOf(a)).toMatchObject({ covered: true, given_back: true });
      expect(await refundOf(b)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(b)).not.toHaveProperty('covered');
      expect((await payerReads(b)).list).toContainEqual([b.refundId, 'OWED']);
      expect(await refused(sendAgain(a))).toEqual(COVERED);
      await payAgain(b, 2_500);
      expect(await givenBack(a)).toBe(7_000);
      expect(await refundOf(a)).toMatchObject({ covered: true });
      expect((await payerReads(a)).list.map(([, reads]) => reads)).toEqual([
        'COMPLETED',
        'COMPLETED',
      ]);
    });

    test('or a new refund of that amount is paid: what was given back does not count twice', async () => {
      const a = await declinedOf(await captured(), 4_500);
      const b = await declinedOf(a.paymentId, 2_500);
      await paidOf(a.paymentId, 4_500);
      // 45, 25 and 45 leave 10.50 of the $125.50: the 25 fit only because the 45 given back do not count twice
      await paidOf(a.paymentId, 2_500);
      expect(await refundOf(b)).toMatchObject({ covered: true, given_back: true });
      expect(await givenBack(a)).toBe(7_000);
      expect(await auditedRefunds(a.paymentId)).toEqual([undefined, a.refundId]);
      // its record does not change: a refund that was sent is never withdrawn
      expect(await refused(withdraw(a))).toEqual({ precondition: 'REFUND_SENT' });
      expect(await refundOf(a)).not.toHaveProperty('failed_at');
      // now all that is left of the charge can go, and not a cent more
      expect(await refused(askRefund(a.paymentId, OTHER_STAFF, 5_551))).toMatchObject(TOO_MUCH);
      await paidOf(a.paymentId, 5_550);
      expect(await givenBack(a)).toBe(12_550);
      expect(await stateOf(a)).toBe('REFUNDED');
    });

    test('60 were declined and given back, and another 60 are owed for another reason: they go out', async () => {
      const a = await declinedOf(await captured(), 6_000);
      await paidOf(a.paymentId, 6_000);
      expect(await refused(askRefund(a.paymentId, OTHER_STAFF, 6_551))).toMatchObject(TOO_MUCH);
      await paidOf(a.paymentId, 6_000);
      expect(await givenBack(a)).toBe(12_000);
      expect(await refused(askRefund(a.paymentId, OTHER_STAFF, 551))).toMatchObject(TOO_MUCH);
      expect(await refused(sendAgain(a))).toEqual(COVERED);
    });

    test('whoever closed an alert about two answers does not use that it was given back', async () => {
      const a = await declinedOf(await captured(), 5_000);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'REFUND',
          status: 'PENDING',
          providerReference: a.reference,
          amount: usd(5_000n),
          occurredAt: AT,
        }),
      );
      fake.scripts.listRefunds.script(listed(shown(a.reference, 'PENDING', usd(5_000n))));
      await ask(a, STAFF);
      await checkAll(a.paymentId);
      await closeItems(a.paymentId, OTHER_STAFF);
      expect(await refundOf(a)).toMatchObject({ not_paid: 'CLOSED' });
      const third = randomUUID();
      await paidOf(a.paymentId, 5_000, third);
      expect(await refused(askRefund(a.paymentId, OTHER_STAFF, 5_000))).toMatchObject(TOO_MUCH);
      await paidOf(a.paymentId, 5_000, third);
      expect(await givenBack(a)).toBe(10_000);
    });

    test('nothing was given back: it goes on counting, whatever is asked for beside it', async () => {
      const a = await declinedOf(await captured(), 10_000);
      for (const minor of [2_551, 10_000]) {
        expect(await refused(askRefund(a.paymentId, OTHER_STAFF, minor))).toMatchObject(TOO_MUCH);
      }
      await payAgain(a, 10_000);
      await paidOf(a.paymentId, 2_550);
      expect(await stateOf(a)).toBe('REFUNDED');
    });

    test('a declined one is sent again while the same amount is asked for anew: one of them, in either order', async () => {
      for (const isRetryFirst of [true, false]) {
        const a = await declinedOf(await captured(), 6_000);
        await checkAll(a.paymentId);
        later();
        const { version } = await paymentOf(a.paymentId);
        const shared = {
          actor: person(OTHER_STAFF),
          paymentId: a.paymentId,
          expectedVersion: version,
          reason: 'at the same time',
        };
        const retry = () =>
          inTx((tx) => app.commands.retryDeclinedRefund(tx, { ...shared, refundId: a.refundId }));
        const anew = () =>
          inTx((tx) => app.commands.refundPayment(tx, { ...shared, amount: wire(6_000) }));
        const results = await Promise.allSettled(
          isRetryFirst ? [retry(), anew()] : [anew(), retry()],
        );
        const done = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        expect(done).toHaveLength(1);
        const reference = `re_${randomUUID().slice(0, 12)}`;
        fake.scripts.refund.script(answer('SUCCEEDED', reference, usd(6_000n)));
        for (const asked of done) await app.providerCalls.advance(followUpOf(asked));
        expect(await givenBack(a)).toBe(6_000);
        expect((await payerReads(a)).list.filter(([, reads]) => reads === 'OWED')).toEqual([]);
      }
    });

    test('a report that a given-back refund was paid after all: it counts again, also just before a send', async () => {
      const a = await declinedOf(await captured(), 6_000);
      await paidOf(a.paymentId, 6_000);
      later();
      const next = await askRefund(a.paymentId, OTHER_STAFF, 6_000);
      const before = sent();
      await reported(a, 'CONFIRMED', usd(6_000n));
      // 60 were paid, 60 may have been, and only 125.50 were charged
      fake.scripts.refund.script(answer('SUCCEEDED', next.reference, usd(6_000n)));
      await app.providerCalls.advance(next.ask);
      expect(sent()).toBe(before);
      expect(await givenBack(a)).toBe(6_000);
      expect(await openKinds(a.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
    });

    test('a part was given back: not all of it is sent again, a new refund gives back the rest', async () => {
      const of = await declinedOf(await captured(), 8_000);
      await paidOf(of.paymentId, 3_000);
      expect(await refundOf(of)).toMatchObject({
        not_paid: 'OWED',
        amount: wire(8_000),
        still_owed_amount: wire(5_000),
      });
      expect(await refused(sendAgain(of))).toEqual({ precondition: 'REFUND_PARTLY_COVERED' });
      // 20 would leave 30 owed that cannot go out any more, so the 80 still count
      expect(await refused(askRefund(of.paymentId, OTHER_STAFF, 2_000))).toMatchObject(TOO_MUCH);
      // 80 and 30 and 50 are more than the charge, but the 80 are given back by the other two
      await paidOf(of.paymentId, 5_000);
      expect(await givenBack(of)).toBe(8_000);
      expect(await refundOf(of)).toMatchObject({ covered: true, given_back: true });
      expect(await refundOf(of)).not.toHaveProperty('still_owed_amount');
      expect((await payerReads(of)).list.map(([, reads]) => reads)).toEqual([
        'COMPLETED',
        'COMPLETED',
      ]);
    });

    test('the one that took its place is closed as not owed: the earlier one is owed again, and once only', async () => {
      const of = await declinedOf(await captured(), 5_000);
      const instead = await declinedOf(of.paymentId, 5_000);
      expect(await refundOf(of)).toMatchObject({ covered: true });
      await closeItems(of.paymentId, OTHER_STAFF, of);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refundOf(instead)).toMatchObject({ not_paid: 'CLOSED' });
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('covered');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
      await payAgain(of, 5_000);
      // its new item is closed with it
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await refused(sendAgain(instead))).toEqual(COVERED);
      expect(await givenBack(of)).toBe(5_000);
    });

    test('G-COM-005-50: a person had closed the earlier one as not owed before: it stays closed when the one that took its place is closed too', async () => {
      const of = await declinedOf(await captured(), 5_000);
      await closeItems(of.paymentId, OTHER_STAFF);
      const instead = await declinedOf(of.paymentId, 5_000);
      expect(await refundOf(of)).toMatchObject({ covered: true });
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await openKinds(of.paymentId)).toEqual([]);
      for (const one of [of, instead]) {
        expect(await refundOf(one)).toMatchObject({ not_paid: 'CLOSED' });
      }
    });

    test('two are owed, the smaller one is sent again and paid: all of the other one is still owed, and goes out', async () => {
      const a = await declinedOf(await captured(), 4_500);
      const b = await declinedOf(a.paymentId, 2_500);
      await payAgain(b, 2_500);
      expect(await refundOf(a)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(a)).not.toHaveProperty('still_owed_amount');
      expect(await payerReads(a)).toMatchObject({ one: 'OWED' });
      expect((await payerSees(a)).find((r) => r.id === a.refundId)).not.toHaveProperty(
        'still_owed_amount',
      );
      await checkAll(a.paymentId);
      await payAgain(a, 4_500);
      expect(await givenBack(a)).toBe(7_000);
      expect(await openKinds(a.paymentId)).toEqual([]);
    });

    test('the reverse order: the later and larger one is sent again and paid, and nothing more is owed', async () => {
      const small = await declinedOf(await captured(), 2_500);
      const large = await declinedOf(small.paymentId, 4_500);
      await payAgain(large, 4_500);
      expect(await refundOf(small)).toMatchObject({ covered: true, given_back: true });
      expect(await refused(sendAgain(small))).toEqual(COVERED);
    });

    test('three are owed, and two are sent again and paid: the first one is still owed whole', async () => {
      const a = await declinedOf(await captured(), 4_500);
      const b = await declinedOf(a.paymentId, 2_500);
      const c = await declinedOf(a.paymentId, 1_000);
      await payAgain(c, 1_000);
      expect(await refundOf(b)).not.toHaveProperty('still_owed_amount');
      await checkAll(a.paymentId);
      await payAgain(b, 2_500);
      expect(await refundOf(a)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(a)).not.toHaveProperty('still_owed_amount');
      await checkAll(a.paymentId);
      await payAgain(a, 4_500);
      expect(await givenBack(a)).toBe(8_000);
    });

    /** The provider reports a dispute of the charge without an amount, so it is refused and a person gets it. */
    const disputed = async (paymentId: string) => {
      const charge = await inTx((tx) =>
        tx.query<{ provider_reference: string }>(
          'SELECT provider_reference FROM commerce.payment_captures WHERE payment_id = $1',
          [paymentId],
        ),
      );
      await report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID().slice(0, 12)}`,
        amount: null,
        occurredAt: AT,
        dispute: { stage: 'OPENED', disputedReference: String(charge.rows[0]?.provider_reference) },
      });
    };

    /** STAFF closes what was reported, and the provider shows no dispute at all. */
    const settledAsNone = async (paymentId: string) => {
      const { reconciliation_items } = await paymentOf(paymentId);
      for (const item of reconciliation_items) {
        if (item.status !== 'OPEN' || item.kind === 'PROVIDER_CALL_NOT_SENT') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'there is no dispute at the provider',
            expectedVersion: item.version,
          }),
        );
      }
      fake.scripts.listDisputes.script(succeed({ complete: true as const, disputes: [] }));
      const { version } = await paymentOf(paymentId);
      const { checkFollowUp } = await inTx((tx) =>
        app.commands.checkPaymentDisputes(tx, {
          actor: person(STAFF),
          paymentId,
          reason: 'there is no dispute at the provider',
          expectedVersion: version,
        }),
      );
      await app.disputeChecks.run(checkFollowUp);
    };

    test('one that was never sent is withdrawn after a later one gave the money back: no item is opened for it', async () => {
      const first = await askRefund(await captured(), STAFF);
      await disputed(first.paymentId);
      expect(await app.providerCalls.advance(first.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      await settledAsNone(first.paymentId);
      later();
      await pay(await askRefund(first.paymentId, OTHER_STAFF), FIFTY);
      expect(await refundOf(first)).toMatchObject({ covered: true, given_back: true });
      expect(await openKinds(first.paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      await withdraw(first);
      expect(await openKinds(first.paymentId)).toEqual([]);
    });

    test('the one that took its place was never sent and is withdrawn: the earlier one is owed again, and a person is told', async () => {
      const of = await declinedOf(await captured(), 5_000);
      later();
      const instead = await askRefund(of.paymentId, OTHER_STAFF);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refundOf(of)).toMatchObject({ covered: true });
      // a dispute is reported just before the send, so nothing is sent
      await disputed(of.paymentId);
      const before = sent();
      expect(await app.providerCalls.advance(instead.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      expect(sent()).toBe(before);
      await withdraw(instead);
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await refundOf(of)).not.toHaveProperty('covered');
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_DECLINED');
      const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.paymentId && row.action === 'payment.refund.withdraw',
      );
      expect(audit).toMatchObject([
        { after_summary: { opened_reconciliation_item_ids: expect.any(String) as string } },
      ]);
    });

    test('its own item is still open: no second one is opened', async () => {
      const of = await declinedOf(await captured(), 5_000);
      const instead = await declinedOf(of.paymentId, 5_000);
      const item = (await paymentOf(of.paymentId)).reconciliation_items.find(
        (i) => i.refund_id === instead.refundId,
      );
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        }),
      );
      expect(await refundOf(of)).toMatchObject({ not_paid: 'OWED' });
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
    });

    test('closed after a part was given back: the payer is promised nothing', async () => {
      const of = await declinedOf(await captured(), 5_000);
      await paidOf(of.paymentId, 2_000);
      const asPayer = async () => {
        const [one] = (await payerSees(of)).filter((r) => r.id === of.refundId);
        return one;
      };
      expect(await asPayer()).toMatchObject({ not_paid: 'OWED', still_owed_amount: wire(3_000) });
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await asPayer()).toMatchObject({ not_paid: 'CLOSED' });
      expect(await asPayer()).not.toHaveProperty('still_owed_amount');
      expect(await refundOf(of)).toMatchObject({ still_owed_amount: wire(3_000) });
    });

    test('nothing was asked in its place: closed is closed', async () => {
      const of = await declinedOf(await captured(), 5_000);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await refundOf(of)).toMatchObject({ not_paid: 'CLOSED' });
    });
  });

  test('RS-7: the whole charge given back for a part of it is not offered to be recorded', async () => {
    const of = await answered(5_000, usd(12_550n));
    await look(of, usd(12_550n));
    expect((await requestOf(of)).refund_shown).toBeNull();
    // one cent less can be recorded
    const less = await answered(5_000, usd(12_549n));
    await look(less, usd(12_549n));
    expect((await requestOf(less)).refund_shown).toMatchObject({ amount: wire(12_549) });
    await confirm(less);
    expect(await stateOf(less)).toBe('PARTIALLY_REFUNDED');
  });

  test('the database itself refuses one person for both steps, a second confirmation, and any change', async () => {
    const of = await answered(6_000, FIFTY);
    await look(of, FIFTY);
    const readId = (await requestOf(of)).provider_read?.id;
    const insert = (by: string, readBy = STAFF, minor = 5_000) =>
      handle.inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.refund_confirmations (refund_id, payment_id, provider_read_id,
             read_by_user_id, confirmed_by_user_id, currency, amount_minor)
           VALUES ($1, $2, $3, $4, $5, 'USD', $6)`,
          [of.refundId, of.paymentId, String(readId), readBy, by, minor],
        ),
      );
    await expect(insert(STAFF)).rejects.toBeDefined();
    // the first person is the one of the read, not anybody the writer names
    await expect(insert(STAFF, OTHER_STAFF)).rejects.toBeDefined();
    await expect(insert(OTHER_STAFF, STAFF, 0)).rejects.toBeDefined();
    await confirm(of);
    await expect(insert(OTHER_STAFF)).rejects.toBeDefined();
    for (const statement of [
      'UPDATE commerce.refund_confirmations SET amount_minor = 1',
      'DELETE FROM commerce.refund_confirmations',
      'TRUNCATE commerce.refund_confirmations',
    ]) {
      await expect(handle.inTx((tx) => tx.query(statement))).rejects.toBeDefined();
    }
  });
});
