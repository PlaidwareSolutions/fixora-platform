import { randomUUID } from 'node:crypto';

import { basisPoints } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import type { AppError } from '@fixora/platform-errors';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  callPaymentProvider,
  readPaymentCall,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
  listOwnAnswers,
  payoutReadOfId,
} from '@fixora/platform-payments';
import {
  type ScriptedOutcome,
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  lapseTestPaymentCall,
  setTestPaymentCall,
  recordTestWebhookReceipt,
  verifiedPaymentWebhook,
  keepLateTestAnswer,
  nameInFirstTestAnswer,
  keptCallAnswers,
  dropFirstTestAnswer,
  rewriteCallAnswer,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type {
  CommerceApplication,
  CommerceOutboxEventInput,
  PayoutCommandResult,
  PayoutFollowUp,
} from '../../contracts/application.js';
import type { Payout } from '../../domain/aggregates/model.js';
import type { PayeeBlockState } from '../ports/ports.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  PROVIDER,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { payoutFailureConfirmed, stuckBasis } from './payout-stuck.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { itemSettlementRepository } from '../../infrastructure/repositories/item-settlement-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import {
  payeeReferenceRepository,
  payoutReleaseIntentRepository,
} from '../../infrastructure/repositories/payout-release-repository.js';
import { payoutOutcomeReviewRepository } from '../../infrastructure/repositories/payout-outcome-repository.js';
import { payoutRepository } from '../../infrastructure/repositories/payout-repository.js';
import {
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/records-repositories.js';
import {
  closeAlert,
  KINDS_OF_A_PAYMENT,
  peopleAskedFor,
  putAway,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type World,
  composeFor,
  newWorld,
  person,
  racedDatabase,
  usd,
  asCarriedOver,
  keptByOldVersion,
  failingDatabase,
  failingReads,
  pausedAfterAnswer,
  sweepLater,
  seenUnpaid,
  seedPayeeReference,
  SETTLER,
} from './application.test-support.js';
import { COMMERCE_AGGREGATE_OPERATION_RETENTION, RETENTION_EXPIRY_ACTOR_ID } from './retention.js';

/**
 * FIX-COM-002 Part 3 on a real PostgreSQL with the scripted provider (plan P3-3; OD-W6-07 option A,
 * founder round 34): a payout is eligible once the work is complete with no open claim, no open
 * dispute, no risk hold and an active payee; a person evaluates it and a person releases it, and
 * nothing releases on its own. The release records its intent before any call (ADR-0019 PC-4) and
 * the call runs after the commit. Payouts are seeded through the repositories, because no command
 * creates one yet (G-COM-002-6). Every amount, rate and rule value is a test value: the rule version
 * below is a test version of `commerce.payout-release`, never a founder value.
 */
const RULE_POLICY = 'commerce.payout-release';
const TEST_RULE = { requireCustomerSignoff: false, reviewPeriodSeconds: 0 };
/** For a wait while another transaction is held open: a busy machine needs more than the default second. */
const WAITS = { timeout: 60_000 };
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const released = (status: 'SUCCEEDED' | 'DECLINED', minor: bigint) =>
  succeed({
    status,
    providerReference: `po_${randomUUID().slice(0, 8)}`,
    amount: usd(minor),
    occurredAt: PROVIDER_TIME,
  });

interface Seeded {
  readonly payout: Payout;
  readonly workOrderId: string;
  readonly payeeOrganizationId: string;
}

describe('FIX-COM-002 Part 3: payout evaluation and person-initiated release', () => {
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

  /** A captured payment with its fee split, its processing fee and a NOT_ELIGIBLE payout. */
  async function seedPayout(
    charge: { chargeReference?: string; payeeOrganizationId?: string } = {},
  ): Promise<Seeded> {
    return inTx(async (tx) => {
      const { payment, authorization, capture } = await createCapturedPayment(
        tx,
        usd(10_000n),
        charge,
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
      // the payment walks its legal path to CAPTURED (the repositories record children only)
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
      return {
        payout,
        workOrderId: payment.workOrderId,
        payeeOrganizationId: payment.payeeOrganizationId,
      };
    });
  }

  const completeWork = (seeded: Seeded) =>
    inTx((tx) =>
      consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId: randomUUID(),
        workOrderId: seeded.workOrderId,
        eventId: randomUUID(),
        occurredAt: new Date(world.now.getTime() - 3_600_000),
      }),
    );
  const recordPayee = (seeded: Seeded) =>
    inTx((tx) => seedPayeeReference(tx, seeded, fake.providers.provider));
  /** This person had a hand in setting up the company's account at the provider (OD-COM-002-06). */
  const setUpBy = (seeded: Seeded, userId: string) =>
    inTx((tx) =>
      payeeReferenceRepository.recordPayeeSetupPerson(tx, {
        payeeOrganizationId: seeded.payeeOrganizationId,
        provider: fake.providers.provider,
        userId,
        at: world.now,
      }),
    );
  /** The same, of someone who had already sent the company a payout: only possible before the rule existed. */
  const setUpBeforeRule = (seeded: Seeded, userId: string) =>
    inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await payeeReferenceRepository.recordPayeeSetupPerson(tx, {
        payeeOrganizationId: seeded.payeeOrganizationId,
        provider: fake.providers.provider,
        userId,
        at: world.now,
      });
    });
  const payerOf = async (seeded: Seeded): Promise<string> => {
    const payment = await inTx((tx) => paymentRepository.loadPayment(tx, seeded.payout.paymentId));
    return String(payment?.payerUserId);
  };
  const openClaim = (seeded: Seeded) =>
    inTx((tx) =>
      consumedFactRepository.placeClaimHold(tx, {
        claimId: randomUUID(),
        workOrderId: seeded.workOrderId,
        serviceRequestId: randomUUID(),
        eventId: randomUUID(),
        at: world.now,
      }),
    );
  const openDispute = (seeded: Seeded) =>
    inTx(async (tx) => {
      const payment = await paymentRepository.loadPayment(tx, seeded.payout.paymentId);
      if (payment === undefined) throw new Error('no payment');
      return paymentRepository.openDispute(tx, payment.id, payment.version, {
        amount: usd(1_000n),
        providerReference: `dp_${randomUUID().slice(0, 8)}`,
        openedAt: world.now,
      });
    });

  /** Every condition of option A holds, under the test rule version. */
  async function favourable(seeded?: Seeded): Promise<Seeded> {
    const s = seeded ?? (await seedPayout());
    world.policies.set(RULE_POLICY, { version: 1, values: TEST_RULE });
    world.risk.set(s.payeeOrganizationId, 'CLEAR');
    await completeWork(s);
    await recordPayee(s);
    return s;
  }

  const wayOut = async (id: string) => (await app.queries.getPayoutAsStaff(id)).way_out;
  const stuckStep = async (id: string) => (await app.queries.getPayoutAsStaff(id)).stuck_step;
  const preconditionOf = (error: unknown): unknown => (error as AppError).details?.precondition;
  const reasonOf = (error: unknown): unknown => (error as AppError).details?.reason;
  const payoutNow = async (id: string): Promise<Payout> => {
    const found = await inTx((tx) => payoutRepository.loadPayout(tx, id));
    if (found === undefined) throw new Error('no payout');
    return found;
  };
  const evaluate = async (id: string, actor = STAFF): Promise<PayoutCommandResult> => {
    const current = await payoutNow(id);
    return inTx((tx) =>
      app.commands.evaluatePayoutEligibility(tx, {
        actor: person(actor),
        payoutId: id,
        expectedVersion: current.version,
      }),
    );
  };
  const release = async (
    id: string,
    actor = OTHER_STAFF,
    application: CommerceApplication = app,
  ): Promise<PayoutCommandResult> => {
    const current = await payoutNow(id);
    return inTx((tx) =>
      application.commands.releasePayout(tx, {
        actor: person(actor),
        payoutId: id,
        expectedVersion: current.version,
        reason: 'test release',
      }),
    );
  };
  const retry = async (id: string, actor = OTHER_STAFF): Promise<PayoutCommandResult> => {
    const current = await payoutNow(id);
    return inTx((tx) =>
      app.commands.retryFailedPayout(tx, {
        actor: person(actor),
        payoutId: id,
        expectedVersion: current.version,
        reason: 'test retry',
      }),
    );
  };
  /**
   * Closes an item as staff do. The command refuses it while the payout is undecided (G-COM-005-19); the
   * item is then closed in the table, as items closed before that rule are. So these tests go on showing
   * that a closed item alone never lets a payout go out again.
   */
  const closeByHand = async (
    tx: Transaction,
    input: Parameters<CommerceApplication['commands']['resolveReconciliationItem']>[1],
  ): Promise<void> => {
    try {
      await closeAlert(app, tx, input);
    } catch (error) {
      if ((error as AppError).details?.reason !== 'PAYOUT_STUCK') throw error;
      const item = await reconciliationRepository.loadReconciliationItem(
        tx,
        String(input.reconciliationItemId),
      );
      if (item === undefined) throw error;
      await reconciliationRepository.resolveReconciliationItem(tx, {
        id: item.id,
        version: item.version,
        resolvedByUserId: (input.actor as { readonly userId: string }).userId,
        resolvedAt: world.now,
      });
    }
  };
  const followUpOf = (result: PayoutCommandResult): PayoutFollowUp => {
    if (result.followUp === undefined) throw new Error('the release named no follow-up');
    return result.followUp;
  };
  const held = async (payeeOrganizationId?: string): Promise<Seeded> => {
    const s = await favourable(
      payeeOrganizationId === undefined ? undefined : await seedPayout({ payeeOrganizationId }),
    );
    await evaluate(s.payout.id);
    expect((await payoutNow(s.payout.id)).state).toBe('HOLD');
    return s;
  };
  const intents = (payoutId: string) =>
    inTx((tx) => payoutReleaseIntentRepository.listReleaseIntents(tx, payoutId));

  describe('EvaluatePayoutEligibility (P3-D5)', () => {
    test('every condition holds: NOT_ELIGIBLE -> ELIGIBLE -> HOLD, each move handed over, one audit row', async () => {
      const s = await favourable();
      const result = await evaluate(s.payout.id);
      expect(result.outcome).toBe('changed');
      expect(result.data.eligibility).toEqual({
        eligible: true,
        reasons: [],
        rule: { policy_name: RULE_POLICY, policy_version: 1 },
      });
      expect(result.data.payout).toMatchObject({ state: 'HOLD', version: 3 });
      expect(world.recorded.flatMap((r) => r.records.map((x) => x.operation))).toEqual([
        'markPayoutEligible',
        'placePayoutHold',
      ]);
      expect(world.recorded.every((r) => r.actor.type === 'user' && r.actor.id === STAFF)).toBe(
        true,
      );
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === s.payout.id,
      );
      expect(audit.map((r) => r.action)).toEqual(['payout.eligibility.evaluate']);
      // nothing is released and no provider is asked
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('no active commerce.payout-release version: nothing is eligible (fail closed), nothing moves', async () => {
      const s = await favourable();
      world.policies.delete(RULE_POLICY);
      const result = await evaluate(s.payout.id);
      expect(result.outcome).toBe('unchanged');
      expect(result.data.eligibility).toEqual({
        eligible: false,
        reasons: ['RELEASE_RULE_UNCONFIGURED'],
        rule: null,
      });
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
      expect(world.recorded).toEqual([]);
    });

    // OD-W6-07 option A, condition by condition: each alone keeps the payout NOT_ELIGIBLE
    test.each([
      ['the work is not known complete', 'WORK_COMPLETION_UNKNOWN'],
      ['a claim is open', 'CLAIM_OPEN'],
      ['a dispute is recorded', 'DISPUTE_RECORDED'],
      ['the payee has a risk hold', 'RISK_HOLD_ACTIVE'],
      ['the risk hold cannot be read', 'RISK_HOLD_UNKNOWN'],
      ['the payee is not active', 'PAYEE_NOT_ACTIVE'],
    ] as const)('%s: not eligible (%s), nothing moves', async (_name, reason) => {
      const s = await seedPayout();
      world.policies.set(RULE_POLICY, { version: 1, values: TEST_RULE });
      world.risk.set(s.payeeOrganizationId, 'CLEAR');
      if (reason !== 'WORK_COMPLETION_UNKNOWN') await completeWork(s);
      if (reason !== 'PAYEE_NOT_ACTIVE') await recordPayee(s);
      if (reason === 'CLAIM_OPEN') await openClaim(s);
      if (reason === 'DISPUTE_RECORDED') await openDispute(s);
      if (reason === 'RISK_HOLD_ACTIVE') world.risk.set(s.payeeOrganizationId, 'BLOCKED');
      if (reason === 'RISK_HOLD_UNKNOWN') world.risk.set(s.payeeOrganizationId, 'UNKNOWN');
      const result = await evaluate(s.payout.id);
      expect(result.outcome).toBe('unchanged');
      expect(result.data.eligibility?.reasons).toContain(reason);
      expect(result.data.eligibility?.eligible).toBe(false);
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
      expect(world.recorded).toEqual([]);
    });

    // G-COM-004-3: a claim whose event never reached Commerce, as one opened before the consumers ran
    test.each([
      ['Trust & Risk knows an open claim Commerce never heard of', 'OPEN', 'CLAIM_OPEN'],
      ['Trust & Risk cannot say', 'UNKNOWN', 'CLAIM_STATUS_UNKNOWN'],
      ['the answer is not one of the three', 'none', 'CLAIM_STATUS_UNKNOWN'],
      ['the read fails', 'throws', 'CLAIM_STATUS_UNKNOWN'],
    ] as const)('%s: not eligible, nothing moves', async (_name, answer, reason) => {
      const s = await favourable();
      if (answer === 'throws') {
        world.claims.get = () => {
          throw new Error('decision pool closed');
        };
      } else world.claims.set(s.workOrderId, answer as never);
      const result = await evaluate(s.payout.id);
      expect(result.data.eligibility).toMatchObject({ eligible: false, reasons: [reason] });
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
    });

    test("G-COM-004-3: Commerce's own hold counts even when Trust & Risk says there is no claim", async () => {
      const s = await favourable();
      await openClaim(s);
      world.claims.set(s.workOrderId, 'NONE');
      expect((await evaluate(s.payout.id)).data.eligibility?.reasons).toEqual(['CLAIM_OPEN']);
    });

    test('no claims port composed: the claim status is unknown, never clear', async () => {
      const s = await favourable();
      const bare = composeFor(db(), world, fake.providers, { noClaimsPort: true });
      const current = await payoutNow(s.payout.id);
      const result = await inTx((tx) =>
        bare.commands.evaluatePayoutEligibility(tx, {
          actor: person(STAFF),
          payoutId: s.payout.id,
          expectedVersion: current.version,
        }),
      );
      expect(result.data.eligibility?.reasons).toEqual(['CLAIM_STATUS_UNKNOWN']);
    });

    test('no risk port composed: the risk hold is unknown, never clear', async () => {
      const s = await favourable();
      const bare = composeFor(db(), world, fake.providers, { noRiskPort: true });
      const current = await payoutNow(s.payout.id);
      const result = await inTx((tx) =>
        bare.commands.evaluatePayoutEligibility(tx, {
          actor: person(STAFF),
          payoutId: s.payout.id,
          expectedVersion: current.version,
        }),
      );
      expect(result.data.eligibility?.reasons).toEqual(['RISK_HOLD_UNKNOWN']);
    });

    test('a payout already held is not evaluated again; a stale version is refused', async () => {
      const s = await held();
      const error = await appRejection(evaluate(s.payout.id));
      expect(error.code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
      const fresh = await favourable();
      const stale = await appRejection(
        inTx((tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: person(STAFF),
            payoutId: fresh.payout.id,
            expectedVersion: 9,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
    });

    test('an unknown payout is COMMERCE_PAYOUT_NOT_FOUND', async () => {
      const error = await appRejection(
        inTx((tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: person(STAFF),
            payoutId: randomUUID(),
            expectedVersion: 1,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_PAYOUT_NOT_FOUND');
    });
  });

  describe('ReleasePayout (P3-D6, P3-D7)', () => {
    test('a person releases a held payout: the intent is recorded before any call, the call runs only in the advance', async () => {
      const s = await held();
      const asked = await release(s.payout.id);
      const followUp = followUpOf(asked);
      expect(asked.data.payout).toMatchObject({ state: 'RELEASE_PENDING' });
      expect(asked.data.request).toEqual({ operation_id: followUp.operationId, status: 'WAITING' });
      // record before send: the intent is committed and the provider has not been asked
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(await intents(s.payout.id)).toEqual([
        expect.objectContaining({
          operationId: followUp.operationId,
          payoutId: s.payout.id,
          amount: usd(8_700n),
          askedByUserId: OTHER_STAFF,
          resolution: null,
        }),
      ]);
      // requestPayoutRelease announces nothing
      expect(world.recorded.at(-1)?.records.map((r) => r.operation)).toEqual([
        'requestPayoutRelease',
      ]);
      expect(world.recorded.at(-1)?.actor).toEqual({ type: 'user', id: OTHER_STAFF });
      const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === s.payout.id,
      );
      expect(audit.map((r) => r.action)).toEqual(['payout.release']);

      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      const outcome = await app.payoutCalls.advance(followUp);
      expect(outcome.kind).toBe('APPLIED');
      expect(fake.scripts.createPayout.callCount).toBe(1);
      // the call record is keyed by the intent's operation id (PC-1) and carries the payout amount
      const recorded = await inTx((tx) => readPaymentCall(tx, followUp.operationId));
      expect(recorded).toMatchObject({
        status: 'SUCCEEDED',
        operation: 'createPayout',
        fact: { subject: 'PAYOUT_RELEASE', amount: usd(8_700n) },
      });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      expect(await intents(s.payout.id)).toEqual([
        expect.objectContaining({ resolution: 'APPLIED' }),
      ]);
      expect(world.recorded.at(-1)?.records.map((r) => r.operation)).toEqual([
        'confirmPayoutRelease',
      ]);
      // idempotent: a second advance answers the resolution and sends nothing
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.createPayout.callCount).toBe(1);
      const staff = await app.queries.getPayoutAsStaff(s.payout.id);
      expect(staff.state).toBe('RELEASED');
      expect(staff.release_requests).toEqual([
        expect.objectContaining({
          operation_id: followUp.operationId,
          resolution: 'APPLIED',
          // FIX-OPSW-008: what the provider answered, on the request
          provider_answer: {
            status: 'CONFIRMED',
            amount: { amount_minor: 8_700, currency: 'USD' },
            needs_confirmation: false,
          },
        }),
      ]);
    });

    test('FIX-OPSW-008: the payment lists its payout, and each release request says what the provider answered', async () => {
      // another payment's payout, older: it must not appear on this payment
      await held();
      const s = await held();
      const statuses = async () =>
        (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests.map(
          (r) => r.provider_answer.status,
        );
      const followUp = followUpOf(await release(s.payout.id));
      expect(await statuses()).toEqual(['NOT_ASKED']);
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      await app.payoutCalls.advance(followUp);
      expect(await statuses()).toEqual(['UNKNOWN']);
      const now = await payoutNow(s.payout.id);
      const payment = await app.queries.getPaymentAsStaff(s.payout.paymentId);
      expect(payment.payouts).toEqual([
        {
          id: s.payout.id,
          state: 'RELEASE_PENDING',
          version: now.version,
          amount: { amount_minor: 8_700, currency: 'USD' },
          state_changed_at: now.stateChangedAt.toISOString(),
        },
      ]);
      expect(payment.payouts_truncated).toBe(false);
      const { items } = await app.queries.listReconciliationItems('OPEN');
      expect(items).toContainEqual(
        expect.objectContaining({ payout_id: s.payout.id, payment_id: s.payout.paymentId }),
      );
    });

    test('a declined release fails the payout; nothing retries it', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(released('DECLINED', 8_700n));
      expect((await app.payoutCalls.advance(followUp)).kind).toBe('APPLIED');
      expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      expect(world.recorded.at(-1)?.records.map((r) => r.operation)).toEqual(['failPayoutRelease']);
      expect(fake.scripts.createPayout.callCount).toBe(1);
      const [asked] = (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests;
      expect(asked?.provider_answer).toEqual({
        status: 'DECLINED',
        amount: null,
        needs_confirmation: false,
      });
    });

    test('a call the provider did not take opens one item naming the payout and resolves the intent; a later replay answers that resolution', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      const outcome = await app.payoutCalls.advance(followUp);
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: true,
      });
      const items = await rows<{ payout_id: string; payment_id: string }>(
        'SELECT payout_id, payment_id FROM commerce.reconciliation_items WHERE payout_id = $1',
        [s.payout.id],
      );
      expect(items).toEqual([{ payout_id: s.payout.id, payment_id: s.payout.paymentId }]);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      // PR #579 HIGH review, finding 5: the intent is resolved, so the replay stops at its
      // resolution; the stopped-advance replay below is what proves no re-send of an open intent
      expect(await app.payoutCalls.advance(followUp, { noResend: true })).toEqual({
        kind: 'RESOLVED',
        resolution: 'RECONCILIATION',
      });
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('a replayed key whose first advance stopped after a call the provider did not take never re-sends it', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      // the first advance sent the call and stopped before applying its answer (a crash, a deadline)
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      await runWithContext({ correlation_id: randomUUID() }, () =>
        callPaymentProvider(
          db(),
          fake.providers,
          {
            operation: 'createPayout',
            input: {
              operationId: followUp.operationId,
              payeeReference: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
              amount: usd(8_700n),
            },
          },
          { correlationId: randomUUID(), cancellation: NEVER_CANCELLED },
        ),
      );
      expect(fake.scripts.createPayout.callCount).toBe(1);
      expect(await intents(s.payout.id)).toEqual([expect.objectContaining({ resolution: null })]);
      const outcome = await app.payoutCalls.advance(followUp, { noResend: true });
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
      });
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('an unknown outcome opens one item and leaves the intent open for a person', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      const outcome = await app.payoutCalls.advance(followUp);
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
        resolved: false,
      });
      expect(await intents(s.payout.id)).toEqual([
        expect.objectContaining({
          resolution: null,
          reconciliationItemId: expect.any(String) as unknown,
        }),
      ]);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
    });

    test('FIX-COM-004 Part 4: a release replayed after its key was deleted pays nothing more', async () => {
      const s = await held();
      const version = (await payoutNow(s.payout.id)).version;
      const ask = (expectedVersion: number) =>
        inTx((tx) =>
          app.commands.releasePayout(tx, {
            actor: person(STAFF),
            payoutId: s.payout.id,
            expectedVersion,
            reason: 'test release',
          }),
        );
      fake.scripts.createPayout.script(
        released('SUCCEEDED', 8_700n),
        released('SUCCEEDED', 8_700n),
      );
      const followUp = followUpOf(await ask(version));
      expect((await app.payoutCalls.advance(followUp)).kind).toBe('APPLIED');
      const after = await payoutNow(s.payout.id);
      // the retention job, 31 days on: every key of this domain is gone
      const asOf = new Date(Date.now() + 31 * 86_400_000);
      await inTx((tx) =>
        COMMERCE_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: { type: 'system', id: RETENTION_EXPIRY_ACTOR_ID },
          asOf,
          cutoff: new Date(asOf.getTime() - 30 * 86_400_000),
          batchSize: 1000,
        }),
      );
      expect(
        await rows('SELECT 1 FROM commerce.aggregate_operations WHERE aggregate_id = $1', [
          s.payout.id,
        ]),
      ).toEqual([]);
      // the same request again; the same one naming today's version; the same operation again
      expect((await appRejection(ask(version))).code).toBe('VERSION_CONFLICT');
      expect((await appRejection(ask(after.version))).code).toBe(
        'COMMERCE_INVALID_STATE_TRANSITION',
      );
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.createPayout.callCount).toBe(1);
      expect(await payoutNow(s.payout.id)).toEqual(after);
    });

    test('FIX-COM-002 Part 15: the id was claimed with another request (MISMATCH): one item, the request closed, nothing sent under it', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      // a defect elsewhere: the same id already carries a request for another amount
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'createPayout',
          input: {
            operationId: followUp.operationId,
            payeeReference: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
            amount: usd(1n),
          },
        },
        { correlationId: 'defect', cancellation: NEVER_CANCELLED },
      );
      expect(await app.payoutCalls.advance(followUp)).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_CALL_MISMATCH',
        resolved: true,
      });
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'RESOLVED',
        resolution: 'RECONCILIATION',
      });
      expect(
        await rows('SELECT kind, status FROM commerce.reconciliation_items WHERE payout_id = $1', [
          s.payout.id,
        ]),
      ).toEqual([{ kind: 'PROVIDER_CALL_MISMATCH', status: 'OPEN' }]);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    // PR #579 HIGH review, finding 1: the first send re-reads the rule and the facts just before it
    test('a claim opened after the release committed (its after-commit advance never ran): a replay sends nothing and opens one item', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      // the after-commit step is skipped (a crash after the commit); a claim is opened meanwhile
      await openClaim(s);
      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      const outcome = await app.payoutCalls.advance(followUp, { noResend: true });
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(await inTx((tx) => readPaymentCall(tx, followUp.operationId))).toBeUndefined();
      const items = await rows<{ id: string; kind: string }>(
        'SELECT id, kind FROM commerce.reconciliation_items WHERE payout_id = $1',
        [s.payout.id],
      );
      expect(items).toEqual([
        { id: expect.any(String) as unknown, kind: 'PROVIDER_CALL_NOT_SENT' },
      ]);
      expect(await intents(s.payout.id)).toEqual([
        expect.objectContaining({
          resolution: 'RECONCILIATION',
          reconciliationItemId: items[0]?.id,
        }),
      ]);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      // a further advance answers the resolution and still sends nothing
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'RESOLVED',
        resolution: 'RECONCILIATION',
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
    });

    test.each([
      ['a dispute', 'dispute'],
      ['a risk hold', 'risk'],
      ['a claim only Trust & Risk knows', 'claim'],
    ] as const)(
      '%s recorded after the release committed: the advance sends nothing',
      async (_n, what) => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        if (what === 'dispute') await openDispute(s);
        else if (what === 'claim') world.claims.set(s.workOrderId, 'OPEN');
        else world.risk.set(s.payeeOrganizationId, 'BLOCKED');
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect(await app.payoutCalls.advance(followUp)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
      },
    );

    // FIX-COM-002 P3-7: two advances of one release overlap (the after-commit step and a replay)
    describe('two overlapping advances: a sent payout is never closed as not sent (P3-7)', () => {
      const deferred = <T = void>() => {
        let resolve: (value: T) => void = () => undefined;
        const promise = new Promise<T>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      };
      /** The same scripted provider, its `createPayout` paused once entered until `gate` opens. */
      const paused = (entered: () => void, gate: Promise<void>) =>
        registerPaymentProviders({
          gateway: fake.gateway,
          payouts: {
            ...fake.payouts,
            createPayout: async (input, context) => {
              entered();
              await gate;
              return fake.payouts.createPayout(input, context);
            },
          },
        });
      /**
       * The payee's risk state as the port answers it: the first read runs `first`; every later
       * read answers `later`.
       */
      function riskReads(
        s: Seeded,
        first: () => Promise<PayeeBlockState>,
        later: PayeeBlockState,
      ): void {
        let reads = 0;
        const get = world.risk.get.bind(world.risk);
        world.risk.get = ((id: string) => {
          if (id !== s.payeeOrganizationId) return get(id);
          reads += 1;
          return reads === 1 ? first() : later;
        }) as never;
      }

      test('A claims and sends while B finds a risk hold: B leaves the intent open and A applies its answer', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        const bChecking = deferred();
        const aSending = deferred();
        const gate = deferred();
        const sender = composeFor(db(), world, paused(aSending.resolve, gate.promise));
        // B reads first; while it reads, A finds the payout eligible, claims and sends; then B finds
        // a risk hold, with A's call in flight
        riskReads(
          s,
          async () => {
            bChecking.resolve();
            await aSending.promise;
            return 'BLOCKED';
          },
          'CLEAR',
        );
        const a = (async () => {
          await bChecking.promise;
          return sender.payoutCalls.advance(followUp);
        })();
        const b = await app.payoutCalls.advance(followUp, { noResend: true });
        expect(b).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
        expect(await intents(s.payout.id)).toEqual([
          expect.objectContaining({ resolution: null, reconciliationItemId: null }),
        ]);
        gate.resolve();
        expect((await a).kind).toBe('APPLIED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect(await intents(s.payout.id)).toEqual([
          expect.objectContaining({ resolution: 'APPLIED', reconciliationItemId: null }),
        ]);
        expect(
          await rows('SELECT id FROM commerce.reconciliation_items WHERE payout_id = $1', [
            s.payout.id,
          ]),
        ).toEqual([]);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('B closes the intent while A is about to send: the claim sees it closed and nothing is sent', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        const aChecking = deferred();
        const b = (async () => {
          await aChecking.promise;
          return app.payoutCalls.advance(followUp, { noResend: true });
        })();
        // A reads first and finds the payout eligible, but only answers once B has closed the intent
        riskReads(
          s,
          async () => {
            aChecking.resolve();
            await b;
            return 'CLEAR';
          },
          'BLOCKED',
        );
        const a = await app.payoutCalls.advance(followUp);
        expect(await b).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(a).toEqual({ kind: 'RESOLVED', resolution: 'RECONCILIATION' });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, followUp.operationId))).toBeUndefined();
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      });
    });

    test('eligibility that cannot be read just before the send: nothing is sent, the item waits with the intent open; once readable and eligible the ask is sent', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      const get = world.policies.get.bind(world.policies);
      world.policies.get = () => {
        throw new Error('policy store down');
      };
      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      let outcome;
      try {
        outcome = await app.payoutCalls.advance(followUp);
      } finally {
        world.policies.get = get;
      }
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: false,
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(await intents(s.payout.id)).toEqual([expect.objectContaining({ resolution: null })]);
      // the same ask, re-checked and still eligible, is sent once; the open item is kept, not doubled
      expect((await app.payoutCalls.advance(followUp, { noResend: true })).kind).toBe('APPLIED');
      expect(fake.scripts.createPayout.callCount).toBe(1);
      const items = await rows<{ id: string }>(
        'SELECT id FROM commerce.reconciliation_items WHERE payout_id = $1',
        [s.payout.id],
      );
      expect(items).toHaveLength(1);
    });

    // G-COM-004-3 review: no answer just before the send is not a reason to end the request
    test.each([
      ['no answer about claims', 'claim'],
      ['no answer about a risk hold', 'risk'],
    ] as const)(
      '%s just before the send: nothing is sent, a person has one item, the request stays open and is sent once Trust & Risk answers',
      async (_n, what) => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        const answers = (known: boolean) => {
          if (what === 'claim') world.claims.set(s.workOrderId, known ? 'NONE' : 'UNKNOWN');
          else world.risk.set(s.payeeOrganizationId, known ? 'CLEAR' : 'UNKNOWN');
        };
        answers(false);
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        // asked twice while there is no answer: still nothing sent, and still one item
        for (let n = 0; n < 2; n += 1) {
          expect(await app.payoutCalls.advance(followUp, { noResend: true })).toMatchObject({
            kind: 'RECONCILIATION',
            reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
            resolved: false,
          });
        }
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await intents(s.payout.id)).toEqual([expect.objectContaining({ resolution: null })]);
        answers(true);
        expect((await app.payoutCalls.advance(followUp, { noResend: true })).kind).toBe('APPLIED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect(
          await rows('SELECT id FROM commerce.reconciliation_items WHERE payout_id = $1', [
            s.payout.id,
          ]),
        ).toHaveLength(1);
      },
    );

    test('no answer about claims, and a dispute: the dispute decides, so the request is closed and nothing is sent', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      await openDispute(s);
      world.claims.set(s.workOrderId, 'UNKNOWN');
      expect(await app.payoutCalls.advance(followUp)).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.createPayout.callCount).toBe(0);
    });

    // PR #579 HIGH review, finding 2: a payout item is not closed by hand while its intent is open
    test('ResolveReconciliationItem refuses a payout item while its release intent is open', async () => {
      const resolveItem = (paymentId: string, itemId: string) =>
        inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: itemId,
            reason: 'checked on the provider side',
            expectedVersion: 1,
          }),
        );
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      const unknown = await app.payoutCalls.advance(followUp);
      if (unknown.kind !== 'RECONCILIATION') throw new Error('setup: no item');
      expect(unknown.resolved).toBe(false);
      const recordedOperation = await rows<{ operation_id: string }>(
        'SELECT operation_id FROM commerce.reconciliation_item_operations WHERE reconciliation_item_id = $1',
        [unknown.reconciliationItemId],
      );
      expect(recordedOperation).toEqual([{ operation_id: followUp.operationId }]);
      const open = await appRejection(
        resolveItem(s.payout.paymentId, unknown.reconciliationItemId),
      );
      expect(open.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(open.details).toMatchObject({ reason: 'INTENT_OPEN' });
    });

    test('the release re-evaluates: a claim opened after the hold refuses it, and nothing is written', async () => {
      const s = await held();
      await openClaim(s);
      const before = await payoutNow(s.payout.id);
      const error = await appRejection(release(s.payout.id));
      expect(error.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      expect(await payoutNow(s.payout.id)).toEqual(before);
      expect(await intents(s.payout.id)).toEqual([]);
      expect(fake.scripts.createPayout.callCount).toBe(0);
    });

    test('a risk hold placed after the hold refuses the release', async () => {
      const s = await held();
      world.risk.set(s.payeeOrganizationId, 'BLOCKED');
      expect((await appRejection(release(s.payout.id))).code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('a payout never evaluated is not released (no path skips the hold)', async () => {
      const s = await favourable();
      const error = await appRejection(release(s.payout.id));
      expect(error.code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('no payout provider composed: refused before anything is written', async () => {
      const s = await held();
      const bare = composeFor(db(), world, undefined);
      const before = await payoutNow(s.payout.id);
      const error = await appRejection(release(s.payout.id, OTHER_STAFF, bare));
      expect(error.code).toBe('COMMERCE_PROVIDER_NOT_CONFIGURED');
      expect(await payoutNow(s.payout.id)).toEqual(before);
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('a member of the payee company cannot release its own payout (OD-COM-002-03 placeholder)', async () => {
      const s = await held();
      const member = randomUUID();
      world.memberships.set(member, [s.payeeOrganizationId]);
      const error = await appRejection(release(s.payout.id, member));
      expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('the homeowner who pays for the job, also a staff member, cannot release its payout', async () => {
      const s = await held();
      const error = await appRejection(release(s.payout.id, await payerOf(s)));
      expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('whoever set up the company’s account cannot release its payout; another person can (OD-COM-002-06)', async () => {
      const s = await held();
      await setUpBy(s, OTHER_STAFF);
      // twice is as once
      await setUpBy(s, OTHER_STAFF);
      const error = await appRejection(release(s.payout.id, OTHER_STAFF));
      expect(error).toMatchObject({
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'PAYEE_SET_UP_BY_YOU' },
      });
      expect(await intents(s.payout.id)).toEqual([]);
      expect((await payoutNow(s.payout.id)).state).toBe('HOLD');
      // the page says so before anybody presses
      expect((await app.queries.getPayoutAsStaff(s.payout.id)).set_up_by_user_ids).toEqual([
        OTHER_STAFF,
      ]);
      // another company's account does not count
      await setUpBy({ ...s, payeeOrganizationId: randomUUID() }, STAFF);
      expect((await release(s.payout.id, STAFF)).outcome).toBe('changed');
      expect(await intents(s.payout.id)).toHaveLength(1);
    });

    test('the database itself refuses such a release, and keeps who set it up for good', async () => {
      const s = await held();
      await setUpBy(s, OTHER_STAFF);
      const asked = followUpOf(await release(s.payout.id, STAFF));
      const refused = async (sql: string, params: readonly string[] = []) => {
        const error: unknown = await inTx((tx) => tx.query(sql, params)).catch((e: unknown) => e);
        const { cause } = error as { cause?: { constraint?: string } };
        return cause?.constraint ?? String(error);
      };
      expect(
        await refused(
          `INSERT INTO commerce.payout_release_intents
             (operation_id, payout_id, currency, amount_minor, payee_organization_id, provider,
              payee_provider_reference_id, rule_policy_name, rule_policy_version, asked_by_user_id,
              asked_at, resolution, resolved_at)
           SELECT gen_random_uuid(), payout_id, currency, amount_minor, payee_organization_id, provider,
                  payee_provider_reference_id, rule_policy_name, rule_policy_version, $2, asked_at,
                  'APPLIED', asked_at
             FROM commerce.payout_release_intents WHERE operation_id = $1`,
          [asked.operationId, OTHER_STAFF],
        ),
      ).toContain('payout_release_by_another_person');
      for (const change of [
        'DELETE FROM commerce.payee_setup_people',
        'UPDATE commerce.payee_setup_people SET first_at = now()',
        'TRUNCATE commerce.payee_setup_people',
      ]) {
        expect(await refused(change)).toMatch(/append|constraint|reject/i);
      }
    });

    describe('OD-COM-002-06, the other order: sent first, set up afterwards', () => {
      const NEXT = 'https://provider.example/setup/next';
      const setupApp = () =>
        composeFor(db(), world, fake.providers, {
          payeeCompanies: { contractorExists: () => Promise.resolve(true) },
        });
      /** The command itself: another setup address for the company of this payout. */
      const askAddress = (s: Seeded, userId: string) =>
        runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
          setupApp().payeeOnboarding.renewAddress({
            actor: person(userId),
            payeeOrganizationId: s.payeeOrganizationId,
            reason: 'the address ran out',
          }),
        );
      const addressAnswers = () => {
        fake.scripts.getPayeeStatus.script(
          succeed({ status: 'PENDING', occurredAt: PROVIDER_TIME }),
        );
        fake.scripts.createOnboardingAddress.script(
          succeed({ url: NEXT, expiresAt: new Date('2027-01-01T00:00:00.000Z') }),
        );
      };
      const sentByYou = {
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'PAYOUT_SENT_BY_YOU' },
      };
      const setUpByYou = {
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'PAYEE_SET_UP_BY_YOU' },
      };
      const people = async (s: Seeded) =>
        (await app.queries.getPayoutAsStaff(s.payout.id)).set_up_by_user_ids;
      const waiting = () =>
        vi.waitUntil(
          async () =>
            (
              await rows(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory' AND query LIKE '%lock_payee_people%'",
              )
            ).length > 0,
          { timeout: 30_000, interval: 20 },
        );

      test('whoever released a payout gets no setup address of the company, before and after it is paid; another person does', async () => {
        const s = await held();
        const asked = followUpOf(await release(s.payout.id));
        expect(await appRejection(askAddress(s, OTHER_STAFF))).toMatchObject(sentByYou);
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
        // the send itself may ask for the account's status (G-COM-002-7); the refusal asks for nothing
        const statusAsked = fake.scripts.getPayeeStatus.callCount;
        expect(await appRejection(askAddress(s, OTHER_STAFF))).toMatchObject(sentByYou);
        expect(fake.scripts.getPayeeStatus.callCount).toBe(statusAsked);
        expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
        // nobody was kept
        expect(await people(s)).toEqual([]);
        addressAnswers();
        expect((await askAddress(s, STAFF)).onboarding.url).toBe(NEXT);
        expect(await people(s)).toEqual([STAFF]);
      });

      test('the database refuses it for the releaser and the repeater, whatever command writes it', async () => {
        const s = await held();
        const asked = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
        await app.payoutCalls.advance(asked);
        const [repeater, another] = [randomUUID(), randomUUID()];
        await rows(
          `INSERT INTO commerce.payout_release_repeats
             (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
              after_attempt)
           VALUES ($1, 1, $2, $3, now(), 1) RETURNING id`,
          [asked.operationId, OTHER_STAFF, repeater],
        );
        for (const by of [OTHER_STAFF, repeater]) {
          await expect(
            rows(
              `INSERT INTO commerce.payee_setup_people
                 (payee_organization_id, provider, user_id, first_at)
               VALUES ($1, $2, $3, now()) RETURNING user_id`,
              [s.payeeOrganizationId, fake.providers.provider, by],
            ),
          ).rejects.toMatchObject({ cause: { constraint: 'payee_setup_by_another_person' } });
          expect(await appRejection(askAddress(s, by))).toMatchObject(sentByYou);
        }
        await setUpBy(s, another);
        expect(await people(s)).toEqual([another]);
      });

      test('two open transactions, the release first: the setup waits for it and is refused', async () => {
        const s = await held();
        const { version } = await payoutNow(s.payout.id);
        const written = Promise.withResolvers<undefined>();
        const gate = Promise.withResolvers<undefined>();
        const releasing = inTx(async (tx) => {
          const result = await app.commands.releasePayout(tx, {
            actor: person(OTHER_STAFF),
            payoutId: s.payout.id,
            expectedVersion: version,
            reason: 'test release',
          });
          written.resolve(undefined);
          await gate.promise;
          return result;
        });
        await written.promise;
        const setup = appRejection(askAddress(s, OTHER_STAFF));
        try {
          await waiting();
        } finally {
          gate.resolve(undefined);
        }
        expect((await releasing).outcome).toBe('changed');
        expect(await setup).toMatchObject(sentByYou);
        expect(await people(s)).toEqual([]);
      });

      test('two open transactions, the setup first: the release waits for it and is refused', async () => {
        const s = await held();
        const written = Promise.withResolvers<undefined>();
        const gate = Promise.withResolvers<undefined>();
        const setup = inTx(async (tx) => {
          await payeeReferenceRepository.recordPayeeSetupPerson(tx, {
            payeeOrganizationId: s.payeeOrganizationId,
            provider: fake.providers.provider,
            userId: OTHER_STAFF,
            at: world.now,
          });
          written.resolve(undefined);
          await gate.promise;
        });
        await written.promise;
        const releasing = appRejection(release(s.payout.id, OTHER_STAFF));
        try {
          await waiting();
        } finally {
          gate.resolve(undefined);
        }
        await setup;
        expect(await releasing).toMatchObject(setUpByYou);
        expect(await intents(s.payout.id)).toEqual([]);
      });

      test('one who is both, from before this rule: nothing is sent, a person is told, and another person sends it', async () => {
        const s = await held();
        const asked = followUpOf(await release(s.payout.id));
        await setUpBeforeRule(s, OTHER_STAFF);
        expect(await app.payoutCalls.advance(asked)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        const again = async (userId: string) => {
          const { version } = await payoutNow(s.payout.id);
          return inTx((tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(userId),
              payoutId: s.payout.id,
              expectedVersion: version,
              reason: 'another person sends it',
            }),
          );
        };
        expect(await appRejection(again(OTHER_STAFF))).toMatchObject(setUpByYou);
        const next = followUpOf(await again(STAFF));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test('the releaser counts as one who set it up after the last check: the claim itself looks again and sends nothing', async () => {
        const s = await held();
        const asked = followUpOf(await release(s.payout.id));
        let claimed = false;
        const raced = composeFor(
          racedDatabase(db(), /^INSERT INTO (?!commerce\.)/, async () => {
            if (claimed) return;
            claimed = true;
            // still open here: the check before the claim had let it through
            expect((await intents(s.payout.id))[0]?.resolution).toBeNull();
            await setUpBeforeRule(s, OTHER_STAFF);
          }),
          world,
          fake.providers,
        );
        expect(await raced.payoutCalls.advance(asked)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(claimed).toBe(true);
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, asked.operationId))).toBeUndefined();
      });
    });

    test('a system actor is refused: only a person asks', async () => {
      const s = await held();
      const current = await payoutNow(s.payout.id);
      await expect(
        inTx((tx) =>
          app.commands.releasePayout(tx, {
            actor: { type: 'system', id: 'commerce.provider-answer' },
            payoutId: s.payout.id,
            expectedVersion: current.version,
            reason: 'automatic',
          }),
        ),
      ).rejects.toThrow();
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('a reason is required', async () => {
      const s = await held();
      const current = await payoutNow(s.payout.id);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.releasePayout(tx, {
            actor: person(OTHER_STAFF),
            payoutId: s.payout.id,
            expectedVersion: current.version,
            reason: ' ',
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_REQUEST_INVALID');
    });

    test('the intents table refuses a change of the ask and a delete', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      const constraint = async (sql: string): Promise<unknown> => {
        try {
          await rows(sql, [followUp.operationId]);
          return undefined;
        } catch (error) {
          return (error as { cause?: { constraint?: string } }).cause?.constraint ?? error;
        }
      };
      expect(
        await constraint(
          'UPDATE commerce.payout_release_intents SET amount_minor = 1 WHERE operation_id = $1',
        ),
      ).toBe('payout_release_intents_ask_fixed');
      expect(
        await constraint('DELETE FROM commerce.payout_release_intents WHERE operation_id = $1'),
      ).toBeDefined();
      expect(await intents(s.payout.id)).toHaveLength(1);
    });
  });

  // PR #579 HIGH review, finding 4: one release intent per payout
  test('the intents table refuses a second open ask for the same payout', async () => {
    const s = await held();
    const followUp = followUpOf(await release(s.payout.id));
    let constraint: unknown;
    try {
      // the same ask copied under a new operation id
      await rows(
        `INSERT INTO commerce.payout_release_intents
           (operation_id, payout_id, currency, amount_minor, payee_organization_id, provider,
            payee_provider_reference_id, rule_policy_name, rule_policy_version, asked_by_user_id,
            asked_at)
         SELECT $2, payout_id, currency, amount_minor, payee_organization_id, provider,
                payee_provider_reference_id, rule_policy_name, rule_policy_version,
                asked_by_user_id, asked_at
           FROM commerce.payout_release_intents WHERE operation_id = $1`,
        [followUp.operationId, randomUUID()],
      );
    } catch (error) {
      constraint = (error as { cause?: { constraint?: string } }).cause?.constraint ?? error;
    }
    // migration 0144: one OPEN ask per payout (a resolved ask may be followed by a retry's)
    expect(constraint).toBe('payout_release_intents_open_payout_key');
    expect(await intents(s.payout.id)).toHaveLength(1);
  });

  describe('the payout events through the outbox writer (P3-D9)', () => {
    test('evaluate and a confirmed release append ELIGIBLE, HELD and RELEASED in their own transactions; the ask appends nothing', async () => {
      const appended: CommerceOutboxEventInput[] = [];
      const withOutbox = composeFor(db(), world, fake.providers, {
        outbox: {
          async append(tx, input) {
            await tx.query('SELECT 1');
            appended.push(input);
            return input;
          },
        },
      });
      const s = await favourable();
      const current = await payoutNow(s.payout.id);
      await inTx((tx) =>
        withOutbox.commands.evaluatePayoutEligibility(tx, {
          actor: person(STAFF),
          payoutId: s.payout.id,
          expectedVersion: current.version,
        }),
      );
      expect(appended.map((e) => e.event_type)).toEqual([
        'fixora.commerce.payout_eligible',
        'fixora.commerce.payout_held',
      ]);
      const asked = await release(s.payout.id, OTHER_STAFF, withOutbox);
      expect(appended).toHaveLength(2);
      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      await withOutbox.payoutCalls.advance(followUpOf(asked));
      expect(appended.map((e) => e.event_type)).toEqual([
        'fixora.commerce.payout_eligible',
        'fixora.commerce.payout_held',
        'fixora.commerce.payout_released',
      ]);
      const [eligible, , releasedEvent] = appended;
      expect(eligible).toMatchObject({
        aggregate_type: 'Payout',
        aggregate_id: s.payout.id,
        actor_type: 'user',
        actor_id: STAFF,
        payload: {
          payout_id: s.payout.id,
          payment_id: s.payout.paymentId,
          payee_organization_id: s.payeeOrganizationId,
          amount: { amount_minor: 8700, currency: 'USD' },
          payout_state: 'ELIGIBLE',
        },
      });
      // exactly the schema's five fields (additionalProperties: false)
      expect(Object.keys(releasedEvent?.payload ?? {}).sort()).toEqual([
        'amount',
        'payee_organization_id',
        'payment_id',
        'payout_id',
        'payout_state',
      ]);
      // the provider's answer is applied under the system actor (P3-D13)
      expect(releasedEvent).toMatchObject({
        actor_type: 'system',
        payload: { payout_state: 'RELEASED' },
      });
    });
  });

  describe('Part 5 (G-COM-002-8): a payout fact from a verified webhook', () => {
    const EVENT_TIME = new Date('2026-11-27T10:05:00.000Z');
    const WEBHOOK_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-webhook'];

    interface Report {
      readonly subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID';
      readonly outcome: 'CONFIRMED' | 'DECLINED';
      readonly providerReference: string | null;
      readonly amountMinor?: bigint | null;
      readonly operationId?: string | null;
      /** What the payout's own data names, and the account the event came from. */
      readonly named?: { readonly request: string; readonly account: string };
      /** The account the event came from, when the payout's data names nothing. */
      readonly account?: string;
      readonly occurredAt?: Date;
    }
    /** The route's two steps: the fact read, then Commerce's record. */
    async function recordReport(tx: Transaction, data: Report) {
      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: data.subject,
          outcome: data.outcome,
          providerReference: data.providerReference,
          amount: data.amountMinor === null ? null : usd(data.amountMinor ?? 8_700n),
          operationId: data.operationId ?? null,
          ...(data.named === undefined ? {} : { named: data.named }),
          ...(data.account === undefined ? {} : { payoutAccount: data.account }),
          occurredAt: data.occurredAt ?? EVENT_TIME,
        }),
      );
      // the platform receipt the route writes first; the sweep restores a kept fact only with it
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      const outcome = await app.providerWebhooks.record(tx, delivery);
      if (outcome.kind !== 'RECORDED') throw new Error('a duplicate delivery');
      return { delivery, outcome };
    }
    /** Both in one transaction, committed. */
    async function deliver(
      data: Report & {
        /** Runs the route's after-commit step too: the call's own record is settled from the report. */
        readonly settles?: true;
        /** Runs while the report is saved and not yet committed. */
        readonly beforeCommit?: () => Promise<void>;
      },
    ): Promise<{ disposition: string; reconciliationItemId: string | null }> {
      const { delivery, outcome } = await inTx(async (tx) => {
        const saved = await recordReport(tx, data);
        await data.beforeCommit?.();
        return saved;
      });
      if (data.settles === true) await settleCallFromWebhook(db(), delivery);
      const { disposition, reconciliationItemId } = outcome;
      return { disposition, reconciliationItemId };
    }

    /** A report about this payout that names none of its requests. */
    const reportWithoutRequest = (s: Seeded) =>
      inTx(async (tx) => {
        const event = await providerEventRepository.recordProviderEvent(tx, {
          provider: fake.providers.provider,
          providerEventId: `evt_${randomUUID()}`,
          eventKind: 'PAYOUT_PAID_CONFIRMED',
          paymentId: s.payout.paymentId,
          payoutId: s.payout.id,
          occurredAt: EVENT_TIME,
          receivedAt: world.now,
        });
        await providerEventRepository.recordProviderEventFact(tx, {
          providerEventId: event.id,
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          amount: usd(8_700n),
          echoedOperationId: null,
          namedRequest: null,
          payeeProviderReferenceId: null,
          ask: { kind: 'HELD' },
          dispute: null,
          needsConfirmation: false,
          disposition: 'HELD',
          reconciliationItemId: null,
          recordedAt: world.now,
        });
      });

    const minute = (minutes: number) => new Date(EVENT_TIME.getTime() + minutes * 60_000);
    /**
     * Every order of up to three different reports about one request (G-COM-005-19). The place in the
     * row is the provider's own time; each row is delivered in that order and in the opposite one. One
     * payout (X) is reported with our request id, only by its reference, or with our request in the
     * payout's own data (G-COM-002-20). A second one is known by that data only. A third report names a
     * payout Fixora does not know and no request. Each comes from the company's own account (part 3).
     */
    const WHAT = { made: 'PAYOUT_RELEASE', paid: 'PAYOUT_PAID', failed: 'PAYOUT_PAID' } as const;
    const WHOSE = ['own id', 'by reference', 'own data', 'second, own data', 'unknown'] as const;
    type Kind = readonly [keyof typeof WHAT, (typeof WHOSE)[number]];
    const KINDS: readonly Kind[] = (['made', 'paid', 'failed'] as const).flatMap((what) =>
      WHOSE.map((whose) => [what, whose] as const),
    );
    const ordersOf = (left: readonly Kind[], length: number): readonly (readonly Kind[])[] =>
      length === 0
        ? [[]]
        : left.flatMap((one) =>
            ordersOf(
              left.filter((other) => other !== one),
              length - 1,
            ).map((rest) => [one, ...rest]),
          );
    const ORDERS = [1, 2, 3].flatMap((length) => ordersOf(KINDS, length));
    interface Asked {
      readonly s: Seeded;
      readonly operationId: string;
    }
    /** One row about this request, as it arrives, and whether each payout it identifies failed for good. */
    const rowOf = (x: string, { s, operationId }: Asked, order: readonly Kind[], late: boolean) => {
      const known = order.some(([, whose]) => whose === 'own id' || whose === 'own data');
      const aboutX = order.flatMap(([what, whose]) =>
        whose === 'own id' || whose === 'own data' || (known && whose === 'by reference')
          ? [what]
          : [],
      );
      const aboutSecond = order.flatMap(([what, whose]) =>
        whose === 'second, own data' ? [what] : [],
      );
      const arrivals = order.map(([what, whose], place) => ({
        subject: WHAT[what],
        outcome: what === 'failed' ? ('DECLINED' as const) : ('CONFIRMED' as const),
        providerReference:
          whose === 'unknown' ? `${x}_unknown` : whose === 'second, own data' ? `${x}_second` : x,
        ...(whose === 'own data' || whose === 'second, own data'
          ? {
              named: {
                request: operationId,
                account: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
              },
            }
          : { account: `acct_${s.payeeOrganizationId.slice(0, 12)}` }),
        operationId: whose === 'own id' ? operationId : null,
        amountMinor: what === 'failed' ? null : 8_700n,
        occurredAt: minute(place),
      }));
      return {
        name: `${order.map((kind) => kind.join(', ')).join(' | ')}${late ? ' (the last arrives first)' : ''}`,
        arrivals: late ? arrivals.reverse() : arrivals,
        /** "Made" or "paid" about a payout that nothing ties to a request (G-COM-002-20 part 3). */
        unplaced: order.some(
          ([what, whose]) =>
            what !== 'failed' && (whose === 'unknown' || (whose === 'by reference' && !known)),
        ),
        failedForGood: [aboutX, aboutSecond].every(
          (about) => about.length === 0 || (about.at(-1) === 'failed' && !about.includes('paid')),
        ),
      };
    };
    type Row = ReturnType<typeof rowOf>;
    const sameArrival = (report: Row['arrivals'][number]): string =>
      JSON.stringify(report, (_key, value: unknown) =>
        typeof value === 'bigint' ? String(value) : value,
      );
    /**
     * Runs `judge` after every row of ORDERS in both directions, and returns what it saw row by row.
     * Rows that begin with the same reports share the recording of them: the reports form a tree, and
     * a savepoint undoes each branch, so `judge` sees exactly its own row's reports and nothing of
     * another row. The branches are divided over the payouts, which run side by side; all is undone.
     */
    const inEveryOrder = async <One extends Asked, Judged>(
      asked: readonly One[],
      judge: (tx: Transaction, one: One) => Promise<Judged>,
    ): Promise<{ readonly row: Row; readonly judged: Judged }[]> => {
      const undo = new Error('undone');
      const seen: { readonly row: Row; readonly judged: Judged }[] = [];
      const walk = async (
        tx: Transaction,
        one: One,
        rows: readonly Row[],
        place: number,
      ): Promise<void> => {
        const branches = new Map<string, Row[]>();
        const steps: (() => Promise<void>)[] = [];
        for (const row of rows) {
          const next = row.arrivals[place];
          if (next === undefined) {
            steps.push(async () => {
              seen.push({ row, judged: await judge(tx, one) });
            });
            continue;
          }
          const same = branches.get(sameArrival(next));
          if (same !== undefined) {
            same.push(row);
            continue;
          }
          const branch = [row];
          branches.set(sameArrival(next), branch);
          steps.push(async () => {
            await recordReport(tx, next);
            await walk(tx, one, branch, place + 1);
          });
        }
        const [only, ...others] = steps;
        // a single step needs no undo of its own: undoing what led to it undoes it too
        if (others.length === 0) return only?.();
        await tx.query('SAVEPOINT branch');
        for (const step of steps) {
          await step();
          await tx.query('ROLLBACK TO SAVEPOINT branch');
        }
        await tx.query('RELEASE SAVEPOINT branch');
      };
      await Promise.all(
        asked.map(async (one, payout) => {
          const x = `po_${randomUUID().slice(0, 8)}`;
          const firsts = new Map<string, Row[]>();
          for (const order of ORDERS) {
            for (const late of [false, true]) {
              const row = rowOf(x, one, order, late);
              const first = row.arrivals.slice(0, 1).map(sameArrival).join('');
              firsts.set(first, [...(firsts.get(first) ?? []), row]);
            }
          }
          const mine = [...firsts.values()].filter((_, at) => at % asked.length === payout);
          for (const rows of mine) {
            const run = inTx(async (tx) => {
              await walk(tx, one, rows, 0);
              throw undo;
            });
            await expect(run).rejects.toBe(undo);
          }
        }),
      );
      // every row was judged, once
      expect(seen).toHaveLength(ORDERS.length * 2);
      expect(new Set(seen.map(({ row }) => row.name)).size).toBe(ORDERS.length * 2);
      return seen;
    };
    /** Closes the payout's open items as `userId`: closing an item is no permission to pay again. */
    const closeOpenItems = async (
      tx: Transaction,
      s: Seeded,
      userId: string,
      except: readonly string[] = [],
    ) => {
      const open = await tx.query<{ id: string }>(
        "SELECT id FROM commerce.reconciliation_items WHERE payout_id = $1 AND status = 'OPEN' AND id <> ALL($2::uuid[])",
        [s.payout.id, except],
      );
      for (const { id } of open.rows) {
        await closeByHand(tx, {
          actor: person(userId),
          paymentId: s.payout.paymentId,
          reconciliationItemId: id,
          reason: 'looked at',
          expectedVersion: 1,
        });
      }
    };
    const saidBy = (command: Promise<unknown>): Promise<unknown> =>
      command.then(
        () => 'ALLOWED',
        (error: unknown) => {
          const { code, details } = error as AppError;
          return details?.precondition ?? code;
        },
      );

    /** A release whose call the provider answered PENDING with the payout's reference (SC-7). */
    async function releasePending(): Promise<{
      s: Seeded;
      operationId: string;
      reference: string;
    }> {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      const reference = `po_${randomUUID().slice(0, 8)}`;
      fake.scripts.createPayout.script(
        succeed({
          status: 'PENDING',
          providerReference: reference,
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'WAITING',
        reason: 'PENDING',
      });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      world.recorded.length = 0;
      return { s, operationId: followUp.operationId, reference };
    }
    const itemsOf = (payoutId: string) =>
      rows<{
        id: string;
        kind: string;
        status: string;
        provider_event_id: string | null;
        version: number;
      }>(
        'SELECT id, kind, status, provider_event_id, version FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY detected_at, id',
        [payoutId],
      );
    const movesOf = () =>
      world.recorded.flatMap((entry) =>
        entry.records.map((record) => [record.operation, record.to, entry.actor.id]),
      );

    test('created, then paid: RELEASE_PENDING -> RELEASED -> PAID, each move handed over under the webhook actor', async () => {
      const { s, operationId, reference } = await releasePending();

      const created = await deliver({
        subject: 'PAYOUT_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        operationId,
      });
      expect(created).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
      const releasedPayout = await payoutNow(s.payout.id);
      expect(releasedPayout).toMatchObject({
        state: 'RELEASED',
        providerPayoutReference: reference,
      });
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });

      // the paid report carries no key: it joins the release's call by the payout's reference
      const paid = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'CONFIRMED',
        providerReference: reference,
      });
      expect(paid).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
      expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      // FIX-OPSW-008: the answer to the call itself stays; the state and the resolution show the end
      const view = await app.queries.getPayoutAsStaff(s.payout.id);
      expect([view.state, view.release_requests[0]?.resolution]).toEqual(['PAID', 'APPLIED']);
      expect(view.release_requests[0]?.provider_answer).toEqual({
        status: 'PENDING',
        amount: null,
        needs_confirmation: false,
      });
      expect(movesOf()).toEqual([
        ['confirmPayoutRelease', 'RELEASED', WEBHOOK_ACTOR],
        ['confirmPayoutPaid', 'PAID', WEBHOOK_ACTOR],
      ]);
      const audit = (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
        (row) => row.resource_id === s.payout.id,
      );
      expect(audit.map((row) => row.action)).toEqual([
        'payout.provider-answer.apply',
        'payout.provider-answer.apply',
      ]);
      expect(await itemsOf(s.payout.id)).toEqual([]);

      // the same reports again change nothing
      world.recorded.length = 0;
      expect(
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: reference,
        }),
      ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
      expect(
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
        }),
      ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
      expect(world.recorded).toEqual([]);
      expect((await payoutNow(s.payout.id)).state).toBe('PAID');
    });

    test('a declined release: FAILED, the intent applied', async () => {
      const { s, operationId, reference } = await releasePending();
      expect(
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'DECLINED',
          providerReference: reference,
          amountMinor: null,
          operationId,
        }),
      ).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
      expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
      expect(movesOf()).toEqual([['failPayoutRelease', 'FAILED', WEBHOOK_ACTOR]]);
    });

    test('a paid report with another amount moves nothing and opens one item naming the event', async () => {
      const { s, operationId, reference } = await releasePending();
      await deliver({
        subject: 'PAYOUT_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        operationId,
      });
      const paid = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amountMinor: 8_000n,
      });
      expect(paid.disposition).toBe('RECONCILIATION');
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      const items = await itemsOf(s.payout.id);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' });
      expect(items[0]?.provider_event_id).not.toBeNull();
      expect(items[0]?.id).toBe(paid.reconciliationItemId);
    });

    test('Part 10: the provider reports a released payout failed: RELEASED -> FAILED, announced; a repeat changes nothing', async () => {
      const { s, operationId, reference } = await releasePending();
      await deliver({
        subject: 'PAYOUT_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        operationId,
      });
      world.recorded.length = 0;
      const failed = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'DECLINED',
        providerReference: reference,
        amountMinor: null,
      });
      expect(failed).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
      expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      expect(movesOf()).toEqual([['failReleasedPayout', 'FAILED', WEBHOOK_ACTOR]]);
      expect(await itemsOf(s.payout.id)).toEqual([]);
      expect(
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: reference,
          amountMinor: null,
        }),
      ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
      expect(movesOf()).toHaveLength(1);
    });

    test('Part 10: a failure reported after the payout was PAID moves nothing and reaches a person', async () => {
      const { s, operationId, reference } = await releasePending();
      await deliver({
        subject: 'PAYOUT_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        operationId,
      });
      await deliver({ subject: 'PAYOUT_PAID', outcome: 'CONFIRMED', providerReference: reference });
      const failed = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'DECLINED',
        providerReference: reference,
        amountMinor: null,
      });
      expect(failed.disposition).toBe('RECONCILIATION');
      expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual(['PROVIDER_DECLINED']);
    });

    test('Part 10: a payout reported failed before its release was applied: RELEASE_PENDING -> FAILED, the request resolved', async () => {
      const { s, reference } = await releasePending();
      const failed = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'DECLINED',
        providerReference: reference,
        amountMinor: null,
      });
      expect(failed.disposition).toBe('APPLIED');
      expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
      expect(movesOf()).toEqual([['failPayoutRelease', 'FAILED', WEBHOOK_ACTOR]]);
    });

    test('G-COM-005-9: reports about a stuck payout share one open item, whoever opened it', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      await app.payoutCalls.advance(followUp);
      const reference = `po_${randomUUID().slice(0, 8)}`;
      const report = () =>
        deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId: followUp.operationId,
        });
      /** As an item closed before the refusal existed: closed by a person in the record itself. */
      const closedBefore = async () => {
        const open = (await itemsOf(s.payout.id)).filter((item) => item.status === 'OPEN');
        expect(open).toHaveLength(1);
        await inTx((tx) =>
          reconciliationRepository.resolveReconciliationItem(tx, {
            id: String(open[0]?.id),
            version: Number(open[0]?.version),
            resolvedByUserId: STAFF,
            resolvedAt: world.now,
          }),
        );
      };
      const openIds = async () =>
        (await itemsOf(s.payout.id))
          .filter((item) => item.status === 'OPEN')
          .map((item) => item.id);

      // the sweep opened it again: the request still links the closed one
      await closedBefore();
      await app.jobs.reconcilePayments({ now: world.now, batch: 1000 });
      const [shownAgain] = await openIds();
      expect(await report()).toEqual({ disposition: 'KEPT', reconciliationItemId: shownAgain });
      expect(await openIds()).toEqual([shownAgain]);

      // none is open: the first report opens one, and the next one is kept with it
      await closedBefore();
      const first = await report();
      expect(first.disposition).toBe('RECONCILIATION');
      expect(await report()).toEqual({
        disposition: 'KEPT',
        reconciliationItemId: first.reconciliationItemId,
      });
      expect(await openIds()).toEqual([first.reconciliationItemId]);
      // each report raises the item's version once, also several at once: an older page closes nothing
      const version = async () =>
        (await itemsOf(s.payout.id)).find((item) => item.id === first.reconciliationItemId)
          ?.version;
      expect(await version()).toBe(2);
      await Promise.all([report(), report(), report()]);
      expect(await version()).toBe(5);
      // the regular check looks at them once more, which is no news. Only the very first report is new to this item:
      // it had joined the one that was closed, and it joins this one now, once
      for (let run = 0; run < 2; run += 1) {
        await app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime() + 3_600_000),
          factBatch: 1000,
        });
        expect(await version()).toBe(6);
      }
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
    });

    /**
     * Presses "send again", and holds what the staff view said just before against the answer, in every
     * case below: the page offers it exactly when no rule about the payout itself refuses it (the lead's
     * condition for `way_out`). Who presses and the release conditions are the command's own answer.
     */
    const asShown = async (
      id: string,
      press: () => Promise<PayoutCommandResult>,
    ): Promise<PayoutCommandResult> => {
      const hint = await wayOut(id);
      const pressed = await press().then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      );
      if ('result' in pressed) {
        expect(hint).toBe('SEND_SAME_AGAIN');
        return pressed.result;
      }
      const { code, details } = pressed.error as AppError;
      if (code === 'COMMERCE_PAYOUT_NOT_ELIGIBLE') expect(hint).toBe('SEND_SAME_AGAIN');
      // these two are about the person who presses, not about the payout
      const ofPerson: readonly unknown[] = ['SECOND_PERSON_NEEDED', 'PAYEE_SET_UP_BY_YOU'];
      if (details?.precondition !== undefined && !ofPerson.includes(details.precondition)) {
        expect(hint).toBeNull();
      }
      throw pressed.error;
    };

    describe('G-COM-005-9 (owner decision 2026-12-24, question A): a second person sends a release again', () => {
      const HOURS = 3_600;
      const unavailable = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout');
      const taken = (reference = `po_${randomUUID().slice(0, 8)}`) =>
        succeed({
          status: 'SUCCEEDED' as const,
          providerReference: reference,
          amount: usd(8_700n),
          occurredAt: PROVIDER_TIME,
        });
      const press = async (id: string, actor = STAFF): Promise<PayoutCommandResult> => {
        const current = await payoutNow(id);
        return inTx((tx) =>
          app.commands.repeatPayoutRelease(tx, {
            actor: person(actor),
            payoutId: id,
            expectedVersion: current.version,
            reason: 'the provider was busy',
          }),
        );
      };
      const repeat = (id: string, actor = STAFF) => asShown(id, () => press(id, actor));
      const refusal = async (work: Promise<unknown>): Promise<unknown> => {
        const { code, details } = await appRejection(work);
        return details?.precondition ?? code;
      };
      const THIRD_STAFF = randomUUID();
      const calls = () => fake.scripts.createPayout.callCount;
      const age = (operationId: string, seconds: number) =>
        inTx((tx) => ageTestPaymentCall(tx, operationId, seconds));
      const itemStates = async (payoutId: string) =>
        (await itemsOf(payoutId)).map((item) => `${item.kind}:${item.status}`).sort();
      const sweep = () =>
        app.jobs.reconcilePayments({
          now: new Date(world.now.getTime() + 11 * 60_000),
          batch: 1000,
        });
      const closedDisputeItemBy = (s: Seeded, userId: string) =>
        inTx(async (tx) => {
          const item = await reconciliationRepository.createReconciliationItem(tx, {
            kind: 'DISPUTE_CLOSED',
            paymentId: s.payout.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          });
          await reconciliationRepository.resolveReconciliationItem(tx, {
            id: item.id,
            version: item.version,
            resolvedByUserId: userId,
            resolvedAt: world.now,
          });
        });
      const closedConflictBy = (s: Seeded, userId: string) =>
        inTx(async (tx) => {
          const item = await reconciliationRepository.createReconciliationItem(tx, {
            kind: 'PROVIDER_ANSWER_CONFLICT',
            payoutId: s.payout.id,
            paymentId: s.payout.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          });
          await reconciliationRepository.resolveReconciliationItem(tx, {
            id: item.id,
            version: item.version,
            resolvedByUserId: userId,
            resolvedAt: world.now,
          });
        });
      test('a report about the payout that names none of its requests stops the repeat', async () => {
        const { s } = await notTaken();
        await reportWithoutRequest(s);
        const before = calls();
        expect(await refusal(repeat(s.payout.id))).toBe('PROVIDER_REPORTED');
        expect(calls()).toBe(before);
      });

      /** OTHER_STAFF released; the provider was too busy or was not reached. */
      const notTaken = async (answer: ScriptedOutcome<unknown> = unavailable()) => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(answer);
        await app.payoutCalls.advance(followUp);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        world.recorded.length = 0;
        return { s, operationId: followUp.operationId };
      };

      test('the same request goes out under the same id; the payout is released and its item closed by the person who repeated', async () => {
        const { s, operationId } = await notTaken();
        const asked = await repeat(s.payout.id);
        expect(asked.data).toMatchObject({
          payout: { state: 'RELEASE_PENDING' },
          request: { operation_id: operationId, status: 'WAITING' },
        });
        // nothing is sent inside the command, and its item cannot be closed meanwhile
        expect(calls()).toBe(1);
        const [item] = await itemsOf(s.payout.id);
        const closing = inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: s.payout.paymentId,
            reconciliationItemId: item?.id,
            reason: 'looks done',
            expectedVersion: 1,
          }),
        );
        expect((await appRejection(closing)).details).toMatchObject({ reason: 'INTENT_OPEN' });

        const reference = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(taken(reference));
        expect((await app.payoutCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        const [first, second] = fake.sentInputs('createPayout');
        expect(second).toEqual(first);
        expect(fake.sentOperationIds('createPayout')).toEqual([operationId, operationId]);
        expect(
          await rows(
            'SELECT status, resolved_by_user_id AS by FROM commerce.reconciliation_items WHERE payout_id = $1',
            [s.payout.id],
          ),
        ).toEqual([{ status: 'RESOLVED', by: STAFF }]);
        const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
          (row) => row.resource_id === s.payout.id && row.action === 'payout.release.repeat',
        );
        expect(audit).toEqual([
          expect.objectContaining({
            reason: 'the provider was busy',
            after_summary: expect.objectContaining({
              operation_id: operationId,
              released_by_user_id: OTHER_STAFF,
            }) as unknown,
          }),
        ]);
        // the release request's own row did not change
        expect(
          await rows(
            'SELECT resolution FROM commerce.payout_release_intents WHERE operation_id = $1',
            [operationId],
          ),
        ).toEqual([{ resolution: 'RECONCILIATION' }]);
        // from here on it is an ordinary released payout
        const paid = await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: reference,
        });
        expect(paid.disposition).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
      });

      test('the staff view names who released it, and offers nothing before the release and while it is on its way', async () => {
        const s = await held();
        expect(await wayOut(s.payout.id)).toBeNull();
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
        const followUp = followUpOf(await release(s.payout.id));
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(followUp);
        const view = await app.queries.getPayoutAsStaff(s.payout.id);
        expect(view.way_out).toBe('SEND_SAME_AGAIN');
        expect(view.release_requests).toEqual([
          expect.objectContaining({ asked_by_user_id: OTHER_STAFF }),
        ]);
        await repeat(s.payout.id);
        expect(await wayOut(s.payout.id)).toBeNull();
      });

      test('after a retry it is the newest request that is offered, and that goes out again', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('DECLINED', 8_700n));
        await app.payoutCalls.advance(first);
        expect(await wayOut(s.payout.id)).toBeNull();
        const second = followUpOf(await retry(s.payout.id));
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(second);
        const asked = await repeat(s.payout.id);
        expect(asked.data.request?.operation_id).toBe(second.operationId);
        fake.scripts.createPayout.script(taken());
        await app.payoutCalls.advance(followUpOf(asked));
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        expect(fake.sentOperationIds('createPayout')).toEqual([
          first.operationId,
          second.operationId,
          second.operationId,
        ]);
      });

      test('an earlier request that may still have paid: nothing is offered, and no repeat is recorded', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('DECLINED', 8_700n));
        await app.payoutCalls.advance(first);
        const second = followUpOf(await retry(s.payout.id));
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(second);
        await inTx((tx) => setTestPaymentCall(tx, first.operationId, 'SENT_TWICE'));
        expect(await refusal(repeat(s.payout.id))).toBe('EARLIER_REQUEST_UNDECIDED');
        expect(
          await rows(
            'SELECT count(*)::int AS n FROM commerce.payout_release_repeats WHERE operation_id = $1',
            [second.operationId],
          ),
        ).toEqual([{ n: 0 }]);
      });

      test('G-COM-005-23: the releaser closed a dispute item: the view offers it, the releaser stays refused, a third person sends it once', async () => {
        const { s, operationId } = await notTaken();
        await closedDisputeItemBy(s, OTHER_STAFF);
        expect(await wayOut(s.payout.id)).toBe('SEND_SAME_AGAIN');
        expect(await refusal(repeat(s.payout.id, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
        const asked = await repeat(s.payout.id);
        expect(followUpOf(asked).operationId).toBe(operationId);
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(followUpOf(asked));
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(2);
        expect(await intents(s.payout.id)).toHaveLength(1);
      });

      test("G-COM-005-23, OD-COM-002-06: the releaser judged, and the third person set up the company's account: refused, and a fourth sends it", async () => {
        const { s } = await notTaken();
        await closedDisputeItemBy(s, OTHER_STAFF);
        await setUpBy(s, STAFF);
        expect(await refusal(repeat(s.payout.id, STAFF))).toBe('PAYEE_SET_UP_BY_YOU');
        const asked = await repeat(s.payout.id, randomUUID());
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(2);
      });

      test("G-COM-005-23, OD-COM-002-06: a third person's hand in setting up the company's account shows after the press: nothing is sent", async () => {
        const { s } = await notTaken();
        await closedDisputeItemBy(s, OTHER_STAFF);
        const asked = await repeat(s.payout.id, STAFF);
        await setUpBeforeRule(s, STAFF);
        expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
          kind: 'RECONCILIATION',
          resolved: true,
        });
        expect(calls()).toBe(1);
      });

      test('G-COM-005-23: the releaser judges again after the press: nothing goes out until somebody presses again', async () => {
        const { s } = await notTaken();
        await closedDisputeItemBy(s, OTHER_STAFF);
        const first = await repeat(s.payout.id);
        await closedDisputeItemBy(s, OTHER_STAFF);
        expect(await app.payoutCalls.advance(followUpOf(first))).toMatchObject({
          kind: 'RECONCILIATION',
          resolved: true,
        });
        expect(calls()).toBe(1);
        const second = await repeat(s.payout.id);
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(followUpOf(second));
        expect(calls()).toBe(2);
      });

      describe('G-COM-005-23: two open transactions', () => {
        // the other order, on a real dispute: `dispute-facts.integration.test.ts`
        const openItem = (s: Seeded) =>
          inTx((tx) =>
            reconciliationRepository.createReconciliationItem(tx, {
              kind: 'DISPUTE_CLOSED',
              paymentId: s.payout.paymentId,
              difference: usd(0n),
              detectedAt: world.now,
            }),
          );
        const close = (tx: Transaction, item: { id: string; version: number }) =>
          reconciliationRepository.resolveReconciliationItem(tx, {
            id: item.id,
            version: item.version,
            resolvedByUserId: OTHER_STAFF,
            resolvedAt: world.now,
          });

        const closedByOlderVersion = (itemId: string, userId: string) =>
          rows(
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = $2,
                    resolved_by_user_id = $3 WHERE id = $1`,
            [itemId, world.now, userId],
          );

        test("the releaser's transaction began before the press and judges after it: nothing goes out", async () => {
          const { s } = await notTaken();
          const asked = await inTx(async (tx) => {
            await tx.query('SELECT now()');
            const pressed = await repeat(s.payout.id);
            await close(tx, await openItem(s));
            return pressed;
          });
          expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: true,
          });
          expect(calls()).toBe(1);
        });

        test('an item of the releaser that an older version closed says no moment: nobody can send the payout again', async () => {
          const { s } = await notTaken();
          await closedByOlderVersion((await openItem(s)).id, OTHER_STAFF);
          // it would stop every send, so nobody is offered one, and the page is told why
          expect(await refusal(repeat(s.payout.id))).toBe('JUDGED_AT_UNKNOWN_TIME');
          expect(await refusal(repeat(s.payout.id, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
          expect(await app.queries.getPayoutAsStaff(s.payout.id)).toMatchObject({
            way_out: null,
            way_out_refused: 'JUDGED_AT_UNKNOWN_TIME',
            stuck_step: null,
          });
          expect(calls()).toBe(1);
        });

        test('an item an older version closed after the press: nothing goes out, and nobody is offered another', async () => {
          const { s } = await notTaken();
          const item = await openItem(s);
          await inTx((tx) => close(tx, item));
          expect((await app.queries.getPayoutAsStaff(s.payout.id)).way_out_refused).toBeNull();
          const asked = await repeat(s.payout.id);
          const late = await openItem(s);
          await closedByOlderVersion(late.id, OTHER_STAFF);
          expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: true,
          });
          expect(calls()).toBe(1);
          expect(await refusal(repeat(s.payout.id))).toBe('JUDGED_AT_UNKNOWN_TIME');
        });

        test('an item an older version closed for somebody else stops only that person', async () => {
          const { s } = await notTaken();
          await closedByOlderVersion((await openItem(s)).id, THIRD_STAFF);
          expect(await wayOut(s.payout.id)).toBe('SEND_SAME_AGAIN');
          expect(await refusal(repeat(s.payout.id, THIRD_STAFF))).toBe('SECOND_PERSON_NEEDED');
          const asked = await repeat(s.payout.id);
          fake.scripts.createPayout.script(unavailable());
          await app.payoutCalls.advance(followUpOf(asked));
          expect(calls()).toBe(2);
        });
      });

      describe('G-COM-005-23: a refund of the payment that two people settled', () => {
        /** The record of the settlement alone: what it does to the refund and the payout is tested elsewhere. */
        const SETTLED = {
          'confirmed as paid': `INSERT INTO commerce.refund_confirmations (refund_id, payment_id,
             provider_read_id, read_by_user_id, confirmed_by_user_id, currency, amount_minor)
             VALUES (gen_random_uuid(), $1, gen_random_uuid(), $2, $3, 'USD', 500)`,
          'taken back': `INSERT INTO commerce.refund_take_backs (provider_read_id, refund_id, payment_id,
             operation_id, read_by_user_id, confirmed_by_user_id, completed_at, taken_back_at, read_at)
             VALUES (gen_random_uuid(), gen_random_uuid(), $1, gen_random_uuid(), $2, $3, now(), now(), now())`,
          'confirmed as not taken': `WITH asked AS (
               INSERT INTO commerce.provider_call_intents (operation_id, payment_id, currency, command,
                 provider_operation, amount_minor, refund_id, asked_by_user_id, asked_at, resolution, resolved_at)
               VALUES (gen_random_uuid(), $1, 'USD', 'RefundPayment', 'refund', 500, gen_random_uuid(), $2,
                 now(), 'APPLIED', now())
               RETURNING operation_id)
             INSERT INTO commerce.not_taken_confirmations
               (operation_id, read_id, read_by_user_id, nothing_taken, confirmed_by_user_id)
             SELECT operation_id, gen_random_uuid(), $2, true, $3 FROM asked`,
          // G-COM-005-42: one that Fixora never asked for
          'recorded without a request': `INSERT INTO commerce.found_refund_records (found_refund_id, payment_id,
             read_by_user_id, refund_id, provider, provider_reference, confirmed_by_user_id)
             VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'stripe', 're_' || gen_random_uuid(), $3)`,
          'taken back without a request': `INSERT INTO commerce.found_refund_take_backs (refund_id,
             found_refund_look_id, payment_id, read_by_user_id, recorded_by_user_id, confirmed_by_user_id, shown,
             completed_at, taken_back_at)
             VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 'FAILED', now(), now())`,
          'closed as an alert under the request of the charge': `WITH recorded AS (
               INSERT INTO commerce.found_refund_records (found_refund_id, payment_id, read_by_user_id, refund_id,
                 provider, provider_reference, confirmed_by_user_id)
               VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'stripe', 're_' || gen_random_uuid(),
                 gen_random_uuid())),
             item AS (
               INSERT INTO commerce.reconciliation_items (kind, payment_id, currency, difference_minor, detected_at,
                 status, resolved_by_user_id, resolved_at, closed_at)
               VALUES ('PROVIDER_ANSWER_CONFLICT', $1, 'USD', 0, now(), 'RESOLVED', $3, clock_timestamp(),
                 clock_timestamp())
               RETURNING id)
             INSERT INTO commerce.provider_call_intents (operation_id, payment_id, currency, command,
               provider_operation, amount_minor, payment_authorization_id, split_policy_name, split_policy_version,
               split_rate_bps, asked_by_user_id, asked_at, resolution, resolved_at, reconciliation_item_id)
             SELECT gen_random_uuid(), $1, 'USD', 'CapturePayment', 'capture', 500, gen_random_uuid(), 'commerce.split', 1, 0,
               $2, now(), 'RECONCILIATION', now(), id FROM item`,
        } as const;
        const HOW = Object.keys(SETTLED) as (keyof typeof SETTLED)[];
        const settled = (s: Seeded, how: keyof typeof SETTLED, readBy: string, by: string) =>
          inTx(async (tx) => {
            await tx.query('SET LOCAL session_replication_role = replica');
            await tx.query(SETTLED[how], [s.payout.paymentId, readBy, by]);
          });

        test.each(HOW)(
          '%s: whoever confirmed it does not send the payout again; whoever only asked the provider may',
          async (how) => {
            const { s } = await notTaken();
            await settled(s, how, STAFF, THIRD_STAFF);
            expect(await refusal(repeat(s.payout.id, THIRD_STAFF))).toBe('SECOND_PERSON_NEEDED');
            const asked = await repeat(s.payout.id, STAFF);
            fake.scripts.createPayout.script(unavailable());
            await app.payoutCalls.advance(followUpOf(asked));
            expect(calls()).toBe(2);
          },
        );

        test.each(HOW)(
          '%s by the releaser: before the press another person sends it, after the press nothing goes out',
          async (how) => {
            const { s } = await notTaken();
            await settled(s, how, THIRD_STAFF, OTHER_STAFF);
            expect(await wayOut(s.payout.id)).toBe('SEND_SAME_AGAIN');
            const first = await repeat(s.payout.id);
            await settled(s, how, THIRD_STAFF, OTHER_STAFF);
            expect(await app.payoutCalls.advance(followUpOf(first))).toMatchObject({
              kind: 'RECONCILIATION',
              resolved: true,
            });
            expect(calls()).toBe(1);
            // the releaser asking the provider is no judgement: it stops nothing
            const second = await repeat(s.payout.id);
            await settled(s, how, OTHER_STAFF, THIRD_STAFF);
            fake.scripts.createPayout.script(unavailable());
            await app.payoutCalls.advance(followUpOf(second));
            expect(calls()).toBe(2);
          },
        );
      });

      test('the person who released is refused, by the server and by the database', async () => {
        const { s, operationId } = await notTaken();
        expect(await refusal(repeat(s.payout.id, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
        await expect(
          inTx((tx) =>
            payoutReleaseIntentRepository.recordReleaseRepeat(tx, operationId, {
              askedByUserId: OTHER_STAFF,
              askedAt: world.now,
              afterAttempt: 1,
            }),
          ),
        ).rejects.toMatchObject({ code: 'COMMERCE_WRITE_REJECTED' });
        // nor can the record name somebody else as the one who released
        await expect(
          rows(
            `INSERT INTO commerce.payout_release_repeats
               (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
                after_attempt)
             VALUES ($1, 1, $2, $3, now(), 1) RETURNING id`,
            [operationId, STAFF, OTHER_STAFF],
          ),
        ).rejects.toThrow();
        expect(
          await rows('SELECT 1 FROM commerce.payout_release_repeats WHERE operation_id = $1', [
            operationId,
          ]),
        ).toEqual([]);
        expect(calls()).toBe(1);
      });

      test('a person who closed an item about a dispute of the payment cannot repeat; a third person can', async () => {
        const { s } = await notTaken();
        await closedDisputeItemBy(s, STAFF);
        expect(await refusal(repeat(s.payout.id))).toBe('SECOND_PERSON_NEEDED');
        expect((await repeat(s.payout.id, randomUUID())).data.request?.status).toBe('WAITING');
      });

      describe.each([
        ['who released', OTHER_STAFF],
        ['who repeats', STAFF],
      ])(
        'OD-COM-002-04: a conflict about the payout was closed by the person %s',
        (_who, closer) => {
          test('at the button: that person is refused, and somebody who judged nothing may ask', async () => {
            const { s } = await notTaken();
            await closedConflictBy(s, closer);
            expect(await wayOut(s.payout.id)).toBe('SEND_SAME_AGAIN');
            expect(await refusal(repeat(s.payout.id, closer))).toBe('SECOND_PERSON_NEEDED');
            expect((await repeat(s.payout.id, randomUUID())).data.request?.status).toBe('WAITING');
            expect(calls()).toBe(1);
          });

          test('between the button and the send: nothing is sent, and the repeat is over', async () => {
            const { s } = await notTaken();
            const asked = await repeat(s.payout.id);
            await closedConflictBy(s, closer);
            expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
              kind: 'RECONCILIATION',
              resolved: true,
            });
            expect(calls()).toBe(1);
          });
        },
      );

      test('a member of the company being paid is refused, and so is the payer', async () => {
        const { s } = await notTaken();
        world.memberships.set(STAFF, [s.payeeOrganizationId]);
        expect(await refusal(repeat(s.payout.id))).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
        const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
        expect(await refusal(repeat(s.payout.id, payment?.payerUserId))).toBe(
          'COMMERCE_ACTOR_NOT_PERMITTED',
        );
      });

      test('whoever set up the company’s account does not send it again either', async () => {
        const { s, operationId } = await notTaken();
        await setUpBy(s, STAFF);
        expect(await refusal(press(s.payout.id))).toBe('PAYEE_SET_UP_BY_YOU');
        // the database refuses it whatever command writes it
        const repeatedBy = (person: string) =>
          rows(
            `INSERT INTO commerce.payout_release_repeats
               (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
                after_attempt)
             VALUES ($1, 1, $2, $3, now(), 1) RETURNING asked_by_user_id`,
            [operationId, OTHER_STAFF, person],
          );
        await expect(repeatedBy(STAFF)).rejects.toMatchObject({
          cause: { constraint: 'payout_release_by_another_person' },
        });
        expect(await repeatedBy(randomUUID())).toHaveLength(1);
        expect(calls()).toBe(1);
      });

      test('one who repeated and is among those who set the company up, from before this rule: nothing is sent', async () => {
        const { s } = await notTaken();
        const asked = await repeat(s.payout.id);
        await setUpBeforeRule(s, STAFF);
        expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
          kind: 'RECONCILIATION',
          resolved: true,
        });
        expect(calls()).toBe(1);
      });

      // that a repeat does not restart the window is held by the payments package's own suite
      test('the window: allowed just inside it, refused just after it', async () => {
        const { s, operationId } = await notTaken();
        await age(operationId, 23 * HOURS - 30);
        const asked = await repeat(s.payout.id);
        fake.scripts.createPayout.script(unavailable());
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(2);
        await age(operationId, 23 * HOURS + 1);
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_WINDOW_OVER');
      });

      test('the window ends between the button and the send: nothing is sent, and the repeat is over', async () => {
        const { s, operationId } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        await age(operationId, 23 * HOURS + 1);
        expect(await app.payoutCalls.advance(followUpOf(asked))).toMatchObject({
          kind: 'RECONCILIATION',
          resolved: true,
        });
        expect(calls()).toBe(before);
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_WINDOW_OVER');
      });

      test.each([
        ['the window ends', (_s: Seeded, id: string) => age(id, 23 * HOURS + 1)],
        ['the person closes an item about a dispute', (s: Seeded) => closedDisputeItemBy(s, STAFF)],
        ['the person closes a conflict about it', (s: Seeded) => closedConflictBy(s, STAFF)],
        [
          'the releaser closes a conflict about it',
          (s: Seeded) => closedConflictBy(s, OTHER_STAFF),
        ],
        ['the person counts as one who set it up', (s: Seeded) => setUpBeforeRule(s, STAFF)],
        [
          'the releaser counts as one who set it up',
          (s: Seeded) => setUpBeforeRule(s, OTHER_STAFF),
        ],
        [
          'the provider reports the payout',
          (_s: Seeded, id: string) =>
            deliver({
              subject: 'PAYOUT_RELEASE',
              outcome: 'CONFIRMED',
              providerReference: `po_${randomUUID().slice(0, 8)}`,
              operationId: id,
            }),
        ],
      ] as const)(
        '%s after the last check: the claim itself looks again and sends nothing',
        async (_name, happens) => {
          const { s, operationId } = await notTaken();
          const asked = await repeat(s.payout.id);
          const before = calls();
          let claimed = false;
          const raced = composeFor(
            racedDatabase(db(), /^INSERT INTO (?!commerce\.)/, async () => {
              if (claimed) return;
              claimed = true;
              // still open here: the check before the claim had let it through
              expect((await intents(s.payout.id))[0]?.resolution).toBeNull();
              await happens(s, operationId);
            }),
            world,
            fake.providers,
          );
          await raced.payoutCalls.advance(followUpOf(asked));
          expect(claimed).toBe(true);
          expect(calls()).toBe(before);
          expect((await intents(s.payout.id))[0]?.resolution).toBe('RECONCILIATION');
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        },
      );

      test('two people at once: one repeat, one send', async () => {
        const third = randomUUID();
        for (let round = 0; round < 5; round += 1) {
          const { s, operationId } = await notTaken();
          const before = calls();
          const results = await Promise.allSettled([press(s.payout.id), press(s.payout.id, third)]);
          expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
          expect(results.find((one) => one.status === 'rejected')?.reason).toMatchObject({
            details: { precondition: 'REPEAT_NOT_APPLICABLE' },
          });
          fake.scripts.createPayout.script(taken());
          const followUp = { operationId };
          await Promise.all([app.payoutCalls.advance(followUp), app.payoutCalls.advance(followUp)]);
          await app.payoutCalls.advance(followUp);
          expect(calls()).toBe(before + 1);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        }
      });

      /** An advance that has its answer and waits just before it takes the request's lock to apply it. */
      const pausedBeforeApplying = (ready: () => boolean = () => true) => {
        let arrived!: () => void;
        let go!: () => void;
        const reached = new Promise<void>((resolve) => (arrived = resolve));
        const mayGo = new Promise<void>((resolve) => (go = resolve));
        let once = false;
        const paused = composeFor(
          racedDatabase(
            db(),
            /^SELECT operation_id FROM commerce\.payout_release_intents/,
            async () => {
              if (once || !ready()) return;
              once = true;
              arrived();
              await mayGo;
            },
          ),
          world,
          fake.providers,
        );
        return { paused, reached, go };
      };
      const others = [
        ['a replayed key', {}, { noResend: true }],
        ["a person's READ", { read: true }, {}],
      ] as const;

      test.each(others)(
        '%s that read the earlier "not taken" cannot end a repeat that is on its way: its paid answer is applied',
        async (_name, how, options) => {
          const { s, operationId } = await notTaken();
          const asked = await repeat(s.payout.id);
          const before = calls();
          const reference = `po_${randomUUID().slice(0, 8)}`;
          let answer!: () => void;
          const answered = new Promise<void>((resolve) => (answer = resolve));
          fake.scripts.createPayout.script(
            succeed(
              answered.then(() => ({
                status: 'SUCCEEDED' as const,
                providerReference: reference,
                amount: usd(8_700n),
                occurredAt: PROVIDER_TIME,
              })) as never,
            ),
          );
          const { paused, reached, go } = pausedBeforeApplying();
          const late = paused.payoutCalls.advance({ operationId, ...how }, options);
          await reached;
          const main = app.payoutCalls.advance(followUpOf(asked));
          await expect.poll(calls, { timeout: 20_000 }).toBe(before + 1);
          go();
          expect(await late).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
          expect((await intents(s.payout.id))[0]?.resolution).toBeNull();
          answer();
          expect((await main).kind).toBe('APPLIED');
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
          const paid = await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: reference,
            operationId,
          });
          expect(paid.disposition).toBe('APPLIED');
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          expect(calls()).toBe(before + 1);
        },
      );

      test.each(others)(
        '%s that finishes first does not cancel a repeat that was not sent yet',
        async (_name, how, options) => {
          const { s, operationId } = await notTaken();
          const asked = await repeat(s.payout.id);
          const before = calls();
          expect(await app.payoutCalls.advance({ operationId, ...how }, options)).toEqual({
            kind: 'WAITING',
            reason: 'IN_PROGRESS',
          });
          expect(calls()).toBe(before);
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 1);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        },
      );

      test.each([
        ['before the repeat is sent', false],
        ['after the repeat was paid', true],
      ] as const)(
        'the first request\'s own advance applies its "not taken" late, %s: nothing changes and no item is opened',
        async (_name, sentFirst) => {
          const s = await held();
          const followUp = followUpOf(await release(s.payout.id));
          const before = calls();
          fake.scripts.createPayout.script(unavailable());
          const { paused, reached, go } = pausedBeforeApplying(() => calls() > before);
          const first = paused.payoutCalls.advance(followUp);
          await reached;
          // another request about the payout applied the same answer from the record
          await app.payoutCalls.advance(followUp, { noResend: true });
          const asked = await repeat(s.payout.id);
          const send = async () => {
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
          };
          if (sentFirst) await send();
          go();
          expect(await first).toEqual(
            sentFirst
              ? { kind: 'RESOLVED', resolution: 'APPLIED' }
              : { kind: 'WAITING', reason: 'IN_PROGRESS' },
          );
          if (!sentFirst) await send();
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
        },
      );

      test('one "send again" sends once: an advance that overlaps a repeat not taken again sends nothing more', async () => {
        const { s, operationId } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        fake.scripts.createPayout.script(unavailable());
        const { paused, reached, go } = pausedBeforeApplying(() => calls() > before);
        const main = paused.payoutCalls.advance(followUpOf(asked));
        await reached;
        fake.scripts.createPayout.script(taken());
        expect(await app.payoutCalls.advance({ operationId })).toEqual({
          kind: 'WAITING',
          reason: 'IN_PROGRESS',
        });
        expect(calls()).toBe(before + 1);
        go();
        expect(await main).toMatchObject({
          reconciliationKind: 'PROVIDER_NOT_APPLIED',
          resolved: true,
        });
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      });

      test('an old "too busy" does not hide that the repeat was refused: the request stays open for a report', async () => {
        const { s, operationId } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        const late = pausedBeforeApplying();
        const replay = late.paused.payoutCalls.advance({ operationId }, { noResend: true });
        await late.reached;
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
        const own = pausedBeforeApplying(() => calls() > before);
        const main = own.paused.payoutCalls.advance(followUpOf(asked));
        await own.reached;
        late.go();
        const open = { reconciliationKind: 'PROVIDER_NOT_APPLIED', resolved: false };
        expect(await replay).toMatchObject(open);
        own.go();
        expect(await main).toMatchObject(open);
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
      });

      test('not taken again: the item stays open, and it may be repeated once more', async () => {
        const { s } = await notTaken();
        const endedAt = async () =>
          (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests.at(-1)?.resolved_at;
        expect(await endedAt()).toBe(world.now.toISOString());
        world.now = new Date(world.now.getTime() + 60_000);
        fake.scripts.createPayout.script(unavailable());
        expect(await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)))).toMatchObject({
          reconciliationKind: 'PROVIDER_NOT_APPLIED',
          resolved: true,
        });
        // the staff page makes the key of the next try from this time, so it has to move
        expect(await endedAt()).toBe(world.now.toISOString());
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        await sweep();
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        fake.scripts.createPayout.script(taken());
        expect((await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)))).kind).toBe(
          'APPLIED',
        );
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
      });

      test('G-COM-002-13: a failure is reported while the repeat is out, and its answer "it was made" is saved but nobody is told: no retry, then one item from the sweep', async () => {
        const { s, operationId } = await notTaken();
        // the first attempt's "too busy" was dealt with; that mark says nothing about the repeat
        const kept = () => inTx((tx) => keptCallAnswers(tx, operationId));
        expect(await kept()).toEqual([true]);
        const asked = await repeat(s.payout.id);
        const failing = failingDatabase(db(), 'STOP');
        const reference = `po_${randomUUID().slice(0, 8)}`;
        const stopping = composeFor(
          failing.database,
          world,
          registerPaymentProviders({
            gateway: fake.gateway,
            payouts: {
              ...fake.payouts,
              createPayout: async () => {
                await deliver({
                  subject: 'PAYOUT_RELEASE',
                  outcome: 'DECLINED',
                  providerReference: reference,
                  amountMinor: null,
                  operationId,
                });
                failing.arm();
                return {
                  status: 'SUCCEEDED',
                  providerReference: reference,
                  amount: usd(8_700n),
                  occurredAt: PROVIDER_TIME,
                } as never;
              },
            },
          }),
        );
        await expect(stopping.payoutCalls.advance(followUpOf(asked))).rejects.toThrow();
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        expect(await kept()).toEqual([true, false]);
        // the applied report ended the repeat and closed its item
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
        // the money may have left, so no new request goes out, before anyone was told and after
        expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_ANSWER_IN_CONFLICT');
        const told = ['PROVIDER_ANSWER_CONFLICT:OPEN', 'PROVIDER_NOT_APPLIED:RESOLVED'];
        await app.jobs.reconcilePayments({ now: sweepLater() });
        await app.jobs.reconcilePayments({ now: sweepLater() });
        expect(await itemStates(s.payout.id)).toEqual(told);
        expect(await kept()).toEqual([true, true]);
        expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_ANSWER_IN_CONFLICT');
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
      });

      /** The first request was recorded as not taken; its repeat ends with `answer`, a "no". */
      const turnedDown = async (answer: ScriptedOutcome<unknown>) => {
        const one = await notTaken();
        fake.scripts.createPayout.script(answer);
        expect(
          await app.payoutCalls.advance(followUpOf(await repeat(one.s.payout.id))),
        ).toMatchObject({ reconciliationKind: 'PROVIDER_NOT_APPLIED', resolved: false });
        return one;
      };
      const declined = () =>
        succeed({
          status: 'DECLINED' as const,
          providerReference: null,
          amount: null,
          occurredAt: PROVIDER_TIME,
        });
      const noes: readonly (readonly [string, () => ScriptedOutcome<unknown>])[] = [
        ['refused', () => scriptedFailure(PROVIDER_REJECTED, 'createPayout')],
        ['declined, no payout made', declined],
      ];

      test.each(noes)(
        'the repeat is %s: that says nothing about the first request, so no new id goes out, and its late paid report is applied once',
        async (_name, answer) => {
          const { s, operationId } = await turnedDown(answer());
          const before = calls();
          const blocked = async () => {
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
            expect(await intents(s.payout.id)).toEqual([
              expect.objectContaining({ operationId, resolution: null }),
            ]);
            expect(calls()).toBe(before);
          };
          await blocked();
          // no second repeat, and no new request under a new id by any command
          expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
          expect((await appRejection(retry(s.payout.id, STAFF))).code).toBe(
            'COMMERCE_INVALID_STATE_TRANSITION',
          );
          expect((await appRejection(release(s.payout.id, STAFF))).code).toBe(
            'COMMERCE_INVALID_STATE_TRANSITION',
          );
          const [item] = await itemsOf(s.payout.id);
          const closing = inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(STAFF),
              paymentId: s.payout.paymentId,
              reconciliationItemId: item?.id,
              reason: 'looks done',
              expectedVersion: 1,
            }),
          );
          expect((await appRejection(closing)).details).toMatchObject({ reason: 'INTENT_OPEN' });
          // neither the advance run again nor the sweep moves or sends anything
          await app.payoutCalls.advance({ operationId });
          await sweep();
          await blocked();

          // the first request had arrived after all
          const paid = {
            subject: 'PAYOUT_PAID' as const,
            outcome: 'CONFIRMED' as const,
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            operationId,
          };
          expect((await deliver(paid)).disposition).toBe('APPLIED');
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          const settledAt = (await payoutNow(s.payout.id)).version;
          expect((await deliver(paid)).disposition).toBe('ALREADY_APPLIED');
          expect((await payoutNow(s.payout.id)).version).toBe(settledAt);
          // the report was applied by itself, so a person still closes the item
          expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
          expect((await appRejection(retry(s.payout.id, STAFF))).code).toBe(
            'COMMERCE_INVALID_STATE_TRANSITION',
          );
          expect(calls()).toBe(before);
        },
      );

      const reported = (
        operationId: string,
        outcome: 'CONFIRMED' | 'DECLINED',
        subject: 'PAYOUT_PAID' | 'PAYOUT_RELEASE' = 'PAYOUT_PAID',
      ) =>
        deliver({
          subject,
          outcome,
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          operationId,
        });
      const closeItems = async (s: Seeded) => {
        for (const item of await itemsOf(s.payout.id)) {
          if (item.status !== 'OPEN') continue;
          await inTx((tx) =>
            closeByHand(tx, {
              actor: person(OTHER_STAFF),
              paymentId: s.payout.paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at',
              expectedVersion: 1,
            }),
          );
        }
      };

      test.each(noes)(
        'G-COM-005-19: too busy, the repeat is %s, then the payout is reported failed: every attempt answered, so staff may retry, once',
        async (_name, answer) => {
          const { s, operationId } = await turnedDown(answer());
          expect((await reported(operationId, 'DECLINED')).disposition).toBe('APPLIED');
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
          const before = calls();
          const again = followUpOf(await retry(s.payout.id, STAFF));
          expect(again.operationId).not.toBe(operationId);
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 1);
        },
      );

      test('G-COM-005-19: too busy, and the repeat is declined with an answer that names a payout: staff may retry only once the provider reports that payout failed', async () => {
        const { s } = await notTaken();
        const asked = followUpOf(await repeat(s.payout.id));
        const providerReference = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(
          succeed({
            status: 'DECLINED',
            providerReference,
            amount: null,
            occurredAt: PROVIDER_TIME,
          }),
        );
        expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        const before = calls();
        expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
        expect(calls()).toBe(before);
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference,
          amountMinor: null,
        });
        await closeItems(s);
        const again = followUpOf(await retry(s.payout.id, STAFF));
        fake.scripts.createPayout.script(taken());
        expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
        expect(calls()).toBe(before + 1);
      });

      describe('G-COM-005-19: every payout named for the request needs its own failure report', () => {
        const newReference = () => `po_${randomUUID().slice(0, 8)}`;
        const named = (status: 'DECLINED' | 'PENDING', providerReference: string) =>
          succeed({ status, providerReference, amount: null, occurredAt: PROVIDER_TIME });
        const failed = async (s: Seeded, operationId: string, providerReference: string) => {
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference,
            operationId,
            amountMinor: null,
          });
          // closing an alert is no permission: only the rule itself is left to refuse
          await closeItems(s);
        };
        /** Too busy as many times as there are answers before the last one, which ends the request. */
        const sentAgain = async (...answers: readonly ScriptedOutcome<unknown>[]) => {
          const one = await notTaken();
          for (const answer of answers) {
            fake.scripts.createPayout.script(answer);
            await app.payoutCalls.advance(followUpOf(await repeat(one.s.payout.id)));
          }
          expect(await inTx((tx) => keptCallAnswers(tx, one.operationId))).toHaveLength(
            answers.length + 1,
          );
          return one;
        };
        const notRetried = async (s: Seeded) => {
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          const before = calls();
          expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
          expect(calls()).toBe(before);
        };
        const retriedOnce = async (s: Seeded) => {
          const before = calls();
          const again = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 1);
        };
        /** `news` arrives after the retry was asked for: before the send, or inside its claim. */
        const stopped = async (
          asked: PayoutFollowUp,
          where: 'before the send' | 'in the claim',
          news: () => Promise<void>,
        ) => {
          const before = calls();
          let sender = app;
          let ran = false;
          const once = async () => {
            if (ran) return;
            ran = true;
            await news();
          };
          if (where === 'before the send') await once();
          else {
            sender = composeFor(
              racedDatabase(db(), /^INSERT INTO (?!commerce\.)/, once),
              world,
              fake.providers,
            );
          }
          expect(await sender.payoutCalls.advance(asked)).toMatchObject({
            reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          });
          expect(ran).toBe(true);
          expect(calls()).toBe(before);
          expect(await inTx((tx) => readPaymentCall(tx, asked.operationId))).toBeUndefined();
        };
        const PLACES = ['before the send', 'in the claim'] as const;

        test('sent twice, declined naming X, and the failure report names Y: no retry until X is reported failed too', async () => {
          const [x, y] = [newReference(), newReference()];
          const { s, operationId } = await sentAgain(named('DECLINED', x));
          await failed(s, operationId, y);
          await notRetried(s);
          await failed(s, operationId, x);
          await retriedOnce(s);
        });

        test.each(PLACES)(
          'the retry was asked for on the failure of Y, and an own answer turns out to name X (%s): nothing is sent',
          async (where) => {
            const { s, operationId } = await turnedDown(declined());
            await failed(s, operationId, newReference());
            const asked = followUpOf(await retry(s.payout.id, STAFF));
            await stopped(asked, where, () =>
              inTx((tx) => nameInFirstTestAnswer(tx, operationId, newReference(), 'DECLINED')),
            );
          },
        );

        test('sent three times, declined naming X: the failure of Y does not stand for X, and with both failed one attempt is still unexplained', async () => {
          const [x, y] = [newReference(), newReference()];
          const { s, operationId } = await sentAgain(unavailable(), named('DECLINED', x));
          await failed(s, operationId, y);
          await notRetried(s);
          await failed(s, operationId, x);
          await notRetried(s);
        });

        test.each([
          ['declined naming it', 'DECLINED'],
          ['pending, naming it', 'PENDING'],
        ] as const)(
          'sent three times, the last answer %s, and one payout failed: staff may retry, once; a second failed payout refuses',
          async (_name, status) => {
            for (const second of [false, true]) {
              const x = newReference();
              const { s, operationId } = await sentAgain(unavailable(), named(status, x));
              await failed(s, operationId, x);
              if (second) {
                await failed(s, operationId, newReference());
                await notRetried(s);
              } else await retriedOnce(s);
            }
          },
        );

        test.each(PLACES)(
          'sent three times, the retry was asked for when one payout had failed, and a second one is reported failed (%s): nothing is sent',
          async (where) => {
            const x = newReference();
            const { s, operationId } = await sentAgain(unavailable(), named('DECLINED', x));
            await failed(s, operationId, x);
            const asked = followUpOf(await retry(s.payout.id, STAFF));
            await stopped(asked, where, () => failed(s, operationId, newReference()));
          },
        );
      });

      test.each(noes)(
        'G-COM-005-19: the same (%s), but the answer to the first attempt was never kept: no new id goes out',
        async (_name, answer) => {
          const { s, operationId } = await notTaken();
          // as one saved before answers were kept
          await inTx((tx) => rewriteCallAnswer(tx, operationId, null));
          fake.scripts.createPayout.script(answer());
          await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
          expect((await reported(operationId, 'DECLINED')).disposition).toBe('APPLIED');
          const before = calls();
          expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
          expect(calls()).toBe(before);
        },
      );

      for (const [what, subject] of [
        ['made', 'PAYOUT_RELEASE'],
        ['paid', 'PAYOUT_PAID'],
      ] as const) {
        test.each(noes)(
          `G-COM-005-19: the same (%s), and a report says that another payout of the request was ${what}: no new id goes out, before or after the retry was asked for`,
          async (_name, answer) => {
            for (const asked of [false, true]) {
              const { s, operationId } = await turnedDown(answer());
              await reported(operationId, 'DECLINED');
              const again = asked ? followUpOf(await retry(s.payout.id, STAFF)) : undefined;
              await reported(operationId, 'CONFIRMED', subject);
              await closeItems(s);
              const before = calls();
              if (again === undefined) {
                expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
              } else {
                expect(await app.payoutCalls.advance(again)).toMatchObject({
                  reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
                });
              }
              expect(calls()).toBe(before);
            }
          },
        );
      }

      /** The provider's ordinary pair about one payout of the request: made, then failed. */
      const madeThenFailed = async (operationId: string, createdLate = false) => {
        const providerReference = `po_${randomUUID().slice(0, 8)}`;
        const created = () =>
          deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference,
            operationId,
          });
        const failed = () =>
          deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference,
            operationId,
            amountMinor: null,
            occurredAt: minute(1),
          });
        for (const report of createdLate ? [failed, created] : [created, failed]) await report();
        return providerReference;
      };

      test.each(noes)(
        'G-COM-005-19: the same (%s), and the payout that failed was first reported as made: staff may retry, once, whichever report arrives first',
        async (_name, answer) => {
          for (const createdLate of [false, true]) {
            const { s, operationId } = await turnedDown(answer());
            await madeThenFailed(operationId, createdLate);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
            await closeItems(s);
            const before = calls();
            const again = followUpOf(await retry(s.payout.id, STAFF));
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
            expect(calls()).toBe(before + 1);
          }
        },
      );

      describe('G-COM-005-19: a report settles the call while the repeat is out, and the repeat is then refused', () => {
        /** The report is saved and settles the call before the provider refuses the repeat. */
        const refusedAfterMade = async () => {
          const { s, operationId } = await notTaken();
          const providerReference = `po_${randomUUID().slice(0, 8)}`;
          const about = (
            subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID',
            outcome: 'CONFIRMED' | 'DECLINED',
            at: number,
            over: { readonly providerReference?: string | null; readonly settles?: true } = {},
          ) =>
            deliver({
              subject,
              outcome,
              providerReference,
              operationId,
              occurredAt: minute(at),
              ...(outcome === 'DECLINED' ? { amountMinor: null } : {}),
              ...over,
            });
          const asked = followUpOf(await repeat(s.payout.id));
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
          const during = composeFor(
            db(),
            world,
            registerPaymentProviders({
              gateway: fake.gateway,
              payouts: {
                ...fake.payouts,
                createPayout: async (...args: Parameters<typeof fake.payouts.createPayout>) => {
                  await about('PAYOUT_RELEASE', 'CONFIRMED', 1, { settles: true });
                  return fake.payouts.createPayout(...args);
                },
              },
            }),
          );
          await during.payoutCalls.advance(asked);
          expect(await inTx((tx) => keptCallAnswers(tx, operationId))).toHaveLength(2);
          expect(await itemStates(s.payout.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
          return { s, operationId, about };
        };
        /** Not the stuck request's own item, which nobody can close by hand. */
        const closeConflictItems = async (tx: Transaction, s: Seeded) => {
          const own = (await itemsOf(s.payout.id)).flatMap(({ id, kind }) =>
            kind === 'PROVIDER_ANSWER_CONFLICT' ? [] : [id],
          );
          await closeOpenItems(tx, s, OTHER_STAFF, own);
        };
        const notPaidAgain = async (s: Seeded) => {
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          await closeItems(s);
          const before = calls();
          expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
          expect(calls()).toBe(before);
        };

        test('it failed last, but was reported paid before: no retry, also once the conflict is closed', async () => {
          const { s, about } = await refusedAfterMade();
          await about('PAYOUT_PAID', 'DECLINED', 3);
          await about('PAYOUT_PAID', 'CONFIRMED', 2);
          await notPaidAgain(s);
        });

        test('one payout was made, and the only failure names none: no retry', async () => {
          const { s, about } = await refusedAfterMade();
          await about('PAYOUT_PAID', 'DECLINED', 2, { providerReference: null });
          await notPaidAgain(s);
        });

        /** The conflict is closed, staff retry, and the provider refuses that request too. */
        const thenRetryRefused = async (s: Seeded) => {
          await closeItems(s);
          const asked = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
          await app.payoutCalls.advance(asked);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
          return asked;
        };
        const again = (s: Seeded, actor = STAFF) =>
          inTx(async (tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(actor),
              payoutId: s.payout.id,
              expectedVersion: (await payoutNow(s.payout.id)).version,
              reason: 'account number fixed',
            }),
          );

        test('every attempt answered and the only payout failed: staff may retry, once; refused too, no person can read it at the provider, and it is started again, paid once', async () => {
          const { s, operationId, about } = await refusedAfterMade();
          await about('PAYOUT_PAID', 'DECLINED', 3);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          const before = calls();
          const second = await thenRetryRefused(s);
          expect(calls()).toBe(before + 1);
          // the other way out does not exist here: neither request can be read, so none is confirmed
          for (const id of [operationId, second.operationId]) {
            const read = inTx(async (tx) =>
              app.commands.reconcilePayout(tx, {
                actor: person(STAFF),
                payoutId: s.payout.id,
                operationId: id,
                action: 'READ',
                reason: 'did it fail',
                expectedVersion: (await payoutNow(s.payout.id)).version,
              }),
            );
            expect((await appRejection(read)).details).toMatchObject({ reason: 'RESOLVED' });
          }
          expect(await stuckStep(s.payout.id)).toBe('START_NEW');
          // whoever closed the conflict does not also send it again
          expect(await refusal(again(s, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
          const next = followUpOf(await again(s));
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 2);
        });

        test.each([
          ['it is reported paid', 'PAYOUT_PAID', 'CONFIRMED', false],
          ['another payout of the request is reported made', 'PAYOUT_RELEASE', 'CONFIRMED', true],
          ['one attempt turns out to have no kept answer', undefined, undefined, false],
        ] as const)(
          'the same, and %s: not started again, before or after it was asked for',
          async (_name, subject, outcome, another) => {
            for (const pressed of [false, true]) {
              const { s, operationId, about } = await refusedAfterMade();
              await about('PAYOUT_PAID', 'DECLINED', 3);
              await thenRetryRefused(s);
              const next = pressed ? followUpOf(await again(s)) : undefined;
              if (subject === undefined) {
                await inTx((tx) => dropFirstTestAnswer(tx, operationId));
              } else {
                await about(
                  subject,
                  outcome,
                  4,
                  another ? { providerReference: `po_${randomUUID().slice(0, 8)}` } : {},
                );
                await inTx((tx) => closeConflictItems(tx, s));
              }
              const before = calls();
              if (next === undefined) {
                expect(await refusal(again(s))).toBe('EARLIER_REQUEST_UNDECIDED');
              } else {
                expect(await app.payoutCalls.advance(next)).toMatchObject({
                  reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
                });
              }
              expect(calls()).toBe(before);
            }
          },
        );

        /** The report "made" settles the call while an attempt is out, whose answer names `named`. */
        const answeredAfterReport = async (repeated: boolean, named?: string) => {
          const { s, operationId } = repeated
            ? await notTaken()
            : await (async () => {
                const one = await held();
                const { operationId: id } = followUpOf(await release(one.payout.id));
                return { s: one, operationId: id };
              })();
          const providerReference = `po_${randomUUID().slice(0, 8)}`;
          const about = (
            subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID',
            outcome: 'CONFIRMED' | 'DECLINED',
            at: number,
            reference = providerReference,
          ) =>
            deliver({
              subject,
              outcome,
              providerReference: reference,
              operationId,
              occurredAt: minute(at),
              ...(outcome === 'DECLINED' ? { amountMinor: null } : {}),
              settles: true,
            });
          const asked = repeated
            ? followUpOf(await repeat(s.payout.id))
            : { command: 'ReleasePayout' as const, operationId };
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: named ?? providerReference,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          const during = composeFor(
            db(),
            world,
            registerPaymentProviders({
              gateway: fake.gateway,
              payouts: {
                ...fake.payouts,
                createPayout: async (...args: Parameters<typeof fake.payouts.createPayout>) => {
                  await about('PAYOUT_RELEASE', 'CONFIRMED', 1);
                  return fake.payouts.createPayout(...args);
                },
              },
            }),
          );
          await during.payoutCalls.advance(asked);
          expect(await inTx((tx) => keptCallAnswers(tx, operationId))).toHaveLength(
            repeated ? 2 : 1,
          );
          return { s, operationId, about };
        };

        test('sent once, and the report beat its answer "pending": it failed, the retry was refused, and it is started again, paid once (G-COM-005-32)', async () => {
          const { s, about } = await answeredAfterReport(false);
          await about('PAYOUT_PAID', 'DECLINED', 2);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          await thenRetryRefused(s);
          const before = calls();
          const next = followUpOf(await again(s));
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 1);
        });

        test('sent again, and the report beat its answer "pending": it failed, and staff may retry, once (G-COM-005-32)', async () => {
          const { s, about } = await answeredAfterReport(true);
          await about('PAYOUT_PAID', 'DECLINED', 2);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          await closeItems(s);
          const before = calls();
          const next = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
          expect(calls()).toBe(before + 1);
        });

        test.each([
          ['its answer names another payout, which nobody reported failed', 'ANOTHER'],
          ['the payout was reported paid after it failed', 'PAID'],
          ['the answer to the first attempt was not kept', 'NOT_KEPT'],
          ['another payout of the request is reported made', 'SECOND'],
        ] as const)('the same, and %s: no retry (G-COM-005-32)', async (_name, what) => {
          const other = `po_${randomUUID().slice(0, 8)}`;
          const { s, operationId, about } = await answeredAfterReport(
            true,
            what === 'ANOTHER' ? other : undefined,
          );
          await about('PAYOUT_PAID', 'DECLINED', 2);
          if (what === 'PAID') await about('PAYOUT_PAID', 'CONFIRMED', 3);
          if (what === 'SECOND') await about('PAYOUT_RELEASE', 'CONFIRMED', 3, other);
          if (what === 'NOT_KEPT') await inTx((tx) => dropFirstTestAnswer(tx, operationId));
          await notPaidAgain(s);
        });
      });

      test('G-COM-005-19: declined at its only attempt, and a failure report that names no payout: staff may retry, as before', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('DECLINED', 8_700n));
        await app.payoutCalls.advance(first);
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: null,
          operationId: first.operationId,
          amountMinor: null,
        });
        await closeItems(s);
        const before = calls();
        const again = followUpOf(await retry(s.payout.id, STAFF));
        fake.scripts.createPayout.script(taken());
        expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
        expect(calls()).toBe(before + 1);
      });

      test.each(noes)(
        'G-COM-005-19: too busy, the repeat is %s, then every order of up to three reports: no retry while an identified payout may have been paid',
        async (_name, answer) => {
          let allowed = 0;
          // several payouts share the rows, each row undone; nothing is ever sent
          const payouts: { readonly s: Seeded; readonly operationId: string }[] = [];
          while (payouts.length < 10) payouts.push(await turnedDown(answer()));
          const before = calls();
          const seen = await inEveryOrder(payouts, async (tx, { s }) => {
            const payout = await payoutRepository.loadPayout(tx, s.payout.id);
            if (payout?.state === 'FAILED') await closeOpenItems(tx, s, OTHER_STAFF);
            const said = await saidBy(
              app.commands.retryFailedPayout(tx, {
                actor: person(STAFF),
                payoutId: s.payout.id,
                expectedVersion: payout?.version ?? 0,
                reason: 'test retry',
              }),
            );
            return { state: payout?.state, said };
          });
          for (const {
            row: { name, failedForGood, unplaced },
            judged: { state, said },
          } of seen) {
            if (said === 'ALLOWED') allowed += 1;
            // what is not failed cannot be retried at all; what is must have failed for good
            expect({ name, said }).toEqual({
              name,
              said:
                state !== 'FAILED'
                  ? 'COMMERCE_INVALID_STATE_TRANSITION'
                  : !failedForGood
                    ? 'EARLIER_REQUEST_UNDECIDED'
                    : unplaced
                      ? 'PAYOUT_REPORT_UNMATCHED'
                      : 'ALLOWED',
            });
          }
          expect(allowed).toBeGreaterThan(0);
          expect(calls()).toBe(before);
        },
        600_000,
      );

      test.each([
        ['the payout that failed', false],
        ["a second payout, named in that payout's own data only", true],
      ])(
        'G-COM-005-19, G-COM-002-20: a "paid" report about %s, still being saved while the allowed retry is claimed: nothing is sent',
        async (_name, second) => {
          const { s, operationId } = await turnedDown(declined());
          const failed = await madeThenFailed(operationId);
          await closeItems(s);
          const again = followUpOf(await retry(s.payout.id, STAFF));
          const before = calls();
          let saved: () => void = () => undefined;
          let commit: () => void = () => undefined;
          const isSaved = new Promise<void>((resolve) => (saved = resolve));
          const mayCommit = new Promise<void>((resolve) => (commit = resolve));
          const reporting = deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: second ? `${failed}_second` : failed,
            occurredAt: minute(2),
            ...(second
              ? {
                  named: {
                    request: operationId,
                    account: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
                  },
                }
              : {}),
            beforeCommit: () => {
              saved();
              return mayCommit;
            },
          });
          await isSaved;
          const sending = app.payoutCalls.advance(again);
          // it waits for the report's lock, or it sent
          await vi.waitFor(async () => {
            const waiting = await rows(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%payout_release_intents%'",
            );
            expect(calls() - before + waiting.length).toBeGreaterThan(0);
          }, WAITS);
          commit();
          await reporting;
          expect(await sending).toMatchObject({ reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
          expect(calls()).toBe(before);
        },
      );

      test.each([
        ['made', 'CONFIRMED'],
        ['failed', 'DECLINED'],
      ] as const)(
        'G-COM-005-19: a report says "%s" and names no payout, beside one that failed: no retry',
        async (_name, outcome) => {
          const { s, operationId } = await turnedDown(declined());
          await reported(operationId, 'DECLINED');
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome,
            providerReference: null,
            operationId,
            ...(outcome === 'DECLINED' ? { amountMinor: null } : {}),
          });
          await closeItems(s);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
        },
      );

      test.each(noes)(
        'G-COM-005-19: the same (%s), and an own answer to an attempt named a payout: no retry, also after that payout is reported failed',
        async (_name, answer) => {
          const { s, operationId } = await notTaken();
          const reference = `po_${randomUUID().slice(0, 8)}`;
          fake.scripts.createPayout.script(answer());
          await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
          // both attempts were answered: the first one with this payout, the last one with a "no"
          await inTx((tx) => nameInFirstTestAnswer(tx, operationId, reference));
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference: reference,
            operationId,
            amountMinor: null,
          });
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          expect(await refusal(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
        },
      );

      describe('G-COM-005-19, G-COM-005-26: two people settle a payout whose reports contradict each other', () => {
        type Found = 'SUCCEEDED' | 'DECLINED' | 'PENDING';
        const about = (
          operationId: string | null,
          providerReference: string | null,
          what: 'made' | 'paid' | 'failed',
          at = 0,
        ) =>
          deliver({
            subject: what === 'made' ? 'PAYOUT_RELEASE' : 'PAYOUT_PAID',
            outcome: what === 'failed' ? 'DECLINED' : 'CONFIRMED',
            providerReference,
            operationId,
            amountMinor: what === 'failed' ? null : 8_700n,
            occurredAt: minute(at),
          });
        const po = () => `po_${randomUUID().slice(0, 8)}`;
        const settle = async (
          s: Seeded,
          operationId: string,
          action: 'READ' | 'CONFIRM',
          actor: string,
          providerReadId?: string,
        ) => {
          const { version } = await payoutNow(s.payout.id);
          return inTx((tx) =>
            app.commands.reconcilePayout(tx, {
              actor: person(actor),
              payoutId: s.payout.id,
              operationId,
              action,
              reason: 'the reports do not agree',
              expectedVersion: version,
              ...(providerReadId === undefined ? {} : { providerReadId }),
            }),
          );
        };
        const requestShown = async (s: Seeded, operationId: string) => {
          const shown = (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests.find(
            (one) => one.operation_id === operationId,
          );
          if (shown === undefined) throw new Error('no such request');
          return shown;
        };
        /** What the provider's record shows of each payout, asked in the order of their references. */
        const readAs = async (
          s: Seeded,
          operationId: string,
          shown: Readonly<Record<string, Found>>,
          actor = STAFF,
          amount = 8_700n,
        ): Promise<string> => {
          const asked = await settle(s, operationId, 'READ', actor);
          fake.scripts.getPayoutStatus.reset();
          fake.scripts.getPayoutStatus.script(
            ...Object.keys(shown)
              .sort()
              .map((reference) =>
                succeed({
                  found: true as const,
                  subject: 'PAYOUT_RELEASE' as const,
                  status: shown[reference] ?? 'PENDING',
                  providerReference: reference,
                  amount: usd(amount),
                  occurredAt: PROVIDER_TIME,
                }),
              ),
          );
          await app.payoutCalls.advance(followUpOf(asked), { resolverUserId: actor });
          const read = (await requestShown(s, operationId)).provider_read;
          if (read === null) throw new Error('nothing was read');
          expect(read.read_by_user_id).toBe(actor);
          return read.id;
        };
        const why = async (work: Promise<unknown>): Promise<unknown> => {
          const { code, details } = await appRejection(work);
          return details?.precondition ?? details?.reason ?? code;
        };
        /** As staff do it, with the command only. */
        const tryClose = async (s: Seeded) => {
          for (const item of await itemsOf(s.payout.id)) {
            if (item.status !== 'OPEN') continue;
            await inTx((tx) =>
              closeAlert(app, tx, {
                actor: person(OTHER_STAFF),
                paymentId: s.payout.paymentId,
                reconciliationItemId: item.id,
                reason: 'looked at',
                expectedVersion: 1,
              }),
            );
          }
        };
        const allFailed = (references: readonly string[]) =>
          Object.fromEntries(references.map((reference) => [reference, 'DECLINED' as const]));

        interface Case {
          readonly s: Seeded;
          readonly operationId: string;
          readonly references: readonly string[];
        }
        /** Each order of the reports that no rule may decide. */
        const cases: Readonly<Record<string, () => Promise<Case>>> = {
          'a repeat was asked and the failure is reported before it is sent': async () => {
            const { s, operationId } = await notTaken();
            const asked = followUpOf(await repeat(s.payout.id));
            const x = po();
            await about(operationId, x, 'failed');
            await app.payoutCalls.advance(asked);
            return { s, operationId, references: [x] };
          },
          'failed is reported, then a paid report the provider dates earlier': async () => {
            const { s, operationId } = await turnedDown(declined());
            const x = po();
            await about(operationId, x, 'failed', 1);
            await about(operationId, x, 'paid', 0);
            return { s, operationId, references: [x] };
          },
          'failed is reported, then that it was made, dated later': async () => {
            const { s, operationId } = await turnedDown(declined());
            const x = po();
            await about(operationId, x, 'failed');
            await about(operationId, x, 'made', 1);
            return { s, operationId, references: [x] };
          },
          'failed is reported and the first answer was not kept': async () => {
            const { s, operationId } = await turnedDown(declined());
            await inTx((tx) => dropFirstTestAnswer(tx, operationId));
            const x = po();
            await about(operationId, x, 'failed');
            return { s, operationId, references: [x] };
          },
          'failed is reported and the first answer names another payout': async () => {
            const { s, operationId } = await turnedDown(declined());
            const [x, y] = [po(), po()];
            await inTx((tx) => nameInFirstTestAnswer(tx, operationId, y));
            await about(operationId, x, 'failed');
            return { s, operationId, references: [x, y] };
          },
          'the decline names a payout that nobody reported': async () => {
            const { s, operationId } = await notTaken();
            const x = po();
            fake.scripts.createPayout.script(
              succeed({
                status: 'DECLINED' as const,
                providerReference: x,
                amount: usd(8_700n),
                occurredAt: PROVIDER_TIME,
              }),
            );
            await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
            return { s, operationId, references: [x] };
          },
          'failed is reported twice, once without naming a payout': async () => {
            const { s, operationId } = await turnedDown(declined());
            const x = po();
            await about(operationId, x, 'failed');
            await about(operationId, null, 'failed', 1);
            return { s, operationId, references: [x] };
          },
          'made with our request, failed without it': async () => {
            const { s, operationId } = await turnedDown(declined());
            const x = po();
            await about(operationId, x, 'made');
            await about(null, x, 'failed', 1);
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
            return { s, operationId, references: [x] };
          },
          'paid, then failed, although it was turned down': async () => {
            const { s, operationId } = await turnedDown(declined());
            const x = po();
            await about(operationId, x, 'paid');
            await about(operationId, x, 'failed', 1);
            expect((await payoutNow(s.payout.id)).state).toBe('PAID');
            return { s, operationId, references: [x] };
          },
          'an ordinary payout is paid, then failed': async () => {
            const { s, operationId, reference } = await releasePending();
            await about(operationId, reference, 'paid');
            await about(operationId, reference, 'failed', 1);
            expect((await payoutNow(s.payout.id)).state).toBe('PAID');
            return { s, operationId, references: [reference] };
          },
        };

        test.each(Object.keys(cases))(
          '%s: stays in sight; found failed by one person and confirmed by another; then a third step sends it again',
          async (name) => {
            const { s, operationId, references } = await (cases[name] as () => Promise<Case>)();
            // nothing moves it, and its items cannot be closed
            const before = await payoutNow(s.payout.id);
            for (const item of await itemsOf(s.payout.id)) {
              if (item.status === 'OPEN') expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
            }
            expect(await why(retry(s.payout.id, STAFF))).toBeTypeOf('string');
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            const sent = calls();

            const readId = await readAs(s, operationId, allFailed(references));
            expect(await requestShown(s, operationId)).toMatchObject({
              outcome_step: 'CONFIRM_FOUND',
              provider_read: { found: 'FAILED' },
            });
            // one person's finding changes nothing, and that person cannot confirm it
            expect(await why(retry(s.payout.id, STAFF))).toBeTypeOf('string');
            expect(await why(settle(s, operationId, 'CONFIRM', STAFF, readId))).toBe(
              'SECOND_PERSON_NEEDED',
            );
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: before.state,
              version: before.version,
            });
            expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(true);

            world.recorded.length = 0;
            const done = await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
            expect(done.data.result).toBe(
              before.state === 'FAILED' ? 'ALREADY_APPLIED' : 'APPLIED',
            );
            const moved = {
              PAID: ['failPaidPayout'],
              RELEASED: ['failReleasedPayout'],
              FAILED: [],
            }[before.state as 'PAID' | 'RELEASED' | 'FAILED'];
            expect(movesOf().map(([operation]) => operation)).toEqual(moved);
            expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
              true,
            );
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
            // confirmed once, and nothing was sent by it
            expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
              'RESOLVED',
            );
            expect(calls()).toBe(sent);

            // new money needs another person than the one who confirmed
            expect(await why(retry(s.payout.id, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
            // a third one: whoever asked for a repeat has closed an item of this payout as well
            const again = followUpOf(await retry(s.payout.id, randomUUID()));
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
            expect(calls()).toBe(sent + 1);
          },
        );

        test.each(Object.keys(cases))(
          '%s: found paid by one person and confirmed by another; nothing may be sent again',
          async (name) => {
            const { s, operationId, references } = await (cases[name] as () => Promise<Case>)();
            const before = (await payoutNow(s.payout.id)).state;
            const [x, ...others] = references as [string, ...string[]];
            const readId = await readAs(s, operationId, {
              ...allFailed(others),
              [x]: 'SUCCEEDED',
            });
            expect(await why(settle(s, operationId, 'CONFIRM', STAFF, readId))).toBe(
              'SECOND_PERSON_NEEDED',
            );
            world.recorded.length = 0;
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect((await payoutNow(s.payout.id)).state).toBe('PAID');
            expect(movesOf().map(([operation]) => operation)).toEqual(
              { PAID: [], RELEASED: ['confirmPayoutPaid'], FAILED: ['confirmFailedPayoutPaid'] }[
                before as 'PAID' | 'RELEASED' | 'FAILED'
              ],
            );
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
            expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
              true,
            );
            expect(await why(retry(s.payout.id, STAFF))).toBe('COMMERCE_INVALID_STATE_TRANSITION');
          },
        );

        const paidThenFailed = cases[
          'an ordinary payout is paid, then failed'
        ] as () => Promise<Case>;

        test('a report after the confirmation opens the case again, both ways', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const [x = ''] = references;
          const paid = await readAs(s, operationId, { [x]: 'SUCCEEDED' });
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, paid);
          // the provider says "failed" once more: it moves nothing, and it cannot be closed away
          expect((await about(operationId, x, 'failed', 2)).disposition).toBe('RECONCILIATION');
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
          const failed = await readAs(s, operationId, { [x]: 'DECLINED' });
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, failed);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          // and a "paid" report after that holds the retry again
          await about(operationId, x, 'paid', 3);
          expect(await why(retry(s.payout.id, STAFF))).toBe('EARLIER_ANSWER_IN_CONFLICT');
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
          expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
          // G-COM-005-39: the clock is set back, and what two people confirm next is still the last word
          await inTx(async (tx) => {
            await tx.query('SET LOCAL session_replication_role = replica');
            await tx.query(
              `UPDATE commerce.payout_outcome_reviews SET read_at = read_at + interval '1 hour'
                WHERE payout_id = $1`,
              [s.payout.id],
            );
          });
          const again = await readAs(s, operationId, { [x]: 'SUCCEEDED' });
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, again);
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          expect((await requestShown(s, operationId)).outcome_step).toBeNull();
        });

        test('a report since the read, or a newer read, refuses the confirmation', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const [x = ''] = references;
          const first = await readAs(s, operationId, { [x]: 'DECLINED' });
          const second = await readAs(s, operationId, { [x]: 'SUCCEEDED' });
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, first))).toBe(
            'READ_REPLACED',
          );
          await about(operationId, x, 'failed', 2);
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, second))).toBe(
            'REPORT_SINCE_READ',
          );
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        });

        test.each([
          ['still pending', 'PENDING', 8_700n],
          ['paid with another amount', 'SUCCEEDED', 8_000n],
        ] as const)(
          'the provider shows it %s: nothing can be confirmed',
          async (_n, shown, amount) => {
            const { s, operationId, references } = await paidThenFailed();
            const [x = ''] = references;
            const readId = await readAs(s, operationId, { [x]: shown }, STAFF, amount);
            expect((await requestShown(s, operationId)).provider_read?.found).toBe('NOTHING');
            expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
              'NOTHING_TO_CONFIRM',
            );
            expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          },
        );

        test('two people who confirm at the same moment: one of them does', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const readId = await readAs(s, operationId, allFailed(references));
          const third = randomUUID();
          const both = await Promise.allSettled(
            [OTHER_STAFF, third].map((actor) => settle(s, operationId, 'CONFIRM', actor, readId)),
          );
          expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        });

        test('a member of the paid company and the payer neither read nor confirm', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
          const readId = await readAs(s, operationId, allFailed(references));
          const member = randomUUID();
          world.memberships.set(member, [s.payeeOrganizationId]);
          for (const actor of [member, payment?.payerUserId ?? '']) {
            expect(await why(settle(s, operationId, 'READ', actor))).toBe(
              'COMMERCE_ACTOR_NOT_PERMITTED',
            );
            expect(await why(settle(s, operationId, 'CONFIRM', actor, readId))).toBe(
              'COMMERCE_ACTOR_NOT_PERMITTED',
            );
          }
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        });

        test('an earlier request that a retry replaced: read and confirmed too, and an older read of the other request no longer counts', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF)).operationId;
          const y = po();
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING' as const,
              providerReference: y,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance({ operationId: second });
          await about(second, y, 'failed');
          // the first one is now said to be paid after all
          await about(operationId, reference, 'paid', 1);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          expect(await why(retry(s.payout.id, STAFF))).toBe('EARLIER_ANSWER_IN_CONFLICT');
          expect((await requestShown(s, second)).outcome_step).toBeNull();

          // so is the second
          await about(second, y, 'paid', 2);
          const readFirst = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          // the other request is not settled, so "paid" cannot be recorded yet
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readFirst))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          const readSecond = await readAs(s, second, { [y]: 'DECLINED' });
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readFirst))).toBe(
            'READ_REPLACED',
          );
          await settle(s, second, 'CONFIRM', OTHER_STAFF, readSecond);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          const readAgain = await readAs(s, operationId, { [reference]: 'DECLINED' });
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readAgain);
          expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
            true,
          );
          await retry(s.payout.id, STAFF);
        });

        test.each(Object.keys(cases))(
          '%s: what one person found lets nothing go out, also once its items were closed',
          async (name) => {
            const { s, operationId, references } = await (cases[name] as () => Promise<Case>)();
            await readAs(s, operationId, allFailed(references));
            await closeItems(s);
            expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
            expect((await payoutNow(s.payout.id)).state).not.toBe('RELEASE_PENDING');
          },
        );

        /** Sent twice, both reported failed; `paid` names what is then reported paid. */
        const sentTwice = async (paid: 'first' | 'both' = 'first') => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF)).operationId;
          const y = po();
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING' as const,
              providerReference: y,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance({ operationId: second });
          await about(second, y, 'failed');
          await about(operationId, reference, 'paid', 1);
          if (paid === 'both') await about(second, y, 'paid', 1);
          return { s, operationId, reference, second, y };
        };
        type SentTwice = Awaited<ReturnType<typeof sentTwice>>;
        const correct = async ({ s, operationId, reference }: SentTwice) => {
          const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          return settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
        };

        test('an earlier request is confirmed as the paid one: the payout takes its reference, both requests stay readable, a later failure is shown again', async () => {
          const sent = await sentTwice();
          const { s, operationId, reference, second, y } = sent;
          const before = await payoutNow(s.payout.id);
          expect(before).toMatchObject({ state: 'FAILED', providerPayoutReference: y });
          expect((await requestShown(s, operationId)).outcome).toBeNull();
          await correct(sent);
          const after = await payoutNow(s.payout.id);
          expect(after).toMatchObject({
            state: 'PAID',
            providerPayoutReference: reference,
            amount: before.amount,
            payeeOrganizationId: before.payeeOrganizationId,
            paymentId: before.paymentId,
          });
          expect((await requestShown(s, operationId)).outcome).toBe('PAID');
          expect((await requestShown(s, second)).outcome).toBe('NOT_PAID');
          // the replaced reference stays on its own request
          for (const [id, kept] of [
            [operationId, reference],
            [second, y],
          ] as const) {
            const answers = await inTx((tx) => listOwnAnswers(tx, id));
            expect(answers.map((one) => one.providerReference)).toEqual([kept]);
          }
          expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
            true,
          );
          expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');

          expect((await about(operationId, reference, 'failed', 2)).disposition).toBe(
            'RECONCILIATION',
          );
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          expect(await requestShown(s, operationId)).toMatchObject({
            outcome_step: 'ASK_PROVIDER',
            outcome: null,
          });
          expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(true);
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
        });

        test('a stuck payout was confirmed failed, then a report says paid: a new read by one person does not let the retry go out', async () => {
          const { s, operationId } = await turnedDown(declined());
          const x = po();
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: x,
            operationId,
            amountMinor: 8_600n,
            occurredAt: minute(0),
          });
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
          // stuck: one person reads and confirms
          const asked = await settle(s, operationId, 'READ', STAFF);
          const failed = () =>
            succeed({
              found: true as const,
              subject: 'PAYOUT_RELEASE' as const,
              status: 'DECLINED' as const,
              providerReference: x,
              amount: usd(8_600n),
              occurredAt: PROVIDER_TIME,
            });
          fake.scripts.getPayoutStatus.reset();
          fake.scripts.getPayoutStatus.script(failed());
          await app.payoutCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
          const first = (await requestShown(s, operationId)).provider_read;
          await settle(s, operationId, 'CONFIRM', STAFF, first?.id);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');

          await about(operationId, x, 'paid', 3);
          const readId = await readAs(s, operationId, { [x]: 'DECLINED' });
          await closeItems(s);
          expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
          // the second person's confirmation does
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
          expect((await retry(s.payout.id, randomUUID())).outcome).toBe('changed');
        });

        test('a read never keeps a payout that was not named for the request', async () => {
          const sent = await sentTwice();
          const { s, operationId, reference, y } = sent;
          const kept = async (readId: string) => {
            const [review] = await rows<Record<string, unknown>>(
              'SELECT finding, paid_reference FROM commerce.payout_outcome_reviews WHERE provider_read_id = $1',
              [readId],
            );
            const read = await inTx((tx) => payoutReadOfId(tx, operationId, readId));
            return {
              ...review,
              asked: read?.basis?.references,
              found: read?.fact?.providerReference ?? null,
            };
          };
          const nothing = {
            finding: 'NOTHING',
            paid_reference: null,
            asked: [reference],
            found: null,
          };
          // asked about the first request, the provider answers about the other one, then about a stranger
          expect(await kept(await readAs(s, operationId, { [y]: 'SUCCEEDED' }))).toEqual(nothing);
          expect(await kept(await readAs(s, operationId, { [po()]: 'SUCCEEDED' }))).toEqual(
            nothing,
          );
          expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
          expect(await kept(await readAs(s, operationId, { [reference]: 'SUCCEEDED' }))).toEqual({
            finding: 'PAID',
            paid_reference: reference,
            asked: [reference],
            found: reference,
          });
        });

        test('only the staff answer says which request paid: not the payer, the company or the technician', async () => {
          const sent = await sentTwice();
          await correct(sent);
          const { s, operationId } = sent;
          expect((await requestShown(s, operationId)).outcome).toBe('PAID');
          const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
          if (payment === undefined) throw new Error('no payment');
          const payer = { kind: 'payer', userId: payment.payerUserId } as const;
          const company = await app.queries.getContractorPayouts(s.payout.payeeOrganizationId);
          expect(company.payouts.map((one) => one.status)).toEqual(['PAID']);
          const technician = await composeFor(db(), world, fake.providers, {
            technicianWork: {
              completedWorkOf: () =>
                Promise.resolve([{ workOrderId: payment.workOrderId, completedAt: world.now }]),
            },
          }).queries.getTechnicianEarnings({ userId: randomUUID() }, s.payout.payeeOrganizationId);
          expect(technician.jobs[0]?.payouts.map((one) => one.status)).toEqual(['PAID']);
          for (const answer of [
            company,
            technician,
            await app.queries.getPayment(payer, payment.id),
          ]) {
            expect(JSON.stringify(answer)).not.toMatch(
              /"outcome"|outcome_step|NOT_PAID|release_requests|provider_read/,
            );
          }
        });

        test('both requests are shown paid: it is not settled, and stays an open item', async () => {
          const sent = await sentTwice('both');
          const { s, operationId, second, reference, y } = sent;
          expect(await why(correct(sent))).toBe('OTHER_REQUEST_UNDECIDED');
          const readId = await readAs(s, second, { [y]: 'SUCCEEDED' });
          expect(await why(settle(s, second, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          expect(await payoutNow(s.payout.id)).toMatchObject({
            state: 'FAILED',
            providerPayoutReference: y,
          });
          expect(reference).not.toBe(y);
          for (const id of [operationId, second]) {
            expect((await requestShown(s, id)).outcome).toBeNull();
          }
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
          expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
        });

        test('the later request is reported paid after the correction: an open item again', async () => {
          const sent = await sentTwice();
          const { s, operationId, second, y } = sent;
          await correct(sent);
          await about(second, y, 'paid', 2);
          await sweep();
          expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(true);
          expect((await requestShown(s, operationId)).outcome).toBe('PAID');
          expect(await requestShown(s, second)).toMatchObject({
            outcome: null,
            outcome_step: 'ASK_PROVIDER',
          });
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
        });

        describe('the database lets a failed payout take another reference only as two people found it', () => {
          const put = (s: Seeded, state: string, reference: string | null, also = '') =>
            inTx((tx) =>
              tx.query(
                `UPDATE commerce.payouts SET state = $2, provider_payout_reference = $3 ${also} WHERE id = $1`,
                [s.payout.id, state, reference],
              ),
            );
          const refusedBy = (constraint: string) => ({ cause: { constraint } });
          const ONCE = 'payouts_provider_reference_fixed';
          const CHECKED = 'payouts_paid_after_failed_fixed';
          /** The kept check, confirmed or not, without the command. */
          const checked = async (sent: SentTwice, confirmed: boolean) => {
            const readId = await readAs(sent.s, sent.operationId, {
              [sent.reference]: 'SUCCEEDED',
            });
            if (confirmed) {
              await inTx((tx) =>
                tx.query(
                  'UPDATE commerce.payout_outcome_reviews SET confirmed_by_user_id = $2, confirmed_at = now() WHERE provider_read_id = $1',
                  [readId, OTHER_STAFF],
                ),
              );
            }
          };

          test('without the confirmed check', async () => {
            const sent = await sentTwice();
            await expect(put(sent.s, 'PAID', sent.reference)).rejects.toMatchObject(
              refusedBy(CHECKED),
            );
            await checked(sent, false);
            await expect(put(sent.s, 'PAID', sent.reference)).rejects.toMatchObject(
              refusedBy(CHECKED),
            );
          });

          test('with it: no unknown reference, not the failed one, none at all, no other state, no other amount', async () => {
            const sent = await sentTwice();
            await checked(sent, true);
            for (const reference of [po(), sent.y, null]) {
              await expect(put(sent.s, 'PAID', reference)).rejects.toMatchObject(
                refusedBy(CHECKED),
              );
            }
            for (const state of ['FAILED', 'RELEASED', 'RELEASE_PENDING']) {
              await expect(put(sent.s, state, sent.reference)).rejects.toMatchObject(
                refusedBy(ONCE),
              );
            }
            for (const also of [
              ', amount_minor = amount_minor - 1',
              ", currency = 'EUR'",
              ', payee_organization_id = gen_random_uuid()',
              ', payment_id = gen_random_uuid()',
            ]) {
              await expect(put(sent.s, 'PAID', sent.reference, also)).rejects.toMatchObject(
                refusedBy('payouts_identity_fixed'),
              );
            }
            await put(sent.s, 'PAID', sent.reference);
            // paid now: written once again
            for (const reference of [sent.y, po(), null]) {
              await expect(put(sent.s, 'PAID', reference)).rejects.toMatchObject(refusedBy(ONCE));
            }
          });

          test('not the reference of another payout, also when that one has its own confirmed check', async () => {
            const [one, other] = [await sentTwice(), await sentTwice()];
            await checked(other, true);
            await expect(put(one.s, 'PAID', other.reference)).rejects.toMatchObject(
              refusedBy(CHECKED),
            );
            await checked(one, true);
            await expect(put(one.s, 'PAID', other.reference)).rejects.toMatchObject(
              refusedBy(CHECKED),
            );
          });

          test('a later confirmed check that found it failed takes the earlier one away', async () => {
            const sent = await sentTwice();
            const { s, operationId, reference } = sent;
            await correct(sent);
            await about(operationId, reference, 'failed', 2);
            const readId = await readAs(s, operationId, { [reference]: 'DECLINED' });
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
            await expect(put(s, 'PAID', reference)).rejects.toMatchObject(refusedBy(CHECKED));
          });

          test('a confirmed check of the same moment that found it failed counts too', async () => {
            const sent = await sentTwice();
            const { s, operationId, reference } = sent;
            await checked(sent, true);
            await inTx((tx) =>
              tx.query(
                `INSERT INTO commerce.payout_outcome_reviews
                   (provider_read_id, payout_id, operation_id, finding, read_at, read_by_user_id,
                    confirmed_by_user_id, confirmed_at)
                 SELECT gen_random_uuid(), payout_id, $1, 'FAILED', max(read_at), $2, $3, now()
                   FROM commerce.payout_outcome_reviews WHERE payout_id = $4 GROUP BY payout_id`,
                [operationId, STAFF, OTHER_STAFF, s.payout.id],
              ),
            );
            await expect(put(s, 'PAID', reference)).rejects.toMatchObject(refusedBy(CHECKED));
          });

          test('a check names only a request of its own payout, and a paid payout only when it found one', async () => {
            const [one, other] = [await sentTwice(), await sentTwice()];
            const keep = (operationId: string, finding: string, reference: string | null) =>
              inTx((tx) =>
                tx.query(
                  `INSERT INTO commerce.payout_outcome_reviews
                     (provider_read_id, payout_id, operation_id, finding, paid_reference, read_at, read_by_user_id)
                   VALUES (gen_random_uuid(), $1, $2, $3, $4, now(), $5)`,
                  [one.s.payout.id, operationId, finding, reference, STAFF],
                ),
              );
            await expect(keep(other.operationId, 'PAID', other.reference)).rejects.toMatchObject(
              refusedBy('payout_outcome_reviews_request_fkey'),
            );
            for (const [finding, reference] of [
              ['PAID', null],
              ['FAILED', one.reference],
              ['NOTHING', one.reference],
            ] as const) {
              await expect(keep(one.operationId, finding, reference)).rejects.toMatchObject(
                refusedBy('payout_outcome_reviews_paid_shape_check'),
              );
            }
          });
        });

        test.each(['the correction', 'the retry'] as const)(
          'the correction and a retry at the same time (%s first): recorded paid, nothing is sent',
          async (first) => {
            const sent = await sentTwice();
            const { s, operationId, reference } = sent;
            const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
            const before = calls();
            const work = {
              'the correction': () => settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId),
              'the retry': () => retry(s.payout.id, randomUUID()),
            };
            const other = first === 'the retry' ? 'the correction' : 'the retry';
            // a lock on the first request holds both, in the order they came
            let letGo: () => void = () => undefined;
            let held: () => void = () => undefined;
            const isHeld = new Promise<void>((resolve) => (held = resolve));
            const mayLetGo = new Promise<void>((resolve) => (letGo = resolve));
            const holding = inTx(async (tx) => {
              await tx.query('SELECT 1 FROM commerce.payouts WHERE id = $1 FOR UPDATE', [
                s.payout.id,
              ]);
              await tx.query(
                'SELECT 1 FROM commerce.payout_release_intents WHERE operation_id = $1 FOR UPDATE',
                [operationId],
              );
              held();
              await mayLetGo;
            });
            await isHeld;
            const running = [work[first](), work[other]()];
            const all = Promise.allSettled(running);
            await new Promise((resolve) => setTimeout(resolve, 300));
            letGo();
            await holding;
            const results = await all;
            const correction = results[first === 'the correction' ? 0 : 1];
            const retried = results[first === 'the correction' ? 1 : 0];
            expect(correction?.status).toBe('fulfilled');
            expect(retried?.status).toBe('rejected');
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: 'PAID',
              providerPayoutReference: reference,
            });
            expect(calls()).toBe(before);
          },
        );

        test('a retry is already asked when the first payout is reported paid: it is never sent, before or after the correction', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const again = followUpOf(await retry(s.payout.id, STAFF));
          await about(operationId, reference, 'paid', 1);
          const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          const before = calls();
          // while it may still be sent, nothing is recorded
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          const [sending, settled] = await Promise.allSettled([
            app.payoutCalls.advance(again),
            settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId),
          ]);
          expect(sending.status).toBe('fulfilled');
          if (settled.status === 'rejected') {
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
          }
          expect(await payoutNow(s.payout.id)).toMatchObject({
            state: 'PAID',
            providerPayoutReference: reference,
          });
          await app.payoutCalls.advance(again).catch(() => undefined);
          await sweep();
          expect(calls()).toBe(before);
          expect(await why(repeat(s.payout.id, randomUUID()))).toBeTypeOf('string');
          expect((await requestShown(s, again.operationId)).outcome).toBe('NOT_PAID');
        });

        test('an earlier request is found paid while a later one carries the payout: not recorded, nobody was paid twice by a guess', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(taken());
          await app.payoutCalls.advance(second);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          await about(operationId, reference, 'paid', 1);
          const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          // it stays in sight
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
        });

        test('an earlier request is found failed while a later one carries the payout: the finding is kept, the payout does not move', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF));
          const y = po();
          fake.scripts.createPayout.script(taken(y));
          await app.payoutCalls.advance(second);
          await about(operationId, reference, 'paid', 1);
          const readId = await readAs(s, operationId, { [reference]: 'DECLINED' });
          const done = await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
          expect(done.data.result).toBe('ALREADY_APPLIED');
          expect(await payoutNow(s.payout.id)).toMatchObject({
            state: 'RELEASED',
            providerPayoutReference: y,
          });
          expect((await requestShown(s, operationId)).outcome).toBe('NOT_PAID');
        });

        test('one request, two payouts named: the recorded one failed and the other paid: not recorded, and it stays in sight', async () => {
          const { s, operationId } = await turnedDown(declined());
          const [x, y] = [po(), po()];
          await inTx((tx) => nameInFirstTestAnswer(tx, operationId, y));
          await about(operationId, x, 'paid');
          await about(operationId, x, 'failed', 1);
          const recorded = { state: 'PAID', providerPayoutReference: x };
          expect(await payoutNow(s.payout.id)).toMatchObject(recorded);
          const readId = await readAs(s, operationId, { [x]: 'DECLINED', [y]: 'SUCCEEDED' });
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'PROVIDER_REFERENCE_MISMATCH',
          );
          expect(await payoutNow(s.payout.id)).toMatchObject(recorded);
          expect((await requestShown(s, operationId)).outcome).toBeNull();
          expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
          expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
        });

        test('a report about the payout names none of its requests: no request is found paid', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const readId = await readAs(s, operationId, { [references[0] ?? '']: 'SUCCEEDED' });
          await reportWithoutRequest(s);
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(true);
        });

        test('a report about the other request is being saved while "paid" is confirmed: the confirmation waits for it and is refused', async () => {
          const { s, operationId, reference, second, y } = await sentTwice();
          const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          let confirming: Promise<unknown> = Promise.resolve();
          let ended = false;
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: y,
            operationId: second,
            occurredAt: minute(2),
            beforeCommit: async () => {
              confirming = settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId).finally(() => {
                ended = true;
              });
              confirming.catch(() => undefined);
              await vi.waitFor(async () => {
                const waiting = await rows(
                  "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%payout_release_intents%'",
                );
                expect(ended || waiting.length > 0).toBe(true);
              }, WAITS);
            },
          });
          expect(await why(confirming)).toBe('OTHER_REQUEST_UNDECIDED');
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        });

        test('an ordinary failure, then the retry finds the provider too busy: the same request goes out again', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(unavailable());
          await app.payoutCalls.advance(second);
          // not by the person who asked for it, and only while nothing is reported about it
          expect(await refusal(repeat(s.payout.id, STAFF))).toBe('SECOND_PERSON_NEEDED');
          const again = followUpOf(await repeat(s.payout.id, OTHER_STAFF));
          expect(again.operationId).toBe(second.operationId);
          fake.scripts.createPayout.script(taken());
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        });

        test('the same, but the first payout is reported paid meanwhile: nothing goes out again', async () => {
          const { s, operationId, reference } = await releasePending();
          await about(operationId, reference, 'failed');
          const second = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(unavailable());
          await app.payoutCalls.advance(second);
          await about(operationId, reference, 'paid', 1);
          expect(await refusal(repeat(s.payout.id, OTHER_STAFF))).toBe(
            'EARLIER_ANSWER_IN_CONFLICT',
          );
          // the provider's record shows it paid: it is recorded, and the second request never goes out
          const readId = await readAs(s, operationId, { [reference]: 'SUCCEEDED' });
          const before = calls();
          // the second request may have arrived: "too busy" proves nothing
          expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
            'OTHER_REQUEST_UNDECIDED',
          );
          expect(calls()).toBe(before);
        });

        describe('the account’s whole payout list: more sends than named payouts, or no payout named', () => {
          interface Listed {
            readonly reference: string;
            readonly status: Found;
            readonly names?: string | null;
            readonly amount?: bigint;
          }
          /** One person asks; the provider lists these payouts of the company's account. */
          const listAs = async (
            s: Seeded,
            operationId: string,
            payouts: readonly Listed[] | null,
            actor = STAFF,
            longAgo = true,
          ): Promise<string> => {
            // the list settles nothing right after the last attempt
            if (longAgo) await inTx((tx) => setTestPaymentCall(tx, operationId, 'LONG_AGO'));
            const asked = await settle(s, operationId, 'READ', actor);
            fake.scripts.getPayoutStatus.reset();
            fake.scripts.listPayouts.reset();
            fake.scripts.listPayouts.script(
              succeed(
                payouts === null
                  ? { complete: false }
                  : {
                      complete: true,
                      payouts: payouts.map(({ reference, status, names, amount }) => ({
                        providerReference: reference,
                        status,
                        amount: usd(amount ?? 8_700n),
                        occurredAt: PROVIDER_TIME,
                        operationId: names === undefined ? operationId : names,
                      })),
                    },
              ),
            );
            await app.payoutCalls.advance(followUpOf(asked), { resolverUserId: actor });
            expect(fake.scripts.getPayoutStatus.callCount).toBe(0);
            const read = (await requestShown(s, operationId)).provider_read;
            if (read === null) throw new Error('nothing was read');
            expect(read.read_by_user_id).toBe(actor);
            return read.id;
          };
          const found = async (s: Seeded, operationId: string) => {
            const shown = await requestShown(s, operationId);
            return `${String(shown.provider_read?.found)} ${String(shown.outcome_step)}`;
          };
          /** Sent three times; the reports name two payouts, both failed. */
          const threeSends = async () => {
            const { s, operationId } = await notTaken();
            fake.scripts.createPayout.script(unavailable());
            await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
            fake.scripts.createPayout.script(declined());
            await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
            const [x, y] = [po(), po()];
            await about(operationId, x, 'failed');
            await about(operationId, y, 'failed', 1);
            return { s, operationId, x, y };
          };
          /** Sent twice, turned down, and no report ever came: stuck, and nobody named a payout. */
          const nobodyNamed = () => turnedDown(declined());

          test('sent three times, two named and failed: the list shows a third one that failed too; two people confirm, a third sends a new request', async () => {
            const { s, operationId, x, y } = await threeSends();
            expect(await why(retry(s.payout.id, STAFF))).toBe('EARLIER_REQUEST_UNDECIDED');
            expect(await why(tryClose(s))).toBe('PAYOUT_STUCK');
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            const failed = [x, y, po()].map((reference) => ({
              reference,
              status: 'DECLINED' as const,
            }));
            const sent = calls();
            const readId = await listAs(s, operationId, failed);
            expect(await found(s, operationId)).toBe('FAILED CONFIRM_FOUND');
            // the question names the company's own account and starts at the request
            const [intent] = await inTx((tx) =>
              payoutReleaseIntentRepository.listReleaseIntents(tx, s.payout.id),
            );
            const [query] = fake.sentInputs('listPayouts').slice(-1);
            expect(query).toMatchObject({ notBefore: intent?.askedAt });
            // found by one person: nothing may go out yet
            expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
            expect(await why(settle(s, operationId, 'CONFIRM', STAFF, readId))).toBe(
              'SECOND_PERSON_NEEDED',
            );
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(calls()).toBe(sent);
            expect((await requestShown(s, operationId)).outcome).toBe('NOT_PAID');
            expect(await why(retry(s.payout.id, OTHER_STAFF))).toBe('SECOND_PERSON_NEEDED');
            const again = followUpOf(await retry(s.payout.id, randomUUID()));
            expect(again.operationId).not.toBe(operationId);
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
            expect(calls()).toBe(sent + 1);
          });

          test('sent three times, two named and failed, and the list shows that the third one was paid: PAID, and nothing is sent again', async () => {
            const { s, operationId, x, y } = await threeSends();
            const z = po();
            const readId = await listAs(s, operationId, [
              { reference: x, status: 'DECLINED' },
              { reference: y, status: 'DECLINED' },
              { reference: z, status: 'SUCCEEDED' },
            ]);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: 'PAID',
              providerPayoutReference: z,
            });
            // it stays settled, although the reports named only the two others
            expect(await requestShown(s, operationId)).toMatchObject({
              outcome: 'PAID',
              outcome_step: null,
            });
            expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
          });

          test('a report names a payout for this request, and its own data names another one: nobody can record it here', async () => {
            const { s, operationId, x, y } = await threeSends();
            const readId = await listAs(s, operationId, [
              { reference: x, status: 'DECLINED' },
              { reference: y, status: 'SUCCEEDED', names: randomUUID() },
            ]);
            expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
            expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
              'NOTHING_TO_CONFIRM',
            );
            expect((await payoutNow(s.payout.id)).state).not.toBe('PAID');
          });

          /** A "paid" report that joins nothing: only the payout's own data names the request (G-COM-002-20). */
          const paidByOwnData = (s: Seeded, operationId: string, reference: string | null) =>
            deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'CONFIRMED',
              providerReference: reference,
              named: {
                request: operationId,
                account: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
              },
              amountMinor: 8_700n,
              occurredAt: minute(1),
            });

          test('"paid" is reported and only the payout’s own data names the request: the list must show it, and two people record it', async () => {
            const { s, operationId } = await nobodyNamed();
            const x = po();
            await paidByOwnData(s, operationId, x);
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            // a list without that payout settles nothing, although another one of the request failed
            await listAs(s, operationId, [{ reference: po(), status: 'DECLINED' }]);
            expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
            const readId = await listAs(s, operationId, [{ reference: x, status: 'SUCCEEDED' }]);
            expect(await found(s, operationId)).toBe('PAID CONFIRM_FOUND');
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: 'PAID',
              providerPayoutReference: x,
            });
            expect(await requestShown(s, operationId)).toMatchObject({
              outcome: 'PAID',
              outcome_step: null,
            });
          });

          test('the same report without a payout: nothing can be asked', async () => {
            const { s, operationId } = await nobodyNamed();
            await paidByOwnData(s, operationId, null);
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
          });

          test('confirmed failed, then "paid" is reported by the payout’s own data only: the list is asked again, and PAID can be recorded', async () => {
            const { s, operationId } = await nobodyNamed();
            const x = po();
            const failed = await listAs(s, operationId, [{ reference: x, status: 'DECLINED' }]);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, failed);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
            await paidByOwnData(s, operationId, x);
            expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            const readId = await listAs(s, operationId, [{ reference: x, status: 'SUCCEEDED' }]);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: 'PAID',
              providerPayoutReference: x,
            });
          });

          test('too busy and nothing said: the list is not read while the same request can go out again', async () => {
            const { s, operationId } = await notTaken();
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
            await expect(settle(s, operationId, 'READ', STAFF)).rejects.toBeDefined();
            expect(followUpOf(await repeat(s.payout.id)).operationId).toBe(operationId);
          });

          test('nobody named a payout and the payout is stuck: found failed by the request’s id, it is FAILED and a third person sends it again', async () => {
            const { s, operationId } = await nobodyNamed();
            expect((await app.queries.getPayoutAsStaff(s.payout.id)).stuck_step).toBeNull();
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            const x = po();
            const readId = await listAs(s, operationId, [
              { reference: x, status: 'DECLINED' },
              // another job of the same company, and one of another amount that names nothing
              { reference: po(), status: 'SUCCEEDED', names: randomUUID() },
              { reference: po(), status: 'SUCCEEDED', names: null, amount: 1n },
            ]);
            // the one that names nothing is told to whoever confirms; the other job's is not
            expect((await requestShown(s, operationId)).provider_read).toMatchObject({
              unnamed_payouts: 1,
            });
            expect(await why(settle(s, operationId, 'CONFIRM', STAFF, readId))).toBe(
              'SECOND_PERSON_NEEDED',
            );
            world.recorded.length = 0;
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(movesOf().map(([operation]) => operation)).toEqual(['failPayoutRelease']);
            expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
              true,
            );
            const again = followUpOf(await retry(s.payout.id, randomUUID()));
            // a "paid" report about that payout, after all: nothing goes out
            const before = calls();
            await about(operationId, x, 'paid', 5);
            expect(await app.payoutCalls.advance(again)).toMatchObject({
              reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
            });
            expect(calls()).toBe(before);
          });

          test('nobody named a payout and the payout is stuck: found paid by the request’s id, it is released and PAID', async () => {
            const { s, operationId } = await nobodyNamed();
            const x = po();
            const readId = await listAs(s, operationId, [{ reference: x, status: 'SUCCEEDED' }]);
            expect(await found(s, operationId)).toBe('PAID CONFIRM_FOUND');
            expect((await requestShown(s, operationId)).provider_read).not.toHaveProperty(
              'unnamed_payouts',
            );
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect(await payoutNow(s.payout.id)).toMatchObject({
              state: 'PAID',
              providerPayoutReference: x,
            });
          });

          test.each<readonly [string, readonly Omit<Listed, 'reference'>[] | null]>([
            ['nothing of this request', []],
            ['a list that is not whole', null],
            [
              'a paid payout of this amount that names no request',
              [{ status: 'DECLINED' }, { status: 'SUCCEEDED', names: null }],
            ],
            ['one still under way', [{ status: 'PENDING' }]],
            ['two that were paid', [{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }]],
            ['a payment of another amount', [{ status: 'SUCCEEDED', amount: 8_600n }]],
          ])(
            'the provider shows %s: that proves nothing, the payout stays blocked and in sight',
            async (_name, payouts) => {
              const { s, operationId } = await nobodyNamed();
              const readId = await listAs(
                s,
                operationId,
                payouts?.map((one) => ({ ...one, reference: po() })) ?? null,
              );
              expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
              expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
                'NOTHING_TO_CONFIRM',
              );
              expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
              expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(
                true,
              );
              expect(await why(tryClose(s))).toBe('INTENT_OPEN');
            },
          );

          test.each(['SUCCEEDED', 'PENDING'] as const)(
            'PL-2: a payout of the same amount that was made by hand carries no request (%s): it settles nothing, the payout stays blocked and its item open',
            async (status) => {
              const { s, operationId } = await nobodyNamed();
              const before = calls();
              const byHand = { reference: po(), status, names: null };
              const readId = await listAs(s, operationId, [byHand]);
              expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
              expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
                'NOTHING_TO_CONFIRM',
              );
              const now = await payoutNow(s.payout.id);
              expect(now.state).toBe('RELEASE_PENDING');
              expect(now.providerPayoutReference).not.toBe(byHand.reference);
              expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(
                true,
              );
              // nothing goes out beside it, whoever asks
              expect(await why(retry(s.payout.id, randomUUID()))).toBeTypeOf('string');
              expect(await why(tryClose(s))).toBe('INTENT_OPEN');
              expect(calls()).toBe(before);
              // also not once a failed one is listed beside it that does carry the request
              await listAs(s, operationId, [{ reference: po(), status: 'DECLINED' }, byHand]);
              expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
            },
          );

          test('a report since the read refuses the confirmation, also one that agrees; the list is read again', async () => {
            const { s, operationId } = await nobodyNamed();
            const x = po();
            const failed = [{ reference: x, status: 'DECLINED' as const }];
            const readId = await listAs(s, operationId, failed);
            // the payout's own data names the request: such a report moves nothing (G-COM-002-20)
            await deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'DECLINED',
              providerReference: x,
              named: {
                request: operationId,
                account: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
              },
              amountMinor: null,
              occurredAt: minute(1),
            });
            expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
              'REPORT_SINCE_READ',
            );
            const again = await listAs(s, operationId, failed);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, again);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          });

          test('asked right after the last attempt: nothing can be confirmed yet, also when the list shows a failure; later it can', async () => {
            const { s, operationId } = await nobodyNamed();
            const failed = [{ reference: po(), status: 'DECLINED' as const }];
            await listAs(s, operationId, failed, STAFF, false);
            expect(await found(s, operationId)).toBe('NOTHING ASK_PROVIDER');
            const early = (await requestShown(s, operationId)).provider_read;
            expect(Date.parse(early?.too_early_until ?? '')).toBeGreaterThan(
              Date.parse(early?.read_at ?? ''),
            );
            await listAs(s, operationId, failed);
            expect(await found(s, operationId)).toBe('FAILED CONFIRM_FOUND');
            expect((await requestShown(s, operationId)).provider_read).not.toHaveProperty(
              'too_early_until',
            );
          });

          test('sent once more since the read: the list did not show what that made, so nothing is confirmed', async () => {
            const { s, operationId } = await nobodyNamed();
            const failed = [{ reference: po(), status: 'DECLINED' as const }];
            const readId = await listAs(s, operationId, failed);
            // no command sends a request in this state again; the rule does not rely on that
            await inTx((tx) => setTestPaymentCall(tx, operationId, 'SENT_ONCE_MORE'));
            expect(await why(settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId))).toBe(
              'REPORT_SINCE_READ',
            );
            const again = await listAs(s, operationId, failed);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, again);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          });

          test('too busy, and nobody named a payout: the same request is sent again while that is allowed; after that the list is asked', async () => {
            const { s, operationId } = await notTaken();
            expect((await app.queries.getPayoutAsStaff(s.payout.id)).way_out).toBe(
              'SEND_SAME_AGAIN',
            );
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
            await age(operationId, 23 * HOURS + 1);
            expect((await app.queries.getPayoutAsStaff(s.payout.id)).way_out).toBeNull();
            expect((await requestShown(s, operationId)).outcome_step).toBe('ASK_PROVIDER');
            const readId = await listAs(s, operationId, [{ reference: po(), status: 'DECLINED' }]);
            await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          });

          test('refused at its only attempt: it moved nothing, so a new request can be started and nothing is read', async () => {
            const { s, operationId } = await notTaken(
              scriptedFailure(PROVIDER_REJECTED, 'createPayout'),
            );
            expect((await app.queries.getPayoutAsStaff(s.payout.id)).stuck_step).toBe('START_NEW');
            expect((await requestShown(s, operationId)).outcome_step).toBeNull();
            expect(await why(settle(s, operationId, 'READ', STAFF))).toBe('RESOLVED');
          });
        });

        test('nothing shows a request that was sent again and is undecided: the sweep opens one item, once', async () => {
          const start = cases[
            'a repeat was asked and the failure is reported before it is sent'
          ] as () => Promise<Case>;
          const { s, operationId, references } = await start();
          expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
          await sweep();
          await sweep();
          expect(await itemStates(s.payout.id)).toEqual([
            'PROVIDER_ANSWER_CONFLICT:OPEN',
            'PROVIDER_NOT_APPLIED:RESOLVED',
          ]);
          const readId = await readAs(s, operationId, allFailed(references));
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
          await sweep();
          expect((await itemsOf(s.payout.id)).every((item) => item.status === 'RESOLVED')).toBe(
            true,
          );
        });

        test('the kept check cannot be changed, confirmed by its reader or deleted', async () => {
          const { s, operationId, references } = await paidThenFailed();
          const readId = await readAs(s, operationId, allFailed(references));
          const run = (sql: string, values: readonly string[] = [readId]) =>
            inTx((tx) => tx.query(sql, values));
          const table = 'commerce.payout_outcome_reviews';
          const by = `UPDATE ${table} SET confirmed_by_user_id = $2, confirmed_at = now() WHERE provider_read_id = $1`;
          await expect(run(by, [readId, STAFF])).rejects.toMatchObject({
            cause: { constraint: 'payout_outcome_reviews_second_person_check' },
          });
          await expect(
            run(`UPDATE ${table} SET finding = 'PAID' WHERE provider_read_id = $1`),
          ).rejects.toMatchObject({ cause: { constraint: 'payout_outcome_reviews_fixed' } });
          await expect(run(`DELETE FROM ${table} WHERE provider_read_id = $1`)).rejects.toThrow();
          await settle(s, operationId, 'CONFIRM', OTHER_STAFF, readId);
          await expect(run(by, [readId, randomUUID()])).rejects.toMatchObject({
            cause: { constraint: 'payout_outcome_reviews_fixed' },
          });
        });
      });

      describe('G-COM-005-19: the allowed retry ends without a payout too', () => {
        const again = async (s: Seeded, actor = STAFF) => {
          const { version } = await payoutNow(s.payout.id);
          return inTx((tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(actor),
              payoutId: s.payout.id,
              expectedVersion: version,
              reason: 'the cause is gone',
            }),
          );
        };
        /** Turned down twice, made and failed, and retried by STAFF. */
        const retried = async (answer: ScriptedOutcome<unknown>) => {
          const { s, operationId } = await turnedDown(answer);
          const reference = await madeThenFailed(operationId);
          await closeItems(s);
          return { s, reference, asked: followUpOf(await retry(s.payout.id, STAFF)) };
        };
        const refuse = async (asked: PayoutFollowUp) => {
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
          await app.payoutCalls.advance(asked);
        };

        test.each(noes)(
          'the first is %s, the retry refused: started again, paid once',
          async (_name, answer) => {
            const { s, asked } = await retried(answer());
            await refuse(asked);
            const next = followUpOf(await again(s));
            const before = calls();
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
            expect(calls()).toBe(before + 1);
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          },
        );

        test.each(noes)(
          'the first is %s, the retry withheld for a claim that then ends: started again, paid once',
          async (_name, answer) => {
            const { s, asked } = await retried(answer());
            const claim = {
              claimId: randomUUID(),
              workOrderId: s.workOrderId,
              serviceRequestId: randomUUID(),
              at: world.now,
            };
            await inTx((tx) =>
              consumedFactRepository.placeClaimHold(tx, { ...claim, eventId: randomUUID() }),
            );
            expect(await app.payoutCalls.advance(asked)).toMatchObject({
              reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
            });
            await inTx((tx) =>
              consumedFactRepository.releaseClaimHold(tx, { ...claim, eventId: randomUUID() }),
            );
            const next = followUpOf(await again(s));
            const before = calls();
            fake.scripts.createPayout.script(taken());
            expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
            expect(calls()).toBe(before + 1);
          },
        );

        test('the retry refused, then the first payout is reported paid after all: not started again', async () => {
          const { s, reference, asked } = await retried(declined());
          await refuse(asked);
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: reference,
            occurredAt: minute(2),
          });
          expect(await refusal(again(s))).toBe('EARLIER_REQUEST_UNDECIDED');
        });

        /** The ordinary way a payout fails, then the retry: the same limit, older than this rule. */
        const failedOnce = async () => {
          const { s, operationId, reference: providerReference } = await releasePending();
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference,
            operationId,
            amountMinor: null,
          });
          return { s, asked: followUpOf(await retry(s.payout.id, STAFF)) };
        };
        test.each([
          ['after a repeat that was turned down', () => retried(declined())],
          ['after an ordinary failure', failedOnce],
        ])(
          'the retry too busy, %s: it may have arrived, so only the same request may go out again, until a report names its payout and a person may read it',
          async (_name, given) => {
            const { s, asked } = await given();
            fake.scripts.createPayout.script(unavailable());
            await app.payoutCalls.advance(asked);
            // the reports are about the request before it, whose failure let this one be asked (G-COM-005-26)
            expect((await app.queries.getPayoutAsStaff(s.payout.id)).way_out).toBe(
              'SEND_SAME_AGAIN',
            );
            expect(await refusal(again(s))).toBe('EARLIER_REQUEST_UNDECIDED');
            const basis = async () => {
              const payout = await payoutNow(s.payout.id);
              const last = (await intents(s.payout.id)).at(-1);
              if (last === undefined) throw new Error('no request');
              return inTx((tx) =>
                stuckBasis(
                  {
                    releaseIntents: payoutReleaseIntentRepository,
                    reconciliation: reconciliationRepository,
                    providerEvents: providerEventRepository,
                    payoutReviews: payoutOutcomeReviewRepository,
                  },
                  tx,
                  payout,
                  last,
                ),
              );
            };
            expect(await basis()).toBeUndefined();
            const arrived = `po_${randomUUID().slice(0, 8)}`;
            await deliver({
              subject: 'PAYOUT_RELEASE',
              outcome: 'CONFIRMED',
              providerReference: arrived,
              operationId: asked.operationId,
            });
            expect(await basis()).toMatchObject({ references: [arrived] });
            expect(await refusal(repeat(s.payout.id, OTHER_STAFF))).toBe('PROVIDER_REPORTED');
            expect(await refusal(again(s))).toBe('EARLIER_REQUEST_UNDECIDED');
          },
        );
      });

      test('the repeat was taken and that payout later fails: staff may retry under a new id', async () => {
        const { s, operationId } = await notTaken();
        const reference = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(taken(reference));
        await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)));
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: reference,
        });
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        expect(followUpOf(await retry(s.payout.id, STAFF)).operationId).not.toBe(operationId);
      });

      test('the repeat is declined, then a report of another amount: nothing moves, a person looks', async () => {
        const { s, operationId } = await turnedDown(declined());
        const reported = await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amountMinor: 8_600n,
          operationId,
        });
        expect(reported.disposition).toBe('RECONCILIATION');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
      });

      test.each(noes)(
        'a second attempt without any repeat record is %s: the first one may still pay, so the payout stays blocked too',
        async (_name, answer) => {
          const s = await held();
          const followUp = followUpOf(await release(s.payout.id));
          // the process stopped after the first attempt was recorded and before it was applied
          fake.scripts.createPayout.script(unavailable(), answer());
          await callPaymentProvider(
            db(),
            fake.providers,
            {
              operation: 'createPayout',
              input: {
                operationId: followUp.operationId,
                payeeReference: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
                amount: usd(8_700n),
              },
            },
            { correlationId: 'test', cancellation: NEVER_CANCELLED },
          );
          await app.payoutCalls.advance(followUp);
          expect(calls()).toBe(2);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
          expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
          expect((await appRejection(retry(s.payout.id, STAFF))).code).toBe(
            'COMMERCE_INVALID_STATE_TRANSITION',
          );
        },
      );

      test('a first request that is declined with no payout made still fails the payout, as before', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(declined());
        await app.payoutCalls.advance(followUp);
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      });

      test('the item was closed before and shown again by the sweep: the repeat finds it by its request', async () => {
        const { s } = await notTaken();
        const [item] = await itemsOf(s.payout.id);
        await inTx((tx) =>
          reconciliationRepository.resolveReconciliationItem(tx, {
            id: String(item?.id),
            version: 1,
            resolvedByUserId: OTHER_STAFF,
            resolvedAt: world.now,
          }),
        );
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
        await sweep();
        fake.scripts.createPayout.script(taken());
        expect((await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)))).kind).toBe(
          'APPLIED',
        );
        expect(await itemStates(s.payout.id)).toEqual([
          'PROVIDER_NOT_APPLIED:RESOLVED',
          'PROVIDER_NOT_APPLIED:RESOLVED',
        ]);
      });

      test('an unclear answer: one item of its own takes over, and it is never repeated again', async () => {
        const { s, operationId } = await notTaken();
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
        expect(await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)))).toMatchObject({
          reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
          resolved: false,
        });
        expect(await itemStates(s.payout.id)).toEqual([
          'PROVIDER_NOT_APPLIED:RESOLVED',
          'PROVIDER_OUTCOME_UNKNOWN:OPEN',
        ]);
        expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
        // the ordinary rules for a lost answer hold from here: the report waits for a person
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          operationId,
          settles: true,
        });
        const current = await payoutNow(s.payout.id);
        const confirmed = await inTx((tx) =>
          app.commands.reconcilePayout(tx, {
            actor: person(STAFF),
            payoutId: s.payout.id,
            operationId,
            action: 'CONFIRM',
            reason: 'seen at the provider',
            expectedVersion: current.version,
          }),
        );
        expect(confirmed.data.result).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('refused at first, another amount, or a lost answer: not repeated', async () => {
        for (const answer of [
          scriptedFailure(PROVIDER_REJECTED, 'createPayout'),
          scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'),
          released('SUCCEEDED', 8_600n),
        ]) {
          const { s } = await notTaken(answer);
          expect(await refusal(repeat(s.payout.id))).toBe('REPEAT_NOT_APPLICABLE');
        }
      });

      test('a report of any kind before it: refused, a person looks first', async () => {
        for (const outcome of ['CONFIRMED', 'DECLINED'] as const) {
          const { s, operationId } = await notTaken();
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome,
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            amountMinor: outcome === 'DECLINED' ? null : 8_700n,
            operationId,
          });
          expect(await refusal(repeat(s.payout.id))).toBe('PROVIDER_REPORTED');
        }
      });

      test('a claim: refused at the button, and between the button and the send nothing goes out', async () => {
        const first = await notTaken();
        await openClaim(first.s);
        expect(await refusal(repeat(first.s.payout.id))).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');

        const second = await notTaken();
        const asked = await repeat(second.s.payout.id);
        const before = calls();
        await openClaim(second.s);
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(before);
        expect((await intents(second.s.payout.id))[0]?.resolution).toBe('RECONCILIATION');
        expect(await itemStates(second.s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      });

      test('an unanswered risk check ends the repeat too: it never waits to go out later', async () => {
        const { s } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        world.risk.set(s.payeeOrganizationId, 'UNKNOWN');
        await app.payoutCalls.advance(followUpOf(asked));
        world.risk.set(s.payeeOrganizationId, 'CLEAR');
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(before);
        expect((await intents(s.payout.id))[0]?.resolution).toBe('RECONCILIATION');
      });

      test('the process stopped before the send: nothing goes out later, and a person may ask again', async () => {
        const { s } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        await sweep();
        expect((await intents(s.payout.id))[0]?.resolution).toBe('RECONCILIATION');
        await app.payoutCalls.advance(followUpOf(asked));
        expect(calls()).toBe(before);
        expect(await itemStates(s.payout.id)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        fake.scripts.createPayout.script(taken());
        expect((await app.payoutCalls.advance(followUpOf(await repeat(s.payout.id)))).kind).toBe(
          'APPLIED',
        );
      });

      test('the database keeps each repeat: what was asked is fixed, the result is written once, one is open at a time, nothing is deleted', async () => {
        const { s, operationId } = await notTaken();
        const third = randomUUID();
        const insert = () =>
          rows(
            `INSERT INTO commerce.payout_release_repeats
               (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
                after_attempt)
             VALUES ($1, 2, $2, $3, now(), 1) RETURNING id`,
            [operationId, OTHER_STAFF, third],
          );
        const change = (what: string) =>
          rows(
            `UPDATE commerce.payout_release_repeats SET ${what} WHERE operation_id = $1 RETURNING id`,
            [operationId],
          );
        const asked = await repeat(s.payout.id);
        await expect(insert()).rejects.toMatchObject({
          cause: { constraint: 'payout_release_repeats_open_key' },
        });
        for (const what of [
          'asked_by_user_id = gen_random_uuid()',
          "asked_at = asked_at + interval '1 day'",
          'sequence_number = 7',
          'after_attempt = 7',
        ]) {
          await expect(change(what), what).rejects.toMatchObject({
            cause: { constraint: 'payout_release_repeats_ask_fixed' },
          });
        }
        fake.scripts.createPayout.script(taken());
        await app.payoutCalls.advance(followUpOf(asked));
        await expect(change("resolution = 'RECONCILIATION'")).rejects.toMatchObject({
          cause: { constraint: 'payout_release_repeats_resolved_fixed' },
        });
        await expect(
          rows('DELETE FROM commerce.payout_release_repeats WHERE operation_id = $1', [
            operationId,
          ]),
        ).rejects.toThrow();
        // a request still on its way is never repeated
        const open = await held();
        const waiting = followUpOf(await release(open.payout.id));
        await expect(
          rows(
            `INSERT INTO commerce.payout_release_repeats
               (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
                after_attempt)
             VALUES ($1, 1, $2, $3, now(), 1) RETURNING id`,
            [waiting.operationId, OTHER_STAFF, STAFF],
          ),
        ).rejects.toMatchObject({
          cause: { constraint: 'payout_release_repeats_request_ended' },
        });
      });

      test('a replayed key sends nothing', async () => {
        const { s } = await notTaken();
        const asked = await repeat(s.payout.id);
        const before = calls();
        await app.payoutCalls.advance(followUpOf(asked), { noResend: true });
        expect(calls()).toBe(before);
      });
    });

    describe('Part 10 (owner decision 2026-12-02): a staff member retries a failed payout', () => {
      /** A payout the provider reported failed before its release was applied. */
      async function failedPayout(
        subject: 'PAYOUT_PAID' | 'PAYOUT_RELEASE' = 'PAYOUT_PAID',
      ): Promise<{
        s: Seeded;
        operationId: string;
        reference: string;
      }> {
        const pending = await releasePending();
        await deliver({
          subject,
          outcome: 'DECLINED',
          providerReference: pending.reference,
          operationId: pending.operationId,
          amountMinor: null,
        });
        expect((await payoutNow(pending.s.payout.id)).state).toBe('FAILED');
        world.recorded.length = 0;
        return pending;
      }

      test('the retry asks again under a new operation id: FAILED -> RELEASE_PENDING, audited; the provider sees a new payout, then RELEASED and PAID', async () => {
        const { s, operationId: first, reference: firstReference } = await failedPayout();
        expect((await payoutNow(s.payout.id)).providerPayoutReference).toBe(firstReference);

        const retried = await retry(s.payout.id);
        expect(retried.outcome).toBe('changed');
        const followUp = followUpOf(retried);
        expect(followUp.operationId).not.toBe(first);
        // the failed attempt's reference left the payout; nothing was sent in the request
        expect(await payoutNow(s.payout.id)).toMatchObject({
          state: 'RELEASE_PENDING',
          providerPayoutReference: null,
        });
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect(movesOf()).toEqual([['retryPayoutRelease', 'RELEASE_PENDING', OTHER_STAFF]]);
        expect(
          (await intents(s.payout.id)).map((intent) => [intent.operationId, intent.resolution]),
        ).toEqual([
          [first, 'APPLIED'],
          [followUp.operationId, null],
        ]);
        const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
          (row) => row.resource_id === s.payout.id && row.action === 'payout.release.retry',
        );
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ reason: 'test retry' });
        expect(audit[0]?.after_summary).toMatchObject({
          operation_id: followUp.operationId,
          retry_of_operation_id: first,
          rule_policy_name: RULE_POLICY,
        });

        // after the commit the provider is asked once more, under the new operation id
        const second = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(
          succeed({
            status: 'PENDING',
            providerReference: second,
            amount: null,
            occurredAt: PROVIDER_TIME,
          }),
        );
        expect(await app.payoutCalls.advance(followUp)).toEqual({
          kind: 'WAITING',
          reason: 'PENDING',
        });
        expect(fake.scripts.createPayout.callCount).toBe(2);
        world.recorded.length = 0;
        expect(
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference: second,
            operationId: followUp.operationId,
          }),
        ).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
        expect(await payoutNow(s.payout.id)).toMatchObject({
          state: 'RELEASED',
          providerPayoutReference: second,
        });
        expect(
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: second,
          }),
        ).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      });

      test('a report about the replaced attempt moves nothing: a repeated failure is already applied, anything else reaches a person', async () => {
        const { s, operationId: first, reference: firstReference } = await failedPayout();
        await retry(s.payout.id);
        world.recorded.length = 0;

        expect(
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference: firstReference,
            amountMinor: null,
          }),
        ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
        expect(await itemsOf(s.payout.id)).toEqual([]);
        expect(
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'DECLINED',
            providerReference: firstReference,
            operationId: first,
            amountMinor: null,
          }),
        ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
        const late = await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: firstReference,
          operationId: first,
        });
        expect(late.disposition).toBe('RECONCILIATION');
        expect(await payoutNow(s.payout.id)).toMatchObject({
          state: 'RELEASE_PENDING',
          providerPayoutReference: null,
        });
        expect(movesOf()).toEqual([]);
      });

      test('G-COM-002-19: only the failure of this call and this payout reference counts as applied', async () => {
        const { s, operationId, reference } = await failedPayout();
        const other = await failedPayout();
        await retry(s.payout.id);
        const known = (input: { operationId?: string; providerReference?: string }) =>
          inTx((tx) =>
            providerEventRepository.hasAppliedPayoutFailure(tx, {
              provider: s.payout.provider,
              operationId,
              providerReference: reference,
              ...input,
            }),
          );
        expect(await known({})).toBe(true);
        expect(await known({ providerReference: other.reference })).toBe(false);
        expect(await known({ operationId: other.operationId })).toBe(false);
      });

      test('G-COM-002-19: a failure applied from a report of another kind does not make this one known', async () => {
        const { s, operationId: first, reference } = await failedPayout('PAYOUT_RELEASE');
        await retry(s.payout.id);
        // nor does the same report, kept with a person and never applied, a second time
        for (const disposition of ['RECONCILIATION', 'RECONCILIATION']) {
          expect(
            await deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'DECLINED',
              providerReference: reference,
              operationId: first,
              amountMinor: null,
            }),
          ).toMatchObject({ disposition });
        }
      });

      test('everything a release checks is checked again: an open claim refuses the retry and nothing is written', async () => {
        const { s } = await failedPayout();
        await openClaim(s);
        const before = await payoutNow(s.payout.id);
        await expect(retry(s.payout.id)).rejects.toMatchObject({
          code: 'COMMERCE_PAYOUT_NOT_ELIGIBLE',
        });
        expect(await payoutNow(s.payout.id)).toEqual(before);
        expect(await intents(s.payout.id)).toHaveLength(1);
      });

      test('refusals: not failed, a member of the payee company, a system actor, no reason, a stale version', async () => {
        const heldPayout = await held();
        await expect(retry(heldPayout.payout.id)).rejects.toMatchObject({
          code: 'COMMERCE_INVALID_STATE_TRANSITION',
        });
        const { s } = await failedPayout();
        const member = randomUUID();
        world.memberships.set(member, [s.payeeOrganizationId]);
        await expect(retry(s.payout.id, member)).rejects.toMatchObject({
          code: 'COMMERCE_ACTOR_NOT_PERMITTED',
        });
        await expect(retry(s.payout.id, await payerOf(s))).rejects.toMatchObject({
          code: 'COMMERCE_ACTOR_NOT_PERMITTED',
        });
        const setUp = randomUUID();
        await setUpBy(s, setUp);
        await expect(retry(s.payout.id, setUp)).rejects.toMatchObject({
          details: { precondition: 'PAYEE_SET_UP_BY_YOU' },
        });
        const current = await payoutNow(s.payout.id);
        const ask = (input: Record<string, unknown>) =>
          inTx((tx) =>
            app.commands.retryFailedPayout(tx, {
              actor: person(OTHER_STAFF),
              payoutId: s.payout.id,
              expectedVersion: current.version,
              reason: 'test retry',
              ...input,
            }),
          );
        await expect(ask({ actor: { type: 'system', id: 'commerce.sweep' } })).rejects.toThrow();
        await expect(ask({ reason: '   ' })).rejects.toMatchObject({
          code: 'COMMERCE_REQUEST_INVALID',
        });
        await expect(ask({ expectedVersion: current.version - 1 })).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        });
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        expect(await intents(s.payout.id)).toHaveLength(1);
      });

      test('two staff retrying at once: one new request, one move', async () => {
        const { s } = await failedPayout();
        const settled = await Promise.allSettled([
          retry(s.payout.id, STAFF),
          retry(s.payout.id, OTHER_STAFF),
        ]);
        expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
        expect(await intents(s.payout.id)).toHaveLength(2);
        expect(movesOf().map((move) => move[0])).toEqual(['retryPayoutRelease']);
      });

      test('the database clears a provider reference only on the retry move', async () => {
        const { s, operationId, reference } = await releasePending();
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
        });
        let constraint: unknown;
        try {
          await rows('UPDATE commerce.payouts SET provider_payout_reference = NULL WHERE id = $1', [
            s.payout.id,
          ]);
        } catch (error) {
          constraint = (error as { cause?: { constraint?: string } }).cause?.constraint ?? error;
        }
        expect(constraint).toBe('payouts_provider_reference_fixed');
      });
    });

    describe('Part 14: the call answers after a report was applied', () => {
      type Answer = Record<string, unknown> | (() => never);
      const finalAnswer = (status: string, providerReference: string | null): Answer => ({
        status,
        providerReference,
        amount: status === 'SUCCEEDED' ? usd(8_700n) : null,
        occurredAt: PROVIDER_TIME,
      });

      /**
       * A release whose call is with the provider and has not answered; `answer` lets it answer.
       * `first` runs before the call is sent; `database` is the one its process uses.
       */
      async function inFlight(
        options: {
          readonly first?: (call: { operationId: string; reference: string }) => Promise<unknown>;
          readonly database?: Database;
          readonly payeeOrganizationId?: string;
        } = {},
      ) {
        const s = await held(options.payeeOrganizationId);
        const followUp = followUpOf(await release(s.payout.id));
        const reference = `po_${randomUUID().slice(0, 8)}`;
        await options.first?.({ operationId: followUp.operationId, reference });
        let open: (value: Answer) => void = () => undefined;
        const gate = new Promise<Answer>((resolve) => {
          open = resolve;
        });
        let entered: () => void = () => undefined;
        const sending = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let sent = 0;
        const waiting = composeFor(
          options.database ?? db(),
          world,
          registerPaymentProviders({
            gateway: fake.gateway,
            payouts: {
              ...fake.payouts,
              createPayout: async () => {
                sent += 1;
                entered();
                const answer = await gate;
                return (typeof answer === 'function' ? answer() : answer) as never;
              },
            },
          }),
        );
        const advancing = waiting.payoutCalls.advance(followUp);
        await sending;
        return {
          s,
          operationId: followUp.operationId,
          reference,
          sent: () => sent,
          answer: (value: Answer) => {
            open(value);
            return advancing;
          },
        };
      }
      const failedReport = (call: { operationId: string; reference: string }, settles?: true) =>
        deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'DECLINED',
          providerReference: call.reference,
          amountMinor: null,
          operationId: call.operationId,
          ...(settles === undefined ? {} : { settles }),
        });
      const createdReport = (call: { operationId: string; reference: string }, settles?: true) =>
        deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: call.reference,
          operationId: call.operationId,
          ...(settles === undefined ? {} : { settles }),
        });
      const conflictItem = expect.objectContaining({
        kind: 'PROVIDER_ANSWER_CONFLICT',
        status: 'OPEN',
        provider_event_id: null,
      }) as unknown;
      const closeItem = (s: Seeded, itemId: string) =>
        inTx((tx) =>
          closeByHand(tx, {
            actor: person(STAFF),
            paymentId: s.payout.paymentId,
            reconciliationItemId: itemId,
            reason: 'the provider confirms that nothing was paid',
            expectedVersion: 1,
          }),
        );
      const retryRefused = {
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' },
      };
      /** No answer of this call is expected any more: its caller stalled past the lease. */
      const giveUpOn = (call: { operationId: string }) =>
        inTx((tx) => lapseTestPaymentCall(tx, call.operationId));
      /** A retry pressed once the first call counts as lost; its answer may still land later. */
      const retryAfterLoss = async (call: { s: Seeded; operationId: string }) => {
        await giveUpOn(call);
        return retry(call.s.payout.id);
      };
      /** The guard of every retry: the earlier call has not answered for itself. */
      const undecided = {
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'EARLIER_REQUEST_UNDECIDED' },
      };

      for (const settles of [undefined, true] as const) {
        const when = settles === true ? 'the call record settled first' : 'the record not settled';
        test(`a failed report, then the answer that it was made (${when}): one item, nothing moves, and no retry until a person closes it`, async () => {
          const call = await inFlight();
          const { s } = call;
          expect((await failedReport(call, settles)).disposition).toBe('APPLIED');
          const before = await payoutNow(s.payout.id);
          expect(before.state).toBe('FAILED');
          world.recorded.length = 0;
          expect(await call.answer(finalAnswer('SUCCEEDED', call.reference))).toEqual({
            kind: 'RESOLVED',
            resolution: 'APPLIED',
          });
          expect(await payoutNow(s.payout.id)).toEqual(before);
          expect(movesOf()).toEqual([]);
          const items = await itemsOf(s.payout.id);
          expect(items).toEqual([conflictItem]);

          // the second payout: refused while the item is open, nothing recorded and nothing sent
          await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
          expect(await intents(s.payout.id)).toHaveLength(1);
          expect(await payoutNow(s.payout.id)).toEqual(before);
          expect(call.sent()).toBe(1);
          expect(fake.scripts.createPayout.callCount).toBe(0);

          // a person who checked closes it; only then may staff ask again
          await closeItem(s, items[0]?.id ?? '');
          if (settles === true) await giveUpOn(call);
          // OD-COM-002-04: not by the person who closed it
          await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject({
            code: 'COMMERCE_PRECONDITION_NOT_MET',
            details: { precondition: 'SECOND_PERSON_NEEDED' },
          });
          expect((await retry(s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');
        });

        test(`a created and paid report, then a declined answer (${when}): one item, the payout stays PAID`, async () => {
          const call = await inFlight();
          const { s } = call;
          expect((await createdReport(call, settles)).disposition).toBe('APPLIED');
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: call.reference,
            operationId: call.operationId,
          });
          const before = await payoutNow(s.payout.id);
          expect(before.state).toBe('PAID');
          world.recorded.length = 0;
          expect(await call.answer(finalAnswer('DECLINED', null))).toMatchObject({
            kind: 'RESOLVED',
          });
          expect(await payoutNow(s.payout.id)).toEqual(before);
          expect(movesOf()).toEqual([]);
          expect(await itemsOf(s.payout.id)).toEqual([conflictItem]);
          expect(call.sent()).toBe(1);
        });

        test(`answers that say nothing against the report stay quiet (${when})`, async () => {
          for (const status of ['SUCCEEDED', 'PENDING'] as const) {
            const call = await inFlight();
            await createdReport(call, settles);
            await call.answer(finalAnswer(status, call.reference));
            expect(await itemsOf(call.s.payout.id)).toEqual([]);
            expect((await payoutNow(call.s.payout.id)).state).toBe('RELEASED');
          }
          const lost = await inFlight();
          await createdReport(lost, settles);
          await lost.answer(() => {
            throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
              provider: 'scripted',
              operation: 'createPayout',
            });
          });
          expect(await itemsOf(lost.s.payout.id)).toEqual([]);
          const failed = await inFlight();
          await failedReport(failed, settles);
          await failed.answer(finalAnswer('DECLINED', failed.reference));
          expect(await itemsOf(failed.s.payout.id)).toEqual([]);
          // both say it failed: the retry is open as before
          expect((await retry(failed.s.payout.id)).outcome).toBe('changed');
        });
      }

      for (const settles of [undefined, true] as const) {
        const when = settles === true ? 'the call record settled first' : 'the record not settled';
        test(`G-COM-002-19: a failure is reported while the call has not answered (${when}): no second payout is asked for or sent`, async () => {
          const call = await inFlight();
          const { s } = call;
          expect((await failedReport(call, settles)).disposition).toBe('APPLIED');
          const before = await payoutNow(s.payout.id);
          expect(before.state).toBe('FAILED');
          await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          // the first call answers after all: the money left once
          await call.answer(finalAnswer('SUCCEEDED', call.reference));
          await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
          expect(await payoutNow(s.payout.id)).toEqual(before);
          expect(await intents(s.payout.id)).toHaveLength(1);
          expect(call.sent()).toBe(1);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        });

        test(`G-COM-002-19: the call never answers (${when}): once no answer can come, the reported failure lets staff retry`, async () => {
          const call = await inFlight();
          const { s } = call;
          await failedReport(call, settles);
          await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          await giveUpOn(call);
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          const again = followUpOf(await retry(s.payout.id));
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(1);
          await call.answer(finalAnswer('DECLINED', call.reference));
        });
      }

      test('G-COM-002-19: a lost call that was sent twice stays undecided: one failure says nothing about the other send', async () => {
        const call = await inFlight();
        await inTx((tx) => setTestPaymentCall(tx, call.operationId, 'SENT_TWICE'));
        await failedReport(call);
        await giveUpOn(call);
        expect((await payoutNow(call.s.payout.id)).state).toBe('FAILED');
        await expect(retry(call.s.payout.id)).rejects.toMatchObject(undecided);
        expect(await intents(call.s.payout.id)).toHaveLength(1);
        await call.answer(finalAnswer('PENDING', call.reference));
      });

      test('G-COM-002-19: sent twice, answered "pending", then failed: the answer names the payout that failed, so staff may retry', async () => {
        const call = await inFlight();
        await call.answer(finalAnswer('PENDING', call.reference));
        await inTx((tx) => setTestPaymentCall(tx, call.operationId, 'SENT_TWICE'));
        await failedReport(call);
        expect((await retry(call.s.payout.id)).outcome).toBe('changed');
      });

      // review MAJOR 1: "pending" is no result, but it names the payout the provider took
      for (const subject of ['PAYOUT_RELEASE', 'PAYOUT_PAID'] as const) {
        for (const settles of [undefined, true] as const) {
          const how = `${subject}, ${settles === true ? 'settled first' : 'not settled'}`;
          const failedFirst = async () => {
            const call = await inFlight();
            await deliver({
              subject,
              outcome: 'DECLINED',
              providerReference: call.reference,
              amountMinor: null,
              operationId: call.operationId,
              ...(settles === undefined ? {} : { settles }),
            });
            expect((await payoutNow(call.s.payout.id)).state).toBe('FAILED');
            return call;
          };

          test(`a failed report, then a pending answer about ANOTHER payout (${how}): one item, and no retry`, async () => {
            const call = await failedFirst();
            await call.answer(finalAnswer('PENDING', `${call.reference}_other`));
            expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
            await expect(retry(call.s.payout.id)).rejects.toMatchObject(retryRefused);
            expect((await payoutNow(call.s.payout.id)).state).toBe('FAILED');
          });

          test(`the same, landing after the retry committed (${how}): one item, and the retry sends nothing`, async () => {
            const call = await failedFirst();
            const again = followUpOf(await retryAfterLoss(call));
            await call.answer(finalAnswer('PENDING', `${call.reference}_other`));
            expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
            expect(await app.payoutCalls.advance(again)).toMatchObject({
              reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
              resolved: true,
            });
            expect(fake.scripts.createPayout.callCount).toBe(0);
          });

          test(`a pending answer about the SAME payout (${how}) is the ordinary flow: no item, before or after the retry`, async () => {
            const before = await failedFirst();
            await before.answer(finalAnswer('PENDING', before.reference));
            expect(await itemsOf(before.s.payout.id)).toEqual([]);
            expect((await retryAfterLoss(before)).outcome).toBe('changed');

            const after = await failedFirst();
            const again = followUpOf(await retryAfterLoss(after));
            await after.answer(finalAnswer('PENDING', after.reference));
            expect(await itemsOf(after.s.payout.id)).toEqual([]);
            fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
            expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          });
        }
      }

      const sweepFacts = () =>
        app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime()),
          factBatch: 1000,
          intentBatch: 1000,
        });

      // review of #762: a report held at receipt keeps `HELD`; that it was applied is on its sweep row
      test.each([
        ['the same payout', '', false],
        ['ANOTHER payout', '_other', true],
      ] as const)(
        'a failed report held before the call and applied by the sweep, a retry, then a pending answer about %s',
        async (_name, suffix, conflict) => {
          const call = await inFlight({
            first: async (early) => {
              expect((await failedReport(early)).disposition).toBe('HELD');
            },
          });
          const { s } = call;
          await sweepFacts();
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          const again = followUpOf(await retryAfterLoss(call));
          await call.answer(finalAnswer('PENDING', `${call.reference}${suffix}`));
          expect(await itemsOf(s.payout.id)).toEqual(conflict ? [conflictItem] : []);
          if (!conflict) fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(again)).kind).toBe(
            conflict ? 'RECONCILIATION' : 'APPLIED',
          );
          expect(fake.scripts.createPayout.callCount).toBe(conflict ? 0 : 1);
        },
      );

      /** `work` runs once: after the pending answer was saved, before Commerce compares it. */
      const slowAfterSaving = (
        work: (call: Awaited<ReturnType<typeof inFlight>>) => Promise<void>,
      ) => {
        const seen: { call?: Awaited<ReturnType<typeof inFlight>>; ran: boolean } = { ran: false };
        const real = db();
        const database: Database = {
          ...real,
          transaction: (async (step: Parameters<Database['transaction']>[0]) => {
            const { call } = seen;
            if (call !== undefined && !seen.ran) {
              const saved = await inTx((tx) => readPaymentCall(tx, call.operationId));
              if (saved?.status === 'PENDING' && saved.providerReference === call.reference) {
                seen.ran = true;
                await work(call);
              }
            }
            return real.transaction(step);
          }) as Database['transaction'],
        };
        return { seen, database };
      };

      test('a pending answer is saved, the sweep applies a held failure about that payout and staff retry before the comparison: no item', async () => {
        const { seen, database } = slowAfterSaving(async ({ s }) => {
          await sweepFacts();
          expect((await retry(s.payout.id)).outcome).toBe('changed');
        });
        const call = await inFlight({ database });
        seen.call = call;
        const report = await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'DECLINED',
          providerReference: call.reference,
          amountMinor: null,
          operationId: null,
        });
        expect(report.disposition).toBe('HELD');
        await call.answer(finalAnswer('PENDING', call.reference));
        expect(seen.ran).toBe(true);
        expect(await itemsOf(call.s.payout.id)).toEqual([]);
      });

      test('the same with a second held failure, which names no payout and which the sweep found already applied: only the applied one is compared', async () => {
        const { seen, database } = slowAfterSaving(async ({ s }) => {
          await sweepFacts();
          expect((await retry(s.payout.id)).outcome).toBe('changed');
        });
        const call = await inFlight({
          database,
          first: async (early) => {
            expect((await failedReport(early)).disposition).toBe('HELD');
            // the sweep takes the oldest provider time first
            const nameless = await deliver({
              subject: 'PAYOUT_RELEASE',
              outcome: 'DECLINED',
              providerReference: null,
              amountMinor: null,
              operationId: early.operationId,
              occurredAt: new Date(EVENT_TIME.getTime() + 60_000),
            });
            expect(nameless.disposition).toBe('HELD');
          },
        });
        seen.call = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        expect(seen.ran).toBe(true);
        expect(
          await rows(
            'SELECT outcome FROM commerce.provider_event_fact_sweeps WHERE restored_operation_id = $1 ORDER BY outcome',
            [call.operationId],
          ),
        ).toEqual([{ outcome: 'ALREADY_APPLIED' }, { outcome: 'APPLIED' }]);
        expect(await itemsOf(call.s.payout.id)).toEqual([]);
      });

      test.each([false, true])(
        'a failed report that names no payout says nothing about which one was taken: a pending answer opens an item (retried first: %s)',
        async (retried) => {
          const call = await inFlight();
          const { s } = call;
          const report = await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'DECLINED',
            providerReference: null,
            amountMinor: null,
            operationId: call.operationId,
          });
          expect(report.disposition).toBe('APPLIED');
          if (retried) await retryAfterLoss(call);
          await call.answer(finalAnswer('PENDING', call.reference));
          expect(await itemsOf(s.payout.id)).toEqual([conflictItem]);
        },
      );

      /** `before` runs once, at the payments package's claim: the first insert outside Commerce. */
      const racedClaim = (before: () => Promise<unknown>) => {
        let claimed = false;
        return composeFor(
          racedDatabase(db(), /^INSERT INTO (?!commerce\.)/, async () => {
            if (claimed) return;
            claimed = true;
            await before();
          }),
          world,
          fake.providers,
        );
      };

      test('a conflict that opens between the last check and the claim: the claim sends nothing and the request is closed', async () => {
        const call = await inFlight();
        await failedReport(call);
        const again = followUpOf(await retryAfterLoss(call));
        const raced = racedClaim(async () => {
          // still open here: the check before the claim had let the request through
          expect((await intents(call.s.payout.id)).at(-1)).toMatchObject({ resolution: null });
          await call.answer(finalAnswer('SUCCEEDED', call.reference));
        });
        expect(await raced.payoutCalls.advance(again)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, again.operationId))).toBeUndefined();
      });

      test('the same, and a person closes the conflict at once: nothing is sent, and the request waits', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        const again = followUpOf(await retryAfterLoss(call));
        const raced = racedClaim(() => call.answer(finalAnswer('SUCCEEDED', call.reference)));
        // the second check reads the risk hold before it looks for the conflict
        const get = world.risk.get.bind(world.risk);
        world.risk.get = (async (id: string) => {
          const [conflict] = await itemsOf(s.payout.id);
          if (conflict?.status === 'OPEN') await closeItem(s, conflict.id);
          return get(id);
        }) as never;
        expect(await raced.payoutCalls.advance(again)).toEqual({
          kind: 'WAITING',
          reason: 'IN_PROGRESS',
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect((await intents(s.payout.id)).at(-1)).toMatchObject({ resolution: null });
      });

      test('an open conflict comes before an unanswered claims read: the request is closed, not left waiting', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        const again = followUpOf(await retryAfterLoss(call));
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        world.claims.set(s.workOrderId, 'UNKNOWN');
        expect(await app.payoutCalls.advance(again)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        // the conflict is closed and the claims are known: the closed request still sends nothing
        const conflict = (await itemsOf(s.payout.id)).find(
          (item) => item.kind === 'PROVIDER_ANSWER_CONFLICT',
        );
        await closeItem(s, conflict?.id ?? '');
        world.claims.set(s.workOrderId, 'NONE');
        await app.payoutCalls.advance(again, { noResend: true });
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      /** The call's lease lapses; staff read what the provider shows and confirm it. */
      const staffSettle = async (
        call: Awaited<ReturnType<typeof inFlight>>,
        status: 'SUCCEEDED' | 'DECLINED',
      ) => {
        const { s, operationId } = call;
        await inTx((tx) => lapseTestPaymentCall(tx, operationId));
        const ask = async (action: 'READ' | 'CONFIRM') => {
          const { version } = await payoutNow(s.payout.id);
          return inTx((tx) =>
            app.commands.reconcilePayout(tx, {
              actor: person(STAFF),
              payoutId: s.payout.id,
              operationId,
              action,
              reason: 'the answer never came',
              expectedVersion: version,
            }),
          );
        };
        const read = await ask('READ');
        fake.scripts.getPayoutStatus.script(
          succeed({
            found: true,
            subject: 'PAYOUT_RELEASE',
            status,
            providerReference: call.reference,
            amount: usd(8_700n),
            occurredAt: PROVIDER_TIME,
          }),
        );
        await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });
        expect(await ask('CONFIRM')).toMatchObject({ data: { result: 'APPLIED' } });
      };

      test('a lost call read and confirmed by staff, then its late answer agrees: no item', async () => {
        const call = await inFlight();
        await staffSettle(call, 'SUCCEEDED');
        const before = await itemsOf(call.s.payout.id);
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        expect(await itemsOf(call.s.payout.id)).toEqual(before);
        expect(before.filter((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')).toEqual([]);
      });

      test.each([
        ['the same payout', '', false],
        ['ANOTHER payout', '_other', true],
      ] as const)(
        'staff read and confirmed that a lost call failed and retried; a late pending answer about %s',
        async (_name, suffix, conflict) => {
          const call = await inFlight();
          await staffSettle(call, 'DECLINED');
          const again = followUpOf(await retryAfterLoss(call));
          await call.answer(finalAnswer('PENDING', `${call.reference}${suffix}`));
          const kinds = (await itemsOf(call.s.payout.id)).map((item) => item.kind);
          expect(kinds.includes('PROVIDER_ANSWER_CONFLICT')).toBe(conflict);
          if (conflict) {
            expect(await app.payoutCalls.advance(again)).toMatchObject({
              reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
              resolved: true,
            });
            expect(fake.scripts.createPayout.callCount).toBe(0);
          }
        },
      );

      test('a replaced attempt is compared with its applied reports only, not with a refused one', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        await retryAfterLoss(call);
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: `${call.reference}_other`,
          amountMinor: null,
          operationId: call.operationId,
        });
        for (const item of await itemsOf(s.payout.id)) await closeItem(s, item.id);
        const before = await itemsOf(s.payout.id);
        expect(before.length).toBeGreaterThan(0);
        await call.answer(finalAnswer('PENDING', call.reference));
        expect(await itemsOf(s.payout.id)).toEqual(before);
      });

      test('a release already with a person: its answer opens no second item', async () => {
        const call = await inFlight();
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: call.reference,
          amountMinor: 8_701n,
          operationId: call.operationId,
        });
        expect((await intents(call.s.payout.id))[0]).toMatchObject({
          resolution: 'RECONCILIATION',
        });
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        expect((await itemsOf(call.s.payout.id)).map((item) => item.kind)).toEqual([
          'PROVIDER_FACT_REFUSED',
        ]);
        expect((await payoutNow(call.s.payout.id)).state).toBe('RELEASE_PENDING');
      });

      test('a created report, then the answer that the call was not taken: one item, the payout stays released', async () => {
        const call = await inFlight();
        await createdReport(call);
        await call.answer(() => {
          throw providerFailure(PROVIDER_UNAVAILABLE, {
            provider: 'scripted',
            operation: 'createPayout',
          });
        });
        expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
        expect((await payoutNow(call.s.payout.id)).state).toBe('RELEASED');
      });

      test.each([
        ['refused', PROVIDER_REJECTED],
        ['too busy', PROVIDER_UNAVAILABLE],
      ] as const)(
        'G-COM-005-19: sent once, reported failed, then the answer is "%s": the two contradict each other, so no retry, also once the item is closed',
        async (_name, failure) => {
          const call = await inFlight();
          const { s } = call;
          await failedReport(call);
          await call.answer(() => {
            throw providerFailure(failure, { provider: 'scripted', operation: 'createPayout' });
          });
          expect(await itemsOf(s.payout.id)).toEqual([conflictItem]);
          await closeAll(s);
          await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        },
      );

      test('the answer lands after the retry committed: the first request is compared with its own failure, and the retry sends nothing', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        const again = followUpOf(await retryAfterLoss(call));
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        expect(await itemsOf(s.payout.id)).toEqual([conflictItem]);

        expect(await app.payoutCalls.advance(again)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(call.sent()).toBe(1);
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, again.operationId))).toBeUndefined();

        // closing the conflict item does not wake the closed request: a repeated key sends nothing
        const conflict = (await itemsOf(s.payout.id)).find(
          (item) => item.kind === 'PROVIDER_ANSWER_CONFLICT',
        );
        await closeItem(s, conflict?.id ?? '');
        expect(await app.payoutCalls.advance(again, { noResend: true })).toEqual({
          kind: 'RESOLVED',
          resolution: 'RECONCILIATION',
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      const paidReport = (call: { operationId: string; reference: string }) =>
        deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: call.reference,
          operationId: call.operationId,
        });
      /** Closes every open item about the payout, as `STAFF`. */
      const closeAll = async (s: Seeded) => {
        for (const item of await itemsOf(s.payout.id)) {
          if (item.status === 'OPEN') await closeItem(s, item.id);
        }
      };
      const notSent = { reconciliationKind: 'PROVIDER_CALL_NOT_SENT', resolved: true };

      test('G-COM-002-19: a failed payout that a report calls paid is not retried, also once a person closed the item', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        expect((await paidReport(call)).disposition).toBe('RECONCILIATION');
        await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
        await closeAll(s);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        expect(await intents(s.payout.id)).toHaveLength(1);
      });

      test('G-COM-002-19: the same report after the retry committed, its item closed at once: the retry sends nothing', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        const again = followUpOf(await retry(s.payout.id));
        await paidReport(call);
        await closeAll(s);
        expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      test('G-COM-002-19: the same between the last check and the claim: the claim sends nothing', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        const again = followUpOf(await retry(s.payout.id));
        const raced = racedClaim(async () => {
          await paidReport(call);
          await closeAll(s);
        });
        expect(await raced.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, again.operationId))).toBeUndefined();
      });

      test('G-COM-002-19: the call itself was declined, and a report says the payout was made: no retry, also once a person closed the item', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('DECLINED', call.reference));
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        expect((await createdReport(call)).disposition).toBe('RECONCILIATION');
        await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
        await closeAll(s);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
      });

      test('G-COM-002-19: paid, then failed, as the provider dates them: the retry is allowed whichever arrives first', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: call.reference,
          operationId: call.operationId,
          occurredAt: new Date(EVENT_TIME.getTime() - 60_000),
        });
        await closeAll(s);
        expect((await retry(s.payout.id)).outcome).toBe('changed');
      });

      test.each([
        ['paid', 'dated before the failure', 'PAYOUT_PAID', -60_000],
        ['paid', 'dated after the failure', 'PAYOUT_PAID', 60_000],
        ['made', 'dated before the failure', 'PAYOUT_RELEASE', -60_000],
        ['made', 'dated after the failure', 'PAYOUT_RELEASE', 60_000],
      ] as const)(
        'G-COM-002-19: ANOTHER payout of the same request is reported %s, %s: no retry, and one already asked for sends nothing',
        async (_what, _when, subject, offset) => {
          const other = (call: { operationId: string; reference: string }) =>
            deliver({
              subject,
              outcome: 'CONFIRMED',
              providerReference: `${call.reference}_other`,
              operationId: call.operationId,
              occurredAt: new Date(EVENT_TIME.getTime() + offset),
            });
          const failed = async () => {
            const call = await inFlight();
            await call.answer(finalAnswer('PENDING', call.reference));
            await failedReport(call);
            return call;
          };
          const before = await failed();
          await other(before);
          await closeAll(before.s);
          await expect(retry(before.s.payout.id)).rejects.toMatchObject(undecided);

          const after = await failed();
          const again = followUpOf(await retry(after.s.payout.id));
          await other(after);
          await closeAll(after.s);
          expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        },
      );

      for (const [status, settles] of [
        ['PENDING', undefined],
        ['SUCCEEDED', undefined],
        ['SUCCEEDED', true],
      ] as const) {
        const when = settles === true ? 'the call record settled first' : 'the record not settled';
        test(`G-COM-002-19: the failure names one payout and the call's own answer (${status}) another (${when}): no retry, also once a person closed the item`, async () => {
          const call = await inFlight();
          const { s } = call;
          await failedReport(call, settles);
          await call.answer(finalAnswer(status, `${call.reference}_other`));
          expect(await itemsOf(s.payout.id)).toEqual([conflictItem]);
          await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
          await closeAll(s);
          await giveUpOn(call);
          await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          // the refused retry opens no item; the regular check shows the request again, once (G-COM-005-56)
          expect(await itemsOf(s.payout.id)).toHaveLength(1);
          for (let round = 0; round < 2; round += 1) {
            await app.jobs.reconcilePayments({ now: new Date(Date.now() + 3_600_000) });
          }
          expect((await itemsOf(s.payout.id)).filter((item) => item.status === 'OPEN')).toEqual([
            conflictItem,
          ]);
          expect(await itemsOf(s.payout.id)).toHaveLength(2);
          // a report that this payout failed too: nothing is left that may have been paid
          await failedReport({ ...call, reference: `${call.reference}_other` });
          await closeAll(s);
          expect((await retry(s.payout.id)).outcome).toBe('changed');
        });
      }

      test('G-COM-002-19: the failure names no payout, and the answer and a "made" report name two: no retry', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'DECLINED',
          providerReference: null,
          amountMinor: null,
          operationId: call.operationId,
        });
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        await createdReport({ ...call, reference: `${call.reference}_other` });
        await closeAll(s);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
      });

      test('G-COM-002-19: a person confirmed that a lost payout failed; its late answer names ANOTHER one: no retry, also once the item is closed', async () => {
        const call = await inFlight();
        await staffSettle(call, 'DECLINED');
        await call.answer(finalAnswer('PENDING', `${call.reference}_other`));
        await closeAll(call.s);
        await expect(retry(call.s.payout.id)).rejects.toMatchObject(undecided);
      });

      test('G-COM-002-19: a report about the retry itself, before it was sent, is unexplained: nothing is sent', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        const again = followUpOf(await retry(s.payout.id));
        await createdReport({ operationId: again.operationId, reference: `${call.reference}_x` });
        await closeAll(s);
        expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      /** As the provider sends its own events: the payout is named, the request is not. */
      const withoutRequest = (
        reference: string,
        outcome: 'CONFIRMED' | 'DECLINED',
        minutes: number,
        amountMinor = 8_700n,
      ) =>
        deliver({
          subject: 'PAYOUT_PAID',
          outcome,
          providerReference: reference,
          amountMinor: outcome === 'CONFIRMED' ? amountMinor : null,
          occurredAt: new Date(EVENT_TIME.getTime() + minutes * 60_000),
        });
      const HELD = { disposition: 'HELD', reconciliationItemId: null };
      /** One payout of the request failed, and a report named another one, which failed too. */
      const twoFailed = async () => {
        const call = await inFlight();
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        const other = `${call.reference}_other`;
        await failedReport({ ...call, reference: other });
        await closeAll(call.s);
        return { ...call, other };
      };
      /** Late enough that a report nobody joined yet is no longer waited for. */
      const sweepReports = () =>
        app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime() + 3_600_000),
          factBatch: 1000, // past the reports other tests left behind
        });

      test('G-COM-002-20: a report names no request but a payout another report named: "paid" stops the retry, a later "failed" lets it go', async () => {
        const { s, other } = await twoFailed();
        expect(await withoutRequest(other, 'CONFIRMED', 1)).toEqual(HELD);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        expect(await withoutRequest(other, 'DECLINED', 2)).toEqual(HELD);
        expect((await retry(s.payout.id)).outcome).toBe('changed');
      });

      test('G-COM-002-20: the same "paid" report after the retry was asked for: nothing is sent', async () => {
        const { s, other } = await twoFailed();
        const again = followUpOf(await retry(s.payout.id));
        await withoutRequest(other, 'CONFIRMED', 1);
        expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      test("G-COM-002-20: a payout only the call's own contradicting answer named is recognised in both directions", async () => {
        const call = await inFlight();
        const { s } = call;
        const other = `${call.reference}_other`;
        await failedReport(call, true);
        await call.answer(finalAnswer('PENDING', other));
        await closeAll(s);
        await giveUpOn(call);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        expect(await withoutRequest(other, 'DECLINED', 1)).toEqual(HELD);
        // dated later: the payout that failed was paid after all
        expect(await withoutRequest(other, 'CONFIRMED', 2)).toEqual(HELD);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        await sweepReports();
        expect((await itemsOf(s.payout.id)).filter((item) => item.status === 'OPEN')).toEqual([
          expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT' }),
        ]);
        await closeAll(s);
        await withoutRequest(other, 'DECLINED', 3);
        expect((await retry(s.payout.id)).outcome).toBe('changed');
      });

      test('G-COM-002-20: reported paid before a person confirmed that the payout failed: no retry', async () => {
        const call = await inFlight();
        expect(await withoutRequest(call.reference, 'CONFIRMED', 1)).toEqual(HELD);
        await staffSettle(call, 'DECLINED');
        await closeAll(call.s);
        await giveUpOn(call);
        await expect(retry(call.s.payout.id)).rejects.toMatchObject(undecided);
      });

      test('G-COM-002-20: the sweep tells a person once, on the payout; closing the item does not free the retry', async () => {
        const { s, other } = await twoFailed();
        // with its request's id too, a report about another payout joins nothing: a person is told of it
        await sweepReports();
        expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
          'PROVIDER_ANSWER_CONFLICT',
        ]);
        await closeAll(s);
        const moved = await payoutNow(s.payout.id);
        const known = (await itemsOf(s.payout.id)).length;
        await withoutRequest(other, 'CONFIRMED', 1);
        await withoutRequest(other, 'CONFIRMED', 2);
        world.recorded.length = 0;
        expect((await sweepReports()).outcomes.fact_reconciliation).toBe(2);
        const open = (await itemsOf(s.payout.id)).filter((item) => item.status === 'OPEN');
        expect(open).toEqual([
          expect.objectContaining({
            kind: 'PROVIDER_ANSWER_CONFLICT',
            provider_event_id: expect.any(String) as unknown,
            // the second report joined the item of the first one (G-COM-005-15)
            version: 2,
          }),
        ]);
        expect(await itemsOf(s.payout.id)).toHaveLength(known + 1);
        // no second item that names no payout, nothing moved, and a later run adds nothing
        expect(
          await rows(
            "SELECT i.id FROM commerce.reconciliation_items i JOIN commerce.provider_events e ON e.id = i.provider_event_id WHERE i.kind = 'UNMATCHED_PAYOUT' AND e.provider_object_reference = $1",
            [other],
          ),
        ).toEqual([]);
        expect(await payoutNow(s.payout.id)).toEqual(moved);
        expect(movesOf()).toEqual([]);
        await sweepReports();
        expect(await itemsOf(s.payout.id)).toHaveLength(known + 1);
        await closeAll(s);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
      });

      test('G-COM-002-20: a payout known for another contractor payout, or for none, does not stop this retry', async () => {
        const mine = await twoFailed();
        const theirs = await twoFailed();
        await withoutRequest(theirs.other, 'CONFIRMED', 1);
        // Fixora does not hold the account it came from (part 3), so nothing says whose payout it is
        const unknown = `po_${randomUUID().slice(0, 8)}`;
        await withoutRequest(unknown, 'CONFIRMED', 1);
        expect((await retry(mine.s.payout.id)).outcome).toBe('changed');
        await expect(retry(theirs.s.payout.id)).rejects.toMatchObject(undecided);
        await sweepReports();
        expect(
          await rows(
            'SELECT i.kind, i.payout_id FROM commerce.reconciliation_items i JOIN commerce.provider_events e ON e.id = i.provider_event_id WHERE e.provider_object_reference = $1',
            [unknown],
          ),
        ).toEqual([{ kind: 'UNMATCHED_PAYOUT', payout_id: null }]);
      });

      const accountOf = (s: Seeded) => `acct_${s.payeeOrganizationId.slice(0, 12)}`;
      /** As `withoutRequest`, but the payout's own data names a request. */
      const naming = (
        request: string,
        account: string,
        reference: string,
        outcome: 'CONFIRMED' | 'DECLINED',
        minutes = 1,
      ) =>
        deliver({
          subject: 'PAYOUT_PAID',
          outcome,
          providerReference: reference,
          amountMinor: outcome === 'CONFIRMED' ? 8_700n : null,
          named: { request, account },
          occurredAt: new Date(EVENT_TIME.getTime() + minutes * 60_000),
        });
      const onceFailed = async (payeeOrganizationId?: string) => {
        const call = await inFlight(
          payeeOrganizationId === undefined ? {} : { payeeOrganizationId },
        );
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        return { ...call, unknown: `po_${randomUUID().slice(0, 8)}` };
      };
      const itemsAbout = (reference: string) =>
        rows(
          'SELECT i.kind, i.payout_id FROM commerce.reconciliation_items i JOIN commerce.provider_events e ON e.id = i.provider_event_id WHERE e.provider_object_reference = $1',
          [reference],
        );

      test('G-COM-002-20 part 2: a payout nobody knew names our request in its own data: "paid" stops the retry and is shown on the payout, a later "failed" lets it go', async () => {
        const { s, operationId, unknown } = await onceFailed();
        const before = await payoutNow(s.payout.id);
        expect(await naming(operationId, accountOf(s), unknown, 'CONFIRMED')).toEqual(HELD);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        world.recorded.length = 0;
        await sweepReports();
        expect(await itemsAbout(unknown)).toEqual([
          { kind: 'PROVIDER_ANSWER_CONFLICT', payout_id: s.payout.id },
        ]);
        // shown only: nothing moved, and closing the item does not free the retry
        expect(await payoutNow(s.payout.id)).toEqual(before);
        expect(movesOf()).toEqual([]);
        await closeAll(s);
        await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
        await naming(operationId, accountOf(s), unknown, 'DECLINED', 2);
        expect((await retry(s.payout.id)).outcome).toBe('changed');
      });

      test('G-COM-002-20 part 2: the same after the retry was asked for: nothing is sent', async () => {
        const { s, operationId, unknown } = await onceFailed();
        const again = followUpOf(await retry(s.payout.id));
        await naming(operationId, accountOf(s), unknown, 'CONFIRMED');
        expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      describe('G-COM-002-20 part 3: a report that names no request and no payout Fixora knows', () => {
        const THIRD_STAFF = randomUUID();
        const unmatched = {
          code: 'COMMERCE_PRECONDITION_NOT_MET',
          details: { precondition: 'PAYOUT_REPORT_UNMATCHED' },
        };
        const fromAccount = (account: string, over: Partial<Parameters<typeof deliver>[0]> = {}) =>
          deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            account,
            occurredAt: new Date(EVENT_TIME.getTime() + 60_000),
            ...over,
          });
        const closeReport = async (reference: string, by: string) => {
          const [item] = await rows<{ id: string; version: number }>(
            `SELECT i.id, i.version FROM commerce.reconciliation_items i
               JOIN commerce.provider_events e ON e.id = i.provider_event_id
              WHERE e.provider_object_reference = $1 AND i.kind = 'UNMATCHED_PAYOUT'
                AND i.status = 'OPEN'`,
            [reference],
          );
          await inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(by),
              reconciliationItemId: item?.id ?? '',
              reason: 'made in the dashboard, not ours',
              expectedVersion: item?.version ?? 0,
            }),
          );
        };

        test('"paid" from the company\'s own account stops the retry, whatever the amount, until a person closed its item; that person does not retry', async () => {
          const { s, unknown } = await onceFailed();
          expect(
            await fromAccount(accountOf(s), { providerReference: unknown, amountMinor: 1n }),
          ).toEqual(HELD);
          // before anybody was told, and after
          await expect(retry(s.payout.id)).rejects.toMatchObject(unmatched);
          const before = await payoutNow(s.payout.id);
          await sweepReports();
          expect(await itemsAbout(unknown)).toEqual([
            { kind: 'UNMATCHED_PAYOUT', payout_id: null },
          ]);
          expect(await payoutNow(s.payout.id)).toEqual(before);
          await expect(retry(s.payout.id)).rejects.toMatchObject(unmatched);
          await closeReport(unknown, OTHER_STAFF);
          await expect(retry(s.payout.id, OTHER_STAFF)).rejects.toMatchObject({
            details: { precondition: 'SECOND_PERSON_NEEDED' },
          });
          expect((await retry(s.payout.id, THIRD_STAFF)).outcome).toBe('changed');
        });

        describe('the only request of a payout, sent again', () => {
          const onlyRequestBusy = async () => {
            const s = await held();
            const first = followUpOf(await release(s.payout.id)); // by OTHER_STAFF
            fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
            await app.payoutCalls.advance(first);
            return { s, first, reference: `po_${randomUUID().slice(0, 8)}` };
          };
          const repeat = async (s: Seeded, actor: string) => {
            const { version } = await payoutNow(s.payout.id);
            return inTx((tx) =>
              app.commands.repeatPayoutRelease(tx, {
                actor: person(actor),
                payoutId: s.payout.id,
                expectedVersion: version,
                reason: 'the provider was busy',
              }),
            );
          };
          const sends = () => fake.scripts.createPayout.callCount;

          test('the report before the button: refused, and the staff view offers nothing', async () => {
            const { s, reference } = await onlyRequestBusy();
            await fromAccount(accountOf(s), { providerReference: reference });
            await expect(repeat(s, STAFF)).rejects.toMatchObject(unmatched);
            expect(await wayOut(s.payout.id)).toBeNull();
            expect(sends()).toBe(1);
          });

          test('the report between the button and the send: nothing is sent', async () => {
            const { s, reference } = await onlyRequestBusy();
            const asked = followUpOf(await repeat(s, STAFF));
            await fromAccount(accountOf(s), { providerReference: reference });
            expect(await app.payoutCalls.advance(asked)).toMatchObject({ kind: 'RECONCILIATION' });
            expect(sends()).toBe(1);
          });

          test('the report between the last check and the claim: the claim sends nothing', async () => {
            const { s, reference } = await onlyRequestBusy();
            const asked = followUpOf(await repeat(s, STAFF));
            let reported = false;
            const raced = racedClaim(async () => {
              expect((await intents(s.payout.id)).at(-1)?.resolution).toBeNull();
              await fromAccount(accountOf(s), { providerReference: reference });
              reported = true;
            });
            expect(await raced.payoutCalls.advance(asked)).toMatchObject({
              kind: 'RECONCILIATION',
            });
            expect(reported).toBe(true);
            expect(sends()).toBe(1);
          });

          test('a first send does not hold itself: a report of the company before it, and one before its claim', async () => {
            const s = await held();
            await fromAccount(accountOf(s));
            const first = followUpOf(await release(s.payout.id));
            fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
            const raced = racedClaim(async () => {
              await fromAccount(accountOf(s));
            });
            expect((await raced.payoutCalls.advance(first)).kind).toBe('APPLIED');
            expect(sends()).toBe(1);
          });

          test('the way out when the releaser closed the item (G-COM-005-23): a third person who judged nothing presses after it, and it goes out once', async () => {
            const { s, first, reference } = await onlyRequestBusy();
            await fromAccount(accountOf(s), { providerReference: reference });
            await sweepReports();
            await closeReport(reference, OTHER_STAFF);
            await expect(repeat(s, OTHER_STAFF)).rejects.toMatchObject({
              details: { precondition: 'SECOND_PERSON_NEEDED' },
            });
            const asked = followUpOf(await repeat(s, STAFF));
            expect(asked.operationId).toBe(first.operationId);
            fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
            expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
            await app.payoutCalls.advance(asked);
            expect(sends()).toBe(2);
          });

          test('somebody else closed the item: they are refused, another person sends it', async () => {
            const { s, reference } = await onlyRequestBusy();
            await fromAccount(accountOf(s), { providerReference: reference });
            await sweepReports();
            await closeReport(reference, STAFF);
            await expect(repeat(s, STAFF)).rejects.toMatchObject({
              details: { precondition: 'SECOND_PERSON_NEEDED' },
            });
            expect((await repeat(s, THIRD_STAFF)).outcome).toBe('changed');
          });
        });

        test('a report that names a request takes the lock of the request before that of the company, as a send does', async () => {
          const { s, unknown } = await onceFailed();
          const request = (await intents(s.payout.id)).at(-1)?.operationId ?? '';
          const [payee] = await rows<{ id: string }>(
            'SELECT id FROM commerce.payee_provider_references WHERE provider_payee_reference = $1',
            [accountOf(s)],
          );
          let report: ReturnType<typeof deliver> | undefined;
          // the place of a send: it holds its request and takes the company next
          await inTx(async (tx) => {
            await payoutReleaseIntentRepository.lockReleaseIntent(tx, request);
            report = fromAccount(accountOf(s), {
              providerReference: unknown,
              named: { request, account: accountOf(s) },
            });
            await vi.waitFor(
              async () => {
                const [found] = await rows<{ waits: boolean }>(
                  `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                     AND wait_event_type = 'Lock' AND query LIKE '%payout_release_intents%') AS waits`,
                );
                expect(found?.waits).toBe(true);
              },
              { timeout: 20_000, interval: 50 },
            );
            // the same lock as `lockPayoutReports`, but without waiting: a report that held it would stand
            // in a circle with this send
            const { rows: free } = await tx.query<{ free: boolean }>(
              'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS free',
              [`commerce.payout-reports:${payee?.id ?? ''}`],
            );
            expect(free).toEqual([{ free: true }]);
          });
          expect(await report).toEqual(HELD);
        });

        test('a member of the company cannot close the item that holds its payout; the list names the company', async () => {
          // the list shows the oldest items first and ends at fifty; other tests leave theirs open
          world.now = new Date(world.now.getTime() - 3_600_000);
          const { s, unknown } = await onceFailed();
          await fromAccount(accountOf(s), { providerReference: unknown });
          await sweepReports();
          const named = (await app.queries.listReconciliationItems('OPEN')).items.filter(
            (item) =>
              item.kind === 'UNMATCHED_PAYOUT' &&
              item.payee_organization_id === s.payeeOrganizationId,
          );
          expect(named).toHaveLength(1);
          const member = randomUUID();
          world.memberships.set(member, [s.payeeOrganizationId]);
          await expect(closeReport(unknown, member)).rejects.toMatchObject({
            code: 'COMMERCE_ACTOR_NOT_PERMITTED',
          });
          await expect(retry(s.payout.id, THIRD_STAFF)).rejects.toMatchObject(unmatched);
          // a member of another company may
          world.memberships.set(member, [randomUUID()]);
          await closeReport(unknown, member);
          expect((await retry(s.payout.id, THIRD_STAFF)).outcome).toBe('changed');
        });

        test('the item was opened by a report without a known account, and a later one of the same payout names the company: its member still cannot close it', async () => {
          const { s, unknown } = await onceFailed();
          await fromAccount(`acct_${randomUUID().slice(0, 12)}`, { providerReference: unknown });
          await sweepReports();
          await fromAccount(accountOf(s), { providerReference: unknown });
          const member = randomUUID();
          world.memberships.set(member, [s.payeeOrganizationId]);
          await expect(closeReport(unknown, member)).rejects.toMatchObject({
            code: 'COMMERCE_ACTOR_NOT_PERMITTED',
          });
        });

        test('G-COM-005-23: the person who retried closes such an item: a third person sends the busy request again, unless the first closes another one meanwhile', async () => {
          const { s, unknown } = await onceFailed();
          const again = followUpOf(await retry(s.payout.id));
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
          await app.payoutCalls.advance(again);
          const reportedAndClosed = async (reference: string) => {
            await fromAccount(accountOf(s), { providerReference: reference });
            await sweepReports();
            await closeReport(reference, OTHER_STAFF);
          };
          const repeat = async (actor: string) => {
            const { version } = await payoutNow(s.payout.id);
            return inTx((tx) =>
              app.commands.repeatPayoutRelease(tx, {
                actor: person(actor),
                payoutId: s.payout.id,
                expectedVersion: version,
                reason: 'the provider was busy',
              }),
            );
          };
          await reportedAndClosed(unknown);
          await expect(repeat(OTHER_STAFF)).rejects.toMatchObject({
            details: { precondition: 'SECOND_PERSON_NEEDED' },
          });
          const first = followUpOf(await repeat(THIRD_STAFF));
          await reportedAndClosed(`${unknown}_other`);
          expect(await app.payoutCalls.advance(first)).toMatchObject({ kind: 'RECONCILIATION' });
          expect(fake.scripts.createPayout.callCount).toBe(1);
          const second = followUpOf(await repeat(THIRD_STAFF));
          expect(second.operationId).toBe(again.operationId);
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(second)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(2);
        });

        test('a later report about the same payout, after its item was closed, holds again until it is looked at too', async () => {
          const { s, unknown } = await onceFailed();
          await fromAccount(accountOf(s), { providerReference: unknown });
          await sweepReports();
          await closeReport(unknown, OTHER_STAFF);
          world.now = new Date(world.now.getTime() + 3_600_000);
          await fromAccount(accountOf(s), { providerReference: unknown });
          await expect(retry(s.payout.id, THIRD_STAFF)).rejects.toMatchObject(unmatched);
        });

        test.each([
          ['made, not yet paid', { subject: 'PAYOUT_RELEASE' }],
          ['it names no payout at all', { providerReference: null }],
          ['no amount', { amountMinor: null }],
          ['dated a little before the request', { occurredAt: new Date('2026-11-27T09:56:00Z') }],
        ] as const)('also when: %s', async (_name, over) => {
          const { s } = await onceFailed();
          await fromAccount(accountOf(s), over);
          await expect(retry(s.payout.id)).rejects.toMatchObject(unmatched);
        });

        test.each([
          ['another company of Fixora', (_s: Seeded, other: string) => ({ account: other })],
          ['an account Fixora does not hold', () => ({ account: 'acct_nobody' })],
          [
            'a report that says failed',
            () => ({ outcome: 'DECLINED' as const, amountMinor: null }),
          ],
          [
            'one well before the first request',
            () => ({ occurredAt: new Date('2026-11-27T09:50:00Z') }),
          ],
        ] as const)('it does not stop the retry: %s', async (_name, over) => {
          const { s } = await onceFailed();
          const other = accountOf((await onceFailed()).s);
          await fromAccount(accountOf(s), over(s, other));
          expect((await retry(s.payout.id)).outcome).toBe('changed');
        });

        test('the number in its own data was replaced, by garbage or by one that is not ours: it stops the retry', async () => {
          for (const request of ['UNCLEAR', randomUUID()]) {
            const { s, unknown } = await onceFailed();
            await naming(request, accountOf(s), unknown, 'CONFIRMED');
            await expect(retry(s.payout.id)).rejects.toMatchObject(unmatched);
          }
        });

        test('two payouts of one company: a report that names one holds that one only; a report that names none holds both', async () => {
          const one = await onceFailed();
          const s = await seedPayout({ payeeOrganizationId: one.s.payeeOrganizationId });
          await completeWork(s);
          await evaluate(s.payout.id);
          const first = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(released('DECLINED', 8_700n));
          expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
          await naming(one.operationId, accountOf(s), one.unknown, 'CONFIRMED');
          await expect(retry(one.s.payout.id)).rejects.toMatchObject(undecided);
          const again = followUpOf(await retry(s.payout.id));
          await fromAccount(accountOf(s));
          expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        });

        test('it joins the request once a report ties its payout to it: the ordinary rule then decides', async () => {
          const { s, operationId, unknown } = await onceFailed();
          await fromAccount(accountOf(s), { providerReference: unknown });
          await expect(retry(s.payout.id)).rejects.toMatchObject(unmatched);
          await naming(operationId, accountOf(s), unknown, 'DECLINED', 2);
          expect((await retry(s.payout.id)).outcome).toBe('changed');
        });

        test('the first release of a payout is not held by it', async () => {
          const s = await held();
          await fromAccount(accountOf(s));
          const first = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
        });

        test('it comes after the retry was asked for: nothing is sent', async () => {
          const { s } = await onceFailed();
          const again = followUpOf(await retry(s.payout.id));
          await fromAccount(accountOf(s));
          expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        });

        test('it is still being saved while the retry is claimed: the send waits, and is stopped', async () => {
          const { s } = await onceFailed();
          const again = followUpOf(await retry(s.payout.id));
          let saved: () => void = () => undefined;
          let commit: () => void = () => undefined;
          const isSaved = new Promise<void>((resolve) => (saved = resolve));
          const mayCommit = new Promise<void>((resolve) => (commit = resolve));
          const reporting = fromAccount(accountOf(s), {
            beforeCommit: () => {
              saved();
              return mayCommit;
            },
          });
          await isSaved;
          const sending = app.payoutCalls.advance(again);
          await vi.waitFor(async () => {
            const waiting = await rows(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock%'",
            );
            expect(fake.scripts.createPayout.callCount + waiting.length).toBeGreaterThan(0);
          }, WAITS);
          commit();
          await reporting;
          expect(await sending).toMatchObject(notSent);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        });
      });

      type FailedOnce = Awaited<ReturnType<typeof onceFailed>>;
      const later = new Date(EVENT_TIME.getTime() + 60_000);
      // a second send waits one step earlier: sends queue behind each other before they lock their requests (G-COM-005-7)
      const waitingForRequest = () =>
        rows(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND (query LIKE '%payout_release_intents%' OR query LIKE '%commerce.dispute-reports%')",
        );
      test.each([
        [
          "named in the payout's own data only",
          ({ s, operationId, unknown }: FailedOnce) => ({
            providerReference: unknown,
            named: { request: operationId, account: accountOf(s) },
          }),
        ],
        [
          'about the known payout, without a request',
          (c: FailedOnce) => ({ providerReference: c.reference }),
        ],
        [
          'about a payout that only another report named, without a request',
          (c: FailedOnce) => ({ providerReference: c.unknown, knownBefore: true }),
        ],
        [
          'with our request, about another payout',
          (c: FailedOnce) => ({ providerReference: c.unknown, operationId: c.operationId }),
        ],
        [
          'with our request, about the known payout',
          (c: FailedOnce) => ({ providerReference: c.reference, operationId: c.operationId }),
        ],
      ])(
        'G-COM-002-20: a "paid" report still being saved while the retry is claimed stops the send (%s)',
        async (_name, about) => {
          const call = await onceFailed();
          const { knownBefore, ...report } = { knownBefore: false, ...about(call) };
          if (knownBefore) {
            const { disposition } = await deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'DECLINED',
              providerReference: call.unknown,
              amountMinor: null,
              operationId: call.operationId,
            });
            expect(disposition).toBe('HELD');
          }
          const again = followUpOf(await retry(call.s.payout.id));
          let saved: () => void = () => undefined;
          let commit: () => void = () => undefined;
          const isSaved = new Promise<void>((resolve) => (saved = resolve));
          const mayCommit = new Promise<void>((resolve) => (commit = resolve));
          const reporting = deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            occurredAt: later,
            ...report,
            beforeCommit: () => {
              saved();
              return mayCommit;
            },
          });
          await isSaved;
          const sending = app.payoutCalls.advance(again);
          // it waits for the report, or it sent: either way the report is not committed yet
          await vi.waitFor(async () => {
            const sent = fake.scripts.createPayout.callCount;
            expect(sent + (await waitingForRequest()).length).toBeGreaterThan(0);
          }, WAITS);
          commit();
          await reporting;
          expect(await sending).toMatchObject(notSent);
          expect(fake.scripts.createPayout.callCount).toBe(0);
        },
      );

      // whoever queues first gets the lock first, so each order shows the other side's mistake
      test.each(['the send', 'the reports'] as const)(
        'G-COM-002-20: a send and the reports about both of its requests queue for the older one and never wait for each other (%s first)',
        async (first) => {
          for (let round = 0; round < 3; round += 1) {
            const call = await onceFailed();
            // the other payout is known for the first request, by a report that carried its id
            const known = await deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'DECLINED',
              providerReference: call.unknown,
              amountMinor: null,
              operationId: call.operationId,
            });
            expect(known.disposition).toBe('HELD');
            const again = followUpOf(await retry(call.s.payout.id));
            fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
            const running: Promise<unknown>[] = [];
            const queued = (count: number) =>
              vi.waitFor(async () => {
                expect((await waitingForRequest()).length).toBeGreaterThanOrEqual(count);
              }, WAITS);
            const send = async () => {
              running.push(app.payoutCalls.advance(again));
              await queued(running.length);
            };
            // these name the second request, about the payout known for the first: both are locked
            const report = async () => {
              for (let n = 0; n < 3; n += 1) {
                running.push(
                  deliver({
                    subject: 'PAYOUT_PAID',
                    outcome: 'CONFIRMED',
                    occurredAt: later,
                    operationId: again.operationId,
                    providerReference: call.unknown,
                  }),
                );
                await queued(running.length);
              }
            };
            let held: () => void = () => undefined;
            let letGo: () => void = () => undefined;
            const isHeld = new Promise<void>((resolve) => (held = resolve));
            const mayLetGo = new Promise<void>((resolve) => (letGo = resolve));
            const holding = inTx(async (tx) => {
              await tx.query(
                'SELECT 1 FROM commerce.payout_release_intents WHERE operation_id = $1 FOR UPDATE',
                [call.operationId],
              );
              held();
              await mayLetGo;
            });
            await isHeld;
            try {
              for (const next of first === 'the send' ? [send, report] : [report, send])
                await next();
            } finally {
              letGo();
              await holding;
            }
            const all = await Promise.allSettled(running);
            expect(all.filter((one) => one.status === 'rejected')).toEqual([]);
          }
        },
      );

      describe('G-COM-002-20: one provider payout is named for two payouts of the same company', () => {
        const openOf = async (s: Seeded) =>
          (await itemsOf(s.payout.id))
            .filter((item) => item.status === 'OPEN')
            .map(({ kind, version }) => ({ kind, version }));
        const CONFLICT = 'PROVIDER_ANSWER_CONFLICT';

        test('a report that joins no request: each of the two gets one alert, a later report joins both, and neither goes out again', async () => {
          const one = await onceFailed();
          const other = await onceFailed(one.s.payeeOrganizationId);
          const account = accountOf(one.s);
          // known for the first one by a report with its request, then named for the second one by its own data
          await failedReport({ operationId: one.operationId, reference: one.unknown });
          await sweepReports();
          await closeAll(one.s);
          expect(await naming(other.operationId, account, one.unknown, 'CONFIRMED')).toEqual(HELD);
          for (const { s } of [one, other]) {
            await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          }
          await sweepReports();
          for (const { s } of [one, other]) {
            expect(await openOf(s)).toEqual([{ kind: CONFLICT, version: 1 }]);
          }
          await naming(other.operationId, account, one.unknown, 'CONFIRMED', 2);
          await sweepReports();
          for (const { s } of [one, other]) {
            expect(await openOf(s)).toEqual([{ kind: CONFLICT, version: 2 }]);
            await closeAll(s);
            await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
          }
        });

        test('its own answer names the payout too: each of the two gets one alert, and neither goes out again', async () => {
          const one = await onceFailed();
          const other = await onceFailed(one.s.payeeOrganizationId);
          expect(
            await naming(other.operationId, accountOf(one.s), one.reference, 'CONFIRMED'),
          ).toEqual(HELD);
          await sweepReports();
          for (const { s } of [one, other]) {
            expect(await openOf(s)).toEqual([{ kind: CONFLICT, version: 1 }]);
            await expect(retry(s.payout.id)).rejects.toMatchObject({
              details: { precondition: expect.stringMatching(/^EARLIER_/) as unknown },
            });
          }
        });

        test.each(['the first one', 'the second one'] as const)(
          'a send of either one waits while such a report is saved, and then sends nothing (%s)',
          async (which) => {
            const one = await onceFailed();
            const other = await onceFailed(one.s.payeeOrganizationId);
            await failedReport({ operationId: one.operationId, reference: one.unknown });
            await sweepReports();
            await closeAll(one.s);
            const { s } = which === 'the first one' ? one : other;
            const again = followUpOf(await retry(s.payout.id));
            let saved: () => void = () => undefined;
            let commit: () => void = () => undefined;
            const isSaved = new Promise<void>((resolve) => (saved = resolve));
            const mayCommit = new Promise<void>((resolve) => (commit = resolve));
            const reporting = deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'CONFIRMED',
              providerReference: one.unknown,
              named: { request: other.operationId, account: accountOf(one.s) },
              occurredAt: later,
              beforeCommit: () => {
                saved();
                return mayCommit;
              },
            });
            await isSaved;
            const sending = app.payoutCalls.advance(again);
            await vi.waitFor(async () => {
              const sent = fake.scripts.createPayout.callCount;
              expect(sent + (await waitingForRequest()).length).toBeGreaterThan(0);
            }, WAITS);
            commit();
            await reporting;
            expect(await sending).toMatchObject(notSent);
            expect(fake.scripts.createPayout.callCount).toBe(0);
          },
        );

        test('two such reports at once: each payout gets one alert, and the sweeps never wait for each other', async () => {
          const one = await onceFailed();
          const other = await onceFailed(one.s.payeeOrganizationId);
          const account = accountOf(one.s);
          // each payout of the provider is known for one of the two and named for the other
          await failedReport({ operationId: one.operationId, reference: one.unknown });
          await failedReport({ operationId: other.operationId, reference: other.unknown });
          await sweepReports();
          for (const { s } of [one, other]) await closeAll(s);
          await naming(other.operationId, account, one.unknown, 'CONFIRMED');
          await naming(one.operationId, account, other.unknown, 'CONFIRMED');
          await Promise.all([sweepReports(), sweepReports()]);
          for (const { s } of [one, other]) {
            expect(await openOf(s)).toEqual([{ kind: CONFLICT, version: 2 }]);
          }
        });
      });

      test('G-COM-002-20 part 2: while the release is open, a report that only names it is never applied', async () => {
        const call = await inFlight();
        const { s, operationId } = call;
        const unknown = `po_${randomUUID().slice(0, 8)}`;
        for (const outcome of ['CONFIRMED', 'DECLINED'] as const) {
          expect(await naming(operationId, accountOf(s), unknown, outcome)).toEqual(HELD);
        }
        await giveUpOn(call);
        await sweepReports();
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
        expect(await itemsAbout(unknown)).toEqual([
          { kind: 'PROVIDER_ANSWER_CONFLICT', payout_id: s.payout.id },
        ]);
      });

      test('G-COM-002-20 part 2: a request of another company, or no request of ours, is not believed: a person gets the item that names nothing', async () => {
        const mine = await onceFailed();
        const theirs = await onceFailed();
        await naming(mine.operationId, accountOf(theirs.s), mine.unknown, 'CONFIRMED');
        await naming(randomUUID(), accountOf(theirs.s), theirs.unknown, 'CONFIRMED');
        await sweepReports();
        for (const one of [mine, theirs]) {
          expect(await itemsAbout(one.unknown)).toEqual([
            { kind: 'UNMATCHED_PAYOUT', payout_id: null },
          ]);
          // the number that was not believed is not kept either
          expect(
            await rows(
              'SELECT f.named_request FROM commerce.provider_event_facts f JOIN commerce.provider_events e ON e.id = f.provider_event_id WHERE e.provider_object_reference = $1',
              [one.unknown],
            ),
          ).toEqual([{ named_request: 'UNCLEAR' }]);
        }
        // neither report came from my company's account; both came from theirs (part 3)
        expect((await retry(mine.s.payout.id)).outcome).toBe('changed');
        await expect(retry(theirs.s.payout.id)).rejects.toMatchObject({
          details: { precondition: 'PAYOUT_REPORT_UNMATCHED' },
        });
      });

      test('G-COM-002-20 part 2: a report that joins by its payout is applied only when its data agrees', async () => {
        for (const agrees of [true, false]) {
          const call = await inFlight();
          const { s, operationId, reference } = call;
          await call.answer(finalAnswer('PENDING', reference));
          const { disposition } = await naming(
            agrees ? operationId : 'UNCLEAR',
            accountOf(s),
            reference,
            'CONFIRMED',
          );
          expect(disposition).toBe(agrees ? 'APPLIED' : 'HELD');
          await sweepReports();
          expect((await payoutNow(s.payout.id)).state).toBe(agrees ? 'PAID' : 'RELEASE_PENDING');
          expect(await itemsAbout(reference)).toEqual(
            agrees ? [] : [{ kind: 'PROVIDER_ANSWER_CONFLICT', payout_id: s.payout.id }],
          );
        }
      });

      describe('G-COM-005-56: whose a payout is', () => {
        const PEOPLE = [randomUUID(), randomUUID()] as const;
        type What = 'made' | 'paid' | 'failed';
        interface Party {
          readonly s: Seeded;
          readonly operationId: string;
          readonly reference: string;
        }
        const newPayout = () => `po_${randomUUID().slice(0, 8)}`;
        const say = (
          what: What,
          reference: string,
          names: { readonly key?: string; readonly data?: string; readonly account?: string },
          more: { readonly at?: number; readonly beforeCommit?: () => Promise<void> } = {},
        ) => {
          const { at = 1, ...rest } = more;
          return deliver({
            subject: what === 'made' ? 'PAYOUT_RELEASE' : 'PAYOUT_PAID',
            outcome: what === 'failed' ? 'DECLINED' : 'CONFIRMED',
            providerReference: reference,
            amountMinor: what === 'failed' ? null : 8_700n,
            operationId: names.key ?? null,
            ...(names.data === undefined || names.account === undefined
              ? {}
              : { named: { request: names.data, account: names.account } }),
            occurredAt: minute(at),
            ...rest,
          });
        };
        /** A second payout of the same company, whose request failed at the provider too. */
        const sameCompany = async (one: Party): Promise<Party> => {
          const s = await seedPayout({ payeeOrganizationId: one.s.payeeOrganizationId });
          await completeWork(s);
          await evaluate(s.payout.id);
          const { operationId } = followUpOf(await release(s.payout.id));
          const reference = newPayout();
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: reference,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance({ operationId });
          await failedReport({ operationId, reference });
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          fake.scripts.createPayout.reset();
          return { s, operationId, reference };
        };
        const twoRequests = async () => {
          const one: Party = await onceFailed();
          return { one, two: await sameCompany(one), unknown: newPayout() };
        };
        const openOf = async (s: Seeded) =>
          (await itemsOf(s.payout.id)).filter((item) => item.status === 'OPEN');
        const sweepReleases = () =>
          app.jobs.reconcilePayments({
            now: new Date(world.now.getTime() + 7_200_000),
            batch: 1000,
          });
        const nothingSent = () => {
          expect(fake.scripts.createPayout.callCount).toBe(0);
        };
        const ask = async (
          { s, operationId }: Party,
          action: 'READ' | 'CONFIRM',
          actor: string,
          providerReadId?: string,
          beforeCommit?: () => Promise<void>,
        ) => {
          const { version } = await payoutNow(s.payout.id);
          return inTx(async (tx) => {
            const done = await app.commands.reconcilePayout(tx, {
              actor: person(actor),
              payoutId: s.payout.id,
              operationId,
              action,
              reason: 'the reports do not agree',
              expectedVersion: version,
              ...(providerReadId === undefined ? {} : { providerReadId }),
            });
            await beforeCommit?.();
            return done;
          });
        };
        const waitingForAnyLock = () =>
          rows(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
        interface Listed {
          readonly reference: string;
          readonly status: 'SUCCEEDED' | 'DECLINED';
          readonly names: string | null;
        }
        const shownOf = async ({ s, operationId }: Party) =>
          (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests.find(
            (request) => request.operation_id === operationId,
          );
        /** One person asks the provider, which shows these payouts, one by one or as the company's list. */
        /** The payouts that the latest look asked about one by one. */
        const askedAbout: string[] = [];
        const look = async (party: Party, payouts: readonly Listed[]) => {
          await inTx((tx) => setTestPaymentCall(tx, party.operationId, 'LONG_AGO'));
          const asked = await ask(party, 'READ', PEOPLE[0]);
          fake.scripts.listPayouts.reset();
          fake.scripts.listPayouts.script(
            succeed({
              complete: true,
              payouts: payouts.map(({ reference, status, names }) => ({
                providerReference: reference,
                status,
                amount: usd(8_700n),
                occurredAt: PROVIDER_TIME,
                operationId: names,
              })),
            }),
          );
          askedAbout.length = 0;
          // each payout answers for itself, in whatever order they are asked about
          const reader = composeFor(
            db(),
            world,
            registerPaymentProviders({
              gateway: fake.gateway,
              payouts: {
                ...fake.payouts,
                getPayoutStatus: (query) => {
                  const providerReference =
                    'providerReference' in query ? query.providerReference : '';
                  askedAbout.push(providerReference);
                  const status = payouts.find((one) => one.reference === providerReference)?.status;
                  return Promise.resolve(
                    status === undefined
                      ? { found: false }
                      : {
                          found: true,
                          subject: 'PAYOUT_RELEASE',
                          status,
                          providerReference,
                          amount: usd(8_700n),
                          occurredAt: PROVIDER_TIME,
                        },
                  );
                },
              },
            }),
          );
          await reader.payoutCalls.advance(followUpOf(asked), { resolverUserId: PEOPLE[0] });
          return (await shownOf(party))?.provider_read;
        };
        const lookAndConfirm = async (party: Party, payouts: readonly Listed[]) => {
          const read = await look(party, payouts);
          expect(read?.found).not.toBe('NOTHING');
          await ask(party, 'CONFIRM', PEOPLE[1], read?.id);
        };
        const reasonFor = async (work: Promise<unknown>) => {
          const { code, details } = await appRejection(work);
          return details?.reason ?? details?.precondition ?? code;
        };
        const alone = (s: Seeded, item: { readonly id: string; readonly version: number }) =>
          inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(PEOPLE[0]),
              paymentId: s.payout.paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at it',
              expectedVersion: item.version,
            }),
          );
        const together = (s: Seeded, item: { readonly id: string; readonly version: number }) =>
          inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(PEOPLE[0]),
              paymentId: s.payout.paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at both at the provider',
              expectedVersion: item.version,
            }),
          );
        const only = async (s: Seeded) => {
          const open = await openOf(s);
          expect(open).toHaveLength(1);
          return open[0] as { readonly id: string; readonly version: number };
        };

        /** One more payout of the company, whose request is still unanswered. */
        const unanswered = async (company: Seeded): Promise<Party> => {
          const s = await seedPayout({ payeeOrganizationId: company.payeeOrganizationId });
          await completeWork(s);
          await evaluate(s.payout.id);
          return { s, ...followUpOf(await release(s.payout.id)), reference: newPayout() };
        };
        const ownAnswer = async (
          { operationId }: Party,
          status: 'PENDING' | 'SUCCEEDED' | 'DECLINED',
          providerReference: string,
        ) => {
          fake.scripts.createPayout.reset();
          fake.scripts.createPayout.script(
            succeed({
              status,
              providerReference,
              amount: status === 'SUCCEEDED' ? usd(8_700n) : null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance({ operationId });
          fake.scripts.createPayout.reset();
        };
        /** Staff ask for the payout once more, by the command of its state. */
        const askAgain = async (s: Seeded) => {
          const { state, version } = await payoutNow(s.payout.id);
          if (state === 'FAILED') return retry(s.payout.id);
          return inTx((tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(PEOPLE[0]),
              payoutId: s.payout.id,
              expectedVersion: version,
              reason: 'it did not go out',
            }),
          );
        };
        const shownAndHeld = async (parties: readonly Party[]) => {
          for (const { s } of parties) {
            const isFailed = (await payoutNow(s.payout.id)).state === 'FAILED';
            expect(await reasonFor(askAgain(s))).toMatch(
              // one that is released is not asked for again anyway
              isFailed
                ? /^EARLIER_REQUEST_UNDECIDED$/
                : /^(EARLIER_|COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE$)/,
            );
          }
          await sweepReleases();
          await sweepReleases();
          for (const { s } of parties) expect(await openOf(s)).toHaveLength(1);
          nothingSent();
        };

        describe('the own answers of several requests name one payout, and no report ever comes', () => {
          test.each(['PENDING', 'SUCCEEDED', 'DECLINED'] as const)(
            'one failed, then another one answers %s: the failed one is not asked for again, and each is shown',
            async (status) => {
              const one: Party = await onceFailed();
              const two = await unanswered(one.s);
              await ownAnswer(two, status, one.reference);
              expect((await payoutNow(one.s.payout.id)).state).toBe('FAILED');
              await expect(retry(one.s.payout.id)).rejects.toMatchObject(undecided);
              await shownAndHeld([one, two]);
            },
          );

          test.each(['PENDING', 'SUCCEEDED', 'DECLINED'] as const)(
            'the other order: the other one had answered %s first, then this one fails: not asked for again, and each is shown',
            async (status) => {
              const { s } = await onceFailed();
              const [one, two] = [await unanswered(s), await unanswered(s)];
              const shared = newPayout();
              await ownAnswer(two, status, shared);
              await ownAnswer(one, 'DECLINED', shared);
              if (status === 'DECLINED') {
                await expect(retry(two.s.payout.id)).rejects.toMatchObject(undecided);
              }
              await shownAndHeld([one, two]);
            },
          );

          test('one more own answer after two people had settled it: held and shown again', async () => {
            const one: Party = await onceFailed();
            const two = await unanswered(one.s);
            const three = await unanswered(one.s);
            await ownAnswer(two, 'DECLINED', one.reference);
            await sweepReleases();
            await lookAndConfirm(one, [
              { reference: one.reference, status: 'DECLINED', names: one.operationId },
            ]);
            await ownAnswer(three, 'DECLINED', one.reference);
            // refused as well: the failure on record is no longer sure, so it conflicts with what may be true
            await expect(retry(one.s.payout.id)).rejects.toMatchObject({
              code: 'COMMERCE_PRECONDITION_NOT_MET',
              details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' },
            });
            await sweepReleases();
            expect(await openOf(one.s)).toHaveLength(1);
            nothingSent();
          });

          test('a report about the payout tells of every request whose own answer names it, at once', async () => {
            const { s } = await onceFailed();
            const [one, two] = [await unanswered(s), await unanswered(s)];
            const shared = newPayout();
            await ownAnswer(two, 'PENDING', shared);
            await ownAnswer(one, 'DECLINED', shared);
            expect(await openOf(one.s)).toEqual([]);
            await say('failed', shared, { key: two.operationId });
            await sweepReports();
            expect(await openOf(one.s)).toHaveLength(1);
            nothingSent();
          });

          test('asked for again before the other answer came: the send is stopped', async () => {
            const one: Party = await onceFailed();
            const two = await unanswered(one.s);
            const again = followUpOf(await retry(one.s.payout.id));
            await ownAnswer(two, 'DECLINED', one.reference);
            expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
            nothingSent();
          });

          test('three requests: each is held and shown; once two people settled whose it is, that one may go out again, and only that one', async () => {
            const one: Party = await onceFailed();
            const two = await unanswered(one.s);
            const three = await unanswered(one.s);
            await ownAnswer(two, 'DECLINED', one.reference);
            await ownAnswer(three, 'DECLINED', one.reference);
            await shownAndHeld([one, two, three]);
            await lookAndConfirm(one, [
              { reference: one.reference, status: 'DECLINED', names: one.operationId },
            ]);
            // the company's whole list was read, never that payout by itself: only the list says whose it is
            expect(askedAbout).toEqual([]);
            expect(await openOf(one.s)).toEqual([]);
            // G-COM-005-58: the others have no payout of their own, and stay with a person
            await sweepReleases();
            for (const { s } of [two, three]) {
              expect(await reasonFor(askAgain(s))).toBe('EARLIER_ANSWER_IN_CONFLICT');
              // and the alert stays, whoever tries to close it
              const item = await only(s);
              expect(await reasonFor(alone(s, item))).toBe('PAYOUT_STUCK');
              expect(await reasonFor(together(s, item))).toBe('PAYOUT_STUCK');
              expect((await only(s)).id).toBe(item.id);
            }
            nothingSent();
            expect((await askAgain(one.s)).outcome).toBe('changed');
          });
        });

        for (const what of ['made', 'paid', 'failed'] as const) {
          for (const first of ['the older', 'the younger'] as const) {
            test(`case one (${what}, ${first} request first): neither request is asked for again, and each is shown once`, async () => {
              const { one, two, unknown } = await twoRequests();
              const [key, data] = first === 'the older' ? [one, two] : [two, one];
              expect(
                await say(what, unknown, {
                  key: key.operationId,
                  data: data.operationId,
                  account: accountOf(one.s),
                }),
              ).toEqual(HELD);
              for (const { s } of [one, two]) {
                await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
              }
              await sweepReports();
              await sweepReleases();
              await sweepReleases();
              for (const { s } of [one, two]) {
                expect(await openOf(s)).toEqual([
                  expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT' }),
                ]);
                expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
                expect(await reasonFor(alone(s, await only(s)))).toBe('PAYOUT_STUCK');
              }
              nothingSent();
            });
          }
        }

        test.each(['made', 'paid', 'failed'] as const)(
          'the same (%s) after both were asked for again: neither is sent',
          async (what) => {
            const { one, two, unknown } = await twoRequests();
            const again = [
              followUpOf(await retry(one.s.payout.id)),
              followUpOf(await retry(two.s.payout.id)),
            ];
            await say(what, unknown, {
              key: one.operationId,
              data: two.operationId,
              account: accountOf(one.s),
            });
            for (const followUp of again) {
              expect(await app.payoutCalls.advance(followUp)).toMatchObject(notSent);
            }
            nothingSent();
          },
        );

        test.each(['one', 'two'] as const)(
          'the same while it is still being saved: the send waits and is stopped (request %s)',
          async (which) => {
            const parties = await twoRequests();
            const { one, two, unknown } = parties;
            const again = followUpOf(await retry(parties[which].s.payout.id));
            let saved: () => void = () => undefined;
            let commit: () => void = () => undefined;
            const isSaved = new Promise<void>((resolve) => (saved = resolve));
            const mayCommit = new Promise<void>((resolve) => (commit = resolve));
            const reporting = say(
              'failed',
              unknown,
              { key: one.operationId, data: two.operationId, account: accountOf(one.s) },
              {
                beforeCommit: () => {
                  saved();
                  return mayCommit;
                },
              },
            );
            await isSaved;
            const sending = app.payoutCalls.advance(again);
            await vi.waitFor(async () => {
              const sent = fake.scripts.createPayout.callCount;
              expect(sent + (await waitingForRequest()).length).toBeGreaterThan(0);
            }, WAITS);
            commit();
            await reporting;
            expect(await sending).toMatchObject(notSent);
            nothingSent();
          },
        );

        test('two reports and two sends at the same moment: nobody waits for the other for ever', async () => {
          for (let round = 0; round < 3; round += 1) {
            const { one, two, unknown } = await twoRequests();
            const again = [
              followUpOf(await retry(one.s.payout.id)),
              followUpOf(await retry(two.s.payout.id)),
            ];
            fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
            const account = accountOf(one.s);
            let held: () => void = () => undefined;
            let letGo: () => void = () => undefined;
            const isHeld = new Promise<void>((resolve) => (held = resolve));
            const mayLetGo = new Promise<void>((resolve) => (letGo = resolve));
            // both requests are held, so that everybody below queues and starts at the same moment
            const holding = inTx(async (tx) => {
              await tx.query(
                'SELECT 1 FROM commerce.payout_release_intents WHERE operation_id = ANY ($1::uuid[]) FOR UPDATE',
                [[one.operationId, two.operationId]],
              );
              held();
              await mayLetGo;
            });
            await isHeld;
            const running: Promise<unknown>[] = [];
            const start = async (work: Promise<unknown>) => {
              running.push(work);
              await vi.waitFor(async () => {
                expect((await waitingForRequest()).length).toBeGreaterThanOrEqual(running.length);
              }, WAITS);
            };
            try {
              await start(
                say('failed', unknown, { key: one.operationId, data: two.operationId, account }),
              );
              await start(
                say('failed', unknown, { key: two.operationId, data: one.operationId, account }),
              );
              for (const followUp of again) await start(app.payoutCalls.advance(followUp));
            } finally {
              letGo();
              await holding;
            }
            const all = await Promise.allSettled(running);
            expect(all.filter((done) => done.status === 'rejected')).toEqual([]);
            // the older request's send queued behind both reports. The younger one's waits for its own request
            // only, so it may have gone out before either report was saved, and never after
            expect(all[2]).toMatchObject({ value: notSent });
            const sent = fake.scripts.createPayout.callCount;
            expect(sent).toBeLessThanOrEqual(1);
            fake.scripts.createPayout.reset();
          }
        });

        test('a name is kept only when it is a request to the company whose account sent the report, and beside a key that Fixora knows', async () => {
          const { one, two } = await twoRequests();
          const theirs: Party = await onceFailed();
          const account = accountOf(one.s);
          const kept = async (key: string | null, data: string, from = account) => {
            const reference = newPayout();
            await say('failed', reference, {
              ...(key === null ? {} : { key }),
              data,
              account: from,
            });
            const [row] = await rows<{ readonly named_request: string | null }>(
              'SELECT f.named_request FROM commerce.provider_event_facts f JOIN commerce.provider_events e ON e.id = f.provider_event_id WHERE e.provider_object_reference = $1',
              [reference],
            );
            return row?.named_request;
          };
          expect(await kept(one.operationId, two.operationId)).toBe(two.operationId);
          expect(await kept(null, two.operationId)).toBe(two.operationId);
          // another company's request, one that is not Fixora's, and something that is no number
          expect(await kept(one.operationId, theirs.operationId)).toBe('UNCLEAR');
          expect(await kept(one.operationId, randomUUID())).toBe('UNCLEAR');
          expect(await kept(one.operationId, 'UNCLEAR')).toBe('UNCLEAR');
          expect(await kept(two.operationId, two.operationId, accountOf(theirs.s))).toBe('UNCLEAR');
          // the key is not one of Fixora's
          expect(await kept(randomUUID(), two.operationId)).toBe('UNCLEAR');
          // the company that nothing true was said of is not held
          expect((await retry(theirs.s.payout.id)).outcome).toBe('changed');
        });

        test('a name that cannot be checked is not believed, and the company waits until a person has looked', async () => {
          const { one, two, unknown } = await twoRequests();
          await say('paid', unknown, {
            key: randomUUID(),
            data: two.operationId,
            account: accountOf(one.s),
          });
          for (const { s } of [one, two]) {
            expect(await reasonFor(retry(s.payout.id))).toBe('PAYOUT_REPORT_UNMATCHED');
          }
        });

        test.each(['an own answer later', 'kept before the names were'] as const)(
          'the request stays held and shown (%s)',
          async (how) => {
            const call = await inFlight();
            const one: Party = call;
            await giveUpOn(call);
            const two = await sameCompany(one);
            const failed = {
              key: one.operationId,
              data: two.operationId,
              account: accountOf(one.s),
            };
            await say('failed', call.reference, failed);
            if (how === 'kept before the names were') {
              await inTx(async (tx) => {
                await tx.query('SET LOCAL session_replication_role = replica');
                await tx.query(
                  "UPDATE commerce.provider_event_facts SET named_request = 'UNCLEAR' WHERE echoed_operation_id = $1 AND named_request IS NOT NULL",
                  [one.operationId],
                );
              });
            }
            await call.answer(finalAnswer('DECLINED', null));
            expect((await payoutNow(one.s.payout.id)).state).toBe('FAILED');
            expect(await reasonFor(retry(one.s.payout.id))).toBe('EARLIER_REQUEST_UNDECIDED');
            await sweepReports();
            await sweepReleases();
            expect(await openOf(one.s)).toHaveLength(1);
            expect((await shownOf(one))?.outcome_step).toBe('ASK_PROVIDER');
            if (how === 'an own answer later') return;
            // once the provider's data names this request, two people settle it with the ordinary step
            await lookAndConfirm(one, [
              { reference: call.reference, status: 'DECLINED', names: one.operationId },
            ]);
            expect(await openOf(one.s)).toEqual([]);
            expect((await retry(one.s.payout.id)).outcome).toBe('changed');
          },
        );

        test.each(['the key first', 'the data first'] as const)(
          'case two (%s): neither goes out again, and each is shown',
          async (order) => {
            const { one, two, unknown } = await twoRequests();
            const reports = [
              () => say('failed', unknown, { key: one.operationId }),
              () =>
                say(
                  'failed',
                  unknown,
                  { data: two.operationId, account: accountOf(one.s) },
                  { at: 2 },
                ),
            ];
            if (order === 'the data first') reports.reverse();
            for (const report of reports) await report();
            for (const { s } of [one, two]) {
              await expect(retry(s.payout.id)).rejects.toMatchObject(undecided);
            }
            await sweepReports();
            await sweepReleases();
            for (const { s } of [one, two]) expect(await openOf(s)).toHaveLength(1);
            nothingSent();
          },
        );

        /** The first request is known for a payout; the second one, of the same company, still waits for its answer. */
        const oneKnownOneWaiting = async () => {
          const one: Party = await onceFailed();
          const unknown = newPayout();
          await failedReport({ operationId: one.operationId, reference: unknown });
          await sweepReports();
          await closeAll(one.s);
          const two = await inFlight({ payeeOrganizationId: one.s.payeeOrganizationId });
          return { one, two, unknown };
        };
        const CONFLICT = expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT' }) as unknown;

        test('a report joins the call of the second request: the first one is told at once, and its send waits and is stopped', async () => {
          const { one, two, unknown } = await oneKnownOneWaiting();
          const again = followUpOf(await retry(one.s.payout.id));
          let saved: () => void = () => undefined;
          let commit: () => void = () => undefined;
          const isSaved = new Promise<void>((resolve) => (saved = resolve));
          const mayCommit = new Promise<void>((resolve) => (commit = resolve));
          const sentBefore = fake.scripts.createPayout.callCount;
          const reporting = say(
            'made',
            unknown,
            { key: two.operationId },
            {
              beforeCommit: () => {
                saved();
                return mayCommit;
              },
            },
          );
          await isSaved;
          const sending = app.payoutCalls.advance(again);
          await vi.waitFor(async () => {
            const sent = fake.scripts.createPayout.callCount - sentBefore;
            expect(sent + (await waitingForRequest()).length).toBeGreaterThan(0);
          }, WAITS);
          commit();
          expect((await reporting).disposition).toBe('APPLIED');
          expect(await openOf(one.s)).toEqual([CONFLICT]);
          expect(await sending).toMatchObject(notSent);
          expect(fake.scripts.createPayout.callCount).toBe(sentBefore);
          // the second one is shown once no answer of its call can come any more
          await two.answer(finalAnswer('PENDING', unknown));
          await sweepReleases();
          // the send that was stopped has its own alert besides
          const conflicts = async (s: Seeded) =>
            (await openOf(s)).filter((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT');
          for (const { s } of [one, two]) expect(await conflicts(s)).toHaveLength(1);
        });

        test('the same when the report came before the call of the second request: the first one is told when it is joined', async () => {
          const one = await onceFailed();
          await failedReport({ operationId: one.operationId, reference: one.unknown });
          await sweepReports();
          await closeAll(one.s);
          const s = await held(one.s.payeeOrganizationId);
          const followUp = followUpOf(await release(s.payout.id));
          expect(await say('made', one.unknown, { key: followUp.operationId })).toEqual(HELD);
          fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
          await app.payoutCalls.advance(followUp);
          expect(await openOf(one.s)).toEqual([]);
          await sweepReports();
          expect(await openOf(one.s)).toEqual([CONFLICT]);
        });

        test('a report that joins the call of the older request holds nothing while it waits for that one', async () => {
          const older = await inFlight();
          const younger = await onceFailed(older.s.payeeOrganizationId);
          await failedReport({ operationId: younger.operationId, reference: younger.unknown });
          const lock = (tx: Transaction, operationId: string) =>
            tx.query(
              'SELECT 1 FROM commerce.payout_release_intents WHERE operation_id = $1 FOR UPDATE NOWAIT',
              [operationId],
            );
          let reporting: Promise<unknown> | undefined;
          await inTx(async (tx) => {
            await lock(tx, older.operationId);
            reporting = say('made', younger.unknown, { key: older.operationId });
            await vi.waitFor(async () => {
              expect((await waitingForRequest()).length).toBeGreaterThan(0);
            }, WAITS);
            await lock(tx, younger.operationId);
          });
          expect(await reporting).toMatchObject({ disposition: 'APPLIED' });
        });

        test('the answer of the second request names it: the first one is told by the next check', async () => {
          const { one, two, unknown } = await oneKnownOneWaiting();
          await two.answer(finalAnswer('PENDING', unknown));
          expect(await reasonFor(retry(one.s.payout.id))).toBe('EARLIER_REQUEST_UNDECIDED');
          expect(await openOf(one.s)).toEqual([]);
          await sweepReleases();
          await sweepReleases();
          expect(await openOf(one.s)).toEqual([CONFLICT]);
          // the one whose own call made it is asked about first
          expect((await shownOf(one))?.outcome_step ?? null).toBeNull();
          expect(await reasonFor(ask(one, 'READ', PEOPLE[0]))).toBe('RESOLVED');
        });

        test('two requests of one payout share one alert, and a check does not bring it back once two people closed it', async () => {
          const one = await onceFailed();
          const next = followUpOf(await retry(one.s.payout.id));
          const reference = newPayout();
          fake.scripts.createPayout.script(
            succeed({
              status: 'DECLINED',
              providerReference: reference,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance(next);
          expect((await payoutNow(one.s.payout.id)).state).toBe('FAILED');
          await say('failed', one.unknown, {
            key: one.operationId,
            data: next.operationId,
            account: accountOf(one.s),
          });
          for (let round = 0; round < 2; round += 1) {
            await sweepReports();
            await sweepReleases();
          }
          expect(await openOf(one.s)).toEqual([CONFLICT]);
          // closed by one person, as was possible before: both requests wait, and one alert comes back
          await closeAll(one.s);
          await sweepReleases();
          await sweepReleases();
          expect(await openOf(one.s)).toEqual([CONFLICT]);
          const second: Party = { s: one.s, operationId: next.operationId, reference };
          await lookAndConfirm(second, [
            { reference: one.reference, status: 'DECLINED', names: one.operationId },
            { reference, status: 'DECLINED', names: next.operationId },
            { reference: one.unknown, status: 'DECLINED', names: next.operationId },
          ]);
          for (const item of await openOf(one.s)) await together(one.s, item);
          await sweepReleases();
          await sweepReleases();
          expect(await openOf(one.s)).toEqual([]);
        });

        test('a request that already has its alert keeps that one, and the other one gets its own', async () => {
          const { one, two, unknown } = await twoRequests();
          await say('paid', unknown, { key: one.operationId });
          await sweepReports();
          const before = await only(one.s);
          await say('paid', unknown, { data: two.operationId, account: accountOf(one.s) });
          await sweepReports();
          expect((await only(one.s)).id).toBe(before.id);
          await only(two.s);
        });

        test('it ends when two people have read the request that the payout belongs to; both can then go out again', async () => {
          const { one, two, unknown } = await twoRequests();
          await say('failed', unknown, {
            key: one.operationId,
            data: two.operationId,
            account: accountOf(one.s),
          });
          await sweepReports();
          const list: readonly Listed[] = [
            { reference: one.reference, status: 'DECLINED', names: one.operationId },
            { reference: two.reference, status: 'DECLINED', names: two.operationId },
            { reference: unknown, status: 'DECLINED', names: two.operationId },
          ];
          // the provider's own data says the other request, so nothing is found for this one
          expect((await look(one, list))?.found).toBe('NOTHING');
          const read = await look(two, list);
          expect(read?.found).toBe('FAILED');
          // one person's finding settles nothing
          await expect(retry(one.s.payout.id)).rejects.toMatchObject({
            code: 'COMMERCE_PRECONDITION_NOT_MET',
          });
          expect(await reasonFor(ask(two, 'CONFIRM', PEOPLE[0], read?.id))).toBe(
            'SECOND_PERSON_NEEDED',
          );
          await ask(two, 'CONFIRM', PEOPLE[1], read?.id);
          expect(await openOf(two.s)).toEqual([]);
          expect((await retry(two.s.payout.id)).outcome).toBe('changed');
          await together(one.s, await only(one.s));
          expect((await retry(one.s.payout.id)).outcome).toBe('changed');
          nothingSent();
        });

        for (const owner of ['one', 'two'] as const) {
          test(`it was paid: only the request that the provider's list names can take it, and the other one can then go out again (${owner})`, async () => {
            const parties = await twoRequests();
            const { one, two, unknown } = parties;
            const [taker, other] = owner === 'one' ? [one, two] : [two, one];
            await say('paid', unknown, {
              key: one.operationId,
              data: two.operationId,
              account: accountOf(one.s),
            });
            await sweepReports();
            const list: readonly Listed[] = [
              { reference: one.reference, status: 'DECLINED', names: one.operationId },
              { reference: two.reference, status: 'DECLINED', names: two.operationId },
              { reference: unknown, status: 'SUCCEEDED', names: taker.operationId },
            ];
            expect((await look(other, list))?.found).toBe('NOTHING');
            await lookAndConfirm(taker, list);
            expect((await payoutNow(taker.s.payout.id)).state).toBe('PAID');
            expect(await openOf(taker.s)).toEqual([]);
            // it is the other one's no more, and that one is ended and sent again under the usual rules
            expect((await payoutNow(other.s.payout.id)).state).toBe('FAILED');
            await expect(retry(other.s.payout.id)).rejects.toMatchObject({
              code: 'COMMERCE_PRECONDITION_NOT_MET',
            });
            await together(other.s, await only(other.s));
            expect((await retry(other.s.payout.id)).outcome).toBe('changed');
            nothingSent();
          });
        }

        test('another payout has it already: whoever confirms it for this one is refused with a reason', async () => {
          const one = await inFlight();
          await one.answer(finalAnswer('PENDING', one.reference));
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: one.reference,
            operationId: one.operationId,
          });
          expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
          const two = await sameCompany(one);
          const second = newPayout();
          await say('made', second, { data: two.operationId, account: accountOf(one.s) });
          await sweepReports();
          // the list alone says that the payout of the first one is the second one's
          const read = await look(two, [
            { reference: one.reference, status: 'SUCCEEDED', names: two.operationId },
            { reference: two.reference, status: 'DECLINED', names: two.operationId },
            { reference: second, status: 'DECLINED', names: two.operationId },
          ]);
          expect(read?.found).toBe('PAID');
          expect(await reasonFor(ask(two, 'CONFIRM', PEOPLE[1], read?.id))).toBe(
            'REPORT_DISAGREES',
          );
          expect((await payoutNow(two.s.payout.id)).state).toBe('FAILED');
          expect(await openOf(two.s)).toHaveLength(1);
          expect(await reasonFor(retry(two.s.payout.id))).toMatch(/^EARLIER_/);
        });

        /** Two people found the payout for the second request in the provider's list; no report ever named it. */
        const foundInTheList = async () => {
          const { one, two, unknown } = await twoRequests();
          const second = newPayout();
          await say('made', second, { data: two.operationId, account: accountOf(one.s) });
          await sweepReports();
          const list: readonly Listed[] = [
            { reference: one.reference, status: 'DECLINED', names: one.operationId },
            { reference: two.reference, status: 'DECLINED', names: two.operationId },
            { reference: second, status: 'DECLINED', names: two.operationId },
            { reference: unknown, status: 'SUCCEEDED', names: two.operationId },
          ];
          await lookAndConfirm(two, list);
          expect(await payoutNow(two.s.payout.id)).toMatchObject({
            state: 'PAID',
            providerPayoutReference: unknown,
          });
          return { one, two, unknown, list };
        };

        test('only the list ever said whose it was, and a report then says it is the other one’s: it cannot be taken twice, and nothing goes out', async () => {
          const { one, two, unknown, list } = await foundInTheList();
          await say('paid', unknown, { key: one.operationId }, { at: 4 });
          await sweepReports();
          await sweepReleases();
          // the list is asked, and not only that payout: it is the second one's
          const read = await look(
            one,
            list.filter(({ reference }) => [one.reference, unknown].includes(reference)),
          );
          expect(read?.found).toBe('NOTHING');
          expect(askedAbout).toEqual([]);
          expect(await openOf(one.s)).toHaveLength(1);
          expect(await reasonFor(retry(one.s.payout.id))).toMatch(/^EARLIER_/);
          expect((await payoutNow(one.s.payout.id)).state).toBe('FAILED');
          expect((await payoutNow(two.s.payout.id)).state).toBe('PAID');
          nothingSent();
        });

        test('nobody’s data says whose it is, and two are confirmed at the same moment: one takes it, the other one is refused with a reason', async () => {
          const { one, two, unknown } = await twoRequests();
          await say('paid', unknown, { key: one.operationId });
          await say('paid', unknown, { key: two.operationId }, { at: 2 });
          await sweepReports();
          const list: readonly Listed[] = [
            { reference: one.reference, status: 'DECLINED', names: one.operationId },
            { reference: two.reference, status: 'DECLINED', names: two.operationId },
            { reference: unknown, status: 'SUCCEEDED', names: null },
          ];
          const [ofOne, ofTwo] = [await look(one, list), await look(two, list)];
          expect([ofOne?.found, ofTwo?.found]).toEqual(['PAID', 'PAID']);
          let reached: () => void = () => undefined;
          let commit: () => void = () => undefined;
          const isTaken = new Promise<void>((resolve) => (reached = resolve));
          const mayCommit = new Promise<void>((resolve) => (commit = resolve));
          // the first one is confirmed and not committed yet, when the second one is confirmed
          const first = ask(one, 'CONFIRM', PEOPLE[1], ofOne?.id, () => {
            reached();
            return mayCommit;
          });
          await isTaken;
          const second = reasonFor(ask(two, 'CONFIRM', PEOPLE[1], ofTwo?.id));
          await vi.waitFor(async () => {
            expect(await waitingForAnyLock()).not.toEqual([]);
          }, WAITS);
          commit();
          await first;
          expect(await second).toBe('REPORT_DISAGREES');
          expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
          expect((await payoutNow(two.s.payout.id)).state).toBe('FAILED');
          nothingSent();
        });

        /** One payout is paid at the provider and on record; what then names it for another payout of the company. */
        const onePaid = async () => {
          const one = await inFlight();
          await one.answer(finalAnswer('PENDING', one.reference));
          await say('paid', one.reference, { key: one.operationId });
          expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
          return one;
        };

        for (const what of ['made', 'paid', 'failed'] as const) {
          test(`a report (${what}) joins an open call and names a payout that another one has on record: it is kept, both are shown, and nothing moves`, async () => {
            const one = await onePaid();
            const two = await inFlight({ payeeOrganizationId: one.s.payeeOrganizationId });
            expect(
              await say(what, one.reference, { key: two.operationId }, { at: 2 }),
            ).toMatchObject({ disposition: 'RECONCILIATION' });
            for (const { s } of [one, two]) expect(await openOf(s)).toEqual([CONFLICT]);
            expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
            expect((await payoutNow(two.s.payout.id)).state).toBe('RELEASE_PENDING');
            await two.answer(finalAnswer('PENDING', two.reference));
            expect(await reasonFor(retry(two.s.payout.id))).toBe(
              'COMMERCE_INVALID_STATE_TRANSITION',
            );
            // the way out (PN-5): two people settle the one it belongs to first, and then the second one
            const list: readonly Listed[] = [
              { reference: one.reference, status: 'SUCCEEDED', names: one.operationId },
              { reference: two.reference, status: 'DECLINED', names: two.operationId },
            ];
            await lookAndConfirm(one, list);
            await lookAndConfirm(two, list);
            expect((await payoutNow(two.s.payout.id)).state).toBe('FAILED');
            expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
            nothingSent();
          });
        }

        test('the release was applied, and a report names a payout that another one has on record: it joins nothing, and both are shown', async () => {
          const one = await onePaid();
          const two = await inFlight({ payeeOrganizationId: one.s.payeeOrganizationId });
          await two.answer(finalAnswer('SUCCEEDED', two.reference));
          expect((await payoutNow(two.s.payout.id)).state).toBe('RELEASED');
          expect(await say('paid', one.reference, { key: two.operationId }, { at: 2 })).toEqual(
            HELD,
          );
          await sweepReports();
          for (const { s } of [one, two]) expect(await openOf(s)).toEqual([CONFLICT]);
          expect((await payoutNow(two.s.payout.id)).state).toBe('RELEASED');
        });

        for (const status of ['SUCCEEDED', 'DECLINED'] as const) {
          test(`the call's own answer (${status}) is a payout that another one has on record: it is shown, and nothing moves`, async () => {
            const one = await onePaid();
            const two = await inFlight({ payeeOrganizationId: one.s.payeeOrganizationId });
            await two.answer(finalAnswer(status, one.reference));
            expect(await openOf(two.s)).toEqual([CONFLICT]);
            expect((await payoutNow(two.s.payout.id)).state).toBe('RELEASE_PENDING');
            expect((await payoutNow(one.s.payout.id)).state).toBe('PAID');
            expect(await reasonFor(retry(two.s.payout.id))).toBe(
              'COMMERCE_INVALID_STATE_TRANSITION',
            );
          });
        }

        test('a report settled a lost answer with a payout that another one has on record: confirming it hands it over, and nothing moves', async () => {
          const one = await onePaid();
          const s = await held(one.s.payeeOrganizationId);
          const { operationId } = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(
            scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'),
          );
          await app.payoutCalls.advance({ operationId });
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference: one.reference,
            operationId,
            settles: true,
          });
          const two = { s, operationId, reference: one.reference };
          expect((await ask(two, 'CONFIRM', PEOPLE[1])).data).toMatchObject({
            result: 'RECONCILIATION',
          });
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
          expect((await openOf(s)).length).toBeGreaterThan(0);
        });

        test('two payouts at the provider name different requests of one payout: it has one alert, also with two sweeps at once', async () => {
          const { one, two, unknown } = await twoRequests();
          const next = followUpOf(await retry(one.s.payout.id));
          fake.scripts.createPayout.script(
            succeed({
              status: 'DECLINED',
              providerReference: newPayout(),
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.payoutCalls.advance(next);
          fake.scripts.createPayout.reset();
          const names = { data: two.operationId, account: accountOf(one.s) };
          await say('paid', unknown, { key: one.operationId, ...names });
          await say('paid', newPayout(), { key: next.operationId, ...names });
          await Promise.all([sweepReports(), sweepReports()]);
          await sweepReleases();
          for (const { s } of [one, two]) expect(await openOf(s)).toEqual([CONFLICT]);
          nothingSent();
        });

        test('it is said once more after that: it is open again', async () => {
          const { one, two, unknown } = await twoRequests();
          const names = { key: one.operationId, data: two.operationId, account: accountOf(one.s) };
          await say('failed', unknown, names);
          await sweepReports();
          await lookAndConfirm(two, [
            { reference: two.reference, status: 'DECLINED', names: two.operationId },
            { reference: unknown, status: 'DECLINED', names: two.operationId },
          ]);
          await say('failed', unknown, names, { at: 5 });
          for (const { s } of [one, two]) {
            expect(await reasonFor(retry(s.payout.id))).toMatch(/^EARLIER_/);
          }
        });

        for (const state of ['RELEASED', 'PAID'] as const) {
          const moved = async () => {
            const call = await inFlight();
            await call.answer(finalAnswer('PENDING', call.reference));
            await createdReport(call);
            if (state === 'PAID') {
              await deliver({
                subject: 'PAYOUT_PAID',
                outcome: 'CONFIRMED',
                providerReference: call.reference,
                operationId: call.operationId,
              });
            }
            expect((await payoutNow(call.s.payout.id)).state).toBe(state);
            return call;
          };

          test(`after ${state}: the alert stays until two people end it, and news opens it again`, async () => {
            const call = await moved();
            const { s, operationId } = call;
            const second = newPayout();
            await say('paid', second, { data: operationId, account: accountOf(s) });
            await sweepReports();
            const alert = await only(s);
            expect(await reasonFor(alone(s, alert))).toBe('OUTSIDE_NEEDS_TWO');
            // closed by one person before two were needed: it comes back, once
            await inTx((tx) =>
              reconciliationRepository.resolveReconciliationItem(tx, {
                id: alert.id,
                version: alert.version,
                resolvedByUserId: PEOPLE[0],
                resolvedAt: world.now,
              }),
            );
            await sweepReleases();
            await sweepReleases();
            const back = await only(s);
            expect(back.id).not.toBe(alert.id);
            // and nobody is told an outcome that is not clear
            expect((await shownOf(call))?.outcome).toBeNull();
            await together(s, back);
            await sweepReleases();
            await sweepReleases();
            expect(await openOf(s)).toEqual([]);
            // the same payout is reported once more
            await say('paid', second, {}, { at: 9 });
            await sweepReleases();
            await sweepReports();
            await only(s);
            expect((await payoutNow(s.payout.id)).state).toBe(state);
          });

          test(`after ${state}: the provider's own record settles it`, async () => {
            const call = await moved();
            const { s, operationId } = call;
            const second = newPayout();
            await say('made', second, { key: operationId });
            await say('failed', second, { key: operationId }, { at: 3 });
            await sweepReports();
            await only(s);
            await lookAndConfirm(call, [
              { reference: call.reference, status: 'SUCCEEDED', names: operationId },
              { reference: second, status: 'DECLINED', names: operationId },
            ]);
            await sweepReleases();
            expect(await openOf(s)).toEqual([]);
            expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          });
        }

        test('an unclear answer that a report settled is closed by one person, unless it is not clear whose the payout is', async () => {
          const lost = async () => {
            const call = await inFlight();
            await giveUpOn(call);
            await sweepReleases();
            const item = await only(call.s);
            await createdReport(call);
            await call.answer(finalAnswer('PENDING', call.reference));
            expect((await payoutNow(call.s.payout.id)).state).toBe('RELEASED');
            return { ...call, item };
          };
          const plain = await lost();
          await alone(plain.s, plain.item);
          expect(await openOf(plain.s)).toEqual([]);
          const { s, operationId, item } = await lost();
          await say('made', newPayout(), { data: operationId, account: accountOf(s) });
          expect(await reasonFor(alone(s, item))).toBe('OUTSIDE_NEEDS_TWO');
          expect(await peopleAskedFor(app, inTx, s.payout.paymentId)).toMatchObject([
            { id: item.id, page: 'TWO', server: 'TWO' },
          ]);
          await together(s, item);
          expect(await openOf(s)).toEqual([]);
        });

        test.each([
          ['agrees', 'RELEASED'],
          ['agrees', 'FAILED'],
          ['agrees', 'PAID'],
          ['does not agree', 'RELEASED'],
          ['does not agree', 'PAID'],
        ] as const)(
          'what is named for it %s, the payout is %s: the page asks for as many people as the server, for every kind of alert',
          async (named, state) => {
            const call =
              state === 'FAILED'
                ? await onceFailed()
                : await (async () => {
                    const one = await inFlight();
                    await one.answer(finalAnswer('PENDING', one.reference));
                    await createdReport(one);
                    if (state === 'PAID') {
                      await say('paid', one.reference, { key: one.operationId });
                    }
                    return one;
                  })();
            const { s, operationId } = call;
            const { paymentId } = s.payout;
            if (named === 'does not agree') {
              await say('made', newPayout(), { data: operationId, account: accountOf(s) });
            }
            expect((await payoutNow(s.payout.id)).state).toBe(state);
            const ids = new Map<string, string>();
            for (const kind of KINDS_OF_A_PAYMENT) {
              const id = randomUUID();
              await inTx(async (tx) => {
                await reconciliationRepository.createReconciliationItem(tx, {
                  id,
                  kind,
                  paymentId,
                  payoutId: s.payout.id,
                  difference: usd(0n),
                  detectedAt: world.now,
                });
                await reconciliationRepository.recordItemOperation(tx, id, operationId);
              });
              ids.set(id, kind);
            }
            const asked = (await peopleAskedFor(app, inTx, paymentId)).filter(({ id }) =>
              ids.has(id),
            );
            await inTx((tx) => putAway(tx, ids.keys(), world.now));
            expect(asked).toHaveLength(KINDS_OF_A_PAYMENT.length);
            expect(asked.filter((one) => one.page !== one.server)).toEqual([]);
            const two = asked.filter((one) => one.server === 'TWO');
            if (named === 'does not agree') expect(two).toHaveLength(KINDS_OF_A_PAYMENT.length);
            else {
              expect(two.map(({ kind }) => kind).sort()).toEqual([
                'APPLY_CONFLICT',
                'PROVIDER_ANSWER_CONFLICT',
                ...(state === 'PAID' ? ['PROVIDER_DECLINED'] : []),
                'PROVIDER_FACT_REFUSED',
                'PROVIDER_OUTCOME_UNKNOWN',
              ]);
            }
          },
        );

        test('old cases: one alert for each request that still waits, none for one that agrees, in pages', async () => {
          const { one, two, unknown } = await twoRequests();
          await say('failed', unknown, {
            key: one.operationId,
            data: two.operationId,
            account: accountOf(one.s),
          });
          await sweepReports();
          for (const { s } of [one, two]) await closeAll(s);
          const quiet = await onceFailed();
          await say('failed', quiet.unknown, { key: quiet.operationId });
          await sweepReports();
          await closeAll(quiet.s);
          const run = () =>
            app.jobs.reconcilePayments({
              now: new Date(world.now.getTime() + 7_200_000),
              batch: 1,
            });
          // one request in each run; every one of them has its turn before the first comes again
          await vi.waitFor(async () => {
            await run();
            expect(await openOf(one.s)).toHaveLength(1);
            expect(await openOf(two.s)).toHaveLength(1);
          }, WAITS);
          await sweepReleases();
          await sweepReleases();
          for (const { s } of [one, two]) await only(s);
          expect(await openOf(quiet.s)).toEqual([]);
        });
      });

      describe('G-COM-002-19, G-COM-002-20: a retry that was too busy is sent again (RepeatPayoutRelease)', () => {
        const busy = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout');
        const repeat = async (s: Seeded): Promise<PayoutCommandResult> => {
          const { version } = await payoutNow(s.payout.id);
          return asShown(s.payout.id, () =>
            inTx((tx) =>
              app.commands.repeatPayoutRelease(tx, {
                actor: person(randomUUID()), // neither who released nor who closed an item
                payoutId: s.payout.id,
                expectedVersion: version,
                reason: 'the provider was busy',
              }),
            ),
          );
        };
        const notTakenAgain = { resolved: true };
        const reportedAlready = { details: { precondition: 'PROVIDER_REPORTED' } };
        /** Stripe declined the first request and named its payout; the retry was not taken. */
        const declinedThenBusy = async () => {
          const call = await inFlight();
          await call.answer(finalAnswer('DECLINED', call.reference));
          expect((await payoutNow(call.s.payout.id)).state).toBe('FAILED');
          const again = followUpOf(await retry(call.s.payout.id));
          fake.scripts.createPayout.script(busy());
          await app.payoutCalls.advance(again);
          return call;
        };
        const sends = () => fake.scripts.createPayout.callCount;

        test('nothing speaks against it: the same request goes out again', async () => {
          const { s } = await declinedThenBusy();
          const asked = followUpOf(await repeat(s));
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
          expect(sends()).toBe(2);
        });

        test('at the button: a "paid" report that names only the first payout refuses it', async () => {
          const { s, reference } = await declinedThenBusy();
          // the record of the first request holds this payout, so the report joins it
          expect((await withoutRequest(reference, 'CONFIRMED', 1)).disposition).toBe(
            'RECONCILIATION',
          );
          // judged with the rules of a retry: the earlier request may have paid after all
          await expect(repeat(s)).rejects.toMatchObject({
            details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' },
          });
          expect(sends()).toBe(1);
        });

        /** A person settled the first request; its late answer then named another payout. */
        const anotherPayout = async () => {
          const call = await inFlight();
          await staffSettle(call, 'DECLINED');
          const other = `${call.reference}_other`;
          const closeConflicts = async () => {
            for (const item of await itemsOf(call.s.payout.id)) {
              if (item.kind === 'PROVIDER_ANSWER_CONFLICT' && item.status === 'OPEN') {
                await closeItem(call.s, item.id);
              }
            }
          };
          return { ...call, other, closeConflicts };
        };

        test('at the button: the reported failure of the payout in a kept answer allows the repeat as it allowed the retry; a "paid" report stops it', async () => {
          const { s, answer, other, closeConflicts } = await anotherPayout();
          await answer(finalAnswer('PENDING', other));
          await closeConflicts();
          expect(await withoutRequest(other, 'DECLINED', 1)).toEqual(HELD);
          // that payout failed too, so the retry is allowed; the retry was not taken
          const again = followUpOf(await retry(s.payout.id));
          fake.scripts.createPayout.script(busy());
          await app.payoutCalls.advance(again);
          // the same proof that allowed the retry allows its repeat, under the same id (G-COM-005-26)
          const asked = followUpOf(await repeat(s));
          expect(asked.operationId).toBe(again.operationId);
          expect(sends()).toBe(1);
          // another report about the earlier request stops it again
          await withoutRequest(other, 'CONFIRMED', 2);
          expect(await app.payoutCalls.advance(asked)).toMatchObject(notTakenAgain);
          expect(sends()).toBe(1);
        });

        test('the same report between the button and the send: nothing is sent', async () => {
          const { s, reference } = await declinedThenBusy();
          const asked = followUpOf(await repeat(s));
          await withoutRequest(reference, 'CONFIRMED', 1);
          expect(await app.payoutCalls.advance(asked)).toMatchObject(notTakenAgain);
          expect(sends()).toBe(1);
        });

        test('the same report between the last check and the claim: the claim sends nothing', async () => {
          const { s, reference } = await declinedThenBusy();
          const asked = followUpOf(await repeat(s));
          let reported = false;
          const raced = racedClaim(async () => {
            // still open here: the check before the claim had let it through
            expect((await intents(s.payout.id)).at(-1)?.resolution).toBeNull();
            await withoutRequest(reference, 'CONFIRMED', 1);
            reported = true;
          });
          expect(await raced.payoutCalls.advance(asked)).toMatchObject(notTakenAgain);
          expect(reported).toBe(true);
          expect(sends()).toBe(1);
        });

        test("part 2, at the button: a report that names the busy request only in the payout's own data refuses it", async () => {
          const s = await held();
          const { operationId } = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(busy());
          await app.payoutCalls.advance({ operationId });
          const unknown = `po_${randomUUID().slice(0, 8)}`;
          expect(await naming(operationId, accountOf(s), unknown, 'CONFIRMED')).toEqual(HELD);
          await expect(repeat(s)).rejects.toMatchObject(reportedAlready);
          expect(sends()).toBe(1);
        });

        test('at the button: the first request turns out to have made another payout, and its item is closed', async () => {
          const { s, answer, other, closeConflicts } = await anotherPayout();
          const again = followUpOf(await retry(s.payout.id));
          fake.scripts.createPayout.script(busy());
          await app.payoutCalls.advance(again);
          await answer(finalAnswer('PENDING', other));
          await closeConflicts();
          await expect(repeat(s)).rejects.toMatchObject(undecided);
          expect(sends()).toBe(1);
        });
      });

      test('OD-COM-002-04: a conflict that names only the request, not the payout, counts too', async () => {
        const call = await inFlight();
        const { s } = call;
        await call.answer(finalAnswer('PENDING', call.reference));
        await failedReport(call);
        const itemId = randomUUID();
        await inTx(async (tx) => {
          await reconciliationRepository.createReconciliationItem(tx, {
            id: itemId,
            kind: 'PROVIDER_ANSWER_CONFLICT',
            paymentId: s.payout.paymentId,
            difference: usd(8_700n),
            detectedAt: new Date(world.now.getTime() - 60_000),
          });
          await reconciliationRepository.recordItemOperation(tx, itemId, call.operationId);
        });
        await closeItem(s, itemId);
        await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject({
          details: { precondition: 'SECOND_PERSON_NEEDED' },
        });
        expect((await retry(s.payout.id)).outcome).toBe('changed');
      });

      test('OD-COM-002-04: whoever asked for the retry closes a conflict that came after it: nothing is sent', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        await giveUpOn(call);
        const again = followUpOf(await retry(s.payout.id, STAFF));
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        await closeAll(s);
        expect(await app.payoutCalls.advance(again)).toMatchObject(notSent);
        expect(fake.scripts.createPayout.callCount).toBe(0);
      });

      test('the answer agrees with a replaced attempt: no item, and the retry is sent', async () => {
        const call = await inFlight();
        await failedReport(call);
        const again = followUpOf(await retryAfterLoss(call));
        await call.answer(finalAnswer('DECLINED', call.reference));
        expect(await itemsOf(call.s.payout.id)).toEqual([]);
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test('a success REPORTED after the failure holds the retry back too, and a later answer opens no second item', async () => {
        const call = await inFlight();
        const { s } = call;
        await failedReport(call);
        expect((await createdReport(call)).disposition).toBe('RECONCILIATION');
        await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);
        await call.answer(finalAnswer('SUCCEEDED', call.reference));
        expect(await itemsOf(s.payout.id)).toHaveLength(1);
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      });

      describe('G-COM-002-13: a contradiction nobody was told about', () => {
        const sweepAnswers = (using = app, marginMs?: number) =>
          using.jobs.reconcilePayments({
            now: sweepLater(),
            ...(marginMs === undefined ? {} : { marginMs }),
          });
        const compared = (operationId: string) => inTx((tx) => keptCallAnswers(tx, operationId));

        for (const how of ['STOP', 'ITEM'] as const) {
          for (const settles of [undefined, true] as const) {
            const when = settles === true ? 'the call record settled first' : 'not settled';
            const what =
              how === 'STOP'
                ? 'the process stops after the answer is saved'
                : 'the database fails on the item';
            test(`a failed report, then "it was made", and ${what} (${when}): no retry, then one item from the sweep`, async () => {
              const failing = failingDatabase(db(), how);
              const call = await inFlight({ database: failing.database });
              const { s, operationId } = call;
              await failedReport(call, settles);
              const before = await payoutNow(s.payout.id);
              failing.arm();
              await expect(call.answer(finalAnswer('SUCCEEDED', call.reference))).rejects.toThrow();
              expect(await itemsOf(s.payout.id)).toEqual([]);
              expect(await compared(operationId)).toEqual([false]);
              // nobody was told yet, and still no second payout can be asked for
              await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);

              // two sweeps at once
              await Promise.all([
                sweepAnswers(),
                sweepAnswers(composeFor(db(), world, fake.providers)),
              ]);
              const items = await itemsOf(s.payout.id);
              expect(items).toEqual([conflictItem]);
              expect(await compared(operationId)).toEqual([true]);
              expect(await payoutNow(s.payout.id)).toEqual(before);
              await expect(retry(s.payout.id)).rejects.toMatchObject(retryRefused);

              // a person closes it: it stays closed, and only then may staff ask again
              await closeItem(s, items[0]?.id ?? '');
              await sweepAnswers();
              expect(await itemsOf(s.payout.id)).toEqual([
                expect.objectContaining({ id: items[0]?.id, status: 'RESOLVED' }),
              ]);
              expect(call.sent()).toBe(1);
              expect((await retry(s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');
            });
          }
        }

        test('the sweep tells a person and they close it before the answer\u2019s own step runs: nothing opens again', async () => {
          let close = async (): Promise<void> => {
            await Promise.resolve();
          };
          const call = await inFlight({ database: pausedAfterAnswer(db(), () => close()) });
          await failedReport(call);
          close = async () => {
            await sweepAnswers();
            const [item] = await itemsOf(call.s.payout.id);
            await closeItem(call.s, item?.id ?? '');
          };
          await call.answer(finalAnswer('SUCCEEDED', call.reference));
          await sweepAnswers();
          expect((await itemsOf(call.s.payout.id)).map((item) => item.status)).toEqual([
            'RESOLVED',
          ]);
        });

        test('the answer\u2019s own step told a person, who closed it: the sweep opens nothing again', async () => {
          const call = await inFlight();
          await failedReport(call);
          await call.answer(finalAnswer('SUCCEEDED', call.reference));
          const [item] = await itemsOf(call.s.payout.id);
          await closeItem(call.s, item?.id ?? '');
          await sweepAnswers();
          expect((await itemsOf(call.s.payout.id)).map((row) => row.status)).toEqual(['RESOLVED']);
        });

        test('an answer that agrees, whose comparison was lost, delays no retry and tells nobody', async () => {
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          await failedReport(call);
          failing.arm();
          await expect(call.answer(finalAnswer('DECLINED', call.reference))).rejects.toThrow();
          expect(await compared(call.operationId)).toEqual([false]);
          expect((await retry(call.s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');
          await sweepAnswers();
          expect(await compared(call.operationId)).toEqual([true]);
          expect((await itemsOf(call.s.payout.id)).map((item) => item.kind)).not.toContain(
            'PROVIDER_ANSWER_CONFLICT',
          );
        });

        test('the answer and two sweeps at the same moment: one item, one mark, every time', async () => {
          const replica = composeFor(db(), world, fake.providers);
          for (let round = 0; round < 4; round += 1) {
            // both start when the answer has just been saved and its own step has not run yet
            const sweeps: Promise<unknown>[] = [];
            const call = await inFlight({
              database: pausedAfterAnswer(db(), () => {
                sweeps.push(sweepAnswers(app, 0), sweepAnswers(replica, 0));
                return Promise.resolve();
              }),
            });
            await failedReport(call, round % 2 === 0 ? undefined : true);
            await call.answer(finalAnswer('SUCCEEDED', call.reference));
            expect(sweeps).toHaveLength(2);
            await Promise.all(sweeps);
            await sweepAnswers(app, 0);
            expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
            expect(await compared(call.operationId)).toEqual([true]);
          }
        });

        test('answers from before the mark: an applied one and a closed conflict tell nobody again; one never told opens one item', async () => {
          // applied by its own answer; the provider reported the payout failed later
          const applied = await inFlight();
          await applied.answer(finalAnswer('SUCCEEDED', applied.reference));
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference: applied.reference,
            amountMinor: null,
            operationId: applied.operationId,
          });
          expect((await payoutNow(applied.s.payout.id)).state).toBe('FAILED');
          // a person was told of the contradiction and closed the item
          const closed = await inFlight();
          await failedReport(closed);
          await closed.answer(finalAnswer('SUCCEEDED', closed.reference));
          const told = await itemsOf(closed.s.payout.id);
          await closeItem(closed.s, told[0]?.id ?? '');
          // nobody was ever told
          const failing = failingDatabase(db(), 'STOP');
          const untold = await inFlight({ database: failing.database });
          await failedReport(untold);
          failing.arm();
          await expect(untold.answer(finalAnswer('SUCCEEDED', untold.reference))).rejects.toThrow();
          await inTx(async (tx) => {
            await asCarriedOver(tx, applied.operationId, 'BEFORE_CLOSING');
            await asCarriedOver(tx, closed.operationId, 'AFTER_CLOSING');
            await asCarriedOver(tx, untold.operationId, 'AFTER_CLOSING');
          });
          // the retry of the payout that failed after it was made is not held by its old answer
          expect((await retry(applied.s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');

          await sweepAnswers();
          await sweepAnswers();
          const kinds = async (id: string) =>
            (await itemsOf(id))
              .filter((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')
              .map((item) => item.status);
          expect(await kinds(applied.s.payout.id)).toEqual([]);
          expect(await kinds(closed.s.payout.id)).toEqual(['RESOLVED']);
          expect(await kinds(untold.s.payout.id)).toEqual(['OPEN']);
          for (const call of [applied, closed, untold]) {
            expect(await compared(call.operationId)).toEqual([true]);
          }
        });

        test('a new answer whose request was closed after it was saved is not taken as dealt with: no retry, and one item', async () => {
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          await failedReport(call);
          failing.arm();
          await expect(call.answer(finalAnswer('SUCCEEDED', call.reference))).rejects.toThrow();
          // only an answer from before the mark may be judged by the two times
          await inTx((tx) => asCarriedOver(tx, call.operationId, 'BEFORE_CLOSING', false));
          await expect(retry(call.s.payout.id)).rejects.toMatchObject(retryRefused);
          await sweepAnswers();
          expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
          expect(await compared(call.operationId)).toEqual([true]);
        });

        test('an answer that cannot be compared for an hour, whose request is still open, goes to a person once, from the sweep of open requests', async () => {
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          failing.arm();
          await expect(call.answer(finalAnswer('SUCCEEDED', call.reference))).rejects.toThrow();
          const broken = composeFor(
            failingReads(db(), 'payment_provider_calls WHERE operation_id'),
            world,
            fake.providers,
          );
          const now = new Date(Date.now() + 61 * 60_000);
          expect((await broken.jobs.reconcilePayments({ now })).outcomes).toMatchObject({
            answer_failed: 1,
          });
          expect((await itemsOf(call.s.payout.id)).map((item) => item.kind)).toEqual([
            'SWEEP_ADVANCE_FAILED',
          ]);
          expect(await compared(call.operationId)).toEqual([false]);
        });

        test('its "it was made" is saved and the process stops, then a failure is reported: one item, which stays', async () => {
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          failing.arm();
          await expect(call.answer(finalAnswer('SUCCEEDED', call.reference))).rejects.toThrow();
          await failedReport(call, true);
          const items = await itemsOf(call.s.payout.id);
          expect(items.map((row) => row.kind)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
          // the payout is stuck (G-COM-005-9): this item is all that shows it, so nobody can close it
          const closing = inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(STAFF),
              paymentId: call.s.payout.paymentId,
              reconciliationItemId: items[0]?.id,
              reason: 'the provider confirms that nothing was paid',
              expectedVersion: 1,
            }),
          );
          await expect(closing).rejects.toMatchObject({ details: { reason: 'PAYOUT_STUCK' } });
          await sweepAnswers();
          await sweepAnswers();
          expect(await itemsOf(call.s.payout.id)).toEqual(items);
        });

        test('a server clock an hour behind: a payout that was made and failed later is no contradiction, and its retry is not refused', async () => {
          const now = world.now;
          world.now = new Date(Date.now() - 3_600_000);
          const call = await inFlight();
          await call.answer(finalAnswer('SUCCEEDED', call.reference));
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'DECLINED',
            providerReference: call.reference,
            amountMinor: null,
            operationId: call.operationId,
          });
          await inTx((tx) => asCarriedOver(tx, call.operationId, 'BEFORE_CLOSING'));
          expect((await retry(call.s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');
          await sweepAnswers();
          expect((await itemsOf(call.s.payout.id)).map((item) => item.kind)).not.toContain(
            'PROVIDER_ANSWER_CONFLICT',
          );
          world.now = now;
        });

        test('an answer that cannot be compared for an hour goes to a person once; before that it is only counted', async () => {
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          await failedReport(call);
          failing.arm();
          await expect(call.answer(finalAnswer('DECLINED', call.reference))).rejects.toThrow();
          const broken = composeFor(
            failingReads(db(), 'WHERE r.payout_id = $1'),
            world,
            fake.providers,
          );
          const run = (minutes: number) =>
            broken.jobs.reconcilePayments({ now: new Date(Date.now() + minutes * 60_000) });
          expect((await run(50)).outcomes).toMatchObject({ answer_failed: 1 });
          expect(await itemsOf(call.s.payout.id)).toEqual([]);
          await Promise.all([run(61), run(61)]);
          const items = await itemsOf(call.s.payout.id);
          expect(items).toEqual([conflictItem]);
          await expect(retry(call.s.payout.id)).rejects.toMatchObject(retryRefused);
          await closeItem(call.s, items[0]?.id ?? '');
          expect((await run(61)).outcomes.answer_failed).toBeUndefined();
          expect((await itemsOf(call.s.payout.id)).map((row) => row.status)).toEqual(['RESOLVED']);
          expect((await retry(call.s.payout.id)).data.payout.state).toBe('RELEASE_PENDING');
        });

        test('a row that cannot be compared is counted and stops neither its page nor the next', async () => {
          // a payout call no release asked for: a defect, saved before the good one
          const stray = randomUUID();
          fake.scripts.createPayout.script(
            succeed({
              status: 'PENDING',
              providerReference: `po_${stray.slice(0, 8)}`,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await callPaymentProvider(
            db(),
            fake.providers,
            {
              operation: 'createPayout',
              input: { operationId: stray, payeeReference: 'acct_stray', amount: usd(100n) },
            },
            { correlationId: stray, cancellation: NEVER_CANCELLED },
          );
          const failing = failingDatabase(db(), 'STOP');
          const call = await inFlight({ database: failing.database });
          await failedReport(call);
          failing.arm();
          await expect(call.answer(finalAnswer('SUCCEEDED', call.reference))).rejects.toThrow();
          const summary = await app.jobs.reconcilePayments({ now: sweepLater(), batch: 1 });
          expect(summary.outcomes.answer_failed).toBe(1);
          expect(await itemsOf(call.s.payout.id)).toEqual([conflictItem]);
          expect(await compared(stray)).toEqual([false]);
          await inTx((tx) => rewriteCallAnswer(tx, stray, null));
        });
      });
    });

    describe('G-COM-005-9 (C, D): staff start a refused or withheld payout again', () => {
      const THIRD_STAFF = randomUUID();
      const startAgain = async (
        id: string,
        actor = OTHER_STAFF,
        reason = 'account number fixed',
      ) => {
        const current = await payoutNow(id);
        const hint = await stuckStep(id);
        try {
          const started = await inTx((tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(actor),
              payoutId: id,
              expectedVersion: current.version,
              reason,
            }),
          );
          // FIX-OPSW-008 P-2: in every case below the page offers exactly what the command accepts
          expect(hint).toBe('START_NEW');
          return started;
        } catch (error) {
          const why = preconditionOf(error);
          if ((error as AppError).code === 'COMMERCE_PAYOUT_NOT_ELIGIBLE') {
            expect(hint).toBe('START_NEW');
          }
          // two refusals are about the person who asks, not about the payout
          const person = ['SECOND_PERSON_NEEDED', 'PAYEE_SET_UP_BY_YOU'];
          if (why !== undefined && !(typeof why === 'string' && person.includes(why))) {
            // read again: somebody else may have started it in between
            expect(await stuckStep(id)).not.toBe('START_NEW');
          }
          throw error;
        }
      };
      const REFUSED = () => scriptedFailure(PROVIDER_REJECTED, 'createPayout');
      const NOT_TAKEN = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout');
      /** The provider answers this request with `answer`; it ends without moving the payout. */
      const answered = async (followUp: PayoutFollowUp, answer: ReturnType<typeof REFUSED>) => {
        fake.scripts.createPayout.script(answer);
        expect(await app.payoutCalls.advance(followUp)).toMatchObject({
          reconciliationKind: 'PROVIDER_NOT_APPLIED',
          resolved: true,
        });
      };
      const claimOn = async (s: Seeded) => {
        const claim = {
          claimId: randomUUID(),
          workOrderId: s.workOrderId,
          serviceRequestId: randomUUID(),
          at: world.now,
        };
        await inTx((tx) =>
          consumedFactRepository.placeClaimHold(tx, { ...claim, eventId: randomUUID() }),
        );
        return () =>
          inTx((tx) =>
            consumedFactRepository.releaseClaimHold(tx, { ...claim, eventId: randomUUID() }),
          );
      };
      /** Fixora withholds this request for a new claim, which then ends. */
      const withheld = async (s: Seeded, followUp: PayoutFollowUp) => {
        const settle = await claimOn(s);
        expect(await app.payoutCalls.advance(followUp)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        await settle();
      };
      const refusedPayout = async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        await answered(first, REFUSED());
        return { s, first };
      };
      const withheldPayout = async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        await withheld(s, first);
        return { s, first };
      };
      const precondition = (name: string) => ({
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: name },
      });
      /** Refused with this reason: nothing recorded, closed or sent. */
      const refuses = async (s: Seeded, expected: object, actor?: string) => {
        const before = [
          await payoutNow(s.payout.id),
          await intents(s.payout.id),
          await itemsOf(s.payout.id),
        ];
        const calls = fake.scripts.createPayout.callCount;
        await expect(startAgain(s.payout.id, actor)).rejects.toMatchObject(expected);
        expect([
          await payoutNow(s.payout.id),
          await intents(s.payout.id),
          await itemsOf(s.payout.id),
        ]).toEqual(before);
        expect(fake.scripts.createPayout.callCount).toBe(calls);
      };
      const paysOnce = async (s: Seeded, followUp: PayoutFollowUp) => {
        const calls = fake.scripts.createPayout.callCount;
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await app.payoutCalls.advance(followUp)).kind).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        expect(fake.scripts.createPayout.callCount).toBe(calls + 1);
      };
      /** An item about two answers of the provider on this request, closed by `closedBy` if given. */
      const conflictAbout = (
        s: Seeded,
        operationId: string,
        input: { readonly closedBy?: string; readonly namesPayout?: boolean } = {},
      ) =>
        inTx(async (tx) => {
          const item = await reconciliationRepository.createReconciliationItem(tx, {
            kind: 'PROVIDER_ANSWER_CONFLICT',
            paymentId: s.payout.paymentId,
            ...(input.namesPayout === false ? {} : { payoutId: s.payout.id }),
            difference: usd(0n),
            detectedAt: world.now,
          });
          await reconciliationRepository.recordItemOperation(tx, item.id, operationId);
          if (input.closedBy !== undefined) {
            await reconciliationRepository.resolveReconciliationItem(tx, {
              id: item.id,
              version: item.version,
              resolvedByUserId: input.closedBy,
              resolvedAt: world.now,
            });
          }
        });

      test.each([
        ['C, refused by the provider', refusedPayout, 1],
        ['D, withheld and never sent', withheldPayout, 0],
      ] as const)(
        '%s: a new request, the old item closed, everything audited, and nothing sent before the commit',
        async (_name, given, callsBefore) => {
          const { s, first } = await given();
          world.recorded.length = 0;
          const before = await payoutNow(s.payout.id);
          const result = await startAgain(s.payout.id);
          const next = followUpOf(result);
          expect(next.operationId).not.toBe(first.operationId);
          expect(result.data.request).toEqual({
            operation_id: next.operationId,
            status: 'WAITING',
          });
          expect(fake.scripts.createPayout.callCount).toBe(callsBefore);
          expect(await payoutNow(s.payout.id)).toMatchObject({
            state: 'RELEASE_PENDING',
            version: before.version + 1,
            stateChangedAt: before.stateChangedAt,
          });
          expect(movesOf()).toEqual([]);
          expect(
            (await intents(s.payout.id)).map((one) => [one.operationId, one.resolution]),
          ).toEqual([
            [first.operationId, 'RECONCILIATION'],
            [next.operationId, null],
          ]);
          const items = await itemsOf(s.payout.id);
          expect(items.map((item) => item.status)).toEqual(['RESOLVED']);
          const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
            (row) => row.resource_id === s.payout.id && row.action === 'payout.release.start-again',
          );
          expect(audit).toHaveLength(1);
          expect(audit[0]).toMatchObject({ reason: 'account number fixed' });
          expect(audit[0]?.after_summary).toMatchObject({
            operation_id: next.operationId,
            retry_of_operation_id: first.operationId,
            closed_reconciliation_items: items[0]?.id,
          });
          await paysOnce(s, next);
        },
      );

      test('while the new request is open, and once it was taken, the view offers no way out', async () => {
        const { s } = await refusedPayout();
        expect(await stuckStep(s.payout.id)).toBe('START_NEW');
        const next = followUpOf(await startAgain(s.payout.id));
        expect(await stuckStep(s.payout.id)).toBeNull();
        await paysOnce(s, next);
        expect(await stuckStep(s.payout.id)).toBeNull();
      });

      test('mixed, withheld then refused: started again both times, and paid once', async () => {
        const { s } = await withheldPayout();
        await answered(followUpOf(await startAgain(s.payout.id)), REFUSED());
        await paysOnce(s, followUpOf(await startAgain(s.payout.id)));
        expect(await intents(s.payout.id)).toHaveLength(3);
      });

      test('mixed, refused then withheld: started again both times, and paid once', async () => {
        const { s } = await refusedPayout();
        await withheld(s, followUpOf(await startAgain(s.payout.id)));
        await paysOnce(s, followUpOf(await startAgain(s.payout.id)));
        expect(await intents(s.payout.id)).toHaveLength(3);
      });

      test('a payout the provider made and reported failed, retried and then refused: its own reports do not block', async () => {
        const { s, reference } = await releasePending();
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: reference,
          amountMinor: null,
        });
        await answered(followUpOf(await retry(s.payout.id)), REFUSED());
        await paysOnce(s, followUpOf(await startAgain(s.payout.id)));
      });

      test('started again and then declined: the ordinary retry asks once more', async () => {
        const { s } = await refusedPayout();
        const second = followUpOf(await startAgain(s.payout.id));
        fake.scripts.createPayout.script(released('DECLINED', 8_700n));
        expect((await app.payoutCalls.advance(second)).kind).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        await paysOnce(s, followUpOf(await retry(s.payout.id)));
      });

      const sentTwice = (operationId: string) =>
        inTx((tx) => setTestPaymentCall(tx, operationId, 'SENT_TWICE'));
      /** A report brought the failure; the call itself has not answered and still may. */
      const settledByReport = (operationId: string) =>
        inTx(async (tx) => {
          await setTestPaymentCall(tx, operationId, 'ANSWERED_BY_A_REPORT');
          await rewriteCallAnswer(tx, operationId, null);
        });

      test.each([
        ['the refused one was sent twice', 0, sentTwice],
        ['the declined one was sent twice', 1, sentTwice],
        ['the declined one never answered for itself', 1, settledByReport],
      ] as const)(
        'started again and then declined, but %s: the ordinary retry is refused too',
        async (_name, which, make) => {
          const { s, first } = await refusedPayout();
          const second = followUpOf(await startAgain(s.payout.id));
          fake.scripts.createPayout.script(released('DECLINED', 8_700n));
          await app.payoutCalls.advance(second);
          await make(which === 0 ? first.operationId : second.operationId);
          await expect(retry(s.payout.id)).rejects.toMatchObject(
            precondition('EARLIER_REQUEST_UNDECIDED'),
          );
          expect(await intents(s.payout.id)).toHaveLength(2);
        },
      );

      test('an unclear request in the middle of a chain refuses, whatever the last one was', async () => {
        const { s, first } = await refusedPayout();
        const second = followUpOf(await startAgain(s.payout.id));
        await answered(second, REFUSED());
        const third = followUpOf(await startAgain(s.payout.id));
        await withheld(s, third);
        await sentTwice(second.operationId);
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
        expect((await intents(s.payout.id)).map((one) => one.operationId)).toEqual([
          first.operationId,
          second.operationId,
          third.operationId,
        ]);
      });

      test.each([
        ['the provider was too busy or not reached', NOT_TAKEN, false],
        ['refused, but sent more than once', REFUSED, true],
      ] as const)('%s: refused', async (_name, answer, twice) => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        await answered(first, answer());
        if (twice) await sentTwice(first.operationId);
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      test('the last request is still open: refused, sent or not', async () => {
        const waiting = await releasePending();
        await refuses(waiting.s, precondition('EARLIER_REQUEST_UNDECIDED'));
        const notSent = await held();
        await release(notSent.payout.id);
        await refuses(notSent, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      test('answered with another amount: the provider made a payout, so it is refused', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_600n));
        expect(await app.payoutCalls.advance(first)).toMatchObject({
          reconciliationKind: 'PROVIDER_FACT_REFUSED',
        });
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      test.each([
        ['refused', refusedPayout],
        ['never sent', withheldPayout],
      ] as const)('a report about a request that was %s: refused', async (_name, given) => {
        const { s, first } = await given();
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'DECLINED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amountMinor: null,
          operationId: first.operationId,
        });
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      test.each([true, false])(
        'an open conflict refuses everybody; closed, only the person who closed it (the item names the payout: %s)',
        async (namesPayout) => {
          const open = await refusedPayout();
          await conflictAbout(open.s, open.first.operationId, { namesPayout });
          await refuses(open.s, precondition('EARLIER_ANSWER_IN_CONFLICT'));
          // both items are about the payout, also the one that names only its request
          const { reconciliation_items: shown } = await app.queries.getPaymentAsStaff(
            open.s.payout.paymentId,
          );
          expect(shown.map((item) => item.about)).toEqual(['PAYOUT', 'PAYOUT']);

          const { s, first } = await refusedPayout();
          await conflictAbout(s, first.operationId, { namesPayout, closedBy: OTHER_STAFF });
          await refuses(s, precondition('SECOND_PERSON_NEEDED'));
          await startAgain(s.payout.id, THIRD_STAFF);
          expect(await intents(s.payout.id)).toHaveLength(2);
        },
      );

      test('every release check runs again: an open claim refuses', async () => {
        const { s } = await refusedPayout();
        await openClaim(s);
        await refuses(s, { code: 'COMMERCE_PAYOUT_NOT_ELIGIBLE' });
      });

      test('refusals: a payout in another state, a member of the company, a system actor, no reason, a stale version', async () => {
        const onHold = await held();
        await refuses(onHold, { code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE' });
        const failed = await releasePending();
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: failed.reference,
          amountMinor: null,
        });
        await refuses(failed.s, { code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE' });

        const { s } = await refusedPayout();
        const member = randomUUID();
        world.memberships.set(member, [s.payeeOrganizationId]);
        await refuses(s, { code: 'COMMERCE_ACTOR_NOT_PERMITTED' }, member);
        // the homeowner who pays for the job, should they also be staff
        const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
        await refuses(s, { code: 'COMMERCE_ACTOR_NOT_PERMITTED' }, payment?.payerUserId);
        const setUp = randomUUID();
        await setUpBy(s, setUp);
        await refuses(s, precondition('PAYEE_SET_UP_BY_YOU'), setUp);
        const current = await payoutNow(s.payout.id);
        const ask = (input: Record<string, unknown>) =>
          inTx((tx) =>
            app.commands.startPayoutAgain(tx, {
              actor: person(OTHER_STAFF),
              payoutId: s.payout.id,
              expectedVersion: current.version,
              reason: 'fixed',
              ...input,
            }),
          );
        await expect(ask({ actor: { type: 'system', id: 'commerce.sweep' } })).rejects.toThrow();
        await expect(ask({ reason: '   ' })).rejects.toMatchObject({
          code: 'COMMERCE_REQUEST_INVALID',
        });
        await expect(ask({ expectedVersion: current.version - 1 })).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        });
        expect(await intents(s.payout.id)).toHaveLength(1);
      });

      test('two staff at once: one new request', async () => {
        for (const given of [refusedPayout, withheldPayout]) {
          const { s } = await given();
          const settled = await Promise.allSettled([
            startAgain(s.payout.id, STAFF),
            startAgain(s.payout.id, OTHER_STAFF),
          ]);
          expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
          expect(await intents(s.payout.id)).toHaveLength(2);
        }
      });

      test('a report about the replaced request after the press: a person is told and nothing is sent', async () => {
        const { s, first } = await refusedPayout();
        const next = followUpOf(await startAgain(s.payout.id));
        const report = await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          operationId: first.operationId,
        });
        // the old item was closed by the press, so the report is not merely kept with it
        expect(report.disposition).toBe('RECONCILIATION');
        const calls = fake.scripts.createPayout.callCount;
        expect(await app.payoutCalls.advance(next)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        expect(fake.scripts.createPayout.callCount).toBe(calls);
        // even once a person closed the conflict: the report itself still speaks against it
        await closeConflicts(s, STAFF);
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      test('a report about this payout that names none of its requests: refused', async () => {
        const { s } = await refusedPayout();
        await reportWithoutRequest(s);
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
      });

      const closeConflicts = async (s: Seeded, actor: string) => {
        for (const item of await itemsOf(s.payout.id)) {
          if (item.kind !== 'PROVIDER_ANSWER_CONFLICT' || item.status !== 'OPEN') continue;
          await inTx((tx) =>
            closeByHand(tx, {
              actor: person(actor),
              paymentId: s.payout.paymentId,
              reconciliationItemId: item.id,
              reason: 'checked',
              expectedVersion: 1,
            }),
          );
        }
        expect((await itemsOf(s.payout.id)).map((i) => `${i.kind}:${i.status}`)).not.toContain(
          'PROVIDER_ANSWER_CONFLICT:OPEN',
        );
      };

      test('a declined request, then a refused one: a report that the declined one made a payout refuses, also once its conflict is closed; one that says declined does not', async () => {
        const chain = async () => {
          const s = await held();
          const first = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(
            succeed({
              status: 'DECLINED',
              providerReference: null,
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
          await answered(followUpOf(await retry(s.payout.id)), REFUSED());
          return { s, first };
        };
        const report = (first: PayoutFollowUp, outcome: 'CONFIRMED' | 'DECLINED') =>
          deliver({
            subject: 'PAYOUT_RELEASE',
            outcome,
            providerReference: `po_${randomUUID().slice(0, 8)}`,
            operationId: first.operationId,
            ...(outcome === 'DECLINED' ? { amountMinor: null } : {}),
          });
        const made = await chain();
        await report(made.first, 'CONFIRMED');
        await refuses(made.s, precondition('EARLIER_ANSWER_IN_CONFLICT'));
        await closeConflicts(made.s, STAFF);
        await refuses(made.s, precondition('EARLIER_REQUEST_UNDECIDED'));

        const notMade = await chain();
        await report(notMade.first, 'DECLINED');
        await closeConflicts(notMade.s, STAFF);
        await paysOnce(notMade.s, followUpOf(await startAgain(notMade.s.payout.id)));
      });

      /** Made, reported failed and retried; then a report that it was paid stops the retry. */
      const paidAfterFailure = async (paidAt?: Date) => {
        const { s, reference } = await releasePending();
        const report = (outcome: 'CONFIRMED' | 'DECLINED', occurredAt?: Date) =>
          deliver({
            subject: 'PAYOUT_PAID',
            outcome,
            providerReference: reference,
            ...(outcome === 'DECLINED' ? { amountMinor: null } : {}),
            ...(occurredAt === undefined ? {} : { occurredAt }),
          });
        await report('DECLINED');
        const second = followUpOf(await retry(s.payout.id));
        expect(await report('CONFIRMED', paidAt)).toMatchObject({ disposition: 'RECONCILIATION' });
        expect(await app.payoutCalls.advance(second)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        await closeConflicts(s, STAFF);
        return { s, report };
      };

      test.each([
        ['at the same moment, received later', undefined],
        ['later', new Date(EVENT_TIME.getTime() + 1_000)],
      ] as const)(
        'a payout reported failed and then paid (%s): refused, also once its conflict is closed',
        async (_name, paidAt) => {
          const { s, report } = await paidAfterFailure(paidAt);
          await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
          // until the provider reports that this payout, too, came back
          await report('DECLINED', new Date(EVENT_TIME.getTime() + 2_000));
          await closeConflicts(s, STAFF);
          await startAgain(s.payout.id);
        },
      );

      test('a paid report that is older than the failure is the ordinary order, only delivered late', async () => {
        const { s } = await paidAfterFailure(new Date(EVENT_TIME.getTime() - 1_000));
        await paysOnce(s, followUpOf(await startAgain(s.payout.id)));
      });

      test.each([
        ['paid', ['PAYOUT_PAID:CONFIRMED'], false],
        ['only created', ['PAYOUT_RELEASE:CONFIRMED'], false],
        ['paid, then failed', ['PAYOUT_PAID:CONFIRMED', 'PAYOUT_PAID:DECLINED'], true],
      ] as const)(
        'made and failed, and another payout reported under the same request (%s): each is judged by its own reports',
        async (_name, news, allowed) => {
          const { s, operationId, reference } = await releasePending();
          const at = (seconds: number) => new Date(EVENT_TIME.getTime() + seconds * 1_000);
          const failed = (providerReference: string, seconds: number) =>
            deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'DECLINED',
              providerReference,
              operationId,
              amountMinor: null,
              occurredAt: at(seconds),
            });
          await failed(reference, 5);
          // the retry is asked before the news: afterwards the retry itself is refused (G-COM-002-19)
          await answered(followUpOf(await retry(s.payout.id, OTHER_STAFF)), REFUSED());
          const other = `po_${randomUUID().slice(0, 8)}`;
          for (const [i, report] of news.entries()) {
            const [subject, outcome] = report.split(':') as ['PAYOUT_PAID', 'CONFIRMED'];
            await deliver({
              subject,
              outcome,
              providerReference: other,
              operationId,
              occurredAt: at(10 + i),
            });
          }
          // newer than every report about the other one
          await failed(reference, 20);
          await closeConflicts(s, STAFF);
          if (allowed) await startAgain(s.payout.id, OTHER_STAFF);
          else await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'), OTHER_STAFF);
        },
      );

      test('the person who asked closed a conflict before the send: nothing is sent', async () => {
        const { s, first } = await refusedPayout();
        const next = followUpOf(await startAgain(s.payout.id));
        await conflictAbout(s, first.operationId, { closedBy: OTHER_STAFF });
        const calls = fake.scripts.createPayout.callCount;
        expect(await app.payoutCalls.advance(next)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        });
        expect(fake.scripts.createPayout.callCount).toBe(calls);
      });

      /** `before` runs once, at the first statement that matches, while the transaction is open. */
      const once = (statement: RegExp, before: () => Promise<unknown>) => {
        let ran = false;
        return racedDatabase(db(), statement, async () => {
          if (ran) return;
          ran = true;
          await before();
        });
      };

      test('news between the last check and the claim: the claim sends nothing', async () => {
        const { s, first } = await refusedPayout();
        const next = followUpOf(await startAgain(s.payout.id));
        const calls = fake.scripts.createPayout.callCount;
        // closed at once by somebody else, so only this rule's own check is left to stop the send
        const raced = composeFor(
          once(/^INSERT INTO (?!commerce\.)/, () => sentTwice(first.operationId)),
          world,
          fake.providers,
        );
        expect(await raced.payoutCalls.advance(next)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        });
        expect(fake.scripts.createPayout.callCount).toBe(calls);
        expect(await inTx((tx) => readPaymentCall(tx, next.operationId))).toBeUndefined();
      });

      test('the person who asked closed a conflict between the last check and the claim: the claim sends nothing', async () => {
        const { s, first } = await refusedPayout();
        const next = followUpOf(await startAgain(s.payout.id));
        const calls = fake.scripts.createPayout.callCount;
        const raced = composeFor(
          once(/^INSERT INTO (?!commerce\.)/, () =>
            conflictAbout(s, first.operationId, { closedBy: OTHER_STAFF }),
          ),
          world,
          fake.providers,
        );
        expect(await raced.payoutCalls.advance(next)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        });
        expect(fake.scripts.createPayout.callCount).toBe(calls);
        expect(await inTx((tx) => readPaymentCall(tx, next.operationId))).toBeUndefined();
      });

      const sendAgain = async (id: string, actor: string) => {
        const current = await payoutNow(id);
        return asShown(id, () =>
          inTx((tx) =>
            app.commands.repeatPayoutRelease(tx, {
              actor: person(actor),
              payoutId: id,
              expectedVersion: current.version,
              reason: 'the provider was busy',
            }),
          ),
        );
      };

      test('started again, then the provider is too busy: the new request may only be sent again under its own id, and one payout goes out', async () => {
        const { s, first } = await refusedPayout();
        // no button for a payout that is started again yet (G-OPSW-008-7)
        expect(await wayOut(s.payout.id)).toBeNull();
        const next = followUpOf(await startAgain(s.payout.id));
        await answered(next, NOT_TAKEN());
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
        const repeated = followUpOf(await sendAgain(s.payout.id, THIRD_STAFF));
        expect(repeated.operationId).toBe(next.operationId);
        // while that repeat waits, no new request either
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await app.payoutCalls.advance(repeated)).kind).toBe('APPLIED');
        expect(fake.sentOperationIds('createPayout')).toEqual([
          first.operationId,
          next.operationId,
          next.operationId,
        ]);
      });

      test('too busy, sent again under the same id, then refused: the first send may have arrived, so it is not started again', async () => {
        const s = await held();
        await answered(followUpOf(await release(s.payout.id)), NOT_TAKEN());
        const repeated = followUpOf(await sendAgain(s.payout.id, STAFF));
        fake.scripts.createPayout.script(REFUSED());
        await app.payoutCalls.advance(repeated);
        await refuses(s, precondition('EARLIER_REQUEST_UNDECIDED'), THIRD_STAFF);
      });

      const declinedWith = (reference: string) =>
        succeed({
          status: 'DECLINED',
          providerReference: reference,
          amount: usd(8_700n),
          occurredAt: PROVIDER_TIME,
        });

      /** A release sent once whose answer never comes: the process that waited for it is gone. */
      const neverAnswered = async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        const before = fake.scripts.createPayout.callCount;
        fake.scripts.createPayout.script(succeed(new Promise(() => undefined) as never));
        void app.payoutCalls.advance(first);
        await expect
          .poll(() => fake.scripts.createPayout.callCount, { timeout: 20_000 })
          .toBe(before + 1);
        await inTx((tx) => lapseTestPaymentCall(tx, first.operationId));
        return { s, first };
      };
      /** A release the provider was too busy for, sent again under its own id, and then refused. */
      const answeredTwice = async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        await answered(first, NOT_TAKEN());
        fake.scripts.createPayout.script(REFUSED());
        await app.payoutCalls.advance(followUpOf(await sendAgain(s.payout.id, STAFF)));
        return { s, first };
      };
      /** Reported failed, retried, and the retry ends without moving the payout: stuck. */
      const thenStuck = async (
        { s, first }: Awaited<ReturnType<typeof neverAnswered>>,
        end: (s: Seeded, followUp: PayoutFollowUp) => Promise<void>,
      ) => {
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          operationId: first.operationId,
          amountMinor: null,
        });
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        await inTx((tx) => closeOpenItems(tx, s, THIRD_STAFF));
        await end(s, followUpOf(await retry(s.payout.id, OTHER_STAFF)));
        return { s, first };
      };
      const refusedNext = (_s: Seeded, followUp: PayoutFollowUp) => answered(followUp, REFUSED());

      test.each([
        ['refused', refusedNext],
        ['withheld', withheld],
      ] as const)(
        'G-COM-005-19: sent once, never answered, reported failed, retried and then %s: not started again; when every attempt answered it is, once',
        async (_name, end) => {
          const unanswered = await thenStuck(await neverAnswered(), end);
          await refuses(unanswered.s, precondition('EARLIER_REQUEST_UNDECIDED'));
          const both = await thenStuck(await answeredTwice(), end);
          await paysOnce(both.s, followUpOf(await startAgain(both.s.payout.id)));
        },
      );

      test('sent once, never answered, reported failed, and the retry carries the payout: the first request is not shown as unpaid', async () => {
        const { s, first } = await thenStuck(await neverAnswered(), async (_s, followUp) => {
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          await app.payoutCalls.advance(followUp);
        });
        const outcomes = async () =>
          (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests.map((one) => [
            one.operation_id === first.operationId,
            one.outcome,
          ]);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        expect(await outcomes()).toEqual([
          [true, null],
          [false, null],
        ]);
      });

      test.each([
        ['sent once, never answered', neverAnswered, false],
        ['sent twice, one answer missing', answeredTwice, false],
        ['sent twice, both answered', answeredTwice, true],
      ] as const)(
        'G-COM-005-19: %s, reported failed, the retry refused, then every order of up to three reports: started again only when every attempt answered and all failed',
        async (name, make, everyAnswer) => {
          const payouts: Awaited<ReturnType<typeof neverAnswered>>[] = [];
          while (payouts.length < 10) {
            const one = await thenStuck(await make(), refusedNext);
            if (name === 'sent twice, one answer missing') {
              await inTx((tx) => dropFirstTestAnswer(tx, one.first.operationId));
              expect(await inTx((tx) => keptCallAnswers(tx, one.first.operationId))).toHaveLength(
                1,
              );
            }
            payouts.push(one);
          }
          const before = fake.scripts.createPayout.callCount;
          let allowed = 0;
          // the stuck request's own item cannot be closed by hand (PAYOUT_STUCK)
          const asked = await Promise.all(
            payouts.map(async ({ s, first }) => ({
              s,
              operationId: first.operationId,
              own: (await itemsOf(s.payout.id)).flatMap(({ id, status }) =>
                status === 'OPEN' ? [id] : [],
              ),
            })),
          );
          const seen = await inEveryOrder(asked, async (tx, { s, own }) => {
            await closeOpenItems(tx, s, THIRD_STAFF, own);
            const payout = await payoutRepository.loadPayout(tx, s.payout.id);
            const said = await saidBy(
              app.commands.startPayoutAgain(tx, {
                actor: person(OTHER_STAFF),
                payoutId: s.payout.id,
                expectedVersion: payout?.version ?? 0,
                reason: 'account number fixed',
              }),
            );
            return { state: payout?.state, said };
          });
          for (const { row, judged } of seen) {
            if (judged.said === 'ALLOWED') allowed += 1;
            expect({ row: row.name, ...judged }).toEqual({
              row: row.name,
              state: 'RELEASE_PENDING',
              said:
                !everyAnswer || !row.failedForGood
                  ? 'EARLIER_REQUEST_UNDECIDED'
                  : row.unplaced
                    ? 'PAYOUT_REPORT_UNMATCHED'
                    : 'ALLOWED',
            });
          }
          if (everyAnswer) expect(allowed).toBeGreaterThan(0);
          else expect(allowed).toBe(0);
          expect(fake.scripts.createPayout.callCount).toBe(before);
        },
        600_000,
      );

      test('one chain, both rules: a declined request that never answered for itself, and a report that names only its payout', async () => {
        const declinedThenRefused = async () => {
          const s = await held();
          const first = followUpOf(await release(s.payout.id));
          const reference = `po_${randomUUID().slice(0, 8)}`;
          fake.scripts.createPayout.script(declinedWith(reference));
          expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
          await answered(followUpOf(await retry(s.payout.id, OTHER_STAFF)), REFUSED());
          const paid = () =>
            deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'CONFIRMED',
              providerReference: reference,
            });
          return { s, first, paid };
        };
        const tooBusy = async (s: Seeded) => {
          await answered(followUpOf(await startAgain(s.payout.id)), NOT_TAKEN());
        };

        // start again: the older request is asked, not only the last one
        const unproven = await declinedThenRefused();
        await settledByReport(unproven.first.operationId);
        await refuses(unproven.s, precondition('EARLIER_REQUEST_UNDECIDED'));
        // nor once no answer can come any more: only the ordinary retry takes the report for it
        await inTx((tx) => lapseTestPaymentCall(tx, unproven.first.operationId));
        await refuses(unproven.s, precondition('EARLIER_REQUEST_UNDECIDED'));
        const reported = await declinedThenRefused();
        await reported.paid();
        await closeConflicts(reported.s, STAFF);
        await refuses(reported.s, precondition('EARLIER_REQUEST_UNDECIDED'));

        // send again, at the button: the same two
        const busy = await declinedThenRefused();
        await tooBusy(busy.s);
        await settledByReport(busy.first.operationId);
        for (const lapsed of [false, true]) {
          if (lapsed) await inTx((tx) => lapseTestPaymentCall(tx, busy.first.operationId));
          expect((await appRejection(sendAgain(busy.s.payout.id, THIRD_STAFF))).details).toEqual({
            precondition: 'EARLIER_REQUEST_UNDECIDED',
          });
        }
        const busyReported = await declinedThenRefused();
        await tooBusy(busyReported.s);
        await busyReported.paid();
        await closeConflicts(busyReported.s, STAFF);
        expect(
          (await appRejection(sendAgain(busyReported.s.payout.id, THIRD_STAFF))).details,
        ).toEqual({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
      });

      test.each([
        ['the older request turns out not to have answered for itself', false],
        ['a report names only the payout of the older request', true],
      ] as const)(
        'started again, too busy, sent again, and before the claim %s: nothing is sent',
        async (_name, byReport) => {
          for (const where of ['before the send', 'in the claim']) {
            const s = await held();
            const first = followUpOf(await release(s.payout.id));
            const reference = `po_${randomUUID().slice(0, 8)}`;
            fake.scripts.createPayout.script(declinedWith(reference));
            await app.payoutCalls.advance(first);
            await answered(followUpOf(await retry(s.payout.id, OTHER_STAFF)), REFUSED());
            await answered(followUpOf(await startAgain(s.payout.id)), NOT_TAKEN());
            const repeated = followUpOf(await sendAgain(s.payout.id, THIRD_STAFF));
            const news = async () => {
              if (!byReport) return settledByReport(first.operationId);
              await deliver({
                subject: 'PAYOUT_PAID',
                outcome: 'CONFIRMED',
                providerReference: reference,
              });
            };
            const calls = fake.scripts.createPayout.callCount;
            let sender = app;
            if (where === 'before the send') await news();
            else
              sender = composeFor(once(/^INSERT INTO (?!commerce\.)/, news), world, fake.providers);
            expect(await sender.payoutCalls.advance(repeated), where).toMatchObject({
              kind: 'RECONCILIATION',
              resolved: true,
            });
            expect(fake.scripts.createPayout.callCount, where).toBe(calls);
          }
        },
      );

      test('a request that was replaced is never sent again under its old id', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        await answered(first, REFUSED());
        await startAgain(s.payout.id);
        expect((await appRejection(sendAgain(s.payout.id, THIRD_STAFF))).details).toMatchObject({
          precondition: 'REPEAT_NOT_APPLICABLE',
        });
        expect(await app.payoutCalls.advance(first)).toMatchObject({ kind: 'RESOLVED' });
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      const LOCKS_REQUEST = /payout_release_intents[\s\S]*FOR UPDATE/;

      test('the old request is just being claimed when Fixora withholds it and staff start again: the old send is stopped, one payout goes out', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        let next: PayoutFollowUp | undefined;
        // the claim has written its call record, not committed it, and waits for the request's lock
        const claiming = composeFor(
          once(LOCKS_REQUEST, async () => {
            await withheld(s, first);
            next = followUpOf(await startAgain(s.payout.id));
          }),
          world,
          fake.providers,
        );
        expect(await claiming.payoutCalls.advance(first)).toEqual({
          kind: 'RESOLVED',
          resolution: 'RECONCILIATION',
        });
        expect(fake.scripts.createPayout.callCount).toBe(0);
        if (next === undefined) throw new Error('the payout was not started again');
        await paysOnce(s, next);
        expect(await inTx((tx) => readPaymentCall(tx, first.operationId))).toBeUndefined();
      });

      test('the old request is claimed first: starting again waits for the claim and is refused, one payout goes out', async () => {
        const s = await held();
        const first = followUpOf(await release(s.payout.id));
        let locked = false;
        let asked: Promise<unknown> = Promise.resolve();
        const holdsLock = racedDatabase(db(), LOCKS_REQUEST, () => {
          locked = true;
          return Promise.resolve();
        });
        let ran = false;
        const claiming = composeFor(
          // the next statement after the claim took the request's lock
          racedDatabase(holdsLock, /^/, async () => {
            if (!locked || ran) return;
            ran = true;
            asked = startAgain(s.payout.id).then(
              () => 'started',
              (error: unknown) => error,
            );
            await vi.waitFor(
              async () => {
                const waiting = await rows<{ n: number }>(
                  `SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'
                      AND query LIKE '%payout_release_intents%FOR UPDATE%'`,
                );
                expect(waiting[0]?.n).toBeGreaterThanOrEqual(1);
              },
              { timeout: 10_000 },
            );
          }),
          world,
          fake.providers,
        );
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        expect((await claiming.payoutCalls.advance(first)).kind).toBe('APPLIED');
        expect(ran).toBe(true);
        expect(await asked).toMatchObject(precondition('EARLIER_REQUEST_UNDECIDED'));
        expect(fake.scripts.createPayout.callCount).toBe(1);
        expect(await intents(s.payout.id)).toHaveLength(1);
      });
    });

    describe('Part 14: a write conflict that lasts (APPLY_CONFLICT)', () => {
      const raced = (before: () => Promise<unknown>) =>
        composeFor(racedDatabase(db(), 'UPDATE commerce.payouts', before), world, fake.providers)
          .payoutCalls;
      const bump = (payoutId: string) =>
        inTx((tx) =>
          tx.query(
            'UPDATE commerce.payouts SET version = version + 1, updated_at = now() WHERE id = $1',
            [payoutId],
          ),
        );

      test('the payout changes under the answer twice: one item, the request open, the answer kept and applied later', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        let tries = 0;
        const outcome = await raced(() => {
          tries += 1;
          return bump(s.payout.id);
        }).advance(followUp);
        expect(tries).toBe(2);
        expect(outcome).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'APPLY_CONFLICT',
          resolved: false,
        });
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        expect(await itemsOf(s.payout.id)).toEqual([
          expect.objectContaining({ kind: 'APPLY_CONFLICT', status: 'OPEN' }),
        ]);
        expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
        // the provider's answer was not dropped: the next run applies it from the record
        expect((await app.payoutCalls.advance(followUp, { noResend: true })).kind).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test('one conflict only: the rule is run again and the answer applied, with no item', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
        let tries = 0;
        const outcome = await raced(async () => {
          tries += 1;
          if (tries === 1) await bump(s.payout.id);
        }).advance(followUp);
        expect(tries).toBe(2);
        expect(outcome.kind).toBe('APPLIED');
        expect(await itemsOf(s.payout.id)).toEqual([]);
      });
    });

    test('G-COM-002-10: a paid report before the created one is applied as released, then paid; the later created report changes nothing', async () => {
      const { s, operationId, reference } = await releasePending();
      expect(
        await deliver({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: reference,
        }),
      ).toEqual({ disposition: 'APPLIED', reconciliationItemId: null });
      expect(await payoutNow(s.payout.id)).toMatchObject({
        state: 'PAID',
        providerPayoutReference: reference,
      });
      expect(movesOf()).toEqual([
        ['confirmPayoutRelease', 'RELEASED', WEBHOOK_ACTOR],
        ['confirmPayoutPaid', 'PAID', WEBHOOK_ACTOR],
      ]);
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
      expect(
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
        }),
      ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
      expect(await itemsOf(s.payout.id)).toEqual([]);
    });

    test('G-COM-002-10: a paid report of another amount before the created one moves nothing and reaches a person', async () => {
      const { s, operationId, reference } = await releasePending();
      const paid = await deliver({
        subject: 'PAYOUT_PAID',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amountMinor: 8_699n,
      });
      expect(paid.disposition).toBe('RECONCILIATION');
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect((await intents(s.payout.id))[0]).toMatchObject({
        resolution: 'RECONCILIATION',
        reconciliationItemId: paid.reconciliationItemId,
      });
      expect(
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
        }),
      ).toEqual({ disposition: 'KEPT', reconciliationItemId: paid.reconciliationItemId });
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
        'PROVIDER_FACT_REFUSED',
      ]);
      expect(movesOf()).toEqual([]);
    });

    test('a created report with another amount is refused by the rule: one item, the intent handed over', async () => {
      const { s, operationId, reference } = await releasePending();
      const created = await deliver({
        subject: 'PAYOUT_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amountMinor: 9_999n,
        operationId,
      });
      expect(created.disposition).toBe('RECONCILIATION');
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'RECONCILIATION' });
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
        'PROVIDER_FACT_REFUSED',
      ]);
      expect(movesOf()).toEqual([]);
    });

    test('FIX-COM-005 Part 2: one delivery redelivered is a duplicate; two reports of one release at once apply it once', async () => {
      const { s, operationId, reference } = await releasePending();
      const report = (eventId: string) =>
        verifiedPaymentWebhook(
          eventId,
          paymentWebhookData({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference: reference,
            amount: usd(8_700n),
            operationId,
            occurredAt: EVENT_TIME,
          }),
        );
      const receive = async (eventId: string) => {
        const verified = await report(eventId);
        return inTx(async (tx) => {
          await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
          const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
          return app.providerWebhooks.record(tx, delivery);
        });
      };

      // two different events reporting the same release, received together
      const settled = await Promise.allSettled([
        receive(`evt_${randomUUID()}`),
        receive(`evt_${randomUUID()}`),
      ]);
      expect(settled.some((one) => one.status === 'fulfilled')).toBe(true);
      expect(await payoutNow(s.payout.id)).toMatchObject({
        state: 'RELEASED',
        providerPayoutReference: reference,
      });
      expect(movesOf()).toEqual([['confirmPayoutRelease', 'RELEASED', WEBHOOK_ACTOR]]);
      expect(await itemsOf(s.payout.id)).toEqual([]);

      // the same event delivered again is recorded once
      const eventId = `evt_${randomUUID()}`;
      expect(await receive(eventId)).toMatchObject({
        kind: 'RECORDED',
        disposition: 'ALREADY_APPLIED',
      });
      expect(await receive(eventId)).toEqual({ kind: 'DUPLICATE' });
      expect(movesOf()).toHaveLength(1);
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
    });

    describe('G-COM-002-10 (ADR-0019 PC-5, amendment 2026-12-24): a person asks about a payout never reported on', () => {
      const PAST_MARGIN = 11 * 60_000;
      const DAY = 24 * 60 * 60_000;
      const sweepAt = (offsetMs: number) =>
        app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + offsetMs), batch: 1000 });
      const reconcile = async (
        payoutId: string,
        operationId: string,
        action: 'READ' | 'CONFIRM',
        actor = STAFF,
        /** The read a confirmation names: the one staff see now, unless the test says another. */
        readId?: string | null,
      ): Promise<PayoutCommandResult> => {
        const current = await payoutNow(payoutId);
        const named =
          readId === undefined && action === 'CONFIRM' ? (await readShown(payoutId))?.id : readId;
        const before = await app.queries.getPayoutAsStaff(payoutId);
        const last = before.release_requests.at(-1);
        // FIX-OPSW-008 P-2: a stuck payout, whose view says what this command will accept
        const stuck =
          before.state === 'RELEASE_PENDING' &&
          last?.operation_id === operationId &&
          last.resolution === 'RECONCILIATION';
        if (!stuck) expect(['ASK_PROVIDER', 'CONFIRM_FOUND']).not.toContain(before.stuck_step);
        try {
          const done = await inTx((tx) =>
            app.commands.reconcilePayout(tx, {
              actor: person(actor),
              payoutId,
              operationId,
              action,
              reason: 'nobody reported on it',
              expectedVersion: current.version,
              ...(typeof named === 'string' ? { providerReadId: named } : {}),
            }),
          );
          if (stuck && action === 'CONFIRM') expect(before.stuck_step).toBe('CONFIRM_FOUND');
          if (stuck && action === 'READ') {
            expect(['ASK_PROVIDER', 'CONFIRM_FOUND']).toContain(before.stuck_step);
          }
          return done;
        } catch (error) {
          const why = reasonOf(error);
          if (stuck && (why === 'NOTHING_TO_CONFIRM' || why === 'REPORT_SINCE_READ')) {
            // or two people are to ask for the whole list (G-COM-005-19)
            const now = await app.queries.getPayoutAsStaff(payoutId);
            const step = now.stuck_step ?? now.release_requests.at(-1)?.outcome_step;
            expect(step).toBe('ASK_PROVIDER');
          }
          if (stuck && why === 'RESOLVED') {
            expect(['ASK_PROVIDER', 'CONFIRM_FOUND']).not.toContain(await stuckStep(payoutId));
          }
          throw error;
        }
      };
      type Shown = 'SUCCEEDED' | 'DECLINED' | 'PENDING';
      const shows = (
        status: Shown,
        reference: string,
        amount: ReturnType<typeof usd> | null = usd(8_700n),
      ) =>
        succeed({
          found: true,
          subject: 'PAYOUT_RELEASE',
          status,
          providerReference: reference,
          amount,
          occurredAt: PROVIDER_TIME,
        });
      /** A person's READ and its after-commit step, the provider's record as scripted. */
      async function ask(payoutId: string, operationId: string, answer: ReturnType<typeof shows>) {
        const read = await reconcile(payoutId, operationId, 'READ');
        fake.scripts.getPayoutStatus.script(answer);
        return app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      }
      const refusedBecause = async (payoutId: string, operationId: string, reason: string) => {
        expect(await appRejection(reconcile(payoutId, operationId, 'CONFIRM'))).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          details: { reason },
        });
      };
      /** (a) the release request still open and handed to a person by the sweep. */
      async function handedOver() {
        const pending = await releasePending();
        await sweepAt(PAST_MARGIN);
        expect((await itemsOf(pending.s.payout.id)).map((i) => i.kind)).toEqual([
          'PROVIDER_OUTCOME_UNKNOWN',
        ]);
        return pending;
      }
      /** (b) the payout RELEASED by its created report, and no paid or failed report since. */
      async function releasedSilent() {
        const pending = await releasePending();
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: pending.reference,
          operationId: pending.operationId,
        });
        expect((await payoutNow(pending.s.payout.id)).state).toBe('RELEASED');
        world.recorded.length = 0;
        return pending;
      }
      const report = (
        reference: string,
        outcome: 'CONFIRMED' | 'DECLINED',
        amountMinor?: bigint | null,
      ) =>
        deliver({
          subject: 'PAYOUT_PAID',
          outcome,
          providerReference: reference,
          ...(amountMinor === undefined ? {} : { amountMinor }),
        });
      const readShown = async (payoutId: string) =>
        (await app.queries.getPayoutAsStaff(payoutId)).release_requests.at(-1)?.provider_read;

      /** The same application, with each payout read answered when the test says so. */
      function gatedPayoutReads() {
        const waiting: ((value: unknown) => void)[] = [];
        const gated = composeFor(
          db(),
          world,
          registerPaymentProviders({
            gateway: fake.gateway,
            payouts: {
              ...fake.payouts,
              getPayoutStatus: () =>
                new Promise((resolve) => {
                  waiting.push(resolve as (value: unknown) => void);
                }),
            },
          }),
        );
        return {
          app: gated,
          asked: (count: number) =>
            vi.waitFor(() => {
              expect(waiting).toHaveLength(count);
            }),
          answer: (index: number, value: ReturnType<typeof shows>) => {
            if (value.kind !== 'succeed') throw new Error('a gated read answers a value');
            waiting[index]?.(value.value);
          },
        };
      }

      test('(a) before the created report: the read finds it paid, a person confirms: RELEASED, then PAID; later reports change nothing', async () => {
        const { s, operationId, reference } = await handedOver();
        expect(await readShown(s.payout.id)).toBeNull();
        expect(await ask(s.payout.id, operationId, shows('SUCCEEDED', reference))).toMatchObject({
          kind: 'RECONCILIATION',
          resolved: false,
        });
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        expect(await readShown(s.payout.id)).toMatchObject({ found: 'PAID' });
        expect(movesOf()).toEqual([]);

        const confirmed = await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
        expect(confirmed).toMatchObject({ outcome: 'changed', data: { result: 'APPLIED' } });
        expect(await payoutNow(s.payout.id)).toMatchObject({
          state: 'PAID',
          providerPayoutReference: reference,
        });
        expect(movesOf()).toEqual([
          ['confirmPayoutRelease', 'RELEASED', OTHER_STAFF],
          ['confirmPayoutPaid', 'PAID', OTHER_STAFF],
        ]);
        expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
        expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
        const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
          (row) => row.resource_id === s.payout.id && row.action === 'payout.reconcile.confirm',
        );
        expect(audited).toHaveLength(1);
        // the durable record of who confirmed (FIX-COM-005, hand-off from FIX-COM-006): not the reader
        expect(audited[0]?.after_summary).toMatchObject({
          state: 'PAID',
          provider_read: 'PAID',
          confirmed_by_user_id: OTHER_STAFF,
        });

        // the read is kept apart: the late reports need no person
        expect(
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference: reference,
            operationId,
          }),
        ).toEqual({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
        expect(await report(reference, 'CONFIRMED')).toEqual({
          disposition: 'ALREADY_APPLIED',
          reconciliationItemId: null,
        });
        expect(await itemsOf(s.payout.id)).toHaveLength(1);
        expect(fake.scripts.createPayout.callCount).toBe(1);
        await refusedBecause(s.payout.id, operationId, 'RESOLVED');
      });

      test('(a) the read finds it failed: FAILED once confirmed, a late failed report changes nothing, and staff can retry', async () => {
        const { s, operationId, reference } = await handedOver();
        await ask(s.payout.id, operationId, shows('DECLINED', reference));
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        await reconcile(s.payout.id, operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        expect(await report(reference, 'DECLINED')).toEqual({
          disposition: 'ALREADY_APPLIED',
          reconciliationItemId: null,
        });
        const again = followUpOf(await retry(s.payout.id));
        // the replaced attempt can no longer be asked about
        await expect(reconcile(s.payout.id, operationId, 'READ')).rejects.toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        });
        expect(again.operationId).not.toBe(operationId);
      });

      test.each([
        ['SUCCEEDED', 'PAID', 'confirmPayoutPaid'],
        ['DECLINED', 'FAILED', 'failReleasedPayout'],
      ] as const)(
        '(b) released and never reported again: a read of %s, confirmed, moves it to %s',
        async (status, state, move) => {
          const { s, operationId, reference } = await releasedSilent();
          await ask(s.payout.id, operationId, shows(status, reference));
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          expect((await itemsOf(s.payout.id)).map((i) => [i.kind, i.status])).toEqual([
            ['CONFIRMATION_REQUIRED', 'OPEN'],
          ]);
          // asked again before it is confirmed: the same item
          await ask(s.payout.id, operationId, shows(status, reference));
          await reconcile(s.payout.id, operationId, 'CONFIRM');
          expect((await payoutNow(s.payout.id)).state).toBe(state);
          expect(movesOf()).toEqual([[move, state, STAFF]]);
          // whoever confirmed it, and did not ask for it, confirms no alert about this money either (AL-3)
          expect(await inTx((tx) => itemSettlementRepository.actorsOf(tx, operationId))).toContain(
            STAFF,
          );
          expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
          expect(await report(reference, state === 'PAID' ? 'CONFIRMED' : 'DECLINED')).toEqual({
            disposition: 'ALREADY_APPLIED',
            reconciliationItemId: null,
          });
        },
      );

      test('G-COM-005-39: found failed, and then found paid by the version before the counter during a deploy: nobody confirms the first, and nothing is sent again', async () => {
        const { s, operationId, reference } = await handedOver();
        await ask(s.payout.id, operationId, shows('DECLINED', reference));
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        await inTx((tx) => keptByOldVersion(tx, { operationId }));
        await refusedBecause(s.payout.id, operationId, 'NOTHING_TO_CONFIRM');
        await expect(retry(s.payout.id)).rejects.toBeDefined();
        expect(fake.scripts.createPayout.callCount).toBe(1);
        // the next question settles it
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        await reconcile(s.payout.id, operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      });

      test('an answer that does not count changes nothing, and replaces the one before it', async () => {
        const { s, operationId, reference } = await handedOver();
        for (const [name, answer] of [
          ['still pending', shows('PENDING', reference)],
          ['not found', succeed({ found: false })],
          ['a failed read', scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus')],
          ['an unclear read', scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'getPayoutStatus')],
          ['paid, another amount', shows('SUCCEEDED', reference, usd(8_699n))],
          ['failed, another amount', shows('DECLINED', reference, usd(8_699n))],
          ['failed, no amount', shows('DECLINED', reference, null)],
          ['another reference', shows('SUCCEEDED', `${reference}x`)],
        ] as const) {
          await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
          expect(await readShown(s.payout.id), name).toMatchObject({ found: 'PAID' });
          await ask(s.payout.id, operationId, answer as never);
          expect(await readShown(s.payout.id), name).toMatchObject({ found: 'NOTHING' });
          await refusedBecause(s.payout.id, operationId, 'NOTHING_TO_CONFIRM');
        }
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        expect(await itemsOf(s.payout.id)).toHaveLength(1);
        expect(movesOf()).toEqual([]);
        // the report is still the ordinary flow
        await deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
        });
        expect((await report(reference, 'CONFIRMED')).disposition).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      });

      test('a report that agrees with an unconfirmed read is applied without a person, and nothing is left to confirm', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        expect((await report(reference, 'CONFIRMED')).disposition).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        await refusedBecause(s.payout.id, operationId, 'RESOLVED');
      });

      test.each([
        ['handed over', 'DECLINED', 'FAILED'],
        ['handed over', 'SUCCEEDED', 'PAID'],
        ['released', 'DECLINED', 'FAILED'],
        ['released', 'SUCCEEDED', 'PAID'],
      ] as const)(
        'a report that disagrees with an unconfirmed read moves nothing and blocks its confirmation; a newer read needs two people (%s, then %s)',
        async (stage, newer, state) => {
          const { s, operationId, reference } =
            stage === 'released' ? await releasedSilent() : await handedOver();
          const before = await payoutNow(s.payout.id);
          await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
          const failed = await report(reference, 'DECLINED');
          expect(failed.disposition).toBe('RECONCILIATION');
          expect((await payoutNow(s.payout.id)).state).toBe(before.state);
          const conflict = (await itemsOf(s.payout.id)).find(
            (i) => i.id === failed.reconciliationItemId,
          );
          expect(conflict).toMatchObject({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' });
          await refusedBecause(s.payout.id, operationId, 'REPORT_DISAGREES');
          // one person's read cannot settle it any more: the next one needs a second person (G-COM-005-19)
          await ask(s.payout.id, operationId, shows(newer, reference));
          expect(
            (await appRejection(reconcile(s.payout.id, operationId, 'CONFIRM'))).details,
          ).toMatchObject({ reason: 'SECOND_PERSON_NEEDED' });
          expect(movesOf()).toEqual([]);
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect((await payoutNow(s.payout.id)).state).toBe(state);
        },
      );

      describe('G-COM-005-39: a look that the version before the counter kept during a deploy', () => {
        const byOldVersion = async (id: string, operationId: string, shown: unknown) => {
          await ask(id, operationId, shown as Parameters<typeof ask>[2]);
          await inTx((tx) => keptByOldVersion(tx, { operationId }));
        };
        test.each([
          ['released', 'paid', 'SUCCEEDED', 'DECLINED'],
          ['released', 'failed', 'DECLINED', 'CONFIRMED'],
          ['handed over', 'paid', 'SUCCEEDED', 'DECLINED'],
          ['handed over', 'failed', 'DECLINED', 'CONFIRMED'],
        ] as const)(
          'a report that disagrees with it moves nothing, and nobody confirms the look itself (%s, it showed %s)',
          async (stage, _shown, showed, reported) => {
            const { s, operationId, reference } =
              stage === 'released' ? await releasedSilent() : await handedOver();
            const before = await payoutNow(s.payout.id);
            await byOldVersion(s.payout.id, operationId, shows(showed, reference));
            await refusedBecause(s.payout.id, operationId, 'NOTHING_TO_CONFIRM');
            expect((await report(reference, reported)).disposition).toBe('RECONCILIATION');
            expect((await payoutNow(s.payout.id)).state).toBe(before.state);
            expect(movesOf()).toEqual([]);
          },
        );

        test.each([
          ['paid', 'SUCCEEDED', 'DECLINED'],
          ['failed', 'DECLINED', 'CONFIRMED'],
        ] as const)(
          'it does not hide that an earlier look showed the payout %s',
          async (_shown, showed, reported) => {
            const { s, operationId, reference } = await releasedSilent();
            await ask(s.payout.id, operationId, shows(showed, reference));
            await byOldVersion(s.payout.id, operationId, shows('PENDING', reference));
            expect((await report(reference, reported)).disposition).toBe('RECONCILIATION');
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          },
        );

        test.each([
          ['the look itself was contradicted', 'released', false, 'DECLINED', 'FAILED'],
          ['the look itself was contradicted', 'handed over', false, 'SUCCEEDED', 'PAID'],
          ['an earlier look was contradicted', 'handed over', true, 'DECLINED', 'FAILED'],
          ['an earlier look was contradicted', 'released', true, 'SUCCEEDED', 'PAID'],
        ] as const)(
          '%s: the first fresh look already takes two people, also when it agrees with the report (%s)',
          async (_name, stage, earlier, fresh, state) => {
            const { s, operationId, reference } =
              stage === 'released' ? await releasedSilent() : await handedOver();
            if (earlier) await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
            const old = earlier ? 'PENDING' : 'SUCCEEDED';
            await byOldVersion(s.payout.id, operationId, shows(old, reference));
            expect((await report(reference, 'DECLINED')).disposition).toBe('RECONCILIATION');
            await ask(s.payout.id, operationId, shows(fresh, reference));
            await refusedBecause(s.payout.id, operationId, 'SECOND_PERSON_NEEDED');
            expect(movesOf()).toEqual([]);
            await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
            expect((await payoutNow(s.payout.id)).state).toBe(state);
          },
        );

        test('a newer look whose start is known takes it back', async () => {
          const { s, operationId, reference } = await releasedSilent();
          await byOldVersion(s.payout.id, operationId, shows('SUCCEEDED', reference));
          await ask(s.payout.id, operationId, shows('PENDING', reference));
          expect((await report(reference, 'DECLINED')).disposition).toBe('APPLIED');
        });
      });

      test('a paid report of another amount blocks the confirmation of a paid read', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        expect((await report(reference, 'CONFIRMED', 8_699n)).disposition).toBe('RECONCILIATION');
        await refusedBecause(s.payout.id, operationId, 'REPORT_DISAGREES');
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('a report and an older read finishing after a newer one: the report stands, and the newest read is the one kept', async () => {
        // the report arrives while the provider is being read
        const first = await releasedSilent();
        const gated = gatedPayoutReads();
        const slow = await reconcile(first.s.payout.id, first.operationId, 'READ');
        const reading = gated.app.payoutCalls.advance(followUpOf(slow), { resolverUserId: STAFF });
        await gated.asked(1);
        expect((await report(first.reference, 'DECLINED')).disposition).toBe('APPLIED');
        gated.answer(0, shows('SUCCEEDED', first.reference));
        await reading;
        expect((await payoutNow(first.s.payout.id)).state).toBe('FAILED');
        await expect(
          reconcile(first.s.payout.id, first.operationId, 'CONFIRM'),
        ).rejects.toMatchObject({ code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE' });

        // two reads: the older one answers last
        const second = await releasedSilent();
        const older = await reconcile(second.s.payout.id, second.operationId, 'READ');
        const newer = await reconcile(second.s.payout.id, second.operationId, 'READ');
        const one = gated.app.payoutCalls.advance(followUpOf(older), { resolverUserId: STAFF });
        await gated.asked(2);
        const two = gated.app.payoutCalls.advance(followUpOf(newer), { resolverUserId: STAFF });
        await gated.asked(3);
        gated.answer(2, shows('DECLINED', second.reference));
        await two;
        gated.answer(1, shows('PENDING', second.reference));
        await one;
        expect(await readShown(second.s.payout.id)).toMatchObject({ found: 'FAILED' });
      });

      test('who may ask, and when: never the payer or the payee company, only a call handed over or released, and nothing is sent', async () => {
        const waiting = await releasePending();
        // not yet with a person: the call is only looked up in Fixora's own record
        const early = await reconcile(waiting.s.payout.id, waiting.operationId, 'READ');
        expect(await app.payoutCalls.advance(followUpOf(early), { resolverUserId: STAFF })).toEqual(
          { kind: 'WAITING', reason: 'PENDING' },
        );
        await refusedBecause(waiting.s.payout.id, waiting.operationId, 'NOTHING_TO_CONFIRM');
        expect(fake.scripts.getPayoutStatus.callCount).toBe(0);

        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        expect(fake.sentInputs('getPayoutStatus').at(-1)).toEqual({ providerReference: reference });
        const member = randomUUID();
        world.memberships.set(member, [s.payeeOrganizationId]);
        const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
        for (const actor of [member, payment?.payerUserId ?? '']) {
          for (const action of ['READ', 'CONFIRM'] as const) {
            await expect(reconcile(s.payout.id, operationId, action, actor)).rejects.toMatchObject({
              code: 'COMMERCE_ACTOR_NOT_PERMITTED',
            });
          }
        }
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        expect(fake.scripts.createPayout.callCount).toBe(2);
      });

      test('two staff confirming at once, or a confirmation racing the report: applied once', async () => {
        for (const other of ['CONFIRM', 'REPORT'] as const) {
          const { s, operationId, reference } = await handedOver();
          await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
          await Promise.allSettled([
            reconcile(s.payout.id, operationId, 'CONFIRM'),
            other === 'CONFIRM'
              ? reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF)
              : report(reference, 'CONFIRMED'),
          ]);
          expect((await payoutNow(s.payout.id)).state).toBe('PAID');
          expect(movesOf().map(([move]) => move)).toEqual([
            'confirmPayoutRelease',
            'confirmPayoutPaid',
          ]);
        }
      });

      test('the sweep hands a released payout nobody reported on to a person, once, and sends or reads nothing', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await sweepAt(6 * DAY);
        expect(await itemsOf(s.payout.id)).toEqual([]);
        await sweepAt(8 * DAY);
        await sweepAt(9 * DAY);
        expect((await itemsOf(s.payout.id)).map((i) => [i.kind, i.status])).toEqual([
          ['PROVIDER_OUTCOME_UNKNOWN', 'OPEN'],
        ]);
        expect(fake.scripts.getPayoutStatus.callCount).toBe(0);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        await reconcile(s.payout.id, operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
        await sweepAt(30 * DAY);
        expect(await itemsOf(s.payout.id)).toHaveLength(1);
      });

      test('a person who closed the item of a released payout is not told again', async () => {
        const { s } = await releasedSilent();
        await sweepAt(8 * DAY);
        const [item] = await itemsOf(s.payout.id);
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: s.payout.paymentId,
            reconciliationItemId: item?.id,
            reason: 'followed up with the provider',
            expectedVersion: 1,
          }),
        );
        await sweepAt(30 * DAY);
        expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
      });

      test('a payout that changed while the confirmation waited is not confirmed on the old version', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        let confirming: Promise<unknown> | undefined;
        await inTx(async (tx) => {
          await tx.query(
            'SELECT 1 FROM commerce.payout_release_intents WHERE operation_id = $1 FOR UPDATE',
            [operationId],
          );
          confirming = reconcile(s.payout.id, operationId, 'CONFIRM').catch(
            (error: unknown) => error,
          );
          // the confirmation has read the payout and waits for the release's lock
          await vi.waitFor(async () => {
            const waiting = await rows(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%payout_release_intents%'",
            );
            expect(waiting).toHaveLength(1);
          }, WAITS);
          await tx.query('UPDATE commerce.payouts SET version = version + 1 WHERE id = $1', [
            s.payout.id,
          ]);
        });
        expect(await confirming).toMatchObject({ code: 'VERSION_CONFLICT' });
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('review H1: a paid report that arrives after a failure nobody applied moves nothing, from an open release and from RELEASED', async () => {
        for (const start of [handedOver, releasedSilent]) {
          const { s, operationId, reference } = await start();
          const before = (await payoutNow(s.payout.id)).state;
          await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
          expect((await report(reference, 'DECLINED')).disposition).toBe('RECONCILIATION');
          // the older paid report, delayed: it agrees with the read, and the failure is newer news
          const paid = await report(reference, 'CONFIRMED');
          expect(paid.disposition).toBe('RECONCILIATION');
          expect(
            (await itemsOf(s.payout.id)).find((i) => i.id === paid.reconciliationItemId),
          ).toEqual(expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }));
          expect((await payoutNow(s.payout.id)).state).toBe(before);
          expect(movesOf()).toEqual([]);
        }
      });

      test('review H1: a failure after a paid report is the ordinary order: the paid report was applied', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        expect((await report(reference, 'CONFIRMED')).disposition).toBe('APPLIED');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        expect((await report(reference, 'DECLINED')).disposition).toBe('RECONCILIATION');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
      });

      /** Review M1: RELEASED payouts whose call's row is no longer `PENDING`. */
      const settledCalls = {
        'the created report came before the answer was saved': async () => {
          const s = await held();
          const { operationId } = followUpOf(await release(s.payout.id));
          const reference = `po_${randomUUID().slice(0, 8)}`;
          let answer: (value: unknown) => void = () => undefined;
          let asked = false;
          const slow = composeFor(
            db(),
            world,
            registerPaymentProviders({
              gateway: fake.gateway,
              payouts: {
                ...fake.payouts,
                createPayout: () =>
                  new Promise((resolve) => {
                    asked = true;
                    answer = resolve as (value: unknown) => void;
                  }),
              },
            }),
          );
          const sending = slow.payoutCalls.advance({ operationId });
          await vi.waitFor(() => {
            expect(asked).toBe(true);
          });
          await created(reference, operationId);
          answer({
            status: 'PENDING',
            providerReference: reference,
            amount: null,
            occurredAt: PROVIDER_TIME,
          });
          await sending;
          return { s, operationId, reference, lost: false };
        },
        'the created report settled a lost answer': async () => {
          const { s, operationId } = await lostAnswer();
          const reference = `po_${randomUUID().slice(0, 8)}`;
          await created(reference, operationId);
          await reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, null);
          return { s, operationId, reference, lost: true };
        },
        'a read settled a lost answer': async () => {
          const { s, operationId } = await lostAnswer();
          const reference = `po_${randomUUID().slice(0, 8)}`;
          await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
          await reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, null);
          return { s, operationId, reference, lost: true };
        },
      } as const;
      const created = (reference: string, operationId: string) =>
        deliver({
          subject: 'PAYOUT_RELEASE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          operationId,
          settles: true,
        });
      async function lostAnswer() {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
        await app.payoutCalls.advance(followUp);
        return { s, operationId: followUp.operationId };
      }

      describe.each(Object.keys(settledCalls) as (keyof typeof settledCalls)[])(
        'review M1: released, and %s',
        (how) => {
          test.each([
            ['SUCCEEDED', 'PAID'],
            ['DECLINED', 'FAILED'],
          ] as const)(
            'nobody reported on it: told to a person, a read of %s, confirmed, moves it to %s',
            async (status, state) => {
              const { s, operationId, reference, lost } = await settledCalls[how]();
              expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
              // settled already; only a call whose answer was lost needs a person for its own result
              expect(await inTx((tx) => readPaymentCall(tx, operationId))).toMatchObject({
                status: 'SUCCEEDED',
                fact: { needsConfirmation: lost },
              });
              await sweepAt(8 * DAY);
              // conditions 3 and 4: an answer that is not exactly that payout counts for nothing
              await ask(s.payout.id, operationId, shows(status, reference, usd(8_699n)));
              await refusedBecause(s.payout.id, operationId, 'NOTHING_TO_CONFIRM');
              await ask(s.payout.id, operationId, shows(status, reference));
              expect(fake.sentInputs('getPayoutStatus').at(-1)).toEqual({
                providerReference: reference,
              });
              // condition 5: nothing moves before a person confirms
              expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
              await reconcile(s.payout.id, operationId, 'CONFIRM');
              expect((await payoutNow(s.payout.id)).state).toBe(state);
              expect((await itemsOf(s.payout.id)).every((i) => i.status === 'RESOLVED')).toBe(true);
              await refusedBecause(s.payout.id, operationId, 'RESOLVED');
              expect(fake.scripts.createPayout.callCount).toBeLessThanOrEqual(1);
            },
          );

          test('condition 2: never a member of the company being paid; condition 6: a report that disagrees blocks the confirmation', async () => {
            const { s, operationId, reference } = await settledCalls[how]();
            const member = randomUUID();
            world.memberships.set(member, [s.payeeOrganizationId]);
            await expect(reconcile(s.payout.id, operationId, 'READ', member)).rejects.toMatchObject(
              {
                code: 'COMMERCE_ACTOR_NOT_PERMITTED',
              },
            );
            await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
            expect((await report(reference, 'DECLINED')).disposition).toBe('RECONCILIATION');
            await refusedBecause(s.payout.id, operationId, 'REPORT_DISAGREES');
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          });
        },
      );

      test.each([
        ['CONFIRMED', 'SUCCEEDED', 'PAID'],
        ['DECLINED', 'DECLINED', 'FAILED'],
      ] as const)(
        'review M1: a read settled the lost answer, and a report (%s) could not be applied: a person asks and confirms',
        async (outcome, status, state) => {
          const { s, operationId, reference } =
            await settledCalls['a read settled a lost answer']();
          expect((await report(reference, outcome)).disposition).toBe('RECONCILIATION');
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          await ask(s.payout.id, operationId, shows(status, reference));
          await reconcile(s.payout.id, operationId, 'CONFIRM');
          expect((await payoutNow(s.payout.id)).state).toBe(state);
        },
      );

      test('review M3: a person confirms the read they saw: one a colleague replaced is refused, and one must be named', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', reference));
        const seen = await readShown(s.payout.id);
        expect(seen).toMatchObject({ found: 'PAID' });
        await ask(s.payout.id, operationId, shows('DECLINED', reference));
        const confirm = (readId: string | null) =>
          appRejection(reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF, readId));
        expect(await confirm(seen?.id ?? null)).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          details: { reason: 'READ_REPLACED' },
        });
        for (const [readId, action] of [
          [null, 'CONFIRM'],
          ['not a uuid', 'CONFIRM'],
          [seen?.id ?? null, 'READ'],
        ] as const) {
          expect(
            await appRejection(reconcile(s.payout.id, operationId, action, STAFF, readId)),
          ).toMatchObject({
            code: 'COMMERCE_REQUEST_INVALID',
            details: { fields: ['provider_read_id'] },
          });
        }
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
        await reconcile(s.payout.id, operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
      });

      test('second review N2: only the latest attempt can be asked about: the first one is refused once a retry is released', async () => {
        const { s, operationId, reference } = await releasedSilent();
        await ask(s.payout.id, operationId, shows('DECLINED', reference));
        await reconcile(s.payout.id, operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
        const firstRead = (await readShown(s.payout.id))?.id;

        const again = followUpOf(await retry(s.payout.id));
        const second = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(
          succeed({
            status: 'PENDING',
            providerReference: second,
            amount: null,
            occurredAt: PROVIDER_TIME,
          }),
        );
        await app.payoutCalls.advance(again);
        await created(second, again.operationId);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');

        const reads = fake.scripts.getPayoutStatus.callCount;
        for (const [action, readId] of [
          ['READ', null],
          ['CONFIRM', firstRead],
        ] as const) {
          expect(
            await appRejection(reconcile(s.payout.id, operationId, action, STAFF, readId)),
            action,
          ).toMatchObject({
            code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
            details: { reason: 'RESOLVED' },
          });
        }
        expect(fake.scripts.getPayoutStatus.callCount).toBe(reads);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('second review N3: a read named on the ordinary confirmation of a lost answer is refused, and nothing moves', async () => {
        const { s, operationId } = await lostAnswer();
        await ask(s.payout.id, operationId, shows('SUCCEEDED', `po_${randomUUID().slice(0, 8)}`));
        expect(
          await appRejection(reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, randomUUID())),
        ).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          details: { reason: 'READ_REPLACED' },
        });
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        await reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, null);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      });

      test('review L1: a release that already has an item of another kind keeps that one item, and the confirmation closes it', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        // the sweep ran before the call was sent; the call then went out and was accepted
        await sweepAt(PAST_MARGIN);
        const reference = `po_${randomUUID().slice(0, 8)}`;
        fake.scripts.createPayout.script(
          succeed({
            status: 'PENDING',
            providerReference: reference,
            amount: null,
            occurredAt: PROVIDER_TIME,
          }),
        );
        await app.payoutCalls.advance(followUp);
        await ask(s.payout.id, followUp.operationId, shows('SUCCEEDED', reference));
        expect((await itemsOf(s.payout.id)).map((i) => [i.kind, i.status])).toEqual([
          ['PROVIDER_CALL_NOT_SENT', 'OPEN'],
        ]);
        await reconcile(s.payout.id, followUp.operationId, 'CONFIRM');
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
      });
      describe('G-COM-005-9: a person asks about a stuck payout whose answers disagree', () => {
        const REFUSED = () => scriptedFailure(PROVIDER_REJECTED, 'createPayout');
        const reported = (
          operationId: string,
          reference: string,
          outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED',
          amountMinor: bigint | null = outcome === 'DECLINED' ? null : 8_700n,
        ) =>
          deliver({
            subject: 'PAYOUT_RELEASE',
            outcome,
            providerReference: reference,
            operationId,
            amountMinor,
          });
        const newReference = () => `po_${randomUUID().slice(0, 8)}`;
        /** The provider refused the request, and reports then name payouts for it. */
        async function refusedButReported(...references: readonly string[]) {
          const s = await held();
          const followUp = followUpOf(await release(s.payout.id));
          fake.scripts.createPayout.script(REFUSED());
          await app.payoutCalls.advance(followUp);
          for (const reference of references) {
            expect((await reported(followUp.operationId, reference)).disposition).toBe('KEPT');
          }
          world.recorded.length = 0;
          return { s, operationId: followUp.operationId };
        }
        /** The provider took the request, and its report then stated another amount. */
        async function reportedAnotherAmount() {
          const pending = await releasePending();
          await reported(pending.operationId, pending.reference, 'CONFIRMED', 8_600n);
          expect((await itemsOf(pending.s.payout.id)).map((i) => i.kind)).toEqual([
            'PROVIDER_FACT_REFUSED',
          ]);
          world.recorded.length = 0;
          return pending;
        }
        /** The provider's own answer states another amount. */
        async function answeredAnotherAmount() {
          const s = await held();
          const followUp = followUpOf(await release(s.payout.id));
          const reference = newReference();
          fake.scripts.createPayout.script(
            succeed({
              status: 'SUCCEEDED',
              providerReference: reference,
              amount: usd(8_600n),
              occurredAt: PROVIDER_TIME,
            }),
          );
          expect((await app.payoutCalls.advance(followUp)).kind).toBe('RECONCILIATION');
          return { s, operationId: followUp.operationId, reference };
        }
        /** One person's read of the named payouts is not offered; two people settle it (G-COM-005-19). */
        const onlyTheWholeList = async (payoutId: string, operationId: string) => {
          const shown = await app.queries.getPayoutAsStaff(payoutId);
          expect(shown.stuck_step).toBeNull();
          expect(shown.release_requests.at(-1)).toMatchObject({
            operation_id: operationId,
            outcome_step: 'ASK_PROVIDER',
          });
          const [items, reads] = [await itemsOf(payoutId), fake.scripts.getPayoutStatus.callCount];
          const asked = await inTx(async (tx) =>
            app.commands.reconcilePayout(tx, {
              actor: person(STAFF),
              payoutId,
              operationId,
              action: 'READ',
              reason: 'nobody can explain it',
              expectedVersion: (await payoutNow(payoutId)).version,
            }),
          );
          fake.scripts.listPayouts.reset();
          fake.scripts.listPayouts.script(succeed({ complete: true, payouts: [] }));
          await app.payoutCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
          expect(fake.scripts.getPayoutStatus.callCount).toBe(reads);
          expect((await readShown(payoutId))?.found).toBe('NOTHING');
          expect(await itemsOf(payoutId)).toEqual(items);
          expect((await payoutNow(payoutId)).state).toBe('RELEASE_PENDING');
        };
        type Answer = ReturnType<typeof shows> | ReturnType<typeof scriptedFailure>;
        const readAs = async (s: Seeded, operationId: string, ...answers: readonly Answer[]) => {
          const read = await reconcile(s.payout.id, operationId, 'READ');
          fake.scripts.getPayoutStatus.reset();
          fake.scripts.getPayoutStatus.script(...(answers as never[]));
          await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });
          return (await readShown(s.payout.id))?.found;
        };
        const confirmedFailure = (operationId: string) =>
          inTx(async (tx) => {
            const release = await payoutReleaseIntentRepository.loadReleaseIntent(tx, operationId);
            if (release === undefined) throw new Error('no release');
            return payoutFailureConfirmed(
              {
                releaseIntents: payoutReleaseIntentRepository,
                reconciliation: reconciliationRepository,
                providerEvents: providerEventRepository,
                payoutReviews: payoutOutcomeReviewRepository,
              },
              tx,
              release,
            );
          });

        test('paid at the provider: a person confirms it, RELEASED then PAID, the item closed, later reports agree', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          expect(await stuckStep(s.payout.id)).toBe('ASK_PROVIDER');
          expect(await readAs(s, operationId, shows('SUCCEEDED', reference))).toBe('PAID');
          expect(await stuckStep(s.payout.id)).toBe('CONFIRM_FOUND');
          // a finding moves nothing, and the item cannot be closed around it
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
          expect(await itemsOf(s.payout.id)).toHaveLength(1);

          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect(await payoutNow(s.payout.id)).toMatchObject({
            state: 'PAID',
            providerPayoutReference: reference,
          });
          expect(movesOf()).toEqual([
            ['confirmPayoutRelease', 'RELEASED', OTHER_STAFF],
            ['confirmPayoutPaid', 'PAID', OTHER_STAFF],
          ]);
          expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED']);
          expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'RECONCILIATION' });
          expect(await confirmedFailure(operationId)).toBe(false);
          for (const late of [
            await reported(operationId, reference),
            await report(reference, 'CONFIRMED'),
          ]) {
            expect(late.disposition).toBe('ALREADY_APPLIED');
          }
          expect(await itemsOf(s.payout.id)).toHaveLength(1);
          expect(fake.scripts.createPayout.callCount).toBe(1);
          await refusedBecause(s.payout.id, operationId, 'RESOLVED');
        });

        // sent more often than payouts are named: two people and the whole list ("the account's whole payout list")
        test.each([
          ['two payouts: each attempt is explained, another person may retry', 2],
        ] as const)(
          'G-COM-005-19: a person confirmed that every named payout failed, sent %s',
          async (_name, attempts) => {
            const s = await held();
            const first = followUpOf(await release(s.payout.id));
            const { operationId } = first;
            const [x, y] = [newReference(), newReference()];
            for (let attempt = 1; attempt <= attempts; attempt += 1) {
              const asked =
                attempt === 1
                  ? first
                  : followUpOf(
                      await inTx(async (tx) =>
                        app.commands.repeatPayoutRelease(tx, {
                          actor: person(STAFF),
                          payoutId: s.payout.id,
                          expectedVersion: (await payoutNow(s.payout.id)).version,
                          reason: 'the provider was busy',
                        }),
                      ),
                    );
              fake.scripts.createPayout.script(
                attempt < attempts
                  ? scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout')
                  : succeed({
                      status: 'SUCCEEDED',
                      providerReference: x,
                      amount: usd(8_600n),
                      occurredAt: PROVIDER_TIME,
                    }),
              );
              await app.payoutCalls.advance(asked);
            }
            await reported(operationId, y, 'DECLINED');
            const answers = [x, y].sort().map((one) => shows('DECLINED', one, usd(8_600n)));
            expect(await readAs(s, operationId, ...answers)).toBe('FAILED');
            await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
            expect(await confirmedFailure(operationId)).toBe(true);
            // a third person: the one who repeated and the one who confirmed each closed an item
            const again = retry(s.payout.id, randomUUID());
            expect(followUpOf(await again).operationId).not.toBe(operationId);
          },
        );

        test('failed at the provider: FAILED once confirmed; only another person may send it again, under a new id', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          expect(await readAs(s, operationId, shows('DECLINED', reference, usd(8_600n)))).toBe(
            'FAILED',
          );
          // found, not confirmed: it does not count yet
          expect(await confirmedFailure(operationId)).toBe(false);
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          expect(await confirmedFailure(operationId)).toBe(true);
          expect((await report(reference, 'DECLINED')).disposition).toBe('ALREADY_APPLIED');

          await expect(retry(s.payout.id, OTHER_STAFF)).rejects.toMatchObject({
            details: { precondition: 'SECOND_PERSON_NEEDED' },
          });
          expect(await intents(s.payout.id)).toHaveLength(1);
          const again = followUpOf(await retry(s.payout.id, STAFF));
          expect(again.operationId).not.toBe(operationId);
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(2);
          expect(await confirmedFailure(operationId)).toBe(true);
          // the replaced request: a repeated failure changes nothing, a paid report reaches a person
          expect((await reported(operationId, reference, 'DECLINED')).disposition).toBe(
            'ALREADY_APPLIED',
          );
          expect((await reported(operationId, reference)).disposition).toBe('RECONCILIATION');
          expect(await confirmedFailure(operationId)).toBe(false);
        });

        /** A report that joins nothing: only the payout's own data names the request (G-COM-002-20). */
        const onlyNames = (
          s: Seeded,
          operationId: string,
          reference: string | null,
          outcome: 'CONFIRMED' | 'DECLINED',
        ) =>
          deliver({
            subject: 'PAYOUT_PAID',
            outcome,
            providerReference: reference,
            amountMinor: outcome === 'CONFIRMED' ? 8_700n : null,
            named: {
              request: operationId,
              account: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
            },
            occurredAt: new Date(EVENT_TIME.getTime() + 60_000),
          });

        test('G-COM-002-20 part 2: a payout that names the request only in its own data: "failed" changes nothing, "paid" ends a confirmed failure', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          await onlyNames(s, operationId, newReference(), 'DECLINED');
          expect(await readAs(s, operationId, shows('DECLINED', reference))).toBe('FAILED');
          expect(fake.sentInputs('getPayoutStatus').slice(-1)).toEqual([
            { providerReference: reference },
          ]);
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect(await confirmedFailure(operationId)).toBe(true);

          await onlyNames(s, operationId, newReference(), 'CONFIRMED');
          expect(await confirmedFailure(operationId)).toBe(false);
          await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject({
            details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' },
          });
          expect(fake.scripts.createPayout.callCount).toBe(1);
        });

        test.each<readonly [string, () => string | null, 'ASK_PROVIDER' | null]>([
          ['another payout: only the whole list is', () => newReference(), 'ASK_PROVIDER'],
          ['no payout: nothing is', () => null, null],
        ])(
          'G-COM-002-20 part 2: once a "paid" report names the request that way, its named payouts are not read, and a finding made before is not confirmed (%s)',
          async (_name, of, step) => {
            const { s, operationId, reference } = await reportedAnotherAmount();
            expect(await readAs(s, operationId, shows('DECLINED', reference))).toBe('FAILED');
            await onlyNames(s, operationId, of(), 'CONFIRMED');
            await expect(
              reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF),
            ).rejects.toMatchObject({
              details: { reason: step === null ? 'RESOLVED' : 'REPORT_SINCE_READ' },
            });
            // one person's read of the named payouts is over; two people may use the whole list (G-COM-005-19)
            const shown = await app.queries.getPayoutAsStaff(s.payout.id);
            expect(shown.stuck_step).toBeNull();
            expect(shown.release_requests.at(-1)?.outcome_step).toBe(step);
            if (step === null) {
              await expect(reconcile(s.payout.id, operationId, 'READ')).rejects.toMatchObject({
                details: { reason: 'RESOLVED' },
              });
            }
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            expect((await itemsOf(s.payout.id)).some((item) => item.status === 'OPEN')).toBe(true);
          },
        );

        test('the call and a report name different payouts: both are asked about, and every open item is closed', async () => {
          // the answer itself names a payout with another amount, and a report names a second one
          const { s, operationId, reference } = await answeredAnotherAmount();
          const other = newReference();
          await reported(operationId, other);
          await inTx(async (tx) => {
            const item = await reconciliationRepository.createReconciliationItem(tx, {
              kind: 'PROVIDER_DECLINED',
              paymentId: s.payout.paymentId,
              payoutId: s.payout.id,
              difference: usd(0n),
              detectedAt: world.now,
            });
            await reconciliationRepository.recordItemOperation(tx, item.id, operationId);
          });
          const asked = [reference, other].sort();
          await readAs(s, operationId, ...asked.map((one) => shows('DECLINED', one)));
          expect(fake.sentInputs('getPayoutStatus').slice(-2)).toEqual(
            asked.map((providerReference) => ({ providerReference })),
          );
          await reconcile(s.payout.id, operationId, 'CONFIRM');
          expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual([
            'RESOLVED',
            'RESOLVED',
          ]);
          expect(await confirmedFailure(operationId)).toBe(true);
        });

        /** Closes every open item about the payout, as `OTHER_STAFF`. */
        const closeOpen = async (s: Seeded, only?: string) => {
          for (const item of await itemsOf(s.payout.id)) {
            if (item.status !== 'OPEN' || (only ?? item.kind) !== item.kind) continue;
            await inTx((tx) =>
              closeByHand(tx, {
                actor: person(OTHER_STAFF),
                paymentId: s.payout.paymentId,
                reconciliationItemId: item.id,
                reason: 'looked at with the provider',
                expectedVersion: 1,
              }),
            );
          }
        };
        const inConflict = { details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' } };

        test.each([
          ['one payout', 1, false],
          ['the second of two', 2, false],
          ['the second of two, with the request id', 2, true],
        ] as const)(
          'the request was refused and a report named its payout; confirmed failed, then "paid" (%s): the retry is held, also when the report has no request id',
          async (_which, payouts, withId) => {
            const named = Array.from({ length: payouts }, newReference).sort();
            const { s, operationId } = await refusedButReported(...named);
            expect(
              await readAs(s, operationId, ...named.map((one) => shows('DECLINED', one))),
            ).toBe('FAILED');
            await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
            expect(await confirmedFailure(operationId)).toBe(true);
            await deliver({
              subject: 'PAYOUT_PAID',
              outcome: 'CONFIRMED',
              providerReference: named.at(-1) ?? '',
              ...(withId ? { operationId } : {}),
            });
            await closeOpen(s);
            expect(await confirmedFailure(operationId)).toBe(false);
            await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject(inConflict);
            expect(fake.scripts.createPayout.callCount).toBe(1);
          },
        );

        test('a "paid" without the request id between the read and the confirmation: the person reads again', async () => {
          const reference = newReference();
          const { s, operationId } = await refusedButReported(reference);
          await readAs(s, operationId, shows('DECLINED', reference));
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: reference,
          });
          await expect(
            reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF),
          ).rejects.toMatchObject({ details: { reason: 'REPORT_SINCE_READ' } });
        });

        test.each([
          ['not found', () => succeed({ found: false }), false],
          ['no answer', () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'), false],
          ['failed', (reference: string) => shows('DECLINED', reference), false],
          ['pending', (reference: string) => shows('PENDING', reference), true],
          ['paid', (reference: string) => shows('SUCCEEDED', reference), true],
        ] as const)(
          'a second read still runs while the first finding is confirmed failed, and ends with "%s"',
          async (_what, answer, contradicts) => {
            const { s, operationId, reference } = await reportedAnotherAmount();
            const second = followUpOf(await reconcile(s.payout.id, operationId, 'READ'));
            await readAs(s, operationId, shows('DECLINED', reference));
            const asking = Promise.withResolvers<undefined>();
            const gate = Promise.withResolvers<undefined>();
            const slow = composeFor(
              db(),
              world,
              registerPaymentProviders({
                gateway: fake.gateway,
                payouts: {
                  ...fake.payouts,
                  provider: fake.payouts.provider,
                  getPayoutStatus: async (...args) => {
                    asking.resolve(undefined);
                    await gate.promise;
                    return fake.payouts.getPayoutStatus(...args);
                  },
                },
              }),
            );
            const running = slow.payoutCalls.advance(second, { resolverUserId: STAFF });
            await asking.promise;
            await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
            expect(await confirmedFailure(operationId)).toBe(true);
            fake.scripts.getPayoutStatus.reset();
            fake.scripts.getPayoutStatus.script(answer(reference));
            gate.resolve(undefined);
            await running;

            expect(await confirmedFailure(operationId)).toBe(!contradicts);
            // whoever is refused later can see why: one item, only when the read contradicts
            expect(
              (await itemsOf(s.payout.id)).filter((i) => i.status === 'OPEN').map((i) => i.kind),
            ).toEqual(contradicts ? ['PROVIDER_ANSWER_CONFLICT'] : []);
            if (!contradicts) await report(reference, 'CONFIRMED');
            // the paid report holds the retry whatever the late read said, also once its item is closed
            await closeOpen(s);
            expect(await confirmedFailure(operationId)).toBe(false);
            await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject(inConflict);
          },
        );

        test('sent twice and one send never answered: the named payout alone settles nothing, two people read the whole list', async () => {
          const { s, operationId } = await refusedButReported(newReference());
          await inTx((tx) => setTestPaymentCall(tx, operationId, 'SENT_TWICE'));
          await onlyTheWholeList(s.payout.id, operationId);
        });

        test('confirmed failed, then a late answer of the call names another payout: the retry is held; a read asks about every payout the answers name', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          await readAs(s, operationId, shows('DECLINED', reference));
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect(await confirmedFailure(operationId)).toBe(true);
          await inTx((tx) => keepLateTestAnswer(tx, operationId, newReference()));
          expect(await confirmedFailure(operationId)).toBe(false);
          await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject(inConflict);

          const two = await reportedAnotherAmount();
          const late = newReference();
          await inTx((tx) => keepLateTestAnswer(tx, two.operationId, late));
          const asked = [two.reference, late].sort();
          await readAs(two.s, two.operationId, ...asked.map((one) => shows('DECLINED', one)));
          expect(fake.sentInputs('getPayoutStatus').slice(-2)).toEqual(
            asked.map((providerReference) => ({ providerReference })),
          );
          // a report without the request id about the payout only that answer named counts as well
          await deliver({ subject: 'PAYOUT_PAID', outcome: 'CONFIRMED', providerReference: late });
          await expect(
            reconcile(two.s.payout.id, two.operationId, 'CONFIRM', OTHER_STAFF),
          ).rejects.toMatchObject({ details: { reason: 'REPORT_SINCE_READ' } });
        });

        test('the request was refused, two payouts were reported and both confirmed failed: another person may send again, once', async () => {
          const named = [newReference(), newReference()].sort();
          const { s, operationId } = await refusedButReported(...named);
          await readAs(s, operationId, ...named.map((one) => shows('DECLINED', one)));
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          const again = followUpOf(await retry(s.payout.id, STAFF));
          const before = fake.scripts.createPayout.callCount;
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(again)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(before + 1);
        });

        /** A confirmed failure, then the retry's request, answered with `answer`. */
        const retriedAfter = async (
          confirmed: {
            readonly s: Seeded;
            readonly operationId: string;
            readonly reference: string;
          },
          answer: ReturnType<typeof scriptedFailure>,
        ) => {
          const { s, operationId, reference } = confirmed;
          expect(await readAs(s, operationId, shows('DECLINED', reference))).toBe('FAILED');
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          const again = followUpOf(await retry(s.payout.id, STAFF));
          fake.scripts.createPayout.script(answer);
          expect((await app.payoutCalls.advance(again)).kind).toBe('RECONCILIATION');
          const { version } = await payoutNow(s.payout.id);
          const input = {
            actor: person(randomUUID()),
            payoutId: s.payout.id,
            expectedVersion: version,
            reason: 'the provider moved nothing',
          };
          return { s, again, input };
        };

        test('confirmed failed, then the retry is too busy: it may be sent again under its own id, also when the first request was reported failed', async () => {
          const busy = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout');
          const { s, again, input } = await retriedAfter(await answeredAnotherAmount(), busy());
          // whoever confirmed the failure does not send the payout again, nor repeat it
          await expect(
            asShown(s.payout.id, () =>
              inTx((tx) =>
                app.commands.repeatPayoutRelease(tx, { ...input, actor: person(OTHER_STAFF) }),
              ),
            ),
          ).rejects.toMatchObject({ details: { precondition: 'SECOND_PERSON_NEEDED' } });
          const repeated = followUpOf(
            await asShown(s.payout.id, () =>
              inTx((tx) => app.commands.repeatPayoutRelease(tx, input)),
            ),
          );
          expect(repeated.operationId).toBe(again.operationId);
          const calls = fake.scripts.createPayout.callCount;
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(repeated)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(calls + 1);

          const known = await retriedAfter(await reportedAnotherAmount(), busy());
          await expect(
            asShown(known.s.payout.id, () =>
              inTx((tx) => app.commands.repeatPayoutRelease(tx, known.input)),
            ),
          ).resolves.toBeDefined();
        });

        test('confirmed failed, then the retry is refused: another person may start it again, until a report says it was paid', async () => {
          const refused = await retriedAfter(await reportedAnotherAmount(), REFUSED());
          expect(await stuckStep(refused.s.payout.id)).toBe('START_NEW');
          await expect(
            inTx((tx) =>
              app.commands.startPayoutAgain(tx, { ...refused.input, actor: person(OTHER_STAFF) }),
            ),
          ).rejects.toMatchObject({ details: { precondition: 'SECOND_PERSON_NEEDED' } });
          const second = followUpOf(
            await inTx((tx) => app.commands.startPayoutAgain(tx, refused.input)),
          );
          fake.scripts.createPayout.script(REFUSED());
          await app.payoutCalls.advance(second);
          // starting it again closed the item of the refused request; that is not a confirmation
          const { version } = await payoutNow(refused.s.payout.id);
          const next = followUpOf(
            await inTx((tx) =>
              app.commands.startPayoutAgain(tx, { ...refused.input, expectedVersion: version }),
            ),
          );
          const calls = fake.scripts.createPayout.callCount;
          fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
          expect((await app.payoutCalls.advance(next)).kind).toBe('APPLIED');
          expect(fake.scripts.createPayout.callCount).toBe(calls + 1);

          const first = await reportedAnotherAmount();
          const paid = await retriedAfter(first, REFUSED());
          await report(first.reference, 'CONFIRMED');
          await closeOpen(paid.s, 'PROVIDER_ANSWER_CONFLICT');
          await expect(
            inTx((tx) => app.commands.startPayoutAgain(tx, paid.input)),
          ).rejects.toMatchObject(inConflict);
          expect(await stuckStep(paid.s.payout.id)).toBeNull();
        });

        test('confirmed failed, then a report says it was paid: a person is told and nothing is sent again', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          await readAs(s, operationId, shows('DECLINED', reference));
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect((await report(reference, 'CONFIRMED')).disposition).toBe('RECONCILIATION');
          // closing the item does not unsay the report
          for (const close of [false, true]) {
            if (close) {
              const item = (await itemsOf(s.payout.id)).find((one) => one.status === 'OPEN');
              await inTx((tx) =>
                closeByHand(tx, {
                  actor: person(OTHER_STAFF),
                  paymentId: s.payout.paymentId,
                  reconciliationItemId: item?.id ?? '',
                  reason: 'looked at with the provider',
                  expectedVersion: 1,
                }),
              );
              expect((await itemsOf(s.payout.id)).every((i) => i.status === 'RESOLVED')).toBe(true);
            }
            expect(await confirmedFailure(operationId)).toBe(false);
            await expect(retry(s.payout.id, STAFF)).rejects.toMatchObject({
              details: { precondition: 'EARLIER_ANSWER_IN_CONFLICT' },
            });
          }
          expect(fake.scripts.createPayout.callCount).toBe(1);
        });

        /** The provider's own answer is saved and the process stops before anyone compares it. */
        async function answeredThenStopped(status: 'SUCCEEDED' | 'PENDING') {
          const s = await held();
          const { operationId } = followUpOf(await release(s.payout.id));
          const reference = newReference();
          fake.scripts.createPayout.script(
            succeed({
              status,
              providerReference: reference,
              amount: status === 'PENDING' ? null : usd(8_700n),
              occurredAt: PROVIDER_TIME,
            }),
          );
          const failing = failingDatabase(db(), 'STOP');
          failing.arm();
          await expect(
            composeFor(failing.database, world, fake.providers).payoutCalls.advance({
              operationId,
            }),
          ).rejects.toThrow();
          return { s, operationId, reference };
        }
        const compared = (operationId: string) => inTx((tx) => keptCallAnswers(tx, operationId));
        const statuses = async (s: Seeded) => (await itemsOf(s.payout.id)).map((i) => i.status);

        test.each(['SUCCEEDED', 'PENDING'] as const)(
          'the own answer (%s) was never compared: confirming a stuck payout marks it, and the sweep asks nobody again (G-COM-002-13)',
          async (status) => {
            const { s, operationId, reference } = await answeredThenStopped(status);
            await reported(operationId, reference, 'CONFIRMED', 8_600n);
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            expect(await compared(operationId)).toEqual([false]);
            expect(await readAs(s, operationId, shows('DECLINED', reference))).toBe('FAILED');
            expect(await compared(operationId)).toEqual([false]);
            await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
            expect(await compared(operationId)).toEqual([true]);
            const before = await itemsOf(s.payout.id);
            expect(before.every((i) => i.status === 'RESOLVED')).toBe(true);
            await sweepAt(PAST_MARGIN);
            expect(await itemsOf(s.payout.id)).toEqual(before);
            expect((await retry(s.payout.id, STAFF)).data.payout.state).toBe('RELEASE_PENDING');
          },
        );

        test('the same for a released payout nobody reported on: found failed and confirmed, its retry is not held (G-COM-002-13)', async () => {
          const { s, operationId, reference } = await answeredThenStopped('SUCCEEDED');
          await reported(operationId, reference);
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
          expect(await compared(operationId)).toEqual([false]);
          expect(await readAs(s, operationId, shows('DECLINED', reference))).toBe('FAILED');
          await reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF);
          expect(await compared(operationId)).toEqual([true]);
          await sweepAt(PAST_MARGIN);
          expect(await statuses(s)).not.toContain('OPEN');
          expect((await retry(s.payout.id, STAFF)).data.payout.state).toBe('RELEASE_PENDING');
        });

        const NOT_FOUND = succeed({ found: false }) as unknown as Answer;
        const UNREADABLE = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus');
        test.each([
          ['one paid, one failed', 'PAID', (a, b) => [shows('SUCCEEDED', a), shows('DECLINED', b)]],
          ['one failed, one paid', 'PAID', (a, b) => [shows('DECLINED', a), shows('SUCCEEDED', b)]],
          ['both failed', 'FAILED', (a, b) => [shows('DECLINED', a), shows('DECLINED', b, null)]],
          ['both paid', 'NOTHING', (a, b) => [shows('SUCCEEDED', a), shows('SUCCEEDED', b)]],
          [
            'one paid, one pending',
            'NOTHING',
            (a, b) => [shows('SUCCEEDED', a), shows('PENDING', b)],
          ],
          [
            'one failed, one pending',
            'NOTHING',
            (a, b) => [shows('DECLINED', a), shows('PENDING', b)],
          ],
          ['one failed, one not found', 'NOTHING', (a) => [shows('DECLINED', a), NOT_FOUND]],
          ['one failed, one not readable', 'NOTHING', (a) => [shows('DECLINED', a), UNREADABLE()]],
          [
            'one failed, one paid with another amount',
            'NOTHING',
            (a, b) => [shows('DECLINED', a), shows('SUCCEEDED', b, usd(8_699n))],
          ],
          [
            'one failed, one answered about another payout',
            'NOTHING',
            (a) => [shows('DECLINED', a), shows('DECLINED', 'po_other')],
          ],
        ] as [string, string, (a: string, b: string) => Answer[]][])(
          'two payouts named for one request, %s: %s',
          async (_name, found, answers) => {
            const [a = '', b = ''] = [newReference(), newReference()].sort();
            const { s, operationId } = await refusedButReported(b, a);
            const given = answers(a, b);
            expect(await readAs(s, operationId, ...given)).toBe(found);
            expect(fake.sentInputs('getPayoutStatus').slice(-2)).toEqual([
              { providerReference: a },
              { providerReference: b },
            ]);
            if (found === 'NOTHING') {
              await refusedBecause(s.payout.id, operationId, 'NOTHING_TO_CONFIRM');
              expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
              return;
            }
            await reconcile(s.payout.id, operationId, 'CONFIRM');
            const payout = await payoutNow(s.payout.id);
            expect(payout.state).toBe(found);
            if (found === 'PAID') {
              expect(payout.providerPayoutReference).toBe(_name === 'one paid, one failed' ? a : b);
            }
          },
        );

        test('a report since the read, about the same payout or another one: the person reads again', async () => {
          for (const same of [true, false]) {
            const first = newReference();
            const { s, operationId } = await refusedButReported(first);
            expect(await readAs(s, operationId, shows('DECLINED', first))).toBe('FAILED');
            const second = same ? first : newReference();
            await reported(operationId, second);
            await refusedBecause(s.payout.id, operationId, 'REPORT_SINCE_READ');
            expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
            const both = [...new Set([first, second])].sort();
            await readAs(s, operationId, ...both.map((one) => shows('DECLINED', one)));
            await reconcile(s.payout.id, operationId, 'CONFIRM');
            expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
          }
        });

        test('nothing to ask about: refused, withheld, or an answer that is not in the record; the provider is not read', async () => {
          const refused = await refusedButReported();
          const s = await held();
          const withheld = followUpOf(await release(s.payout.id));
          await openClaim(s);
          await app.payoutCalls.advance(withheld);
          const settledByReport = await answeredAnotherAmount();
          await inTx((tx) =>
            setTestPaymentCall(tx, settledByReport.operationId, 'ANSWERED_BY_A_REPORT'),
          );
          const calls = fake.scripts.getPayoutStatus.callCount;
          for (const [id, operationId] of [
            [refused.s.payout.id, refused.operationId],
            [s.payout.id, withheld.operationId],
          ] as const) {
            for (const action of ['READ', 'CONFIRM'] as const) {
              await expect(reconcile(id, operationId, action)).rejects.toMatchObject({
                details: { reason: 'RESOLVED' },
              });
            }
          }
          expect(fake.scripts.getPayoutStatus.callCount).toBe(calls);
          await onlyTheWholeList(settledByReport.s.payout.id, settledByReport.operationId);
        });

        test('an operation id that belongs to another request, or a report that names no payout: not read', async () => {
          const { s, operationId } = await refusedButReported(newReference());
          // the webhook port always names one; the record allows none, so it is checked here directly
          const basis = await inTx(async (tx) => {
            const [last] = await payoutReleaseIntentRepository.listReleaseIntents(tx, s.payout.id);
            const payout = await payoutRepository.loadPayout(tx, s.payout.id);
            if (last === undefined || payout === undefined) throw new Error('no release');
            const REPORT = { declined: false, namedOnly: false, namesTwo: false, storedOrder: 1 };
            const ask = (named: string | null) =>
              stuckBasis(
                {
                  releaseIntents: payoutReleaseIntentRepository,
                  reconciliation: reconciliationRepository,
                  payoutReviews: payoutOutcomeReviewRepository,
                  providerEvents: {
                    ...providerEventRepository,
                    payoutReportsOfCall: () =>
                      Promise.resolve([
                        { ...REPORT, providerReference: 'po_named' },
                        { ...REPORT, providerReference: named },
                      ]),
                  },
                },
                tx,
                payout,
                last,
              );
            return [await ask('po_two'), await ask(null)];
          });
          expect(basis).toEqual([
            { references: ['po_named', 'po_two'], reports: 2, undeclined: 2, listedAttempts: null },
            undefined,
          ]);

          await inTx(async (tx) => {
            const item = await reconciliationRepository.createReconciliationItem(tx, {
              kind: 'PROVIDER_CALL_MISMATCH',
              paymentId: s.payout.paymentId,
              payoutId: s.payout.id,
              difference: usd(0n),
              detectedAt: world.now,
            });
            await reconciliationRepository.recordItemOperation(tx, item.id, operationId);
          });
          await expect(reconcile(s.payout.id, operationId, 'READ')).rejects.toMatchObject({
            details: { reason: 'RESOLVED' },
          });
        });

        test('never the payer or the payee company, only the read the person saw, only the version they saw', async () => {
          const { s, operationId, reference } = await reportedAnotherAmount();
          await readAs(s, operationId, shows('SUCCEEDED', reference));
          const old = (await readShown(s.payout.id))?.id;
          const member = randomUUID();
          world.memberships.set(member, [s.payeeOrganizationId]);
          const payment = await inTx((tx) => paymentRepository.loadPayment(tx, s.payout.paymentId));
          for (const actor of [member, payment?.payerUserId ?? '']) {
            for (const action of ['READ', 'CONFIRM'] as const) {
              await expect(
                reconcile(s.payout.id, operationId, action, actor),
              ).rejects.toMatchObject({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
            }
          }
          await readAs(s, operationId, shows('SUCCEEDED', reference));
          await expect(
            reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, old),
          ).rejects.toMatchObject({ details: { reason: 'READ_REPLACED' } });
          await expect(
            reconcile(s.payout.id, operationId, 'CONFIRM', STAFF, null),
          ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID' });
          expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
        });

        test('two people confirming at once, or a confirmation racing a report: applied once, or read again', async () => {
          for (const other of ['CONFIRM', 'REPORT'] as const) {
            for (let round = 0; round < 6; round += 1) {
              const { s, operationId, reference } = await reportedAnotherAmount();
              await readAs(s, operationId, shows('DECLINED', reference));
              const settled = await Promise.allSettled([
                reconcile(s.payout.id, operationId, 'CONFIRM'),
                other === 'CONFIRM'
                  ? reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF)
                  : report(reference, 'CONFIRMED'),
              ]);
              const { state } = await payoutNow(s.payout.id);
              const open = (await itemsOf(s.payout.id)).filter((i) => i.status === 'OPEN');
              if (other === 'CONFIRM') {
                expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
                expect([state, open.length]).toEqual(['FAILED', 0]);
              } else {
                // the report first: the read no longer holds; the confirmation first: a new item
                expect(open).toHaveLength(1);
                expect(await confirmedFailure(operationId)).toBe(false);
              }
              expect(movesOf().length).toBeLessThanOrEqual(1);
            }
          }
        });
      });
    });

    describe('Part 7 (G-COM-002-8): a payout fact held at receipt is re-joined by the provider sweep', () => {
      const SWEEP_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'];
      const sweepFacts = () =>
        app.jobs.reconcileProviderFacts({ now: new Date(world.now.getTime() + 60_000) });
      const answerPending = (reference: string) => {
        fake.scripts.createPayout.script(
          succeed({
            status: 'PENDING',
            providerReference: reference,
            amount: null,
            occurredAt: PROVIDER_TIME,
          }),
        );
      };

      test('the created report ahead of its call: held, then applied under the sweep actor; a second run changes nothing', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        const reference = `po_${randomUUID().slice(0, 8)}`;
        // the webhook first: no call record yet
        expect(
          await deliver({
            subject: 'PAYOUT_RELEASE',
            outcome: 'CONFIRMED',
            providerReference: reference,
            operationId: followUp.operationId,
          }),
        ).toEqual({ disposition: 'HELD', reconciliationItemId: null });
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');

        answerPending(reference);
        expect(await app.payoutCalls.advance(followUp)).toEqual({
          kind: 'WAITING',
          reason: 'PENDING',
        });
        world.recorded.length = 0;

        const summary = await sweepFacts();
        expect(summary.outcomes.fact_applied).toBe(1);
        expect(await payoutNow(s.payout.id)).toMatchObject({
          state: 'RELEASED',
          providerPayoutReference: reference,
        });
        expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
        expect(movesOf()).toEqual([['confirmPayoutRelease', 'RELEASED', SWEEP_ACTOR]]);
        const audit = (await readAuditEvents(db(), { actorId: SWEEP_ACTOR })).filter(
          (row) => row.resource_id === s.payout.id,
        );
        expect(audit.map((row) => row.action)).toEqual(['payout.provider-answer.apply']);
        expect(await itemsOf(s.payout.id)).toEqual([]);

        world.recorded.length = 0;
        expect((await sweepFacts()).outcomes.fact_applied).toBeUndefined();
        expect(world.recorded).toEqual([]);
        expect(fake.scripts.createPayout.callCount).toBe(1);
      });

      test('a paid report held ahead of the release: released, then paid, under the sweep actor (G-COM-002-10)', async () => {
        const s = await held();
        const followUp = followUpOf(await release(s.payout.id));
        const reference = `po_${randomUUID().slice(0, 8)}`;
        // no call holds this reference yet, so the report joins nothing
        expect(
          await deliver({
            subject: 'PAYOUT_PAID',
            outcome: 'CONFIRMED',
            providerReference: reference,
          }),
        ).toEqual({ disposition: 'HELD', reconciliationItemId: null });

        answerPending(reference);
        await app.payoutCalls.advance(followUp);
        world.recorded.length = 0;

        const summary = await sweepFacts();
        expect(summary.outcomes.fact_applied).toBe(1);
        expect((await payoutNow(s.payout.id)).state).toBe('PAID');
        expect(await itemsOf(s.payout.id)).toEqual([]);
        expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
        expect(movesOf()).toEqual([
          ['confirmPayoutRelease', 'RELEASED', SWEEP_ACTOR],
          ['confirmPayoutPaid', 'PAID', SWEEP_ACTOR],
        ]);
      });
    });
  });

  describe('Part 6 (G-COM-002-8): the sweep of unresolved payout releases (record-only)', () => {
    const PAST_MARGIN = 11 * 60_000;
    const sweepAt = (offsetMs: number) =>
      app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + offsetMs), batch: 1000 });
    const itemsOf = (payoutId: string) =>
      rows<{ id: string; kind: string; status: string }>(
        'SELECT id, kind, status FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY detected_at, id',
        [payoutId],
      );
    const sendDirectly = (s: Seeded, operationId: string) =>
      runWithContext({ correlation_id: randomUUID() }, () =>
        callPaymentProvider(
          db(),
          fake.providers,
          {
            operation: 'createPayout',
            input: {
              operationId,
              payeeReference: `acct_${s.payeeOrganizationId.slice(0, 12)}`,
              amount: usd(8_700n),
            },
          },
          { correlationId: randomUUID(), cancellation: NEVER_CANCELLED },
        ),
      );

    test('a release whose after-commit step never ran: one PROVIDER_CALL_NOT_SENT item, nothing sent, the intent open', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      // within the margin the intent is left alone
      await sweepAt(60_000);
      expect(await itemsOf(s.payout.id)).toEqual([]);

      const summary = await sweepAt(PAST_MARGIN);
      expect(summary.outcomes.payout_item_provider_call_not_sent).toBeGreaterThanOrEqual(1);
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
        'PROVIDER_CALL_NOT_SENT',
      ]);
      expect((await intents(s.payout.id))[0]).toMatchObject({
        operationId: followUp.operationId,
        resolution: null,
      });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      // an intent with an item is not examined again
      await sweepAt(PAST_MARGIN * 2);
      expect(await itemsOf(s.payout.id)).toHaveLength(1);
    });

    test('an answered call with no Commerce step is applied from the record under the job actor', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      await sendDirectly(s, followUp.operationId);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      world.recorded.length = 0;

      const summary = await sweepAt(PAST_MARGIN);
      expect(summary.outcomes.payout_applied).toBeGreaterThanOrEqual(1);
      expect(fake.scripts.createPayout.callCount).toBe(1);
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASED');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
      expect(world.recorded.at(-1)?.actor).toEqual({
        type: 'system',
        id: COMMERCE_SYSTEM_ACTORS['commerce.reconcile-payments'],
      });
      expect(await itemsOf(s.payout.id)).toEqual([]);
    });

    test('a call still PENDING past the margin goes to a person; the intent stays open', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(
        succeed({
          status: 'PENDING',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      expect(await app.payoutCalls.advance(followUp)).toEqual({
        kind: 'WAITING',
        reason: 'PENDING',
      });
      const summary = await sweepAt(PAST_MARGIN);
      expect(summary.outcomes.payout_item_provider_outcome_unknown).toBeGreaterThanOrEqual(1);
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
        'PROVIDER_OUTCOME_UNKNOWN',
      ]);
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('FIX-COM-004: a release the sweep cannot advance gets one SWEEP_ADVANCE_FAILED item; one that could not be written is tried again', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(released('SUCCEEDED', 8_700n));
      await sendDirectly(s, followUp.operationId);
      const before = await payoutNow(s.payout.id);
      // nothing can be written with its event: neither the provider's answer nor the item
      const push = world.recorded.push.bind(world.recorded);
      world.recorded.push = () => {
        throw new Error('the outbox is down');
      };
      expect((await sweepAt(PAST_MARGIN)).outcomes).toMatchObject({
        payout_failed: expect.any(Number) as number,
        payout_handoff_failed: expect.any(Number) as number,
      });
      expect(await itemsOf(s.payout.id)).toEqual([]);

      // now only the answer cannot be applied: a person gets the release
      world.recorded.push = (...entries) => {
        if (entries.some(({ records }) => records.length > 0)) throw new Error('cannot be applied');
        return push(...entries);
      };
      const summary = await sweepAt(PAST_MARGIN);
      expect(summary.outcomes.payout_item_sweep_advance_failed).toBeGreaterThanOrEqual(1);
      expect(await itemsOf(s.payout.id)).toMatchObject([
        { kind: 'SWEEP_ADVANCE_FAILED', status: 'OPEN' },
      ]);
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
      expect(await payoutNow(s.payout.id)).toEqual(before);
      // it is out of the way of the others: not examined again, no second item, nothing sent
      expect((await sweepAt(PAST_MARGIN * 2)).outcomes.payout_failed).toBeUndefined();
      expect(await itemsOf(s.payout.id)).toHaveLength(1);
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('with no provider composed the sweep still runs: it reads only the call record', async () => {
      const s = await held();
      await release(s.payout.id);
      const without = composeFor(db(), world, undefined);
      const summary = await without.jobs.reconcilePayments({
        now: new Date(world.now.getTime() + PAST_MARGIN),
        batch: 1000,
      });
      expect(summary.outcomes.payout_item_provider_call_not_sent).toBeGreaterThanOrEqual(1);
      expect((await itemsOf(s.payout.id)).map((item) => item.kind)).toEqual([
        'PROVIDER_CALL_NOT_SENT',
      ]);
    });
  });

  describe('G-COM-005-9: a stuck payout never disappears', () => {
    const itemsOf = (payoutId: string) =>
      rows<{ id: string; kind: string; status: string; version: number }>(
        'SELECT id, kind, status, version FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY created_at, id',
        [payoutId],
      );
    const close = (s: Seeded, itemId: string | undefined) =>
      inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(STAFF),
          paymentId: s.payout.paymentId,
          reconciliationItemId: itemId,
          reason: 'checked on the provider side',
          expectedVersion: 1,
        }),
      );
    /** As an item closed before the refusal existed: closed by a person in the record itself. */
    const closedBefore = (itemId: string | undefined) =>
      inTx((tx) =>
        reconciliationRepository.resolveReconciliationItem(tx, {
          id: String(itemId),
          version: 1,
          resolvedByUserId: STAFF,
          resolvedAt: world.now,
        }),
      );
    const sweep = () => app.jobs.reconcilePayments({ now: world.now, batch: 1000 });
    const failed = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout');
    /** The ways a release request ends without moving the payout, each leaving the payout `RELEASE_PENDING`. */
    const WAYS = [
      ['not taken by the provider', 'PROVIDER_NOT_APPLIED'],
      ['refused by the provider', 'PROVIDER_NOT_APPLIED'],
      ['withheld at the last check', 'PROVIDER_CALL_NOT_SENT'],
      ['answered with another amount', 'PROVIDER_FACT_REFUSED'],
    ] as const;
    const stuck = async (way: (typeof WAYS)[number][0], from?: Seeded, asked = release) => {
      const s = from ?? (await held());
      const followUp = followUpOf(await asked(s.payout.id));
      if (way === 'withheld at the last check') await openClaim(s);
      fake.scripts.createPayout.script(
        way === 'not taken by the provider'
          ? failed()
          : way === 'refused by the provider'
            ? scriptedFailure(PROVIDER_REJECTED, 'createPayout')
            : released('SUCCEEDED', way === 'answered with another amount' ? 8_600n : 8_700n),
      );
      expect(await app.payoutCalls.advance(followUp)).toMatchObject({
        kind: 'RECONCILIATION',
        resolved: true,
      });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      return { s, followUp };
    };

    test.each(WAYS)('%s: the item cannot be closed and nothing is written', async (way, kind) => {
      const { s } = await stuck(way);
      const before = await itemsOf(s.payout.id);
      expect(before).toEqual([expect.objectContaining({ kind, status: 'OPEN' })]);
      const error = await appRejection(close(s, before[0]?.id));
      expect(error.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(error.details).toMatchObject({ reason: 'PAYOUT_STUCK' });
      expect(await itemsOf(s.payout.id)).toEqual(before);
    });

    test.each(WAYS)(
      '%s, its item closed before: the sweep shows it again, once, and that item stays open too',
      async (way, kind) => {
        const { s, followUp } = await stuck(way);
        const [first] = await itemsOf(s.payout.id);
        // shown already: nothing more is opened
        await sweep();
        expect(await itemsOf(s.payout.id)).toHaveLength(1);

        await closedBefore(first?.id);
        const calls = fake.scripts.createPayout.callCount;
        world.recorded.length = 0;
        const summary = await sweep();
        expect(summary.outcomes.payout_item_stuck_shown_again).toBeGreaterThanOrEqual(1);
        const items = await itemsOf(s.payout.id);
        const again = items.find((item) => item.status === 'OPEN');
        expect(items).toHaveLength(2);
        expect(again).toMatchObject({ kind });
        // a person is told, and the item names the same release
        expect(world.recorded.flatMap((r) => r.facts)).toContainEqual({
          kind: 'RECONCILIATION_ITEM_OPENED',
          reconciliationItemId: again?.id,
        });
        const [shown] = await rows<{ operation_id: string; same: boolean }>(
          `SELECT o.operation_id, i.difference_minor = f.difference_minor AS same
             FROM commerce.reconciliation_items i
             JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
             JOIN commerce.reconciliation_items f ON f.id = $2
            WHERE i.id = $1`,
          [again?.id, first?.id],
        );
        expect(shown).toEqual({ operation_id: followUp.operationId, same: true });
        // it asks the provider nothing and moves nothing
        expect(fake.scripts.createPayout.callCount).toBe(calls);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');

        await sweep();
        expect(await itemsOf(s.payout.id)).toHaveLength(2);
        expect((await appRejection(close(s, again?.id))).details).toMatchObject({
          reason: 'PAYOUT_STUCK',
        });
      },
    );

    test('a retry that was not taken is shown the same way', async () => {
      const s = await held();
      const first = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(released('DECLINED', 8_700n));
      expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
      await stuck('not taken by the provider', s, retry);
      const [item] = await itemsOf(s.payout.id);
      expect((await appRejection(close(s, item?.id))).details).toMatchObject({
        reason: 'PAYOUT_STUCK',
      });
      await closedBefore(item?.id);
      await sweep();
      expect((await itemsOf(s.payout.id)).map((i) => i.status).sort()).toEqual([
        'OPEN',
        'RESOLVED',
      ]);
    });

    test('a release handed over earlier shows nothing once a later release was asked', async () => {
      const { s, followUp } = await stuck('not taken by the provider');
      const [first] = await intents(s.payout.id);
      if (first === undefined) throw new Error('setup: no release');
      await inTx((tx) =>
        payoutReleaseIntentRepository.recordReleaseIntent(tx, {
          operationId: randomUUID(),
          payoutId: first.payoutId,
          amount: first.amount,
          payeeOrganizationId: first.payeeOrganizationId,
          provider: first.provider,
          payeeProviderReferenceId: first.payeeProviderReferenceId,
          rule: first.rule,
          askedByUserId: STAFF,
          askedAt: new Date(first.askedAt.getTime() + 1_000),
        }),
      );
      const [item] = await itemsOf(s.payout.id);
      // too busy proves nothing: it is undecided, and its item was closed before that was looked at
      await closedBefore(item?.id);
      const listed = await inTx((tx) =>
        payoutReleaseIntentRepository.listUnshownStuckReleases(tx, { limit: 1000 }),
      );
      expect(listed.map((one) => one.operationId)).not.toContain(followUp.operationId);
    });

    test('a payout already shown is not listed for the sweep', async () => {
      const { s, followUp } = await stuck('not taken by the provider');
      const listed = async () =>
        (
          await inTx((tx) =>
            payoutReleaseIntentRepository.listUnshownStuckReleases(tx, { limit: 1000 }),
          )
        ).map((one) => one.operationId);
      expect(await listed()).not.toContain(followUp.operationId);
      await closedBefore((await itemsOf(s.payout.id))[0]?.id);
      expect(await listed()).toContain(followUp.operationId);
    });

    test('several sweeps at once show it once', async () => {
      for (let round = 0; round < 5; round += 1) {
        const { s } = await stuck('not taken by the provider');
        await closedBefore((await itemsOf(s.payout.id))[0]?.id);
        await Promise.all([sweep(), sweep(), sweep(), sweep()]);
        expect((await itemsOf(s.payout.id)).map((item) => item.status).sort()).toEqual([
          'OPEN',
          'RESOLVED',
        ]);
      }
    });

    test('an item about an earlier release that is settled closes; the last one does not while it is undecided', async () => {
      const s = await held();
      const first = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(released('DECLINED', 8_700n));
      expect((await app.payoutCalls.advance(first)).kind).toBe('APPLIED');
      const { followUp } = await stuck('not taken by the provider', s, retry);
      const earlier = await inTx(async (tx) => {
        const item = await reconciliationRepository.createReconciliationItem(tx, {
          kind: 'PROVIDER_ANSWER_CONFLICT',
          paymentId: s.payout.paymentId,
          payoutId: s.payout.id,
          difference: usd(0n),
          detectedAt: world.now,
        });
        await reconciliationRepository.recordItemOperation(tx, item.id, first.operationId);
        return item.id;
      });
      expect((await close(s, earlier)).data.reconciliation_item.status).toBe('RESOLVED');

      const [last] = await rows<{ id: string }>(
        'SELECT reconciliation_item_id AS id FROM commerce.payout_release_intents WHERE operation_id = $1',
        [followUp.operationId],
      );
      const current = await payoutNow(s.payout.id);
      await inTx((tx) =>
        payoutRepository.savePayout(
          tx,
          testChange({
            id: current.id,
            version: current.version,
            from: 'RELEASE_PENDING',
            state: 'FAILED',
          }),
        ),
      );
      // the provider was too busy for it, so it is undecided still (G-COM-005-19)
      expect((await appRejection(close(s, last?.id))).details).toMatchObject({
        reason: 'PAYOUT_STUCK',
      });
      await closedBefore(last?.id);
      // the search itself leaves it out, not only the check under the lock
      const listed = await inTx((tx) =>
        payoutReleaseIntentRepository.listUnshownStuckReleases(tx, { limit: 1000 }),
      );
      expect(listed.map((one) => one.operationId)).not.toContain(followUp.operationId);
      await sweep();
      expect((await itemsOf(s.payout.id)).map((i) => i.status)).toEqual(['RESOLVED', 'RESOLVED']);
    });
  });

  describe('Part 8 (G-COM-002-8): a person reads or confirms a release call (ReconcilePayout)', () => {
    const reconcile = async (
      payoutId: string,
      operationId: string,
      action: 'READ' | 'CONFIRM',
      actor = STAFF,
    ): Promise<PayoutCommandResult> => {
      const current = await payoutNow(payoutId);
      return inTx((tx) =>
        app.commands.reconcilePayout(tx, {
          actor: person(actor),
          payoutId,
          operationId,
          action,
          reason: 'test reconcile',
          expectedVersion: current.version,
        }),
      );
    };
    const itemsOf = (payoutId: string) =>
      rows<{ kind: string; status: string; resolved_by_user_id: string | null }>(
        'SELECT kind, status, resolved_by_user_id FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY detected_at, id',
        [payoutId],
      );
    /** A release whose call ended unknown: one item, the intent open. */
    async function unknownRelease(): Promise<{ s: Seeded; operationId: string }> {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      await app.payoutCalls.advance(followUp);
      world.recorded.length = 0;
      return { s, operationId: followUp.operationId };
    }
    const providerShows = (status: 'SUCCEEDED' | 'DECLINED' | 'PENDING', reference: string) => {
      fake.scripts.getPayoutStatus.script(
        succeed({
          found: true,
          subject: 'PAYOUT_RELEASE',
          status,
          providerReference: reference,
          amount: usd(8_700n),
          occurredAt: PROVIDER_TIME,
        }),
      );
    };

    test('READ then CONFIRM: the provider shows the payout, a person confirms it, RELEASED under that person; nothing is sent again', async () => {
      const { s, operationId } = await unknownRelease();
      const reference = `po_${randomUUID().slice(0, 8)}`;

      const read = await reconcile(s.payout.id, operationId, 'READ');
      expect(read.outcome).toBe('unchanged');
      expect(read.followUp).toEqual({ operationId, read: true });
      providerShows('SUCCEEDED', reference);
      expect(
        await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF }),
      ).toMatchObject({ kind: 'RECONCILIATION', resolved: false });
      // a read-settled fact moves nothing until a person confirms it (PC-5a B)
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
      // FIX-OPSW-008: the staff view asks for the person's confirmation until it is given
      const answered = async () =>
        (await app.queries.getPayoutAsStaff(s.payout.id)).release_requests[0]?.provider_answer;
      const found = { status: 'CONFIRMED', amount: { amount_minor: 8_700, currency: 'USD' } };
      expect(await answered()).toEqual({ ...found, needs_confirmation: true });

      const confirmed = await reconcile(s.payout.id, operationId, 'CONFIRM');
      expect(confirmed).toMatchObject({ outcome: 'changed', data: { result: 'APPLIED' } });
      expect(await answered()).toEqual({ ...found, needs_confirmation: false });
      expect(await payoutNow(s.payout.id)).toMatchObject({
        state: 'RELEASED',
        providerPayoutReference: reference,
      });
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: 'APPLIED' });
      expect(await itemsOf(s.payout.id)).toEqual([
        { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED', resolved_by_user_id: STAFF },
      ]);
      expect(
        world.recorded.flatMap((entry) =>
          entry.records.map((record) => [record.operation, record.to, entry.actor.id]),
        ),
      ).toEqual([['confirmPayoutRelease', 'RELEASED', STAFF]]);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === s.payout.id && row.action.startsWith('payout.reconcile'),
      );
      expect(audit.map((row) => row.action)).toEqual([
        'payout.reconcile.read',
        'payout.reconcile.confirm',
      ]);
      // the confirmation names its person on the audit row; a read confirms nothing
      expect(audit[0]?.after_summary).not.toHaveProperty('confirmed_by_user_id');
      expect(audit[1]?.after_summary).toMatchObject({ confirmed_by_user_id: STAFF });
      expect(fake.scripts.createPayout.callCount).toBe(1);

      // settled: a second CONFIRM or READ is refused
      await expect(reconcile(s.payout.id, operationId, 'CONFIRM')).rejects.toMatchObject({
        code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
      });
    });

    test('READ of a declined payout, then CONFIRM: FAILED', async () => {
      const { s, operationId } = await unknownRelease();
      const read = await reconcile(s.payout.id, operationId, 'READ');
      providerShows('DECLINED', `po_${randomUUID().slice(0, 8)}`);
      await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      const confirmed = await reconcile(s.payout.id, operationId, 'CONFIRM');
      expect(confirmed.data.result).toBe('APPLIED');
      expect((await payoutNow(s.payout.id)).state).toBe('FAILED');
    });

    test('a read that settles nothing leaves the call unknown: CONFIRM is refused (OPEN), nothing moves', async () => {
      const { s, operationId } = await unknownRelease();
      const read = await reconcile(s.payout.id, operationId, 'READ');
      providerShows('PENDING', `po_${randomUUID().slice(0, 8)}`);
      await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      await expect(reconcile(s.payout.id, operationId, 'CONFIRM')).rejects.toMatchObject({
        code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        details: { reason: 'OPEN' },
      });
      // the provider cannot answer: the same
      const again = await reconcile(s.payout.id, operationId, 'READ');
      fake.scripts.getPayoutStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'));
      await app.payoutCalls.advance(followUpOf(again), { resolverUserId: STAFF });
      expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
      expect((await itemsOf(s.payout.id)).map((item) => item.status)).toEqual(['OPEN']);
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });

    test('a READ of a release never sent sends nothing: one PROVIDER_CALL_NOT_SENT item, the intent open', async () => {
      const s = await held();
      const followUp = followUpOf(await release(s.payout.id));
      const read = await reconcile(s.payout.id, followUp.operationId, 'READ');
      expect(
        await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF }),
      ).toMatchObject({ kind: 'RECONCILIATION', reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
      expect(fake.scripts.createPayout.callCount).toBe(0);
      expect(fake.scripts.getPayoutStatus.callCount).toBe(0);
      expect((await intents(s.payout.id))[0]).toMatchObject({ resolution: null });
    });

    test('refusals: another payout, a stale version, an unknown action, a call answered with nothing to confirm', async () => {
      const { s, operationId } = await unknownRelease();
      const other = await held();
      await expect(reconcile(other.payout.id, operationId, 'READ')).rejects.toMatchObject({
        code: 'COMMERCE_INTENT_NOT_FOUND',
      });
      await expect(
        inTx((tx) =>
          app.commands.reconcilePayout(tx, {
            actor: person(STAFF),
            payoutId: s.payout.id,
            operationId,
            action: 'READ',
            reason: 'test reconcile',
            expectedVersion: 1,
          }),
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      await expect(
        reconcile(s.payout.id, operationId, 'SET' as unknown as 'READ'),
      ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID' });

      // a member of the company being paid is refused before anything is read or written
      const member = randomUUID();
      world.memberships.set(member, [s.payeeOrganizationId]);
      await expect(reconcile(s.payout.id, operationId, 'READ', member)).rejects.toMatchObject({
        code: 'COMMERCE_ACTOR_NOT_PERMITTED',
      });

      // a pending call holds no fact to confirm
      const pending = await held();
      const followUp = followUpOf(await release(pending.payout.id));
      fake.scripts.createPayout.script(
        succeed({
          status: 'PENDING',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      await app.payoutCalls.advance(followUp);
      await expect(
        reconcile(pending.payout.id, followUp.operationId, 'CONFIRM'),
      ).rejects.toMatchObject({
        code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        details: { reason: 'NOTHING_TO_CONFIRM' },
      });
    });

    test('FIX-COM-005 Part 2: two staff confirming one read-settled release at once apply it once', async () => {
      const { s, operationId } = await unknownRelease();
      const read = await reconcile(s.payout.id, operationId, 'READ');
      providerShows('SUCCEEDED', `po_${randomUUID().slice(0, 8)}`);
      await app.payoutCalls.advance(followUpOf(read), { resolverUserId: STAFF });

      const settled = await Promise.allSettled([
        reconcile(s.payout.id, operationId, 'CONFIRM', STAFF),
        reconcile(s.payout.id, operationId, 'CONFIRM', OTHER_STAFF),
      ]);
      expect(settled.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
      expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'RELEASED' });
      expect(
        world.recorded.flatMap((entry) => entry.records.map((record) => record.operation)),
      ).toEqual(['confirmPayoutRelease']);
      const items = await itemsOf(s.payout.id);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' });
      expect(fake.scripts.createPayout.callCount).toBe(1);
    });
  });

  describe('Part 9: the EvaluatePayouts job', () => {
    const JOB_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.reconcile-payments'];
    const runJob = (batch = 500) => app.jobs.evaluatePayouts({ batch });
    const waiting = async (): Promise<number> =>
      Number(
        (
          await rows<{ n: string }>(
            "SELECT count(*)::text AS n FROM commerce.payouts WHERE state = 'NOT_ELIGIBLE'",
          )
        )[0]?.n,
      );
    const movesOf = (payoutId: string) =>
      world.recorded.flatMap((entry) =>
        entry.records
          .filter((record) => record.aggregateId === payoutId)
          .map((record) => [record.operation, record.to, entry.actor.type, entry.actor.id]),
      );

    test('an eligible payout is held for a person: NOT_ELIGIBLE -> ELIGIBLE -> HOLD under the job actor, one audit row, nothing released', async () => {
      const s = await favourable();
      const summary = await runJob();
      expect(summary.outcomes.evaluation_held).toBe(1);
      expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'HOLD', version: 3 });
      expect(movesOf(s.payout.id)).toEqual([
        ['markPayoutEligible', 'ELIGIBLE', 'system', JOB_ACTOR],
        ['placePayoutHold', 'HOLD', 'system', JOB_ACTOR],
      ]);
      const audit = (await readAuditEvents(db(), { actorId: JOB_ACTOR })).filter(
        (row) => row.resource_id === s.payout.id,
      );
      expect(audit.map((row) => row.action)).toEqual(['payout.eligibility.evaluate']);
      // the job never releases: no intent, no provider call
      expect(await intents(s.payout.id)).toEqual([]);
      expect(fake.scripts.createPayout.callCount).toBe(0);

      // held payouts are not looked at again
      world.recorded.length = 0;
      expect((await runJob()).outcomes.evaluation_held).toBeUndefined();
      expect(movesOf(s.payout.id)).toEqual([]);
    });

    test('not eligible: nothing moves, nothing is audited, the reasons are counted', async () => {
      const s = await seedPayout();
      world.policies.set(RULE_POLICY, { version: 1, values: TEST_RULE });
      world.risk.set(s.payeeOrganizationId, 'CLEAR');
      await recordPayee(s);
      // the work is not known complete
      const summary = await runJob();
      expect(summary.outcomes.evaluation_reason_work_completion_unknown).toBeGreaterThanOrEqual(1);
      expect(summary.outcomes.evaluation_held).toBeUndefined();
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
      expect(world.recorded).toEqual([]);
      expect(
        (await readAuditEvents(db(), { actorId: JOB_ACTOR })).filter(
          (row) => row.resource_id === s.payout.id,
        ),
      ).toEqual([]);
    });

    test('no active release rule: every other input holds and still nothing is eligible (fail closed)', async () => {
      const s = await favourable();
      world.policies.delete(RULE_POLICY);
      const summary = await runJob();
      expect(summary.outcomes.evaluation_reason_release_rule_unconfigured).toBe(1);
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
      expect(world.recorded).toEqual([]);
    });

    test('G-COM-004-11: a payout that waits for the review period leaves no decision record; a new rule version counts on the next run', async () => {
      const s = await favourable();
      world.policies.set(RULE_POLICY, {
        version: 1,
        values: { requireCustomerSignoff: false, reviewPeriodSeconds: 86_400 },
      });
      for (let look = 0; look < 3; look += 1) {
        const waiting = await runJob();
        expect(waiting.outcomes.evaluation_reason_review_period_not_elapsed).toBe(1);
        expect(waiting.outcomes.evaluation_held).toBeUndefined();
      }
      expect(world.decisions).toEqual([]);
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');

      world.policies.set(RULE_POLICY, { version: 2, values: TEST_RULE });
      expect((await runJob()).outcomes.evaluation_held).toBe(1);
      // the payout that is held has its recorded decision, one
      expect(world.decisions).toEqual([RULE_POLICY]);
      expect((await payoutNow(s.payout.id)).state).toBe('HOLD');
    });

    test('G-COM-004-11: the preview says yes and the recorded answer says not yet: the payout stays', async () => {
      const s = await favourable();
      // a version with a longer period becomes active between the two questions
      world.beforeDecision = () => {
        world.policies.set(RULE_POLICY, {
          version: 2,
          values: { requireCustomerSignoff: false, reviewPeriodSeconds: 86_400 },
        });
      };
      const summary = await runJob();
      expect(world.decisions).toEqual([RULE_POLICY]);
      expect(summary.outcomes.evaluation_reason_review_period_not_elapsed).toBe(1);
      expect(summary.outcomes.evaluation_held).toBeUndefined();
      expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'NOT_ELIGIBLE', version: 1 });
      expect(world.recorded).toEqual([]);
    });

    test('a risk hold that cannot be read (as with no risk port composed): nothing is eligible', async () => {
      const s = await favourable();
      world.risk.delete(s.payeeOrganizationId);
      const summary = await runJob();
      expect(summary.outcomes.evaluation_held).toBeUndefined();
      expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
    });

    test('batches walk every waiting payout and start again from the first; a stop asked before the run does nothing', async () => {
      await seedPayout();
      await seedPayout();
      const total = await waiting();
      expect(total).toBeGreaterThanOrEqual(2);
      let examined = 0;
      for (let run = 0; run < total; run += 1) {
        const summary = await runJob(1);
        expect(summary.examined).toBe(1);
        examined += summary.examined;
      }
      expect(examined).toBe(total);
      // the end: an empty batch, then the walk starts again
      expect((await runJob(1)).examined).toBe(0);
      expect((await runJob(1)).examined).toBe(1);
      expect(await app.jobs.evaluatePayouts({ shouldStop: () => true })).toMatchObject({
        examined: 0,
        interrupted: true,
      });
    });

    test('FIX-COM-005 Part 2: two replicas evaluating at once hold a payout once', async () => {
      const s = await favourable();
      const replica = composeFor(db(), world, fake.providers);
      const [first, second] = await Promise.all([
        app.jobs.evaluatePayouts({ batch: 500 }),
        replica.jobs.evaluatePayouts({ batch: 500 }),
      ]);
      expect((first.outcomes.evaluation_held ?? 0) + (second.outcomes.evaluation_held ?? 0)).toBe(
        1,
      );
      expect(
        (first.outcomes.evaluation_failed ?? 0) + (second.outcomes.evaluation_failed ?? 0),
      ).toBe(0);
      expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'HOLD', version: 3 });
      expect(movesOf(s.payout.id).map((move) => move[1])).toEqual(['ELIGIBLE', 'HOLD']);
      const audit = (await readAuditEvents(db(), { actorId: JOB_ACTOR })).filter(
        (row) => row.resource_id === s.payout.id,
      );
      expect(audit).toHaveLength(1);
      expect(await intents(s.payout.id)).toEqual([]);
    });

    test('FIX-COM-005 Part 2: the job and a person evaluating at once hold a payout once', async () => {
      const s = await favourable();
      const settled = await Promise.allSettled([runJob(), evaluate(s.payout.id)]);
      expect(settled[0].status).toBe('fulfilled');
      expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'HOLD', version: 3 });
      expect(movesOf(s.payout.id).map((move) => move[1])).toEqual(['ELIGIBLE', 'HOLD']);
      // one evaluation moved it: one audit row that reports the hold, whoever wrote it
      const moved = [
        ...(await readAuditEvents(db(), { actorId: JOB_ACTOR })),
        ...(await readAuditEvents(db(), { actorId: STAFF })),
      ].filter(
        (row) =>
          row.resource_id === s.payout.id &&
          row.action === 'payout.eligibility.evaluate' &&
          (row.after_summary as { state?: string } | null)?.state === 'HOLD',
      );
      expect(moved).toHaveLength(1);
      expect(fake.scripts.createPayout.callCount).toBe(0);
    });

    describe('FIX-COM-004: an evaluation that keeps failing reaches a person', () => {
      const start = Date.parse('2026-11-27T10:00:00.000Z');
      // the payouts earlier tests left waiting have a known reason, so only this test's can fail
      beforeEach(async () => {
        const left = await rows<{ work_order_id: string }>(
          `SELECT p.work_order_id FROM commerce.payouts o JOIN commerce.payments p ON p.id = o.payment_id
            WHERE o.state = 'NOT_ELIGIBLE'`,
        );
        for (const row of left) world.claims.set(row.work_order_id, 'OPEN');
      });
      const lookAt = (minutes: number, application: CommerceApplication = app) => {
        world.now = new Date(start + minutes * 60_000);
        return application.jobs.evaluatePayouts({ batch: 500 });
      };
      /** Looks half an hour apart, the first one `from` minutes after the start. */
      const looks = async (n: number, from = 0, application: CommerceApplication = app) => {
        for (let i = 0; i < n; i += 1) await lookAt(from + i * 30, application);
      };
      const alertsOf = (payoutId: string) =>
        rows<{
          id: string;
          kind: string;
          status: string;
          version: number;
          payment_id: string;
          difference_minor: string;
        }>(
          `SELECT id, kind, status, version, payment_id, difference_minor::text AS difference_minor
             FROM commerce.reconciliation_items WHERE payout_id = $1 ORDER BY detected_at, id`,
          [payoutId],
        );
      /** Trust & Risk's answer about the rule cannot be used, so the evaluation throws. */
      const breakRule = () => world.decisionOverrides.set(RULE_POLICY, { policyName: 'other' });
      const mendRule = () => world.decisionOverrides.delete(RULE_POLICY);
      const close = async (s: Seeded, actor = STAFF) => {
        const open = (await alertsOf(s.payout.id)).find((item) => item.status === 'OPEN');
        if (open === undefined) throw new Error('no open item');
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(actor),
            paymentId: s.payout.paymentId,
            reconciliationItemId: open.id,
            expectedVersion: open.version,
            reason: 'looked at it',
          }),
        );
      };

      test('the fifth counted failure in a row opens one item naming the payout; nothing moves and nothing is sent', async () => {
        const s = await favourable();
        breakRule();
        await looks(4);
        expect(await alertsOf(s.payout.id)).toEqual([]);
        world.recorded.length = 0;
        const summary = await lookAt(120);
        expect(summary.outcomes).toMatchObject({ evaluation_failed: 1, evaluation_item_opened: 1 });
        const [item, ...others] = await alertsOf(s.payout.id);
        expect(others).toEqual([]);
        expect(item).toMatchObject({
          kind: 'SWEEP_ADVANCE_FAILED',
          status: 'OPEN',
          payment_id: s.payout.paymentId,
          difference_minor: '0',
        });
        // no request is behind it: only the item's own payout says what it is about
        const { reconciliation_items: read } = await app.queries.getPaymentAsStaff(
          s.payout.paymentId,
        );
        expect(read.map((i) => [i.id, i.about])).toEqual([[item?.id, 'PAYOUT']]);
        expect(world.recorded.map((entry) => [entry.records, entry.facts, entry.actor.id])).toEqual(
          [
            [
              [],
              [{ kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item?.id }],
              JOB_ACTOR,
            ],
          ],
        );
        expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'NOT_ELIGIBLE', version: 1 });
        expect(await intents(s.payout.id)).toEqual([]);
        expect(fake.scripts.createPayout.callCount).toBe(0);

        // the next runs still try, and open no second item
        expect((await lookAt(150)).outcomes).toMatchObject({
          evaluation_failed: 1,
          evaluation_already_with_person: 1,
        });
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      test('a short outage: many failures inside half an hour count once', async () => {
        const s = await favourable();
        breakRule();
        for (let minutes = 0; minutes < 30; minutes += 5) await lookAt(minutes);
        await looks(3, 30);
        expect(await alertsOf(s.payout.id)).toEqual([]);
        await lookAt(120);
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      test('one look that gets its answer starts the count again', async () => {
        const s = await favourable();
        breakRule();
        await looks(4);
        // an answer that is "no": the payee is blocked
        mendRule();
        world.risk.set(s.payeeOrganizationId, 'BLOCKED');
        await lookAt(120);
        world.risk.set(s.payeeOrganizationId, 'CLEAR');
        breakRule();
        await looks(4, 150);
        expect(await alertsOf(s.payout.id)).toEqual([]);
        await lookAt(270);
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      test('G-COM-004-11: a preview that keeps failing reaches a person too, holds nothing and leaves no decision record', async () => {
        const s = await favourable();
        world.previewFails = true;
        await looks(4);
        expect(await alertsOf(s.payout.id)).toEqual([]);
        expect((await lookAt(120)).outcomes).toMatchObject({
          evaluation_failed: 1,
          evaluation_item_opened: 1,
        });
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
        expect(world.decisions).toEqual([]);
        expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
        world.previewFails = false;
        expect((await lookAt(150)).outcomes.evaluation_held).toBe(1);
        expect(world.decisions).toEqual([RULE_POLICY]);
      });

      test('a good evaluation later holds the payout and leaves the item open for a person', async () => {
        const s = await favourable();
        breakRule();
        await looks(5);
        mendRule();
        expect((await lookAt(150)).outcomes.evaluation_held).toBe(1);
        expect((await payoutNow(s.payout.id)).state).toBe('HOLD');
        expect(await alertsOf(s.payout.id)).toMatchObject([{ status: 'OPEN' }]);
        // it is no dispute: it stops no release, and closing it needs no second person
        await close(s);
        await release(s.payout.id, STAFF);
        expect((await payoutNow(s.payout.id)).state).toBe('RELEASE_PENDING');
      });

      test('closed while it still fails: the next look opens one again', async () => {
        const s = await favourable();
        breakRule();
        await looks(5);
        await close(s);
        await lookAt(125);
        expect((await alertsOf(s.payout.id)).map((item) => item.status).sort()).toEqual([
          'OPEN',
          'RESOLVED',
        ]);
        expect((await payoutNow(s.payout.id)).state).toBe('NOT_ELIGIBLE');
      });

      test.each(['the claims', 'the risk hold'])(
        'only an answer about %s is missing, on every look: one item',
        async (what) => {
          const s = await favourable();
          if (what === 'the claims') world.claims.set(s.workOrderId, 'UNKNOWN');
          else world.risk.delete(s.payeeOrganizationId);
          await looks(4);
          expect(await alertsOf(s.payout.id)).toEqual([]);
          await lookAt(120);
          expect(await alertsOf(s.payout.id)).toHaveLength(1);
        },
      );

      test('a payout that waits for a known reason never opens one: the work, or the rule', async () => {
        const working = await seedPayout();
        await recordPayee(working);
        const noRule = await favourable();
        world.policies.delete(RULE_POLICY);
        // the risk answer is missing too, but the unfinished work already explains the wait
        await looks(8);
        expect(await alertsOf(working.payout.id)).toEqual([]);
        expect(await alertsOf(noRule.payout.id)).toEqual([]);
      });

      test('G-COM-002-31: the count survives a restart: a worker that restarts before every look still tells a person', async () => {
        const s = await favourable();
        breakRule();
        const restarted = () => composeFor(db(), world, fake.providers);
        for (let i = 0; i < 4; i += 1) await lookAt(i * 30, restarted());
        expect(await alertsOf(s.payout.id)).toEqual([]);
        await lookAt(120, restarted());
        expect(await alertsOf(s.payout.id)).toMatchObject([{ status: 'OPEN' }]);
        // and says it once, whoever looks next
        await lookAt(150, restarted());
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
        expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'NOT_ELIGIBLE', version: 1 });
        expect(await intents(s.payout.id)).toEqual([]);
      });

      /** A database on which every statement that names `broken` fails. */
      const failingOn = (broken: string): Database =>
        Object.freeze({
          ...db(),
          transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
            db().transaction((tx) =>
              work({
                ...tx,
                query: (sql: string, params?: readonly unknown[]) =>
                  sql.includes(broken)
                    ? Promise.reject(new Error('the database failed'))
                    : tx.query(sql, params as never),
              } as Transaction),
            ),
        });

      test('G-COM-002-31: a count that cannot be written never stops the evaluation of a payout', async () => {
        const s = await favourable();
        const noCount = composeFor(failingOn('commerce.check_failures'), world, fake.providers);
        const { outcomes } = await lookAt(0, noCount);
        expect(outcomes.evaluation_failed).toBeUndefined();
        expect(outcomes.evaluation_held).toBe(1);
        expect(await payoutNow(s.payout.id)).toMatchObject({ state: 'HOLD', version: 3 });
        expect(movesOf(s.payout.id).map((move) => move[1])).toEqual(['ELIGIBLE', 'HOLD']);
        // held for a person as always: nothing is sent
        expect(await intents(s.payout.id)).toEqual([]);
        // and it is said, for this payout and for every other one that got its answer
        expect(outcomes.evaluation_count_not_cleared).toBeGreaterThan(0);
      });

      test('two replicas share the count, and at the limit open one item', async () => {
        const s = await favourable();
        const replica = composeFor(db(), world, fake.providers);
        breakRule();
        // the same failure seen by both within half an hour counts once
        for (const minutes of [0, 30, 60, 90]) {
          await lookAt(minutes);
          await lookAt(minutes + 1, replica);
        }
        expect(await alertsOf(s.payout.id)).toEqual([]);
        const both = await Promise.all([lookAt(120), lookAt(120, replica)]);
        const total = (key: string) =>
          both.reduce((sum, { outcomes }) => sum + (outcomes[key] ?? 0), 0);
        expect(total('evaluation_failed')).toBe(2);
        expect(total('evaluation_item_opened')).toBe(1);
        expect(total('evaluation_already_with_person')).toBe(1);
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      /**
       * `write` runs while the payment is locked, and is committed only once the look waits for that
       * lock: seen in the database, never assumed after some time (review of #818).
       */
      const lookDuring = async (s: Seeded, write: (tx: Transaction) => Promise<unknown>) => {
        let written: () => void = () => undefined;
        const isWritten = new Promise<void>((resolve) => {
          written = resolve;
        });
        let commit: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => {
          commit = resolve;
        });
        const other = inTx(async (tx) => {
          await paymentRepository.lockPayment(tx, s.payout.paymentId);
          await write(tx);
          written();
          await mayCommit;
        });
        await isWritten;
        breakRule();
        const looking = lookAt(120);
        try {
          await vi.waitFor(
            async () => {
              const { rows } = await inTx((tx) =>
                tx.query<{ n: number }>(
                  `SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'`,
                ),
              );
              expect(rows[0]?.n).toBe(1);
            },
            { timeout: 10_000 },
          );
        } finally {
          commit();
        }
        await other;
        return (await looking).outcomes;
      };

      test('another replica is just writing the item: the look waits for it and opens no second one', async () => {
        const s = await favourable();
        breakRule();
        await looks(4);
        const outcomes = await lookDuring(s, (tx) =>
          reconciliationRepository.createReconciliationItem(tx, {
            kind: 'SWEEP_ADVANCE_FAILED',
            paymentId: s.payout.paymentId,
            payoutId: s.payout.id,
            difference: usd(0n),
            detectedAt: world.now,
          }),
        );
        expect(outcomes).toMatchObject({ evaluation_failed: 1, evaluation_already_with_person: 1 });
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      test('the payout is held just as the look gives up on it: no item', async () => {
        const s = await favourable();
        breakRule();
        await looks(4);
        mendRule();
        const outcomes = await lookDuring(s, (tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: person(STAFF),
            payoutId: s.payout.id,
            expectedVersion: 1,
          }),
        );
        expect(outcomes).toMatchObject({ evaluation_failed: 1, evaluation_already_evaluated: 1 });
        expect((await payoutNow(s.payout.id)).state).toBe('HOLD');
        expect(await alertsOf(s.payout.id)).toEqual([]);
      });

      test('an item that could not be written is counted, leaves nothing, and is tried on the next look', async () => {
        const s = await favourable();
        breakRule();
        await looks(4);
        const push = world.recorded.push.bind(world.recorded);
        world.recorded.push = () => {
          throw new Error('the outbox is down');
        };
        expect((await lookAt(120)).outcomes).toMatchObject({
          evaluation_failed: 1,
          evaluation_handoff_failed: 1,
        });
        expect(await alertsOf(s.payout.id)).toEqual([]);
        world.recorded.push = push;
        // the count was committed on its own: the lost item did not take it along
        expect(
          await rows('SELECT failures FROM commerce.check_failures WHERE payout_id = $1', [
            s.payout.id,
          ]),
        ).toEqual([{ failures: 5 }]);
        await lookAt(125);
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });

      test('G-COM-002-31: a page without a fault says nothing of the others: only a whole walk in which each failure reached a person is clean', async () => {
        await favourable();
        const s = await favourable();
        breakRule();
        await looks(4);
        // one payout to a page, the last page empty
        const pages = (await waiting()) + 1;
        const walk = async (application: CommerceApplication) => {
          const runs = [];
          for (let i = 0; i < pages; i += 1) {
            runs.push(await application.jobs.evaluatePayouts({ batch: 1 }));
          }
          return runs;
        };
        const worker = composeFor(db(), world, fake.providers);
        world.now = new Date(start + 120 * 60_000);
        const push = world.recorded.push.bind(world.recorded);
        world.recorded.push = () => {
          throw new Error('the outbox is down');
        };
        const broken = await walk(worker);
        world.recorded.push = push;
        const lost = broken.map((run) => run.outcomes.evaluation_handoff_failed ?? 0);
        expect(lost).toContain(1);
        expect(lost).toContain(0);
        expect(broken.at(-1)).toMatchObject({ examined: 0, outcomes: {} });
        expect(broken.map((run) => run.walkedClean)).not.toContain(true);
        // the next walk can write every item: clean, and said at its end only
        const mended = await walk(worker);
        expect(mended.map((run) => run.walkedClean)).toEqual([
          ...Array.from({ length: pages - 1 }, () => false),
          true,
        ]);
        expect(await alertsOf(s.payout.id)).toHaveLength(1);
      });
    });
  });

  describe('G-COM-005-28: the payout after a refund that took nothing', () => {
    const HOW = ['never sent', 'declined', 'rejected'] as const;
    beforeEach(() => {
      // the refund goes to the provider that the seeded payment names
      fake = createScriptedPaymentProvider({ provider: PROVIDER });
      app = composeFor(db(), world, fake.providers);
    });
    const charged = async () =>
      favourable(await seedPayout({ chargeReference: `ch_${randomUUID().slice(0, 8)}` }));
    interface AskedRefund {
      readonly refundId: string;
      readonly operationId: string;
    }
    const paymentVersion = async (s: Seeded) =>
      (await app.queries.getPaymentAsStaff(s.payout.paymentId)).version;
    const askRefund = async (s: Seeded): Promise<AskedRefund> => {
      world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
      const expectedVersion = await paymentVersion(s);
      await inTx((tx) => seenUnpaid(tx, s.payout.paymentId));
      const asked = await inTx((tx) =>
        app.commands.refundPayment(tx, {
          actor: person(STAFF),
          paymentId: s.payout.paymentId,
          expectedVersion,
          amount: { amount_minor: 500, currency: 'USD' },
          reason: 'by mistake',
        }),
      );
      return {
        refundId: String(asked.data.refund_id),
        operationId: asked.followUp?.operationId ?? '',
      };
    };
    const refundAnswer = (status: 'SUCCEEDED' | 'DECLINED' | 'PENDING', reference?: string) =>
      succeed({
        status,
        providerReference:
          reference ?? (status === 'DECLINED' ? null : `re_${randomUUID().slice(0, 8)}`),
        amount: status === 'SUCCEEDED' ? usd(500n) : null,
        occurredAt: PROVIDER_TIME,
      });
    /** The refund's request is closed: Fixora stopped it unsent, or the provider said no. */
    const tookNothing = async (
      s: Seeded,
      how: (typeof HOW)[number],
      reference?: string,
    ): Promise<AskedRefund> => {
      const asked = await askRefund(s);
      if (how === 'never sent') {
        const itemId = randomUUID();
        await rows(
          `INSERT INTO commerce.reconciliation_items
             (id, kind, payment_id, currency, difference_minor, detected_at)
           VALUES ($1, 'PROVIDER_CALL_NOT_SENT', $2, 'USD', 0, $3)`,
          [itemId, s.payout.paymentId, world.now],
        );
        await rows(
          `UPDATE commerce.provider_call_intents
              SET resolution = 'RECONCILIATION', resolved_at = $3, reconciliation_item_id = $2
            WHERE operation_id = $1`,
          [asked.operationId, itemId, world.now],
        );
      } else {
        fake.scripts.refund.script(
          how === 'declined'
            ? refundAnswer('DECLINED', reference)
            : scriptedFailure(PROVIDER_REJECTED, 'refund'),
        );
        await app.providerCalls.advance({ operationId: asked.operationId, read: false });
      }
      return asked;
    };
    const withdraw = async (s: Seeded, { refundId }: AskedRefund) => {
      const expectedVersion = await paymentVersion(s);
      await inTx((tx) =>
        app.commands.withdrawUnsentRefund(tx, {
          actor: person(STAFF),
          paymentId: s.payout.paymentId,
          refundId,
          expectedVersion,
          reason: 'the customer agreed to none',
        }),
      );
    };
    interface Reported {
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      readonly reference?: string | null;
      /** The report names no request of Fixora's. */
      readonly named?: false;
      readonly beforeCommit?: () => Promise<void>;
    }
    const reported = async ({ operationId }: AskedRefund, over: Reported = {}) => {
      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: 'REFUND',
          outcome: over.outcome ?? 'CONFIRMED',
          providerReference:
            over.reference === undefined ? `re_${randomUUID().slice(0, 8)}` : over.reference,
          amount: usd(500n),
          ...(over.named === false ? {} : { operationId }),
          occurredAt: PROVIDER_TIME,
        }),
      );
      await inTx(async (tx) => {
        // the sweep joins a report only through its receipt
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
        await app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        );
        await over.beforeCommit?.();
      });
    };
    const sweepReports = () =>
      app.jobs.reconcileProviderFacts({
        now: new Date(world.now.getTime() + 7_200_000),
        factBatch: 1000,
      });
    const refundOf = async (s: Seeded, { refundId }: AskedRefund) =>
      (await app.queries.getPaymentAsStaff(s.payout.paymentId)).refunds.find(
        (refund) => refund.id === refundId,
      );
    /** A person looked at everything that is open about the payment, and closed it. */
    const lookedAt = async (s: Seeded, by = STAFF) => {
      for (const item of (await app.queries.getPaymentAsStaff(s.payout.paymentId))
        .reconciliation_items) {
        if (item.status !== 'OPEN') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(by),
            paymentId: s.payout.paymentId,
            reconciliationItemId: item.id,
            reason: 'nothing was paid',
            expectedVersion: item.version,
          }),
        );
      }
    };
    const readRefund = async (s: Seeded, refund: AskedRefund, shown: object | 'BUSY') => {
      const expectedVersion = await paymentVersion(s);
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: s.payout.paymentId,
          operationId: refund.operationId,
          action: 'READ',
          reason: 'was it paid after all',
          expectedVersion,
        }),
      );
      fake.scripts.getPaymentStatus.script(
        shown === 'BUSY'
          ? scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus')
          : succeed(shown as never),
      );
      await app.providerCalls.advance(
        { operationId: refund.operationId, read: true },
        { resolverUserId: STAFF },
      );
    };
    const shows = (
      status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
      reference: string,
      minor = 500n,
    ) => ({
      found: true,
      subject: 'REFUND',
      status,
      providerReference: reference,
      amount: usd(minor),
      occurredAt: PROVIDER_TIME,
    });
    /** `work` runs to its end inside its transaction, which commits only at `commit`. */
    const uncommitted = async (work: (beforeCommit: () => Promise<void>) => Promise<unknown>) => {
      let ready: () => void = () => undefined;
      let open: () => void = () => undefined;
      const done = new Promise<void>((resolve) => (ready = resolve));
      const gate = new Promise<void>((resolve) => (open = resolve));
      const running = work(async () => {
        ready();
        await gate;
      });
      await done;
      return async () => {
        open();
        await running;
      };
    };
    const shortly = () => new Promise((resolve) => setTimeout(resolve, 200));
    /** Released by a person and not sent yet. */
    const releasedAfter = async (how: (typeof HOW)[number], by = OTHER_STAFF) => {
      const s = await charged();
      const refund = await tookNothing(s, how);
      await lookedAt(s);
      await evaluate(s.payout.id);
      return { s, refund, asked: followUpOf(await release(s.payout.id, by)) };
    };
    const SECOND_PERSON = { details: { precondition: 'SECOND_PERSON_NEEDED' } };
    const NOT_SENT = { reconciliationKind: 'PROVIDER_CALL_NOT_SENT' };
    const reasonsNow = async (s: Seeded) => (await evaluate(s.payout.id)).data.eligibility?.reasons;
    const payoutCalls = () => fake.scripts.createPayout.callCount;
    const paidOnce = async (s: Seeded, by = OTHER_STAFF) => {
      const before = payoutCalls();
      const asked = followUpOf(await release(s.payout.id, by));
      fake.scripts.createPayout.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: `po_${randomUUID().slice(0, 8)}`,
          amount: s.payout.amount,
          occurredAt: PROVIDER_TIME,
        }),
      );
      expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
      expect(payoutCalls()).toBe(before + 1);
    };

    test.each(HOW)(
      '%s: refused while its alert is open; once a person closed it, paid in full, once, and the refund stays as it was',
      async (how) => {
        const s = await charged();
        const refund = await tookNothing(s, how);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        const before = await refundOf(s, refund);
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual([]);
        await paidOnce(s);
        // nobody withdrew it (C-20, adopted by the lead: a refund that was sent never is). It is only not
        // promised any more, because a person closed its item (G-COM-002-16)
        expect(before?.not_paid).toBe('OWED');
        expect(await refundOf(s, refund)).toEqual({ ...before, not_paid: 'CLOSED' });
      },
    );

    test('G-COM-005-42: made by hand, recorded, failed there and taken back: paid in full, once, unless it is called paid once more', async () => {
      const s = await charged();
      const refund = await tookNothing(s, 'declined', 're_declined');
      const byHand = (status: 'SUCCEEDED' | 'DECLINED') => [
        { providerReference: 're_by_hand', status, amount: usd(500n) },
      ];
      const look = async (status: 'SUCCEEDED' | 'DECLINED') => {
        fake.scripts.listRefunds.script(succeed({ complete: true, refunds: byHand(status) }));
        await readRefund(s, refund, shows('DECLINED', 're_declined'));
        return app.queries.getPaymentAsStaff(s.payout.paymentId);
      };
      const settle = async (
        action: 'RECORD_FOUND_REFUND' | 'TAKE_BACK_FOUND_REFUND',
        by: string,
        named: { readonly id: string; readonly operation_id: string } | undefined,
      ) => {
        const expectedVersion = await paymentVersion(s);
        await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(by),
            paymentId: s.payout.paymentId,
            operationId: named?.operation_id,
            action,
            reason: 'seen at the provider',
            expectedVersion,
            providerReadId: named?.id,
          }),
        );
      };
      await settle(
        'RECORD_FOUND_REFUND',
        randomUUID(),
        (await look('SUCCEEDED')).found_refunds?.[0],
      );
      expect(await reasonsNow(s)).toEqual(['PAYMENT_NOT_CAPTURED', 'REFUND_RECORDED']);
      await settle(
        'TAKE_BACK_FOUND_REFUND',
        randomUUID(),
        (await look('DECLINED')).failed_found_refunds?.[0],
      );
      // what it had covered is owed again, and a person closes that as not owed
      expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      await lookedAt(s);
      expect(await reasonsNow(s)).toEqual([]);
      await reported(refund, { reference: 're_by_hand', named: false });
      await expect(release(s.payout.id)).rejects.toMatchObject({
        details: { reasons: ['REFUND_RECORDED'] },
      });
      await look('DECLINED');
      await lookedAt(s);
      await paidOnce(s);
    });

    test('never sent and withdrawn: paid in full, once', async () => {
      const s = await charged();
      await withdraw(s, await tookNothing(s, 'never sent'));
      expect(await reasonsNow(s)).toEqual([]);
      await paidOnce(s);
    });

    test.each(HOW)(
      '%s, then reported as paid: refused at the press and before the send, also once the alert is closed',
      async (how) => {
        const pressed = await charged();
        const first = await tookNothing(pressed, how);
        await lookedAt(pressed);
        await evaluate(pressed.payout.id);
        await reported(first);
        const refused = { details: { reasons: ['REFUND_RECORDED'] } };
        await expect(release(pressed.payout.id)).rejects.toMatchObject(refused);
        await sweepReports();
        await lookedAt(pressed);
        await expect(release(pressed.payout.id)).rejects.toMatchObject(refused);

        const { refund, asked } = await releasedAfter(how);
        await reported(refund);
        const before = payoutCalls();
        expect(await app.payoutCalls.advance(asked)).toMatchObject(NOT_SENT);
        expect(payoutCalls()).toBe(before);
      },
    );

    test.each(HOW)(
      '%s, and the alert closed before a report said "declined" as well: its own alert is closed, then paid',
      async (how) => {
        const s = await charged();
        const refund = await tookNothing(s, how);
        await lookedAt(s);
        await reported(refund, { outcome: 'DECLINED' });
        await sweepReports();
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual([]);
        await paidOnce(s);
      },
    );

    describe('the provider\u2019s record, when a person asks', () => {
      test.each([
        ['paid', shows('SUCCEEDED', 're_read'), ['REFUND_RECORDED']],
        ['paid, for another amount', shows('SUCCEEDED', 're_read', 400n), ['REFUND_RECORDED']],
        ['still pending', shows('PENDING', 're_read'), ['REFUND_RECORDED']],
        ['not paid', shows('DECLINED', 're_read'), []],
        ['nothing', { found: false }, []],
        ['no answer', 'BUSY', []],
      ] as const)('%s', async (name, shown, reasons) => {
        const s = await charged();
        const refund = await tookNothing(s, 'declined', 're_read');
        await lookedAt(s);
        await readRefund(s, refund, shown);
        expect(await reasonsNow(s)).toEqual(reasons);
        if (reasons.length === 0) return;
        if (name === 'paid') {
          // past every command: also with no item open, and after a read that found nothing
          await rows(
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = $2,
                    resolved_by_user_id = $3 WHERE payment_id = $1 AND status = 'OPEN'`,
            [s.payout.paymentId, new Date(world.now.getTime() + 1000), STAFF],
          );
          await readRefund(s, refund, 'BUSY');
          expect(await reasonsNow(s)).toEqual(reasons);
          return;
        }
        // a person who closes the alert says that somebody looked, not that nothing was paid. The
        // alert about a refund shown as paid cannot be closed: it is recorded instead. Nor can the
        // one about a refund still pending, until the record is clear
        const closer = randomUUID();
        await expect(lookedAt(s)).rejects.toThrow();
        expect(await reasonsNow(s)).toEqual(reasons);
        // a newer read that shows it as not paid ends the doubt
        await readRefund(s, refund, shows('DECLINED', 're_read'));
        await lookedAt(s, closer);
        expect(await reasonsNow(s)).toEqual([]);
        // whoever closed that alert does not also send the payout
        await expect(release(s.payout.id, closer)).rejects.toMatchObject(SECOND_PERSON);
        await paidOnce(s);
      });

      test.each([
        ['paid for another amount', shows('SUCCEEDED', 're_a', 400n)],
        ['still pending', shows('PENDING', 're_a')],
      ])(
        '%s, and the own answer named no refund: another one shown as not paid says nothing, that same one does',
        async (_name, shown) => {
          const s = await charged();
          const refund = await tookNothing(s, 'declined');
          await lookedAt(s);
          await readRefund(s, refund, shown);
          await readRefund(s, refund, shows('DECLINED', 're_b'));
          await expect(lookedAt(s)).rejects.toThrow();
          expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
          await readRefund(s, refund, shows('DECLINED', 're_a'));
          await lookedAt(s);
          expect(await reasonsNow(s)).toEqual([]);
          await paidOnce(s);
        },
      );

      test('an answer nobody could read, and the own answer named no refund: a clear "not paid" ends it', async () => {
        const s = await charged();
        const refund = await tookNothing(s, 'declined');
        await lookedAt(s);
        await readRefund(s, refund, { ...shows('SUCCEEDED', 're_a'), amount: null });
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        await readRefund(s, refund, shows('DECLINED', 're_a'));
        expect(await reasonsNow(s)).toEqual([]);
      });
    });

    /** Closes every open alert about a refund that matches no payment. */
    const closeUnmatched = async (by: string = randomUUID()) => {
      for (const { id, version } of await rows<{ id: string; version: number }>(
        `SELECT id, version FROM commerce.reconciliation_items
          WHERE kind = 'UNMATCHED_REFUND' AND status = 'OPEN'`,
      )) {
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(by),
            reconciliationItemId: id,
            reason: 'it belongs to another system',
            expectedVersion: version,
          }),
        );
      }
    };

    describe('whoever closed an alert about a refund that matches no payment', () => {
      test('does not release the payout it held; another person does', async () => {
        const s = await charged();
        const refund = await tookNothing(s, 'declined');
        await lookedAt(s);
        await reported(refund, { named: false });
        await sweepReports();
        const closer = randomUUID();
        await closeUnmatched(closer);
        expect(await reasonsNow(s)).toEqual([]);
        await expect(release(s.payout.id, closer)).rejects.toMatchObject(SECOND_PERSON);
        // whoever stated how it ended judged it as much as whoever confirmed it: a third person releases
        await expect(release(s.payout.id, SETTLER)).rejects.toMatchObject(SECOND_PERSON);
        await paidOnce(s);
      });

      test('after releasing it: the payout is not sent', async () => {
        const releaser = randomUUID();
        const { s, refund, asked } = await releasedAfter('declined', releaser);
        await reported(refund, { named: false });
        await sweepReports();
        await closeUnmatched(releaser);
        const before = payoutCalls();
        expect(await app.payoutCalls.advance(asked)).toMatchObject(NOT_SENT);
        expect(payoutCalls()).toBe(before);
        expect((await payoutNow(s.payout.id)).state).not.toBe('PAID');
      });

      test('does not send a payout again that the provider did not take; another person does', async () => {
        const { s, refund, asked } = await releasedAfter('declined');
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
        await app.payoutCalls.advance(asked);
        await reported(refund, { named: false });
        await sweepReports();
        const closer = randomUUID();
        await closeUnmatched(closer);
        const sendAgain = async (by: string) => {
          const { version } = await payoutNow(s.payout.id);
          return inTx((tx) =>
            app.commands.repeatPayoutRelease(tx, {
              actor: person(by),
              payoutId: s.payout.id,
              expectedVersion: version,
              reason: 'the provider was busy',
            }),
          );
        };
        await expect(sendAgain(closer)).rejects.toMatchObject(SECOND_PERSON);
        expect((await sendAgain(randomUUID())).data).toMatchObject({
          request: { operation_id: asked.operationId, status: 'WAITING' },
        });
      });

      test('releases a payout it never held: no refund, or one asked for later', async () => {
        const closer = randomUUID();
        const none = await charged();
        const refund = await tookNothing(await charged(), 'declined');
        await reported(refund, { named: false });
        await sweepReports();
        await closeUnmatched(closer);
        await evaluate(none.payout.id);
        await paidOnce(none, closer);
        const later = await charged();
        const closedAt = world.now;
        world.now = new Date(closedAt.getTime() + 60_000);
        await tookNothing(later, 'declined');
        await lookedAt(later);
        await evaluate(later.payout.id);
        await paidOnce(later, closer);
      });
    });

    test('a report of a paid refund that Fixora cannot place refuses until a person has looked at it', async () => {
      const s = await charged();
      const refund = await tookNothing(s, 'declined');
      await lookedAt(s);
      const unsent = await charged();
      await tookNothing(unsent, 'never sent');
      await lookedAt(unsent);
      await reported(refund, { named: false });
      expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      // the provider was never asked for that one, so it cannot be meant
      expect(await reasonsNow(unsent)).toEqual([]);
      await sweepReports();
      const s2 = await charged();
      await tookNothing(s2, 'declined');
      await lookedAt(s2);
      expect(await reasonsNow(s2)).toEqual(['REFUND_RECORDED']);
      await closeUnmatched();
      expect(await reasonsNow(s)).toEqual([]);
      expect(await reasonsNow(s2)).toEqual([]);
    });

    describe('accepted first, and failed later', () => {
      const accepted = async (reference: string) => {
        const s = await charged();
        const refund = await askRefund(s);
        fake.scripts.refund.script(refundAnswer('PENDING', reference));
        await app.providerCalls.advance({ operationId: refund.operationId, read: false });
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        return { s, refund };
      };
      const newRefund = () => `re_${randomUUID().slice(0, 8)}`;

      test('the provider reports that very refund as failed: paid once a person closed the alert', async () => {
        const reference = newRefund();
        const { s, refund } = await accepted(reference);
        await reported(refund, { outcome: 'DECLINED', reference });
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual([]);
        await paidOnce(s);
      });

      test('failed and then reported as paid: refused', async () => {
        const reference = newRefund();
        const { s, refund } = await accepted(reference);
        await reported(refund, { outcome: 'DECLINED', reference });
        await reported(refund, { reference });
        await sweepReports();
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      });

      test('a report "failed" that does not name it, or one about a request that was sent twice: refused', async () => {
        for (const how of ['unnamed', 'sent twice'] as const) {
          const reference = newRefund();
          const s = await charged();
          const refund = await askRefund(s);
          fake.scripts.refund.script(
            ...(how === 'sent twice' ? [scriptedFailure(PROVIDER_UNAVAILABLE, 'refund')] : []),
            refundAnswer('PENDING', reference),
          );
          for (let sent = fake.scripts.refund.callCount; sent < (how === 'unnamed' ? 1 : 3);) {
            await app.providerCalls.advance({ operationId: refund.operationId, read: false });
            sent = fake.scripts.refund.callCount;
          }
          await reported(refund, {
            outcome: 'DECLINED',
            reference: how === 'unnamed' ? null : reference,
          });
          await lookedAt(s);
          expect((await refundOf(s, refund))?.status).toBe('REQUESTED');
          expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
          // a person asks for the provider's record of that very refund, and it shows it as not paid.
          // Of one sent twice it says nothing about the other try
          await readRefund(s, refund, shows('DECLINED', reference));
          await lookedAt(s);
          expect(await reasonsNow(s)).toEqual(how === 'unnamed' ? [] : ['REFUND_RECORDED']);
        }
      });

      test('another refund is reported as failed: no proof about the one that was accepted', async () => {
        const { s, refund } = await accepted(newRefund());
        await reported(refund, { outcome: 'DECLINED', reference: newRefund() });
        await sweepReports();
        await rows(
          `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = $2,
                  resolved_by_user_id = $3 WHERE payment_id = $1 AND status = 'OPEN'`,
          [s.payout.paymentId, new Date(world.now.getTime() + 1000), STAFF],
        );
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      });
    });

    test('unclear, not reached, or sent twice: nothing proves it unpaid, so it refuses, whatever its state says', async () => {
      const lost = scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund');
      const busy = scriptedFailure(PROVIDER_UNAVAILABLE, 'refund');
      for (const answers of [[lost], [busy], [busy, refundAnswer('DECLINED')]]) {
        const s = await charged();
        const refund = await askRefund(s);
        for (const answered of answers) {
          fake.scripts.refund.script(answered);
          await app.providerCalls.advance({ operationId: refund.operationId, read: false });
        }
        // past every command, which refuse it
        await rows(
          `UPDATE commerce.provider_call_intents SET resolution = 'RECONCILIATION', resolved_at = $2
            WHERE operation_id = $1 AND resolution IS NULL`,
          [refund.operationId, world.now],
        );
        await lookedAt(s);
        await rows("UPDATE commerce.refunds SET status = 'FAILED', failed_at = $2 WHERE id = $1", [
          refund.refundId,
          world.now,
        ]);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      }
    });

    describe('FIX-COM-005 box 4: a refund that may have been paid holds the pay, and its own items are closed', () => {
      /** The items about pay that waits, after two runs of the regular check. */
      const told = async (s: Seeded) => {
        for (let run = 0; run < 2; run += 1) {
          const { outcomes } = await app.jobs.tellOfUndecidedPay();
          expect(outcomes.undecided_pay_failed).toBeUndefined();
        }
        const items = await rows<{ kind: string; status: string }>(
          `SELECT kind, status FROM commerce.reconciliation_items
            WHERE payment_id = $1 AND kind LIKE 'PAY_WAITS_%'`,
          [s.payout.paymentId],
        );
        return items.map(({ kind, status }) => `${kind}:${status}`).sort();
      };
      const UNCLEAR = 'PAY_WAITS_REFUND_UNCLEAR';
      const STAYS = { details: { reason: 'PAY_UNDECIDED' } };

      test('nobody could read the answer: one item, that stays; shown as not paid, it can be closed, and the company is paid', async () => {
        const s = await charged();
        const refund = await tookNothing(s, 'declined');
        // its own item tells of it, and closed, the refund holds nothing
        expect(await told(s)).toEqual([]);
        await lookedAt(s);
        expect(await told(s)).toEqual([]);
        await readRefund(s, refund, { ...shows('SUCCEEDED', 're_a'), amount: null });
        expect(await told(s)).toEqual([]);
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
        await expect(lookedAt(s)).rejects.toMatchObject(STAYS);
        await readRefund(s, refund, shows('DECLINED', 're_a'));
        await lookedAt(s);
        expect(await told(s)).toEqual([`${UNCLEAR}:RESOLVED`]);
        expect(await reasonsNow(s)).toEqual([]);
        await paidOnce(s);
      });

      test('sent more than once: a record that shows one try as not paid ends nothing, and the item stays', async () => {
        const s = await charged();
        const refund = await askRefund(s);
        fake.scripts.refund.script(
          scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
          refundAnswer('DECLINED'),
        );
        for (let run = 0; run < 2; run += 1) {
          await app.providerCalls.advance({ operationId: refund.operationId, read: false });
        }
        // past every command, which keep such a request open
        await rows(
          `UPDATE commerce.provider_call_intents SET resolution = 'RECONCILIATION', resolved_at = $2
            WHERE operation_id = $1 AND resolution IS NULL`,
          [refund.operationId, world.now],
        );
        await lookedAt(s);
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
        await readRefund(s, refund, shows('DECLINED', 're_a'));
        await expect(lookedAt(s)).rejects.toMatchObject(STAYS);
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
      });

      test('a refund that is still under way, and a report that names no request: no item, each is told elsewhere', async () => {
        const under = await charged();
        // one that took nothing, so that the check looks at this payment at all
        await withdraw(under, await tookNothing(under, 'never sent'));
        await askRefund(under);
        expect(await reasonsNow(under)).toEqual(['REFUND_RECORDED']);
        expect(await told(under)).toEqual([]);
        const s = await charged();
        const refund = await tookNothing(s, 'declined');
        await lookedAt(s);
        await reported(refund, { named: false });
        expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
        expect(await told(s)).toEqual([]);
        await sweepReports();
        await closeUnmatched();
        expect(await reasonsNow(s)).toEqual([]);
      });

      test('recorded as paid since: the item about the unclear refund can be closed, and the one about its share follows', async () => {
        const s = await charged();
        const refund = await tookNothing(s, 'declined');
        await lookedAt(s);
        await readRefund(s, refund, { ...shows('SUCCEEDED', 're_a'), amount: null });
        await lookedAt(s);
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
        await rows(
          `UPDATE commerce.refunds SET status = 'COMPLETED', provider_reference = 're_a', completed_at = $2
            WHERE id = $1`,
          [refund.refundId, world.now],
        );
        expect(await told(s)).toEqual([`${UNCLEAR}:OPEN`]);
        await lookedAt(s);
        expect(await told(s)).toEqual(['PAY_WAITS_REFUND_PAID:OPEN', `${UNCLEAR}:RESOLVED`]);
      });
    });

    test('a refund that waits, is unclear or was paid still refuses, also beside one that took nothing', async () => {
      for (const what of ['waits', 'PENDING', 'SUCCEEDED'] as const) {
        const s = await charged();
        await withdraw(s, await tookNothing(s, 'never sent'));
        const other = await askRefund(s);
        if (what !== 'waits') {
          fake.scripts.refund.script(refundAnswer(what));
          await app.providerCalls.advance({ operationId: other.operationId, read: false });
        }
        expect(await reasonsNow(s)).toContain('REFUND_RECORDED');
      }
    });

    const sendAgain = async (s: Seeded, { refundId }: AskedRefund) => {
      const expectedVersion = await paymentVersion(s);
      await inTx((tx) => seenUnpaid(tx, s.payout.paymentId));
      return (tx: Transaction) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(OTHER_STAFF),
          paymentId: s.payout.paymentId,
          refundId,
          expectedVersion,
          reason: 'once more',
        });
    };

    test('declined, sent again and declined again: paid; while the second one waits: refused', async () => {
      const s = await charged();
      const again = await inTx(await sendAgain(s, await tookNothing(s, 'declined')));
      expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      fake.scripts.refund.script(refundAnswer('DECLINED'));
      await app.providerCalls.advance({
        operationId: again.followUp?.operationId ?? '',
        read: false,
      });
      expect(await reasonsNow(s)).toEqual(['REFUND_RECORDED']);
      await lookedAt(s);
      expect(await reasonsNow(s)).toEqual([]);
      await paidOnce(s);
    });

    describe('at the same moment as the send of the payout', () => {
      test.each(HOW)(
        '%s: a report that it was paid commits after the last check and before the claim: not sent',
        async (how) => {
          const { refund, asked } = await releasedAfter(how);
          const before = payoutCalls();
          const commit = await uncommitted((beforeCommit) => reported(refund, { beforeCommit }));
          const sending = app.payoutCalls.advance(asked);
          await shortly();
          expect(payoutCalls()).toBe(before);
          await commit();
          expect(await sending).toMatchObject(NOT_SENT);
          expect(payoutCalls()).toBe(before);
        },
      );

      test.each(['a new refund', 'the declined refund again'] as const)(
        'staff ask for %s: the payout is not sent',
        async (what) => {
          const { s, refund, asked } = await releasedAfter('declined');
          const again = await sendAgain(s, refund);
          const expectedVersion = await paymentVersion(s);
          const before = payoutCalls();
          const commit = await uncommitted((beforeCommit) =>
            inTx(async (tx) => {
              if (what === 'the declined refund again') await again(tx);
              else {
                await seenUnpaid(tx, s.payout.paymentId);
                await app.commands.refundPayment(tx, {
                  actor: person(STAFF),
                  paymentId: s.payout.paymentId,
                  expectedVersion,
                  amount: { amount_minor: 500, currency: 'USD' },
                  reason: 'part of the work was not done',
                });
              }
              await beforeCommit();
            }),
          );
          const sending = app.payoutCalls.advance(asked);
          await shortly();
          await commit();
          expect(await sending).toMatchObject(NOT_SENT);
          expect(payoutCalls()).toBe(before);
        },
      );

      test('the send claims first: the report comes after it, and a person is told', async () => {
        const { s, refund, asked } = await releasedAfter('declined');
        fake.scripts.createPayout.script(released('SUCCEEDED', s.payout.amount.amountMinor));
        expect((await app.payoutCalls.advance(asked)).kind).toBe('APPLIED');
        await reported(refund);
        const { reconciliation_items: items } = await app.queries.getPaymentAsStaff(
          s.payout.paymentId,
        );
        expect(items).toContainEqual(
          expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
        );
      });

      test('many times: sent only when the send came first', async () => {
        for (let round = 0; round < 12; round += 1) {
          const { s, refund, asked } = await releasedAfter('declined');
          const before = payoutCalls();
          fake.scripts.createPayout.script(released('SUCCEEDED', s.payout.amount.amountMinor));
          const [sent] = await Promise.all([app.payoutCalls.advance(asked), reported(refund)]);
          expect(payoutCalls() - before).toBe(sent.kind === 'APPLIED' ? 1 : 0);
          fake.scripts.createPayout.reset();
          if (sent.kind !== 'APPLIED') {
            await app.payoutCalls.advance(asked);
            expect(payoutCalls()).toBe(before);
          }
        }
      });
    });
  });
});
