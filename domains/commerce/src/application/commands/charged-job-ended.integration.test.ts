import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { type PaymentDisputeStage, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutbox, CommerceOutboxEventInput } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/repositories.js';
import {
  type Job,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type World,
  composeFor,
  followUpOf,
  newWorld,
  person,
  racedDatabase,
  seedJob,
  seedProfile,
  seenUnpaid,
  type TestApplication as CommerceApplication,
  usd,
} from './application.test-support.js';
import { COMPLETION_OVERDUE_MS } from './ended-job-charge.js';
import { RELEASE_HOLDS_SETTINGS } from './ended-jobs.js';

/**
 * G-COM-002-27: the card was charged and the job ended before its work was completed. The regular check tells a
 * person, once, and that item stays while nobody decided who gets the money. Nothing is paid out or given back
 * by itself. Real PostgreSQL, scripted provider.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
const KIND = 'CHARGED_JOB_ENDED';
const STAYS = {
  code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
  details: { reason: 'REQUEST_STUCK' },
};

interface Charged {
  readonly job: Job;
  readonly paymentId: string;
  readonly charge: string;
}

describe('G-COM-002-27: a charge for a job that ended before its work was completed', () => {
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
  const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });

  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
  });

  const view = (paymentId: string) => app.queries.getPaymentAsStaff(paymentId);
  const itemsOf = async (paymentId: string) =>
    (await view(paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();
  const minutes = (n: number) => new Date(world.now.getTime() + n * 60_000);
  const check = (run: Parameters<CommerceApplication['jobs']['releaseHolds']>[0] = {}) =>
    app.jobs.releaseHolds({ now: world.now, ...run });
  const scope = (job: Job, change: Partial<Parameters<World['scopes']['set']>[1]>) => {
    const now = world.scopes.get(job.workOrderId);
    if (now === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...now, ...change });
  };
  /** How a job can end before its work was completed. */
  const END = {
    'staff took it back': (job: Job) => {
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
    },
    'the homeowner cancelled it': (job: Job) => {
      world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
    },
    'its work order was cancelled': (job: Job) => {
      scope(job, { workOrderState: 'CANCELLED' });
    },
    'staff took it back after the work was started': (job: Job) => {
      scope(job, { workOrderState: 'IN_PROGRESS', workStart: 'STARTED' });
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
    },
    'nobody can tell how it ended': (job: Job) => {
      world.assignmentEnds.set(job.serviceRequestId, 'SOMETHING_NEW');
    },
  } as const;
  const takeBack = END['staff took it back'];

  /** A charged payment; `during` runs while the provider has the charge. */
  async function charged(during: (job: Job) => void = () => undefined): Promise<Charged> {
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
    const { version } = await view(payment.id);
    const asked = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
    fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
    const sent = racedDatabase(db(), /UPDATE platform\.payment_provider_calls/i, () => {
      if (fake.scripts.capture.callCount > 0) during(job);
      return Promise.resolve();
    });
    expect(
      await composeFor(sent, world, fake.providers, { outbox }).providerCalls.advance(
        followUpOf(asked),
      ),
    ).toMatchObject({ kind: 'APPLIED' });
    return { job, paymentId: payment.id, charge };
  }
  const completed = ({ job }: Charged) =>
    inTx((tx) =>
      consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId: randomUUID(),
        workOrderId: job.workOrderId,
        eventId: randomUUID(),
        occurredAt: world.now,
      }),
    );
  const askRefund = async ({ paymentId }: Charged, minor: bigint) => {
    const { version } = await view(paymentId);
    await inTx((tx) => seenUnpaid(tx, paymentId));
    return inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: Number(minor), currency: 'USD' },
        reason: 'the job was taken back',
      }),
    );
  };
  async function refund(of: Charged, minor: bigint) {
    const asked = await askRefund(of, minor);
    const reference = `re_${randomUUID().slice(0, 12)}`;
    fake.scripts.refund.script(answer('SUCCEEDED', reference, usd(minor)));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return { reference, amount: usd(minor), operationId: followUpOf(asked).operationId };
  }
  const refundAll = async (of: Charged) => {
    await refund(of, 5_000n);
    await refund(of, of.job.price.amountMinor - 5_000n);
  };
  const dispute = (
    of: Charged,
    stage: PaymentDisputeStage,
    reference: string,
    amount = of.job.price,
  ) =>
    report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount,
      occurredAt: stage === 'OPENED' ? new Date(AT.getTime() - 60_000) : AT,
      dispute: { stage, disputedReference: of.charge },
    });
  async function report(data: Parameters<typeof paymentWebhookData>[0]) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    await inTx(async (tx) => {
      const { provider } = fake.providers;
      await recordTestWebhookReceipt(tx, provider, eventId);
      await app.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
    });
  }
  const close = async (paymentId: string, kind = KIND) => {
    const item = (await view(paymentId)).reconciliation_items.find(
      (i) => i.kind === kind && i.status === 'OPEN',
    );
    if (item === undefined) throw new Error('no open item');
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(STAFF),
        paymentId,
        reconciliationItemId: item.id,
        reason: 'looked at it',
        expectedVersion: item.version,
      }),
    );
  };
  const dealWithDispute = async (paymentId: string) => {
    for (const kind of ['DISPUTE_OPENED', 'DISPUTE_CLOSED']) await close(paymentId, kind);
    expect((await itemsOf(paymentId)).filter((i) => i.endsWith(':OPEN'))).toEqual([`${KIND}:OPEN`]);
  };
  const refusedClosing = async (paymentId: string) => {
    const { code, details } = await appRejection(close(paymentId));
    expect({ code, details }).toEqual(STAYS);
  };
  const told = async (of: Charged): Promise<Charged> => {
    await check();
    expect(await itemsOf(of.paymentId)).toContain(`${KIND}:OPEN`);
    return of;
  };

  test.each(
    Object.entries(END).flatMap(([name, end]) => [
      [name, 'while the provider had the charge', end] as const,
      [name, 'after the charge', end] as const,
    ]),
  )(
    '%s, %s: one item, which stays; nothing is paid out, given back or changed',
    async (_name, when, end) => {
      const during = when !== 'after the charge';
      const of = await charged(during ? end : undefined);
      if (!during) end(of.job);
      const before = appended.length;
      const version = (await view(of.paymentId)).version;
      await check();
      await check();
      expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`]);
      expect(appended.slice(before)).toMatchObject([
        {
          event_type: 'fixora.commerce.reconciliation_exception_created',
          event_version: 2,
          payload: { payment_id: of.paymentId, kind: KIND },
        },
      ]);
      await refusedClosing(of.paymentId);
      expect(await view(of.paymentId)).toMatchObject({ state: 'CAPTURED', version });
      expect(fake.scripts.refund.callCount).toBe(0);
      expect(fake.scripts.createPayout.callCount).toBe(0);
    },
  );

  test('the whole charge is refunded, in two parts: only then can the item be closed, and it does not come back', async () => {
    const of = await told(await charged(takeBack));
    await refund(of, 5_000n);
    await refusedClosing(of.paymentId);
    await refund(of, of.job.price.amountMinor - 5_000n);
    expect((await view(of.paymentId)).state).toBe('REFUNDED');
    await close(of.paymentId);
    await check();
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:RESOLVED`]);
  });

  test('a refund that closed the case is reported as failed: a new item once two people confirmed that', async () => {
    const of = await told(await charged(takeBack));
    const first = await refund(of, 5_000n);
    const second = await refund(of, of.job.price.amountMinor - 5_000n);
    await close(of.paymentId);
    await report({
      subject: 'REFUND',
      outcome: 'DECLINED',
      providerReference: second.reference,
      amount: second.amount,
      occurredAt: AT,
      operationId: second.operationId,
    });
    // until then the report has its own item, which nobody can close
    await check();
    const conflict = 'PROVIDER_ANSWER_CONFLICT';
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:RESOLVED`, `${conflict}:OPEN`]);
    expect((await appRejection(close(of.paymentId, conflict))).code).toBe(STAYS.code);
    const look = async (action: 'READ' | 'CONFIRM', actor: string) => {
      const { version, intents } = await view(of.paymentId);
      const read = intents.find((i) => i.operation_id === second.operationId)?.provider_read;
      world.now = minutes(1);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          operationId: second.operationId,
          action,
          reason: 'looked at the provider',
          expectedVersion: version,
          ...(action === 'CONFIRM' ? { providerReadId: read?.id } : {}),
        }),
      );
    };
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'DECLINED',
        providerReference: second.reference,
        amount: second.amount,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(
      succeed({
        complete: true,
        refunds: [
          { providerReference: first.reference, status: 'SUCCEEDED', amount: first.amount },
        ],
      }),
    );
    const asked = await look('READ', STAFF);
    await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
    await check();
    expect(await itemsOf(of.paymentId)).not.toContain(`${KIND}:OPEN`);
    await look('CONFIRM', OTHER_STAFF);
    await told(of);
    await refusedClosing(of.paymentId);
  });

  test('a part was refunded before the job ended: the rest is undecided, so a person is told', async () => {
    const of = await charged();
    await refund(of, 5_000n);
    takeBack(of.job);
    await told(of);
    await refusedClosing(of.paymentId);
  });

  test('a declined refund can be sent again while the item is open', async () => {
    const of = await told(await charged(takeBack));
    const asked = await askRefund(of, 5_000n);
    fake.scripts.refund.script(answer('DECLINED', 're_no', null));
    await app.providerCalls.advance(followUpOf(asked));
    await inTx((tx) => seenUnpaid(tx, of.paymentId));
    const { version } = await view(of.paymentId);
    const again = await inTx((tx) =>
      app.commands.retryDeclinedRefund(tx, {
        actor: person(STAFF),
        paymentId: of.paymentId,
        refundId: String(asked.data.refund_id),
        expectedVersion: version,
        reason: 'the account works again',
      }),
    );
    fake.scripts.refund.script(answer('SUCCEEDED', 're_yes', usd(5_000n)));
    expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({ kind: 'APPLIED' });
    expect((await view(of.paymentId)).state).toBe('PARTIALLY_REFUNDED');
  });

  test('the completion arrives late: the company did the work, so the item can be closed and stays closed', async () => {
    const of = await told(await charged(END['staff took it back after the work was started']));
    await refusedClosing(of.paymentId);
    await completed(of);
    await close(of.paymentId);
    await check();
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:RESOLVED`]);
  });

  const DAY_MS = 24 * 60 * 60 * 1000;
  /** The database's own clock says when the payment moved, so these tests count from there. */
  const sinceCharge = async (of: Charged) => {
    const at = new Date((await view(of.paymentId)).state_changed_at).getTime();
    return (ms: number) => new Date(at + ms);
  };
  test.each([
    ['staff took the job back after it was completed', 'STAFF_TAKEOVER'],
    ['the job ended with its completion', 'WORK_COMPLETED'],
    ['the visit is still open', undefined],
  ] as const)(
    'the work reads completed and Commerce never hears of it, %s: a person is told after some days, until it is on record',
    async (_name, ended) => {
      const of = await charged();
      const after = await sinceCharge(of);
      scope(of.job, { workOrderState: 'COMPLETED', workStart: 'STARTED' });
      if (ended !== undefined) {
        world.assignmentEnds.set(of.job.serviceRequestId, ended);
        // the job ended a day after the charge: the wait counts from the later of the two
        world.assignmentEndedAt.set(of.job.serviceRequestId, after(DAY_MS));
      }
      const due = COMPLETION_OVERDUE_MS + (ended === undefined ? 0 : DAY_MS);
      await check({ now: after(due - 1) });
      expect(await itemsOf(of.paymentId)).toEqual([]);
      await check({ now: after(due) });
      // while the visit is open nothing says since when, so the next run has to see the same
      expect(await itemsOf(of.paymentId)).toEqual(ended === undefined ? [] : [`${KIND}:OPEN`]);
      await check({ now: after(due + 300_000) });
      await check({ now: after(due + 450_000) });
      expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`]);
      await refusedClosing(of.paymentId);
      await completed(of);
      await close(of.paymentId);
      await check({ now: after(due + 600_000) });
      expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:RESOLVED`]);
    },
  );

  test('told of an old charge while the visit is still open: only a notice, and it holds nothing back', async () => {
    // a provider of its own, so that the payouts of this payment only are looked at
    fake = createScriptedPaymentProvider({ provider: `scripted-${randomUUID().slice(0, 8)}` });
    app = composeFor(db(), world, fake.providers, { outbox });
    const of = await charged();
    const now = (await sinceCharge(of))(10 * COMPLETION_OVERDUE_MS);
    const { payeeOrganizationId } = of.job;
    world.policies.set('commerce.payout-release', {
      version: 1,
      values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
    });
    world.risk.set(payeeOrganizationId, 'CLEAR');
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: of.charge,
        amount: of.job.price,
        occurredAt: AT,
        processingFee: usd(300n),
      }),
    );
    await app.jobs.createCapturePayouts({ now });
    const payout = async () => (await view(of.paymentId)).payouts.map((one) => one.state);
    scope(of.job, { workOrderState: 'COMPLETED', workStart: 'STARTED' });
    const before = await view(of.paymentId);
    await check({ now });
    await check({ now });
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`]);
    const { state, version } = await view(of.paymentId);
    expect({ state, version }).toEqual({ state: before.state, version: before.version });
    // it releases nothing: the payout waits for the completion, as it did before
    await app.jobs.evaluatePayouts();
    expect(await payout()).toEqual(['NOT_ELIGIBLE']);
    // and it blocks nothing: the completion arrives, and the payout goes its way beside the open item
    await completed(of);
    await app.jobs.evaluatePayouts();
    expect(await payout()).toEqual(['HOLD']);
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`]);
    expect(fake.scripts.refund.callCount + fake.scripts.createPayout.callCount).toBe(0);
  });

  test('an old charge, and the check runs just before the news of the completion arrives: nobody is told', async () => {
    const of = await charged();
    const now = (await sinceCharge(of))(10 * COMPLETION_OVERDUE_MS);
    scope(of.job, { workOrderState: 'COMPLETED', workStart: 'STARTED' });
    await check({ now });
    await completed(of);
    await check({ now });
    expect(await itemsOf(of.paymentId)).toEqual([]);
  });

  test('work that goes on for long after the charge is no case', async () => {
    const of = await charged();
    scope(of.job, { workOrderState: 'IN_PROGRESS', workStart: 'STARTED' });
    await check({ now: (await sinceCharge(of))(10 * COMPLETION_OVERDUE_MS) });
    expect(await itemsOf(of.paymentId)).toEqual([]);
  });

  test.each([
    ['the job goes on', () => undefined],
    [
      'it was completed, and Commerce has not heard of it yet',
      ({ job }: Charged) => {
        scope(job, { workOrderState: 'COMPLETED' });
        world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      },
    ],
    [
      'the completion is on record',
      async (of: Charged) => {
        await completed(of);
        takeBack(of.job);
      },
    ],
    [
      'it was taken back moments ago',
      ({ job }: Charged) => {
        takeBack(job);
        world.assignmentEndedAt.set(job.serviceRequestId, world.now);
      },
    ],
    [
      'the homeowner has everything back already',
      async (of: Charged) => {
        await refundAll(of);
        takeBack(of.job);
      },
    ],
  ] as const)('%s: nobody is told', async (_name, become) => {
    const of = await charged();
    await become(of);
    await check();
    expect(await itemsOf(of.paymentId)).toEqual([]);
  });

  test('a dispute is open: a person is told of the job as well, and the case waits for the bank', async () => {
    const of = await charged(takeBack);
    await dispute(of, 'OPENED', 'dp_1');
    await told(of);
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`, 'DISPUTE_OPENED:OPEN']);
    await refusedClosing(of.paymentId);
    await dispute(of, 'CLOSED_LOST', 'dp_1');
    // the bank gave the whole charge back, which counts once a person dealt with the dispute itself
    await refusedClosing(of.paymentId);
    await dealWithDispute(of.paymentId);
    await close(of.paymentId);
    await check();
    expect(await itemsOf(of.paymentId)).toContain(`${KIND}:RESOLVED`);
    expect(await itemsOf(of.paymentId)).not.toContain(`${KIND}:OPEN`);
  });

  test('the dispute gave nothing back: the money is still undecided, so the item stays', async () => {
    const of = await told(await charged(takeBack));
    await dispute(of, 'OPENED', 'dp_2');
    await dispute(of, 'CLOSED_WON', 'dp_2');
    await dealWithDispute(of.paymentId);
    await refusedClosing(of.paymentId);
  });

  test('the bank gave back only a part: the rest cannot be refunded here, so the item stays', async () => {
    const of = await told(await charged(takeBack));
    await dispute(of, 'OPENED', 'dp_3', usd(5_000n));
    await dispute(of, 'CLOSED_LOST', 'dp_3', usd(5_000n));
    await dealWithDispute(of.paymentId);
    expect((await view(of.paymentId)).state).toBe('DISPUTED');
    await appRejection(askRefund(of, 5_000n));
    await refusedClosing(of.paymentId);
  });

  test('a part was refunded and the bank gave back the rest: that counts once staff checked it at the provider', async () => {
    const of = await told(await charged(takeBack));
    await refund(of, 5_000n);
    const rest = usd(of.job.price.amountMinor - 5_000n);
    await dispute(of, 'OPENED', 'dp_4', rest);
    await dispute(of, 'CLOSED_LOST', 'dp_4', rest);
    for (const { kind, status } of (await view(of.paymentId)).reconciliation_items) {
      if (status === 'OPEN' && kind !== KIND) await close(of.paymentId, kind);
    }
    await refusedClosing(of.paymentId);
    fake.scripts.listDisputes.script(
      succeed({
        complete: true,
        disputes: [{ providerReference: 'dp_4', standing: 'LOST', amount: rest }],
      }),
    );
    const { version } = await view(of.paymentId);
    const { checkFollowUp } = await inTx((tx) =>
      app.commands.checkPaymentDisputes(tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.paymentId,
        expectedVersion: version,
        reason: 'looked at the provider',
      }),
    );
    await app.disputeChecks.run(checkFollowUp);
    await close(of.paymentId);
    await check();
    expect(await itemsOf(of.paymentId)).not.toContain(`${KIND}:OPEN`);
  });

  test('two checks at once open one item', async () => {
    const of = await charged(takeBack);
    const other = composeFor(db(), world, fake.providers, { outbox });
    await Promise.all([check(), other.jobs.releaseHolds({ now: world.now })]);
    expect(await itemsOf(of.paymentId)).toEqual([`${KIND}:OPEN`]);
  });

  test('a job that cannot be read for long: a person is told of that, and of the job once it can be read', async () => {
    const of = await charged(takeBack);
    world.failScope = true;
    const spacing = RELEASE_HOLDS_SETTINGS.failureSpacingMs / 60_000;
    for (let run = 0; run < RELEASE_HOLDS_SETTINGS.alertAfterFailures; run += 1) {
      expect(await itemsOf(of.paymentId)).toEqual([]);
      await check({ now: minutes(run * spacing) });
    }
    expect(await itemsOf(of.paymentId)).toEqual(['SWEEP_ADVANCE_FAILED:OPEN']);
    world.failScope = false;
    await told(of);
  });

  test('a charge that stays as it is never keeps a later one from being looked at', async () => {
    await charged();
    await charged();
    const last = await charged(takeBack);
    // the payments of the tests before this one are in the way too
    for (let run = 0; run < 60 && (await itemsOf(last.paymentId)).length === 0; run += 1) {
      await check({ batch: 1 });
    }
    expect(await itemsOf(last.paymentId)).toEqual([`${KIND}:OPEN`]);
  });

  test('a payment charged at another provider is left alone', async () => {
    const of = await charged(takeBack);
    const other = createScriptedPaymentProvider({ provider: 'other' });
    await composeFor(db(), world, other.providers, { outbox }).jobs.releaseHolds();
    expect(await itemsOf(of.paymentId)).toEqual([]);
  });
});
