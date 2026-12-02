import { randomUUID } from 'node:crypto';

import { basisPoints } from '@fixora/money';
import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import type { PaymentCapture } from '../../domain/aggregates/model.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { TEST_FEE_BPS, type World, composeFor, newWorld, usd } from './application.test-support.js';

/**
 * G-COM-002-6 (FIX-COM-002 Part 4) on a real PostgreSQL with the scripted provider: the sweep that
 * records the provider's card fee of a confirmed capture and creates its payout `NOT_ELIGIBLE`.
 * Every amount and rate is a test value. Each test uses a provider label of its own, so the sweep
 * (which finds captures by provider) sees only that test's captures.
 */
const CAPTURED_AT = new Date('2026-11-24T12:00:00.000Z');
const SOON = new Date(CAPTURED_AT.getTime() + 5 * 60_000);
const NEXT_DAY = new Date(CAPTURED_AT.getTime() + 24 * 60 * 60_000);
const DAY_AFTER = new Date(NEXT_DAY.getTime() + 24 * 60 * 60_000);

interface Seeded {
  readonly paymentId: string;
  readonly capture: PaymentCapture;
  readonly payeeOrganizationId: string;
  readonly reference: string;
}

describe('G-COM-002-6: the processing fee and the payout of a confirmed capture', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = handle.inTx;
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let provider: string;

  beforeEach(() => {
    world = newWorld();
    world.now = SOON;
    provider = `t${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    fake = createScriptedPaymentProvider({ provider });
    app = composeFor(db(), world, fake.providers);
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);

  /** A capture with its fee split and a provider reference, as `confirmCapture` leaves it. */
  async function seedCapture(
    minor: bigint,
    options: { readonly reference?: string | null; readonly provider?: string } = {},
  ): Promise<Seeded> {
    const reference =
      options.reference === undefined ? `acct_T/pi_${randomUUID().slice(0, 8)}` : options.reference;
    return inTx(async (tx) => {
      const payeeOrganizationId = randomUUID();
      const payment = await paymentRepository.createPayment(tx, {
        workOrderId: randomUUID(),
        payerUserId: randomUUID(),
        payeeOrganizationId,
        provider: options.provider ?? provider,
        currency: 'USD',
      });
      const held = await paymentRepository.appendAuthorization(tx, payment.id, payment.version, {
        scopeVersionId: randomUUID(),
        amount: usd(minor),
        authorizedAt: CAPTURED_AT,
      });
      const { capture, rootVersion } = await paymentRepository.recordCapture(
        tx,
        payment.id,
        held.rootVersion,
        { amount: usd(minor), capturedAt: CAPTURED_AT, providerReference: reference },
      );
      await paymentRepository.recordFeeSplit(tx, payment.id, rootVersion, {
        paymentCaptureId: capture.id,
        paymentAuthorizationId: held.authorization.id,
        scopeVersionId: held.authorization.scopeVersionId,
        basis: held.authorization.amount,
        rate: basisPoints(TEST_FEE_BPS),
        policyName: 'commerce.platform-fee',
        policyVersion: 1,
        computedAt: CAPTURED_AT,
      });
      return { paymentId: payment.id, capture, payeeOrganizationId, reference: reference ?? '' };
    });
  }

  const captureRead = (seeded: Seeded, amountMinor: bigint, feeMinor: bigint | null) =>
    succeed({
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: seeded.reference,
      amount: usd(amountMinor),
      occurredAt: CAPTURED_AT,
      processingFee: feeMinor === null ? null : usd(feeMinor),
    });

  const feesOf = (seeded: Seeded) =>
    rows<{ amount_minor: string; payment_capture_id: string }>(
      'SELECT amount_minor::text AS amount_minor, payment_capture_id FROM commerce.processing_fees WHERE payment_id = $1',
      [seeded.paymentId],
    );
  const payoutsOf = (seeded: Seeded) =>
    rows<{
      id: string;
      state: string;
      amount_minor: string;
      payee_share_minor: string;
      processing_fee_minor: string;
      payee_organization_id: string;
      provider: string;
    }>(
      `SELECT id, state, amount_minor::text AS amount_minor,
              payee_share_minor::text AS payee_share_minor,
              processing_fee_minor::text AS processing_fee_minor, payee_organization_id, provider
         FROM commerce.payouts WHERE payment_id = $1`,
      [seeded.paymentId],
    );
  const itemsOf = (seeded: Seeded) =>
    rows<{ kind: string; difference_minor: string; payout_id: string | null }>(
      'SELECT kind, difference_minor::text AS difference_minor, payout_id FROM commerce.reconciliation_items WHERE payment_id = $1',
      [seeded.paymentId],
    );

  test('the fee the provider shows is recorded and the payout is created NOT_ELIGIBLE, once', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));

    const summary = await app.jobs.createCapturePayouts({ now: SOON });

    expect(summary).toEqual({
      captures: 1,
      outcomes: { created: 1 },
      providerComposed: true,
      interrupted: false,
    });
    // a bound read of the capture by its reference; no call is sent
    expect(fake.sentInputs('getPaymentStatus')).toEqual([
      { subject: 'CAPTURE', providerReference: seeded.reference },
    ]);
    expect(fake.scripts.capture.callCount).toBe(0);
    expect(fake.scripts.createPayout.callCount).toBe(0);
    expect(await feesOf(seeded)).toEqual([
      { amount_minor: '320', payment_capture_id: seeded.capture.id },
    ]);
    // the share is the capture less the test platform fee (10%); the payout is the share less the fee
    const payouts = await payoutsOf(seeded);
    expect(payouts).toEqual([
      {
        id: expect.any(String) as unknown,
        state: 'NOT_ELIGIBLE',
        amount_minor: '8680',
        payee_share_minor: '9000',
        processing_fee_minor: '320',
        payee_organization_id: seeded.payeeOrganizationId,
        provider,
      },
    ]);
    expect(await itemsOf(seeded)).toEqual([]);
    // no payout event exists for a creation; nothing was handed to the sink
    expect(world.recorded).toEqual([]);
    const actorId = COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'];
    const audit = (await readAuditEvents(db(), { actorId })).filter(
      (row) => row.resource_id === payouts[0]?.id,
    );
    expect(audit.map((row) => [row.actor_type, row.action])).toEqual([['system', 'payout.create']]);

    // a second run finds nothing and reads nothing
    const again = await app.jobs.createCapturePayouts({ now: SOON });
    expect(again).toMatchObject({ captures: 0, outcomes: {} });
    expect(fake.scripts.getPaymentStatus.callCount).toBe(1);
    expect(await payoutsOf(seeded)).toHaveLength(1);
  });

  test('a fee the provider does not show yet writes nothing and is read again; past the margin a person gets it', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, null));
    expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
      captures: 1,
      outcomes: { not_readable_yet: 1 },
    });
    expect(await feesOf(seeded)).toEqual([]);
    expect(await itemsOf(seeded)).toEqual([]);

    fake.scripts.getPaymentStatus.script(succeed({ found: false }));
    expect(await app.jobs.createCapturePayouts({ now: NEXT_DAY })).toMatchObject({
      captures: 1,
      outcomes: { handed_unreadable: 1 },
    });
    expect(await itemsOf(seeded)).toEqual([
      { kind: 'PAYOUT_NOT_CREATED', difference_minor: '0', payout_id: null },
    ]);
    expect(await feesOf(seeded)).toEqual([]);
    expect(await payoutsOf(seeded)).toEqual([]);
    expect(world.recorded).toHaveLength(1);
    expect(world.recorded[0]).toMatchObject({
      operation: 'CreateCapturePayout',
      records: [],
      actor: { type: 'system', id: COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'] },
      facts: [{ kind: 'RECONCILIATION_ITEM_OPENED' }],
    });

    // a payment a person holds an item for is not read again
    expect(await app.jobs.createCapturePayouts({ now: DAY_AFTER })).toMatchObject({ captures: 0 });
    expect(fake.scripts.getPaymentStatus.callCount).toBe(2);
  });

  test('a provider record showing another amount records nothing from it and goes to a person', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(captureRead(seeded, 9_500n, 300n));
    expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
      outcomes: { handed_amount_differs: 1 },
    });
    expect(await feesOf(seeded)).toEqual([]);
    expect(await payoutsOf(seeded)).toEqual([]);
    expect(await itemsOf(seeded)).toEqual([
      { kind: 'PAYOUT_NOT_CREATED', difference_minor: '-500', payout_id: null },
    ]);
  });

  test('a payee share that does not exceed the fee records the fee, creates no payout and goes to a person (F-6)', async () => {
    // capture 100, test platform fee 10: the share is 90
    for (const fee of [90n, 95n]) {
      const seeded = await seedCapture(100n);
      fake.scripts.getPaymentStatus.script(captureRead(seeded, 100n, fee));
      expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
        captures: 1,
        outcomes: { handed_share_not_above_fee: 1 },
      });
      expect(await feesOf(seeded)).toEqual([
        { amount_minor: String(fee), payment_capture_id: seeded.capture.id },
      ]);
      expect(await payoutsOf(seeded)).toEqual([]);
      expect(await itemsOf(seeded)).toEqual([
        { kind: 'PAYOUT_NOT_CREATED', difference_minor: String(90n - fee), payout_id: null },
      ]);
    }
  });

  test('a provider failure writes nothing, is counted, and the capture stays for the next run', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'));
    expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
      captures: 1,
      outcomes: { failed: 1 },
    });
    expect(await feesOf(seeded)).toEqual([]);
    expect(await itemsOf(seeded)).toEqual([]);

    fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
    expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
      outcomes: { created: 1 },
    });
    expect(await payoutsOf(seeded)).toHaveLength(1);
  });

  test('a capture that still fails past the margin goes to a person', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'));
    expect(await app.jobs.createCapturePayouts({ now: NEXT_DAY })).toMatchObject({
      outcomes: { failed: 1, handed_unreadable: 1 },
    });
    expect(await itemsOf(seeded)).toEqual([
      { kind: 'PAYOUT_NOT_CREATED', difference_minor: '0', payout_id: null },
    ]);
  });

  test("a capture without a provider reference, and another provider's capture, are not read", async () => {
    await seedCapture(10_000n, { reference: null });
    await seedCapture(10_000n, { provider: `o${randomUUID().replaceAll('-', '').slice(0, 20)}` });
    expect(await app.jobs.createCapturePayouts({ now: SOON })).toMatchObject({
      captures: 0,
      providerComposed: true,
    });
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
  });

  test('with no provider composed nothing is read', async () => {
    await seedCapture(10_000n);
    const without = composeFor(db(), world, undefined);
    expect(await without.jobs.createCapturePayouts({ now: SOON })).toEqual({
      captures: 0,
      outcomes: {},
      providerComposed: false,
      interrupted: false,
    });
  });

  test('the run stops between captures at the signal, and a stopped run reads nothing', async () => {
    const first = await seedCapture(10_000n);
    await seedCapture(10_000n);
    expect(
      await app.jobs.createCapturePayouts({ now: SOON, shouldStop: () => true }),
    ).toMatchObject({ captures: 0, interrupted: true });
    fake.scripts.getPaymentStatus.script(captureRead(first, 10_000n, 320n));
    let asked = 0;
    const summary = await app.jobs.createCapturePayouts({
      now: SOON,
      // false before the list and before the first capture, true before the second
      shouldStop: () => (asked += 1) > 2,
    });
    expect(summary).toMatchObject({ captures: 1, interrupted: true });
    expect(fake.scripts.getPaymentStatus.callCount).toBe(1);
  });

  test('the batch bounds a run', async () => {
    await seedCapture(10_000n);
    await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(succeed({ found: false }));
    expect(await app.jobs.createCapturePayouts({ now: SOON, captureBatch: 1 })).toMatchObject({
      captures: 1,
    });
  });

  test('FIX-COM-005 Part 2: two replicas reading one capture at once record one fee and create one payout', async () => {
    const seeded = await seedCapture(10_000n);
    fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
    fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
    const replica = composeFor(db(), world, fake.providers);

    const runs = await Promise.all([
      app.jobs.createCapturePayouts({ now: SOON }),
      replica.jobs.createCapturePayouts({ now: SOON }),
    ]);

    expect(runs.reduce((sum, run) => sum + (run.outcomes.created ?? 0), 0)).toBe(1);
    expect(await feesOf(seeded)).toHaveLength(1);
    expect(await payoutsOf(seeded)).toHaveLength(1);
    expect(await itemsOf(seeded)).toEqual([]);
  });
});
