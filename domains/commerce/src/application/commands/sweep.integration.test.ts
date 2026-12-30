import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { callPaymentProvider, registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { applyRate, basisPoints } from '@fixora/money';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { PaymentCommandData } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { intentRepository } from '../../infrastructure/repositories/intent-repository.js';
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
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * FIX-COM-004 Part 1, `ReconcilePayments` (plan D-7, section 8; G-COM-002-4; ADR-0019 PC-4, PC-5)
 * on a real PostgreSQL. The scripted provider IS composed here, to prove the sweep never calls it:
 * every case counts the provider's calls. Intents are left unresolved the way production would
 * leave them: an ask whose after-commit step never ran, a call completed before a crash, a call whose
 * answer was lost.
 */
const JOB_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.reconcile-payments'];
const MINUTE = 60_000;
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string | null, minor: bigint | null) =>
  succeed({
    status,
    providerReference: reference,
    amount: minor === null ? null : usd(minor),
    occurredAt: PROVIDER_TIME,
  });

describe('FIX-COM-004 Part 1: the ReconcilePayments sweep (record-only)', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let day = 0;
  const calls = (): number =>
    fake.scripts.authorize.callCount +
    fake.scripts.capture.callCount +
    fake.scripts.refund.callCount;

  beforeEach(async () => {
    world = newWorld();
    // every test starts a day after the previous one; the sweep below hands the earlier tests'
    // leftovers to a person first, so each test sees only its own intents
    day += 1;
    world.now = new Date(Date.parse('2027-01-01T00:00:00.000Z') + day * 24 * 60 * MINUTE);
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
    await app.jobs.reconcilePayments({ now: world.now, batch: 1000 });
  });

  const sweepLater = (minutes: number) =>
    app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + minutes * MINUTE) });

  const intentRow = async (operationId: string) =>
    (
      await inTx(
        async (tx) =>
          (
            await tx.query(
              'SELECT resolution, reconciliation_item_id FROM commerce.provider_call_intents WHERE operation_id = $1',
              [operationId],
            )
          ).rows,
      )
    )[0] as { resolution: string | null; reconciliation_item_id: string | null } | undefined;

  async function created(job: Job): Promise<PaymentCommandData> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    return (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
  }

  async function askedAuthorization(job: Job): Promise<{ paymentId: string; operationId: string }> {
    const { payment } = await created(job);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return { paymentId: payment.id, operationId: followUpOf(asked).operationId };
  }

  const sendAuthorization = (job: Job, operationId: string) =>
    callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );

  test('an ask whose call never ran becomes visible to a person; nothing is sent; a second run adds nothing', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await askedAuthorization(job);
    const recorded = world.recorded.length;
    const summary = await sweepLater(11);
    expect(summary).toMatchObject({
      examined: 1,
      outcomes: { item_provider_call_not_sent: 1 },
      interrupted: false,
    });
    expect(calls()).toBe(0);
    const row = await intentRow(operationId);
    // G-COM-002-2: never sent, so the ask is closed and its payment ends; a new card may be entered
    expect(row?.resolution).toBe('RECONCILIATION');
    expect(row?.reconciliation_item_id).toEqual(expect.any(String));
    // RECONCILIATION_EXCEPTION_CREATED under the job's actor, in the item's transaction
    expect(world.recorded.slice(recorded)).toEqual([
      expect.objectContaining({
        actor: { type: 'system', id: JOB_ACTOR },
        facts: [
          { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: row?.reconciliation_item_id },
        ],
      }),
      expect.objectContaining({
        actor: { type: 'system', id: JOB_ACTOR },
        records: [expect.objectContaining({ operation: 'endUntakenAuthorization' })],
        facts: [],
      }),
    ]);
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('AUTH_FAILED');
    const again = await sweepLater(30);
    expect(again.examined).toBe(0);
    expect(calls()).toBe(0);
  });

  test('a call answered before a crash is applied from its record, audited under the job (PC-4)', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await askedAuthorization(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    expect((await sendAuthorization(job, operationId)).kind).toBe('RESULT');
    expect(calls()).toBe(1);
    const recorded = world.recorded.length;
    expect(await sweepLater(11)).toMatchObject({ examined: 1, outcomes: { applied: 1 } });
    expect(calls()).toBe(1);
    expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('AUTHORIZED');
    expect((await intentRow(operationId))?.resolution).toBe('APPLIED');
    expect(world.recorded.slice(recorded)).toEqual([
      expect.objectContaining({
        operation: 'AuthorizePayment',
        actor: { type: 'system', id: JOB_ACTOR },
        facts: [expect.objectContaining({ kind: 'AUTHORIZATION_CONFIRMED', paymentId })],
      }),
    ]);
    const audit = (await readAuditEvents(db(), { actorId: JOB_ACTOR })).filter(
      (r) => r.resource_id === paymentId,
    );
    expect(audit.map((r) => r.action)).toEqual(['payment.provider-answer.apply']);
    expect((await sweepLater(30)).examined).toBe(0);
  });

  test('a call whose answer was lost: an unknown item, the intent open, never a call', async () => {
    const job = seedJob(world);
    const { operationId } = await askedAuthorization(job);
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await sendAuthorization(job, operationId);
    expect(await sweepLater(11)).toMatchObject({
      examined: 1,
      outcomes: { item_provider_outcome_unknown: 1 },
    });
    expect(calls()).toBe(1);
    expect((await intentRow(operationId))?.resolution).toBeNull();
  });

  test('a capture the provider did not take stays open for a person to send again; the sweep never re-sends', async () => {
    const job = seedJob(world);
    const { paymentId, operationId: authorizeId } = await askedAuthorization(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    await app.providerCalls.advance({
      operationId: authorizeId,
      read: false,
      paymentMethodReference: 'pm_test_1',
    });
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
    const captureId = followUpOf(asked).operationId;
    const hold = before.authorizations[0];
    fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
    await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'capture',
        input: {
          operationId: captureId,
          authorizationReference: 'pi_1',
          amount: job.price,
          // the fee the capture's ask is rebuilt with (P2-D3): the recorded rate, rounded down
          platformFee: applyRate(job.price, basisPoints(TEST_FEE_BPS), 'down'),
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    expect(hold).toBeDefined();
    const sent = calls();
    expect(await sweepLater(11)).toMatchObject({ outcomes: { item_provider_not_applied: 1 } });
    expect(calls()).toBe(sent);
    // the intent stays open: a person's READ may send it again (FIX-COM-002 D-4)
    expect((await intentRow(captureId))?.resolution).toBeNull();
  });

  test('an intent asked within the margin is left to its own after-commit step', async () => {
    const job = seedJob(world);
    const { operationId } = await askedAuthorization(job);
    expect((await sweepLater(9)).examined).toBe(0);
    expect((await intentRow(operationId))?.reconciliation_item_id).toBeNull();
  });

  test('the run stops between intents when asked to, and takes at most its batch', async () => {
    await askedAuthorization(seedJob(world));
    await askedAuthorization(seedJob(world));
    const stopped = await app.jobs.reconcilePayments({
      now: new Date(world.now.getTime() + 11 * MINUTE),
      shouldStop: () => true,
    });
    expect(stopped).toMatchObject({ examined: 0, interrupted: true });
    const one = await app.jobs.reconcilePayments({
      now: new Date(world.now.getTime() + 11 * MINUTE),
      batch: 1,
    });
    expect(one.examined).toBe(1);
    expect((await sweepLater(11)).examined).toBe(1);
    expect(calls()).toBe(0);
  });
  test('review MAJOR-2: a call the provider left PENDING past the margin goes to a person and leaves the list', async () => {
    const job = seedJob(world);
    const { operationId } = await askedAuthorization(job);
    fake.scripts.authorize.script(
      succeed({
        status: 'PENDING',
        providerReference: 'pi_1',
        amount: null,
        occurredAt: PROVIDER_TIME,
      }),
    );
    await sendAuthorization(job, operationId);
    expect(await sweepLater(11)).toMatchObject({
      examined: 1,
      outcomes: { item_provider_outcome_unknown: 1 },
    });
    const row = await intentRow(operationId);
    expect(row?.resolution).toBeNull();
    expect(row?.reconciliation_item_id).toEqual(expect.any(String));
    expect((await sweepLater(30)).examined).toBe(0);
    expect(calls()).toBe(1);
  });

  test('review MAJOR-2: an intent the sweep cannot advance is handed to a person and never starves the batch', async () => {
    // two intents that throw on every advance (a capture naming a hold that does not exist),
    // asked before a good one; a batch of one
    const broken: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const job = seedJob(world);
      const { payment } = await created(job);
      const operationId = randomUUID();
      broken.push(operationId);
      await inTx((tx) =>
        intentRepository.recordIntent(tx, {
          operationId,
          paymentId: payment.id,
          command: 'CapturePayment',
          amount: job.price,
          paymentAuthorizationId: randomUUID(),
          feePolicy: {
            policyName: 'commerce.platform-fee',
            policyVersion: 1,
            rate: basisPoints(TEST_FEE_BPS),
          },
          askedByUserId: STAFF,
          askedAt: new Date(world.now.getTime() - (2 - i) * MINUTE),
        }),
      );
    }
    const { operationId: good } = await askedAuthorization(seedJob(world));
    const run = () =>
      app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 11 * MINUTE), batch: 1 });
    expect(await run()).toMatchObject({ outcomes: { failed: 1, item_sweep_advance_failed: 1 } });
    expect(await run()).toMatchObject({ outcomes: { failed: 1, item_sweep_advance_failed: 1 } });
    expect(await run()).toMatchObject({ outcomes: { item_provider_call_not_sent: 1 } });
    for (const id of broken) {
      const row = await intentRow(id);
      expect(row?.resolution).toBeNull();
      expect(row?.reconciliation_item_id).toEqual(expect.any(String));
    }
    expect((await intentRow(good))?.reconciliation_item_id).toEqual(expect.any(String));
    expect(calls()).toBe(0);
  });

  test('G-COM-004-4: a call still in flight within its lease is waiting, never an item', async () => {
    const job = seedJob(world);
    const { operationId } = await askedAuthorization(job);
    // a provider that answers only when released: the call is claimed and in flight meanwhile
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    const slow = registerPaymentProviders({
      gateway: {
        ...fake.gateway,
        provider: fake.gateway.provider,
        authorize: async (input, context) => {
          reached();
          await gate;
          return fake.gateway.authorize(input, context);
        },
      },
      payouts: fake.payouts,
    });
    const sending = callPaymentProvider(
      db(),
      slow,
      {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    try {
      await inFlight;
      expect(await sweepLater(11)).toMatchObject({ examined: 1, outcomes: { waiting: 1 } });
      expect((await intentRow(operationId))?.reconciliation_item_id).toBeNull();
    } finally {
      release();
      await sending;
    }
    // answered: the next run applies it from its record
    expect(await sweepLater(12)).toMatchObject({ outcomes: { applied: 1 } });
    expect(calls()).toBe(1);
  });
});
