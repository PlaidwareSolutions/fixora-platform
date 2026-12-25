import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN } from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { type PaymentFactSubject, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { payeeReferenceRepository } from '../../infrastructure/repositories/payout-release-repository.js';
import {
  type Job,
  type World,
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
 * G-COM-005-3 on a real PostgreSQL: a provider's report races every other writer of the same
 * payment. The payment is locked after the call's record and before the event is inserted, so no
 * pair may deadlock: a report is accepted on its FIRST delivery, never by the provider's
 * redelivery. Each pair runs several rounds, because one round may miss the overlap. Test amounts
 * and test references only.
 */
const ROUNDS = 12;
const AT = new Date('2026-12-24T09:59:58.000Z');
const LATER = () => new Date(Date.now() + 3_600_000);
const PART = 500n;

interface Report {
  readonly subject: PaymentFactSubject;
  readonly reference: string;
  readonly amount: Money | null;
  readonly outcome?: 'CONFIRMED' | 'DECLINED';
  readonly operationId?: string;
  /** The disputed charge, for a dispute. */
  readonly charge?: string;
  readonly receipt?: boolean;
}

/**
 * This file's own limit instead of the package's 30 s (measured 2026-12-24). The rounds of one test
 * send up to about 4,000 statements, one round trip each: about 4 s on a quiet machine, over 30 s once
 * a round trip takes 7 ms. No lock cycle and no full pool was behind the time-outs. PostgreSQL ends a
 * real deadlock after about 1 s, so this limit hides none; a used-up pool would still hang.
 */
const LIMIT_MS = 120_000;

describe(
  'G-COM-005-3: a provider report racing every other writer of its payment',
  { timeout: LIMIT_MS },
  () => {
    const handle = useTestDatabase(testing, { beforeAll, afterAll });
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        handle.inTx(work),
      );
    let world: World;
    let fake: ScriptedPaymentProvider;
    let app: CommerceApplication;

    beforeEach(async () => {
      world = newWorld();
      fake = createScriptedPaymentProvider();
      app = composeFor(handle.db(), world, fake.providers);
      // what an earlier test left goes to a person, so a run of a job sees only its own round
      const other = createScriptedPaymentProvider();
      other.scripts.getPaymentStatus.script(
        ...Array.from({ length: 200 }, () => succeed({ found: false as const })),
      );
      await composeFor(handle.db(), world, other.providers).jobs.createCapturePayouts({
        now: LATER(),
        giveUpAfterMs: 0,
        captureBatch: 200,
      });
    });

    const rows = async <R>(sql: string, params: readonly unknown[]): Promise<R[]> =>
      inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
    const ref = (prefix: string) => `${prefix}_${randomUUID().slice(0, 12)}`;
    const answer = (status: 'SUCCEEDED' | 'PENDING', reference: string, amount: Money | null) =>
      succeed({ status, providerReference: reference, amount, occurredAt: AT });

    /** The route's transaction: the receipt, the fact read and Commerce's record. */
    async function report(input: Report) {
      const eventId = ref('evt');
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: input.subject,
          outcome: input.outcome ?? 'CONFIRMED',
          providerReference: input.reference,
          amount: input.amount,
          occurredAt: AT,
          ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
          ...(input.charge === undefined
            ? {}
            : { dispute: { stage: 'OPENED', disputedReference: input.charge } }),
        }),
      );
      return inTx(async (tx) => {
        if (input.receipt === true) {
          await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
        }
        return app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        );
      });
    }

    /** A payment whose card is held for the approved price. */
    async function authorized(job: Job, charge: string) {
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
      return { paymentId: payment.id, holdOperationId: followUpOf(held).operationId };
    }

    /** A raise of the hold to a newer approved price, asked and not yet sent. */
    async function raiseAsked() {
      const job = seedJob(world);
      const charge = ref('pi');
      const { paymentId, holdOperationId } = await authorized(job, charge);
      const raised = usd(15_000n);
      approveChange(world, job, raised);
      const { version } = await app.queries.getPaymentAsStaff(paymentId);
      const followUp = followUpOf(
        await inTx((tx) =>
          app.commands.adjustAuthorization(tx, {
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion: version,
          }),
        ),
      );
      const settled: Report = {
        subject: 'AUTHORIZATION_ADJUSTMENT',
        reference: charge,
        amount: raised,
        operationId: followUp.operationId,
      };
      const firstHold: Report = {
        subject: 'AUTHORIZATION',
        reference: charge,
        amount: job.price,
        operationId: holdOperationId,
      };
      /** The provider takes the raise and will report it later. */
      const send = async () => {
        fake.scripts.adjustAuthorization.script(answer('PENDING', charge, null));
        expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'WAITING' });
      };
      return { paymentId, followUp, settled, firstHold, send };
    }

    const holdsOf = async (paymentId: string) =>
      (await app.queries.getPaymentAsStaff(paymentId)).authorizations.map(
        (hold) => hold.amount.amount_minor,
      );
    const dispositionOf = (outcome: Awaited<ReturnType<typeof report>>) =>
      outcome.kind === 'RECORDED' ? outcome.disposition : outcome.kind;

    async function captureAsked(job: Job, charge: string) {
      const { paymentId } = await authorized(job, charge);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
      const { version } = await app.queries.getPaymentAsStaff(paymentId);
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          reason: 'the work is done',
          actor: person(STAFF),
          paymentId,
          expectedVersion: version,
        }),
      );
      return { paymentId, asked, operationId: followUpOf(asked).operationId };
    }

    async function captured() {
      const job = seedJob(world);
      const charge = ref('pi');
      const { paymentId, asked, operationId } = await captureAsked(job, charge);
      fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      return { job, charge, paymentId, captureOperationId: operationId };
    }

    async function refundAsked(paymentId: string) {
      const { version } = await app.queries.getPaymentAsStaff(paymentId);
      return followUpOf(
        await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: version,
            amount: { amount_minor: Number(PART), currency: 'USD' },
            reason: 'test refund',
          }),
        ),
      );
    }

    /** A refund the provider took and will report later. */
    async function refundPending(paymentId: string) {
      const followUp = await refundAsked(paymentId);
      const reference = ref('re');
      fake.scripts.refund.script(answer('PENDING', reference, null));
      expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'WAITING' });
      const settled: Report = {
        subject: 'REFUND',
        reference,
        amount: usd(PART),
        operationId: followUp.operationId,
      };
      return { followUp, settled };
    }

    /** A refund whose answer was lost: a later report of it needs a person. */
    async function refundLost(paymentId: string) {
      const followUp = await refundAsked(paymentId);
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'RECONCILIATION' });
      return followUp;
    }

    const reconcile = async (
      paymentId: string,
      operationId: string,
      action: 'READ' | 'CONFIRM',
      expectedVersion?: number,
    ) => {
      const version = expectedVersion ?? (await app.queries.getPaymentAsStaff(paymentId)).version;
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId,
          operationId,
          action,
          reason: 'where is it',
          expectedVersion: version,
        }),
      );
    };
    const refusalOf = (result: PromiseSettledResult<unknown>): unknown =>
      result.status === 'fulfilled' ? null : (result.reason as { code?: unknown }).code;

    const refundsOf = async (paymentId: string) =>
      (await app.queries.getPaymentAsStaff(paymentId)).refunds.map((r) => r.status).sort();
    const kindsOf = async (paymentId: string) =>
      (
        await rows<{ kind: string }>(
          'SELECT kind FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY kind',
          [paymentId],
        )
      ).map((r) => r.kind);
    const rounds = async (round: () => Promise<void>) => {
      for (let n = 0; n < ROUNDS; n += 1) await round();
    };

    /** A payout of the payment, evaluated, its release sent and answered as pending. */
    async function payoutOf(job: Job, paymentId: string, charge: string) {
      fake.scripts.getPaymentStatus.script(captureRead(job, charge));
      await app.jobs.createCapturePayouts({ now: LATER() });
      world.policies.set('commerce.payout-release', {
        version: 1,
        values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
      });
      world.risk.set(job.payeeOrganizationId, 'CLEAR');
      await inTx(async (tx) => {
        await consumedFactRepository.recordServiceFact(tx, {
          kind: 'WORK_COMPLETED',
          subjectId: randomUUID(),
          workOrderId: job.workOrderId,
          eventId: randomUUID(),
          occurredAt: new Date(world.now.getTime() - 3_600_000),
        });
        await payeeReferenceRepository.recordPayeeReference(tx, {
          payeeOrganizationId: job.payeeOrganizationId,
          provider: fake.providers.provider,
          providerPayeeReference: ref('acct'),
          recordedAt: world.now,
        });
      });
      const [payout] = await rows<{ id: string; version: number; amount: string }>(
        'SELECT id, version, amount_minor::text AS amount FROM commerce.payouts WHERE payment_id = $1',
        [paymentId],
      );
      if (payout === undefined) throw new Error('no payout');
      const evaluate = () =>
        inTx((tx) =>
          app.commands.evaluatePayoutEligibility(tx, {
            actor: person(STAFF),
            payoutId: payout.id,
            expectedVersion: payout.version,
          }),
        );
      const release = (expectedVersion: number) =>
        inTx((tx) =>
          app.commands.releasePayout(tx, {
            actor: person(STAFF),
            payoutId: payout.id,
            expectedVersion,
            reason: 'test release',
          }),
        );
      const stateNow = async () =>
        (
          await rows<{ state: string }>('SELECT state FROM commerce.payouts WHERE id = $1', [
            payout.id,
          ])
        )[0]?.state;
      /** A staff member asks again for a payout that failed. */
      const retry = async () => {
        const [now] = await rows<{ version: number }>(
          'SELECT version FROM commerce.payouts WHERE id = $1',
          [payout.id],
        );
        const { followUp } = await inTx((tx) =>
          app.commands.retryFailedPayout(tx, {
            actor: person(STAFF),
            payoutId: payout.id,
            expectedVersion: now?.version ?? 0,
            reason: 'test retry',
          }),
        );
        if (followUp === undefined) throw new Error('the retry asked for nothing');
        return followUp;
      };
      return { payout, evaluate, release, retry, stateNow };
    }

    const captureRead = (job: Job, charge: string) =>
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: charge,
        amount: job.price,
        occurredAt: AT,
        processingFee: usd(300n),
      });

    /** The payout released at the provider and not yet reported, with its reports. */
    async function releasePending(job: Job, paymentId: string, charge: string) {
      const { payout, evaluate, release, retry, stateNow } = await payoutOf(job, paymentId, charge);
      const evaluated = await evaluate();
      const { followUp } = await release(evaluated.data.payout.version);
      if (followUp === undefined) throw new Error('the release asked for nothing');
      const attempt = await sent(followUp, usd(BigInt(payout.amount)));
      /** The first attempt reported failed: the payout may be retried. */
      const fail = async () => {
        expect(await report(attempt.failed)).toMatchObject({ disposition: 'APPLIED' });
        expect(await stateNow()).toBe('FAILED');
      };
      const retried = async () => sent(await retry(), usd(BigInt(payout.amount)));
      return { stateNow, retry, fail, retried, ...attempt };
    }

    /** One attempt of a payout, sent and answered as pending, with its reports. */
    async function sent(
      followUp: Parameters<CommerceApplication['payoutCalls']['advance']>[0],
      amount: Money,
    ) {
      const reference = ref('po');
      fake.scripts.createPayout.script(answer('PENDING', reference, null));
      expect(await app.payoutCalls.advance(followUp)).toMatchObject({ kind: 'WAITING' });
      const about = { reference, amount };
      return {
        /** The release's own advance, asked again (its record answers; the provider is not called). */
        advance: () => app.payoutCalls.advance(followUp),
        released: {
          ...about,
          subject: 'PAYOUT_RELEASE',
          operationId: followUp.operationId,
        } as const,
        paid: { ...about, subject: 'PAYOUT_PAID', operationId: followUp.operationId } as const,
        failed: {
          reference,
          amount: null,
          subject: 'PAYOUT_PAID',
          outcome: 'DECLINED',
          operationId: followUp.operationId,
        } as const,
      };
    }

    test('two refund reports: both applied, whichever is first', async () => {
      await rounds(async () => {
        const { paymentId } = await captured();
        const one = await refundPending(paymentId);
        const two = await refundPending(paymentId);
        for (const outcome of await Promise.all([report(one.settled), report(two.settled)])) {
          expect(outcome).toMatchObject({ disposition: 'APPLIED' });
        }
        expect(await refundsOf(paymentId)).toEqual(['COMPLETED', 'COMPLETED']);
        expect(await kindsOf(paymentId)).toEqual([]);
      });
    });

    test('a refund report and a dispute: neither is lost', async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const refund = await refundPending(paymentId);
        const [refunded, disputed] = await Promise.all([
          report(refund.settled),
          report({ subject: 'DISPUTE', reference: ref('dp'), amount: job.price, charge }),
        ]);
        const refundFirst = (await refundsOf(paymentId))[0] === 'COMPLETED';
        const [applied, handed] = refundFirst ? [refunded, disputed] : [disputed, refunded];
        expect(applied).toMatchObject({ disposition: 'APPLIED' });
        expect(handed).toMatchObject({ disposition: 'RECONCILIATION' });
      });
    });

    test("a refund report and another refund's own answer", async () => {
      await rounds(async () => {
        const { paymentId } = await captured();
        const one = await refundPending(paymentId);
        const two = await refundAsked(paymentId);
        fake.scripts.refund.script(answer('SUCCEEDED', ref('re'), usd(PART)));
        const [reported, advanced] = await Promise.all([
          report(one.settled),
          app.providerCalls.advance(two),
        ]);
        expect(reported).toMatchObject({ disposition: 'APPLIED' });
        expect(advanced).toMatchObject({ kind: 'APPLIED' });
        expect(await refundsOf(paymentId)).toEqual(['COMPLETED', 'COMPLETED']);
      });
    });

    test('a refund report and the sweep applying another refund it held', async () => {
      await rounds(async () => {
        const { paymentId } = await captured();
        const one = await refundPending(paymentId);
        const two = await refundAsked(paymentId);
        const reference = ref('re');
        expect(
          await report({
            subject: 'REFUND',
            reference,
            amount: usd(PART),
            operationId: two.operationId,
            receipt: true,
          }),
        ).toMatchObject({ disposition: 'HELD' });
        fake.scripts.refund.script(answer('PENDING', reference, null));
        expect(await app.providerCalls.advance(two)).toMatchObject({ kind: 'WAITING' });
        const [reported, swept] = await Promise.all([
          report(one.settled),
          app.jobs.reconcileProviderFacts({ now: LATER(), factBatch: 1000, intentBatch: 1 }),
        ]);
        expect(reported).toMatchObject({ disposition: 'APPLIED' });
        expect(swept.outcomes).toMatchObject({ fact_applied: 1 });
        expect(swept.outcomes.fact_failed).toBeUndefined();
        expect(await refundsOf(paymentId)).toEqual(['COMPLETED', 'COMPLETED']);
      });
    });

    test("a capture report and the capture's own answer, asked again", async () => {
      await rounds(async () => {
        const job = seedJob(world);
        const charge = ref('pi');
        const { paymentId, asked, operationId } = await captureAsked(job, charge);
        fake.scripts.capture.script(answer('PENDING', charge, null));
        await app.providerCalls.advance(followUpOf(asked));
        const about = { subject: 'CAPTURE', reference: charge, amount: job.price } as const;
        const outcomes = await Promise.all([
          report({ ...about, operationId }),
          report({ ...about, operationId }),
          app.providerCalls.advance(followUpOf(asked)),
        ]);
        expect(
          outcomes
            .slice(0, 2)
            .map((o) => ('disposition' in o ? o.disposition : o.kind))
            .sort(),
        ).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        expect((await app.queries.getPaymentAsStaff(paymentId)).state).toBe('CAPTURED');
        expect(await kindsOf(paymentId)).toEqual([]);
      });
    });

    test('a capture reported again and a refund report', async () => {
      await rounds(async () => {
        const { job, charge, paymentId, captureOperationId } = await captured();
        const refund = await refundPending(paymentId);
        const [again, refunded] = await Promise.all([
          report({
            subject: 'CAPTURE',
            reference: charge,
            amount: job.price,
            operationId: captureOperationId,
          }),
          report(refund.settled),
        ]);
        expect(again).toMatchObject({ disposition: 'ALREADY_APPLIED' });
        expect(refunded).toMatchObject({ disposition: 'APPLIED' });
      });
    });

    test('a refund report and a staff READ of another refund', async () => {
      await rounds(async () => {
        const { paymentId } = await captured();
        const one = await refundPending(paymentId);
        const two = await refundAsked(paymentId);
        fake.scripts.refund.script(answer('SUCCEEDED', ref('re'), usd(PART)));
        const read = reconcile(paymentId, two.operationId, 'READ').then((asked) =>
          app.providerCalls.advance(followUpOf(asked)),
        );
        const [reported, answered] = await Promise.allSettled([report(one.settled), read]);
        expect(reported).toMatchObject({ value: { disposition: 'APPLIED' } });
        expect(refusalOf(answered)).toBeOneOf([null, 'VERSION_CONFLICT']);
        // a refused READ sent nothing: its scripted answer must not reach the next round
        fake.scripts.refund.reset();
      });
    });

    test('two staff confirming two refunds, and a report of a third: the report is never refused', async () => {
      await rounds(async () => {
        const { paymentId } = await captured();
        const three = await refundPending(paymentId);
        const lost: string[] = [];
        for (let n = 0; n < 2; n += 1) {
          const { operationId } = await refundLost(paymentId);
          lost.push(operationId);
          // a staff READ settles the lost answer; applying it needs a person's CONFIRM
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true,
              subject: 'REFUND',
              status: 'SUCCEEDED',
              providerReference: ref('re'),
              amount: usd(PART),
              occurredAt: AT,
              processingFee: null,
            }),
          );
          const asked = await reconcile(paymentId, operationId, 'READ');
          expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
            kind: 'RECONCILIATION',
            resolved: false,
          });
        }
        const { version } = await app.queries.getPaymentAsStaff(paymentId);
        const [reported, ...confirmed] = await Promise.allSettled([
          report(three.settled),
          ...lost.map((id) => reconcile(paymentId, id, 'CONFIRM', version)),
        ]);
        expect(reported).toMatchObject({ value: { disposition: 'APPLIED' } });
        // one version is confirmed at most once; the person whose read is stale looks again
        const refusals = confirmed.map(refusalOf);
        expect(refusals.filter((code) => code === null).length).toBeLessThanOrEqual(1);
        for (const code of refusals) expect(code).toBeOneOf([null, 'VERSION_CONFLICT']);
      });
    });

    test('a refund report and the creation of the payout', async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const refund = await refundPending(paymentId);
        fake.scripts.getPaymentStatus.script(captureRead(job, charge));
        const [reported, created] = await Promise.all([
          report(refund.settled),
          app.jobs.createCapturePayouts({ now: LATER(), giveUpAfterMs: 86_400_000 }),
        ]);
        expect(reported).toMatchObject({ disposition: 'APPLIED' });
        expect(created.interrupted).toBe(false);
        expect(await refundsOf(paymentId)).toEqual(['COMPLETED']);
      });
    });

    test("payout reports, the release's own answer, a refund report and a dispute", async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const { released, paid, advance, stateNow } = await releasePending(job, paymentId, charge);
        const refund = await refundPending(paymentId);
        const [first, again, refunded, disputed] = await Promise.all([
          report(released),
          report(released),
          report(refund.settled),
          report({ subject: 'DISPUTE', reference: ref('dp'), amount: job.price, charge }),
          advance(),
          app.jobs.evaluatePayouts({ now: LATER() }),
        ]);
        expect(
          [first, again].map((o) => ('disposition' in o ? o.disposition : o.kind)).sort(),
        ).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        expect(
          [refunded, disputed].map((o) => ('disposition' in o ? o.disposition : o.kind)).sort(),
        ).toEqual(['APPLIED', 'RECONCILIATION']);
        expect(await stateNow()).toBe('RELEASED');
        const [settled, twice] = await Promise.all([report(paid), report(paid)]);
        expect(
          [settled, twice].map((o) => ('disposition' in o ? o.disposition : o.kind)).sort(),
        ).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        expect(await stateNow()).toBe('PAID');
      });
    });

    test('a refund report and a staff evaluation of the payout', async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const { evaluate, stateNow } = await payoutOf(job, paymentId, charge);
        const refund = await refundPending(paymentId);
        const [reported] = await Promise.all([report(refund.settled), evaluate()]);
        expect(reported).toMatchObject({ disposition: 'APPLIED' });
        expect(await stateNow()).toBeDefined();
      });
    });

    // the two pairs left open on 2026-12-24: a raise of a hold, and the reports of a retried payout

    test("a raise reported twice, the first hold reported again and the raise's own answer", async () => {
      await rounds(async () => {
        const { paymentId, followUp, settled, firstHold, send } = await raiseAsked();
        await send();
        const [one, two, hold] = await Promise.all([
          report(settled),
          report(settled),
          report(firstHold),
          app.providerCalls.advance(followUp),
        ]);
        expect([one, two].map(dispositionOf).sort()).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        expect(dispositionOf(hold)).toBe('ALREADY_APPLIED');
        expect(await holdsOf(paymentId)).toEqual([12_550, 15_000]);
        expect(await kindsOf(paymentId)).toEqual([]);
      });
    });

    test('a raise reported while the sweep applies the report it held', async () => {
      await rounds(async () => {
        const { paymentId, settled, send } = await raiseAsked();
        expect(await report({ ...settled, receipt: true })).toMatchObject({ disposition: 'HELD' });
        await send();
        const [reported, swept] = await Promise.all([
          report(settled),
          app.jobs.reconcileProviderFacts({ now: LATER(), factBatch: 1000, intentBatch: 1 }),
        ]);
        expect(dispositionOf(reported)).toBeOneOf(['ALREADY_APPLIED', 'APPLIED']);
        expect(swept.outcomes.fact_failed).toBeUndefined();
        expect(await holdsOf(paymentId)).toEqual([12_550, 15_000]);
        expect(await kindsOf(paymentId)).toEqual([]);
      });
    });

    test('a raise reported while staff ask for the capture and read the raise', async () => {
      await rounds(async () => {
        const { paymentId, settled, send } = await raiseAsked();
        await send();
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        const { version } = await app.queries.getPaymentAsStaff(paymentId);
        const [reported, captureAsk, read] = await Promise.allSettled([
          report(settled),
          inTx((tx) =>
            app.commands.capturePayment(tx, {
              reason: 'the work is done',
              actor: person(STAFF),
              paymentId,
              expectedVersion: version,
            }),
          ),
          reconcile(paymentId, settled.operationId ?? '', 'READ', version),
        ]);
        expect(reported).toMatchObject({ status: 'fulfilled' });
        if (reported.status === 'fulfilled') expect(dispositionOf(reported.value)).toBe('APPLIED');
        // the charge waits for the raise (or for the version the report moved), never for a deadlock
        expect(refusalOf(captureAsk)).toBeOneOf([
          null,
          'COMMERCE_PRECONDITION_NOT_MET',
          'VERSION_CONFLICT',
        ]);
        // a read that waited for the raise's lock finds the raise settled: nothing is left to read
        expect(refusalOf(read)).toBeOneOf([
          null,
          'VERSION_CONFLICT',
          'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        ]);
        expect(await holdsOf(paymentId)).toEqual([12_550, 15_000]);
        expect(await kindsOf(paymentId)).toEqual([]);
        // a charge that was asked is for the raised hold, never the first
        const asked = await rows<{ amount: string }>(
          `SELECT amount_minor::text AS amount FROM commerce.provider_call_intents
          WHERE payment_id = $1 AND command = 'CapturePayment'`,
          [paymentId],
        );
        expect(asked).toEqual(captureAsk.status === 'fulfilled' ? [{ amount: '15000' }] : []);
      });
    });

    test("a staff retry of a failed payout and the failed attempt's report again", async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const before = fake.scripts.createPayout.callCount;
        const first = await releasePending(job, paymentId, charge);
        await first.fail();
        const [again, followUp] = await Promise.all([report(first.failed), first.retry()]);
        // before the retry the failure is known; after it, it is news about a replaced attempt
        expect(dispositionOf(again)).toBeOneOf(['ALREADY_APPLIED', 'RECONCILIATION']);
        expect(await first.stateNow()).toBe('RELEASE_PENDING');
        // one payout asked for each attempt, never a second one for the same attempt
        expect(fake.scripts.createPayout.callCount - before).toBe(1);
        // news about the replaced attempt holds the retry until a person has looked (P14-D3)
        const held = dispositionOf(again) === 'RECONCILIATION';
        // scripted only when it will be used: an answer left over would serve the next round
        if (!held) fake.scripts.createPayout.script(answer('PENDING', ref('po'), null));
        await Promise.all([app.payoutCalls.advance(followUp), app.payoutCalls.advance(followUp)]);
        expect(fake.scripts.createPayout.callCount - before).toBe(held ? 1 : 2);
        expect(await kindsOf(paymentId)).toEqual(
          held ? ['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_CALL_NOT_SENT'] : [],
        );
      });
    });

    test('a retried payout: the reports of both attempts, a refund report and a dispute', async () => {
      await rounds(async () => {
        const { job, charge, paymentId } = await captured();
        const before = fake.scripts.createPayout.callCount;
        const first = await releasePending(job, paymentId, charge);
        await first.fail();
        const second = await first.retried();
        const refund = await refundPending(paymentId);
        const [one, two, failedAgain, releasedLate, refunded, disputed] = await Promise.all([
          report(second.released),
          report(second.released),
          report(first.failed),
          report(first.released),
          report(refund.settled),
          report({ subject: 'DISPUTE', reference: ref('dp'), amount: job.price, charge }),
          second.advance(),
          app.jobs.evaluatePayouts({ now: LATER() }),
        ]);
        expect([one, two].map(dispositionOf).sort()).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        // the replaced attempt moves nothing: a person looks at what it says
        expect([failedAgain, releasedLate].map(dispositionOf)).toEqual([
          'RECONCILIATION',
          'RECONCILIATION',
        ]);
        expect([refunded, disputed].map(dispositionOf).sort()).toEqual([
          'APPLIED',
          'RECONCILIATION',
        ]);
        expect(await first.stateNow()).toBe('RELEASED');
        const [paid, twice, late] = await Promise.all([
          report(second.paid),
          report(second.paid),
          report(first.failed),
        ]);
        expect([paid, twice].map(dispositionOf).sort()).toEqual(['ALREADY_APPLIED', 'APPLIED']);
        expect(dispositionOf(late)).toBe('RECONCILIATION');
        expect(await first.stateNow()).toBe('PAID');
        // one payout asked for each attempt, never a second one
        expect(fake.scripts.createPayout.callCount - before).toBe(2);
      });
    });
  },
);
