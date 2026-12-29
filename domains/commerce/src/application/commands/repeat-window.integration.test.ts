import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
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
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication, FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  seenUnpaid,
} from './application.test-support.js';

/**
 * G-COM-005-25 (ADR-0019 PC-3): a raise, a charge or a refund that the provider did not take goes out
 * again under the same operation id for 23 hours only, because the provider may forget the id after
 * that. A person then finds out what became of it, and only a clear answer of the provider ends it.
 */
const HOUR = 3_600;
const WINDOW = 23 * HOUR;
const RAISED = 15_000n;
const REFUNDED = 12_000n;
const AT = new Date('2026-11-27T09:59:58.000Z');
type Operation = 'adjustAuthorization' | 'capture' | 'refund';

interface Asked {
  readonly job: Job;
  readonly id: string;
  /** The provider's reference of the hold. */
  readonly hold: string;
  readonly ask: FollowUp;
  readonly amount: Money;
}

const nothing = succeed({ found: false as const });
const noAnswer = scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus');

describe('G-COM-005-25: a request the provider did not take goes out again for 23 hours only', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const requestOf = async (of: Asked) =>
    (await paymentOf(of.id)).intents.find((i) => i.operation_id === of.ask.operationId);
  const itemsOf = async (id: string) =>
    (await paymentOf(id)).reconciliation_items.map((i) => `${i.kind}:${i.status}`);
  const age = (of: Asked, seconds: number) =>
    inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));
  const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const shows = (
    subject: 'REFUND' | 'CAPTURE',
    status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
    providerReference: string,
    amount: Money | null,
  ) =>
    succeed({ found: true as const, subject, status, providerReference, amount, occurredAt: AT });

  async function captureAsked(id: string): Promise<FollowUp> {
    const { version } = await paymentOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    );
  }

  async function refund(id: string, amount: Money, actor = STAFF): Promise<FollowUp> {
    const { version } = await paymentOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.refundPayment(tx, {
          actor: person(actor),
          paymentId: id,
          expectedVersion: version,
          amount: { amount_minor: Number(amount.amountMinor), currency: 'USD' },
          reason: 'the customer gets it back',
        }),
      ),
    );
  }

  /** A request of this kind that the provider did not take, at its only try. */
  async function notTaken(operation: Operation): Promise<Asked> {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    const { id } = payment;
    fake.scripts.authorize.script(answer('SUCCEEDED', hold, job.price));
    await app.providerCalls.advance(
      followUpOf(
        await inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(job.payerUserId),
            paymentId: id,
            expectedVersion: payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      ),
    );
    let ask: FollowUp;
    let amount = job.price;
    if (operation === 'adjustAuthorization') {
      amount = usd(RAISED);
      approveChange(world, job, amount);
      const { version } = await paymentOf(id);
      ask = followUpOf(
        await inTx((tx) =>
          app.commands.adjustAuthorization(tx, {
            actor: person(job.payerUserId),
            paymentId: id,
            expectedVersion: version,
          }),
        ),
      );
    } else {
      ask = await captureAsked(id);
      if (operation === 'refund') {
        fake.scripts.capture.script(answer('SUCCEEDED', hold, job.price));
        await app.providerCalls.advance(ask);
        amount = usd(REFUNDED);
        ask = await refund(id, amount);
      }
    }
    fake.scripts[operation].script(scriptedFailure(PROVIDER_UNAVAILABLE, operation));
    expect(await app.providerCalls.advance(ask)).toMatchObject({
      reconciliationKind: 'PROVIDER_NOT_APPLIED',
      resolved: false,
    });
    return { job, id, hold, ask, amount };
  }

  /** A person's READ, as the button does it; with `SEND_AGAIN` the order to send a refund again. */
  async function look(of: Asked, actor = STAFF, action: 'READ' | 'SEND_AGAIN' = 'READ') {
    const { version } = await paymentOf(of.id);
    const asked = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action,
        reason: 'what became of it',
        expectedVersion: version,
      }),
    );
    return app.providerCalls.advance(followUpOf(asked), { resolverUserId: actor });
  }

  /** The command refuses and writes nothing. */
  async function refused(of: Asked, act: () => Promise<unknown>) {
    const before = await paymentOf(of.id);
    const { code, details } = await appRejection(act());
    expect(await paymentOf(of.id)).toEqual(before);
    return { code, details };
  }

  /** A colleague records what the last READ showed. */
  async function confirm(of: Asked) {
    const { version } = await paymentOf(of.id);
    const read = (await requestOf(of))?.provider_read;
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action: 'CONFIRM',
        providerReadId: read?.id,
        reason: 'what the provider shows',
        expectedVersion: version,
      }),
    );
  }

  async function closeItems(id: string, actor = STAFF): Promise<void> {
    for (const item of (await paymentOf(id)).reconciliation_items) {
      if (item.status !== 'OPEN') continue;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(actor),
          paymentId: id,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  describe.each(['adjustAuthorization', 'capture', 'refund'] as const)('%s', (operation) => {
    test('just inside the time it goes out again, once, under the same id, and is applied', async () => {
      const of = await notTaken(operation);
      await age(of, WINDOW - 60);
      fake.scripts[operation].script(answer('SUCCEEDED', of.hold, of.amount));
      if (operation === 'refund') {
        // a question about a refund never sends it (FIX-COM-005 box 2)
        await look(of);
        expect(fake.scripts.refund.callCount).toBe(1);
      }
      const order = operation === 'refund' ? 'SEND_AGAIN' : 'READ';
      expect(await look(of, STAFF, order)).toMatchObject({ kind: 'APPLIED' });
      const sent = fake.sentInputs(operation).slice(-2) as { readonly operationId: string }[];
      expect(sent.map((s) => s.operationId)).toEqual([of.ask.operationId, of.ask.operationId]);
      expect(await itemsOf(of.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
    });

    test('after it nothing is sent, however often a person asks; the request ends and its item stays', async () => {
      const of = await notTaken(operation);
      await age(of, WINDOW + 1);
      const before = fake.scripts[operation].callCount;
      if (operation !== 'adjustAuthorization')
        fake.scripts.getPaymentStatus.script(nothing, nothing);
      await look(of);
      expect(await requestOf(of)).toMatchObject({ resolution: 'RECONCILIATION' });
      expect(await itemsOf(of.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      if (operation === 'adjustAuthorization') {
        expect(await appRejection(look(of))).toMatchObject({
          details: { reason: 'RESOLVED' },
        });
      } else await look(of);
      await app.providerCalls.advance(of.ask);
      expect(fake.scripts[operation].callCount).toBe(before);
      const audit = (await readAuditEvents(db(), { actorId: 'commerce.provider-answer' })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.request.not-sent-again',
      );
      const byPerson = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.request.not-sent-again',
      );
      expect([...audit, ...byPerson]).toMatchObject([
        {
          after_summary: {
            operation_id: of.ask.operationId,
            reason_code: 'REPEAT_WINDOW_OVER',
          },
        },
      ]);
    });

    test('a second try inside the time does not start it again', async () => {
      const of = await notTaken(operation);
      fake.scripts[operation].script(scriptedFailure(PROVIDER_UNAVAILABLE, operation));
      await look(of, STAFF, operation === 'refund' ? 'SEND_AGAIN' : 'READ');
      const before = fake.scripts[operation].callCount;
      expect(before).toBe(2);
      await age(of, WINDOW + 1);
      if (operation !== 'adjustAuthorization') fake.scripts.getPaymentStatus.script(nothing);
      await look(of);
      expect(fake.scripts[operation].callCount).toBe(before);
      expect(await requestOf(of)).toMatchObject({ resolution: 'RECONCILIATION' });
    });
  });

  test('a raise that ended so: the homeowner can ask for the same raise again', async () => {
    const of = await notTaken('adjustAuthorization');
    await age(of, WINDOW + 1);
    await look(of);
    const { version } = await paymentOf(of.id);
    const again = followUpOf(
      await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(of.job.payerUserId),
          paymentId: of.id,
          expectedVersion: version,
        }),
      ),
    );
    fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', of.hold, of.amount));
    expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
    const sent = fake.sentInputs('adjustAuthorization') as { readonly operationId: string }[];
    expect(sent.map((s) => s.operationId)).toEqual([of.ask.operationId, again.operationId]);
  });

  describe('a refund', () => {
    test('ordered to be sent after the time: nothing is sent, and the request ends', async () => {
      const of = await notTaken('refund');
      await age(of, WINDOW + 1);
      fake.scripts.getPaymentStatus.script(nothing);
      await look(of, STAFF, 'SEND_AGAIN');
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await requestOf(of)).toMatchObject({ resolution: 'RECONCILIATION' });
      expect(await itemsOf(of.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
    });

    test('that did arrive: the same READ finds it, and a person records it', async () => {
      const of = await notTaken('refund');
      await age(of, WINDOW + 1);
      fake.scripts.getPaymentStatus.script(shows('REFUND', 'SUCCEEDED', 're_first', usd(REFUNDED)));
      await look(of);
      expect(await itemsOf(of.id)).toEqual(
        expect.arrayContaining(['CONFIRMATION_REQUIRED:OPEN', 'PROVIDER_NOT_APPLIED:OPEN']),
      );
      await confirm(of);
      expect(await paymentOf(of.id)).toMatchObject({
        state: 'PARTIALLY_REFUNDED',
        refunds: [{ status: 'COMPLETED' }],
      });
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test.each([
      ['shows nothing of it', nothing],
      ['did not answer', noAnswer],
    ])(
      'the provider %s: it goes on counting, so the same money never goes back twice; the rest can be refunded',
      async (_name, shown) => {
        const of = await notTaken('refund');
        await age(of, WINDOW + 1);
        fake.scripts.getPaymentStatus.script(shown);
        await look(of);
        await closeItems(of.id);
        expect(await refused(of, () => refund(of.id, usd(REFUNDED)))).toEqual({
          code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
          details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' },
        });
        const rest = usd(of.job.price.amountMinor - REFUNDED);
        await inTx((tx) => seenUnpaid(tx, of.id));
        const second = await refund(of.id, rest);
        fake.scripts.refund.script(answer('SUCCEEDED', 're_rest', rest));
        expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
      },
    );
  });

  describe('a charge', () => {
    test('that did arrive: the same READ finds it, and a person records it', async () => {
      const of = await notTaken('capture');
      await age(of, WINDOW + 1);
      fake.scripts.getPaymentStatus.script(shows('CAPTURE', 'SUCCEEDED', of.hold, of.job.price));
      await look(of);
      await confirm(of);
      expect(await paymentOf(of.id)).toMatchObject({ state: 'CAPTURED' });
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('whose hold is still held: its alert stays, and once the hold is gone the payment ends (G-COM-005-14)', async () => {
      const of = await notTaken('capture');
      await age(of, WINDOW + 1);
      fake.scripts.getPaymentStatus.script(nothing);
      await look(of);
      expect((await refused(of, () => closeItems(of.id))).details).toEqual({
        reason: 'REQUEST_STUCK',
      });
      fake.scripts.getPaymentStatus.script(shows('CAPTURE', 'DECLINED', of.hold, null));
      await look(of);
      await confirm(of);
      expect(await paymentOf(of.id)).toMatchObject({ state: 'AUTH_FAILED' });
      expect(await itemsOf(of.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
    });
  });

  describe.each(['capture', 'adjustAuthorization'] as const)(
    'FIX-COM-005 box 2: a %s the provider did not take, and then news that the card was charged',
    (operation) => {
      const charged = (amount: Money, providerReference: string) =>
        ({ subject: 'CAPTURE', outcome: 'CONFIRMED', providerReference, amount }) as const;
      test.each([
        [
          'a charge of another amount',
          (of: Asked) => charged(usd(of.job.price.amountMinor - 1n), of.hold),
        ],
        [
          'a dispute of its hold',
          (of: Asked) =>
            ({
              subject: 'DISPUTE',
              outcome: 'CONFIRMED',
              providerReference: null,
              amount: of.job.price,
              dispute: { stage: 'OPENED', disputedReference: of.hold },
            }) as const,
        ],
      ])('%s: it is not sent again', async (_news, news) => {
        const of = await notTaken(operation);
        await report(news(of));
        await look(of);
        expect(fake.scripts[operation].callCount).toBe(1);
        expect(await paymentOf(of.id)).not.toMatchObject({ state: 'CAPTURED' });
        expect((await itemsOf(of.id)).some((item) => item.endsWith(':OPEN'))).toBe(true);
      });
    },
  );

  async function report(data: Omit<Parameters<typeof paymentWebhookData>[0], 'occurredAt'>) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({ ...data, occurredAt: AT }),
    );
    await inTx(async (tx) => {
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, delivery);
    });
  }

  test('a reported dispute would keep the refund open to be sent later: after the time it ends all the same', async () => {
    const of = await notTaken('refund');
    await report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: null,
      amount: of.job.price,
      dispute: { stage: 'OPENED', disputedReference: of.hold },
    });
    await look(of);
    expect(await requestOf(of)).toMatchObject({ resolution: null });
    await age(of, WINDOW + 1);
    fake.scripts.getPaymentStatus.script(nothing);
    await look(of);
    expect(await requestOf(of)).toMatchObject({ resolution: 'RECONCILIATION' });
    expect(fake.scripts.refund.callCount).toBe(1);
  });
});
