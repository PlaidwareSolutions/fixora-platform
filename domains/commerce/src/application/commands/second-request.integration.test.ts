import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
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
} from './application.test-support.js';

/**
 * G-COM-002-14: no second hold, raise or refund while the first may still succeed. A real PostgreSQL,
 * the scripted provider; the first call is held open, so its answer arrives when the test says so.
 */
type Kind = 'authorize' | 'adjustAuthorization' | 'refund';
const KINDS = ['authorize', 'adjustAuthorization', 'refund'] as const;
const SUBJECT = {
  authorize: 'AUTHORIZATION',
  adjustAuthorization: 'AUTHORIZATION_ADJUSTMENT',
  refund: 'REFUND',
} as const;
const AT = new Date('2026-11-27T09:59:58.000Z');
const PART = 500n;
const RAISED = 15_000n;
type Answer = Record<string, unknown> | (() => never);

const refusedAs = (reason: string) => ({
  code: 'COMMERCE_PRECONDITION_NOT_MET',
  details: { precondition: reason },
});
const UNDECIDED = refusedAs('EARLIER_REQUEST_UNDECIDED');
const CONFLICT = refusedAs('EARLIER_ANSWER_IN_CONFLICT');

describe('G-COM-002-14: no second request while the first may still succeed', () => {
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
    // the real clock: whether an item was closed after a call's lease compares with the database's
    world.now = new Date();
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const answered = (status: string, providerReference: string | null, amount: Money | null) => ({
    status,
    providerReference,
    amount,
    occurredAt: AT,
  });
  const versionOf = async (paymentId: string) =>
    (await app.queries.getPaymentAsStaff(paymentId)).version;
  const itemsOf = (paymentId: string) =>
    inTx(
      async (tx: Transaction) =>
        (
          await tx.query(
            'SELECT id, kind, status, version FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY detected_at, id',
            [paymentId],
          )
        ).rows as { id: string; kind: string; status: string; version: number }[],
    );
  const openKinds = async (paymentId: string) =>
    (await itemsOf(paymentId))
      .filter((item) => item.status === 'OPEN')
      .map((item) => item.kind)
      .sort();
  /** A staff member who checked closes every open item of the payment. */
  const closeItems = async (paymentId: string, only?: string) => {
    for (const item of await itemsOf(paymentId)) {
      if (item.status !== 'OPEN' || (only !== undefined && item.kind !== only)) continue;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item.id,
          reason: 'checked at the provider',
          expectedVersion: item.version,
        }),
      );
    }
  };
  /** An hour later: the app's clock moves on, and the call's lease (the database's clock) is over. */
  const anHourLater = async (operationId: string) => {
    world.now = new Date(Date.now() + 60 * 60_000);
    await inTx((tx) => lapseTestPaymentCall(tx, operationId));
  };
  const sweep = () => app.jobs.reconcilePayments({ now: world.now, batch: 1000 });

  const createPayment = async (job: Job) =>
    (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment.id;

  /** The request itself; for a hold on a payment that ended, on a new payment, as in the app. */
  async function ask(kind: Kind, job: Job, paymentId: string, amount = PART) {
    if (kind === 'authorize') {
      const state = (await app.queries.getPaymentAsStaff(paymentId)).state;
      const id = state === 'AUTH_FAILED' ? await createPayment(job) : paymentId;
      const expectedVersion = await versionOf(id);
      return inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion,
          paymentMethodReference: 'pm_test_1',
        }),
      );
    }
    const expectedVersion = await versionOf(paymentId);
    return inTx((tx) =>
      kind === 'adjustAuthorization'
        ? app.commands.adjustAuthorization(tx, {
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion,
          })
        : app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion,
            reason: 'test refund',
            amount: { amount_minor: Number(amount), currency: 'USD' },
          }),
    );
  }

  async function capture(job: Job, paymentId: string) {
    const expectedVersion = await versionOf(paymentId);
    const asked = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion,
        reason: 'the work is done',
      }),
    );
    fake.scripts.capture.script(
      succeed(answered('SUCCEEDED', `ch_${randomUUID()}`, job.price) as never),
    );
    return app.providerCalls.advance(followUpOf(asked));
  }

  /** A job whose payment is ready for a first request of this kind. */
  async function ready(kind: Kind) {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const paymentId = await createPayment(job);
    if (kind === 'authorize') return { job, paymentId, amount: job.price };
    const held = await ask('authorize', job, paymentId);
    fake.scripts.authorize.script(
      succeed(answered('SUCCEEDED', `pi_${randomUUID()}`, job.price) as never),
    );
    expect((await app.providerCalls.advance(followUpOf(held))).kind).toBe('APPLIED');
    if (kind === 'adjustAuthorization') {
      approveChange(world, job, usd(RAISED));
      return { job, paymentId, amount: usd(RAISED) };
    }
    expect((await capture(job, paymentId)).kind).toBe('APPLIED');
    return { job, paymentId, amount: usd(PART) };
  }

  /** The first request, sent and not answered yet; `answer` lets it answer. */
  async function inFlight(kind: Kind) {
    const { job, paymentId, amount } = await ready(kind);
    const followUp = followUpOf(await ask(kind, job, paymentId));
    let open: (value: Answer) => void = () => undefined;
    const gate = new Promise<Answer>((resolve) => {
      open = resolve;
    });
    let entered: () => void = () => undefined;
    const sending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const waiting = composeFor(
      db(),
      world,
      registerPaymentProviders({
        gateway: {
          ...fake.gateway,
          [kind]: async () => {
            entered();
            const value = await gate;
            return typeof value === 'function' ? value() : value;
          },
        },
        payouts: fake.payouts,
      }),
    );
    const advancing = waiting.providerCalls.advance(followUp);
    await sending;
    return {
      kind,
      job,
      paymentId,
      amount,
      operationId: followUp.operationId,
      reference: `x_${randomUUID().slice(0, 8)}`,
      answer: (value: Answer) => {
        open(value);
        return advancing;
      },
    };
  }
  type Call = Awaited<ReturnType<typeof inFlight>>;

  async function report(
    call: Pick<Call, 'kind' | 'operationId' | 'reference' | 'amount'>,
    outcome: 'CONFIRMED' | 'DECLINED',
    settles: boolean,
  ) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: SUBJECT[call.kind],
        outcome,
        providerReference: call.reference,
        amount: outcome === 'CONFIRMED' ? call.amount : null,
        operationId: call.operationId,
        occurredAt: AT,
      }),
    );
    const { delivery, recorded } = await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const read = await readPaymentWebhook(tx, verified, fake.providers.provider);
      return { delivery: read, recorded: await app.providerWebhooks.record(tx, read) };
    });
    if (settles) await settleCallFromWebhook(db(), delivery);
    if (recorded.kind !== 'RECORDED') throw new Error('a duplicate report');
    return recorded.disposition;
  }

  /** Asks again and sends it: how often the provider was called. */
  async function again(call: Call): Promise<number> {
    const before = fake.scripts[call.kind].callCount;
    const asked = await ask(call.kind, call.job, call.paymentId);
    fake.scripts[call.kind].script(
      succeed(answered('SUCCEEDED', `y_${randomUUID().slice(0, 8)}`, call.amount) as never),
    );
    await app.providerCalls.advance(followUpOf(asked));
    return fake.scripts[call.kind].callCount - before;
  }
  const refusedAgain = async (call: Call, refusal: typeof UNDECIDED) => {
    const before = await app.queries.getPaymentAsStaff(call.paymentId);
    await expect(ask(call.kind, call.job, call.paymentId)).rejects.toMatchObject(refusal);
    expect(await app.queries.getPaymentAsStaff(call.paymentId)).toEqual(before);
  };

  for (const kind of KINDS) {
    for (const settles of [false, true]) {
      describe(`${kind}, declined by a report first (${settles ? 'the call record settled' : 'not settled'})`, () => {
        const declined = async () => {
          const call = await inFlight(kind);
          await report(call, 'DECLINED', settles);
          // before the call answers: refused, whatever it says later
          await refusedAgain(call, UNDECIDED);
          return call;
        };
        const ofReport = kind === 'refund' ? ['PROVIDER_DECLINED'] : [];

        test.each([
          ['it succeeded', 'SUCCEEDED', ''],
          ['it succeeded, under another reference', 'SUCCEEDED', '_other'],
          ['pending, under another reference', 'PENDING', '_other'],
        ] as const)(
          'the late answer says %s: one conflict item, and nothing is sent',
          async (_name, status, suffix) => {
            const call = await declined();
            await call.answer(answered(status, `${call.reference}${suffix}`, call.amount));
            expect(await openKinds(call.paymentId)).toEqual([
              'PROVIDER_ANSWER_CONFLICT',
              ...ofReport,
            ]);
            await refusedAgain(call, CONFLICT);
            // a person who checked closes it after the lease: only then may it be asked again
            await anHourLater(call.operationId);
            await closeItems(call.paymentId);
            expect(await again(call)).toBe(1);
          },
        );

        test('the late answer is a decline too: no conflict, and the next request is sent at once', async () => {
          const call = await declined();
          await call.answer(answered('DECLINED', call.reference, null));
          expect(await openKinds(call.paymentId)).toEqual(ofReport);
          expect(await again(call)).toBe(1);
        });

        test('the late answer is pending about the same request: no conflict, but still undecided', async () => {
          const call = await declined();
          await call.answer(answered('PENDING', call.reference, null));
          expect(await openKinds(call.paymentId)).toEqual(ofReport);
          await refusedAgain(call, UNDECIDED);
        });

        test('no answer ever comes: the sweep tells a person once, and closing the item lets the next one through', async () => {
          const call = await declined();
          await call.answer(() => {
            throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
              provider: 'scripted',
              operation: kind,
            });
          });
          await refusedAgain(call, UNDECIDED);
          const before = await openKinds(call.paymentId);
          expect(before).toEqual(ofReport);
          await anHourLater(call.operationId);
          await Promise.all([sweep(), sweep(), sweep(), sweep()]);
          await sweep();
          // a refund's own item is open already, so no second one is opened
          expect(await openKinds(call.paymentId)).toEqual(
            kind === 'refund' ? ofReport : ['PROVIDER_OUTCOME_UNKNOWN'],
          );
          await refusedAgain(call, UNDECIDED);
          await closeItems(call.paymentId);
          await sweep();
          expect(await openKinds(call.paymentId)).toEqual([]);
          expect(await again(call)).toBe(1);
        });
      });
    }

    test(`${kind}: the call's own decline never holds the next request back`, async () => {
      const call = await inFlight(kind);
      await call.answer(answered('DECLINED', call.reference, null));
      expect(await again(call)).toBe(1);
    });

    test(`${kind}: a contradicting report between the request and the send: nothing is sent, and a person is told`, async () => {
      const call = await inFlight(kind);
      await call.answer(answered('DECLINED', call.reference, null));
      const asked = await ask(kind, call.job, call.paymentId);
      expect(await report(call, 'CONFIRMED', true)).not.toBe('APPLIED');
      // a declined refund keeps its own item until staff send it again (FIX-COM-005)
      expect([...(await openKinds(call.paymentId))].sort()).toEqual(
        kind === 'refund'
          ? ['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_DECLINED']
          : ['PROVIDER_ANSWER_CONFLICT'],
      );
      const before = fake.scripts[kind].callCount;
      const outcome = await app.providerCalls.advance(followUpOf(asked));
      expect(outcome).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
      expect(fake.scripts[kind].callCount).toBe(before);
      await anHourLater(call.operationId);
      await sweep();
      expect(await openKinds(asked.aggregateId)).toContain('PROVIDER_CALL_NOT_SENT');
      expect(fake.scripts[kind].callCount).toBe(before);
    });
  }

  test('a clock ahead of the database does not make a check count while the call may still answer', async () => {
    const call = await inFlight('refund');
    await report(call, 'DECLINED', true);
    world.now = new Date(Date.now() + 60 * 60_000);
    await closeItems(call.paymentId);
    await refusedAgain(call, UNDECIDED);
    await call.answer(answered('DECLINED', call.reference, null));
  });

  test('one of two items closed is not enough', async () => {
    const call = await inFlight('refund');
    await report(call, 'DECLINED', true);
    await call.answer(answered('SUCCEEDED', call.reference, call.amount));
    await anHourLater(call.operationId);
    await closeItems(call.paymentId, 'PROVIDER_ANSWER_CONFLICT');
    expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_DECLINED']);
    await refusedAgain(call, UNDECIDED);
    await closeItems(call.paymentId);
    expect(await again(call)).toBe(1);
  });

  test('a check right after the call gave up counts at once: nobody waits for the end of the lease', async () => {
    const call = await inFlight('refund');
    await report(call, 'DECLINED', false);
    await call.answer(() => {
      throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
        provider: 'scripted',
        operation: 'refund',
      });
    });
    await refusedAgain(call, UNDECIDED);
    world.now = new Date();
    await closeItems(call.paymentId);
    expect(await again(call)).toBe(1);
  });

  test('a second hold that was not asked yet is refused once the first is in conflict', async () => {
    const call = await inFlight('authorize');
    await call.answer(answered('DECLINED', call.reference, null));
    const second = await createPayment(call.job);
    await report(call, 'CONFIRMED', true);
    await expect(ask('authorize', call.job, second)).rejects.toMatchObject(CONFLICT);
  });

  test('an item closed while the call could still answer does not count', async () => {
    // a minute ago, so that lapsing the lease below still leaves its end after the item was closed
    world.now = new Date(Date.now() - 60_000);
    const call = await inFlight('refund');
    await report(call, 'DECLINED', true);
    await closeItems(call.paymentId);
    await refusedAgain(call, UNDECIDED);
    // nor once the lease has passed: the sweep asks a person to look again, and that check counts
    await call.answer(() => {
      throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
        provider: 'scripted',
        operation: 'refund',
      });
    });
    await anHourLater(call.operationId);
    await refusedAgain(call, UNDECIDED);
    await sweep();
    expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
    await closeItems(call.paymentId);
    expect(await again(call)).toBe(1);
  });

  test.each([
    ['refused by the provider', PROVIDER_REJECTED],
    ['not reached', PROVIDER_UNAVAILABLE],
  ] as const)(
    'a refund that is still open (%s) holds the next one back',
    async (_name, failure) => {
      const { job, paymentId } = await ready('refund');
      const asked = await ask('refund', job, paymentId);
      fake.scripts.refund.script(scriptedFailure(failure, 'refund'));
      await app.providerCalls.advance(followUpOf(asked));
      if (failure === PROVIDER_REJECTED) {
        // the call's own answer at its only attempt: it took nothing
        expect((await ask('refund', job, paymentId)).outcome).toBe('changed');
        return;
      }
      await expect(ask('refund', job, paymentId)).rejects.toMatchObject(UNDECIDED);
      // sent again and declined: the second answer says nothing about the first attempt
      fake.scripts.refund.script(succeed(answered('DECLINED', null, null) as never));
      await app.providerCalls.advance(followUpOf(asked));
      await expect(ask('refund', job, paymentId)).rejects.toMatchObject(UNDECIDED);
      await anHourLater(followUpOf(asked).operationId);
      await closeItems(paymentId);
      expect((await ask('refund', job, paymentId)).outcome).toBe('changed');
    },
  );

  test('a refund reported as made does not hold the next one back, and both count against the charge', async () => {
    const call = await inFlight('refund');
    expect(await report(call, 'CONFIRMED', true)).toBe('APPLIED');
    const rest = call.job.price.amountMinor - PART;
    await expect(ask('refund', call.job, call.paymentId, rest + 1n)).rejects.toMatchObject({
      details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' },
    });
    expect((await ask('refund', call.job, call.paymentId, rest)).outcome).toBe('changed');
  });

  test('two refunds asked at once, right after a reported one: one is recorded, and never more than the charge', async () => {
    for (let round = 0; round < 5; round += 1) {
      const call = await inFlight('refund');
      const rest = call.job.price.amountMinor - PART;
      expect(await report(call, 'CONFIRMED', false)).toBe('APPLIED');
      const results = await Promise.allSettled([
        ask('refund', call.job, call.paymentId, rest),
        ask('refund', call.job, call.paymentId, rest),
        // the first refund's own answer, landing among the two
        call.answer(answered('SUCCEEDED', call.reference, call.amount)),
      ]);
      expect(results.slice(0, 2).filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const { refunds } = await app.queries.getPaymentAsStaff(call.paymentId);
      const total = refunds.reduce((sum, r) => sum + BigInt(r.amount.amount_minor), 0n);
      expect(total).toBe(call.job.price.amountMinor);
    }
  });
  test('the card is held twice after a person allowed it: a late conflict about the first does not stop the charge', async () => {
    const call = await inFlight('authorize');
    await call.answer(answered('DECLINED', call.reference, null));
    const second = await ask('authorize', call.job, call.paymentId);
    fake.scripts.authorize.script(
      succeed(answered('SUCCEEDED', `pi_${randomUUID()}`, call.amount) as never),
    );
    expect((await app.providerCalls.advance(followUpOf(second))).kind).toBe('APPLIED');
    await report(call, 'CONFIRMED', true);
    expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    expect((await capture(call.job, second.aggregateId)).kind).toBe('APPLIED');
  });
});
