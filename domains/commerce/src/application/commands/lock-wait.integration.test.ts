import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createMemorySink, runWithContext } from '@fixora/platform-observability';
import { registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  connectTestDatabase,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type TestApplication,
  type World,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  seenUnpaid,
} from './application.test-support.js';

/**
 * G-COM-005-62 on a real PostgreSQL with the scripted provider: the app waits 200 ms for a lock here (3
 * seconds in the API), while another step holds the payment. What only asks or might send ends and can be
 * asked again; what the provider already answered is saved and applied.
 */
const LIMIT_MS = 200;
const AT = new Date('2026-11-27T09:59:58.000Z');
const ENDED = { code: 'DATABASE_SERIALIZATION_FAILURE', retryable: true };

describe('G-COM-005-62: money steps behind a lock that somebody holds', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  let limited: Database;
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: TestApplication;
  beforeAll(() => {
    limited = connectTestDatabase(createMemorySink(), LIMIT_MS);
  });
  afterAll(() => limited.close());
  beforeEach(() => {
    world = newWorld();
    world.now = new Date();
    fake = createScriptedPaymentProvider();
    app = composeFor(limited, world, fake.providers);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  /** The app's own transaction, with its limit. */
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => limited.transaction(work));
  const rows = (sql: string, params: readonly unknown[]) =>
    handle.inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows);

  /** Another step holds this row until the returned function is called. */
  async function hold(table: string, column: string, id: string): Promise<() => Promise<void>> {
    let taken: () => void = () => undefined;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = handle.inTx(async (tx: Transaction) => {
      await tx.query(`SELECT 1 FROM ${table} WHERE ${column} = $1 FOR UPDATE`, [id]);
      taken();
      await released;
    });
    await held;
    return async () => {
      release();
      await holding;
    };
  }

  const answered = (providerReference: string, amount: Money) =>
    succeed({ status: 'SUCCEEDED', providerReference, amount, occurredAt: AT });
  const stateOf = async (paymentId: string) =>
    (await app.queries.getPaymentAsStaff(paymentId)).state;
  const versionOf = async (paymentId: string) =>
    (await app.queries.getPaymentAsStaff(paymentId)).version;

  async function authorized(): Promise<{ job: Job; paymentId: string }> {
    const job = seedJob(world);
    await handle.inTx((tx: Transaction) => seedProfile(tx, job, fake.providers.provider));
    const made = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const paymentId = made.data.payment.id;
    const expectedVersion = await versionOf(paymentId);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    fake.scripts.authorize.script(answered(`pi_${randomUUID()}`, job.price));
    await inContext(() => app.providerCalls.advance(followUpOf(asked)));
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    return { job, paymentId };
  }
  async function askCapture(paymentId: string) {
    const expectedVersion = await versionOf(paymentId);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion,
          reason: 'the work is done',
        }),
      ),
    );
  }

  test('a refund that is asked for meanwhile ends and writes nothing; the same request works once the lock is free', async () => {
    const { job, paymentId } = await authorized();
    const capture = await askCapture(paymentId);
    fake.scripts.capture.script(answered(`ch_${randomUUID()}`, job.price));
    await inContext(() => app.providerCalls.advance(capture));
    await handle.inTx((tx: Transaction) => seenUnpaid(tx, paymentId));
    const expectedVersion = await versionOf(paymentId);
    const ask = () =>
      inTx((tx) =>
        app.commands.refundPayment(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion,
          reason: 'test refund',
          amount: { amount_minor: 500, currency: 'USD' },
        }),
      );
    const refunds = () => rows('SELECT 1 FROM commerce.refunds WHERE payment_id = $1', [paymentId]);
    const release = await hold('commerce.payments', 'id', paymentId);
    await expect(ask()).rejects.toMatchObject(ENDED);
    await release();
    expect(await refunds()).toEqual([]);
    expect(await versionOf(paymentId)).toBe(expectedVersion);
    await ask();
    expect(await refunds()).toHaveLength(1);
    expect(fake.scripts.refund.callCount).toBe(0);
  });

  test('the claim before a charge: nothing is sent while the request is held, and it goes out once afterwards', async () => {
    const { job, paymentId } = await authorized();
    const followUp = await askCapture(paymentId);
    const release = await hold(
      'commerce.provider_call_intents',
      'operation_id',
      followUp.operationId,
    );
    await expect(inContext(() => app.providerCalls.advance(followUp))).rejects.toMatchObject(ENDED);
    await release();
    expect(fake.scripts.capture.callCount).toBe(0);
    expect(await stateOf(paymentId)).not.toBe('CAPTURED');
    fake.scripts.capture.script(answered(`ch_${randomUUID()}`, job.price));
    await inContext(() => app.providerCalls.advance(followUp));
    expect(fake.scripts.capture.callCount).toBe(1);
    expect(await stateOf(paymentId)).toBe('CAPTURED');
  });

  test('the answer to a charge is applied although the payment is held for longer than the limit', async () => {
    const { job, paymentId } = await authorized();
    const followUp = await askCapture(paymentId);
    let over: Promise<void> | undefined;
    const { gateway } = fake;
    const held = composeFor(
      limited,
      world,
      registerPaymentProviders({
        gateway: {
          ...gateway,
          capture: async (...args) => {
            const release = await hold('commerce.payments', 'id', paymentId);
            over = new Promise((resolve) => setTimeout(resolve, 5 * LIMIT_MS)).then(release);
            return gateway.capture(...args);
          },
        },
        payouts: fake.payouts,
      }),
    );
    fake.scripts.capture.script(answered(`ch_${randomUUID()}`, job.price));
    const outcome = await inContext(() => held.providerCalls.advance(followUp));
    await over;
    expect(outcome.kind).toBe('APPLIED');
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    expect(fake.scripts.capture.callCount).toBe(1);
  });
});
