import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Money } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { callPaymentProvider, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutbox, CommerceOutboxEventInput } from '../../contracts/application.js';
import { HOLD_VALIDITY_MS } from '../../domain/state-machines/payment-operations.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  closeAlert,
  type Job,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type World,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  seedJob,
  seedProfile,
  settleOpenCaptures,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { RELEASE_HOLD_ACTOR } from './actors.js';

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction, 2026-12-28; test
 * money only): a payment that no command could move has a way out. The hold of a job that ended with work
 * started is freed or charged once by staff; a charge that the provider reports is taken into the record; a
 * release that was never done is taken back once the work is completed; a false report of a charge is set
 * aside by two people. Real PostgreSQL, scripted provider.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
/** Neither asked for a charge nor read the provider's record: every other reason for a refusal is ruled out. */
const THIRD_STAFF = randomUUID();

interface Kept {
  readonly job: Job;
  readonly paymentId: string;
  readonly hold: string;
  readonly photo: string;
}

describe('FIX-COM-005 box 4: a payment that no command could move has a way out', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  /** Every scripted provider of the running test, so that no call goes uncounted. */
  let providers: ScriptedPaymentProvider[];
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };
  const newProvider = () => {
    fake = createScriptedPaymentProvider();
    providers.push(fake);
  };
  const callsOf = (
    operation: 'capture' | 'releaseAuthorization' | 'refund' | 'adjustAuthorization',
  ) => providers.reduce((sum, each) => sum + each.scripts[operation].callCount, 0);
  const fresh = async () => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    providers = [];
    newProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    // the regular check reads every payment that holds money, so each test starts with none; the guards that
    // refuse such a change are off for this transaction only
    await inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await tx.query(
        "UPDATE commerce.payments SET state = 'AUTH_FAILED' WHERE state IN ('AUTHORIZED', 'CAPTURE_PENDING', 'VOID_PENDING')",
      );
    });
  };
  /**
   * The work of the last long test (`alone`). Over its time limit vitest goes on to the next test, but the work does
   * not stop by itself, and it would replace the provider and the app under that one.
   */
  let last: Promise<unknown> = Promise.resolve();
  const alone = (work: Promise<void>): Promise<void> => {
    last = work.catch(() => undefined);
    return work;
  };
  beforeEach(async () => {
    await last;
    await fresh();
  }, 120_000);

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const view = (paymentId: string) => app.queries.getPaymentAsStaff(paymentId);
  const itemsOf = async (paymentId: string) =>
    (await view(paymentId)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind)
      .sort();
  const decisionsOf = (paymentId: string) =>
    rows<{ id: string; outcome: string; status: string; amount: string | null }>(
      `SELECT d.id, d.outcome, d.status, c.amount_minor::text AS amount
         FROM commerce.kept_hold_decisions d
         LEFT JOIN commerce.kept_hold_charges c ON c.id = d.kept_hold_charge_id
        WHERE d.payment_id = $1 ORDER BY d.created_at, d.id`,
      [paymentId],
    );
  const statuses = async (paymentId: string) =>
    (await decisionsOf(paymentId)).map((d) => `${d.outcome}:${d.status}`);
  const stateOf = async (paymentId: string) =>
    (
      await rows<{ state: string }>('SELECT state FROM commerce.payments WHERE id = $1', [
        paymentId,
      ])
    )[0]?.state;
  const events = () => appended.map((e) => e.event_type.replace('fixora.commerce.', ''));
  const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const freed = (of: Kept) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: of.hold,
      amount: of.job.price,
      occurredAt: AT,
      holdAlreadyEnded: false,
    } as never);
  const holdReads = (of: Kept, status: 'SUCCEEDED' | 'DECLINED', amount = of.job.price) =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status,
      providerReference: of.hold,
      amount: status === 'SUCCEEDED' ? amount : null,
      occurredAt: AT,
    });
  const later = (ms: number) => {
    world.now = new Date(world.now.getTime() + ms);
  };
  const scope = (job: Job, change: Partial<Parameters<World['scopes']['set']>[1]>) => {
    const now = world.scopes.get(job.workOrderId);
    if (now === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...now, ...change });
  };
  const check = () => app.jobs.releaseHolds({ now: world.now });

  async function newPayment(job: Job): Promise<string> {
    const made = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return made.data.payment.id;
  }
  async function held(price?: Money): Promise<Kept> {
    const job = seedJob(world, price);
    const photo = randomUUID();
    world.records.set(job.workOrderId, [{ kind: 'PHOTO', id: photo, recordedAt: AT, label: null }]);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const paymentId = await newPayment(job);
    return { job, paymentId, photo, hold: await holdCard(job, paymentId) };
  }
  async function holdCard(job: Job, paymentId: string): Promise<string> {
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    const { version } = await view(paymentId);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: version,
        paymentMethodReference: 'pm_test',
      }),
    );
    fake.scripts.authorize.script(answer('SUCCEEDED', hold, job.price));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return hold;
  }
  /** Work was started and the job was cancelled: the hold is kept, and staff have the item. */
  const endStarted = async (of: Kept) => {
    scope(of.job, { workOrderState: 'CANCELLED', workStart: 'STARTED' });
    await check();
    expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
  };
  const kept = async (price?: Money) => {
    const of = await held(price);
    await endStarted(of);
    return of;
  };
  /** The work was completed after all, and the job was then taken back from the company. */
  const completed = (job: Job) => {
    scope(job, { workOrderState: 'COMPLETED', workStart: 'STARTED' });
  };
  const captureAsk = async (paymentId: string) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
  };
  const free = async (paymentId: string, actor = STAFF, version?: number) =>
    inTx(async (tx) =>
      app.commands.freeKeptHold(tx, {
        actor: person(actor),
        paymentId,
        expectedVersion: version ?? (await view(paymentId)).version,
        reason: 'nothing is owed',
      }),
    );
  const propose = async (
    of: Kept,
    amount: bigint,
    more: {
      readonly actor?: string;
      readonly evidence?: unknown;
      readonly chargedFor?: string;
    } = {},
  ) => {
    const { version } = await view(of.paymentId);
    return inTx((tx) =>
      app.commands.proposeKeptHoldCharge(tx, {
        actor: person(more.actor ?? STAFF),
        paymentId: of.paymentId,
        expectedVersion: version,
        reason: 'two hours of work and a valve',
        amount: { amount_minor: Number(amount), currency: 'USD' },
        evidence: more.evidence ?? { kind: 'PHOTO', id: of.photo },
        chargedFor: more.chargedFor ?? 'WORK_AND_MATERIALS',
      }),
    );
  };
  const proposalOf = async (paymentId: string) => {
    const open = (await decisionsOf(paymentId)).find((d) => d.status === 'PROPOSED');
    if (open === undefined) throw new Error('no proposal');
    return open.id;
  };
  const decide =
    (command: 'confirmKeptHoldCharge' | 'withdrawKeptHoldCharge') =>
    async (
      of: Kept,
      actor = OTHER_STAFF,
      onePersonAllowed = false,
      known: { readonly decisionId?: string; readonly version?: number } = {},
    ) => {
      const version = known.version ?? (await view(of.paymentId)).version;
      const decisionId = known.decisionId ?? (await proposalOf(of.paymentId));
      return inTx((tx) =>
        app.commands[command](tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          expectedVersion: version,
          reason: 'looked at the photo',
          decisionId,
          onePersonAllowed,
        }),
      );
    };
  const confirm = decide('confirmKeptHoldCharge');
  const withdraw = decide('withdrawKeptHoldCharge');
  const reconcile = async (
    paymentId: string,
    operationId: string,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM',
    actor = STAFF,
    providerReadId?: string,
  ) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId,
        operationId,
        action,
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  };
  const look = async (
    paymentId: string,
    operationId: string,
    actor = STAFF,
    action: 'READ' | 'SEND_AGAIN' = 'READ',
  ) =>
    app.providerCalls.advance(followUpOf(await reconcile(paymentId, operationId, action, actor)), {
      resolverUserId: actor,
    });
  const latestRead = async (operationId: string) =>
    (
      await inTx(async (tx) =>
        (await import('@fixora/platform-payments')).latestClosedCallRead(tx, operationId),
      )
    )?.id;
  async function report(data: Parameters<typeof paymentWebhookData>[0]) {
    const verified = await verifiedPaymentWebhook(`evt_${randomUUID()}`, paymentWebhookData(data));
    return inTx(async (tx) =>
      app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      ),
    );
  }
  const chargeReported = (of: Kept, amount = of.job.price) =>
    report({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: of.hold,
      amount,
      occurredAt: AT,
    });
  const disputeReported = (of: Kept) =>
    report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      dispute: { stage: 'OPENED', disputedReference: of.hold },
      amount: of.job.price,
      occurredAt: AT,
    });
  /** The refusal, and that nothing at all changed. */
  async function refused(paymentId: string, act: () => Promise<unknown>) {
    const before = [await view(paymentId), await decisionsOf(paymentId)];
    const { code, details } = await appRejection(act());
    expect([await view(paymentId), await decisionsOf(paymentId)]).toEqual(before);
    return {
      code,
      ...(details as {
        readonly precondition?: string;
        readonly reason?: string;
        readonly rule?: string;
      }),
    };
  }
  const audited = async (paymentId: string, action: string) =>
    [
      ...(await readAuditEvents(db(), { actorId: STAFF })),
      ...(await readAuditEvents(db(), { actorId: OTHER_STAFF })),
    ].filter((row) => row.resource_id === paymentId && row.action === action);
  const fees = (paymentId: string) =>
    rows<{ basis: string; fee: string }>(
      `SELECT basis_minor::text AS basis, amount_minor::text AS fee FROM commerce.platform_fees
        WHERE payment_id = $1`,
      [paymentId],
    );
  const refund = async (paymentId: string, amount: bigint) => {
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    const { version } = await view(paymentId);
    const asked = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: Number(amount), currency: 'USD' },
        reason: 'nobody asked for this charge',
      }),
    );
    fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 8)}`, usd(amount)));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  };

  describe('outcome 1: nothing is charged and the hold is freed', () => {
    test('one person, with a reason: the whole hold is freed once and the case is closed', async () => {
      const of = await kept();
      const asked = await free(of.paymentId);
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
      expect(await itemsOf(of.paymentId)).toEqual([]);
      fake.scripts.releaseAuthorization.script(freed(of));
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(await stateOf(of.paymentId)).toBe('VOIDED');
      expect(await statuses(of.paymentId)).toEqual(['RELEASE:DECIDED']);
      expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
      expect(fake.scripts.capture.callCount).toBe(0);
      expect(await audited(of.paymentId, 'payment.kept-hold.free')).toMatchObject([
        { reason: 'nothing is owed', after_summary: { state: 'VOID_PENDING' } },
      ]);
      expect((await refused(of.paymentId, () => free(of.paymentId))).precondition).toBe(
        'HOLD_NOT_KEPT',
      );
    });

    test('the regular check sends it when the process stopped before', async () => {
      const of = await kept();
      await free(of.paymentId);
      fake.scripts.releaseAuthorization.script(freed(of));
      await check();
      expect(await stateOf(of.paymentId)).toBe('VOIDED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
    });

    test('also when nobody knows whether work was started, and after a charge that was never sent', async () => {
      const unknown = await held();
      scope(unknown.job, { workOrderState: 'CANCELLED', workStart: 'NOT_KNOWN' });
      await check();
      await free(unknown.paymentId);
      expect(await stateOf(unknown.paymentId)).toBe('VOID_PENDING');

      const waiting = await held();
      const charge = followUpOf(await captureAsk(waiting.paymentId));
      await endStarted(waiting);
      await app.providerCalls.advance(charge);
      later(11 * 60_000);
      await check();
      expect(await stateOf(waiting.paymentId)).toBe('CAPTURE_PENDING');
      await free(waiting.paymentId);
      expect(await stateOf(waiting.paymentId)).toBe('VOID_PENDING');
    });

    test('the payment ended meanwhile without a charge: the decision is recorded and closes the case, and nothing is sent', async () => {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      await endStarted(of);
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(charge);
      later(HOLD_VALIDITY_MS);
      // the payment ends by the command of its own; here it is put there
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query("UPDATE commerce.payments SET state = 'AUTH_FAILED' WHERE id = $1", [
          of.paymentId,
        ]);
      });
      await free(of.paymentId);
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      expect(await itemsOf(of.paymentId)).not.toContain('HOLD_NOT_RELEASED');
      expect(await statuses(of.paymentId)).toEqual(['RELEASE:DECIDED']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('the payment ended meanwhile, and then its hold was reported as charged: it is not closed as "nothing charged"', async () => {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(charge);
      await endStarted(of);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of.paymentId, charge.operationId);
      const read = await latestRead(charge.operationId);
      await reconcile(of.paymentId, charge.operationId, 'CONFIRM', STAFF, read);
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      await chargeReported(of);
      expect((await refused(of.paymentId, () => free(of.paymentId))).precondition).toBe(
        'CHARGE_REPORTED',
      );
    });

    test('the payment ended, the work was completed and paid with another card: staff can still close the case', async () => {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(charge);
      await endStarted(of);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of.paymentId, charge.operationId);
      const read = await latestRead(charge.operationId);
      await reconcile(of.paymentId, charge.operationId, 'CONFIRM', STAFF, read);
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      completed(of.job);
      const next = await newPayment(of.job);
      await holdCard(of.job, next);
      const again = followUpOf(await captureAsk(next));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_next', of.job.price));
      expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
      // nothing else moves the first payment, and its alert would stay for good
      expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
      await free(of.paymentId);
      expect(await itemsOf(of.paymentId)).toEqual([]);
      expect(await stateOf(next)).toBe('CAPTURED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      // the company was paid for by the other payment, so it is not told that nothing was charged
      const { unfinished_jobs } = await app.queries.getContractorPayouts(
        of.job.payeeOrganizationId,
      );
      expect(unfinished_jobs).toEqual([]);
    });

    test('G-COM-002-27, the opposite order: a charge held back in the moment before the completion was saved is asked for again', async () => {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      // the job is taken back while the technician's completion is still being saved
      scope(of.job, { workOrderState: 'IN_PROGRESS', workStart: 'STARTED' });
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      await app.providerCalls.advance(charge);
      expect(await itemsOf(of.paymentId)).toEqual(['WORK_ORDER_NOT_CHARGEABLE']);
      const retry = async () => {
        const { version } = await view(of.paymentId);
        return inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            expectedVersion: version,
            reason: 'the work is done',
          }),
        );
      };
      // not completed yet: the job is not this company's any more, so nothing is asked for
      expect((await appRejection(retry())).details).toMatchObject({
        reason: 'ASSIGNMENT_TAKEN_BACK',
      });
      completed(of.job);
      expect((await appRejection(free(of.paymentId))).details).toEqual({
        precondition: 'WORK_COMPLETED',
      });
      // two at once: one request
      const both = await Promise.allSettled([retry(), retry()]);
      const [won, ...more] = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      expect(more).toEqual([]);
      if (won === undefined) throw new Error('no retry was accepted');
      const again = followUpOf(won);
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', of.job.price));
      expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await itemsOf(of.paymentId)).toEqual([]);
    });

    test('refused: the work was completed, the job goes on, no reason, the homeowner, a member of the company, an old version', async () => {
      const of = await kept();
      const why = async (act: () => Promise<unknown>) => refused(of.paymentId, act);
      world.memberships.set(OTHER_STAFF, [of.job.payeeOrganizationId]);
      expect((await why(() => free(of.paymentId, OTHER_STAFF))).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      expect((await why(() => free(of.paymentId, of.job.payerUserId))).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      expect((await why(() => free(of.paymentId, STAFF, 1))).code).toBe('VERSION_CONFLICT');
      scope(of.job, { workOrderState: 'IN_PROGRESS' });
      expect((await why(() => free(of.paymentId))).precondition).toBe('HOLD_NOT_KEPT');
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      expect((await why(() => free(of.paymentId))).precondition).toBe('WORK_COMPLETED');
    });

    test('a hold that no item keeps is not freed this way', async () => {
      const of = await held();
      scope(of.job, { workOrderState: 'CANCELLED', workStart: 'STARTED' });
      expect((await refused(of.paymentId, () => free(of.paymentId))).precondition).toBe(
        'HOLD_NOT_KEPT',
      );
    });

    test('the work is completed before it is sent: taken back, and the finished work is charged at the agreed price', async () => {
      const of = await kept();
      const asked = followUpOf(await free(of.paymentId));
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      expect(await app.providerCalls.advance(asked)).toMatchObject({
        reconciliationKind: 'HOLD_NOT_RELEASED',
      });
      expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
      expect(await statuses(of.paymentId)).toEqual(['RELEASE:OVERTAKEN']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      // taken back once, never again
      expect((await app.providerCalls.advance(asked)).kind).toBe('RESOLVED');
      world.assignmentEnds.delete(of.job.serviceRequestId);
      const charge = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_done', of.job.price));
      expect(await app.providerCalls.advance(charge)).toMatchObject({ kind: 'APPLIED' });
      expect((await view(of.paymentId)).capture?.amount).toMatchObject({
        amount_minor: Number(of.job.price.amountMinor),
      });
    });

    test('two staff at once: one decision', async () => {
      const of = await kept();
      const { version } = await view(of.paymentId);
      const ends = await Promise.allSettled([
        free(of.paymentId, STAFF, version),
        free(of.paymentId, OTHER_STAFF, version),
      ]);
      expect(ends.filter((e) => e.status === 'fulfilled')).toHaveLength(1);
      expect(await statuses(of.paymentId)).toEqual(['RELEASE:DECIDED']);
    });
  });

  describe('outcome 2: a part or all of the hold is charged once', () => {
    test('proposed by one, confirmed by another: exactly that amount, the fee on it, and the case is closed', async () => {
      const of = await kept();
      await propose(of, 4_000n);
      expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
      expect(fake.scripts.capture.callCount).toBe(0);
      const asked = followUpOf(await confirm(of));
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_part', usd(4_000n)));
      expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
      expect(fake.sentInputs('capture')).toMatchObject([
        { amount: usd(4_000n), platformFee: usd(400n) },
      ]);
      const after = await view(of.paymentId);
      expect(after.state).toBe('CAPTURED');
      expect(after.capture?.amount).toMatchObject({ amount_minor: 4000 });
      expect(await fees(of.paymentId)).toEqual([{ basis: '4000', fee: '400' }]);
      expect(await itemsOf(of.paymentId)).toEqual([]);
      // two people decided this charge of an ended job: the regular check asks nobody again (G-COM-002-27)
      await check();
      expect(await itemsOf(of.paymentId)).toEqual([]);
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:DECIDED']);
      expect(events().filter((e) => e === 'payment_captured')).toHaveLength(1);
      expect(await audited(of.paymentId, 'payment.kept-hold.propose-charge')).toMatchObject([
        { actor_id: STAFF, after_summary: { evidence_kind: 'PHOTO', evidence_id: of.photo } },
      ]);
      expect(await audited(of.paymentId, 'payment.kept-hold.confirm-charge')).toMatchObject([
        { actor_id: OTHER_STAFF, after_summary: { proposed_by_user_id: STAFF, one_person: false } },
      ]);
    });

    describe('FIX-COM-005 box 4: the company is not paid for unfinished work until an owner makes a rule', () => {
      /** A charge for unfinished work that two people decided, and its payout, which waits. */
      async function unfinishedCharged() {
        // the payout job below reads only this charge
        await inTx(settleOpenCaptures);
        const of = await kept();
        await propose(of, 4_000n);
        const asked = followUpOf(await confirm(of));
        return { ...of, reference: await payoutWaits(asked, usd(4_000n)) };
      }
      /** The charge is made, and its payout is set up. */
      async function payoutWaits(asked: ReturnType<typeof followUpOf>, amount: Money) {
        const reference = `ch_${randomUUID().slice(0, 12)}`;
        fake.scripts.capture.script(answer('SUCCEEDED', reference, amount));
        expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true as const,
            subject: 'CAPTURE' as const,
            status: 'SUCCEEDED' as const,
            providerReference: reference,
            amount,
            occurredAt: AT,
            processingFee: usd(3n),
          }),
        );
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
        return reference;
      }
      type Charged = Awaited<ReturnType<typeof unfinishedCharged>>;
      const told = async (of: Charged) => {
        await app.jobs.tellOfUndecidedPay();
        return (await itemsOf(of.paymentId)).filter((kind) => kind.startsWith('PAY_WAITS_'));
      };
      const close = async (of: Charged, only: (kind: string) => boolean) => {
        for (const item of (await view(of.paymentId)).reconciliation_items) {
          if (item.status !== 'OPEN' || !only(item.kind)) continue;
          await inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(THIRD_STAFF),
              paymentId: of.paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at with the commerce lead',
              expectedVersion: item.version,
            }),
          );
        }
      };
      const closeTold = (of: Charged) => close(of, (kind) => kind.startsWith('PAY_WAITS_'));
      const stays = async (of: Charged) => {
        expect((await refused(of.paymentId, () => closeTold(of))).reason).toBe('PAY_UNDECIDED');
      };
      const UNFINISHED = ['PAY_WAITS_UNFINISHED_JOB'];
      const completionArrives = (of: Pick<Charged, 'job'>) =>
        inTx((tx) =>
          consumedFactRepository.recordServiceFact(tx, {
            kind: 'WORK_COMPLETED',
            subjectId: randomUUID(),
            workOrderId: of.job.workOrderId,
            eventId: randomUUID(),
            occurredAt: AT,
          }),
        );
      const lost = async (of: Charged) => {
        const providerReference = `dp_${randomUUID().slice(0, 12)}`;
        for (const [i, stage] of (['OPENED', 'CLOSED_LOST'] as const).entries()) {
          await report({
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            providerReference,
            dispute: { stage, disputedReference: of.reference },
            amount: usd(4_000n),
            occurredAt: new Date(AT.getTime() + i * 60_000),
          });
        }
        await close(of, (kind) => kind.startsWith('DISPUTE_'));
        expect(await stateOf(of.paymentId)).toBe('DISPUTED');
      };

      test('nothing was given back: one item from the start, which names the payout and stays', async () => {
        const of = await unfinishedCharged();
        expect(await told(of)).toEqual(UNFINISHED);
        expect(await told(of)).toEqual(UNFINISHED);
        expect(
          await rows(
            `SELECT i.payout_id = o.id AS names_it, o.state FROM commerce.reconciliation_items i
               JOIN commerce.payouts o ON o.payment_id = i.payment_id
              WHERE i.payment_id = $1 AND i.kind = 'PAY_WAITS_UNFINISHED_JOB'`,
            [of.paymentId],
          ),
        ).toEqual([{ names_it: true, state: 'NOT_ELIGIBLE' }]);
        await stays(of);
      });

      test.each([
        ['a refund was paid', (of: Charged) => refund(of.paymentId, 500n)],
        ['the bank decided for the homeowner', lost],
      ] as const)('%s, before or after staff were told: still that one item', async (_n, back) => {
        const after = await unfinishedCharged();
        expect(await told(after)).toEqual(UNFINISHED);
        await back(after);
        expect(await told(after)).toEqual(UNFINISHED);
        await stays(after);
        const before = await unfinishedCharged();
        await back(before);
        expect(await told(before)).toEqual(UNFINISHED);
        await stays(before);
      });

      test('one person only proposed it, and the work was charged as usual: nobody decided it, so no item', async () => {
        await inTx(settleOpenCaptures);
        const of = await kept();
        await propose(of, 4_000n);
        completed(of.job);
        const reference = await payoutWaits(
          followUpOf(await captureAsk(of.paymentId)),
          of.job.price,
        );
        await refund(of.paymentId, 500n);
        expect(await statuses(of.paymentId)).not.toContain('CHARGE:DECIDED');
        // Commerce has not heard of the completion: another question than what unfinished work is worth
        expect(await told({ ...of, reference })).toEqual([]);
      });

      test('the completion comes after all: the item can be closed, and only then the refund is told', async () => {
        const of = await unfinishedCharged();
        expect(await told(of)).toEqual(UNFINISHED);
        await refund(of.paymentId, 500n);
        await completionArrives(of);
        expect(await told(of)).toEqual(UNFINISHED);
        await closeTold(of);
        expect(await told(of)).toEqual(['PAY_WAITS_REFUND_PAID']);
        await stays(of);
      });

      test('the decided charge was first said to have taken nothing, beside a newer proposal: still their decision, so staff are told that the pay waits', async () => {
        await inTx(settleOpenCaptures);
        const of = await kept(usd(20_000n));
        await propose(of, 6_000n);
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(ask);
        await propose(of, 5_000n);
        const charge = {
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount: usd(6_000n),
          occurredAt: AT,
        };
        fake.scripts.getPaymentStatus.script(succeed(charge));
        await look(of.paymentId, ask.operationId);
        const read = await latestRead(ask.operationId);
        await reconcile(of.paymentId, ask.operationId, 'CONFIRM', STAFF, read);
        expect(await statuses(of.paymentId)).toEqual(['CHARGE:NOT_CHARGED', 'CHARGE:OVERTAKEN']);
        fake.scripts.getPaymentStatus.script(succeed({ ...charge, processingFee: usd(3n) }));
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
        const charged = { ...of, reference: of.hold };
        expect(await told(charged)).toEqual(UNFINISHED);
        expect(await told(charged)).toEqual(UNFINISHED);
        await stays(charged);
      });

      describe('the completion of a charged job comes late (G-COM-002-27)', () => {
        const JOB_ENDED = 'CHARGED_JOB_ENDED';
        const both = async (of: Charged) =>
          (await itemsOf(of.paymentId)).filter(
            (kind) => kind === JOB_ENDED || kind.startsWith('PAY_WAITS_'),
          );
        /** An ordinary charge whose job was taken back, and its payout, which waits. */
        async function endedCharged(): Promise<Charged> {
          await inTx(settleOpenCaptures);
          const of = await held();
          const reference = await payoutWaits(
            followUpOf(await captureAsk(of.paymentId)),
            of.job.price,
          );
          world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
          return { ...of, reference };
        }

        test('while its own item is open that one tells it; once it is closed, the refund is told', async () => {
          const of = await endedCharged();
          await check();
          expect(await both(of)).toEqual([JOB_ENDED]);
          await completionArrives(of);
          await refund(of.paymentId, 500n);
          expect(await told(of)).toEqual([]);
          expect(await both(of)).toEqual([JOB_ENDED]);
          await close(of, (kind) => kind === JOB_ENDED);
          expect(await told(of)).toEqual(['PAY_WAITS_REFUND_PAID']);
          await check();
          expect(await both(of)).toEqual(['PAY_WAITS_REFUND_PAID']);
          await stays(of);
        });

        test('before the check looked at the job: the refund is told, and no second item is opened beside it', async () => {
          const of = await endedCharged();
          await completionArrives(of);
          await refund(of.paymentId, 500n);
          expect(await told(of)).toEqual(['PAY_WAITS_REFUND_PAID']);
          await check();
          await told(of);
          expect(await both(of)).toEqual(['PAY_WAITS_REFUND_PAID']);
        });
      });
    });

    test('staff ended the visit after the start and sent somebody else: the hold of the first job is decided the same way', async () => {
      // the work order is not cancelled yet: the job was only taken back from the company
      const of = await held();
      scope(of.job, { workOrderState: 'IN_PROGRESS', workStart: 'STARTED' });
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      await check();
      expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
      await propose(of, 3_000n);
      const asked = followUpOf(await confirm(of));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(3_000n)));
      expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
      expect(await itemsOf(of.paymentId)).toEqual([]);
    });

    test('never above the hold, nor above the price the homeowner approved; zero is not a charge; all of it is', async () => {
      const of = await kept();
      const { amountMinor } = of.job.price;
      expect((await refused(of.paymentId, () => propose(of, amountMinor + 1n))).rule).toBe(
        'CHARGE_ABOVE_LIMIT',
      );
      for (const amount of [0n, -5n]) {
        const { code } = await refused(of.paymentId, () => propose(of, amount));
        expect(code, String(amount)).not.toBe('INTERNAL');
      }
      // a later scope at a lower price that the homeowner approved
      scope(of.job, {
        current: { scopeVersionId: of.job.scopeVersionId, total: usd(5_000n) },
      });
      expect((await refused(of.paymentId, () => propose(of, 5_001n))).rule).toBe(
        'CHARGE_ABOVE_LIMIT',
      );
      await propose(of, 5_000n);
      // the approved price fell again before the second person confirmed
      scope(of.job, {
        current: { scopeVersionId: of.job.scopeVersionId, total: usd(4_999n) },
      });
      expect((await refused(of.paymentId, () => confirm(of))).rule).toBe('CHARGE_ABOVE_LIMIT');
    });

    test('the second person: never the same one, but where the exception for test surroundings allows it', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      expect((await refused(of.paymentId, () => confirm(of, STAFF))).precondition).toBe(
        'SECOND_PERSON_NEEDED',
      );
      await confirm(of, STAFF, true);
      expect(
        await rows(
          'SELECT one_person_allowed AS one FROM commerce.kept_hold_decisions WHERE payment_id = $1',
          [of.paymentId],
        ),
      ).toEqual([{ one: true }]);
    });

    test.each([
      ['another photo', { kind: 'PHOTO', id: randomUUID() }, 'EVIDENCE_NOT_FOUND'],
      ['the right record under another kind', 'KIND', 'EVIDENCE_NOT_FOUND'],
      ['an unknown kind', { kind: 'NOTE', id: randomUUID() }, undefined],
      ['none', 'none', undefined],
    ] as const)('evidence: %s is refused', async (_name, evidence, expected) => {
      const of = await kept();
      const given = evidence === 'KIND' ? { kind: 'VISIT', id: of.photo } : evidence;
      const why = await refused(of.paymentId, () => propose(of, 1_000n, { evidence: given }));
      expect(why.precondition).toBe(expected);
    });

    test.each([
      [
        'a problem report is open',
        (of: Kept) => world.claims.set(of.job.workOrderId, 'OPEN'),
        'PROBLEM_REPORT_OPEN',
      ],
      [
        'nobody knows whether the work was started',
        (of: Kept) => {
          scope(of.job, { workStart: 'NOT_KNOWN' });
        },
        'WORK_START_NOT_KNOWN',
      ],
      [
        'no work was started',
        (of: Kept) => {
          scope(of.job, { workStart: 'NOT_STARTED' });
        },
        'HOLD_NOT_KEPT',
      ],
      [
        'the work was completed',
        (of: Kept) => {
          completed(of.job);
          world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
        },
        'WORK_COMPLETED',
      ],
      [
        'the photo was taken away',
        (of: Kept) => world.records.set(of.job.workOrderId, []),
        'EVIDENCE_NOT_FOUND',
      ],
    ] as const)(
      '%s: neither proposed nor, when it came later, confirmed',
      async (_name, become, expected) => {
        const later_ = await kept();
        await propose(later_, 1_000n);
        become(later_);
        expect((await refused(later_.paymentId, () => confirm(later_))).precondition).toBe(
          expected,
        );
        const before = await kept();
        become(before);
        expect((await refused(before.paymentId, () => propose(before, 1_000n))).precondition).toBe(
          expected,
        );
      },
    );

    test('a report that the hold was charged, or a dispute of it, stops it', async () => {
      const charged = await kept();
      await propose(charged, 1_000n);
      await chargeReported(charged);
      expect((await refused(charged.paymentId, () => confirm(charged))).precondition).toBe(
        'CHARGE_REPORTED',
      );
      const disputed = await kept();
      await disputeReported(disputed);
      expect((await refused(disputed.paymentId, () => propose(disputed, 1n))).precondition).toBe(
        'CHARGE_REPORTED',
      );
    });

    test.each([
      ['a report that the hold was charged', (of: Kept) => chargeReported(of)],
      ['such a report with the decided amount', (of: Kept) => chargeReported(of, usd(1_000n))],
      ['a dispute of the hold', (of: Kept) => disputeReported(of)],
    ] as const)(
      '%s between the confirmation and the send: nothing is sent, and a person has it',
      async (_name, news) => {
        const of = await kept();
        await propose(of, 1_000n);
        const asked = followUpOf(await confirm(of));
        await news(of);
        await app.providerCalls.advance(asked);
        await app.providerCalls.advance({ ...asked, read: true });
        expect(fake.scripts.capture.callCount).toBe(0);
        expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
        expect(await fees(of.paymentId)).toEqual([]);
        expect(await itemsOf(of.paymentId)).toEqual(
          expect.arrayContaining(['HOLD_NOT_RELEASED', 'PROVIDER_CALL_NOT_SENT']),
        );
        // nor does anybody charge it a second time by another decision
        expect((await refused(of.paymentId, () => propose(of, 1_000n))).precondition).toBe(
          'CHARGE_REPORTED',
        );
      },
    );

    test('confirming: the hold must still be kept, and must still be the one the proposal is about', async () => {
      const closed = await kept();
      await propose(closed, 1_000n);
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          `UPDATE commerce.reconciliation_items
              SET status = 'RESOLVED', resolved_at = detected_at, resolved_by_user_id = $2
            WHERE payment_id = $1`,
          [closed.paymentId, STAFF],
        );
      });
      expect((await refused(closed.paymentId, () => confirm(closed))).precondition).toBe(
        'HOLD_NOT_KEPT',
      );

      const replaced = await kept();
      await propose(replaced, 1_000n);
      await rows(
        `INSERT INTO commerce.payment_authorizations
           (payment_id, currency, sequence_number, scope_version_id, amount_minor, provider_reference,
            authorized_at)
         SELECT payment_id, currency, 2, scope_version_id, amount_minor, 'pi_second', authorized_at
           FROM commerce.payment_authorizations WHERE payment_id = $1`,
        [replaced.paymentId],
      );
      expect((await refused(replaced.paymentId, () => confirm(replaced))).precondition).toBe(
        'HOLD_NOT_KEPT',
      );
    });

    test('nobody can say whether a problem report is open: neither proposed nor confirmed', async () => {
      const of = await kept();
      world.claims.set(of.job.workOrderId, 'UNKNOWN');
      expect((await refused(of.paymentId, () => propose(of, 1_000n))).code).toBe(
        'COMMERCE_PORT_UNAVAILABLE',
      );
      world.claims.delete(of.job.workOrderId);
      await propose(of, 1_000n);
      world.claims.set(of.job.workOrderId, 'UNKNOWN');
      expect((await refused(of.paymentId, () => confirm(of))).code).toBe(
        'COMMERCE_PORT_UNAVAILABLE',
      );
    });

    test('a raise of the hold whose answer was lost: nothing is charged while nobody knows it', async () => {
      const of = await held();
      approveChange(world, of.job, usd(of.job.price.amountMinor + 1_000n));
      const { version } = await view(of.paymentId);
      const raise = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(of.job.payerUserId),
          paymentId: of.paymentId,
          expectedVersion: version,
        }),
      );
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'adjustAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(raise));
      await endStarted(of);
      expect((await refused(of.paymentId, () => propose(of, 1_000n))).precondition).toBe(
        'EARLIER_REQUEST_UNDECIDED',
      );
    });

    test('an ended payment of the same job is reported as charged: the kept hold is not charged as well', async () => {
      const first = await held();
      const lapsed = followUpOf(await captureAsk(first.paymentId));
      fake.scripts.capture.script(answer('DECLINED', first.hold, null));
      await app.providerCalls.advance(lapsed);
      fake.scripts.getPaymentStatus.script(holdReads(first, 'DECLINED'));
      await look(first.paymentId, lapsed.operationId);
      await reconcile(
        first.paymentId,
        lapsed.operationId,
        'CONFIRM',
        STAFF,
        await latestRead(lapsed.operationId),
      );
      expect(await stateOf(first.paymentId)).toBe('AUTH_FAILED');
      const paymentId = await newPayment(first.job);
      const second: Kept = { ...first, paymentId, hold: await holdCard(first.job, paymentId) };
      await endStarted(second);
      await propose(second, 1_000n);
      await chargeReported(first);
      expect((await refused(second.paymentId, () => confirm(second))).precondition).toBe(
        'CHARGE_REPORTED',
      );
    });

    test('a report about the request itself: a decided charge is not taken back any more, although the work was completed', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      await report({
        subject: 'CAPTURE',
        outcome: 'DECLINED',
        providerReference: of.hold,
        operationId: asked.operationId,
        occurredAt: AT,
      });
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      await app.providerCalls.advance(asked);
      expect(fake.scripts.capture.callCount).toBe(0);
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:DECIDED']);
    });

    test('never by or for the homeowner or a member of the company', async () => {
      const of = await kept();
      const participant = 'COMMERCE_ACTOR_NOT_PERMITTED';
      const { payerUserId, payeeOrganizationId } = of.job;
      expect(
        (await refused(of.paymentId, () => propose(of, 1n, { actor: payerUserId }))).code,
      ).toBe(participant);
      await propose(of, 1n);
      expect((await refused(of.paymentId, () => confirm(of, payerUserId))).code).toBe(participant);
      world.memberships.set(OTHER_STAFF, [payeeOrganizationId]);
      expect((await refused(of.paymentId, () => confirm(of))).code).toBe(participant);
      expect((await refused(of.paymentId, () => withdraw(of))).code).toBe(participant);
    });

    test('one open decision: a second proposal and a release wait until it is taken back', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      expect((await refused(of.paymentId, () => propose(of, 2_000n))).precondition).toBe(
        'DECISION_OPEN',
      );
      expect((await refused(of.paymentId, () => free(of.paymentId))).precondition).toBe(
        'DECISION_OPEN',
      );
      const decisionId = await proposalOf(of.paymentId);
      await withdraw(of);
      expect(await audited(of.paymentId, 'payment.kept-hold.withdraw-proposal')).toMatchObject([
        {
          actor_id: OTHER_STAFF,
          reason: 'looked at the photo',
          after_summary: { kept_hold_decision_id: decisionId },
        },
      ]);
      expect(
        (await refused(of.paymentId, () => confirm(of, OTHER_STAFF, false, { decisionId })))
          .precondition,
      ).toBe('DECISION_ENDED');
      await propose(of, 2_000n);
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:WITHDRAWN', 'CHARGE:PROPOSED']);
    });

    test('two proposals, two confirmations, and a confirmation against its withdrawal at the same moment: one each', async () => {
      const of = await kept();
      const proposals = await Promise.allSettled([
        propose(of, 1_000n),
        propose(of, 2_000n, { actor: OTHER_STAFF }),
      ]);
      expect(proposals.filter((e) => e.status === 'fulfilled')).toHaveLength(1);
      expect(await decisionsOf(of.paymentId)).toHaveLength(1);
      const third = randomUUID();
      const known = {
        decisionId: await proposalOf(of.paymentId),
        version: (await view(of.paymentId)).version,
      };
      const confirms = await Promise.allSettled([
        confirm(of, third, false, known),
        confirm(of, randomUUID(), false, known),
      ]);
      expect(confirms.filter((e) => e.status === 'fulfilled')).toHaveLength(1);
      const requests = await rows(
        "SELECT 1 FROM commerce.provider_call_intents WHERE payment_id = $1 AND command = 'CapturePayment'",
        [of.paymentId],
      );
      expect(requests).toHaveLength(1);

      const other = await kept();
      await propose(other, 1_000n);
      const race = {
        decisionId: await proposalOf(other.paymentId),
        version: (await view(other.paymentId)).version,
      };
      const ends = await Promise.allSettled([
        confirm(other, OTHER_STAFF, false, race),
        withdraw(other, STAFF, false, race),
      ]);
      expect(ends.filter((e) => e.status === 'fulfilled')).toHaveLength(1);
    });

    test('the work is completed while the proposal waits: the ordinary charge wins and the proposal ends', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      completed(of.job);
      const decisionId = await proposalOf(of.paymentId);
      const charge = followUpOf(await captureAsk(of.paymentId));
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:OVERTAKEN']);
      expect(
        (await refused(of.paymentId, () => confirm(of, OTHER_STAFF, false, { decisionId })))
          .precondition,
      ).toBe('DECISION_ENDED');
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_all', of.job.price));
      await app.providerCalls.advance(charge);
      expect((await view(of.paymentId)).capture?.amount).toMatchObject({
        amount_minor: Number(of.job.price.amountMinor),
      });
    });

    test.each([
      [
        'the work was completed',
        (of: Kept) => {
          completed(of.job);
          world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
        },
      ],
      ['a problem report was opened', (of: Kept) => world.claims.set(of.job.workOrderId, 'OPEN')],
    ] as const)(
      '%s between the confirmation and the send: nothing is sent, the hold stands and the decision ended',
      async (_name, become) => {
        const of = await kept();
        await propose(of, 1_000n);
        const asked = followUpOf(await confirm(of));
        become(of);
        await app.providerCalls.advance(asked);
        await app.providerCalls.advance(asked);
        expect(fake.scripts.capture.callCount).toBe(0);
        expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
        expect(await statuses(of.paymentId)).toEqual(['CHARGE:OVERTAKEN']);
        expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
      },
    );

    test('taken back because the work was completed, the finished work is then charged as usual', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      await app.providerCalls.advance(asked);
      world.assignmentEnds.delete(of.job.serviceRequestId);
      for (const item of (await view(of.paymentId)).reconciliation_items) {
        if (item.status !== 'OPEN' || item.kind === 'HOLD_NOT_RELEASED') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'the work was completed',
            expectedVersion: item.version,
          }),
        );
      }
      const charge = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_all', of.job.price));
      expect(await app.providerCalls.advance(charge)).toMatchObject({ kind: 'APPLIED' });
      expect(await fees(of.paymentId)).toEqual([
        { basis: String(of.job.price.amountMinor), fee: '1255' },
      ]);
    });

    test('another domain cannot be read just before the send: nothing is sent and nothing is given up', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      world.failScope = true;
      await app.providerCalls.advance(asked);
      expect(fake.scripts.capture.callCount).toBe(0);
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:DECIDED']);
      world.failScope = false;
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(1_000n)));
      await app.providerCalls.advance({ ...asked, read: true, sendAgain: true });
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
    });

    test('a lost answer: unknown, read, confirmed by a person; never sent twice, and no other decision meanwhile', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      expect((await refused(of.paymentId, () => propose(of, 500n))).precondition).toBe(
        'DECISION_OPEN',
      );
      expect((await refused(of.paymentId, () => free(of.paymentId))).precondition).toBe(
        'DECISION_OPEN',
      );
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: 'ch_found',
          amount: usd(1_000n),
          occurredAt: AT,
        }),
      );
      await look(of.paymentId, asked.operationId);
      await reconcile(of.paymentId, asked.operationId, 'CONFIRM');
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await fees(of.paymentId)).toEqual([{ basis: '1000', fee: '100' }]);
      expect(await itemsOf(of.paymentId)).toEqual([]);
    });

    test('decided again after a declined charge: an item about the customer record stays open', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(followUpOf(await confirm(of)));
      await inTx((tx) => openCustomerItem(tx, of, fake.providers.provider));
      await propose(of, 900n);
      expect(await itemsOf(of.paymentId)).toContain('PROVIDER_DECLINED');
      await confirm(of);
      const left = await itemsOf(of.paymentId);
      expect(left).toContain('CONFIRMATION_REQUIRED');
      expect(left).not.toContain('PROVIDER_DECLINED');
    });

    test('G-COM-002-16: a decided charge that never arrived: two people end it, and it is asked for once more', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(asked);
      await inTx((tx) => ageTestPaymentCall(tx, asked.operationId, 23 * 3_600 + 1));
      const none = succeed({ found: false as const });
      const stands = succeed({ found: false as const, holdStands: true as const });
      fake.scripts.getPaymentStatus.script(none, none, stands);
      await look(of.paymentId, asked.operationId);
      const read = (await view(of.paymentId)).intents.find(
        (i) => i.operation_id === asked.operationId,
      )?.not_taken?.read;
      expect(read).toMatchObject({ nothing_taken: true });
      await inTx(async (tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          operationId: asked.operationId,
          action: 'CONFIRM_NOT_TAKEN',
          reason: 'looked at the provider',
          expectedVersion: (await view(of.paymentId)).version,
          providerReadId: read?.id,
        }),
      );
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      // the decision is made again by two people, and whoever ended the first charge is neither of them
      await propose(of, 900n);
      expect(await appRejection(confirm(of))).toMatchObject({
        details: { precondition: 'SECOND_PERSON_NEEDED' },
      });
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(900n)));
      await app.providerCalls.advance(followUpOf(await confirm(of, randomUUID())));
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect(await fees(of.paymentId)).toEqual([{ basis: '900', fee: '90' }]);
      expect(await itemsOf(of.paymentId)).toEqual([]);
    });

    test('the provider answers another amount: not booked, a person looks', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_more', of.job.price));
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      expect(await fees(of.paymentId)).toEqual([]);
      expect((await itemsOf(of.paymentId)).length).toBeGreaterThan(1);
    });

    test.each([
      ['declined', (of: Kept) => answer('DECLINED', of.hold, null)],
      ['rejected', () => scriptedFailure(PROVIDER_REJECTED, 'capture') as never],
    ] as const)(
      'a charge the provider %s took nothing: another decision is possible, a charge or a release',
      async (_name, says) => {
        for (const next of ['CHARGE', 'RELEASE'] as const) {
          const of = await kept();
          await propose(of, 1_000n);
          fake.scripts.capture.script(says(of));
          await app.providerCalls.advance(followUpOf(await confirm(of)));
          expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
          if (next === 'RELEASE') {
            if (_name === 'declined') {
              // a declined charge stands in the way of a release that Fixora asks for, and here too
              const why = await appRejection(free(of.paymentId));
              expect(why.details?.precondition).toBeDefined();
              continue;
            }
            await free(of.paymentId);
            expect(await statuses(of.paymentId)).toEqual(['CHARGE:NOT_CHARGED', 'RELEASE:DECIDED']);
            continue;
          }
          await propose(of, 900n);
          fake.scripts.capture.script(answer('SUCCEEDED', 'ch_2', usd(900n)));
          await app.providerCalls.advance(followUpOf(await confirm(of)));
          expect(await stateOf(of.paymentId)).toBe('CAPTURED');
          expect(await statuses(of.paymentId)).toEqual(['CHARGE:NOT_CHARGED', 'CHARGE:DECIDED']);
          expect(await fees(of.paymentId)).toEqual([{ basis: '900', fee: '90' }]);
          expect(await itemsOf(of.paymentId)).toEqual([]);
        }
      },
    );

    test('a hold older than the provider keeps one is not charged', async () => {
      const of = await kept();
      later(HOLD_VALIDITY_MS);
      expect((await refused(of.paymentId, () => propose(of, 1n))).precondition).toBe('HOLD_LAPSED');
    });

    test('the database itself refuses a second open decision, an amount above the limit, one person for both steps, and any later change', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const [open] = await decisionsOf(of.paymentId);
      const charge = (limit: string, amount: string) => `
        INSERT INTO commerce.kept_hold_charges
          (payment_id, currency, payment_authorization_id, scope_version_id, hold_minor, chargeable_minor,
           amount_minor, evidence_kind, evidence_id, charged_for, proposed_audit_id)
        SELECT payment_id, currency, payment_authorization_id, scope_version_id, hold_minor, ${limit},
               ${amount}, evidence_kind, evidence_id, charged_for, proposed_audit_id
          FROM commerce.kept_hold_charges WHERE payment_id = $1`;
      const change = (set: string) =>
        `UPDATE commerce.kept_hold_decisions SET ${set} WHERE payment_id = $1`;
      for (const [sql, constraint] of [
        [charge('chargeable_minor', 'chargeable_minor + 1'), 'kept_hold_charges_chargeable_check'],
        [charge('hold_minor + 1', 'amount_minor'), 'kept_hold_charges_chargeable_check'],
        [charge('chargeable_minor', '0'), 'kept_hold_charges_amount_minor_check'],
        [
          `INSERT INTO commerce.kept_hold_decisions
             (payment_id, outcome, status, proposed_by_user_id, proposed_at,
              decided_by_user_id, decided_at)
           SELECT payment_id, 'RELEASE', 'DECIDED', proposed_by_user_id, proposed_at,
                  proposed_by_user_id, proposed_at
             FROM commerce.kept_hold_decisions WHERE payment_id = $1`,
          'kept_hold_decisions_open_key',
        ],
        [change('proposed_by_user_id = payment_id'), 'kept_hold_decisions_fixed'],
        [
          'UPDATE commerce.kept_hold_charges SET amount_minor = 2 WHERE payment_id = $1',
          'kept_hold_charges_append_only',
        ],
        [
          change(
            "status = 'DECIDED', decided_by_user_id = proposed_by_user_id, decided_at = proposed_at",
          ),
          'kept_hold_decisions_second_person_check',
        ],
        ['DELETE FROM commerce.kept_hold_decisions WHERE payment_id = $1', undefined],
      ] as const) {
        const error = await rows(sql, [of.paymentId]).then(
          () => undefined,
          (thrown: unknown) => thrown as { constraint?: string; cause?: { constraint?: string } },
        );
        expect(error, sql).toBeDefined();
        if (constraint !== undefined) {
          expect(error?.constraint ?? error?.cause?.constraint).toBe(constraint);
        }
      }
      expect(await decisionsOf(of.paymentId)).toEqual([open]);
    });
  });

  describe('what people see', () => {
    const options = (of: Kept, actor = STAFF, onePersonAllowed = false) =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        app.queries.getKeptHoldOptions({
          actor: person(actor),
          paymentId: of.paymentId,
          onePersonAllowed,
        }),
      );
    const wire = (amount: Money) => ({ amount_minor: Number(amount.amountMinor), currency: 'USD' });

    test('staff: the hold, the most that may be charged, the records, and no amount suggested', async () => {
      const of = await kept();
      const seen = await options(of);
      expect(seen).toMatchObject({
        held: wire(of.job.price),
        limit: wire(of.job.price),
        release_refusal: null,
        charge_refusal: null,
        records: [{ kind: 'PHOTO', id: of.photo, label: null }],
        proposal: null,
      });
      expect(JSON.stringify(seen)).not.toContain('suggest');
      // looking changes nothing and calls nobody
      expect(await decisionsOf(of.paymentId)).toEqual([]);
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
    });

    test.each([
      ['no item keeps it', async () => held(), 'HOLD_NOT_KEPT', 'HOLD_NOT_KEPT'],
      [
        'nobody knows whether work was started',
        async () => {
          const of = await kept();
          scope(of.job, { workStart: 'NOT_KNOWN' });
          return of;
        },
        null,
        'WORK_START_NOT_KNOWN',
      ],
      [
        'a problem report is open',
        async () => {
          const of = await kept();
          world.claims.set(of.job.workOrderId, 'OPEN');
          return of;
        },
        null,
        'PROBLEM_REPORT_OPEN',
      ],
      [
        'the hold was reported as charged',
        async () => {
          const of = await kept();
          await chargeReported(of);
          return of;
        },
        'EARLIER_REQUEST_UNDECIDED',
        'CHARGE_REPORTED',
      ],
    ] as const)(
      'staff: %s, and why each outcome is refused',
      async (_name, make, release, charge) => {
        const of = await make();
        const seen = await options(of);
        expect([seen.release_refusal, seen.charge_refusal]).toEqual([release, charge]);
        // the commands say the same
        const word = async (act: () => Promise<unknown>) =>
          (await refused(of.paymentId, act)).precondition;
        expect(await word(() => propose(of, 1n))).toBe(charge);
        if (release !== null) expect(await word(() => free(of.paymentId))).toBe(release);
      },
    );

    test('the second person sees the amount, the limit, the record and the first one’s words, and that is recorded', async () => {
      const of = await kept();
      await propose(of, 3_000n);
      const mine = await options(of);
      expect(mine).toMatchObject({
        release_refusal: 'DECISION_OPEN',
        charge_refusal: 'DECISION_OPEN',
        proposal: { proposed_by_you: true, confirm_refusal: 'SECOND_PERSON_NEEDED' },
      });
      expect((await options(of, STAFF, true)).proposal?.confirm_refusal).toBeNull();
      const theirs = await options(of, OTHER_STAFF);
      expect(theirs.proposal).toMatchObject({
        reason: 'two hours of work and a valve',
        proposed_by_you: false,
        confirm_refusal: null,
        decision: {
          status: 'PROPOSED',
          charge: {
            amount: wire(usd(3_000n)),
            held: wire(of.job.price),
            limit: wire(of.job.price),
            charged_for: 'WORK_AND_MATERIALS',
            evidence: { kind: 'PHOTO', id: of.photo },
          },
        },
      });
      expect(theirs.limit).toEqual(wire(of.job.price));
      expect(
        (await audited(of.paymentId, 'payment.kept-hold.read-reason')).map((row) => row.actor_id),
      ).toContain(OTHER_STAFF);
      world.records.set(of.job.workOrderId, []);
      expect((await options(of, OTHER_STAFF)).proposal?.confirm_refusal).toBe('EVIDENCE_NOT_FOUND');
    });

    test('the payer, or a member of the paid company, sees neither the records nor the proposal and its words', async () => {
      const of = await kept();
      await propose(of, 3_000n);
      const member = randomUUID();
      world.memberships.set(member, [of.job.payeeOrganizationId]);
      for (const insider of [of.job.payerUserId, member]) {
        const seen = await options(of, insider);
        expect(seen).toMatchObject({ records: [], proposal: null, limit: null });
        expect(seen.release_refusal).not.toBeNull();
        expect(seen.charge_refusal).not.toBeNull();
        for (const secret of ['a valve', STAFF, of.photo]) {
          expect(JSON.stringify(seen)).not.toContain(secret);
        }
      }
      // nobody read the first person's words
      expect(await audited(of.paymentId, 'payment.kept-hold.read-reason')).toEqual([]);
    });

    /** What the homeowner and the company are told about the job. */
    const told = async (of: Kept) => ({
      payer: (
        await app.queries.getPayment({ kind: 'payer', userId: of.job.payerUserId }, of.paymentId)
      ).unfinished_work_charge,
      company: (
        await app.queries.getContractorPayouts(of.job.payeeOrganizationId)
      ).unfinished_jobs.map((job) => job.outcome),
    });
    /** What the homeowner's page goes by: a request that waits, or a person who has it. */
    const payerSees = async (of: Kept) => {
      const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
      const { state, requests } = await app.queries.getPayment(payer, of.paymentId);
      return { state, waiting: requests.some((request) => request.status === 'WAITING') };
    };
    test.each([
      ['a report that the hold was charged', (of: Kept) => chargeReported(of)],
      ['a report of another amount', (of: Kept) => chargeReported(of, usd(700n))],
      ['a dispute of the hold', (of: Kept) => disputeReported(of)],
    ] as const)(
      '%s stops a decided charge: neither the homeowner nor the company is given the decided amount any more',
      async (_name, news) => {
        const of = await kept();
        await propose(of, 1_000n);
        const asked = followUpOf(await confirm(of));
        expect(await told(of)).toMatchObject({
          payer: { amount: wire(usd(1_000n)) },
          company: ['BEING_CHARGED'],
        });
        expect(await payerSees(of)).toEqual({ state: 'CAPTURE_PENDING', waiting: true });
        await news(of);
        await app.providerCalls.advance(asked);
        expect(await told(of)).toEqual({ payer: null, company: ['BEING_CHECKED'] });
        expect(await payerSees(of)).toEqual({ state: 'CAPTURE_PENDING', waiting: false });
      },
    );

    const chargeAgain = async (of: Kept) => {
      const { version } = await view(of.paymentId);
      return followUpOf(
        await inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            expectedVersion: version,
            reason: 'the work is done',
          }),
        ),
      );
    };

    test.each([
      ['the declined decision', false, ['CHARGE:NOT_CHARGED']],
      ['and a newer proposal', true, ['CHARGE:NOT_CHARGED', 'CHARGE:OVERTAKEN']],
    ] as const)(
      'a decided charge was declined, the work was completed and charged again in full: %s ended, and nobody is told the old amount',
      async (_name, proposedAgain, ends) => {
        const of = await kept();
        await propose(of, 1_000n);
        fake.scripts.capture.script(answer('DECLINED', of.hold, null));
        await app.providerCalls.advance(followUpOf(await confirm(of)));
        // the provider took nothing: a person looks, and nobody is given an amount as charged
        expect(await told(of)).toEqual({ payer: null, company: ['BEING_CHECKED'] });
        expect(await payerSees(of)).toEqual({ state: 'CAPTURE_PENDING', waiting: false });
        if (proposedAgain) await propose(of, 900n);
        completed(of.job);
        const again = await chargeAgain(of);
        expect(await statuses(of.paymentId)).toEqual(ends);
        expect(await told(of)).toEqual({ payer: null, company: [] });
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_full', of.job.price));
        expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
        expect((await view(of.paymentId)).capture?.amount).toEqual(wire(of.job.price));
        expect(await told(of)).toEqual({ payer: null, company: [] });
      },
    );

    test('a decided charge took nothing, a newer one was proposed, and the hold turns out to be gone: the payment ends, and no proposal waits on it', async () => {
      const of = await kept(usd(20_000n));
      await propose(of, 6_000n);
      const ask = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(ask);
      await propose(of, 5_000n);
      expect(await statuses(of.paymentId)).toContain('CHARGE:PROPOSED');
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of.paymentId, ask.operationId);
      await reconcile(
        of.paymentId,
        ask.operationId,
        'CONFIRM',
        OTHER_STAFF,
        await latestRead(ask.operationId),
      );
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      expect(await statuses(of.paymentId)).toEqual(['CHARGE:NOT_CHARGED', 'CHARGE:OVERTAKEN']);
      expect(await fees(of.paymentId)).toEqual([]);
    });

    test.each([
      ['nothing newer', false, ['CHARGE:DECIDED'], ['DECIDED']],
      [
        'a newer proposal that waits',
        true,
        ['CHARGE:NOT_CHARGED', 'CHARGE:OVERTAKEN'],
        ['DECIDED', 'OVERTAKEN'],
      ],
    ] as const)(
      'a decided charge was said to have taken nothing and one person confirms that it was made, with %s: everybody is told of that decision',
      async (_name, newer, stored, staffRead) => {
        const of = await kept(usd(20_000n));
        await propose(of, 6_000n);
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(ask);
        if (newer) await propose(of, 5_000n);
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true as const,
            subject: 'CAPTURE' as const,
            status: 'SUCCEEDED' as const,
            providerReference: of.hold,
            amount: usd(6_000n),
            occurredAt: AT,
          }),
        );
        await look(of.paymentId, ask.operationId);
        await reconcile(
          of.paymentId,
          ask.operationId,
          'CONFIRM',
          STAFF,
          await latestRead(ask.operationId),
        );
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        // recorded with its fee, by one person
        expect(await fees(of.paymentId)).toHaveLength(1);
        expect(await statuses(of.paymentId)).toEqual(stored);
        const { kept_hold_decisions: decisions } = await view(of.paymentId);
        expect(decisions.map((d) => d.status).sort()).toEqual(staffRead);
        const made = decisions.find((d) => d.status === 'DECIDED');
        expect(await told(of)).toEqual({
          payer: {
            amount: wire(usd(6_000n)),
            charged_for: 'WORK_AND_MATERIALS',
            decided_at: made?.decided_at,
          },
          company: ['CHARGED'],
        });
      },
    );

    test('staff freed the hold and the provider had charged it: the homeowner is told the real charge, the company only that there was one', async () => {
      const of = await kept();
      const asked = followUpOf(await free(of.paymentId));
      expect((await told(of)).company).toEqual(['NOTHING_CHARGED']);
      fake.scripts.releaseAuthorization.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(asked);
      expect((await told(of)).company).toEqual(['BEING_CHECKED']);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      await look(of.paymentId, asked.operationId);
      await reconcile(
        of.paymentId,
        asked.operationId,
        'CONFIRM',
        OTHER_STAFF,
        await latestRead(asked.operationId),
      );
      const { capture, state } = await view(of.paymentId);
      expect(state).toBe('CAPTURED');
      expect(capture?.amount).toEqual(wire(of.job.price));
      expect(await told(of)).toEqual({
        payer: { amount: wire(of.job.price), charged_for: null, decided_at: capture?.captured_at },
        company: ['CHARGED'],
      });
    });

    test('the homeowner learns the amount and what it is for, the company only the decision; neither who or why', async () => {
      const of = await kept();
      const payer = () =>
        app.queries.getPayment({ kind: 'payer', userId: of.job.payerUserId }, of.paymentId);
      const company = () => app.queries.getContractorPayouts(of.job.payeeOrganizationId);
      await propose(of, 3_000n);
      expect((await payer()).unfinished_work_charge).toBeNull();
      expect((await company()).unfinished_jobs).toEqual([]);
      const asked = followUpOf(await confirm(of));
      const charge = { amount: wire(usd(3_000n)), decided_at: world.now.toISOString() };
      expect((await payer()).unfinished_work_charge).toEqual({
        ...charge,
        charged_for: 'WORK_AND_MATERIALS',
      });
      expect((await company()).unfinished_jobs).toEqual([
        {
          work_order_id: of.job.workOrderId,
          outcome: 'BEING_CHARGED',
          decided_at: charge.decided_at,
        },
      ]);
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(3_000n)));
      await app.providerCalls.advance(asked);
      expect((await company()).unfinished_jobs[0]?.outcome).toBe('CHARGED');
      expect((await payer()).capture?.amount).toEqual(wire(usd(3_000n)));
      for (const seen of [await payer(), await company()]) {
        const text = JSON.stringify(seen);
        for (const secret of [STAFF, OTHER_STAFF, 'a valve', of.photo]) {
          expect(text).not.toContain(secret);
        }
      }

      const freed_ = await kept();
      await free(freed_.paymentId);
      expect(
        (await app.queries.getContractorPayouts(freed_.job.payeeOrganizationId)).unfinished_jobs,
      ).toMatchObject([{ outcome: 'NOTHING_CHARGED' }]);
      const staff = await view(freed_.paymentId);
      expect(staff.hold_release_request).toMatchObject({ resolution: null });
      expect(staff.intents.map((i) => i.command)).not.toContain('ReleaseAuthorization');
      expect(staff.kept_hold_decisions).toMatchObject([{ outcome: 'RELEASE', status: 'DECIDED' }]);
    });
  });

  describe('the provider answered the release with "it was charged"', () => {
    /** Cancelled before any work, the release was asked for, and the provider says that the hold was charged. */
    async function releaseSaysCharged() {
      const of = await held();
      scope(of.job, { workOrderState: 'CANCELLED' });
      fake.scripts.releaseAuthorization.script(answer('DECLINED', of.hold, null));
      await check();
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
      const operationId = (await view(of.paymentId)).hold_release_request?.operation_id;
      if (operationId === undefined) throw new Error('no release');
      return { of, operationId };
    }

    test('read, confirmed, recorded once without a fee or a payout, and refunded the ordinary way', async () => {
      const { of, operationId } = await releaseSaysCharged();
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      await look(of.paymentId, operationId);
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
      const readId = await latestRead(operationId);
      await reconcile(of.paymentId, operationId, 'CONFIRM', OTHER_STAFF, readId);
      const after = await view(of.paymentId);
      expect(after.state).toBe('CAPTURED');
      // nobody decided this charge, and the homeowner is told of it all the same
      expect(after.unfinished_work_charge).toEqual({
        amount: after.capture?.amount,
        charged_for: null,
        decided_at: after.capture?.captured_at,
      });
      expect(after.capture?.amount).toMatchObject({
        amount_minor: Number(of.job.price.amountMinor),
      });
      expect(await itemsOf(of.paymentId)).toEqual([]);
      expect(await fees(of.paymentId)).toEqual([]);
      expect(events().filter((e) => e === 'payment_captured')).toHaveLength(1);
      expect(events()).not.toContain('payment_authorization_voided');
      expect(await audited(of.paymentId, 'payment.reconcile.confirm')).toMatchObject([
        { before_summary: { state: 'VOID_PENDING' }, after_summary: { state: 'CAPTURED' } },
      ]);
      expect(
        await rows('SELECT 1 FROM commerce.payouts WHERE payment_id = $1', [of.paymentId]),
      ).toEqual([]);
      // the provider's own report comes later, and a colleague confirms once more: nothing twice
      await chargeReported(of);
      const again = await appRejection(
        reconcile(of.paymentId, operationId, 'CONFIRM', STAFF, readId),
      );
      expect(again.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(
        await rows('SELECT 1 FROM commerce.payment_captures WHERE payment_id = $1', [of.paymentId]),
      ).toHaveLength(1);

      // the ordinary refund, as for any charge: a part first, then the rest
      await refund(of.paymentId, 1_000n);
      await refund(of.paymentId, of.job.price.amountMinor - 1_000n);
      expect(await stateOf(of.paymentId)).toBe('REFUNDED');
    });

    test.each([
      ['a report of another amount that names only the hold, after the read', 'AFTER'],
      ['a report since the read that nothing was charged', 'DECLINED'],
    ] as const)('%s: not booked', async (_name, which) => {
      const { of, operationId } = await releaseSaysCharged();
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      await look(of.paymentId, operationId);
      const readId = await latestRead(operationId);
      if (which === 'AFTER') await chargeReported(of, usd(1n));
      if (which === 'DECLINED') {
        await report({
          subject: 'CAPTURE',
          outcome: 'DECLINED',
          providerReference: of.hold,
          occurredAt: AT,
        });
      }
      const error = await appRejection(
        reconcile(of.paymentId, operationId, 'CONFIRM', STAFF, readId),
      );
      expect(error.details).toMatchObject({ reason: 'REPORT_DISAGREES' });
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
    });

    test('the work was completed meanwhile: the release is not taken back, so nobody charges the hold a second time', async () => {
      const { of, operationId } = await releaseSaysCharged();
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      await look(of.paymentId, operationId);
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
    });

    describe('what does not fit together needs a second person', () => {
      const wire = (amount: Money) => ({
        amount_minor: Number(amount.amountMinor),
        currency: amount.currency,
      });
      const reported = async (of: Kept) => (await view(of.paymentId)).reported_charge;
      /** One person asks about the release, and the provider shows this. */
      const shows = async (
        { of, operationId }: Awaited<ReturnType<typeof releaseSaysCharged>>,
        shown: Money | 'GONE',
        actor = STAFF,
      ) => {
        fake.scripts.getPaymentStatus.script(
          shown === 'GONE' ? holdReads(of, 'DECLINED') : holdReads(of, 'SUCCEEDED', shown),
        );
        await look(of.paymentId, operationId, actor);
        return latestRead(operationId);
      };
      const settle = (
        { of, operationId }: Awaited<ReturnType<typeof releaseSaysCharged>>,
        readId: string | undefined,
        actor = OTHER_STAFF,
      ) => reconcile(of.paymentId, operationId, 'CONFIRM', actor, readId);
      const releaseReport = (
        { of, operationId }: Awaited<ReturnType<typeof releaseSaysCharged>>,
        outcome: 'CONFIRMED' | 'DECLINED',
      ) =>
        report({
          subject: 'AUTHORIZATION_RELEASE',
          operationId,
          outcome,
          providerReference: of.hold,
          ...(outcome === 'CONFIRMED' ? { amount: usd(1n) } : {}),
          occurredAt: AT,
        });

      test('no report exists, and only a read of the release showed a charge: a later report that the hold was freed ends nothing by itself', async () => {
        for (const showedCharge of [true, false]) {
          const of = await held();
          scope(of.job, { workOrderState: 'CANCELLED' });
          fake.scripts.releaseAuthorization.script(
            scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
          );
          await check();
          const operationId = (await view(of.paymentId)).hold_release_request?.operation_id;
          if (operationId === undefined) throw new Error('no release');
          if (showedCharge) await shows({ of, operationId }, usd(700n));
          await report({
            subject: 'AUTHORIZATION_RELEASE',
            operationId,
            outcome: 'CONFIRMED',
            providerReference: of.hold,
            amount: of.job.price,
            occurredAt: AT,
          });
          expect(await stateOf(of.paymentId)).toBe(showedCharge ? 'VOID_PENDING' : 'VOIDED');
        }
      });

      test('less than the hold was charged: one asks, another confirms, and it is recorded as it is, then refunded', async () => {
        const said = await releaseSaysCharged();
        const { of, operationId } = said;
        expect(await reported(of)).toBeNull();
        const readId = await shows(said, usd(700n));
        expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
        expect(await reported(of)).toEqual({
          operation_id: operationId,
          read_by_user_id: STAFF,
          shown: 'CHARGED',
          charged_amount: wire(usd(700n)),
        });
        const alone = await appRejection(settle(said, readId, STAFF));
        expect(alone.details).toMatchObject({ reason: 'SECOND_PERSON_NEEDED' });
        const member = randomUUID();
        world.memberships.set(member, [of.job.payeeOrganizationId]);
        for (const party of [of.job.payerUserId, member]) {
          await appRejection(settle(said, readId, party));
        }
        expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');

        await settle(said, readId);
        const after = await view(of.paymentId);
        expect(after.state).toBe('CAPTURED');
        expect(after.capture?.amount).toEqual(wire(usd(700n)));
        expect(after.reported_charge).toBeNull();
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(await fees(of.paymentId)).toEqual([]);
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
        await app.jobs.evaluatePayouts();
        expect(
          await rows('SELECT 1 FROM commerce.payouts WHERE payment_id = $1', [of.paymentId]),
        ).toEqual([]);
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
        expect(events().filter((e) => e === 'payment_captured')).toHaveLength(1);
        const charge = { amount: wire(usd(700n)), decided_at: after.capture?.captured_at };
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        expect((await app.queries.getPayment(payer, of.paymentId)).unfinished_work_charge).toEqual({
          ...charge,
          charged_for: null,
        });
        expect(
          (await app.queries.getContractorPayouts(of.job.payeeOrganizationId)).unfinished_jobs,
        ).toEqual([
          {
            work_order_id: of.job.workOrderId,
            outcome: 'CHARGED',
            decided_at: charge.decided_at,
          },
        ]);
        expect(await audited(of.paymentId, 'payment.reconcile.confirm')).toMatchObject([
          {
            before_summary: { state: 'VOID_PENDING' },
            after_summary: {
              state: 'CAPTURED',
              read_by_user_id: STAFF,
              confirmed_by_user_id: OTHER_STAFF,
              provider_showed: 'CHARGED',
            },
          },
        ]);
        await refund(of.paymentId, 100n);
        await refund(of.paymentId, 600n);
        expect(await stateOf(of.paymentId)).toBe('REFUNDED');
      });

      test('staff had decided to free the hold: the decision stays, and the company sees the job once', async () => {
        const of = await kept();
        fake.scripts.releaseAuthorization.script(answer('DECLINED', of.hold, null));
        await app.providerCalls.advance(followUpOf(await free(of.paymentId)));
        const operationId = (await view(of.paymentId)).hold_release_request?.operation_id;
        if (operationId === undefined) throw new Error('no release');
        const said = { of, operationId };
        await settle(said, await shows(said, usd(700n)));
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect(await statuses(of.paymentId)).toEqual(['RELEASE:DECIDED']);
        expect(
          (await app.queries.getContractorPayouts(of.job.payeeOrganizationId)).unfinished_jobs,
        ).toMatchObject([{ work_order_id: of.job.workOrderId, outcome: 'CHARGED' }]);
      });

      test('exactly the hold, and an earlier report of another amount: a second person confirms what the provider shows', async () => {
        const said = await releaseSaysCharged();
        await chargeReported(said.of, usd(1n));
        const readId = await shows(said, said.of.job.price);
        expect(await reported(said.of)).toMatchObject({
          shown: 'CHARGED',
          charged_amount: wire(said.of.job.price),
        });
        expect((await appRejection(settle(said, readId, STAFF))).details).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await settle(said, readId);
        expect((await view(said.of.paymentId)).capture?.amount).toEqual(wire(said.of.job.price));
        expect(await itemsOf(said.of.paymentId)).toEqual([]);
      });

      test('the provider said "charged", and its record shows the hold gone: a second person confirms, and it is freed', async () => {
        const said = await releaseSaysCharged();
        await chargeReported(said.of);
        const readId = await shows(said, 'GONE');
        expect(await reported(said.of)).toMatchObject({ shown: 'GONE', charged_amount: null });
        expect((await appRejection(settle(said, readId, STAFF))).details).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await settle(said, readId);
        expect(await stateOf(said.of.paymentId)).toBe('VOIDED');
        expect(await itemsOf(said.of.paymentId)).toEqual([]);
        expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
        expect(
          await rows('SELECT 1 FROM commerce.payment_captures WHERE payment_id = $1', [
            said.of.paymentId,
          ]),
        ).toEqual([]);
        expect(await audited(said.of.paymentId, 'payment.reconcile.confirm')).toMatchObject([
          { after_summary: { state: 'VOIDED', read_by_user_id: STAFF } },
        ]);
      });

      test.each([
        ['a charge of another amount', 'a report of yet another amount', 'CHARGE', usd(700n)],
        ['a charge of another amount', 'a report that the hold was freed', 'CONFIRMED', usd(700n)],
        ['the hold gone', 'a report of a charge', 'CHARGE', 'GONE'],
        ['the hold gone', 'a report that the release met a charge', 'DECLINED', 'GONE'],
      ] as const)(
        'the read shows %s, and since then came %s: read again first',
        async (_shown, _news, news, shown) => {
          const said = await releaseSaysCharged();
          const readId = await shows(said, shown);
          if (news === 'CHARGE') await chargeReported(said.of, usd(5n));
          else await releaseReport(said, news);
          const refusal = await appRejection(settle(said, readId));
          expect(refusal.details).toMatchObject({ reason: 'REPORT_DISAGREES' });
          expect(await stateOf(said.of.paymentId)).toBe('VOID_PENDING');
          expect((await itemsOf(said.of.paymentId)).length).toBeGreaterThan(0);
          // the way out stays: a newer read, and another person
          await settle(said, await shows(said, shown));
          expect(await stateOf(said.of.paymentId)).toBe(shown === 'GONE' ? 'VOIDED' : 'CAPTURED');
        },
      );

      test('a dispute is never set aside: the hold is not recorded as gone, but its charge can be recorded', async () => {
        const said = await releaseSaysCharged();
        await disputeReported(said.of);
        const gone = await appRejection(settle(said, await shows(said, 'GONE')));
        expect(gone.details).toMatchObject({ reason: 'CHARGE_REPORTED' });
        expect(await stateOf(said.of.paymentId)).toBe('VOID_PENDING');
        await settle(said, await shows(said, usd(700n)));
        expect(await stateOf(said.of.paymentId)).toBe('CAPTURED');
      });

      test('more than the hold is recorded as it is, so that all of it can be given back', async () => {
        const said = await releaseSaysCharged();
        const more = usd(said.of.job.price.amountMinor + 1n);
        await settle(said, await shows(said, more));
        expect(await view(said.of.paymentId)).toMatchObject({
          state: 'CAPTURED',
          capture: { amount: { amount_minor: Number(more.amountMinor) } },
          fee_splits: [],
          charge_difference: null,
        });
        expect(await itemsOf(said.of.paymentId)).toEqual([]);
        await refund(said.of.paymentId, more.amountMinor - 1n);
        await refund(said.of.paymentId, 1n);
        expect(await stateOf(said.of.paymentId)).toBe('REFUNDED');
      });
    });

    test('a read from before is not confirmed once a newer one shows nothing', async () => {
      const { of, operationId } = await releaseSaysCharged();
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      await look(of.paymentId, operationId);
      const older = await latestRead(operationId);
      fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      await look(of.paymentId, operationId);
      expect(
        (
          await refused(of.paymentId, () =>
            reconcile(of.paymentId, operationId, 'CONFIRM', STAFF, older),
          )
        ).reason,
      ).toBe('READ_REPLACED');
    });
  });

  describe('a release that was never done, and the work was completed meanwhile', () => {
    async function notReleased(times: number, failure: typeof PROVIDER_UNAVAILABLE) {
      const of = await held();
      const earlier = fake.scripts.releaseAuthorization.callCount;
      scope(of.job, { workOrderState: 'CANCELLED' });
      fake.scripts.releaseAuthorization.script(scriptedFailure(failure, 'releaseAuthorization'));
      await check();
      const operationId = (await view(of.paymentId)).hold_release_request?.operation_id;
      if (operationId === undefined) throw new Error('no release');
      for (let n = 1; n < times; n += 1) {
        fake.scripts.releaseAuthorization.script(scriptedFailure(failure, 'releaseAuthorization'));
        await look(of.paymentId, operationId, STAFF, 'SEND_AGAIN');
      }
      expect(fake.scripts.releaseAuthorization.callCount - earlier).toBe(times);
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
      completed(of.job);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      return { of, operationId };
    }

    test.each([
      ['was not reached', 1, PROVIDER_UNAVAILABLE],
      ['was not reached twice', 2, PROVIDER_UNAVAILABLE],
      ['refused the request', 1, PROVIDER_REJECTED],
    ] as const)(
      'the provider %s: a person takes the release back, and the work is charged at the agreed price',
      async (_name, times, failure) => {
        const { of, operationId } = await notReleased(times, failure);
        await look(of.paymentId, operationId);
        expect(fake.scripts.releaseAuthorization.callCount).toBe(times);
        expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
        expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
        world.assignmentEnds.delete(of.job.serviceRequestId);
        const charge = followUpOf(await captureAsk(of.paymentId));
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_ok', of.job.price));
        expect(await app.providerCalls.advance(charge)).toMatchObject({ kind: 'APPLIED' });
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect(await fees(of.paymentId)).toEqual([
          { basis: String(of.job.price.amountMinor), fee: '1255' },
        ]);
      },
    );

    test('a lost answer, or a report about the release: never taken back', async () => {
      const lost = await notReleased(1, PROVIDER_OUTCOME_UNKNOWN);
      fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      await look(lost.of.paymentId, lost.operationId);
      expect(await stateOf(lost.of.paymentId)).toBe('VOID_PENDING');

      const told = await notReleased(1, PROVIDER_REJECTED);
      await report({
        subject: 'AUTHORIZATION_RELEASE',
        outcome: 'DECLINED',
        providerReference: told.of.hold,
        amount: told.of.job.price,
        operationId: told.operationId,
        occurredAt: AT,
      });
      fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      await look(told.of.paymentId, told.operationId);
      expect(await stateOf(told.of.paymentId)).toBe('VOID_PENDING');
    });

    test('the job ends once more after that: staff can free the hold with a new request', async () => {
      const { of, operationId } = await notReleased(1, PROVIDER_REJECTED);
      await look(of.paymentId, operationId);
      scope(of.job, { workOrderState: 'CANCELLED', workStart: 'STARTED' });
      world.assignmentEnds.delete(of.job.serviceRequestId);
      const asked = followUpOf(await free(of.paymentId));
      expect(asked.operationId).not.toBe(operationId);
      fake.scripts.releaseAuthorization.script(freed(of));
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('VOIDED');
    });
  });

  describe('a false report that the hold of an ended payment was charged', () => {
    /** The hold lapsed before the charge, the payment ended, and then the provider reports a charge of it. */
    async function endedAndReported() {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(charge);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of.paymentId, charge.operationId);
      await reconcile(
        of.paymentId,
        charge.operationId,
        'CONFIRM',
        STAFF,
        await latestRead(charge.operationId),
      );
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      await chargeReported(of);
      expect(await noNewCard(of)).toBe('EARLIER_ANSWER_IN_CONFLICT');
      const authorize = (await view(of.paymentId)).intents.find(
        (i) => i.command === 'AuthorizePayment',
      );
      if (authorize === undefined) throw new Error('no hold request');
      return { of, operationId: authorize.operation_id };
    }
    const noNewCard = async (of: Kept) =>
      (await appRejection(newPayment(of.job))).details?.precondition;
    const gone = async (of: Kept, operationId: string) => {
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of.paymentId, operationId);
      return latestRead(operationId);
    };

    test('one person reads it, another confirms: a new card is held and charged', async () => {
      const { of, operationId } = await endedAndReported();
      const reported = async () => (await view(of.paymentId)).reported_charge;
      expect(await reported()).toEqual({
        operation_id: operationId,
        read_by_user_id: null,
        shown: null,
        charged_amount: null,
      });
      const readId = await gone(of, operationId);
      expect(await reported()).toEqual({
        operation_id: operationId,
        read_by_user_id: STAFF,
        shown: 'GONE',
        charged_amount: null,
      });
      const same = await refused(of.paymentId, () =>
        reconcile(of.paymentId, operationId, 'CONFIRM', STAFF, readId),
      );
      expect(same.reason).toBe('SECOND_PERSON_NEEDED');
      await reconcile(of.paymentId, operationId, 'CONFIRM', OTHER_STAFF, readId);
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      expect(await itemsOf(of.paymentId)).toEqual([]);
      expect(await reported()).toBeNull();
      expect(await audited(of.paymentId, 'payment.reconcile.false-charge')).toMatchObject([
        { after_summary: { read_by_user_id: STAFF, confirmed_by_user_id: OTHER_STAFF } },
      ]);
      const next = await newPayment(of.job);
      await holdCard(of.job, next);
      const charge = followUpOf(await captureAsk(next));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_new', of.job.price));
      expect(await app.providerCalls.advance(charge)).toMatchObject({ kind: 'APPLIED' });
    });

    test('a report after the read refuses the confirmation, and one after the confirmation refuses the card again', async () => {
      const { of, operationId } = await endedAndReported();
      const readId = await gone(of, operationId);
      await chargeReported(of);
      const newer = await refused(of.paymentId, () =>
        reconcile(of.paymentId, operationId, 'CONFIRM', OTHER_STAFF, readId),
      );
      expect(newer.reason).toBe('REPORT_DISAGREES');
      await reconcile(
        of.paymentId,
        operationId,
        'CONFIRM',
        OTHER_STAFF,
        await gone(of, operationId),
      );
      await chargeReported(of);
      expect(await noNewCard(of)).toBe('EARLIER_ANSWER_IN_CONFLICT');
    });

    test('never when the charge was disputed, nor when the read shows nothing', async () => {
      for (const shown of ['DISPUTED', 'NOTHING'] as const) {
        const { of, operationId } = await endedAndReported();
        if (shown === 'DISPUTED') await disputeReported(of);
        fake.scripts.getPaymentStatus.script(
          shown === 'NOTHING' ? succeed({ found: false as const }) : holdReads(of, 'DECLINED'),
        );
        await look(of.paymentId, operationId);
        // the page offers no confirmation that is always refused, but asking again may show the charge
        if (shown === 'DISPUTED') {
          expect((await view(of.paymentId)).reported_charge).toEqual({
            operation_id: operationId,
            read_by_user_id: null,
            shown: null,
            charged_amount: null,
          });
        }
        const why = await refused(of.paymentId, async () =>
          reconcile(
            of.paymentId,
            operationId,
            'CONFIRM',
            OTHER_STAFF,
            await latestRead(operationId),
          ),
        );
        expect(why.reason, shown).toBe(
          shown === 'DISPUTED' ? 'CHARGE_REPORTED' : 'NOTHING_TO_CONFIRM',
        );
        expect((await itemsOf(of.paymentId)).length, shown).toBeGreaterThan(0);
      }
    });
  });

  describe('the kept hold of an ended job was reported as charged', () => {
    const wire = (amount: Money) => ({
      amount_minor: Number(amount.amountMinor),
      currency: amount.currency,
    });
    const holdRequestOf = async (paymentId: string) => {
      const asked = (await view(paymentId)).intents.find((i) => i.command === 'AuthorizePayment');
      if (asked === undefined) throw new Error('no hold request');
      return asked.operation_id;
    };
    const reported = async (of: Kept) => (await view(of.paymentId)).reported_charge;
    type Shown = Money | 'HELD' | 'GONE' | 'NOTHING';
    /** One person asks the provider, and it shows this. */
    const shows = async (of: Kept, shown: Shown, actor = STAFF) => {
      fake.scripts.getPaymentStatus.script(
        shown === 'HELD'
          ? succeed({ found: false as const, holdStands: true as const })
          : shown === 'NOTHING'
            ? succeed({ found: false as const })
            : shown === 'GONE'
              ? holdReads(of, 'DECLINED')
              : holdReads(of, 'SUCCEEDED', shown),
      );
      const operationId = await holdRequestOf(of.paymentId);
      await look(of.paymentId, operationId, actor);
      return latestRead(operationId);
    };
    const settle = async (of: Kept, readId: string | undefined, actor = OTHER_STAFF) =>
      reconcile(of.paymentId, await holdRequestOf(of.paymentId), 'CONFIRM', actor, readId);
    const decisionEnds = async (of: Kept) => statuses(of.paymentId);
    const rowsOf = async (of: Kept, table: string) =>
      rows(`SELECT 1 FROM commerce.${table} WHERE payment_id = $1`, [of.paymentId]);

    test('the number of its charge had carried another request: that alert stays open after a false report and a decided charge', async () => {
      const of = await held();
      const charge = followUpOf(await captureAsk(of.paymentId));
      const { operationId } = charge;
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'capture',
          input: {
            operationId,
            authorizationReference: of.hold,
            amount: usd(100n),
            platformFee: usd(0n),
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
      await app.providerCalls.advance(charge);
      await inTx((tx) => ageTestPaymentCall(tx, operationId, 23 * 3_600 + 1));
      const stands = succeed({ found: false as const, holdStands: true as const });
      fake.scripts.getPaymentStatus.script(stands, stands);
      await look(of.paymentId, operationId);
      const { intents, version } = await view(of.paymentId);
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          operationId,
          action: 'CONFIRM_NOT_TAKEN',
          reason: 'looked at the provider',
          expectedVersion: version,
          providerReadId: intents.find((i) => i.operation_id === operationId)?.not_taken?.read?.id,
        }),
      );
      await endStarted(of);
      await chargeReported(of);
      await settle(of, await shows(of, 'HELD'));
      expect(await itemsOf(of.paymentId)).toEqual(['HOLD_NOT_RELEASED', 'PROVIDER_CALL_MISMATCH']);
      await propose(of, 500n, { actor: THIRD_STAFF });
      const asked = followUpOf(await confirm(of, randomUUID()));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(500n)));
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect(await itemsOf(of.paymentId)).toEqual(['PROVIDER_CALL_MISMATCH']);
    });

    test.each([
      ['the whole hold', null],
      ['less than the hold', 700n],
    ] as const)(
      '%s was charged: one asks, another confirms, and it is recorded without a fee or a payout, then refunded',
      async (_name, part) => {
        const of = await kept();
        const amount = part === null ? of.job.price : usd(part);
        await chargeReported(of, amount);
        const operationId = await holdRequestOf(of.paymentId);
        expect(await reported(of)).toEqual({
          operation_id: operationId,
          read_by_user_id: null,
          shown: null,
          charged_amount: null,
        });
        const readId = await shows(of, amount);
        // the read alone moves nothing
        expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
        expect(await reported(of)).toEqual({
          operation_id: operationId,
          read_by_user_id: STAFF,
          shown: 'CHARGED',
          charged_amount: wire(amount),
        });
        await settle(of, readId);
        const after = await view(of.paymentId);
        expect(after.state).toBe('CAPTURED');
        expect(after.capture?.amount).toEqual(wire(amount));
        expect(after.reported_charge).toBeNull();
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(await fees(of.paymentId)).toEqual([]);
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
        await app.jobs.evaluatePayouts();
        expect(await rowsOf(of, 'payouts')).toEqual([]);
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
        expect(events().filter((e) => e === 'payment_captured')).toHaveLength(1);
        // the homeowner and the company are told what was charged, and that nobody decided it
        const charge = { amount: wire(amount), decided_at: after.capture?.captured_at };
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        const seen = await app.queries.getPayment(payer, of.paymentId);
        expect(seen.unfinished_work_charge).toEqual({ ...charge, charged_for: null });
        expect(
          (await app.queries.getContractorPayouts(of.job.payeeOrganizationId)).unfinished_jobs,
        ).toEqual([
          {
            work_order_id: of.job.workOrderId,
            outcome: 'CHARGED',
            decided_at: charge.decided_at,
          },
        ]);
        expect(await audited(of.paymentId, 'payment.reconcile.confirm')).toMatchObject([
          {
            before_summary: { state: 'AUTHORIZED' },
            after_summary: {
              state: 'CAPTURED',
              read_by_user_id: STAFF,
              confirmed_by_user_id: OTHER_STAFF,
              provider_showed: 'CHARGED',
            },
          },
        ]);
        // once more, or a report again: nothing twice
        await chargeReported(of, amount);
        expect((await appRejection(settle(of, readId))).code).toBe(
          'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        );
        expect(await rowsOf(of, 'payment_captures')).toHaveLength(1);
        await refund(of.paymentId, 100n);
        await refund(of.paymentId, amount.amountMinor - 100n);
        expect(await stateOf(of.paymentId)).toBe('REFUNDED');
      },
    );

    test.each(['HELD', 'GONE'] as const)(
      'read as %s, then charged and disputed: the provider can be asked again, and two people record the charge',
      async (before) => {
        const of = await kept();
        await chargeReported(of);
        const old = await shows(of, before);
        expect(await reported(of)).toMatchObject({ shown: before });
        await disputeReported(of);
        // the old read is no answer to the dispute: nobody confirms it, and the request stays to ask about
        const operationId = await holdRequestOf(of.paymentId);
        expect(await reported(of)).toEqual({
          operation_id: operationId,
          read_by_user_id: null,
          shown: null,
          charged_amount: null,
        });
        expect(await refused(of.paymentId, () => settle(of, old))).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        });
        expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
        const now = await shows(of, of.job.price);
        expect(await reported(of)).toEqual({
          operation_id: operationId,
          read_by_user_id: STAFF,
          shown: 'CHARGED',
          charged_amount: wire(of.job.price),
        });
        expect(await refused(of.paymentId, () => settle(of, now, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await settle(of, now);
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect((await view(of.paymentId)).capture?.amount).toEqual(wire(of.job.price));
      },
    );

    test('reported after the second person confirmed a charge that was then not sent: the reported one is recorded', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      await chargeReported(of);
      // while the request may still be sent, nobody asks about the hold
      expect(await reported(of)).toBeNull();
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      const readId = await shows(of, of.job.price);
      await settle(of, readId);
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect((await view(of.paymentId)).capture?.amount).toEqual(wire(of.job.price));
      expect(await decisionEnds(of)).toEqual(['CHARGE:NOT_CHARGED']);
      expect(await itemsOf(of.paymentId)).toEqual([]);
      expect(await fees(of.paymentId)).toEqual([]);
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    /** A decided charge that the provider rejected, then a report: the hold's request and the charge's can both be read. */
    const twoRequests = async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const ask = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(ask);
      await chargeReported(of, usd(700n));
      return { of, hold: await holdRequestOf(of.paymentId), charge: ask.operationId };
    };
    const readAs = async (of: Kept, operationId: string, shown: Shown) => {
      fake.scripts.getPaymentStatus.script(
        shown === 'HELD'
          ? succeed({ found: false as const, holdStands: true as const })
          : shown === 'NOTHING'
            ? succeed({ found: false as const })
            : shown === 'GONE'
              ? holdReads(of, 'DECLINED')
              : holdReads(of, 'SUCCEEDED', shown),
      );
      await look(of.paymentId, operationId);
      return latestRead(operationId);
    };
    const ASKED = usd(1_000n);
    test.each([
      ['held', 'HELD', usd(700n)],
      ['gone', 'GONE', usd(700n)],
      ['charged', usd(700n), usd(900n)],
      ['charged', usd(700n), 'HELD'],
      ['charged', usd(700n), 'GONE'],
      ['held', 'HELD', ASKED],
      ['charged', usd(700n), 'NOTHING'],
    ] as const)(
      'two requests about one hold (%s, then something else): only the newest answer is confirmed, whichever request it was asked for',
      async (_name, older, newer) => {
        for (const olderOnHold of [true, false]) {
          const { of, hold, charge } = await twoRequests();
          const [first, second] = olderOnHold ? [hold, charge] : [charge, hold];
          const old = await readAs(of, first, older);
          const now = await readAs(of, second, newer);
          const refusal = await refused(of.paymentId, () =>
            reconcile(of.paymentId, first, 'CONFIRM', OTHER_STAFF, old),
          );
          expect(refusal).toMatchObject({ reason: 'READ_REPLACED' });
          // so nothing is set aside, and nothing is charged or freed
          expect(await refused(of.paymentId, () => propose(of, 2_000n))).toMatchObject({
            precondition: 'CHARGE_REPORTED',
          });
          expect((await refused(of.paymentId, () => free(of.paymentId))).code).toBe(
            'COMMERCE_PRECONDITION_NOT_MET',
          );
          expect(fake.scripts.capture.callCount).toBe(1);
          expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
          if (typeof newer === 'object' && newer !== ASKED) {
            // the page names the request to confirm, and that one is recorded as it is
            expect(await reported(of)).toMatchObject({
              operation_id: second,
              shown: 'CHARGED',
              charged_amount: wire(newer),
            });
            await reconcile(of.paymentId, second, 'CONFIRM', OTHER_STAFF, now);
            const after = await view(of.paymentId);
            expect([after.state, after.capture?.amount, after.fee_splits]).toEqual([
              'CAPTURED',
              wire(newer),
              [],
            ]);
          }
          await fresh();
        }
      },
    );

    test('the ordinary confirmation by one person is refused too, once the hold was read again', async () => {
      const { of, hold, charge } = await twoRequests();
      const old = await readAs(of, charge, ASKED);
      await readAs(of, hold, 'NOTHING');
      expect(
        await refused(of.paymentId, () =>
          reconcile(of.paymentId, charge, 'CONFIRM', OTHER_STAFF, old),
        ),
      ).toMatchObject({ reason: 'READ_REPLACED' });
    });

    test('no report exists, and only a read under the hold’s own request showed a charge: "gone" under the other one needs two people', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const { operationId: charge } = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance({ operationId: charge, read: false });
      const hold = await holdRequestOf(of.paymentId);
      // the hold's own request can be asked about only because the other one showed a charge
      await readAs(of, charge, usd(700n));
      await readAs(of, hold, usd(700n));
      const gone = await readAs(of, charge, 'GONE');
      const confirmGone = (actor: string) =>
        reconcile(of.paymentId, charge, 'CONFIRM', actor, gone);
      expect(await refused(of.paymentId, () => confirmGone(STAFF))).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await confirmGone(OTHER_STAFF);
      expect(await reported(of)).toBeNull();
    });

    test('a charge of another hold than the payment’s own was reported: neither "false" nor another charge is confirmed', async () => {
      for (const shown of ['GONE', usd(700n)] as const) {
        const { of, hold, charge } = await twoRequests();
        await report({
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          operationId: charge,
          providerReference: `pi_${randomUUID().slice(0, 12)}`,
          amount: usd(700n),
          occurredAt: AT,
        });
        const read = await readAs(of, hold, shown);
        expect(
          await refused(of.paymentId, () =>
            reconcile(of.paymentId, hold, 'CONFIRM', OTHER_STAFF, read),
          ),
        ).toMatchObject({ reason: 'REPORT_DISAGREES' });
        await fresh();
      }
    });

    test('G-COM-005-21: tries for different amounts asked for the same fee: only a try for the charged amount says how it is split', async () => {
      const of = await kept(usd(20_000n));
      const tried = async (amount: bigint, rateBps: number, version: number) => {
        later(60_000);
        world.policies.set('commerce.platform-fee', { version, values: { feeRateBps: rateBps } });
        await propose(of, amount);
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(ask);
        return ask.operationId;
      };
      // 1200.5, 1200.6 and 600.3 cents: Fixora's fee is rounded down
      await tried(12_005n, 1_000, 1);
      await tried(6_003n, 2_000, 2);
      const last = await tried(6_003n, 1_000, 3);
      expect(fake.sentInputs('capture')).toMatchObject([
        { platformFee: usd(1_200n) },
        { platformFee: usd(1_200n) },
        { platformFee: usd(600n) },
      ]);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount: usd(6_003n),
          occurredAt: AT,
          platformFee: usd(1_200n),
        }),
      );
      await look(of.paymentId, last);
      await reconcile(of.paymentId, last, 'CONFIRM', OTHER_STAFF, await latestRead(last));
      const after = await view(of.paymentId);
      expect(after).toMatchObject({ state: 'CAPTURED', capture: { amount: wire(usd(6_003n)) } });
      expect(after.fee_splits).toMatchObject([
        {
          platform_fee: wire(usd(1_200n)),
          payee_amount: wire(usd(4_803n)),
          policy_version: 2,
        },
      ]);
    });

    test.each([
      ['no newer decision', false],
      ['a newer proposal that waits', true],
    ] as const)(
      'G-COM-005-21: a decided charge that was made as decided, with a fee that fits no try, and %s: recorded without a fee, and still told as decided by Fixora',
      async (_name, newer) => {
        const of = await kept(usd(20_000n));
        await propose(of, 6_003n);
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(ask);
        if (newer) await propose(of, 5_000n);
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true as const,
            subject: 'CAPTURE' as const,
            status: 'SUCCEEDED' as const,
            providerReference: of.hold,
            amount: usd(6_003n),
            occurredAt: AT,
            platformFee: usd(1n),
          }),
        );
        await look(of.paymentId, ask.operationId);
        const readId = await latestRead(ask.operationId);
        expect(
          await refused(of.paymentId, () =>
            reconcile(of.paymentId, ask.operationId, 'CONFIRM', STAFF, readId),
          ),
        ).toMatchObject({ reason: 'SECOND_PERSON_NEEDED' });
        await reconcile(of.paymentId, ask.operationId, 'CONFIRM', OTHER_STAFF, readId);
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect(await fees(of.paymentId)).toEqual([]);
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(await statuses(of.paymentId)).toEqual(
          newer ? ['CHARGE:NOT_CHARGED', 'CHARGE:OVERTAKEN'] : ['CHARGE:DECIDED'],
        );
        // staff read that it was decided, not that it took nothing, although its request had been declined
        expect((await view(of.paymentId)).kept_hold_decisions.map((d) => d.status).sort()).toEqual(
          newer ? ['DECIDED', 'OVERTAKEN'] : ['DECIDED'],
        );
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        const told = (await app.queries.getPayment(payer, of.paymentId)).unfinished_work_charge;
        expect(told?.amount).toEqual(wire(usd(6_003n)));
        // `null` would say that nobody at Fixora decided it
        expect(told?.charged_for).not.toBeNull();
        const company = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
        expect(company.unfinished_jobs).toMatchObject([{ outcome: 'CHARGED' }]);
      },
    );

    test.each([
      ['its number had carried another request, for exactly that amount', 6_003n, true],
      ['another amount was charged', 6_002n, false],
    ] as const)(
      'a decided charge was not made as decided, %s: the decision ended, and nobody is told that staff decided it',
      async (_name, charged, numberUsed) => {
        const of = await kept(usd(20_000n));
        await propose(of, 6_003n);
        const ask = followUpOf(await confirm(of));
        if (numberUsed) {
          fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
          await callPaymentProvider(
            db(),
            fake.providers,
            {
              operation: 'capture',
              input: {
                operationId: ask.operationId,
                authorizationReference: of.hold,
                amount: usd(6_003n),
                platformFee: usd(0n),
              },
            },
            { correlationId: 'test', cancellation: NEVER_CANCELLED },
          );
        } else {
          fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        }
        await app.providerCalls.advance(ask);
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true as const,
            subject: 'CAPTURE' as const,
            status: 'SUCCEEDED' as const,
            providerReference: of.hold,
            amount: usd(charged),
            occurredAt: AT,
          }),
        );
        await look(of.paymentId, ask.operationId);
        const readId = await latestRead(ask.operationId);
        await reconcile(of.paymentId, ask.operationId, 'CONFIRM', OTHER_STAFF, readId);
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect(await fees(of.paymentId)).toEqual([]);
        expect(await statuses(of.paymentId)).toEqual(['CHARGE:NOT_CHARGED']);
        expect((await view(of.paymentId)).kept_hold_decisions.map((d) => d.status)).toEqual([
          'NOT_CHARGED',
        ]);
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        expect(
          (await app.queries.getPayment(payer, of.paymentId)).unfinished_work_charge,
        ).toMatchObject({ amount: wire(usd(charged)), charged_for: null });
      },
    );

    describe('two decisions of one payment: only the one whose request two people confirmed was carried out', () => {
      const showsCharged = (of: Kept, amount: bigint) =>
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount: usd(amount),
          occurredAt: AT,
          platformFee: usd(1n),
        });
      const decidedAndRejected = async (of: Kept, amount: bigint, chargedFor: string) => {
        await propose(of, amount, { chargedFor });
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(ask);
        later(60_000);
        return ask;
      };
      const recorded = async (of: Kept, operationId: string, amount: bigint) => {
        fake.scripts.getPaymentStatus.script(showsCharged(of, amount));
        await look(of.paymentId, operationId);
        const readId = await latestRead(operationId);
        await reconcile(of.paymentId, operationId, 'CONFIRM', OTHER_STAFF, readId);
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      };
      /** What staff read of each charge that was decided, and what the homeowner is told. */
      const told = async (of: Kept) => {
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        const { unfinished_work_charge: charge } = await app.queries.getPayment(
          payer,
          of.paymentId,
        );
        return {
          staff: (await view(of.paymentId)).kept_hold_decisions
            .filter((d) => d.charge !== null)
            .map((d) => [d.status, d.ended_at === null]),
          for: charge?.charged_for,
          at: charge?.decided_at,
        };
      };

      test('both of the charged amount: the homeowner is told of the second one, and staff see no end of it', async () => {
        const of = await kept(usd(20_000n));
        await decidedAndRejected(of, 6_003n, 'WORK');
        const ask = await decidedAndRejected(of, 6_003n, 'MATERIALS');
        // a newer proposal ended the second one, as it had taken nothing
        await propose(of, 5_000n);
        await recorded(of, ask.operationId, 6_003n);
        const second = (await view(of.paymentId)).kept_hold_decisions.find(
          (d) => d.charge?.charged_for === 'MATERIALS',
        );
        expect(await told(of)).toEqual({
          staff: [
            ['NOT_CHARGED', false],
            ['DECIDED', true],
            ['OVERTAKEN', false],
          ],
          for: 'MATERIALS',
          at: second?.decided_at,
        });
      });

      test('the hold was to be freed after a declined charge, and was charged for that amount: nobody decided it', async () => {
        const of = await kept(usd(20_000n));
        await decidedAndRejected(of, 6_003n, 'WORK');
        const freeing = followUpOf(await free(of.paymentId));
        fake.scripts.releaseAuthorization.script(answer('DECLINED', of.hold, null));
        await app.providerCalls.advance(freeing);
        expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
        await recorded(of, freeing.operationId, 6_003n);
        expect(await told(of)).toMatchObject({ staff: [['NOT_CHARGED', false]], for: null });
      });

      test('the number of the last request had carried another one, for the amount of an older declined decision: nobody decided it', async () => {
        const of = await kept(usd(20_000n));
        await decidedAndRejected(of, 6_003n, 'WORK');
        await propose(of, 5_000n, { chargedFor: 'MATERIALS' });
        const ask = followUpOf(await confirm(of));
        fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
        await callPaymentProvider(
          db(),
          fake.providers,
          {
            operation: 'capture',
            input: {
              operationId: ask.operationId,
              authorizationReference: of.hold,
              amount: usd(6_003n),
              platformFee: usd(0n),
            },
          },
          { correlationId: 'test', cancellation: NEVER_CANCELLED },
        );
        await app.providerCalls.advance(ask);
        await recorded(of, ask.operationId, 6_003n);
        expect(await told(of)).toMatchObject({
          staff: [
            ['NOT_CHARGED', false],
            ['NOT_CHARGED', false],
          ],
          for: null,
        });
      });
    });

    /** What the homeowner and the company are shown about a recorded charge. */
    const shownTo = async (of: Kept) => {
      const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
      const seen = await app.queries.getPayment(payer, of.paymentId);
      const company = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
      return {
        unfinished: seen.unfinished_work_charge !== null,
        owed: seen.charge_difference?.owed_back.amount_minor ?? null,
        company: company.unfinished_jobs.length > 0 ? 'UNFINISHED' : 'NOTHING',
        waits: company.pay_waiting.map((row) => row.work_order_id),
      };
    };
    const asEnded = { unfinished: true, owed: null, company: 'UNFINISHED', waits: [] };
    const asWork = (of: Kept, owed: number) => ({
      unfinished: false,
      owed,
      company: 'NOTHING',
      waits: [of.job.workOrderId],
    });

    test.each([
      ['more', 700n, 700],
      ['less', -700n, 0],
    ] as const)(
      'the work was completed after all, and then %s than the approved price is recorded: it is a charge for the work, not for an ended job',
      async (_name, by, owed) => {
        for (const before of ['KEPT', 'PROPOSED'] as const) {
          const of = await kept();
          if (before === 'PROPOSED') await propose(of, 1_000n);
          const amount = usd(of.job.price.amountMinor + by);
          await chargeReported(of, amount);
          completed(of.job);
          await settle(of, await shows(of, amount));
          expect(await stateOf(of.paymentId)).toBe('CAPTURED');
          expect(await shownTo(of), before).toEqual(asWork(of, owed));
          expect(await fees(of.paymentId)).toEqual([]);
          await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
          expect(await rowsOf(of, 'payouts')).toEqual([]);
        }
      },
    );

    test('the charge that staff decided was said to have taken nothing and was made after all, beside a newer proposal: it is still their decision, so nobody is asked who gets the money (G-COM-002-27)', async () => {
      const of = await kept(usd(20_000n));
      await propose(of, 6_000n);
      const ask = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(ask);
      await propose(of, 5_000n);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount: usd(6_000n),
          occurredAt: AT,
        }),
      );
      await look(of.paymentId, ask.operationId);
      await reconcile(
        of.paymentId,
        ask.operationId,
        'CONFIRM',
        STAFF,
        await latestRead(ask.operationId),
      );
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      expect(await statuses(of.paymentId)).toContain('CHARGE:NOT_CHARGED');
      await check();
      expect(await itemsOf(of.paymentId)).not.toContain('CHARGED_JOB_ENDED');
    });

    test('the job turns out otherwise after two people recorded the charge: the regular check corrects what it is for, and says when and why', async () => {
      const of = await kept();
      const amount = usd(of.job.price.amountMinor + 700n);
      await chargeReported(of, amount);
      await settle(of, await shows(of, amount));
      expect(await shownTo(of)).toEqual(asEnded);
      const corrections = async () =>
        (await readAuditEvents(db(), { actorId: RELEASE_HOLD_ACTOR.id }))
          .filter(
            (row) =>
              row.resource_id === of.paymentId && row.action === 'payment.recorded-charge.correct',
          )
          .map(({ before_summary, after_summary }) => ({ before_summary, after_summary }));
      // nothing changed: nothing is corrected
      await check();
      expect(await corrections()).toEqual([]);
      // two people recorded it, so nobody is asked about it as about an ordinary charge (G-COM-002-27)
      expect(await itemsOf(of.paymentId)).not.toContain('CHARGED_JOB_ENDED');
      later(60_000);
      completed(of.job);
      await check();
      await check();
      expect(await shownTo(of)).toEqual(asWork(of, 700));
      const first = {
        before_summary: { charge_is_for: 'ENDED' },
        after_summary: {
          charge_is_for: 'APPROVED_PRICE',
          job: 'RUNNING',
          corrected_at: world.now.toISOString(),
        },
      };
      expect(await corrections()).toEqual([first]);
      // nobody can tell for a while: what is shown stays
      const known = world.scopes.get(of.job.workOrderId);
      if (known === undefined) throw new Error('no scope');
      world.scopes.delete(of.job.workOrderId);
      await check();
      expect(await shownTo(of)).toEqual(asWork(of, 700));
      world.scopes.set(of.job.workOrderId, { ...known, workOrderState: 'CANCELLED' });
      await check();
      expect(await shownTo(of)).toEqual(asEnded);
      expect(await corrections()).toMatchObject([
        first,
        {
          before_summary: { charge_is_for: 'APPROVED_PRICE' },
          after_summary: { job: 'WORK_MAY_HAVE_STARTED' },
        },
      ]);
      // no money moved for any of it
      expect(fake.scripts.capture.callCount + fake.scripts.refund.callCount).toBe(0);
      expect((await view(of.paymentId)).capture?.amount).toEqual(wire(amount));
    });

    test('a proposal that waits is over once the reported charge is recorded', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      await chargeReported(of);
      await settle(of, await shows(of, of.job.price));
      expect(await decisionEnds(of)).toEqual(['CHARGE:OVERTAKEN']);
    });

    test('the report is false and the hold still there: two people say so, and staff then decide as usual', async () => {
      const charged = await kept();
      await chargeReported(charged);
      const readId = await shows(charged, 'HELD');
      expect(await reported(charged)).toMatchObject({ read_by_user_id: STAFF, shown: 'HELD' });
      expect((await refused(charged.paymentId, () => propose(charged, 1n))).precondition).toBe(
        'CHARGE_REPORTED',
      );
      await settle(charged, readId);
      expect(await stateOf(charged.paymentId)).toBe('AUTHORIZED');
      // the case itself stays open: nobody decided yet
      expect(await itemsOf(charged.paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      expect(await reported(charged)).toBeNull();
      expect(await rowsOf(charged, 'payment_captures')).toEqual([]);
      expect(await audited(charged.paymentId, 'payment.reconcile.false-charge')).toMatchObject([
        { after_summary: { read_by_user_id: STAFF, provider_showed: 'HELD' } },
      ]);
      await propose(charged, 2_000n);
      const asked = followUpOf(await confirm(charged));
      fake.scripts.capture.script(answer('SUCCEEDED', charged.hold, usd(2_000n)));
      expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
      expect(await stateOf(charged.paymentId)).toBe('CAPTURED');
    });

    test('the same after a decided charge was held back: another one can be decided', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const held_ = followUpOf(await confirm(of));
      await chargeReported(of);
      await app.providerCalls.advance(held_);
      await settle(of, await shows(of, 'HELD'));
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      await propose(of, 1_500n, { actor: STAFF });
      const third = randomUUID();
      const asked = followUpOf(await confirm(of, third));
      fake.scripts.capture.script(answer('SUCCEEDED', of.hold, usd(1_500n)));
      expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
      expect((await fees(of.paymentId)).map((f) => f.basis)).toEqual(['1500']);
    });

    test('the report is false and the hold is gone: staff close the case, and nothing was charged', async () => {
      const of = await kept();
      await chargeReported(of);
      await settle(of, await shows(of, 'GONE'));
      const asked = followUpOf(await free(of.paymentId));
      fake.scripts.releaseAuthorization.script(freed(of));
      await app.providerCalls.advance(asked);
      expect(await stateOf(of.paymentId)).toBe('VOIDED');
      expect(await itemsOf(of.paymentId)).toEqual([]);
    });

    test('a dispute is never set aside; the charge it is about is recorded, and a person then has the dispute', async () => {
      const of = await kept();
      await disputeReported(of);
      for (const shown of ['HELD', 'GONE'] as const) {
        const readId = await shows(of, shown);
        expect((await refused(of.paymentId, () => settle(of, readId))).reason, shown).toBe(
          'CHARGE_REPORTED',
        );
      }
      await settle(of, await shows(of, of.job.price));
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
      // the dispute was kept while no charge was recorded, and the regular check now finds its charge. The
      // report has no stored receipt in this test, so a person gets it instead of the ordinary recording
      await app.jobs.reconcileProviderFacts({ now: new Date(Date.now() + 3_600_000) });
      expect(await itemsOf(of.paymentId)).toEqual(['DISPUTE_NOT_RECORDED']);
    });

    test('never one person alone, nor the homeowner, nor a member of the paid company: neither reads nor confirms', async () => {
      for (const shown of ['HELD', 'CHARGED'] as const) {
        const of = await kept();
        await chargeReported(of);
        const operationId = await holdRequestOf(of.paymentId);
        const member = randomUUID();
        world.memberships.set(member, [of.job.payeeOrganizationId]);
        for (const insider of [of.job.payerUserId, member]) {
          expect(
            (await refused(of.paymentId, () => look(of.paymentId, operationId, insider))).code,
          ).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
        }
        const readId = await shows(of, shown === 'HELD' ? 'HELD' : of.job.price);
        expect((await refused(of.paymentId, () => settle(of, readId, STAFF))).reason).toBe(
          'SECOND_PERSON_NEEDED',
        );
        for (const insider of [of.job.payerUserId, member]) {
          expect((await refused(of.paymentId, () => settle(of, readId, insider))).code).toBe(
            'COMMERCE_ACTOR_NOT_PERMITTED',
          );
        }
      }
    });

    test('the database itself: never the same person twice, and one recorded charge for each payment', async () => {
      const of = await kept();
      await chargeReported(of);
      const readId = await shows(of, of.job.price);
      if (readId === undefined) throw new Error('no read');
      /** The rule that refused the statement; `undefined` when it went through. */
      const refusedBy = (sql: string, params: readonly unknown[]) =>
        rows(sql, params).then(
          () => undefined,
          (error: unknown) => {
            const thrown = error as { constraint?: string; cause?: { constraint?: string } };
            return thrown.constraint ?? thrown.cause?.constraint ?? 'unknown';
          },
        );
      const confirmRow = (id: string | undefined, userId: string) =>
        refusedBy(
          `UPDATE commerce.false_charge_reviews SET confirmed_by_user_id = $2, confirmed_at = now()
            WHERE provider_read_id = $1`,
          [id, userId],
        );
      expect(await confirmRow(readId, STAFF)).toBe('false_charge_reviews_second_person_check');
      const second = await shows(of, of.job.price);
      expect(await confirmRow(readId, OTHER_STAFF)).toBeUndefined();
      // a confirmed charge never counts as a confirmed "it was not charged"
      expect((await refused(of.paymentId, () => propose(of, 1n))).precondition).toBe(
        'CHARGE_REPORTED',
      );
      expect(await confirmRow(second, OTHER_STAFF)).toBe('false_charge_reviews_charged_key');
      const changed = await refusedBy(
        `UPDATE commerce.false_charge_reviews SET result = 'FALSE' WHERE payment_id = $1`,
        [of.paymentId],
      );
      expect(changed).toBe('false_charge_reviews_fixed');
      // what the charge is for may be corrected, and that alone: never to or from a charge beside another payment
      const correct = (set: string) =>
        refusedBy(
          `UPDATE commerce.false_charge_reviews SET ${set} WHERE payment_id = $1 AND confirmed_at IS NOT NULL`,
          [of.paymentId],
        );
      for (const refused_ of [
        "job = 'OTHER_PAYMENT'",
        "job = 'APPROVED_PRICE', confirmed_at = now()",
        "job = 'APPROVED_PRICE', result = 'FALSE'",
      ]) {
        expect(await correct(refused_), refused_).toBe('false_charge_reviews_fixed');
      }
      expect(
        await rows(
          `SELECT 1 FROM commerce.false_charge_reviews
          WHERE payment_id = $1 AND confirmed_at IS NOT NULL AND job = 'ENDED'`,
          [of.paymentId],
        ),
      ).toHaveLength(1);
    });

    test.each([
      ['another amount', (of: Kept) => chargeReported(of, usd(1n))],
      [
        'nothing was charged',
        (of: Kept) =>
          report({
            subject: 'CAPTURE',
            outcome: 'DECLINED',
            providerReference: of.hold,
            occurredAt: AT,
          }),
      ],
    ] as const)('a report since the read of %s: read once more first', async (_name, news) => {
      const of = await kept();
      await chargeReported(of);
      const readId = await shows(of, of.job.price);
      await news(of);
      expect((await refused(of.paymentId, () => settle(of, readId))).reason).toBe(
        'REPORT_DISAGREES',
      );
      await settle(of, await shows(of, of.job.price));
      expect(await stateOf(of.paymentId)).toBe('CAPTURED');
    });

    test('a report since the read that shows the hold there: not false', async () => {
      const of = await kept();
      await chargeReported(of);
      const readId = await shows(of, 'HELD');
      await chargeReported(of);
      expect((await refused(of.paymentId, () => settle(of, readId))).reason).toBe(
        'REPORT_DISAGREES',
      );
    });

    test('only the read the second person saw, and never one that shows nothing', async () => {
      const of = await kept();
      await chargeReported(of);
      const older = await shows(of, of.job.price);
      const nothing = await shows(of, 'NOTHING');
      expect((await refused(of.paymentId, () => settle(of, older))).reason).toBe('READ_REPLACED');
      expect((await refused(of.paymentId, () => settle(of, nothing))).reason).toBe(
        'NOTHING_TO_CONFIRM',
      );
      const above = await shows(of, usd(of.job.price.amountMinor + 1n));
      // more than the hold is a fact as well, and can be given back
      await settle(of, above);
      expect((await view(of.paymentId)).capture?.amount).toEqual(
        wire(usd(of.job.price.amountMinor + 1n)),
      );
    });

    // while the job goes on a report is asked about as well: G-COM-005-24, at the end of this file
    test('nobody asks this way without a report', async () => {
      const quiet = await kept();
      expect(await reported(quiet)).toBeNull();
      const id = await holdRequestOf(quiet.paymentId);
      expect((await refused(quiet.paymentId, () => look(quiet.paymentId, id))).reason).toBe(
        'RESOLVED',
      );
    });

    test.each([
      ['whose answer was lost: nobody asks yet', false],
      ['that was made: up to the raised hold is recorded', true],
    ] as const)('a raise of the hold %s', async (_name, made) => {
      const of = await held();
      const raised = usd(of.job.price.amountMinor + 1_000n);
      approveChange(world, of.job, raised);
      const { version } = await view(of.paymentId);
      const raise = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(of.job.payerUserId),
          paymentId: of.paymentId,
          expectedVersion: version,
        }),
      );
      fake.scripts.adjustAuthorization.script(
        made
          ? answer('SUCCEEDED', of.hold, raised)
          : scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'adjustAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(raise));
      await endStarted(of);
      await chargeReported(of, raised);
      if (!made) {
        expect(await reported(of)).toBeNull();
        return;
      }
      await settle(of, await shows(of, raised));
      expect((await view(of.paymentId)).capture?.amount).toEqual(wire(raised));
    });

    test('a charge whose answer is lost is not settled this way: its own request is read', async () => {
      const of = await kept();
      await propose(of, 1_000n);
      const asked = followUpOf(await confirm(of));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(asked);
      await chargeReported(of, usd(1_000n));
      expect(await reported(of)).toBeNull();
    });
  });

  describe('every payment that waits, by what the provider shows and what it said before (the table in the plan)', () => {
    type Shown = 'HELD' | 'GONE' | 'EXACT' | 'LESS' | 'MORE' | 'NOTHING';
    type News = 'none' | 'charge' | 'other' | 'dispute';
    const SHOWN = ['HELD', 'GONE', 'EXACT', 'LESS', 'MORE', 'NOTHING'] as const;
    const NEWS = ['none', 'charge', 'other', 'dispute'] as const;
    const lost = (operation: 'capture' | 'releaseAuthorization') =>
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation);
    const charging = async (of: Kept, result: 'DECLINED' | 'LOST') => {
      const ask = followUpOf(await captureAsk(of.paymentId));
      fake.scripts.capture.script(
        result === 'LOST' ? lost('capture') : answer('DECLINED', of.hold, null),
      );
      await app.providerCalls.advance(ask);
      return of;
    };
    const decided = async (result: 'DECLINED' | 'LOST') => {
      const of = await kept();
      await propose(of, 1_000n);
      const ask = followUpOf(await confirm(of));
      fake.scripts.capture.script(
        result === 'LOST' ? lost('capture') : answer('DECLINED', of.hold, null),
      );
      await app.providerCalls.advance(ask);
      return of;
    };
    const freeing = async (result: 'REFUSED' | 'CHARGED' | 'LOST') => {
      const of = await held();
      scope(of.job, { workOrderState: 'CANCELLED' });
      fake.scripts.releaseAuthorization.script(
        result === 'CHARGED'
          ? answer('DECLINED', of.hold, null)
          : result === 'LOST'
            ? lost('releaseAuthorization')
            : scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await check();
      expect(await stateOf(of.paymentId)).toBe('VOID_PENDING');
      return of;
    };
    const wrong = async () => {
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const paymentId = await newPayment(job);
      const hold = `pi_${randomUUID().slice(0, 12)}`;
      const { version } = await view(paymentId);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: version,
          paymentMethodReference: 'pm_test',
        }),
      );
      fake.scripts.authorize.script(answer('SUCCEEDED', hold, usd(job.price.amountMinor + 1n)));
      await app.providerCalls.advance(followUpOf(asked));
      return { job, paymentId, hold, photo: '' };
    };
    const ended = async () => {
      const of = await charging(await held(), 'DECLINED');
      await settleAs(of, 'GONE');
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      return of;
    };
    /** The job was called off before a start, and the regular check finds what was said before it asks. */
    const calledOff = async (news: Exclude<News, 'none'>) => {
      const of = await held();
      await say(of, news, of.job.price);
      scope(of.job, { workOrderState: 'CANCELLED' });
      // past the minutes in which a request may still settle by itself
      await app.jobs.releaseHolds({ now: new Date(Date.now() + 11 * 60_000) });
      expect(await stateOf(of.paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(of.paymentId)).toContain('HOLD_NOT_RELEASED');
      return of;
    };
    const shownAs = (of: Kept, shown: Shown, asked: Money) => {
      const { amountMinor } = asked;
      if (shown === 'NOTHING') return succeed({ found: false as const });
      if (shown === 'HELD') return succeed({ found: false as const, holdStands: true as const });
      if (shown === 'GONE') return holdReads(of, 'DECLINED');
      return holdReads(
        of,
        'SUCCEEDED',
        usd(shown === 'EXACT' ? amountMinor : amountMinor + (shown === 'LESS' ? -700n : 700n)),
      );
    };
    /** What the provider says about an open request to free the hold. */
    const releaseShownAs = (of: Kept, shown: Shown) =>
      shown === 'HELD' || shown === 'NOTHING'
        ? succeed({ found: false as const })
        : succeed({
            found: true as const,
            subject: 'AUTHORIZATION_RELEASE' as const,
            status: shown === 'GONE' ? ('SUCCEEDED' as const) : ('DECLINED' as const),
            providerReference: of.hold,
            amount: shown === 'GONE' ? of.job.price : null,
            occurredAt: AT,
          });
    const refusals: string[] = [];
    /** One person asks about every request that can be asked about, and another confirms what it showed. */
    async function settleAs(of: Kept, shown: Shown, asked_ = of.job.price) {
      const { intents, hold_release_request } = await view(of.paymentId);
      const asked = [...intents, ...(hold_release_request ? [hold_release_request] : [])];
      for (const { operation_id, resolution } of asked) {
        // a request that cannot be asked about leaves no answer behind for the next one
        newProvider();
        app = composeFor(db(), world, fake.providers, { outbox });
        try {
          if (operation_id === hold_release_request?.operation_id && resolution === null) {
            fake.scripts.getPaymentStatus.script(releaseShownAs(of, shown));
          } else {
            // an open request is asked about first, then the hold is read
            if (resolution === null) {
              fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
            }
            fake.scripts.getPaymentStatus.script(shownAs(of, shown, asked_));
          }
          await look(of.paymentId, operation_id);
          await reconcile(
            of.paymentId,
            operation_id,
            'CONFIRM',
            OTHER_STAFF,
            await latestRead(operation_id),
          );
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          const { reason, rule } = error.details as { reason?: string; rule?: string };
          refusals.push(reason ?? rule ?? error.code);
        }
      }
    }
    /** Staff close what they may and decide where they can; what is left then waits, with an open item. */
    async function outcome(of: Kept) {
      for (const item of (await view(of.paymentId)).reconciliation_items) {
        if (item.status !== 'OPEN') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'looked at it',
          }),
        ).catch(() => undefined); // it stays
      }
      const decided_ = await free(of.paymentId).then(
        () => true,
        () => false,
      );
      if ((await itemsOf(of.paymentId)).length > 0) return 'WAITS';
      return decided_ ? 'DECIDED' : stateOf(of.paymentId);
    }
    async function say(of: Kept, news: News, asked: Money) {
      if (news === 'charge') await chargeReported(of, asked);
      if (news === 'other') await chargeReported(of, usd(5n));
      if (news === 'dispute') await disputeReported(of);
    }
    /**
     * In the order of `SHOWN`: still held (and later lapsed), gone, charged as asked, for less, for more, and
     * nothing at all. `WAITS` is a payment that nobody can settle, and it always has an open item; nothing can be
     * charged, held or freed on it either. `OPEN TO`: the provider declined the charge and nothing says otherwise,
     * so staff may try it once more. A dispute is never set aside. What was charged is recorded whatever the
     * amount (G-COM-005-16); no payout follows from another amount than asked.
     */
    type Row = readonly [string, string, string, string, string, string];
    interface Case {
      readonly name: string;
      readonly make: (news: News) => Promise<Kept>;
      /** What the provider was asked to charge, when it is not the price. */
      readonly asked?: Money;
      /** Without news; none where the payment is another case then. */
      readonly none?: Row;
      /** Something said that the hold was charged, for the asked amount or another one. */
      readonly said: Row;
      readonly dispute: Row;
    }
    /** The charge as it is on record: its amount, whether a fee was split off, and the payout that follows. */
    async function expectRecorded(
      of: Kept,
      cell: {
        readonly ends: string;
        readonly shown: Shown;
        readonly asked: Money;
        /** Whether Fixora had asked to charge the hold: exactly that charge carries its fee. */
        readonly charged: boolean;
      },
    ) {
      const { ends, shown, asked, charged } = cell;
      const { capture, fee_splits } = await view(of.paymentId);
      const taken = asked.amountMinor + (shown === 'LESS' ? -700n : shown === 'MORE' ? 700n : 0n);
      expect(capture?.amount.amount_minor ?? null).toBe(ends === 'CAPTURED' ? Number(taken) : null);
      const withFee = ends === 'CAPTURED' && shown === 'EXACT' && charged;
      expect(fee_splits).toHaveLength(withFee ? 1 : 0);
      newProvider();
      app = composeFor(db(), world, fake.providers, { outbox });
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount: usd(taken),
          occurredAt: AT,
          processingFee: usd(3n),
        }),
      );
      await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
      expect(
        await rows('SELECT 1 FROM commerce.payouts WHERE payment_id = $1', [of.paymentId]),
      ).toHaveLength(withFee ? 1 : 0);
    }
    const ALL = (value: string): Row => [value, value, value, value, value, value];
    const FREED: Row = ['VOIDED', 'VOIDED', 'CAPTURED', 'CAPTURED', 'CAPTURED', 'WAITS'];
    const ORDINARY: Row = [
      'AUTH_FAILED',
      'AUTH_FAILED',
      'CAPTURED',
      'CAPTURED',
      'CAPTURED',
      'WAITS',
    ];
    const DECIDED: Row = ['DECIDED', 'DECIDED', 'CAPTURED', 'CAPTURED', 'CAPTURED', 'WAITS'];
    /** The same with a dispute: only a charge that the provider shows settles it. */
    const disputed = (row: Row): Row => ['WAITS', 'WAITS', row[2], row[3], row[4], row[5]];
    /** The provider shows nothing, and nothing ever said that the card was charged. */
    const openTo = (row: Row, command: string): Row => [
      row[0],
      row[1],
      row[2],
      row[3],
      row[4],
      `OPEN TO: ${command}`,
    ];
    const CASES: readonly Case[] = [
      {
        name: 'a hold of another amount than asked',
        make: wrong,
        none: ORDINARY,
        said: ORDINARY,
        dispute: disputed(ORDINARY),
      },
      {
        name: 'a kept hold, the job ended after a start',
        make: () => kept(),
        // nothing is in question: staff decide
        none: ALL('DECIDED'),
        said: DECIDED,
        dispute: disputed(DECIDED),
      },
      {
        name: 'a hold said to be charged before the job was called off',
        make: (news) => calledOff(news as Exclude<News, 'none'>),
        said: DECIDED,
        dispute: disputed(DECIDED),
      },
      ...(['DECLINED', 'LOST'] as const).flatMap((result): readonly Case[] => [
        {
          name: `a charge for completed work, ${result}`,
          make: async () => charging(await held(), result),
          none: result === 'DECLINED' ? openTo(ORDINARY, 'charge again') : ORDINARY,
          said: ORDINARY,
          dispute: disputed(ORDINARY),
        },
        {
          name: `a charge that staff decided, ${result}`,
          make: () => decided(result),
          asked: usd(1_000n),
          none: result === 'DECLINED' ? openTo(DECIDED, 'decide') : DECIDED,
          said: DECIDED,
          dispute: disputed(DECIDED),
        },
      ]),
      ...(['REFUSED', 'CHARGED', 'LOST'] as const).map((result): Case => ({
        name: `a hold that Fixora asked to free, ${result}`,
        make: () => freeing(result),
        none: FREED,
        said: FREED,
        dispute: disputed(FREED),
      })),
      {
        name: 'a payment that ended without a charge',
        make: ended,
        // nothing is in question
        none: ALL('AUTH_FAILED'),
        said: ORDINARY,
        dispute: disputed(ORDINARY),
      },
    ];
    // one test for each kind of news, so that none is long
    const table = CASES.flatMap((each) =>
      NEWS.flatMap((news) => {
        const expected = {
          none: each.none,
          dispute: each.dispute,
          charge: each.said,
          other: each.said,
        }[news];
        return expected === undefined ? [] : [[each.name, news, each, expected] as const];
      }),
    );
    test.for(table)(
      '%s, news: %s',
      { timeout: 120_000 },
      ([name, news, { make, asked: asks, none }, expected], { signal }) => {
        const everyAnswer = async () => {
          const outcomes: string[] = [];
          for (const shown of SHOWN) {
            // over the time limit: the next test starts, so this one ends here
            if (signal.aborted) return;
            await fresh();
            refusals.length = 0;
            const of = await make(news);
            const asked = asks ?? of.job.price;
            if (none !== undefined) await say(of, news, asked);
            // one round for each answer that an earlier one can change
            const lapsed = shown === 'HELD' ? (['GONE', 'GONE'] as const) : [];
            for (const now of [shown, shown, ...lapsed]) await settleAs(of, now, asked);
            const sent = [callsOf('capture'), callsOf('releaseAuthorization')];
            const ends = String(await outcome(of));
            await expectRecorded(of, { ends, shown, asked, charged: name.startsWith('a charge') });
            // what waits is tried once more: with a charge in question nothing is charged, held or freed
            const more = ends === 'WAITS' ? await moneyCommands(of) : [];
            outcomes.push(more.length > 0 ? `OPEN TO: ${more.join(', ')}` : ends);
            expect([callsOf('capture'), callsOf('releaseAuthorization')], name).toEqual(sent);
            expect(callsOf('refund') + callsOf('adjustAuthorization'), name).toBe(0);
            // the only reasons for which a read or its confirmation may be refused here
            const reasons = [
              'RESOLVED',
              'NOTHING_TO_CONFIRM',
              ...(news === 'dispute' ? ['CHARGE_REPORTED'] : []),
              // the request to free the hold is still open, so a read alone cannot settle it
              ...(name === 'a hold that Fixora asked to free, LOST' ? ['OPEN'] : []),
            ];
            expect(reasons, `${name}, ${news}, ${shown}`).toEqual(
              expect.arrayContaining([...new Set(refusals)]),
            );
          }
          expect(outcomes, `${name}, ${news}`).toEqual(expected);
        };
        return alone(everyAnswer());
      },
    );

    /** Everything that would charge the card, hold more, or free the hold. Answers which were accepted. */
    async function moneyCommands(of: Kept) {
      const accepted: string[] = [];
      const attempt = async (name: string, act: () => Promise<unknown>) => {
        try {
          await act();
          accepted.push(name);
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
        }
      };
      const { version } = await view(of.paymentId);
      const input = {
        paymentId: of.paymentId,
        expectedVersion: version,
        reason: 'once more',
      };
      await attempt('charge', () =>
        inTx((tx) => app.commands.capturePayment(tx, { ...input, actor: person(THIRD_STAFF) })),
      );
      await attempt('charge again', () =>
        inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, { ...input, actor: person(THIRD_STAFF) }),
        ),
      );
      await attempt('raise', () =>
        inTx((tx) =>
          app.commands.adjustAuthorization(tx, { ...input, actor: person(of.job.payerUserId) }),
        ),
      );
      await attempt('decide', () => propose(of, 500n));
      await attempt('another card', () => newPayment(of.job));
      await attempt('free', () => free(of.paymentId, THIRD_STAFF));
      return accepted;
    }

    test.each([
      ['declined', 'DECLINED'],
      ['rejected', 'REJECTED'],
    ] as const)(
      'no report at all, but the provider’s record shows a charge of another amount after the charge was %s: nothing is charged or freed',
      async (_name, result) => {
        for (const amount of [usd(700n), usd(9_900n)]) {
          for (const make of [() => held(), () => kept()]) {
            const of = await make();
            const wasKept = (await itemsOf(of.paymentId)).includes('HOLD_NOT_RELEASED');
            if (wasKept) await propose(of, 1_000n);
            const ask = followUpOf(await (wasKept ? confirm(of) : captureAsk(of.paymentId)));
            fake.scripts.capture.script(
              result === 'DECLINED'
                ? answer('DECLINED', of.hold, null)
                : scriptedFailure(PROVIDER_REJECTED, 'capture'),
            );
            await app.providerCalls.advance(ask);
            fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED', amount));
            await look(of.paymentId, ask.operationId);
            expect(await moneyCommands(of)).toEqual([]);
            // a read that shows nothing takes nothing back
            fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
            const { reported_charge } = await view(of.paymentId);
            await look(of.paymentId, reported_charge?.operation_id ?? ask.operationId);
            expect(await moneyCommands(of)).toEqual([]);
            // the regular check frees nothing either
            scope(of.job, { workOrderState: 'CANCELLED' });
            await check();
            expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
            expect(fake.scripts.capture.callCount).toBe(1);
            expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
            await fresh();
          }
        }
      },
    );

    test('a charge that staff decided and that was made for more than the hold is recorded as it is', async () => {
      const of = await decided('DECLINED');
      const [ask] = (await view(of.paymentId)).intents.filter(
        (i) => i.command !== 'AuthorizePayment',
      );
      const above = usd(of.job.price.amountMinor + 1n);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED', above));
      await look(of.paymentId, String(ask?.operation_id));
      const read = await latestRead(String(ask?.operation_id));
      await reconcile(of.paymentId, String(ask?.operation_id), 'CONFIRM', OTHER_STAFF, read);
      expect((await view(of.paymentId)).capture?.amount.amount_minor).toBe(
        Number(above.amountMinor),
      );
      expect(await outcome(of)).toBe('CAPTURED');
    });

    test.each([
      ['held as asked', 'SUCCEEDED', 'AUTHORIZED'],
      ['no hold', 'DECLINED', 'AUTH_FAILED'],
      // the provider never got it, or cannot say: nobody can end it, and no other card is asked for (G-COM-002-16)
      ['nothing', null, 'AUTHORIZATION_PENDING'],
    ] as const)(
      'a first hold whose answer was lost, and the provider shows %s',
      async (_shown, status, state) => {
        const job = seedJob(world);
        await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
        const paymentId = await newPayment(job);
        const authorize = async () => {
          const { version } = await view(paymentId);
          return inTx((tx) =>
            app.commands.authorizePayment(tx, {
              actor: person(job.payerUserId),
              paymentId,
              expectedVersion: version,
              paymentMethodReference: 'pm_test',
            }),
          );
        };
        const ask = followUpOf(await authorize());
        const { operationId } = ask;
        fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
        await app.providerCalls.advance(ask);
        fake.scripts.getPaymentStatus.script(
          status === null
            ? succeed({ found: false })
            : succeed({
                found: true,
                subject: 'AUTHORIZATION',
                status,
                providerReference: `pi_${randomUUID().slice(0, 12)}`,
                amount: status === 'SUCCEEDED' ? job.price : null,
                occurredAt: AT,
              }),
        );
        await look(paymentId, operationId);
        if (status !== null) await reconcile(paymentId, operationId, 'CONFIRM');
        else {
          const nothing = await appRejection(reconcile(paymentId, operationId, 'CONFIRM'));
          expect(nothing.details).toEqual({ reason: 'OPEN' });
          expect(await itemsOf(paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
          await appRejection(authorize());
          await appRejection(newPayment(job));
        }
        expect(await stateOf(paymentId)).toBe(state);
      },
    );
  });

  describe('a report that Fixora could not match waits on the list of unmatched reports', () => {
    /**
     * The regular check hands a report that joined nothing to a person, ten minutes after it came. One run takes the
     * oldest reports first, so its batch here is larger than what the test files before this one left behind.
     */
    const handOver = async () => {
      const now = new Date(Date.now() + 660_000);
      const { facts } = await app.jobs.reconcileProviderFacts({ now, factBatch: 1_000 });
      expect(facts).toBeLessThan(1_000);
    };
    const listed = async (of: Kept) =>
      'unmatched_report_open' in (await app.queries.getPaymentAsStaff(of.paymentId));
    const openItem = async (reference: string) =>
      (
        await rows<{ id: string; kind: string; version: number }>(
          `SELECT i.id, i.kind, i.version FROM commerce.reconciliation_items i
             JOIN commerce.provider_events e ON e.id = i.provider_event_id
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
            WHERE i.status = 'OPEN' AND i.payment_id IS NULL
              AND $1 IN (e.provider_object_reference, f.disputed_reference)`,
          [reference],
        )
      )[0];
    /** What the homeowner and the company are shown. */
    const outside = async (of: Kept) => {
      const payer = { kind: 'payer', userId: of.job.payerUserId } as const;
      return {
        payment: await app.queries.getPayment(payer, of.paymentId),
        status: await app.queries.getPaymentStatus(payer, of.job.workOrderId),
        company: await app.queries.getContractorPayouts(of.job.payeeOrganizationId),
      };
    };
    /** What staff may do with the payment: each command is asked for, and nothing of it is kept. */
    const allowed = async (of: Kept) => {
      const undone = new Error('undone');
      const { version } = await view(of.paymentId);
      const input = {
        actor: person(THIRD_STAFF),
        paymentId: of.paymentId,
        expectedVersion: version,
        reason: 'looked at it',
      };
      const said: string[] = [];
      for (const command of ['capturePayment', 'retryDeclinedCapture', 'freeKeptHold'] as const) {
        const error: unknown = await inTx(async (tx) => {
          await app.commands[command](tx, input);
          throw undone;
        }).catch((thrown: unknown) => thrown);
        if (error !== undone && !(error instanceof AppError)) throw error;
        said.push(
          `${command}: ${error instanceof AppError ? JSON.stringify([error.code, error.details]) : 'allowed'}`,
        );
      }
      const options = await app.queries.getKeptHoldOptions({
        actor: person(THIRD_STAFF),
        paymentId: of.paymentId,
        onePersonAllowed: false,
      });
      return { said, free: options.release_refusal, charge: options.charge_refusal };
    };
    const declined = async (make: () => Promise<Kept>) => {
      const of = await make();
      const decides = (await itemsOf(of.paymentId)).includes('HOLD_NOT_RELEASED');
      if (decides) await propose(of, 1_000n);
      const ask = followUpOf(await (decides ? confirm(of) : captureAsk(of.paymentId)));
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(ask);
      return of;
    };

    test.each([
      ['a charge, after a declined charge', () => declined(() => held()), chargeReported],
      [
        'a charge, after a declined charge of a kept hold',
        () => declined(() => kept()),
        chargeReported,
      ],
      ['a charge, before any was asked for', () => held(), chargeReported],
      ['a dispute, after a declined charge', () => declined(() => held()), disputeReported],
    ] as const)(
      '%s: staff are told where it is until it is closed, and nothing else changes',
      async (_name, make, news) => {
        const [of, other] = [await make(), await held()];
        await news(of);
        const before = [await outside(of), await allowed(of), await view(of.paymentId)] as const;
        expect(await listed(of)).toBe(false);
        await handOver();
        const item = await openItem(of.hold);
        expect(item).toBeDefined();
        expect([await outside(of), await allowed(of)]).toEqual([before[0], before[1]]);
        // the field is all that the item adds to the page of this payment, and another payment has none
        expect(await view(of.paymentId)).toEqual({
          ...before[2],
          unmatched_report_open: true,
          // the id under which the list shows it, so that staff can tell which one is meant
          unmatched_report_item_ids: [item?.id],
        });
        expect(await listed(other)).toBe(false);
        expect(JSON.stringify(await outside(of))).not.toContain('unmatched_report');
        await inTx((tx) =>
          reconciliationRepository.resolveReconciliationItem(tx, {
            id: item?.id ?? '',
            version: item?.version ?? 0,
            resolvedByUserId: STAFF,
            resolvedAt: new Date(),
          }),
        );
        expect(await view(of.paymentId)).toEqual(before[2]);
      },
    );

    test('a report that names the hold of another payment for a request does not make it one of this payment', async () => {
      const owner = await held();
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const paymentId = await newPayment(job);
      const { version } = await view(paymentId);
      const ask = followUpOf(
        await inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion: version,
            paymentMethodReference: 'pm_test',
          }),
        ),
      );
      fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
      await app.providerCalls.advance(ask);
      await report({
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: owner.hold,
        operationId: ask.operationId,
        amount: job.price,
        occurredAt: AT,
      });
      await chargeReported(owner);
      await handOver();
      expect(await openItem(owner.hold)).toBeDefined();
      expect(await listed(owner)).toBe(true);
      expect(await listed({ ...owner, job, paymentId })).toBe(false);
    });

    test('a dispute whose first report did not name the charge: the later one does', async () => {
      const of = await declined(() => held());
      const providerReference = `dp_${randomUUID().slice(0, 12)}`;
      const dispute = (disputedReference: string | null) =>
        report({
          subject: 'DISPUTE',
          outcome: 'CONFIRMED',
          providerReference,
          dispute: { stage: 'OPENED', disputedReference },
          amount: of.job.price,
          occurredAt: AT,
        });
      await dispute(null);
      await handOver();
      expect(await openItem(providerReference)).toBeDefined();
      expect(await listed(of)).toBe(false);
      await dispute(of.hold);
      await handOver();
      expect(await listed(of)).toBe(true);
    });

    test('several reports about one payment: the oldest items first, and 50 at most', async () => {
      const of = await held();
      for (let n = 0; n < 51; n += 1) await disputeReported(of);
      const events = await rows<{ id: string }>(
        `SELECT provider_event_id AS id FROM commerce.provider_event_facts
          WHERE disputed_reference = $1 ORDER BY provider_event_id`,
        [of.hold],
      );
      expect(events).toHaveLength(51);
      // the newest is made first, so neither the order they are stored in nor that of the ids is the right one
      const made: string[] = [];
      for (const [n, { id }] of events.entries()) {
        const item = await inTx((tx) =>
          reconciliationRepository.createReconciliationItem(tx, {
            kind: 'UNMATCHED_DISPUTE',
            providerEventId: id,
            difference: usd(0n),
            detectedAt: new Date(AT.getTime() - n * 60_000),
          }),
        );
        made.unshift(item.id);
      }
      expect(made).not.toEqual([...made].sort());
      const shown = await app.queries.getPaymentAsStaff(of.paymentId);
      expect(shown.unmatched_report_item_ids).toEqual(made.slice(0, 50));
    });

    test('a report about another hold, or of another provider, is not of this payment', async () => {
      const of = await declined(() => held());
      await report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: `${of.hold}x`,
        amount: of.job.price,
        occurredAt: AT,
      });
      await handOver();
      expect(await openItem(`${of.hold}x`)).toBeDefined();
      expect(await listed(of)).toBe(false);
      await chargeReported(of);
      await handOver();
      const about = (provider: string, holdReferences: readonly string[]) =>
        inTx((tx) =>
          reconciliationRepository.listOpenItemsAboutHolds(tx, { provider, holdReferences }),
        );
      expect(await about(fake.providers.provider, [of.hold])).toEqual([
        (await openItem(of.hold))?.id,
      ]);
      expect(await about('another', [of.hold])).toEqual([]);
      expect(await about(fake.providers.provider, [])).toEqual([]);
    });
  });

  describe('news that the hold was charged, while the job goes on (G-COM-005-24)', () => {
    const holdRequestOf = async (of: Kept) =>
      String(
        (await view(of.paymentId)).intents.find((i) => i.command === 'AuthorizePayment')
          ?.operation_id,
      );
    const sawOnCard = async (of: Kept, shown: Money | 'HELD' | 'GONE', actor = STAFF) => {
      const operationId = await holdRequestOf(of);
      fake.scripts.getPaymentStatus.script(
        shown === 'HELD'
          ? succeed({ found: false as const, holdStands: true as const })
          : shown === 'GONE'
            ? holdReads(of, 'DECLINED')
            : holdReads(of, 'SUCCEEDED', shown),
      );
      await look(of.paymentId, operationId, actor);
      return { operationId, readId: await latestRead(operationId) };
    };
    const byTwo = async (of: Kept, shown: Money | 'HELD' | 'GONE') => {
      const { operationId, readId } = await sawOnCard(of, shown);
      const confirmed = (actor: string) =>
        reconcile(of.paymentId, operationId, 'CONFIRM', actor, readId);
      expect((await refused(of.paymentId, () => confirmed(STAFF))).reason).toBe(
        'SECOND_PERSON_NEEDED',
      );
      await confirmed(OTHER_STAFF);
    };
    const inDoubt = async (of: Kept) =>
      (await app.queries.getPayment({ kind: 'payer', userId: of.job.payerUserId }, of.paymentId))
        .charge_in_doubt;

    test.each([
      ['a report', chargeReported],
      ['a dispute', disputeReported],
    ] as const)(
      '%s before the charge is asked for: it is refused, and nothing is sent',
      async (_name, tell) => {
        const of = await held();
        completed(of.job);
        expect(await inDoubt(of)).toBe(false);
        await tell(of);
        expect((await refused(of.paymentId, () => captureAsk(of.paymentId))).precondition).toBe(
          'CHARGE_REPORTED',
        );
        expect(await inDoubt(of)).toBe(true);
        expect(callsOf('capture')).toBe(0);
      },
    );

    test.each([
      ['a report', chargeReported],
      ['a dispute', disputeReported],
    ] as const)(
      '%s between the button and the send: the first charge is not sent, and a person has it',
      async (_name, tell) => {
        const of = await held();
        completed(of.job);
        const charge = followUpOf(await captureAsk(of.paymentId));
        await tell(of);
        await app.providerCalls.advance(charge);
        expect(callsOf('capture')).toBe(0);
        expect(await itemsOf(of.paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
        expect((await view(of.paymentId)).reported_charge).toMatchObject({
          operation_id: await holdRequestOf(of),
        });
      },
    );

    test('the provider shows the hold as charged: two people record it, for the approved price, and nobody is charged again', async () => {
      for (const asked of [false, true]) {
        const of = await held();
        completed(of.job);
        const charge = asked ? followUpOf(await captureAsk(of.paymentId)) : undefined;
        await chargeReported(of);
        if (charge !== undefined) await app.providerCalls.advance(charge);
        await byTwo(of, of.job.price);
        const after = await view(of.paymentId);
        expect(after.state).toBe('CAPTURED');
        expect(after.unfinished_work_charge).toBeNull();
        expect(after.reported_charge).toBeNull();
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(callsOf('capture')).toBe(0);
      }
    });

    test('the provider shows the hold still on the card: two people set the report aside, and the card is charged once', async () => {
      for (const asked of [false, true]) {
        const of = await held();
        completed(of.job);
        const charge = asked ? followUpOf(await captureAsk(of.paymentId)) : undefined;
        await chargeReported(of);
        if (charge !== undefined) await app.providerCalls.advance(charge);
        const before = callsOf('capture');
        await byTwo(of, 'HELD');
        expect(await inDoubt(of)).toBe(false);
        expect(await itemsOf(of.paymentId)).toEqual(asked ? ['PROVIDER_CALL_NOT_SENT'] : []);
        const { version } = await view(of.paymentId);
        const again = asked
          ? await inTx((tx) =>
              app.commands.retryDeclinedCapture(tx, {
                actor: person(STAFF),
                paymentId: of.paymentId,
                expectedVersion: version,
                reason: 'the report was false',
              }),
            )
          : await captureAsk(of.paymentId);
        fake.scripts.capture.script(answer('SUCCEEDED', of.hold, of.job.price));
        expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({
          kind: 'APPLIED',
        });
        expect(await stateOf(of.paymentId)).toBe('CAPTURED');
        expect(callsOf('capture') - before).toBe(1);
      }
    });

    test.each([false, true])(
      'the provider shows the hold gone (the charge was asked for: %s): two people end the payment, nothing is charged, and a card can be entered again',
      async (asked) => {
        const of = await held();
        completed(of.job);
        const charge = asked ? followUpOf(await captureAsk(of.paymentId)) : undefined;
        await chargeReported(of);
        if (charge !== undefined) await app.providerCalls.advance(charge);
        await byTwo(of, 'GONE');
        expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
        expect(await itemsOf(of.paymentId)).toEqual([]);
        expect(await inDoubt(of)).toBe(false);
        expect(callsOf('capture')).toBe(0);
        const next = await newPayment(of.job);
        await holdCard(of.job, next);
        expect(await stateOf(next)).toBe('AUTHORIZED');
      },
    );

    describe('two people end an alert about a charge outside Fixora: whoever had a part in it does not confirm', () => {
      const endOutside = async (of: Kept, partakers: readonly string[]) => {
        // a report that contradicts the charge often names only the hold, so the alert is about the hold's request
        const hold = (await view(of.paymentId)).intents.find(
          (i) => i.command === 'AuthorizePayment',
        );
        if (hold === undefined) throw new Error('no request of a hold');
        const alertId = randomUUID();
        await inTx(async (tx) => {
          await reconciliationRepository.createReconciliationItem(tx, {
            id: alertId,
            kind: 'PROVIDER_ANSWER_CONFLICT',
            paymentId: of.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          });
          await reconciliationRepository.recordItemOperation(tx, alertId, hold.operation_id);
        });
        const item = (await view(of.paymentId)).reconciliation_items.find((i) => i.id === alertId);
        if (item === undefined) throw new Error('no alert');
        const settle = (actor: string, more: Record<string, unknown>) =>
          inTx((tx) =>
            app.commands.settleReconciliationItemOutside(tx, {
              actor: person(actor),
              reconciliationItemId: item.id,
              reason: 'looked at the provider',
              expectedVersion: item.version,
              action: 'STATE',
              ...more,
            }),
          );
        const stated = await settle(THIRD_STAFF, { finding: 'REPORT_WAS_WRONG' });
        const statementId = stated.data.reconciliation_item.statement?.id;
        for (const actor of partakers) {
          expect(
            await appRejection(settle(actor, { action: 'CONFIRM', statementId })),
          ).toMatchObject({ details: { reason: 'OWN_ACT' } });
        }
        await settle(randomUUID(), { action: 'CONFIRM', statementId });
        expect(await itemsOf(of.paymentId)).not.toContain('PROVIDER_ANSWER_CONFLICT');
      };

      test('who proposed and who confirmed what to charge of a kept hold', async () => {
        const of = await kept();
        await propose(of, 1_000n);
        const asked = followUpOf(await confirm(of));
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', usd(1_000n)));
        await app.providerCalls.advance(asked);
        await endOutside(of, [STAFF, OTHER_STAFF]);
      });

      test('who confirmed at the provider that the charge was made', async () => {
        const of = await held();
        completed(of.job);
        const charge = followUpOf(await captureAsk(of.paymentId));
        await chargeReported(of);
        await app.providerCalls.advance(charge);
        await byTwo(of, of.job.price);
        await endOutside(of, [STAFF, OTHER_STAFF]);
      });
    });

    /** Asked for, not sent because of the report, and then found false with the hold still on the card. */
    const stillOwed = async () => {
      const of = await held();
      completed(of.job);
      const charge = followUpOf(await captureAsk(of.paymentId));
      await chargeReported(of);
      await app.providerCalls.advance(charge);
      await byTwo(of, 'HELD');
      return of;
    };
    const closeLast = async (of: Kept) => {
      const items = (await view(of.paymentId)).reconciliation_items;
      const open = items.filter((item) => item.status === 'OPEN');
      expect(open.map((item) => item.kind)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      const [item] = open;
      if (item === undefined) throw new Error('no open item');
      return inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          reconciliationItemId: item.id,
          expectedVersion: item.version,
          reason: 'looked at it',
        }),
      );
    };

    test('a charge that was not sent is still owed after the false report: an open item says so, and it cannot be closed while the hold stands', async () => {
      const of = await stillOwed();
      expect(await stateOf(of.paymentId)).toBe('CAPTURE_PENDING');
      expect(await itemsOf(of.paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      expect(await appRejection(closeLast(of))).toMatchObject({
        details: { reason: 'REQUEST_STUCK' },
      });
    });

    test('two people settle the doubt about the hold: an item about the customer record stays open', async () => {
      const of = await held();
      completed(of.job);
      await chargeReported(of);
      await inTx((tx) => openCustomerItem(tx, of, fake.providers.provider));
      await byTwo(of, 'HELD');
      expect(await inDoubt(of)).toBe(false);
      expect(await itemsOf(of.paymentId)).toEqual(['CONFIRMATION_REQUIRED']);
    });

    test('the same after the time the provider keeps a hold: closing that item ends the payment, and a card can be entered again', async () => {
      const of = await stillOwed();
      later(8 * 86_400_000);
      await closeLast(of);
      expect(await stateOf(of.paymentId)).toBe('AUTH_FAILED');
      expect(callsOf('capture')).toBe(0);
      const next = await newPayment(of.job);
      await holdCard(of.job, next);
      expect(await stateOf(next)).toBe('AUTHORIZED');
    });

    test('a dispute waits for the payment while its hold can be charged, so no charge passes it unseen', async () => {
      for (const asked of [false, true]) {
        const of = await held();
        completed(of.job);
        const charge = asked ? followUpOf(await captureAsk(of.paymentId)) : undefined;
        let told: Promise<unknown> = Promise.resolve();
        await inTx(async (tx) => {
          await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [
            of.paymentId,
          ]);
          const progress = { ended: false };
          const end = () => {
            progress.ended = true;
          };
          told = disputeReported(of);
          told.then(end, end);
          const waits = async () => {
            await tx.query('SELECT pg_stat_clear_snapshot()');
            const { rows: found } = await tx.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%commerce.payments%'",
            );
            return found.length > 0;
          };
          while (!progress.ended && !(await waits())) {
            await new Promise((next) => setTimeout(next, 10));
          }
          expect(progress.ended).toBe(false);
        });
        await told;
        expect(await itemsOf(of.paymentId)).toEqual([]);
        if (charge === undefined) expect(await inDoubt(of)).toBe(true);
        else await app.providerCalls.advance(charge);
        expect(callsOf('capture')).toBe(0);
      }
    });

    const raiseAsk = async (of: Kept) => {
      const { version } = await view(of.paymentId);
      return inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(of.job.payerUserId),
          paymentId: of.paymentId,
          expectedVersion: version,
        }),
      );
    };

    test.each([
      ['a report', chargeReported],
      ['a dispute', disputeReported],
    ] as const)(
      '%s before the new total is asked for: the hold is not raised',
      async (_name, tell) => {
        const of = await held();
        approveChange(world, of.job, usd(of.job.price.amountMinor + 5_000n));
        await tell(of);
        expect((await refused(of.paymentId, () => raiseAsk(of))).precondition).toBe(
          'CHARGE_REPORTED',
        );
        expect(callsOf('adjustAuthorization')).toBe(0);
      },
    );

    test.each([
      ['a report', chargeReported],
      ['a dispute', disputeReported],
    ] as const)(
      '%s between the question and the send: the raise is not sent, and a person has it',
      async (_name, tell) => {
        const of = await held();
        approveChange(world, of.job, usd(of.job.price.amountMinor + 5_000n));
        const raise = followUpOf(await raiseAsk(of));
        await tell(of);
        await app.providerCalls.advance(raise);
        expect(callsOf('adjustAuthorization')).toBe(0);
        expect(await itemsOf(of.paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      },
    );

    test('while a request about the hold is still on its way nobody asks about it: its answer settles first', async () => {
      const charged = await held();
      completed(charged.job);
      await captureAsk(charged.paymentId);
      const raised = await held();
      approveChange(world, raised.job, usd(raised.job.price.amountMinor + 5_000n));
      await raiseAsk(raised);
      for (const of of [charged, raised]) {
        await chargeReported(of);
        const operationId = await holdRequestOf(of);
        await refused(of.paymentId, () => reconcile(of.paymentId, operationId, 'READ'));
      }
    });

    test('without any news nobody can ask about the hold of a job that goes on', async () => {
      const of = await held();
      const operationId = await holdRequestOf(of);
      expect((await view(of.paymentId)).reported_charge).toBeNull();
      await refused(of.paymentId, () => reconcile(of.paymentId, operationId, 'READ'));
    });
  });
});
