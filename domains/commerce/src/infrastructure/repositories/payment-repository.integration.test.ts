import { MAX_AMOUNT_MINOR, basisPoints, money, splitFee } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  NEEDLE_REFERENCE,
  appRejection,
  at,
  constraintOf,
  createCapturedPayment,
  createPayment,
  later,
  newId,
  refusal,
  rejection,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { paymentRepository as repo } from './payment-repository.js';

/**
 * AC-2 and AC-3 of FIX-COM-001 against a real PostgreSQL: the Payment aggregate (decisions D-2, D-5,
 * D-7 to D-10, D-12) and the money rules of ADR-0018 the database enforces (M-4 to M-6, M-8, M-12).
 */
const sink = createMemorySink();
const FEE_POLICY = { policyName: 'commerce.platform-fee', policyVersion: 1 } as const;

describe('FIX-COM-001: the Payment repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll }, sink);
  const raw = (sql: string, params: unknown[] = []) =>
    inTx((tx) => tx.query(sql, params as never[]));

  describe('the root (D-5)', () => {
    test('a payment is created in CREATED, read back exactly, and saved by compare-and-set', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      expect(payment).toMatchObject({ state: 'CREATED', version: 1, currency: 'USD' });
      expect(await inTx((tx) => repo.loadPayment(tx, payment.id))).toEqual(payment);
      const saved = await inTx((tx) =>
        repo.savePayment(
          tx,
          testChange({
            from: 'CREATED',
            id: payment.id,
            version: 1,
            state: 'AUTHORIZATION_PENDING',
            providerPaymentReference: 'pi_1',
          }),
        ),
      );
      expect(saved).toMatchObject({
        state: 'AUTHORIZATION_PENDING',
        version: 2,
        providerPaymentReference: 'pi_1',
      });
      expect(saved.stateChangedAt.getTime()).toBeGreaterThanOrEqual(
        payment.stateChangedAt.getTime(),
      );
      const stale = await appRejection(
        inTx((tx) =>
          repo.savePayment(
            tx,
            testChange({
              from: 'AUTHORIZATION_PENDING',
              id: payment.id,
              version: 1,
              state: 'AUTHORIZED',
            }),
          ),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect((await inTx((tx) => repo.loadPayment(tx, payment.id)))?.state).toBe(
        'AUTHORIZATION_PENDING',
      );
      expect(await inTx((tx) => repo.listPaymentsForWorkOrder(tx, payment.workOrderId))).toEqual([
        saved,
      ]);
    });

    test('an unknown payment is COMMERCE_PAYMENT_NOT_FOUND; a state outside section 5 is a TypeError', async () => {
      const missing = await appRejection(
        inTx((tx) =>
          repo.savePayment(
            tx,
            testChange({ from: 'CREATED', id: newId(), version: 1, state: 'CAPTURED' }),
          ),
        ),
      );
      expect(missing.code).toBe('COMMERCE_PAYMENT_NOT_FOUND');
      const payment = await inTx((tx) => createPayment(tx));
      await expect(
        inTx((tx) =>
          repo.savePayment(
            tx,
            testChange({ from: 'CREATED', id: payment.id, version: 1, state: 'SETTLED' as never }),
          ),
        ),
      ).rejects.toThrow(TypeError);
    });

    test('the provider reference is written once and unique per provider', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      await inTx((tx) =>
        repo.savePayment(
          tx,
          testChange({
            from: 'CREATED',
            id: payment.id,
            version: 1,
            state: 'CREATED',
            providerPaymentReference: 'pi_once',
          }),
        ),
      );
      expect(
        await refusal(
          inTx((tx) =>
            repo.savePayment(
              tx,
              testChange({
                from: 'CREATED',
                id: payment.id,
                version: 2,
                state: 'CREATED',
                providerPaymentReference: 'pi_other',
              }),
            ),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'payments_provider_reference_fixed',
      });
      const other = await inTx((tx) => createPayment(tx));
      expect(
        await refusal(
          inTx((tx) =>
            repo.savePayment(
              tx,
              testChange({
                from: 'CREATED',
                id: other.id,
                version: 1,
                state: 'CREATED',
                providerPaymentReference: 'pi_once',
              }),
            ),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'payments_provider_reference_key' });
    });

    test('who pays whom for which job, the provider and the currency are fixed; DELETE and TRUNCATE are refused', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      for (const column of ['work_order_id', 'payer_user_id', 'payee_organization_id']) {
        expect(
          constraintOf(
            await rejection(
              raw(`UPDATE commerce.payments SET ${column} = $2 WHERE id = $1`, [
                payment.id,
                newId(),
              ]),
            ),
          ),
          column,
        ).toBe('payments_identity_fixed');
      }
      expect(
        constraintOf(
          await rejection(
            raw("UPDATE commerce.payments SET provider = 'other' WHERE id = $1", [payment.id]),
          ),
        ),
      ).toBe('payments_identity_fixed');
      expect(
        constraintOf(
          await rejection(raw('DELETE FROM commerce.payments WHERE id = $1', [payment.id])),
        ),
      ).toBe('payments_no_delete');
      expect(constraintOf(await rejection(raw('TRUNCATE commerce.payments CASCADE')))).toBe(
        'payments_no_delete',
      );
    });

    test('M-5: a lowercase or unsupported currency is refused by the database', async () => {
      for (const [currency, constraint] of [
        ['usd', 'payments_currency_check'],
        ['EUR', 'payments_currency_supported'],
      ] as const) {
        expect(
          await refusal(
            inTx((tx) =>
              repo.createPayment(tx, {
                workOrderId: newId(),
                payerUserId: newId(),
                payeeOrganizationId: newId(),
                provider: 'test-provider',
                currency,
              }),
            ),
          ),
          currency,
        ).toEqual({ code: 'COMMERCE_WRITE_REJECTED', constraint });
      }
    });
  });

  describe('authorizations (D-7; OD-W6-03: the hold rises by a new row)', () => {
    test('numbered 1, 2 under the payment version; each bumps it; the total held is kept per row', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const scope = newId();
      const first = await inTx((tx) =>
        repo.appendAuthorization(tx, payment.id, 1, {
          scopeVersionId: scope,
          amount: usd(10_000n),
          providerReference: 'auth_1',
          authorizedAt: at,
        }),
      );
      expect(first.rootVersion).toBe(2);
      expect(first.authorization).toMatchObject({ sequenceNumber: 1, amount: usd(10_000n) });
      const second = await inTx((tx) =>
        repo.appendAuthorization(tx, payment.id, 2, {
          scopeVersionId: newId(),
          amount: usd(12_550n),
          authorizedAt: later(5),
        }),
      );
      expect(second).toMatchObject({ rootVersion: 3, authorization: { sequenceNumber: 2 } });
      expect(
        (await inTx((tx) => repo.listAuthorizations(tx, payment.id))).map((a) => a.amount),
      ).toEqual([usd(10_000n), usd(12_550n)]);
    });

    test('a stale version is VERSION_CONFLICT and writes nothing; two racing writers at one version, exactly one wins', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const stale = await appRejection(
        inTx((tx) =>
          repo.appendAuthorization(tx, payment.id, 7, {
            scopeVersionId: newId(),
            amount: usd(1n),
            authorizedAt: at,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.listAuthorizations(tx, payment.id))).toEqual([]);
      const outcomes = await Promise.allSettled(
        [1n, 2n].map((minor) =>
          db().transaction((tx) =>
            repo.appendAuthorization(tx, payment.id, 1, {
              scopeVersionId: newId(),
              amount: usd(minor),
              authorizedAt: at,
            }),
          ),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(await inTx((tx) => repo.listAuthorizations(tx, payment.id))).toHaveLength(1);
      const unknown = await appRejection(
        inTx((tx) =>
          repo.appendAuthorization(tx, newId(), 1, {
            scopeVersionId: newId(),
            amount: usd(1n),
            authorizedAt: at,
          }),
        ),
      );
      expect(unknown.code).toBe('COMMERCE_PAYMENT_NOT_FOUND');
    });

    test('the sequence number is unique per payment, and an authorization is append only', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const { authorization } = await inTx((tx) =>
        repo.appendAuthorization(tx, payment.id, 1, {
          scopeVersionId: newId(),
          amount: usd(5n),
          authorizedAt: at,
        }),
      );
      expect(
        await refusal(
          raw(
            `INSERT INTO commerce.payment_authorizations
               (payment_id, currency, sequence_number, scope_version_id, amount_minor, authorized_at)
             VALUES ($1, 'USD', 1, $2, 5, $3)`,
            [payment.id, newId(), at],
          ),
        ),
      ).toMatchObject({ constraint: 'payment_authorizations_sequence_key' });
      for (const sql of [
        'UPDATE commerce.payment_authorizations SET amount_minor = 6 WHERE id = $1',
        'DELETE FROM commerce.payment_authorizations WHERE id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [authorization.id]))), sql).toBe(
          'payment_authorizations_append_only',
        );
      }
      expect(
        constraintOf(await rejection(raw('TRUNCATE commerce.payment_authorizations CASCADE'))),
      ).toBe('payment_authorizations_append_only');
    });

    test('a zero or negative amount is the caller TypeError before any statement', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      for (const amount of [usd(0n), usd(-1n), { amountMinor: 5n, currency: 'USD' }]) {
        await expect(
          inTx((tx) =>
            repo.appendAuthorization(tx, payment.id, 1, {
              scopeVersionId: newId(),
              amount: amount as never,
              authorizedAt: at,
            }),
          ),
        ).rejects.toThrow(TypeError);
      }
      expect((await inTx((tx) => repo.loadPayment(tx, payment.id)))?.version).toBe(1);
    });
  });

  describe('captures and the M-4 to M-6 amount rules', () => {
    test('M-8: the largest representable amount round-trips exactly', async () => {
      const { capture } = await inTx((tx) => createCapturedPayment(tx, usd(MAX_AMOUNT_MINOR)));
      expect(capture.amount).toEqual(usd(MAX_AMOUNT_MINOR));
      expect(capture.amount.amountMinor).toBe(9_007_199_254_740_991n);
      const [read] = await inTx((tx) => repo.listCaptures(tx, capture.paymentId));
      expect(read?.amount).toEqual(usd(MAX_AMOUNT_MINOR));
    });

    test('M-6: zero, a negative and a value beyond the bound are refused by the database', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      for (const minor of ['0', '-1', '9007199254740992']) {
        expect(
          await refusal(
            raw(
              `INSERT INTO commerce.payment_captures (payment_id, currency, amount_minor, captured_at)
               VALUES ($1, 'USD', $2::bigint, $3)`,
              [payment.id, minor, at],
            ),
          ),
          minor,
        ).toMatchObject({ constraint: 'payment_captures_amount_minor_check' });
      }
    });

    test('M-5: a child whose currency differs from its payment is refused by the composite key', async () => {
      // A second currency cannot exist yet (both supported CHECKs refuse it), so the probe lifts the
      // two CHECKs inside one transaction that is always rolled back.
      const probe = await rejection(
        db().transaction(async (tx) => {
          await tx.query(
            'ALTER TABLE commerce.payments DROP CONSTRAINT payments_currency_supported',
          );
          const id = newId();
          await tx.query(
            `INSERT INTO commerce.payments (id, work_order_id, payer_user_id, payee_organization_id, provider, currency)
             VALUES ($1, $2, $3, $4, 'test-provider', 'EUR')`,
            [id, newId(), newId(), newId()],
          );
          await tx.query(
            `INSERT INTO commerce.payment_captures (payment_id, currency, amount_minor, captured_at)
             VALUES ($1, 'USD', 100, $2)`,
            [id, at],
          );
        }),
      );
      expect(constraintOf(probe)).toBe('payment_captures_payment_fkey');
      // the rollback restored the CHECK
      expect(
        await refusal(
          inTx((tx) =>
            repo.createPayment(tx, {
              workOrderId: newId(),
              payerUserId: newId(),
              payeeOrganizationId: newId(),
              provider: 'test-provider',
              currency: 'EUR',
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'payments_currency_supported' });
    });

    test('a capture is append only and taken under the payment version', async () => {
      const { payment, capture } = await inTx((tx) => createCapturedPayment(tx));
      expect(payment.version).toBe(3);
      expect(
        constraintOf(
          await rejection(
            raw('UPDATE commerce.payment_captures SET amount_minor = 1 WHERE id = $1', [
              capture.id,
            ]),
          ),
        ),
      ).toBe('payment_captures_append_only');
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.recordCapture(tx, payment.id, 1, { amount: usd(1n), capturedAt: at }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
    });
  });

  describe('the fee split (D-9; ADR-0018 M-12: from the approved price of a named scope version)', () => {
    type Captured = Awaited<ReturnType<typeof createCapturedPayment>>;
    const split = (
      { payment, authorization, capture }: Captured,
      bps: number,
      overrides: Record<string, unknown> = {},
      version = payment.version,
    ) =>
      inTx((tx) =>
        repo.recordFeeSplit(tx, payment.id, version, {
          paymentCaptureId: capture.id,
          paymentAuthorizationId: authorization.id,
          scopeVersionId: authorization.scopeVersionId,
          basis: authorization.amount,
          rate: basisPoints(bps),
          ...FEE_POLICY,
          computedAt: later(1),
          ...overrides,
        }),
      );

    test('12.5 percent of $125.50: fee $15.68 rounded down, the contractor company receives $109.82, recorded with the scope version and the policy version', async () => {
      const captured = await inTx((tx) => createCapturedPayment(tx, usd(12_550n)));
      const { payment, authorization } = captured;
      const { split: recorded, rootVersion } = await split(captured, 1250);
      expect(rootVersion).toBe(payment.version + 1);
      expect(recorded.platformFee).toMatchObject({
        basis: usd(12_550n),
        paymentAuthorizationId: authorization.id,
        scopeVersionId: authorization.scopeVersionId,
        rate: { bps: 1250n },
        amount: usd(1568n),
        policyName: 'commerce.platform-fee',
        policyVersion: 1,
      });
      expect(recorded.payeeAmount).toMatchObject({
        basis: usd(12_550n),
        platformFee: usd(1568n),
        amount: usd(10_982n),
        payeeOrganizationId: payment.payeeOrganizationId,
        platformFeeId: recorded.platformFee.id,
      });
      expect(await inTx((tx) => repo.listFeeSplits(tx, payment.id))).toEqual([recorded]);
    });

    test('random approved prices and rates: the stored parts always sum to the price and the fee never exceeds the rate', async () => {
      let seed = 41;
      const next = () => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed;
      };
      for (let i = 0; i < 40; i += 1) {
        const basis = BigInt(1 + (next() % 10_000_000));
        const bps = next() % 10_001;
        const captured = await inTx((tx) => createCapturedPayment(tx, usd(basis)));
        const { split: recorded } = await split(captured, bps);
        const fee = recorded.platformFee.amount.amountMinor;
        expect(fee + recorded.payeeAmount.amount.amountMinor).toBe(basis);
        expect(fee * 10_000n <= basis * BigInt(bps)).toBe(true);
        expect(recorded.platformFee.amount).toEqual(
          splitFee(usd(basis), basisPoints(bps)).platformFee,
        );
      }
    });

    test('one split per capture: a second is COMMERCE_WRITE_CONFLICT and writes nothing', async () => {
      const captured = await inTx((tx) => createCapturedPayment(tx));
      await split(captured, 1000);
      expect(await refusal(split(captured, 1000, {}, captured.payment.version + 1))).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'platform_fees_capture_key',
      });
      expect(await inTx((tx) => repo.listFeeSplits(tx, captured.payment.id))).toHaveLength(1);
    });

    test('M-12: the basis is held to the approved price the authorization of the named scope version holds', async () => {
      const captured = await inTx((tx) => createCapturedPayment(tx, usd(12_550n)));
      // another price than the one held for that scope version
      expect(await refusal(split(captured, 1000, { basis: usd(12_549n) }))).toEqual({
        code: 'COMMERCE_WRITE_REJECTED',
        constraint: 'platform_fees_approved_price_fkey',
      });
      // the right price under another scope version
      expect(await refusal(split(captured, 1000, { scopeVersionId: newId() }))).toEqual({
        code: 'COMMERCE_WRITE_REJECTED',
        constraint: 'platform_fees_approved_price_fkey',
      });
    });

    test('the interim rule (OD-COM-001-01): a fee is taken only on a capture of exactly the approved price, of the same payment', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const held = await inTx((tx) =>
        repo.appendAuthorization(tx, payment.id, payment.version, {
          scopeVersionId: newId(),
          amount: usd(12_550n),
          authorizedAt: at,
        }),
      );
      const short = await inTx((tx) =>
        repo.recordCapture(tx, payment.id, held.rootVersion, {
          amount: usd(12_000n),
          capturedAt: at,
        }),
      );
      expect(
        await refusal(
          split(
            {
              payment: { ...payment, version: short.rootVersion },
              authorization: held.authorization,
              capture: short.capture,
            },
            1000,
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_REJECTED', constraint: 'platform_fees_capture_fkey' });
      const other = await inTx((tx) => createCapturedPayment(tx, usd(12_550n)));
      const mine = await inTx((tx) => createCapturedPayment(tx, usd(12_550n)));
      expect(await refusal(split({ ...mine, capture: other.capture }, 1000))).toMatchObject({
        code: 'COMMERCE_WRITE_REJECTED',
      });
    });

    test('the database refuses a fee that is not rounded down and a share that is not exactly the rest', async () => {
      const { payment, authorization, capture } = await inTx((tx) =>
        createCapturedPayment(tx, usd(12_550n)),
      );
      const feeId = newId();
      const fee = (amount: bigint) =>
        raw(
          `INSERT INTO commerce.platform_fees (id, payment_id, currency, payment_capture_id,
             payment_authorization_id, scope_version_id, basis_minor, rate_bps, amount_minor,
             policy_name, policy_version, computed_at)
           VALUES ($1, $2, 'USD', $3, $4, $5, 12550, 1250, $6, 'commerce.platform-fee', 1, $7)`,
          [
            feeId,
            payment.id,
            capture.id,
            authorization.id,
            authorization.scopeVersionId,
            amount,
            at,
          ],
        );
      // 12.5 percent of 12550 is 1568.75: 1569 is a rounded-up fee
      expect(await refusal(fee(1569n))).toMatchObject({
        constraint: 'platform_fees_round_down_check',
      });
      await fee(1568n);
      const payee = (feeMinor: bigint, share: bigint) =>
        raw(
          `INSERT INTO commerce.payee_amounts (payment_id, currency, payee_organization_id,
             payment_capture_id, platform_fee_id, basis_minor, platform_fee_minor, amount_minor)
           VALUES ($1, 'USD', $2, $3, $4, 12550, $5, $6)`,
          [payment.id, payment.payeeOrganizationId, capture.id, feeId, feeMinor, share],
        );
      expect(await refusal(payee(1568n, 10_983n))).toMatchObject({
        constraint: 'payee_amounts_rest_check',
      });
      expect(await refusal(payee(1567n, 10_983n))).toMatchObject({
        constraint: 'payee_amounts_fee_fkey',
      });
      // the payee is the payment's contractor company (FD-11)
      expect(
        await refusal(
          raw(
            `INSERT INTO commerce.payee_amounts (payment_id, currency, payee_organization_id,
               payment_capture_id, platform_fee_id, basis_minor, platform_fee_minor, amount_minor)
             VALUES ($1, 'USD', $2, $3, $4, 12550, 1568, 10982)`,
            [payment.id, newId(), capture.id, feeId],
          ),
        ),
      ).toMatchObject({ constraint: 'payee_amounts_payment_fkey' });
      await payee(1568n, 10_982n);
      for (const table of ['platform_fees', 'payee_amounts']) {
        expect(
          constraintOf(
            await rejection(
              raw(
                `UPDATE commerce.${table} SET amount_minor = amount_minor WHERE payment_id = $1`,
                [payment.id],
              ),
            ),
          ),
          table,
        ).toBe(`${table}_append_only`);
      }
    });

    test('a rate above 10,000 basis points, a missing policy or a missing scope version is refused before any statement (OD-W6-05: no policy, no fee)', async () => {
      const captured = await inTx((tx) => createCapturedPayment(tx));
      for (const input of [
        { rate: { bps: 10_001n } },
        { rate: 1250 },
        { policyName: '' },
        { policyVersion: 0 },
        { scopeVersionId: undefined },
        { paymentAuthorizationId: 'x' },
      ]) {
        await expect(split(captured, 1250, input)).rejects.toThrow(TypeError);
      }
      expect(await inTx((tx) => repo.listFeeSplits(tx, captured.payment.id))).toEqual([]);
    });
  });

  describe('processing fees (founder round 18: the contractor absorbs the card processing fee; D-29)', () => {
    test('one per capture, under the payment version, zero allowed, append only', async () => {
      const { payment, capture } = await inTx((tx) => createCapturedPayment(tx));
      const { processingFee, rootVersion } = await inTx((tx) =>
        repo.recordProcessingFee(tx, payment.id, payment.version, {
          paymentCaptureId: capture.id,
          amount: usd(394n),
          providerReference: 'txn_1',
          recordedAt: later(2),
        }),
      );
      expect(rootVersion).toBe(payment.version + 1);
      expect(processingFee).toMatchObject({ amount: usd(394n), paymentCaptureId: capture.id });
      expect(
        await refusal(
          inTx((tx) =>
            repo.recordProcessingFee(tx, payment.id, rootVersion, {
              paymentCaptureId: capture.id,
              amount: usd(0n),
              recordedAt: later(3),
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'processing_fees_capture_key' });
      expect(await inTx((tx) => repo.listProcessingFees(tx, payment.id))).toEqual([processingFee]);
      for (const sql of [
        'UPDATE commerce.processing_fees SET amount_minor = 0 WHERE id = $1',
        'DELETE FROM commerce.processing_fees WHERE id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [processingFee.id]))), sql).toBe(
          'processing_fees_append_only',
        );
      }
    });

    test('a negative fee is refused at the edge and by the database; a capture of another payment is refused; a stale version writes nothing', async () => {
      const { payment, capture } = await inTx((tx) => createCapturedPayment(tx));
      await expect(
        inTx((tx) =>
          repo.recordProcessingFee(tx, payment.id, payment.version, {
            paymentCaptureId: capture.id,
            amount: usd(-1n),
            recordedAt: at,
          }),
        ),
      ).rejects.toThrow(TypeError);
      expect(
        await refusal(
          raw(
            `INSERT INTO commerce.processing_fees (payment_id, currency, payment_capture_id, amount_minor, recorded_at)
             VALUES ($1, 'USD', $2, -1, $3)`,
            [payment.id, capture.id, at],
          ),
        ),
      ).toMatchObject({ constraint: 'processing_fees_amount_minor_check' });
      const other = await inTx((tx) => createPayment(tx));
      expect(
        await refusal(
          inTx((tx) =>
            repo.recordProcessingFee(tx, other.id, other.version, {
              paymentCaptureId: capture.id,
              amount: usd(1n),
              recordedAt: at,
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_REJECTED', constraint: 'processing_fees_capture_fkey' });
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.recordProcessingFee(tx, payment.id, payment.version - 1, {
                paymentCaptureId: capture.id,
                amount: usd(1n),
                recordedAt: at,
              }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.listProcessingFees(tx, payment.id))).toEqual([]);
    });
  });

  describe('refunds (D-10)', () => {
    test('requested, then completed once, each under the payment version; the request stays fixed', async () => {
      const { payment } = await inTx((tx) => createCapturedPayment(tx));
      const { refund, rootVersion } = await inTx((tx) =>
        repo.requestRefund(tx, payment.id, payment.version, { amount: usd(500n), requestedAt: at }),
      );
      expect(refund).toMatchObject({ status: 'REQUESTED', amount: usd(500n), completedAt: null });
      const done = await inTx((tx) =>
        repo.completeRefund(tx, payment.id, rootVersion, {
          refundId: refund.id,
          completedAt: later(10),
          providerReference: 're_1',
        }),
      );
      expect(done.refund).toMatchObject({ status: 'COMPLETED', providerReference: 're_1' });
      expect(
        await refusal(
          inTx((tx) =>
            repo.completeRefund(tx, payment.id, done.rootVersion, {
              refundId: refund.id,
              completedAt: later(20),
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'refunds_completed_fixed' });
      expect(
        constraintOf(
          await rejection(
            raw('UPDATE commerce.refunds SET amount_minor = 1 WHERE id = $1', [refund.id]),
          ),
        ),
      ).toBe('refunds_identity_fixed');
      expect(
        constraintOf(
          await rejection(raw('DELETE FROM commerce.refunds WHERE id = $1', [refund.id])),
        ),
      ).toBe('refunds_no_delete');
      expect(await inTx((tx) => repo.listRefunds(tx, payment.id))).toEqual([done.refund]);
    });

    test('a completion with an earlier time than the request is kept, and the numbers say what came first; a refund of another payment is COMMERCE_REFUND_NOT_FOUND', async () => {
      const { payment } = await inTx((tx) => createCapturedPayment(tx));
      const { refund, rootVersion } = await inTx((tx) =>
        repo.requestRefund(tx, payment.id, payment.version, { amount: usd(1n), requestedAt: at }),
      );
      const done = await inTx((tx) =>
        repo.completeRefund(tx, payment.id, rootVersion, {
          refundId: refund.id,
          completedAt: later(-1),
        }),
      );
      expect(done.refund.completedAt).toEqual(later(-1));
      const [row] = await inTx((tx) => repo.listRefunds(tx, payment.id));
      expect(row?.requestedOrder).toBeGreaterThan(0);
      expect(row?.endedOrder).toBeGreaterThan(row?.requestedOrder ?? Infinity);
      const other = await inTx((tx) => createPayment(tx));
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.completeRefund(tx, other.id, other.version, {
                refundId: refund.id,
                completedAt: later(1),
              }),
            ),
          )
        ).code,
      ).toBe('COMMERCE_REFUND_NOT_FOUND');
    });

    test('a stale refund request is VERSION_CONFLICT and writes nothing', async () => {
      const { payment } = await inTx((tx) => createCapturedPayment(tx));
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.requestRefund(tx, payment.id, payment.version - 1, {
                amount: usd(1n),
                requestedAt: at,
              }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.listRefunds(tx, payment.id))).toEqual([]);
    });
  });

  describe('disputes (D-10)', () => {
    test('opened once per provider dispute, resolved once, never deleted', async () => {
      const { payment } = await inTx((tx) => createCapturedPayment(tx));
      const opened = await inTx((tx) =>
        repo.openDispute(tx, payment.id, payment.version, {
          amount: usd(12_550n),
          providerReference: 'dp_1',
          openedAt: at,
        }),
      );
      expect(opened.dispute).toMatchObject({ status: 'OPENED', resolvedAt: null });
      expect(
        await refusal(
          inTx((tx) =>
            repo.openDispute(tx, payment.id, opened.rootVersion, {
              amount: usd(1n),
              providerReference: 'dp_1',
              openedAt: at,
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'disputes_provider_reference_key' });
      expect(opened.dispute.provider).toBe(payment.provider);
      // one record per provider dispute object (review m5): the same reference on another payment of
      // the same provider is the same dispute
      const second = await inTx((tx) => createCapturedPayment(tx));
      expect(
        await refusal(
          inTx((tx) =>
            repo.openDispute(tx, second.payment.id, second.payment.version, {
              amount: usd(1n),
              providerReference: 'dp_1',
              openedAt: at,
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'disputes_provider_reference_key' });
      // the provider is held to the payment's
      expect(
        await refusal(
          raw(
            `INSERT INTO commerce.disputes (payment_id, currency, amount_minor, provider, provider_reference, opened_at)
             VALUES ($1, 'USD', 1, 'other-provider', 'dp_2', $2)`,
            [second.payment.id, at],
          ),
        ),
      ).toMatchObject({ constraint: 'disputes_payment_provider_fkey' });
      const resolved = await inTx((tx) =>
        repo.resolveDispute(tx, payment.id, opened.rootVersion, {
          disputeId: opened.dispute.id,
          resolvedAt: later(60),
        }),
      );
      expect(resolved.dispute.status).toBe('RESOLVED');
      expect(
        await refusal(
          inTx((tx) =>
            repo.resolveDispute(tx, payment.id, resolved.rootVersion, {
              disputeId: opened.dispute.id,
              resolvedAt: later(61),
            }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'disputes_resolved_fixed' });
      expect(
        constraintOf(
          await rejection(
            raw('UPDATE commerce.disputes SET amount_minor = 2 WHERE id = $1', [opened.dispute.id]),
          ),
        ),
      ).toBe('disputes_identity_fixed');
      expect(
        constraintOf(
          await rejection(raw('DELETE FROM commerce.disputes WHERE id = $1', [opened.dispute.id])),
        ),
      ).toBe('disputes_no_delete');
      const missing = await appRejection(
        inTx((tx) =>
          repo.resolveDispute(tx, payment.id, resolved.rootVersion, {
            disputeId: newId(),
            resolvedAt: later(1),
          }),
        ),
      );
      expect(missing.code).toBe('COMMERCE_DISPUTE_NOT_FOUND');
      expect(await inTx((tx) => repo.listDisputes(tx, payment.id))).toEqual([resolved.dispute]);
    });
  });

  describe('observability (D-20)', () => {
    test('neither a stored nor a refused row puts a provider reference into a log record', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      await inTx((tx) =>
        repo.appendAuthorization(tx, payment.id, 1, {
          scopeVersionId: newId(),
          amount: usd(1n),
          providerReference: NEEDLE_REFERENCE,
          authorizedAt: at,
        }),
      );
      // PostgreSQL quotes the failing row in the detail of a CHECK violation
      await rejection(
        raw(
          `INSERT INTO commerce.payment_captures (payment_id, currency, amount_minor, provider_reference, captured_at)
           VALUES ($1, 'USD', 0, $2, $3)`,
          [payment.id, `${NEEDLE_REFERENCE}_refused`, at],
        ),
      );
      const logged = JSON.stringify(sink.records);
      expect(sink.records.length).toBeGreaterThan(0);
      expect(logged).not.toContain(NEEDLE_REFERENCE);
    });
  });

  test('the money of every read is a @fixora/money value (M-8)', async () => {
    const { capture } = await inTx((tx) => createCapturedPayment(tx, money(7n, 'USD')));
    const [read] = await inTx((tx) => repo.listCaptures(tx, capture.paymentId));
    expect(typeof read?.amount.amountMinor).toBe('bigint');
  });
});
