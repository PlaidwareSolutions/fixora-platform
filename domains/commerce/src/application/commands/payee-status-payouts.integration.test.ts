import { randomUUID } from 'node:crypto';

import { basisPoints } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PayeeStatus,
  callPaymentProvider,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication, PayoutCommandResult } from '../../contracts/application.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { payoutRepository } from '../../infrastructure/repositories/payout-repository.js';
import {
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type World,
  composeFor,
  newWorld,
  person,
  seedPayeeReference,
  usd,
} from './application.test-support.js';
import { PAYEE_QUESTION_WAIT_MS } from './payee-status.js';

/**
 * G-COM-002-7 for payouts, on a real PostgreSQL with the scripted provider: the last answer before the
 * money leaves is the provider's own, asked for at that moment; staff and the regular check go by a recent
 * one. Payments: `payee-status.integration.test.ts`. The rule version below is a test value.
 */
const RULE_POLICY = 'commerce.payout-release';
const AT = new Date('2026-12-28T09:59:58.000Z');
type Status = PayeeStatus;
const NOT_ACTIVE: readonly Status[] = ['PENDING', 'RESTRICTED', 'AUTOMATIC_PAYOUTS'];

interface Seeded {
  readonly payoutId: string;
  readonly payeeOrganizationId: string;
}

describe('G-COM-002-7: a company is paid out only while the provider says it is active', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    world.policies.set(RULE_POLICY, {
      version: 1,
      values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
    });
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const says = (...statuses: readonly Status[]) => {
    fake.scripts.getPayeeStatus.script(
      ...statuses.map((status) => succeed({ status, occurredAt: AT })),
    );
  };
  const silent = () => {
    fake.scripts.getPayeeStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayeeStatus'));
  };
  /** From now on a question about a company is never answered. */
  const hangs = () => {
    app = composeFor(
      db(),
      world,
      registerPaymentProviders({
        gateway: fake.providers.gateway,
        payouts: { ...fake.providers.payouts, getPayeeStatus: () => new Promise(() => undefined) },
      }),
    );
  };
  const asked = () => fake.scripts.getPayeeStatus.callCount;
  const account = (payeeOrganizationId: string, status: Status | null) =>
    inTx((tx) => seedPayeeReference(tx, { payeeOrganizationId }, fake.providers.provider, status));

  /** A payout that lacks nothing but what is known of the company's account. */
  async function waiting(
    status: Status | null = null,
    options: { readonly company?: string; readonly workDone?: boolean } = {},
  ): Promise<Seeded> {
    const seeded = await inTx(async (tx) => {
      const { payment, authorization, capture } = await createCapturedPayment(
        tx,
        usd(10_000n),
        options.company === undefined ? {} : { payeeOrganizationId: options.company },
      );
      const { split, rootVersion } = await paymentRepository.recordFeeSplit(
        tx,
        payment.id,
        payment.version,
        {
          paymentCaptureId: capture.id,
          paymentAuthorizationId: authorization.id,
          scopeVersionId: authorization.scopeVersionId,
          basis: authorization.amount,
          rate: basisPoints(TEST_FEE_BPS),
          policyName: 'commerce.platform-fee',
          policyVersion: 1,
          computedAt: world.now,
        },
      );
      const { processingFee } = await paymentRepository.recordProcessingFee(
        tx,
        payment.id,
        rootVersion,
        { paymentCaptureId: capture.id, amount: usd(300n), recordedAt: world.now },
      );
      let current = await paymentRepository.loadPayment(tx, payment.id);
      for (const state of [
        'AUTHORIZATION_PENDING',
        'AUTHORIZED',
        'CAPTURE_PENDING',
        'CAPTURED',
      ] as const) {
        if (current === undefined) throw new Error('no payment');
        current = await paymentRepository.savePayment(
          tx,
          testChange({ id: current.id, version: current.version, from: current.state, state }),
        );
      }
      const { payeeOrganizationId } = payment;
      const payout = await payoutRepository.createPayout(tx, {
        payeeAmountId: split.payeeAmount.id,
        processingFeeId: processingFee.id,
        paymentId: payment.id,
        paymentCaptureId: capture.id,
        payeeOrganizationId,
        payeeShare: split.payeeAmount.amount,
        processingFee: processingFee.amount,
        provider: fake.providers.provider,
      });
      if (options.workDone !== false) {
        await consumedFactRepository.recordServiceFact(tx, {
          kind: 'WORK_COMPLETED',
          subjectId: randomUUID(),
          workOrderId: payment.workOrderId,
          eventId: randomUUID(),
          occurredAt: new Date(world.now.getTime() - 3_600_000),
        });
      }
      return { payoutId: payout.id, payeeOrganizationId };
    });
    world.risk.set(seeded.payeeOrganizationId, 'CLEAR');
    await account(seeded.payeeOrganizationId, status);
    return seeded;
  }

  const payoutNow = async (id: string) => {
    const found = await inTx((tx) => payoutRepository.loadPayout(tx, id));
    if (found === undefined) throw new Error('no payout');
    return found;
  };
  type Decision = 'evaluatePayoutEligibility' | 'releasePayout' | 'startPayoutAgain';
  /** As the staff routes do: the provider first, then the command. */
  const staff = async (command: Decision, id: string, ask = true): Promise<PayoutCommandResult> => {
    if (ask) await inContext(() => app.payeeStatus.askBeforePayout({ payoutId: id }));
    const { version } = await payoutNow(id);
    return inTx((tx) =>
      app.commands[command](tx, {
        actor: person(command === 'evaluatePayoutEligibility' ? STAFF : OTHER_STAFF),
        payoutId: id,
        expectedVersion: version,
        reason: 'test decision',
      }),
    );
  };
  const advance = (result: PayoutCommandResult) => {
    if (result.followUp === undefined) throw new Error('no follow-up');
    return app.payoutCalls.advance(result.followUp);
  };
  const companyItems = (of: Seeded) =>
    rows<{ kind: string; status: string }>(
      `SELECT i.kind, i.status FROM commerce.reconciliation_items i
         JOIN commerce.payee_status_items s ON s.reconciliation_item_id = i.id
        WHERE s.payee_organization_id = $1`,
      [of.payeeOrganizationId],
    );
  const payoutItems = (of: Seeded) =>
    rows<{ kind: string; status: string }>(
      'SELECT kind, status FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY detected_at, id',
      [of.payoutId],
    );
  const requestOf = (of: Seeded) =>
    rows<{ resolution: string | null }>(
      'SELECT resolution FROM commerce.payout_release_intents WHERE payout_id = $1 ORDER BY asked_at, operation_id',
      [of.payoutId],
    );
  const workOrderOf = async (of: Seeded): Promise<string> => {
    const [row] = await rows<{ work_order_id: string }>(
      `SELECT p.work_order_id FROM commerce.payouts o JOIN commerce.payments p ON p.id = o.payment_id
        WHERE o.id = $1`,
      [of.payoutId],
    );
    if (row === undefined) throw new Error('no payout');
    return row.work_order_id;
  };
  /** The call goes out and its answer is saved; nothing applies it. */
  const callDirectly = (of: Seeded, result: PayoutCommandResult) =>
    inContext(() =>
      callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'createPayout',
          input: {
            operationId: result.followUp?.operationId ?? '',
            payeeReference: `acct_${of.payeeOrganizationId.slice(0, 12)}`,
            amount: usd(8_700n),
          },
        },
        { correlationId: randomUUID(), cancellation: NEVER_CANCELLED },
      ),
    );
  const TOLD = { kind: 'PAYEE_NOT_READY', status: 'OPEN' };
  /** A payout staff have released; its request has not gone out. */
  const released = async () => {
    const s = await waiting('ACTIVE');
    await staff('evaluatePayoutEligibility', s.payoutId);
    return { s, result: await staff('releasePayout', s.payoutId) };
  };
  const pays = () => {
    fake.scripts.createPayout.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: `po_${randomUUID().slice(0, 8)}`,
        amount: usd(8_700n),
        occurredAt: AT,
      }),
    );
  };

  describe('a staff decision', () => {
    test.each([
      ...NOT_ACTIVE.map((s) => [s, 'PAYEE_NOT_ACTIVE'] as const),
      ['no answer', 'PAYEE_STATUS_UNKNOWN'] as const,
    ])(
      '%s: not eligible (%s), and eligible once the provider says ACTIVE',
      async (said, reason) => {
        const s = await waiting();
        if (said === 'no answer') silent();
        else says(said);
        const { data } = await staff('evaluatePayoutEligibility', s.payoutId);
        expect(data.eligibility).toMatchObject({ eligible: false, reasons: [reason] });
        expect((await payoutNow(s.payoutId)).state).toBe('NOT_ELIGIBLE');
        says('ACTIVE');
        await staff('evaluatePayoutEligibility', s.payoutId);
        expect((await payoutNow(s.payoutId)).state).toBe('HOLD');
      },
    );

    test('a release is refused while the company is restricted', async () => {
      const s = await waiting('ACTIVE');
      await staff('evaluatePayoutEligibility', s.payoutId);
      says('RESTRICTED');
      const refused = await appRejection(staff('releasePayout', s.payoutId));
      expect(refused.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      expect((await payoutNow(s.payoutId)).state).toBe('HOLD');
    });

    test('a provider that hangs: the recent answer decides', async () => {
      const s = await waiting('ACTIVE');
      hangs();
      await staff('evaluatePayoutEligibility', s.payoutId);
      expect((await payoutNow(s.payoutId)).state).toBe('HOLD');
    }, 20_000);

    test('an unknown payout asks nothing', async () => {
      await inContext(() => app.payeeStatus.askBeforePayout({ payoutId: randomUUID() }));
      await inContext(() => app.payeeStatus.askBeforePayout({ payoutId: 'not-an-id' }));
      expect(asked()).toBe(0);
    });
  });

  describe('just before the payout is sent', () => {
    test.each(NOT_ACTIVE)(
      '%s: nothing is sent although a recent answer said ACTIVE; both items; started again it is paid once',
      async (said) => {
        const { s, result } = await released();
        says(said);
        expect(await advance(result)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await companyItems(s)).toEqual([TOLD]);
        expect(await payoutItems(s)).toEqual([{ kind: 'PROVIDER_CALL_NOT_SENT', status: 'OPEN' }]);

        says('ACTIVE');
        const again = await staff('startPayoutAgain', s.payoutId);
        pays();
        expect((await advance(again)).kind).toBe('APPLIED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect((await payoutNow(s.payoutId)).state).toBe('RELEASED');
      },
    );

    test('no answer: nothing is sent although a recent answer said ACTIVE; staff start it again and it is paid once', async () => {
      const { s, result } = await released();
      silent();
      expect(await advance(result)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
      // the account is not known to be the problem, and the payout's own item tells a person
      expect(await companyItems(s)).toEqual([]);
      expect(await payoutItems(s)).toHaveLength(1);
      // the ended request never goes out, also when it is asked for again under its old key
      await advance(result);
      expect(fake.scripts.createPayout.callCount).toBe(0);
      const again = await staff('startPayoutAgain', s.payoutId);
      pays();
      expect((await advance(again)).kind).toBe('APPLIED');
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('a provider that hangs: nothing is sent although a recent answer said ACTIVE', async () => {
      const { s, result } = await released();
      hangs();
      const started = Date.now();
      expect(await advance(result)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(Date.now() - started).toBeLessThan(PAYEE_QUESTION_WAIT_MS + 4_000);
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(await payoutItems(s)).toHaveLength(1);
    }, 20_000);

    test('started again, every check is made again: a claim, a restricted company, no answer', async () => {
      const { s, result } = await released();
      silent();
      await advance(result);
      const refused = async () => (await appRejection(staff('startPayoutAgain', s.payoutId))).code;
      says('RESTRICTED');
      expect(await refused()).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      const workOrderId = await workOrderOf(s);
      world.claims.set(workOrderId, 'OPEN');
      expect(await refused()).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      world.claims.delete(workOrderId);
      world.risk.set(s.payeeOrganizationId, 'BLOCKED');
      expect(await refused()).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      world.risk.set(s.payeeOrganizationId, 'CLEAR');
      // and once more just before it is sent
      const again = await staff('startPayoutAgain', s.payoutId);
      silent();
      expect(await advance(again)).toMatchObject({ reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
      expect(fake.scripts.createPayout.callCount).toBe(0);
    });

    test.each([
      ['an unknown answer', PROVIDER_OUTCOME_UNKNOWN],
      ['a provider that did not take it', PROVIDER_UNAVAILABLE],
    ])(
      'after a try that ended with %s, no answer about the company never ends the request as unsent',
      async (_name, code) => {
        const { s, result } = await released();
        fake.scripts.createPayout.script(scriptedFailure(code, 'createPayout'));
        await advance(result);
        const before = await requestOf(s);
        silent();
        await advance(result);
        expect(await requestOf(s)).toEqual(before);
        expect((await payoutItems(s)).map((item) => item.kind)).not.toContain(
          'PROVIDER_CALL_NOT_SENT',
        );
        expect((await appRejection(staff('startPayoutAgain', s.payoutId))).code).toBe(
          'COMMERCE_PRECONDITION_NOT_MET',
        );
        expect(fake.scripts.createPayout.callCount).toBe(1);
      },
    );

    test('a request already open and tried, then no answer: it stays open, and nothing is sent', async () => {
      const { s, result } = await released();
      // the first advance stopped after the provider did not take the call, before it applied that
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      await callDirectly(s, result);
      silent();
      expect(await advance(result)).toMatchObject({ resolved: false });
      expect(await requestOf(s)).toEqual([{ resolution: null }]);
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('an unanswered claim check alone still leaves the request open (G-COM-004-3)', async () => {
      const { result, s } = await released();
      world.claims.set(await workOrderOf(s), 'UNKNOWN');
      expect(await advance(result)).toMatchObject({ resolved: false });
    });

    test('a payout already sent is read and applied without asking about the company', async () => {
      const { s, result } = await released();
      pays();
      await advance(result);
      const before = asked();
      await account(s.payeeOrganizationId, 'RESTRICTED');
      await advance(result);
      expect(asked()).toBe(before);
      expect(fake.scripts.createPayout.callCount).toBe(1);
      expect((await payoutNow(s.payoutId)).state).toBe('RELEASED');
    });
  });

  describe('the regular check', () => {
    // what earlier tests left waiting has another reason, so a run is about this test only
    beforeEach(async () => {
      const left = await rows<{ work_order_id: string }>(
        `SELECT p.work_order_id FROM commerce.payouts o JOIN commerce.payments p ON p.id = o.payment_id
          WHERE o.state = 'NOT_ELIGIBLE'`,
      );
      for (const row of left) world.claims.set(row.work_order_id, 'OPEN');
    });
    const read = (application = app) => application.jobs.readPayeeStatuses({ batch: 500 });
    const evaluate = () => app.jobs.evaluatePayouts({ batch: 500 });

    test('asks once per company, only where nothing else is missing, and holds the payout at once', async () => {
      const s = await waiting();
      const other = await waiting(null, { company: s.payeeOrganizationId });
      const unfinished = await waiting(null, { workDone: false });
      expect((await evaluate()).outcomes.evaluation_held ?? 0).toBe(0);
      says('ACTIVE');
      expect((await read()).outcomes).toEqual({ payee_status_active: 1, evaluation_held: 2 });
      expect(fake.sentInputs('getPayeeStatus')).toEqual([
        { payeeReference: `acct_${s.payeeOrganizationId.slice(0, 12)}` },
      ]);
      // both were held right after the answer, and neither was released
      expect((await payoutNow(s.payoutId)).state).toBe('HOLD');
      expect((await payoutNow(other.payoutId)).state).toBe('HOLD');
      expect((await evaluate()).outcomes.evaluation_held).toBeUndefined();
      expect((await payoutNow(unfinished.payoutId)).state).toBe('NOT_ELIGIBLE');
      // a recent answer is not asked for again
      expect((await read()).outcomes).toEqual({});
    });

    test('four pages per walk and answers that run out in between: every payout is held or explained', async () => {
      const good = [await waiting(), await waiting(), await waiting()];
      const stopped = await waiting();
      const [found] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM commerce.payouts WHERE state = 'NOT_ELIGIBLE'`,
      );
      const batch = Math.ceil((found?.n ?? 0) / 4);
      fake = createScriptedPaymentProvider();
      const restricted = `acct_${stopped.payeeOrganizationId.slice(0, 12)}`;
      app = composeFor(
        db(),
        world,
        registerPaymentProviders({
          gateway: fake.providers.gateway,
          payouts: {
            ...fake.providers.payouts,
            getPayeeStatus: (input: { payeeReference: string }) =>
              Promise.resolve({
                status: input.payeeReference === restricted ? 'RESTRICTED' : 'ACTIVE',
                occurredAt: AT,
              }),
          },
        }),
      );
      const start = world.now.getTime();
      for (let run = 0; run < 12; run += 1) {
        world.now = new Date(start + run * 15 * 60_000);
        await app.jobs.evaluatePayouts({ batch });
        await app.jobs.readPayeeStatuses({ batch });
        // the next run is a quarter of an hour later: every answer has run out
        await inTx(async (tx) => {
          await tx.query('SET LOCAL session_replication_role = replica');
          await tx.query(
            `UPDATE commerce.payee_status_readings SET asked_at = asked_at - interval '16 minutes'`,
          );
          await tx.query('SET LOCAL session_replication_role = origin');
        });
      }
      for (const s of good) {
        expect((await payoutNow(s.payoutId)).state).toBe('HOLD');
        expect(await payoutItems(s)).toEqual([]);
        expect(await companyItems(s)).toEqual([]);
      }
      expect((await payoutNow(stopped.payoutId)).state).toBe('NOT_ELIGIBLE');
      expect(await companyItems(stopped)).toEqual([TOLD]);
      // the check of it works, so nobody is told that it failed
      expect(await payoutItems(stopped)).toEqual([]);
    });

    test('RESTRICTED: a person is told of the company once, and never while the work is unfinished', async () => {
      const s = await waiting('RESTRICTED');
      await waiting('RESTRICTED', { company: s.payeeOrganizationId });
      const unfinished = await waiting('RESTRICTED', { workDone: false });
      await evaluate();
      await evaluate();
      expect(await companyItems(s)).toEqual([TOLD]);
      expect(await companyItems(unfinished)).toEqual([]);
      expect((await payoutNow(s.payoutId)).state).toBe('NOT_ELIGIBLE');
    });

    test('no answer: counted as a failed look, which tells a person after the fifth', async () => {
      const s = await waiting();
      // a second payout of the company: it is not asked about twice in one run
      await waiting(null, { company: s.payeeOrganizationId });
      const start = world.now.getTime();
      for (let look = 0; look < 5; look += 1) {
        world.now = new Date(start + look * 30 * 60_000);
        silent();
        expect((await read()).outcomes).toEqual({ payee_status_unanswered: 1 });
        expect(await payoutItems(s)).toEqual([]);
        await evaluate();
      }
      expect(await payoutItems(s)).toEqual([{ kind: 'SWEEP_ADVANCE_FAILED', status: 'OPEN' }]);
      expect(await companyItems(s)).toEqual([]);
    });

    test('with no release rule nobody is asked about; without a provider it does nothing', async () => {
      await waiting();
      expect(await read(composeFor(db(), world, undefined))).toMatchObject({ examined: 0 });
      world.policies.delete(RULE_POLICY);
      await read();
      expect(asked()).toBe(0);
    });

    test('it stops when it is told to', async () => {
      await waiting();
      expect(await app.jobs.readPayeeStatuses({ shouldStop: () => true })).toMatchObject({
        examined: 0,
        interrupted: true,
      });
    });
  });
});
