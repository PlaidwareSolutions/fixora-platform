import { randomUUID } from 'node:crypto';

import { type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { basisPoints } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { type AuditEventRow, readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentPortMethod,
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
  FollowUp,
  PaymentCommandData,
  PayoutFollowUp,
} from '../../contracts/application.js';
import type { Payout } from '../../domain/aggregates/model.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { payeeReferenceRepository } from '../../infrastructure/repositories/payout-release-repository.js';
import { payoutRepository } from '../../infrastructure/repositories/payout-repository.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import {
  type Job,
  type World,
  OTHER_STAFF,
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
 * FIX-COM-005 Part 1 (plan D-8 to D-11, section 4): the Commerce failure battery, concurrency, policy
 * evidence and the OD-W6-08 fallback, on a real PostgreSQL with the scripted provider only. Cells an
 * existing suite already proves are not run again (the plan's coverage table names them). Every
 * amount, rate and rule value is a test value, never a founder value.
 */
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const FEE = 'commerce.platform-fee';
const REFUND = 'commerce.refund';
const RULE = 'commerce.payout-release';
const TEST_RULE = { requireCustomerSignoff: false, reviewPeriodSeconds: 0 };
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, minor: bigint) =>
  succeed({ status, providerReference: reference, amount: usd(minor), occurredAt: PROVIDER_TIME });

/** States, records and facts that would report a provider success (D-8: never after a failure). */
const SUCCESS_STATES = new Set([
  'AUTHORIZED',
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'RELEASED',
  'PAID',
]);
const SUCCESS_FACTS = new Set(['AUTHORIZATION_CONFIRMED', 'CAPTURE_CONFIRMED', 'REFUND_COMPLETED']);

type Step = 'authorize' | 'adjust' | 'capture' | 'refund' | 'release';
type Code = 'UNAVAILABLE' | 'REJECTED' | 'UNKNOWN' | 'INVALID';
const FAILURES: Readonly<Record<Code, ErrorDefinition | 'INVALID'>> = {
  UNAVAILABLE: PROVIDER_UNAVAILABLE,
  REJECTED: PROVIDER_REJECTED,
  UNKNOWN: PROVIDER_OUTCOME_UNKNOWN,
  INVALID: 'INVALID',
};
/** A call the provider did not take is NOT_APPLIED; one whose outcome is not known is UNKNOWN. */
const ITEM_KIND: Readonly<Record<Code, string>> = {
  UNAVAILABLE: 'PROVIDER_NOT_APPLIED',
  REJECTED: 'PROVIDER_NOT_APPLIED',
  UNKNOWN: 'PROVIDER_OUTCOME_UNKNOWN',
  INVALID: 'PROVIDER_OUTCOME_UNKNOWN',
};
const METHOD: Readonly<Record<Step, PaymentPortMethod>> = {
  authorize: 'authorize',
  adjust: 'adjustAuthorization',
  capture: 'capture',
  refund: 'refund',
  release: 'createPayout',
};
/**
 * The new cells of D-8 (plan section 4.1); the others are proved by the suites the table cites:
 * authorize UNAVAILABLE (reconcile), authorize UNKNOWN (commands), release UNAVAILABLE and UNKNOWN
 * (payouts). Capture UNAVAILABLE is proved through the sweep there and through the advance here.
 */
const CELLS: readonly (readonly [Step, Code])[] = [
  ['authorize', 'REJECTED'],
  ['authorize', 'INVALID'],
  ['adjust', 'UNAVAILABLE'],
  ['adjust', 'REJECTED'],
  ['adjust', 'UNKNOWN'],
  ['adjust', 'INVALID'],
  ['capture', 'UNAVAILABLE'],
  ['capture', 'REJECTED'],
  ['capture', 'UNKNOWN'],
  ['capture', 'INVALID'],
  ['refund', 'UNAVAILABLE'],
  ['refund', 'REJECTED'],
  ['refund', 'UNKNOWN'],
  ['refund', 'INVALID'],
  ['release', 'REJECTED'],
  ['release', 'INVALID'],
];

const codeOf = (result: PromiseSettledResult<unknown>): string =>
  result.status === 'fulfilled'
    ? 'OK'
    : isAppError(result.reason)
      ? result.reason.code
      : String(result.reason);
const CONFLICTS = ['VERSION_CONFLICT', 'COMMERCE_WRITE_CONFLICT', 'DATABASE_SERIALIZATION_FAILURE'];

/** The one that went through first, whatever the other was refused with. */
const winnerFirst = (a: string, b: string): number => Number(b === 'OK') - Number(a === 'OK');

/**
 * The second of two raises or refunds at one version is refused in one of two ways, by timing alone.
 * It reads the payment first and the earlier requests after it. When the first one commits between
 * those two reads, the version still agrees and the open request is what refuses it.
 */
function expectRefusedByTheFirst(results: readonly PromiseSettledResult<unknown>[]): void {
  const refused = results.find((r) => r.status === 'rejected');
  if (refused?.status !== 'rejected') throw new Error('nobody was refused');
  if (codeOf(refused) !== 'COMMERCE_PRECONDITION_NOT_MET') {
    expect(CONFLICTS).toContain(codeOf(refused));
    return;
  }
  expect(refused.reason).toMatchObject({ details: { precondition: 'EARLIER_REQUEST_UNDECIDED' } });
}

describe('FIX-COM-005 Part 1: the Commerce failure, concurrency, policy and fallback proofs', () => {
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
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const staffView = (id: string) => app.queries.getPaymentAsStaff(id);
  const auditOf = async (actor: string, resourceId: string): Promise<AuditEventRow[]> =>
    (await readAuditEvents(db(), { actorId: actor })).filter((r) => r.resource_id === resourceId);
  /** Every audit row of a subject by the staff and every Commerce system actor (the platform reader). */
  const subjectAudit = async (resourceId: string): Promise<AuditEventRow[]> =>
    (
      await Promise.all(
        [STAFF, OTHER_STAFF, ...Object.values(COMMERCE_SYSTEM_ACTORS)].map((actor) =>
          auditOf(actor, resourceId),
        ),
      )
    ).flat();

  // ---- fixtures ---------------------------------------------------------------------------------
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
  const askAuthorization = async (job: Job) => {
    const { payment } = await created(job);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return { paymentId: payment.id, followUp: followUpOf(asked) };
  };
  async function authorized(job: Job): Promise<string> {
    const { paymentId, followUp } = await askAuthorization(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'APPLIED' });
    return paymentId;
  }
  const askCapture = async (paymentId: string, actor = STAFF) => {
    const before = await staffView(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        reason: 'the work is done',
        actor: person(actor),
        paymentId,
        expectedVersion: before.version,
      }),
    );
  };
  async function captured(job: Job): Promise<string> {
    const paymentId = await authorized(job);
    world.policies.set(FEE, { version: 1, values: { feeRateBps: TEST_FEE_BPS } });
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    expect(await app.providerCalls.advance(followUpOf(await askCapture(paymentId)))).toMatchObject({
      kind: 'APPLIED',
    });
    return paymentId;
  }
  const askRefund = async (paymentId: string, reason = 'test refund at the homeowner request') => {
    const before = await staffView(paymentId);
    return inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
        amount: { amount_minor: 500, currency: 'USD' },
        reason,
      }),
    );
  };

  // payouts are seeded through the repositories: nothing creates one yet (G-COM-002-6)
  async function seededPayout(): Promise<Payout> {
    const seeded = await inTx(async (tx) => {
      const { payment, authorization, capture } = await createCapturedPayment(tx, usd(10_000n));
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
          policyName: FEE,
          policyVersion: 1,
          computedAt: world.now,
        },
      );
      const { processingFee } = await paymentRepository.recordProcessingFee(
        tx,
        payment.id,
        rootVersion,
        {
          paymentCaptureId: capture.id,
          amount: usd(300n),
          recordedAt: world.now,
        },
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
      const payout = await payoutRepository.createPayout(tx, {
        payeeAmountId: split.payeeAmount.id,
        processingFeeId: processingFee.id,
        paymentId: payment.id,
        paymentCaptureId: capture.id,
        payeeOrganizationId: payment.payeeOrganizationId,
        payeeShare: split.payeeAmount.amount,
        processingFee: processingFee.amount,
        provider: fake.providers.provider,
      });
      await consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId: randomUUID(),
        workOrderId: payment.workOrderId,
        eventId: randomUUID(),
        occurredAt: new Date(world.now.getTime() - 3_600_000),
      });
      await payeeReferenceRepository.recordPayeeReference(tx, {
        payeeOrganizationId: payment.payeeOrganizationId,
        provider: fake.providers.provider,
        providerPayeeReference: `acct_${payment.payeeOrganizationId.slice(0, 8)}`,
        recordedAt: world.now,
      });
      return payout;
    });
    world.policies.set(RULE, { version: 1, values: TEST_RULE });
    world.risk.set(seeded.payeeOrganizationId, 'CLEAR');
    return seeded;
  }
  const evaluate = (payout: Payout) =>
    inTx((tx) =>
      app.commands.evaluatePayoutEligibility(tx, {
        actor: person(STAFF),
        payoutId: payout.id,
        expectedVersion: payout.version,
      }),
    );
  async function heldPayout(): Promise<Payout> {
    const seeded = await seededPayout();
    await evaluate(seeded);
    const now = await payoutNow(seeded.id);
    expect(now.state).toBe('HOLD');
    return now;
  }
  const payoutNow = async (id: string): Promise<Payout> => {
    const found = await inTx((tx) => payoutRepository.loadPayout(tx, id));
    if (found === undefined) throw new Error('no payout');
    return found;
  };
  const askRelease = async (payoutId: string, actor = OTHER_STAFF) => {
    const current = await payoutNow(payoutId);
    return inTx((tx) =>
      app.commands.releasePayout(tx, {
        actor: person(actor),
        payoutId,
        expectedVersion: current.version,
        reason: 'test release by the named person',
      }),
    );
  };

  // ---- D-8: a provider failure at each mutating step ---------------------------------------------
  interface Asked {
    /** The payment the item names (a payout's own payment for a release). */
    readonly paymentId: string;
    readonly payoutId?: string;
    readonly advance: (options?: { readonly noResend: true }) => Promise<{ readonly kind: string }>;
    /** Nothing reached the step's success state (D-8). */
    readonly unchanged: () => Promise<void>;
    /** The state a step the provider did not take ends in, when it is not the unchanged one. */
    readonly untaken?: () => Promise<void>;
  }

  async function ask(step: Step): Promise<Asked> {
    const job = seedJob(world);
    if (step === 'authorize') {
      const { paymentId, followUp } = await askAuthorization(job);
      return {
        paymentId,
        advance: (options) => app.providerCalls.advance(followUp, options ?? {}),
        unchanged: async () => {
          const now = await staffView(paymentId);
          expect(now.state).toBe('AUTHORIZATION_PENDING');
          expect(now.authorizations).toEqual([]);
        },
        // G-COM-002-2: the payment ends, so the homeowner may enter a card again
        untaken: async () => {
          const now = await staffView(paymentId);
          expect(now.state).toBe('AUTH_FAILED');
          expect(now.authorizations).toEqual([]);
        },
      };
    }
    if (step === 'adjust') {
      const paymentId = await authorized(job);
      approveChange(world, job, usd(15_000n));
      const before = await staffView(paymentId);
      const asked = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      const followUp: FollowUp = followUpOf(asked);
      return {
        paymentId,
        advance: (options) => app.providerCalls.advance(followUp, options ?? {}),
        unchanged: async () => {
          const now = await staffView(paymentId);
          expect(now.state).toBe('AUTHORIZED');
          expect(now.authorizations).toHaveLength(1);
        },
      };
    }
    if (step === 'capture') {
      const paymentId = await authorized(job);
      world.policies.set(FEE, { version: 1, values: { feeRateBps: TEST_FEE_BPS } });
      const followUp = followUpOf(await askCapture(paymentId));
      return {
        paymentId,
        advance: (options) => app.providerCalls.advance(followUp, options ?? {}),
        unchanged: async () => {
          const now = await staffView(paymentId);
          expect(now.state).toBe('CAPTURE_PENDING');
          expect(now.capture).toBeNull();
          expect(now.fee_splits).toEqual([]);
        },
      };
    }
    if (step === 'refund') {
      const paymentId = await captured(job);
      world.policies.set(REFUND, { version: 1, values: { staffRefundsAllowed: true } });
      const followUp = followUpOf(await askRefund(paymentId));
      return {
        paymentId,
        advance: (options) => app.providerCalls.advance(followUp, options ?? {}),
        unchanged: async () => {
          const now = await staffView(paymentId);
          expect(now.state).toBe('CAPTURED');
          expect(now.refunds.map((r) => r.status)).toEqual(['REQUESTED']);
        },
      };
    }
    const payout = await heldPayout();
    const released = await askRelease(payout.id);
    if (released.followUp === undefined) throw new Error('the release named no follow-up');
    const releaseFollowUp: PayoutFollowUp = released.followUp;
    return {
      paymentId: payout.paymentId,
      payoutId: payout.id,
      advance: (options) => app.payoutCalls.advance(releaseFollowUp, options ?? {}),
      unchanged: async () => {
        expect((await payoutNow(payout.id)).state).toBe('RELEASE_PENDING');
      },
    };
  }

  const itemsOf = (asked: Asked) =>
    rows<{ id: string; kind: string; status: string }>(
      asked.payoutId === undefined
        ? 'SELECT id, kind, status FROM commerce.reconciliation_items WHERE payment_id = $1 AND payout_id IS NULL ORDER BY id'
        : 'SELECT id, kind, status FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY id',
      [asked.payoutId ?? asked.paymentId],
    );

  for (const [step, code] of CELLS) {
    test(`D-8 ${step} x ${code}: called once, no success anywhere, one ${ITEM_KIND[code]} item, a second advance calls nothing`, async () => {
      const asked = await ask(step);
      const method = METHOD[step];
      const calls = fake.scripts[method].callCount;
      const recordedBefore = world.recorded.length;
      const subject = asked.payoutId ?? asked.paymentId;
      const auditBefore = new Set((await subjectAudit(subject)).map((r) => r.audit_id));
      // the reader sees the subject's earlier rows (the staff's ask, the applied setup answers)
      if (step !== 'authorize') expect(auditBefore.size).toBeGreaterThan(0);
      const failure = FAILURES[code];
      fake.scripts[method].script(
        failure === 'INVALID'
          ? // an answer that fails validation: no status, no amount (PROVIDER_INVALID_RESPONSE)
            succeed({ status: 'SUCCEEDED' })
          : scriptedFailure(failure, method),
      );
      const settled =
        ITEM_KIND[code] === 'PROVIDER_NOT_APPLIED' && asked.untaken !== undefined
          ? asked.untaken
          : asked.unchanged;
      const outcome = await asked.advance();
      expect(outcome.kind).not.toBe('APPLIED');
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: ITEM_KIND[code],
      });
      expect(fake.scripts[method].callCount).toBe(calls + 1);
      await settled();
      const items = await itemsOf(asked);
      expect(items.map((i) => [i.kind, i.status])).toEqual([[ITEM_KIND[code], 'OPEN']]);
      // the event stream (the handed-over records and facts) reports no success
      const handed = world.recorded.slice(recordedBefore);
      expect(handed.flatMap((h) => h.records).filter((r) => SUCCESS_STATES.has(r.to))).toEqual([]);
      expect(handed.flatMap((h) => h.facts).filter((f) => SUCCESS_FACTS.has(f.kind))).toEqual([]);
      // the audit written by the failed advance reports no success state for the subject
      const written = (await subjectAudit(subject))
        .filter((r) => !auditBefore.has(r.audit_id))
        .map((r) => ({ action: r.action, after: r.after_summary as { state?: string } | null }));
      const unchangedState = step === 'adjust' ? 'AUTHORIZED' : step === 'refund' ? 'CAPTURED' : '';
      expect(
        written.filter(
          (r) =>
            r.after?.state !== undefined &&
            r.after.state !== unchangedState &&
            SUCCESS_STATES.has(r.after.state),
        ),
      ).toEqual([]);
      // the retry path a replayed request takes (`afterReplay`, review round 2 A) asks nothing and
      // opens no second item; a call the provider did not take is re-sent only by a person's READ
      const again = await asked.advance({ noResend: true });
      if (ITEM_KIND[code] === 'PROVIDER_OUTCOME_UNKNOWN') {
        // still unclear and with a person, never reported as merely waiting for its answer
        expect(again).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
          reconciliationItemId: items[0]?.id,
        });
      }
      expect(fake.scripts[method].callCount).toBe(calls + 1);
      expect(await itemsOf(asked)).toHaveLength(1);
      await settled();
    });
  }

  // ---- D-9: concurrency ------------------------------------------------------------------------
  describe('D-9: racing money commands at one version', () => {
    test('two raises of one hold: one intent, one provider call, the other a conflict with nothing written', async () => {
      const raised = usd(15_000n);
      for (let round = 0; round < 5; round += 1) {
        const job = seedJob(world);
        const paymentId = await authorized(job);
        approveChange(world, job, raised);
        const before = await staffView(paymentId);
        fake.scripts.adjustAuthorization.reset();
        const results = await Promise.allSettled(
          [0, 1].map(() =>
            inTx((tx) =>
              app.commands.adjustAuthorization(tx, {
                actor: person(job.payerUserId),
                paymentId,
                expectedVersion: before.version,
              }),
            ),
          ),
        );
        expect(results.map(codeOf).sort(winnerFirst)[0]).toBe('OK');
        expectRefusedByTheFirst(results);
        const winner = results.find((r) => r.status === 'fulfilled');
        if (winner?.status !== 'fulfilled') throw new Error('no winner');
        const intents = (view: Awaited<ReturnType<typeof staffView>>) =>
          view.intents.filter((i) => i.command === 'AdjustAuthorization');
        expect(intents(await staffView(paymentId))).toHaveLength(1);
        fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', 'pi_1', raised.amountMinor));
        const followUp = followUpOf(winner.value);
        await Promise.all([
          app.providerCalls.advance(followUp),
          app.providerCalls.advance(followUp),
        ]);
        await app.providerCalls.advance(followUp);
        expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
        const now = await staffView(paymentId);
        expect(now.state).toBe('AUTHORIZED');
        // the first hold and one raise, whatever the two requests did
        expect(now.authorizations).toHaveLength(2);
        expect(intents(now)).toEqual([expect.objectContaining({ resolution: 'APPLIED' })]);
        expect(now.reconciliation_items).toEqual([]);
      }
    });

    test('two captures: one intent, one provider call, the other a conflict with nothing written', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set(FEE, { version: 1, values: { feeRateBps: TEST_FEE_BPS } });
      const before = await staffView(paymentId);
      const results = await Promise.allSettled(
        [STAFF, OTHER_STAFF].map((actor) =>
          inTx((tx) =>
            app.commands.capturePayment(tx, {
              reason: 'the work is done',
              actor: person(actor),
              paymentId,
              expectedVersion: before.version,
            }),
          ),
        ),
      );
      const codes = results.map(codeOf).sort(winnerFirst);
      expect(codes[0]).toBe('OK');
      expect(CONFLICTS).toContain(codes[1]);
      const winner = results.find((r) => r.status === 'fulfilled');
      if (winner?.status !== 'fulfilled') throw new Error('no winner');
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      const followUp = followUpOf(winner.value);
      // the winner's advance raced by a second advance of the same intent: one call
      await Promise.all([app.providerCalls.advance(followUp), app.providerCalls.advance(followUp)]);
      await app.providerCalls.advance(followUp);
      expect(fake.scripts.capture.callCount).toBe(1);
      const now = await staffView(paymentId);
      expect(now.state).toBe('CAPTURED');
      expect(now.intents.filter((i) => i.command === 'CapturePayment')).toHaveLength(1);
      expect(now.fee_splits).toHaveLength(1);
      const captures = await rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM commerce.payment_captures WHERE payment_id = $1',
        [paymentId],
      );
      expect(captures).toEqual([{ n: 1 }]);
    });

    test('two refunds: one refund row, one provider call', async () => {
      const job = seedJob(world);
      const paymentId = await captured(job);
      world.policies.set(REFUND, { version: 1, values: { staffRefundsAllowed: true } });
      const before = await staffView(paymentId);
      const results = await Promise.allSettled(
        [0, 1].map(() =>
          inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(STAFF),
              paymentId,
              expectedVersion: before.version,
              amount: { amount_minor: 500, currency: 'USD' },
              reason: 'test refund',
            }),
          ),
        ),
      );
      expect(results.map(codeOf).sort(winnerFirst)[0]).toBe('OK');
      expectRefusedByTheFirst(results);
      const winner = results.find((r) => r.status === 'fulfilled');
      if (winner?.status !== 'fulfilled') throw new Error('no winner');
      fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 500n));
      await Promise.all([
        app.providerCalls.advance(followUpOf(winner.value)),
        app.providerCalls.advance(followUpOf(winner.value)),
      ]);
      await app.providerCalls.advance(followUpOf(winner.value));
      expect(fake.scripts.refund.callCount).toBe(1);
      const now = await staffView(paymentId);
      expect(now.refunds.map((r) => r.status)).toEqual(['COMPLETED']);
      expect(now.state).toBe('PARTIALLY_REFUNDED');
    });

    test('two releases of one payout: one release intent, one provider call', async () => {
      const payout = await heldPayout();
      const results = await Promise.allSettled([
        askRelease(payout.id, OTHER_STAFF),
        askRelease(payout.id, OTHER_STAFF),
      ]);
      const codes = results.map(codeOf).sort(winnerFirst);
      expect(codes[0]).toBe('OK');
      expect([...CONFLICTS, 'COMMERCE_INVALID_STATE_TRANSITION']).toContain(codes[1]);
      const winner = results.find((r) => r.status === 'fulfilled');
      if (winner?.status !== 'fulfilled' || winner.value.followUp === undefined) {
        throw new Error('no winner');
      }
      const followUp = winner.value.followUp;
      fake.scripts.createPayout.script(answer('SUCCEEDED', 'po_1', 9_700n - 1_000n));
      await Promise.all([app.payoutCalls.advance(followUp), app.payoutCalls.advance(followUp)]);
      await app.payoutCalls.advance(followUp);
      expect(fake.scripts.createPayout.callCount).toBe(1);
      const intents = await rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM commerce.payout_release_intents WHERE payout_id = $1',
        [payout.id],
      );
      expect(intents).toEqual([{ n: 1 }]);
    });
  });

  // ---- D-10: policy evidence -------------------------------------------------------------------
  describe('D-10: every decision keeps its policy name and version; a placeholder refuses', () => {
    test('capture keeps the fee policy name and version on its intent and audit row; refund on its audit row (F-1)', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set(FEE, { version: 7, values: { feeRateBps: TEST_FEE_BPS } });
      const asked = await askCapture(paymentId);
      const intent = await rows<{ split_policy_name: string; split_policy_version: number }>(
        'SELECT split_policy_name, split_policy_version FROM commerce.provider_call_intents WHERE operation_id = $1',
        [followUpOf(asked).operationId],
      );
      expect(intent).toEqual([{ split_policy_name: FEE, split_policy_version: 7 }]);
      const captureRow = (await auditOf(STAFF, paymentId)).find(
        (r) => r.action === 'payment.capture',
      );
      expect(captureRow?.after_summary).toMatchObject({
        fee_policy_name: FEE,
        fee_policy_version: 7,
      });
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      await app.providerCalls.advance(followUpOf(asked));
      world.policies.set(REFUND, { version: 4, values: { staffRefundsAllowed: true } });
      await askRefund(paymentId);
      const refundRow = (await auditOf(STAFF, paymentId)).find(
        (r) => r.action === 'payment.refund',
      );
      expect(refundRow?.after_summary).toMatchObject({
        refund_policy_name: REFUND,
        refund_policy_version: 4,
      });
    });

    test('evaluate and release keep the release rule name and version on their audit rows', async () => {
      const payout = await heldPayout();
      const evaluated = (await auditOf(STAFF, payout.id)).find(
        (r) => r.action === 'payout.eligibility.evaluate',
      );
      expect(evaluated?.after_summary).toMatchObject({
        rule_policy_name: RULE,
        rule_policy_version: 1,
      });
      await askRelease(payout.id);
      const released = (await auditOf(OTHER_STAFF, payout.id)).find(
        (r) => r.action === 'payout.release',
      );
      expect(released?.after_summary).toMatchObject({
        rule_policy_name: RULE,
        rule_policy_version: 1,
      });
    });

    for (const label of ['v0', 'draft', 'PLACEHOLDER', '', 'v01', 'v-1']) {
      test(`a decision whose version is "${label}" refuses capture, refund and evaluation; nothing is written or asked`, async () => {
        const job = seedJob(world);
        const paymentId = await captured(job);
        // capture: a second payment, authorized, with the placeholder answer
        const other = seedJob(world);
        const otherId = await authorized(other);
        world.decisionOverrides.set(FEE, { policyVersion: label });
        const before = await staffView(otherId);
        const captureError = await appRejection(askCapture(otherId));
        expect(captureError.code).toBe('COMMERCE_PORT_UNAVAILABLE');
        expect(await staffView(otherId)).toMatchObject({
          state: 'AUTHORIZED',
          version: before.version,
        });
        expect(fake.scripts.capture.callCount).toBe(1);
        // refund
        world.policies.set(REFUND, { version: 1, values: { staffRefundsAllowed: true } });
        world.decisionOverrides.set(REFUND, { policyVersion: label });
        const refundError = await appRejection(askRefund(paymentId));
        expect(refundError.code).toBe('COMMERCE_PORT_UNAVAILABLE');
        expect((await staffView(paymentId)).refunds).toEqual([]);
        expect(fake.scripts.refund.callCount).toBe(0);
        // evaluation (review finding 3): the release rule's decision says the same label
        const payout = await seededPayout();
        world.decisionOverrides.set(RULE, { policyVersion: label });
        const evaluateError = await appRejection(evaluate(payout));
        expect(evaluateError.code).toBe('COMMERCE_PORT_UNAVAILABLE');
        expect(await payoutNow(payout.id)).toMatchObject({
          state: 'NOT_ELIGIBLE',
          version: payout.version,
        });
        expect(await auditOf(STAFF, payout.id)).toEqual([]);
      });
    }

    test('a decision about another policy refuses; a placeholder release rule leaves the payout unevaluated', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set(FEE, { version: 1, values: { feeRateBps: TEST_FEE_BPS } });
      // the other policy's values would pass as a fee rate: only the name check refuses
      world.policies.set(REFUND, {
        version: 1,
        values: { feeRateBps: 0, staffRefundsAllowed: true },
      });
      world.decisionOverrides.set(FEE, { policyName: REFUND });
      expect((await appRejection(askCapture(paymentId))).code).toBe('COMMERCE_PORT_UNAVAILABLE');
      expect((await staffView(paymentId)).state).toBe('AUTHORIZED');
      world.decisionOverrides.clear();
      // a payout evaluated under a placeholder rule version does not move and nothing is audited
      const payout = await seededPayout();
      world.decisionOverrides.set(RULE, { policyVersion: 'v0' });
      const refused = await evaluate(payout).then(
        (result) => ({ code: 'OK', eligible: result.data.eligibility }),
        (error: unknown) => ({
          code: isAppError(error) ? error.code : String(error),
          eligible: null,
        }),
      );
      expect(refused.code).toBe('COMMERCE_PORT_UNAVAILABLE');
      expect((await payoutNow(payout.id)).state).toBe('NOT_ELIGIBLE');
      expect(await auditOf(STAFF, payout.id)).toEqual([]);
    });

    test('a version that changes between authorization and capture: the capture records the one active when asked; withdrawn, it refuses with nothing written', async () => {
      const job = seedJob(world);
      world.policies.set(FEE, { version: 1, values: { feeRateBps: TEST_FEE_BPS } });
      const paymentId = await authorized(job);
      world.policies.set(FEE, { version: 2, values: { feeRateBps: 0 } });
      const asked = await askCapture(paymentId);
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      await app.providerCalls.advance(followUpOf(asked));
      expect((await staffView(paymentId)).fee_splits).toEqual([
        expect.objectContaining({ policy_name: FEE, policy_version: 2, rate_bps: 0 }),
      ]);
      // withdrawn between authorization and capture: refused before any write or call
      const second = seedJob(world);
      const secondId = await authorized(second);
      world.policies.delete(FEE);
      const before = await staffView(secondId);
      const error = await appRejection(askCapture(secondId));
      expect(error.code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
      expect(await staffView(secondId)).toMatchObject({
        state: 'AUTHORIZED',
        version: before.version,
      });
      expect(fake.scripts.capture.callCount).toBe(1);
    });
  });

  // ---- D-11: the fallback, each exception resolved through commands by the named person ---------
  describe('D-11: the OD-W6-08 fallback, audited with actor, reason, before and after', () => {
    const expectAudited = (row: AuditEventRow | undefined, reason: string) => {
      expect(row).toBeDefined();
      expect(row?.actor_type).toBe('user');
      expect(row?.reason).toBe(reason);
      expect(row?.before_summary).toMatchObject({
        state: expect.any(String) as unknown,
        version: expect.any(Number) as unknown,
      });
      expect(row?.after_summary).toMatchObject({
        state: expect.any(String) as unknown,
        version: expect.any(Number) as unknown,
      });
    };

    test('an unknown payment: a READ and a CONFIRM by staff; both audited', async () => {
      const job = seedJob(world);
      const { paymentId, followUp } = await askAuthorization(job);
      fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
      await app.providerCalls.advance(followUp);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'AUTHORIZATION',
          status: 'SUCCEEDED',
          providerReference: 'pi_1',
          amount: job.price,
          occurredAt: PROVIDER_TIME,
        }),
      );
      const reconcile = async (action: 'READ' | 'CONFIRM', reason: string) => {
        const version = (await staffView(paymentId)).version;
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId,
            operationId: followUp.operationId,
            action,
            reason,
            expectedVersion: version,
          }),
        );
      };
      const read = await reconcile('READ', 'the authorization answer was lost');
      await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      expect((await staffView(paymentId)).state).toBe('AUTHORIZATION_PENDING');
      await reconcile('CONFIRM', 'the provider record shows the hold');
      expect((await staffView(paymentId)).state).toBe('AUTHORIZED');
      const audit = await auditOf(STAFF, paymentId);
      expectAudited(
        audit.find((r) => r.action === 'payment.reconcile.read'),
        'the authorization answer was lost',
      );
      const confirmed = audit.find((r) => r.action === 'payment.reconcile.confirm');
      expectAudited(confirmed, 'the provider record shows the hold');
      expect(confirmed?.before_summary).toMatchObject({ state: 'AUTHORIZATION_PENDING' });
      expect(confirmed?.after_summary).toMatchObject({
        state: 'AUTHORIZED',
        confirmed_by_user_id: STAFF,
      });
    });

    test('a reconciliation mismatch (another amount than asked): its item cannot be closed while nothing moves the payment (box 4)', async () => {
      const job = seedJob(world);
      const { paymentId, followUp } = await askAuthorization(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor + 1n));
      expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'RECONCILIATION' });
      const [item] = await rows<{ id: string; version: number }>(
        'SELECT id, version FROM commerce.reconciliation_items WHERE payment_id = $1',
        [paymentId],
      );
      if (item === undefined) throw new Error('no item');
      const resolve = () =>
        inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'the provider amount was checked and the hold voided at the provider',
            expectedVersion: item.version,
          }),
        );
      // the refused fact resolves the call: only ResolveReconciliationItem reaches the item
      expect((await staffView(paymentId)).intents).toEqual([
        expect.objectContaining({ resolution: 'RECONCILIATION' }),
      ]);
      expect((await staffView(paymentId)).reconciliation_items).toEqual([
        expect.objectContaining({ kind: 'PROVIDER_FACT_REFUSED', status: 'OPEN' }),
      ]);
      const before = await staffView(paymentId);
      const refused = await appRejection(resolve());
      expect(refused.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(refused.details).toMatchObject({ reason: 'REQUEST_STUCK' });
      // the refusal writes nothing: the staff list keeps showing the item, and nothing was audited
      expect(await staffView(paymentId)).toEqual(before);
      expect(
        (await auditOf(STAFF, paymentId)).filter(
          (r) => r.action === 'payment.reconciliation-item.resolve',
        ),
      ).toEqual([]);
    });

    test('a failed payout release: its item cannot be closed while no command moves the payout (G-COM-005-9)', async () => {
      const payout = await heldPayout();
      const released = await askRelease(payout.id);
      if (released.followUp === undefined) throw new Error('no follow-up');
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      const outcome = await app.payoutCalls.advance(released.followUp);
      if (outcome.kind !== 'RECONCILIATION') throw new Error('no item');
      const refused = await appRejection(
        inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId: payout.paymentId,
            reconciliationItemId: outcome.reconciliationItemId,
            reason: 'the payee account was not ready',
            expectedVersion: 1,
          }),
        ),
      );
      expect(refused.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(refused.details).toMatchObject({ reason: 'PAYOUT_STUCK' });
      // the refusal writes nothing: the item stays open and no audit row says it was closed
      expect((await staffView(payout.paymentId)).reconciliation_items).toEqual([
        expect.objectContaining({ id: outcome.reconciliationItemId, status: 'OPEN' }),
      ]);
      expect(
        (await auditOf(STAFF, payout.paymentId)).filter(
          (r) => r.action === 'payment.reconciliation-item.resolve',
        ),
      ).toEqual([]);
      expectAudited(
        (await auditOf(OTHER_STAFF, payout.id)).find((r) => r.action === 'payout.release'),
        'test release by the named person',
      );
      expect((await payoutNow(payout.id)).state).toBe('RELEASE_PENDING');
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('a refund request: the staff refund is audited with the person, the reason, before and after', async () => {
      const job = seedJob(world);
      const paymentId = await captured(job);
      world.policies.set(REFUND, { version: 1, values: { staffRefundsAllowed: true } });
      await askRefund(paymentId, 'the homeowner asked for part of the charge back');
      const row = (await auditOf(STAFF, paymentId)).find((r) => r.action === 'payment.refund');
      expectAudited(row, 'the homeowner asked for part of the charge back');
      expect(row?.before_summary).toMatchObject({ state: 'CAPTURED' });
    });
  });
});
