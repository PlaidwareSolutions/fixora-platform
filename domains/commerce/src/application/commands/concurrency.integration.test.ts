import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type World,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * FIX-COM-002 concurrency (plan D-10, D-17; Commerce section 13): racing commands on one payment are
 * decided by the root's compare-and-set, racing creations by the partial unique index of migration
 * `0071`, and racing advances of one intent by the call record (ADR-0019 PC-3). Each race runs five
 * rounds on separate connections.
 */
const ROUNDS = 5;
const codeOf = (result: PromiseSettledResult<unknown>): string =>
  result.status === 'fulfilled'
    ? 'OK'
    : isAppError(result.reason)
      ? result.reason.code
      : String(result.reason);

describe('FIX-COM-002 Part 1: concurrent commands', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    app = composeFor(handle.db(), world, fake.providers);
  });

  test('two creations of one work order: exactly one payment (the partial unique index)', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const job = seedJob(world);
      const results = await Promise.allSettled(
        [0, 1].map(() =>
          inTx((tx) =>
            app.commands.createPayment(tx, {
              actor: person(job.payerUserId),
              workOrderId: job.workOrderId,
            }),
          ),
        ),
      );
      expect(results.map(codeOf).sort()).toEqual(['COMMERCE_LIVE_PAYMENT_EXISTS', 'OK']);
      const count = await inTx(
        async (tx) =>
          (
            await tx.query(
              'SELECT count(*)::int AS n FROM commerce.payments WHERE work_order_id = $1',
              [job.workOrderId],
            )
          ).rows[0],
      );
      expect(count).toEqual({ n: 1 });
    }
  });

  test('two authorizations of one payment at one version: one asks, the other is refused with no intent', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const created = await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      );
      const payment = created.data.payment;
      const results = await Promise.allSettled(
        [0, 1].map(() =>
          inTx((tx) =>
            app.commands.authorizePayment(tx, {
              actor: person(job.payerUserId),
              paymentId: payment.id,
              expectedVersion: payment.version,
              paymentMethodReference: 'pm_test_1',
            }),
          ),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((result) => result.status === 'rejected');
      // the loser may read the payment before the winner commits and its request after: it is then
      // refused for the earlier request, before anything is written
      const refusal: unknown = refused?.reason;
      const code = isAppError(refusal) ? refusal.code : String(refusal);
      expect([
        'VERSION_CONFLICT',
        'COMMERCE_WRITE_CONFLICT',
        'DATABASE_SERIALIZATION_FAILURE',
        'COMMERCE_PRECONDITION_NOT_MET',
      ]).toContain(code);
      if (isAppError(refusal) && code === 'COMMERCE_PRECONDITION_NOT_MET') {
        expect(refusal.details).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
      }
      const view = await app.queries.getPaymentAsStaff(payment.id);
      expect(view.intents).toHaveLength(1);
      expect(fake.scripts.authorize.callCount).toBe(0);
    }
  });

  test('two advances of one intent at once: the provider is called once and the hold written once', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const created = await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      );
      const payment = created.data.payment;
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      fake.scripts.authorize.reset();
      fake.scripts.authorize.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: 'pi_1',
          amount: usd(job.price.amountMinor),
          occurredAt: new Date('2026-11-27T09:59:58.000Z'),
        }),
      );
      const followUp = followUpOf(asked);
      const outcomes = await Promise.allSettled([
        app.providerCalls.advance(followUp),
        app.providerCalls.advance(followUp),
      ]);
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(fake.scripts.authorize.callCount).toBe(1);
      // whichever lost waits (IN_PROGRESS) or finds it applied; one more advance settles any waiter
      await app.providerCalls.advance(followUp);
      const view = await app.queries.getPaymentAsStaff(payment.id);
      expect(view.state).toBe('AUTHORIZED');
      expect(view.authorizations).toHaveLength(1);
      expect(view.intents).toEqual([expect.objectContaining({ resolution: 'APPLIED' })]);
      expect(view.reconciliation_items).toEqual([]);
    }
  });
});
