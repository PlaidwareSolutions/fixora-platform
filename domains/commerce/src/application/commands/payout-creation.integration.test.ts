import { randomUUID } from 'node:crypto';

import { basisPoints } from '@fixora/money';
import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import { registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import type { PaymentCapture } from '../../domain/aggregates/model.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import {
  STAFF,
  TEST_FEE_BPS,
  type World,
  composeFor,
  newWorld,
  person,
  usd,
} from './application.test-support.js';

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
      outcomes: { failed: 1, fee_read_failed: 1 },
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
      outcomes: { failed: 1, fee_read_failed: 1, handed_unreadable: 1 },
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

  describe('G-COM-005-9, rule E: a fee that could not be read is read again', () => {
    const LATER = new Date(DAY_AFTER.getTime() + 5 * 60_000);
    const unreadable = () => succeed({ found: false as const });
    /** A command's transaction, with the request context its audit row needs. */
    const inContext = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () => inTx(work));
    const fullItemsOf = (seeded: Seeded) =>
      rows<{ id: string; status: string; difference: string; version: number }>(
        `SELECT id, status, difference_minor::text AS difference, version
           FROM commerce.reconciliation_items
          WHERE payment_id = $1 AND kind = 'PAYOUT_NOT_CREATED' ORDER BY detected_at, id`,
        [seeded.paymentId],
      );
    /** Closes the payment's open items as a staff member. */
    async function closeItems(seeded: Seeded): Promise<void> {
      world.now = LATER;
      for (const item of await fullItemsOf(seeded)) {
        if (item.status !== 'OPEN') continue;
        await inContext((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId: seeded.paymentId,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'looked at the provider',
          }),
        );
      }
    }
    /** A capture whose fee could not be read for a day, so a person has its item. */
    async function handedOver(minor = 10_000n): Promise<Seeded> {
      const seeded = await seedCapture(minor);
      fake.scripts.getPaymentStatus.script(unreadable());
      expect(await app.jobs.createCapturePayouts({ now: NEXT_DAY })).toMatchObject({
        outcomes: { handed_unreadable: 1 },
      });
      return seeded;
    }
    const run = (now = DAY_AFTER) => app.jobs.createCapturePayouts({ now });

    test('after a person got the item, the fee is read again and the payout is set up once; staff close the item', async () => {
      const seeded = await handedOver();
      fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
      expect(await run()).toMatchObject({ captures: 1, outcomes: { created: 1 } });
      expect(await feesOf(seeded)).toHaveLength(1);
      expect(await payoutsOf(seeded)).toMatchObject([
        { state: 'NOT_ELIGIBLE', amount_minor: '8680' },
      ]);
      // a bound read of the capture; nothing is sent
      expect(fake.sentInputs('getPaymentStatus').at(-1)).toEqual({
        subject: 'CAPTURE',
        providerReference: seeded.reference,
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
      // the item waits for a staff member (OD-W6-25 A)
      expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'OPEN', difference: '0' }]);
      await closeItems(seeded);
      expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'RESOLVED' }]);
      expect(await run(LATER)).toMatchObject({ captures: 0 });
      expect(await payoutsOf(seeded)).toHaveLength(1);
      expect(fake.scripts.getPaymentStatus.callCount).toBe(2);
    });

    test('a fee that stays unreadable, or a read that fails, keeps the one open item and is read on every run', async () => {
      const seeded = await handedOver();
      fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, null));
      expect(await run()).toMatchObject({ captures: 1, outcomes: { already_with_person: 1 } });
      fake.scripts.getPaymentStatus.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      );
      expect(await run(LATER)).toMatchObject({
        captures: 1,
        outcomes: { failed: 1, fee_read_failed: 1, already_with_person: 1 },
      });
      expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'OPEN' }]);
      expect(await payoutsOf(seeded)).toEqual([]);
    });

    test('G-COM-002-31: a capture the provider refuses is told apart from its silence, and apart again once a person has it', async () => {
      const seeded = await seedCapture(10_000n);
      const refuse = () => {
        fake.scripts.getPaymentStatus.script(
          scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus'),
        );
      };
      refuse();
      expect((await run(SOON)).outcomes).toEqual({ failed: 1, fee_read_refused: 1 });
      refuse();
      expect((await run(NEXT_DAY)).outcomes).toEqual({
        failed: 1,
        fee_read_refused: 1,
        handed_unreadable: 1,
      });
      refuse();
      expect((await run(LATER)).outcomes).toEqual({
        failed: 1,
        fee_read_refused_with_person: 1,
        already_with_person: 1,
      });
      expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'OPEN' }]);
    });

    test('an item closed too early opens again when the next read fails; a read that succeeds sets the payout up', async () => {
      const seeded = await handedOver();
      await closeItems(seeded);
      world.recorded.length = 0;
      fake.scripts.getPaymentStatus.script(unreadable());
      expect(await run()).toMatchObject({ outcomes: { handed_unreadable: 1 } });
      expect((await fullItemsOf(seeded)).map((item) => item.status)).toEqual(['RESOLVED', 'OPEN']);
      expect(world.recorded.flatMap((entry) => entry.facts)).toMatchObject([
        { kind: 'RECONCILIATION_ITEM_OPENED' },
      ]);
      await closeItems(seeded);
      fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
      expect(await run(LATER)).toMatchObject({ outcomes: { created: 1 } });
      expect(await payoutsOf(seeded)).toHaveLength(1);
      expect((await fullItemsOf(seeded)).map((item) => item.status)).toEqual([
        'RESOLVED',
        'RESOLVED',
      ]);
    });

    test('a later read that shows another amount opens an item with the difference; then the capture is never read again', async () => {
      const seeded = await handedOver();
      fake.scripts.getPaymentStatus.script(captureRead(seeded, 9_500n, 300n));
      expect(await run()).toMatchObject({ outcomes: { handed_amount_differs: 1 } });
      expect(await fullItemsOf(seeded)).toMatchObject([
        { status: 'OPEN', difference: '0' },
        { status: 'OPEN', difference: '-500' },
      ]);
      expect(await run(LATER)).toMatchObject({ captures: 0 });
      // the item that shows the difference stays (G-COM-005-9)
      await expect(closeItems(seeded)).rejects.toMatchObject({
        details: { reason: 'AMOUNT_DIFFERS' },
      });
      expect((await fullItemsOf(seeded)).map((item) => item.status)).toEqual(['RESOLVED', 'OPEN']);
      expect(await run(LATER)).toMatchObject({ captures: 0 });
      expect(await feesOf(seeded)).toEqual([]);
      expect(await payoutsOf(seeded)).toEqual([]);
    });

    test('a later fee as large as the share is recorded, opens an item and sets no payout up', async () => {
      // capture 100, test platform fee 10: the share is 90
      const cases = [
        { fee: 95n, closed: false, outcome: 'handed_share_not_above_fee', items: ['0', '-5'] },
        // exactly the share: no difference to show, so the open item is not doubled
        { fee: 90n, closed: false, outcome: 'already_with_person', items: ['0'] },
        // a closed one shows nothing any more: a person gets a new one
        { fee: 90n, closed: true, outcome: 'handed_share_not_above_fee', items: ['0', '0'] },
      ];
      for (const { fee, closed, outcome, items } of cases) {
        const seeded = await handedOver(100n);
        if (closed) await closeItems(seeded);
        fake.scripts.getPaymentStatus.script(captureRead(seeded, 100n, fee));
        expect((await run()).outcomes).toEqual({ [outcome]: 1 });
        expect(await feesOf(seeded)).toHaveLength(1);
        expect(await payoutsOf(seeded)).toEqual([]);
        const found = await fullItemsOf(seeded);
        expect(found.map((item) => item.difference)).toEqual(items);
        expect(found.filter((item) => item.status === 'OPEN')).toHaveLength(
          closed ? 1 : items.length,
        );
        expect(await run(LATER)).toMatchObject({ captures: 0 });
      }
    });

    /** Two sweeps that have both read before either decides. */
    async function together(
      seeded: Seeded,
      first: ReturnType<typeof captureRead> | ReturnType<typeof unreadable>,
      second: ReturnType<typeof captureRead> | ReturnType<typeof unreadable>,
    ) {
      const other = createScriptedPaymentProvider({ provider });
      fake.scripts.getPaymentStatus.script(first);
      other.scripts.getPaymentStatus.script(second);
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked: () => void = () => undefined;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      // both runs read, then wait for this lock before they decide
      const holding = inTx(async (tx) => {
        await paymentRepository.lockPayment(tx, seeded.paymentId);
        locked();
        await released;
      });
      await isLocked;
      const runs = Promise.all([
        app.jobs.createCapturePayouts({ now: DAY_AFTER }),
        composeFor(db(), world, other.providers).jobs.createCapturePayouts({ now: DAY_AFTER }),
      ]);
      try {
        await vi.waitFor(
          async () => {
            const waiting = await rows<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            );
            expect(waiting[0]?.n).toBe(2);
          },
          { timeout: 10_000 },
        );
      } finally {
        release();
      }
      await holding;
      return runs;
    }

    test('two sweeps at once record one fee and set up one payout', async () => {
      const seeded = await handedOver();
      const runs = await together(
        seeded,
        captureRead(seeded, 10_000n, 320n),
        captureRead(seeded, 10_000n, 320n),
      );
      expect(runs.map((one) => Object.keys(one.outcomes).join()).sort()).toEqual([
        'already_recorded',
        'created',
      ]);
      expect(await feesOf(seeded)).toHaveLength(1);
      expect(await payoutsOf(seeded)).toHaveLength(1);
      expect(await fullItemsOf(seeded)).toHaveLength(1);
    });

    test('a read that failed or differed never undoes what another sweep decided first, and no item is opened twice', async () => {
      for (let round = 0; round < 6; round += 1) {
        const seeded = await handedOver();
        await closeItems(seeded);
        const [, failed] = await together(seeded, captureRead(seeded, 10_000n, 320n), unreadable());
        expect(await payoutsOf(seeded)).toHaveLength(1);
        // the failed read decided first: its item waits for a person; second: it opens none
        const first = failed.outcomes.handed_unreadable === 1;
        expect(failed.outcomes).toEqual(first ? { handed_unreadable: 1 } : { already_recorded: 1 });
        expect(await fullItemsOf(seeded)).toHaveLength(first ? 2 : 1);

        const differs = await handedOver();
        await together(
          differs,
          captureRead(differs, 9_500n, 300n),
          captureRead(differs, 9_500n, 300n),
        );
        expect((await fullItemsOf(differs)).map((item) => item.difference)).toEqual(['0', '-500']);

        // one shows another amount, one the right one: if the difference came first, it stands
        const split = await handedOver();
        await together(split, captureRead(split, 9_500n, 300n), captureRead(split, 10_000n, 320n));
        const shown = (await fullItemsOf(split)).some((item) => item.difference === '-500');
        expect(await payoutsOf(split)).toHaveLength(shown ? 0 : 1);
      }
    });

    describe('G-COM-005-9: a staff member asks to read a capture again whose amount differs', () => {
      /** Fixora charged $100.00; Stripe's record showed $95.00. */
      async function differing(minor = 10_000n, shown = 9_500n): Promise<Seeded> {
        const seeded = await seedCapture(minor);
        fake.scripts.getPaymentStatus.script(captureRead(seeded, shown, 3n));
        expect(await run(SOON)).toMatchObject({ outcomes: { handed_amount_differs: 1 } });
        world.recorded.length = 0;
        return seeded;
      }
      const ask = (seeded: Seeded, userId = STAFF, expectedVersion?: number) =>
        inContext((tx) =>
          app.commands.checkCaptureAgain(tx, {
            actor: person(userId),
            paymentId: seeded.paymentId,
            reason: 'looked at the provider',
            ...(expectedVersion === undefined ? {} : { expectedVersion }),
          }),
        );
      /** The ask, then the read the route runs after its commit. */
      const check = async (seeded: Seeded, userId = STAFF) =>
        app.captureChecks.run((await ask(seeded, userId)).followUp, userId);
      const nothingToCheck = { details: { reason: 'NOTHING_TO_CHECK' } };
      const auditOf = async (seeded: Seeded) =>
        (await readAuditEvents(db(), { actorId: STAFF }))
          .filter((row) => row.resource_id === seeded.paymentId)
          .map((row) => [row.action, (row.after_summary as { result?: unknown } | null)?.result]);

      test('the amounts are equal now: the fee and the payout are recorded once, the items closed under that person, nothing sent', async () => {
        const seeded = await differing();
        const asked = await ask(seeded);
        expect(asked.data.request).toEqual({
          payment_capture_id: seeded.capture.id,
          status: 'WAITING',
        });
        // the ask alone reads and changes nothing
        expect(fake.scripts.getPaymentStatus.callCount).toBe(1);
        expect(await payoutsOf(seeded)).toEqual([]);

        fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
        expect(await app.captureChecks.run(asked.followUp, STAFF)).toBe('created');
        expect(fake.sentInputs('getPaymentStatus').at(-1)).toEqual({
          subject: 'CAPTURE',
          providerReference: seeded.reference,
        });
        expect(await payoutsOf(seeded)).toMatchObject([
          { state: 'NOT_ELIGIBLE', amount_minor: '8680' },
        ]);
        expect(await feesOf(seeded)).toHaveLength(1);
        expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'RESOLVED' }]);
        expect(
          await rows(
            'SELECT resolved_by_user_id FROM commerce.reconciliation_items WHERE payment_id = $1',
            [seeded.paymentId],
          ),
        ).toEqual([{ resolved_by_user_id: STAFF }]);
        expect(await auditOf(seeded)).toEqual([
          ['payment.capture.check-again', undefined],
          ['payment.capture.check-again.result', 'created'],
        ]);
        // the new payout's own audit row names the person who asked, not the job
        const [created] = await payoutsOf(seeded);
        expect(
          (await readAuditEvents(db(), { actorId: STAFF }))
            .filter((row) => row.action === 'payout.create')
            .map((row) => row.resource_id),
        ).toContain(created?.id);
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(fake.scripts.capture.callCount).toBe(0);

        // repeated (a replayed key), or asked again: nothing is read
        expect(await app.captureChecks.run(asked.followUp, STAFF)).toBe('already_settled');
        await expect(ask(seeded)).rejects.toMatchObject(nothingToCheck);
        expect(fake.scripts.getPaymentStatus.callCount).toBe(2);
        expect(await run(LATER)).toMatchObject({ captures: 0 });

        // a check that names another capture than the one that differs reads nothing
        const other = await differing();
        const reads = fake.scripts.getPaymentStatus.callCount;
        expect(
          await app.captureChecks.run(
            { paymentId: other.paymentId, paymentCaptureId: randomUUID() },
            STAFF,
          ),
        ).toBe('already_settled');
        expect(fake.scripts.getPaymentStatus.callCount).toBe(reads);
      });

      test('still another amount: no payout; the same difference opens no second item, a new one does', async () => {
        const seeded = await differing();
        for (const [shown, differences] of [
          [9_500n, ['-500']],
          [9_900n, ['-500', '-100']],
          [10_001n, ['-500', '-100', '1']],
        ] as const) {
          fake.scripts.getPaymentStatus.script(captureRead(seeded, shown, 300n));
          await check(seeded);
          const items = await fullItemsOf(seeded);
          expect(items.map((item) => item.difference).sort()).toEqual([...differences].sort());
          expect(items.every((item) => item.status === 'OPEN')).toBe(true);
          expect(await payoutsOf(seeded)).toEqual([]);
          expect(await feesOf(seeded)).toEqual([]);
          await expect(closeItems(seeded)).rejects.toMatchObject({
            details: { reason: 'AMOUNT_DIFFERS' },
          });
        }
        expect(world.recorded.map((entry) => entry.actor)).toEqual([
          { type: 'user', id: STAFF },
          { type: 'user', id: STAFF },
        ]);
        fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
        expect(await check(seeded)).toBe('created');
        expect((await fullItemsOf(seeded)).every((item) => item.status === 'RESOLVED')).toBe(true);
      });

      test('a read that fails, finds nothing or shows no fee changes nothing, and says so in the audit', async () => {
        const seeded = await differing();
        for (const answer of [
          scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
          unreadable(),
          captureRead(seeded, 10_000n, null),
        ]) {
          fake.scripts.getPaymentStatus.script(answer);
          expect(await check(seeded)).toBe('not_read');
        }
        expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'OPEN', difference: '-500' }]);
        expect(await payoutsOf(seeded)).toEqual([]);
        expect(
          (await readAuditEvents(db(), { actorId: STAFF }))
            .filter(
              (row) =>
                row.resource_id === seeded.paymentId &&
                row.action === 'payment.capture.check-again.result',
            )
            .map((row) => row.after_summary)
            .map((after) => {
              const { result, failure_code } = after as Record<string, unknown>;
              return [result, failure_code];
            })
            .sort((a, b) => String(b[1]).localeCompare(String(a[1]))),
        ).toEqual([
          ['not_read', PROVIDER_UNAVAILABLE.code],
          ['not_read', null],
          ['not_read', null],
        ]);
      });

      test('equal amounts and a fee as large as the share: the old item is closed, one shows the fee, staff can close that one', async () => {
        const seeded = await differing(100n, 95n);
        // the share is 90; the shortfall is the same number as the old difference
        fake.scripts.getPaymentStatus.script(captureRead(seeded, 100n, 95n));
        expect(await check(seeded)).toBe('handed_share_not_above_fee');
        expect(await feesOf(seeded)).toHaveLength(1);
        expect(await payoutsOf(seeded)).toEqual([]);
        expect(
          (await fullItemsOf(seeded)).map((item) => [item.status, item.difference]).sort(),
        ).toEqual([
          ['OPEN', '-5'],
          ['RESOLVED', '-5'],
        ]);
        await expect(ask(seeded)).rejects.toMatchObject(nothingToCheck);
        await closeItems(seeded);
        expect((await fullItemsOf(seeded)).every((item) => item.status === 'RESOLVED')).toBe(true);
      });

      test('refused: nothing differs, the payer, a member of the payee company, a stale version', async () => {
        const waiting = await seedCapture(10_000n);
        await expect(ask(waiting)).rejects.toMatchObject(nothingToCheck);
        // an unreadable fee is read again by the job, not by a person
        fake.scripts.getPaymentStatus.script(unreadable());
        await run(NEXT_DAY);
        await expect(ask(waiting)).rejects.toMatchObject(nothingToCheck);

        const seeded = await differing();
        const payment = await inTx((tx) => paymentRepository.loadPayment(tx, seeded.paymentId));
        const member = randomUUID();
        world.memberships.set(member, [seeded.payeeOrganizationId]);
        for (const userId of [payment?.payerUserId ?? '', member]) {
          await expect(ask(seeded, userId)).rejects.toMatchObject({
            code: 'COMMERCE_ACTOR_NOT_PERMITTED',
          });
        }
        await expect(ask(seeded, STAFF, (payment?.version ?? 0) + 1)).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        });
        expect(await ask(seeded, STAFF, payment?.version)).toMatchObject({ outcome: 'unchanged' });
      });

      test('a later read that showed a new difference stands: an equal read that began before it saves nothing', async () => {
        const seeded = await differing();
        const asked = await ask(seeded);
        const colleague = randomUUID();
        const reads = createScriptedPaymentProvider({ provider });
        reads.scripts.getPaymentStatus.script(
          captureRead(seeded, 10_000n, 320n),
          captureRead(seeded, 9_900n, 320n),
        );
        let nested = false;
        const providers = registerPaymentProviders({
          gateway: {
            ...reads.gateway,
            provider: reads.gateway.provider,
            getPaymentStatus: async (...call) => {
              const answer = await reads.gateway.getPaymentStatus(...call);
              if (!nested) {
                // the first read has its answer; a colleague reads later and saves first
                nested = true;
                expect(await racing.captureChecks.run(asked.followUp, colleague)).toBe(
                  'handed_amount_differs',
                );
              }
              return answer;
            },
          },
          payouts: reads.payouts,
        });
        const racing = composeFor(db(), world, providers);
        expect(await racing.captureChecks.run(asked.followUp, STAFF)).toBe('already_with_person');
        expect(await payoutsOf(seeded)).toEqual([]);
        expect(await feesOf(seeded)).toEqual([]);
        const items = await fullItemsOf(seeded);
        expect(items.map((item) => [item.status, item.difference]).sort()).toEqual([
          ['OPEN', '-100'],
          ['OPEN', '-500'],
        ]);
        expect(await auditOf(seeded)).toContainEqual([
          'payment.capture.check-again.result',
          'already_with_person',
        ]);

        // asked again, the read begins after both: equal amounts settle it
        fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
        expect(await check(seeded)).toBe('created');
        expect((await fullItemsOf(seeded)).every((item) => item.status === 'RESOLVED')).toBe(true);
      });

      test('two people at once: one fee and one payout, whichever read decides first', async () => {
        for (let round = 0; round < 6; round += 1) {
          const seeded = await differing();
          const other = randomUUID();
          fake.scripts.getPaymentStatus.script(
            captureRead(seeded, 10_000n, 320n),
            captureRead(seeded, round % 2 === 0 ? 10_000n : 9_500n, 320n),
          );
          await Promise.all([check(seeded), check(seeded, other)]);
          expect(await feesOf(seeded)).toHaveLength(1);
          expect(await payoutsOf(seeded)).toHaveLength(1);
          expect(await fullItemsOf(seeded)).toMatchObject([{ status: 'RESOLVED' }]);
          fake.scripts.getPaymentStatus.reset();
        }
      });
    });

    test('captures that stay unreadable do not hold up another one; captures without an item come first', async () => {
      const seeded = [];
      for (let n = 0; n < 3; n += 1) seeded.push(await seedCapture(10_000n));
      fake.scripts.getPaymentStatus.script(unreadable(), unreadable(), unreadable());
      await app.jobs.createCapturePayouts({ now: NEXT_DAY });
      const fresh = await seedCapture(10_000n);
      const readNow = () =>
        fake
          .sentInputs('getPaymentStatus')
          .map((input) => (input as { providerReference: string }).providerReference);
      const from = readNow().length;
      fake.scripts.getPaymentStatus.script(...Array.from({ length: 9 }, () => unreadable()));
      // one capture of each pass a run
      for (let n = 0; n < 4; n += 1)
        await app.jobs.createCapturePayouts({ now: SOON, captureBatch: 1 });
      const read = readNow().slice(from);
      expect(read.filter((_, at) => at % 2 === 0)).toEqual(
        Array.from({ length: 4 }, () => fresh.reference),
      );
      const again = read.filter((_, at) => at % 2 === 1);
      expect([...again.slice(0, 3)].sort()).toEqual(seeded.map((one) => one.reference).sort());
      // the walk starts over
      const [first] = again;
      if (again.length === 4) expect(again[3]).toBe(first);

      // the signal stops the second pass too, and the next run goes on after the last one read
      const before = readNow().length;
      fake.scripts.getPaymentStatus.script(...Array.from({ length: 6 }, () => unreadable()));
      for (let n = 0; n < 3; n += 1) {
        let asked = 0;
        // at the start, before the new capture, before the first of the others; then it stops
        expect(
          await app.jobs.createCapturePayouts({ now: SOON, shouldStop: () => (asked += 1) > 3 }),
        ).toMatchObject({ captures: 2 });
      }
      const stopped = readNow()
        .slice(before)
        .filter((_, at) => at % 2 === 1);
      expect(new Set(stopped).size).toBe(3);
    });

    test('a dispute, a refund or an open claim in between: the payout is set up and is not eligible', async () => {
      for (const what of ['DISPUTE_RECORDED', 'REFUND_RECORDED', 'CLAIM_OPEN'] as const) {
        const seeded = await handedOver();
        await inTx(async (tx) => {
          const payment = await paymentRepository.loadPayment(tx, seeded.paymentId);
          if (payment === undefined) throw new Error('no payment');
          if (what === 'CLAIM_OPEN') world.claims.set(payment.workOrderId, 'OPEN');
          else if (what === 'REFUND_RECORDED') {
            await paymentRepository.requestRefund(tx, payment.id, payment.version, {
              amount: usd(500n),
              requestedAt: NEXT_DAY,
            });
          } else {
            await paymentRepository.openDispute(tx, payment.id, payment.version, {
              amount: usd(10_000n),
              providerReference: `dp_${randomUUID().slice(0, 8)}`,
              openedAt: NEXT_DAY,
            });
          }
        });
        fake.scripts.getPaymentStatus.script(captureRead(seeded, 10_000n, 320n));
        expect(await run()).toMatchObject({ outcomes: { created: 1 } });
        const [payout] = await payoutsOf(seeded);
        expect(payout).toMatchObject({ state: 'NOT_ELIGIBLE', amount_minor: '8680' });
        const evaluated = await inContext((tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: person(STAFF),
            payoutId: payout?.id,
            expectedVersion: 1,
          }),
        );
        expect(evaluated.data.payout.state).toBe('NOT_ELIGIBLE');
        expect(evaluated.data.eligibility?.reasons).toContain(what);
      }
    });
  });
});
