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

import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import {
  closeAlert,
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
  seenUnpaid,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { RECONCILE_PAYMENTS_SETTINGS } from './sweep.js';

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
  capture: 'CAPTURE',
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
        closeAlert(app, tx, {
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
  /** A run whose margin is over although the call's lease still runs. */
  const sweepWithinLease = () =>
    app.jobs.reconcilePayments({ now: new Date(Date.now() + 1000), marginMs: 0, batch: 1000 });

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
  async function ask(kind: Kind | 'capture', job: Job, paymentId: string, amount = PART) {
    if (kind === 'capture') return askCapture(paymentId);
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
    if (kind === 'refund') await inTx((tx) => seenUnpaid(tx, paymentId));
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

  async function askCapture(paymentId: string) {
    const expectedVersion = await versionOf(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion,
        reason: 'the work is done',
      }),
    );
  }

  async function capture(job: Job, paymentId: string) {
    const asked = await askCapture(paymentId);
    fake.scripts.capture.script(
      succeed(answered('SUCCEEDED', `ch_${randomUUID()}`, job.price) as never),
    );
    return app.providerCalls.advance(followUpOf(asked));
  }

  /** A job whose payment is ready for a first request of this kind. */
  async function ready(kind: Kind | 'capture') {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const paymentId = await createPayment(job);
    if (kind === 'authorize') return { job, paymentId, amount: job.price };
    const held = await ask('authorize', job, paymentId);
    fake.scripts.authorize.script(
      succeed(answered('SUCCEEDED', `pi_${randomUUID()}`, job.price) as never),
    );
    expect((await app.providerCalls.advance(followUpOf(held))).kind).toBe('APPLIED');
    if (kind === 'capture') return { job, paymentId, amount: job.price };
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
    call: Pick<Call, 'operationId' | 'reference' | 'amount'> & { readonly kind: Kind | 'capture' },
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

  const unknown = (kind: Kind) => () => {
    throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider: 'scripted', operation: kind });
  };
  const reconcile = async (
    paymentId: string,
    operationId: string,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM' = 'READ',
  ) => {
    const expectedVersion = await versionOf(paymentId);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId,
        operationId,
        action,
        reason: 'looked at it',
        expectedVersion,
      }),
    );
  };

  /** Asks again and sends it: how often the provider was called. */
  async function again(call: Call, by = call.kind as Kind | 'replaceAuthorization') {
    const before = fake.scripts[by].callCount;
    const asked = await ask(call.kind, call.job, call.paymentId);
    fake.scripts[by].script(
      succeed(answered('SUCCEEDED', `y_${randomUUID().slice(0, 8)}`, call.amount) as never),
    );
    await app.providerCalls.advance(followUpOf(asked));
    return fake.scripts[by].callCount - before;
  }
  /** After its own decline a raise is followed by a new hold (ADR-0023 RH-11); the others ask the same again. */
  const afterDecline = (kind: Kind) =>
    kind === 'adjustAuthorization' ? 'replaceAuthorization' : kind;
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
          expect(await again(call, afterDecline(kind))).toBe(1);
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
      expect(await again(call, afterDecline(kind))).toBe(1);
    });

    test(`${kind}: declined, then reported as made: no other one is asked for until people looked at it`, async () => {
      const call = await inFlight(kind);
      await call.answer(answered('DECLINED', call.reference, null));
      await report(call, 'CONFIRMED', true);
      const open = await openKinds(call.paymentId);
      expect(open.filter((one) => one === 'PROVIDER_ANSWER_CONFLICT')).toHaveLength(1);
      await refusedAgain(call, CONFLICT);
      await anHourLater(call.operationId);
      await closeItems(call.paymentId);
      expect(await again(call, afterDecline(kind))).toBe(1);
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
      const next = afterDecline(kind);
      const before = fake.scripts[next].callCount;
      const outcome = await app.providerCalls.advance(followUpOf(asked));
      expect(outcome).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
      expect(fake.scripts[next].callCount).toBe(before);
      await anHourLater(call.operationId);
      await sweep();
      expect(await openKinds(asked.aggregateId)).toContain('PROVIDER_CALL_NOT_SENT');
      expect(fake.scripts[next].callCount).toBe(before);
    });
  }

  // a server clock a few seconds off the database's: a check counts by the database's time only
  test.each([
    ['5 seconds ahead', 5_000],
    ['2 seconds behind', -2_000],
  ])(
    'a check counts from the moment the call gave up, with a server clock %s',
    async (_name, skew) => {
      const clock = () => {
        world.now = new Date(Date.now() + skew);
      };
      clock();
      const call = await inFlight('refund');
      await report(call, 'DECLINED', false);
      clock();
      await closeItems(call.paymentId);
      await call.answer(unknown('refund'));
      // closed while the call was still out: whatever the server clock says, it does not count
      await refusedAgain(call, UNDECIDED);
      await anHourLater(call.operationId);
      await sweep();
      expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      await closeItems(call.paymentId);
      expect(await again(call)).toBe(1);
    },
  );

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
    const call = await inFlight('refund');
    await report(call, 'DECLINED', true);
    await closeItems(call.paymentId);
    await refusedAgain(call, UNDECIDED);
    // the helper ends the lease one second ago: the closing must stay before that
    await new Promise((resolve) => setTimeout(resolve, 1_100));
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

  /**
   * The first request; its own "succeeded" is saved, and Commerce has not compared it yet. The report
   * that it was declined comes before that answer, and may settle the call record; or not at all.
   */
  async function savedNotCompared<K extends Kind | 'capture'>(
    kind: K,
    stops: boolean,
    declined: 'FIRST' | 'SETTLES' | 'NO' = 'FIRST',
  ) {
    const { job, paymentId, amount } = await ready(kind);
    const followUp = followUpOf(await ask(kind, job, paymentId));
    const point = () => {
      let pass: () => void = () => undefined;
      const passed = new Promise<void>((resolve) => {
        pass = resolve;
      });
      return { pass, passed };
    };
    const [sent, reported, saved, compare] = [point(), point(), point(), point()];
    const reference = `x_${randomUUID().slice(0, 8)}`;
    const base = db();
    let answers = false;
    let transactions = 0;
    const slow = {
      ...base,
      transaction: (async (work: (tx: Transaction) => Promise<unknown>) => {
        // after the answer: the first transaction saves it, the second one compares it
        if (answers && (transactions += 1) === 2) {
          saved.pass();
          await compare.passed;
          if (stops) throw new Error('the process stopped');
        }
        return base.transaction(work);
      }) as never,
    };
    const advancing = composeFor(
      slow,
      world,
      registerPaymentProviders({
        gateway: {
          ...fake.gateway,
          [kind]: async () => {
            sent.pass();
            await reported.passed;
            answers = true;
            return answered('SUCCEEDED', reference, amount);
          },
        },
        payouts: fake.payouts,
      }),
    )
      .providerCalls.advance(followUp)
      .catch(() => 'stopped' as const);
    await sent.passed;
    const call = { kind, job, paymentId, amount, reference, operationId: followUp.operationId };
    if (declined !== 'NO') await report(call, 'DECLINED', declined === 'SETTLES');
    reported.pass();
    await saved.passed;
    return {
      call: { ...call, answer: () => advancing } as unknown as Omit<Call, 'kind'> & {
        readonly kind: K;
      },
      finish: () => {
        compare.pass();
        return advancing;
      },
    };
  }

  test.each([false, true])(
    'a charge a report said was declined, whose own answer says it was made (a stop in between: %s): a person is told once',
    async (stops) => {
      const { call, finish } = await savedNotCompared('capture', stops);
      expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_DECLINED']);
      await finish();
      if (stops) {
        await anHourLater(call.operationId);
        await sweep();
      }
      expect(await openKinds(call.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
        'PROVIDER_DECLINED',
      ]);
      // FIX-COM-005 box 4: the payment still waits for a charge that was made, so its last alert stays
      await expect(closeItems(call.paymentId)).rejects.toMatchObject({
        details: { reason: 'REQUEST_STUCK' },
      });
      const left = await openKinds(call.paymentId);
      expect(left).toHaveLength(1);
      await anHourLater(call.operationId);
      await sweep();
      expect(await openKinds(call.paymentId)).toEqual(left);
    },
  );

  for (const kind of KINDS) {
    const ofReport = kind === 'refund' ? ['PROVIDER_DECLINED'] : [];

    test(`${kind}: its own "succeeded" is saved but not compared yet: the next one is refused`, async () => {
      const { call, finish } = await savedNotCompared(kind, false);
      expect(await openKinds(call.paymentId)).toEqual(ofReport);
      await refusedAgain(call, UNDECIDED);
      await finish();
      expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT', ...ofReport]);
      await refusedAgain(call, CONFLICT);
    });

    test(`${kind}: the process stops between saving "succeeded" and comparing it: still refused, and a person is told`, async () => {
      const { call, finish } = await savedNotCompared(kind, true);
      expect(await finish()).toBe('stopped');
      await refusedAgain(call, UNDECIDED);
      // G-COM-002-13: a run that is past the margin for the request and not yet for its answer, which
      // was saved a moment later, opens nothing: one cause does not give two items
      await app.jobs.reconcilePayments({
        now: new Date(world.now.getTime() + RECONCILE_PAYMENTS_SETTINGS.marginMs + 1),
        batch: 1000,
      });
      expect(await openKinds(call.paymentId)).toEqual(ofReport);
      await refusedAgain(call, UNDECIDED);
      await anHourLater(call.operationId);
      await Promise.all([sweep(), sweep()]);
      expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT', ...ofReport]);
      await refusedAgain(call, CONFLICT);
      await closeItems(call.paymentId);
      await sweep();
      expect(await openKinds(call.paymentId)).toEqual([]);
      expect(await again(call)).toBe(1);
    });

    test(`${kind}: its own "succeeded" is saved and the process stops, then a decline is reported: one item, and none after a person looked at it`, async () => {
      const { call, finish } = await savedNotCompared(kind, true, 'NO');
      expect(await finish()).toBe('stopped');
      expect(await report(call, 'DECLINED', true)).toBe('RECONCILIATION');
      expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      // G-COM-005-29: the payment still waits for that hold, so its last alert stays in sight
      if (kind === 'authorize') {
        await expect(closeItems(call.paymentId)).rejects.toMatchObject({
          details: { reason: 'REQUEST_STUCK' },
        });
      } else await closeItems(call.paymentId);
      const before = (await itemsOf(call.paymentId)).map((item) => item.id);
      await anHourLater(call.operationId);
      await sweep();
      await sweep();
      expect((await itemsOf(call.paymentId)).map((item) => item.id)).toEqual(before);
    });

    for (const stops of [false, true]) {
      test(`${kind}: a report that settled the call, then "succeeded"${stops ? ' and a stop' : ''}: refused as a conflict, and a check before the lease ends counts`, async () => {
        const { call, finish } = await savedNotCompared(kind, stops, 'SETTLES');
        await refusedAgain(call, CONFLICT);
        await finish();
        if (stops) await sweepWithinLease();
        expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT', ...ofReport]);
        await refusedAgain(call, CONFLICT);
        await closeItems(call.paymentId);
        // the lease still runs: the kept answer proves that the call has answered
        await sweepWithinLease();
        world.now = new Date(Date.now() + 60 * 60_000);
        await sweep();
        expect(await openKinds(call.paymentId)).toEqual([]);
        expect(await again(call)).toBe(1);
      });
    }
  }

  test.each([
    ['5 seconds ahead', 5_000],
    ['2 seconds behind', -2_000],
  ])(
    'a raise sent twice and then declined, with a server clock %s: the item its own answer closed is no check, and a person is told at once',
    async (_name, skew) => {
      const { job, paymentId } = await ready('adjustAuthorization');
      world.now = new Date(Date.now() + skew);
      const asked = followUpOf(await ask('adjustAuthorization', job, paymentId));
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'adjustAuthorization'),
      );
      await app.providerCalls.advance(asked);
      expect(await openKinds(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      const pressed = followUpOf(await reconcile(paymentId, asked.operationId, 'SEND_AGAIN'));
      fake.scripts.adjustAuthorization.script(succeed(answered('DECLINED', null, null) as never));
      await app.providerCalls.advance(pressed, { resolverUserId: STAFF });
      expect(
        (await itemsOf(paymentId)).map((item) => `${item.kind} ${item.status}`).sort(),
      ).toEqual(['PROVIDER_NOT_APPLIED RESOLVED', 'PROVIDER_OUTCOME_UNKNOWN OPEN']);
      await expect(ask('adjustAuthorization', job, paymentId)).rejects.toMatchObject(UNDECIDED);
      await closeItems(paymentId);
      expect((await ask('adjustAuthorization', job, paymentId)).outcome).toBe('changed');
    },
  );

  test('a run looks at every request of the window: handled ones do not crowd out a new one', async () => {
    for (let n = 0; n < 3; n += 1) {
      const handled = await inFlight('authorize');
      await report(handled, 'DECLINED', false);
      await handled.answer(answered('DECLINED', handled.reference, null));
    }
    const call = await inFlight('authorize');
    await report(call, 'DECLINED', false);
    await call.answer(unknown('authorize'));
    await anHourLater(call.operationId);
    await app.jobs.reconcilePayments({ now: world.now, batch: 1 });
    expect(await openKinds(call.paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
  });

  test.each([
    ['authorize', 'DECLINED'],
    ['adjustAuthorization', 'DECLINED'],
    ['refund', 'SUCCEEDED'],
  ] as const)(
    '%s: a lost answer a person confirmed as %s is out of the way at once',
    async (kind, status) => {
      const call = await inFlight(kind);
      await call.answer(unknown(kind));
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: SUBJECT[kind],
          ...answered(status, call.reference, status === 'SUCCEEDED' ? call.amount : null),
        } as never),
      );
      await app.providerCalls.advance(
        followUpOf(await reconcile(call.paymentId, call.operationId)),
      );
      // a hold still open leaves its payment pending, which already refuses another one
      if (kind !== 'authorize') await refusedAgain(call, UNDECIDED);
      await reconcile(call.paymentId, call.operationId, 'CONFIRM');
      expect(await openKinds(call.paymentId)).toEqual([]);
      expect(await again(call)).toBe(1);
    },
  );

  test('a closing that overlapped the end of the request is no check: the sweep tells a person again', async () => {
    const { job, paymentId } = await ready('adjustAuthorization');
    const asked = followUpOf(await ask('adjustAuthorization', job, paymentId));
    const unavailable = scriptedFailure(PROVIDER_UNAVAILABLE, 'adjustAuthorization');
    fake.scripts.adjustAuthorization.script(unavailable);
    await app.providerCalls.advance(asked);
    await reconcile(paymentId, asked.operationId);
    fake.scripts.adjustAuthorization.script(succeed(answered('DECLINED', null, null) as never));
    const [item] = await itemsOf(paymentId);
    let begun: () => void = () => undefined;
    const hasBegun = new Promise<void>((resolve) => {
      begun = resolve;
    });
    let applied: () => void = () => undefined;
    const isApplied = new Promise<void>((resolve) => {
      applied = resolve;
    });
    // the closing's transaction begins first; the answer is applied before it closes the item
    const closing = inTx(async (tx) => {
      await tx.query('SELECT 1');
      begun();
      await isApplied;
      await closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId,
        reconciliationItemId: item?.id ?? '',
        reason: 'checked at the provider',
        expectedVersion: item?.version ?? 0,
      });
    });
    await hasBegun;
    await app.providerCalls.advance(asked);
    applied();
    await closing;
    expect(await openKinds(paymentId)).toEqual([]);
    await expect(ask('adjustAuthorization', job, paymentId)).rejects.toMatchObject(UNDECIDED);
    await anHourLater(asked.operationId);
    await sweep();
    expect(await openKinds(paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
  });

  // G-COM-002-16: the missing way out, kept here so that nobody reads "a person closes it" into it
  test.each(['refund', 'adjustAuthorization'] as const)(
    '%s: a lost answer the provider knows nothing about stays in the way, and no command clears it',
    async (kind) => {
      const call = await inFlight(kind);
      await call.answer(unknown(kind));
      await anHourLater(call.operationId);
      fake.scripts.getPaymentStatus.script(succeed({ found: false } as never));
      await app.providerCalls.advance(
        followUpOf(await reconcile(call.paymentId, call.operationId)),
      );
      await expect(closeItems(call.paymentId)).rejects.toMatchObject({
        details: { reason: 'INTENT_OPEN' },
      });
      await refusedAgain(call, UNDECIDED);
    },
  );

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
