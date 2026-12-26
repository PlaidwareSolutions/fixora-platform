import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  callPaymentProvider,
  readPaymentCall,
  readPaymentWebhook,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  ApprovedScopeView,
  CommerceApplication,
  PaymentCommandData,
} from '../../contracts/application.js';
import type { PaymentParties } from '../ports/ports.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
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
  racedDatabase,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';
import { COMMERCE_AGGREGATE_OPERATION_RETENTION, RETENTION_EXPIRY_ACTOR_ID } from './retention.js';
import { JOB_OF_CHARGE_LIMIT_MS } from './runtime.js';

/**
 * FIX-COM-002 Part 1 on a real PostgreSQL with the scripted provider (plan section 6): the ask in
 * the command's transaction, the advance after the commit, the call record of ADR-0019 and the
 * FIX-COM-003 rules. Every amount is a test amount; the fee rate is a test policy version, never a
 * founder value (OD-W6-05).
 */
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string | null, minor: bigint | null) =>
  succeed({
    status,
    providerReference: reference,
    amount: minor === null ? null : usd(minor),
    occurredAt: PROVIDER_TIME,
  });

describe('FIX-COM-002 Part 1: the payment commands', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  // a command runs in a request's unit of work: the audit row needs its correlation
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

  async function created(job: Job): Promise<PaymentCommandData> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const result = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return result.data;
  }

  async function authorized(job: Job): Promise<string> {
    const { payment } = await created(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    if (asked.followUp === undefined) throw new Error('no follow-up');
    const outcome = await app.providerCalls.advance(asked.followUp);
    expect(outcome.kind).toBe('APPLIED');
    return payment.id;
  }

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);

  describe('CreatePayment', () => {
    test("the request's creator creates the payment; the payee is the job's contractor company", async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      expect(payment.state).toBe('CREATED');
      const staff = await paymentOf(payment.id);
      expect(staff).toMatchObject({
        payer_user_id: job.payerUserId,
        payee_organization_id: job.payeeOrganizationId,
        currency: 'USD',
      });
      const audit = (await readAuditEvents(db(), { actorId: job.payerUserId })).filter(
        (row) => row.resource_id === payment.id && row.resource_type === 'payment',
      );
      expect(audit.map((r) => r.action)).toEqual(['payment.create']);
    });

    test('anyone but the creator is the non-participant answer, before the price is looked at', async () => {
      const job = seedJob(world);
      const view: ApprovedScopeView | undefined = world.scopes.get(job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, { ...view, current: null });
      const error = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(randomUUID()),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    });

    test.each([
      ['SCOPE_NOT_CONFIRMED', (v: { current: unknown }) => ({ ...v, current: null })],
      [
        'PRICE_NOT_RECORDED',
        (v: { current: { scopeVersionId: string } }) => ({
          ...v,
          current: { scopeVersionId: v.current.scopeVersionId, total: null },
        }),
      ],
      ['CHANGE_PENDING', (v: object) => ({ ...v, changePending: true })],
    ])('no approved price is refused, never read as zero: %s', async (reason, change) => {
      const job = seedJob(world);
      world.scopes.set(
        job.workOrderId,
        change(world.scopes.get(job.workOrderId) as never) as never,
      );
      const error = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_APPROVED_PRICE_UNAVAILABLE');
      expect(error.details).toEqual({ reason });
    });

    test('an unknown work order is the non-participant answer; a failed read is unavailable, never a pass', async () => {
      const unknown = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(randomUUID()),
            workOrderId: randomUUID(),
          }),
        ),
      );
      expect(unknown.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      const job = seedJob(world);
      world.failScope = true;
      const down = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(down.code).toBe('COMMERCE_PORT_UNAVAILABLE');
    });

    test('a second live payment of the work order is refused; after a declined authorization a new one may follow', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const again = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(again.code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
      fake.scripts.authorize.script(answer('DECLINED', null, null));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_declined',
        }),
      );
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(payment.id)).state).toBe('AUTH_FAILED');
      const next = await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      );
      expect(next.data.payment.state).toBe('CREATED');
    });

    test('with no provider composed nothing is created (OD-W6-17)', async () => {
      const bare = composeFor(db(), world, undefined);
      const job = seedJob(world);
      const error = await appRejection(
        inTx((tx) =>
          bare.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_PROVIDER_NOT_CONFIGURED');
      expect(
        await rows('SELECT 1 FROM commerce.payments WHERE work_order_id = $1', [job.workOrderId]),
      ).toHaveLength(0);
    });
  });

  describe('AuthorizePayment', () => {
    test('the ask holds exactly the approved price and calls nothing; the advance calls the provider once and applies its answer', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', 12_550n));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      expect(asked.data.payment.state).toBe('AUTHORIZATION_PENDING');
      expect(fake.scripts.authorize.callCount).toBe(0);
      const operationId = followUpOf(asked).operationId;
      expect(asked.data.request).toEqual({ operation_id: operationId, status: 'WAITING' });
      // ADR-0019 PC-4: the intent and the operation key are recorded before the call
      const [intent] = await rows<{ amount_minor: string; scope_version_id: string }>(
        'SELECT amount_minor::text AS amount_minor, scope_version_id FROM commerce.provider_call_intents WHERE operation_id = $1',
        [operationId],
      );
      expect(intent).toEqual({ amount_minor: '12550', scope_version_id: job.scopeVersionId });
      expect(
        await rows(
          "SELECT command FROM commerce.aggregate_operations WHERE operation_id = $1 AND aggregate_type = 'Payment'",
          [operationId],
        ),
      ).toEqual([{ command: 'AuthorizePayment' }]);

      const outcome = await app.providerCalls.advance(followUpOf(asked));
      expect(outcome.kind).toBe('APPLIED');
      expect(fake.sentOperationIds('authorize')).toEqual([operationId]);
      expect(fake.sentInputs('authorize')[0]).toMatchObject({ amount: job.price });
      const now = await paymentOf(payment.id);
      expect(now.state).toBe('AUTHORIZED');
      expect(now.authorizations).toEqual([
        expect.objectContaining({
          sequence_number: 1,
          scope_version_id: job.scopeVersionId,
          amount: { amount_minor: 12_550, currency: 'USD' },
          // D-26: Fixora's clock, not the provider's
          authorized_at: world.now.toISOString(),
        }),
      ]);
      // FIX-COM-004 D-3: the creation hands over its PAYMENT_CREATED fact with no record
      expect(world.recorded.map((r) => r.records.map((t) => `${t.from}->${t.to}`))).toEqual([
        [],
        ['CREATED->AUTHORIZATION_PENDING'],
        ['AUTHORIZATION_PENDING->AUTHORIZED'],
      ]);
      // idempotent: the advance again answers its resolution and calls nothing
      expect(await app.providerCalls.advance(followUpOf(asked))).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.authorize.callCount).toBe(1);
      // no provider reference or method reference is ever returned
      expect(JSON.stringify(now)).not.toMatch(/pi_1|pm_test_1|cus_/);
    });

    test('a crash between the completion and the apply: the next advance replays the record and calls nothing (PC-8)', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', 12_550n));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      const operationId = followUpOf(asked).operationId;
      // the call was made and completed, then the process stopped before Commerce applied it
      const outcome = await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'authorize',
          input: {
            operationId,
            customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: job.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
      expect(outcome.kind).toBe('RESULT');
      expect((await paymentOf(payment.id)).state).toBe('AUTHORIZATION_PENDING');
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.scripts.authorize.callCount).toBe(1);
      expect((await paymentOf(payment.id)).state).toBe('AUTHORIZED');
    });

    test('Part 14: the payment changes under the answer twice: one APPLY_CONFLICT item, the request open, the answer kept and applied later', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      let tries = 0;
      const raced = composeFor(
        racedDatabase(db(), 'UPDATE commerce.payments', () => {
          tries += 1;
          return inTx((tx) =>
            tx.query(
              'UPDATE commerce.payments SET version = version + 1, updated_at = now() WHERE id = $1',
              [payment.id],
            ),
          );
        }),
        world,
        fake.providers,
      );
      expect(await raced.providerCalls.advance(followUpOf(asked))).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'APPLY_CONFLICT',
        resolved: false,
      });
      expect(tries).toBe(2);
      const conflicted = await paymentOf(payment.id);
      expect(conflicted.state).toBe('AUTHORIZATION_PENDING');
      expect(conflicted.authorizations).toEqual([]);
      expect(conflicted.reconciliation_items).toEqual([
        expect.objectContaining({ kind: 'APPLY_CONFLICT', status: 'OPEN' }),
      ]);
      // the provider's answer was not dropped: the next run applies it from the record
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(payment.id)).state).toBe('AUTHORIZED');
      expect(fake.scripts.authorize.callCount).toBe(1);
    });

    test('a declined authorization moves to AUTH_FAILED and writes no hold', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('DECLINED', null, null));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_declined',
        }),
      );
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      const now = await paymentOf(payment.id);
      expect(now.state).toBe('AUTH_FAILED');
      expect(now.authorizations).toEqual([]);
    });

    test('the provider answering another amount than the asked one is refused and reaches a person', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', 12_000n));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_FACT_REFUSED',
        resolved: true,
      });
      const now = await paymentOf(payment.id);
      expect(now.state).toBe('AUTHORIZATION_PENDING');
      expect(now.reconciliation_items).toEqual([
        expect.objectContaining({
          kind: 'PROVIDER_FACT_REFUSED',
          status: 'OPEN',
          difference: { amount_minor: -550, currency: 'USD' },
        }),
      ]);
    });

    test('a non-payer, a stale version and a missing customer reference are refused with nothing written', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const input = {
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      };
      const stranger = await appRejection(
        inTx((tx) => app.commands.authorizePayment(tx, { ...input, actor: person(randomUUID()) })),
      );
      expect(stranger.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      const stale = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            ...input,
            actor: person(job.payerUserId),
            expectedVersion: payment.version + 1,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      const other = seedJob(world);
      const created2 = await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(other.payerUserId),
          workOrderId: other.workOrderId,
        }),
      );
      const noProfile = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(other.payerUserId),
            paymentId: created2.data.payment.id,
            expectedVersion: created2.data.payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      );
      expect(noProfile.code).toBe('COMMERCE_PAYMENT_METHOD_NOT_READY');
      // G-COM-002-1 (ADR-0021 SC-2 A): a customer on ANOTHER payee's account is not this payment's
      await inTx((tx) =>
        seedProfile(
          tx,
          { payerUserId: other.payerUserId, payeeOrganizationId: randomUUID() },
          fake.providers.provider,
          'acct_other/cus_1',
        ),
      );
      const otherPayee = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(other.payerUserId),
            paymentId: created2.data.payment.id,
            expectedVersion: created2.data.payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      );
      expect(otherPayee.code).toBe('COMMERCE_PAYMENT_METHOD_NOT_READY');
      expect(
        await rows('SELECT 1 FROM commerce.provider_call_intents WHERE payment_id = ANY($1)', [
          [payment.id, created2.data.payment.id],
        ]),
      ).toHaveLength(0);
      expect(fake.scripts.authorize.callCount).toBe(0);
    });
  });

  describe('AdjustAuthorization', () => {
    test('an approved scope change raises the hold to the new approved price, as a second hold', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      const newer = approveChange(world, job, usd(15_000n));
      const before = await paymentOf(paymentId);
      fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', 'pi_1', 15_000n));
      const asked = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      expect(asked.data.payment.state).toBe('AUTHORIZED');
      expect(fake.sentInputs('adjustAuthorization')).toEqual([]);
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.sentInputs('adjustAuthorization')[0]).toMatchObject({
        authorizationReference: 'pi_1',
        amount: usd(15_000n),
      });
      const now = await paymentOf(paymentId);
      expect(now.authorizations.map((a) => [a.sequence_number, a.scope_version_id])).toEqual([
        [1, job.scopeVersionId],
        [2, newer],
      ]);
    });

    test('a declined raise writes nothing and the earlier hold stands', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      approveChange(world, job, usd(15_000n));
      const before = await paymentOf(paymentId);
      fake.scripts.adjustAuthorization.script(answer('DECLINED', null, null));
      const asked = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      const now = await paymentOf(paymentId);
      expect(now.authorizations).toHaveLength(1);
      expect(now.state).toBe('AUTHORIZED');
    });
  });

  describe('review round 2, A: a replay never re-sends a call the provider did not take', () => {
    async function raisedUnavailable(job: Job) {
      const paymentId = await authorized(job);
      approveChange(world, job, usd(15_000n));
      const before = await paymentOf(paymentId);
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'adjustAuthorization'),
      );
      const asked = await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      const followUp = followUpOf(asked);
      expect(await app.providerCalls.advance(followUp)).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: false,
      });
      return { paymentId, followUp };
    }

    test('the replay path answers from the record, sends nothing and leaves the intent open', async () => {
      const job = seedJob(world);
      const { paymentId, followUp } = await raisedUnavailable(job);
      expect(await app.providerCalls.advance(followUp, { noResend: true })).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: false,
      });
      expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
      const view = await paymentOf(paymentId);
      // the test clock is fixed, so both intents share asked_at: find the raise's own by its id
      expect(view.intents.find((i) => i.operation_id === followUp.operationId)).toMatchObject({
        resolution: null,
      });
      expect(view.reconciliation_items).toHaveLength(1);
    });

    test('a staff READ still sends it again, as the next attempt, and the raise is applied', async () => {
      const job = seedJob(world);
      const { paymentId, followUp } = await raisedUnavailable(job);
      fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', 'pi_1', 15_000n));
      const version = (await paymentOf(paymentId)).version;
      const readAsk = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId,
          operationId: followUp.operationId,
          action: 'READ',
          reason: 'the provider did not take the raise',
          expectedVersion: version,
        }),
      );
      expect(
        await app.providerCalls.advance(followUpOf(readAsk), { resolverUserId: STAFF }),
      ).toMatchObject({ kind: 'APPLIED' });
      expect(fake.sentOperationIds('adjustAuthorization')).toEqual([
        followUp.operationId,
        followUp.operationId,
      ]);
      expect((await paymentOf(paymentId)).authorizations).toHaveLength(2);
    });

    test('the replay path does send a call that was never claimed (the stranded first attempt)', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', 12_550n));
      expect(await app.providerCalls.advance(followUpOf(asked), { noResend: true })).toMatchObject({
        kind: 'APPLIED',
      });
      expect(await app.providerCalls.advance(followUpOf(asked), { noResend: true })).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.authorize.callCount).toBe(1);
    });
  });

  describe('CapturePayment', () => {
    test('with no active fee policy the capture is refused before any write or call (OD-W6-05)', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      const before = await paymentOf(paymentId);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
      expect(error.details).toEqual({ policy: 'commerce.platform-fee' });
      const after = await paymentOf(paymentId);
      expect(after.version).toBe(before.version);
      expect(after.intents).toHaveLength(1);
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test('a person captures exactly the held approved price; the fee split is computed from the version the ask took', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set('commerce.platform-fee', {
        version: 3,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', 12_550n));
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          reason: 'the work is done',
          actor: person(STAFF),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      expect(asked.data.payment.state).toBe('CAPTURE_PENDING');
      // a later version does not change the split of this capture
      world.policies.set('commerce.platform-fee', {
        version: 4,
        values: { feeRateBps: 0 },
      });
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      // FIX-COM-006 P2-D3: the provider is sent the same fee as the split, from the ask's version 3
      expect(fake.sentInputs('capture')[0]).toMatchObject({
        authorizationReference: 'pi_1',
        amount: usd(12_550n),
        platformFee: usd(1_255n),
      });
      const now = await paymentOf(paymentId);
      expect(now.state).toBe('CAPTURED');
      expect(now.capture?.amount).toEqual({ amount_minor: 12_550, currency: 'USD' });
      expect(now.fee_splits).toEqual([
        expect.objectContaining({
          rate_bps: TEST_FEE_BPS,
          policy_name: 'commerce.platform-fee',
          policy_version: 3,
          basis: { amount_minor: 12_550, currency: 'USD' },
          platform_fee: { amount_minor: 1_255, currency: 'USD' },
          payee_amount: { amount_minor: 11_295, currency: 'USD' },
        }),
      ]);
    });

    test.each([
      ['absent', undefined],
      ['null', null],
      ['empty', ''],
      ['blank', '   '],
      ['longer than 500 characters', 'x'.repeat(501)],
      ['holding a control character', 'done\u0007'],
      ['not a text', 7],
    ])(
      'G-COM-005-1: a capture without a usable reason is refused before any write or call (%s)',
      async (_name, reason) => {
        const job = seedJob(world);
        const paymentId = await authorized(job);
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        const before = await paymentOf(paymentId);
        const error = await appRejection(
          inTx((tx) =>
            app.commands.capturePayment(tx, {
              actor: person(STAFF),
              paymentId,
              expectedVersion: before.version,
              reason,
            }),
          ),
        );
        expect(error.code).toBe('COMMERCE_REQUEST_INVALID');
        expect(error.details).toEqual({ fields: ['reason'] });
        expect(await paymentOf(paymentId)).toEqual(before);
        expect(fake.scripts.capture.callCount).toBe(0);
      },
    );

    test("G-COM-005-1: the reason is on the capture's audit row and nowhere else", async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      const reason = 'reason-canary: the technician finished';
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion: before.version,
          reason,
        }),
      );
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      const audit = (await readAuditEvents(db(), { actorId: STAFF }))
        .filter((row) => row.resource_id === paymentId && row.action === 'payment.capture')
        .map((row) => row.reason);
      expect(audit).toEqual([reason]);
      const elsewhere = [
        world.recorded,
        fake.sentInputs('capture'),
        await paymentOf(paymentId),
        await rows('SELECT * FROM commerce.provider_call_intents WHERE payment_id = $1', [
          paymentId,
        ]),
      ];
      expect(
        JSON.stringify(elsewhere, (_key, value: unknown) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      ).not.toContain('reason-canary');
    });

    test('the payer may not press charge on their own payment (FIX-COM-003 review m4)', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: 0 },
      });
      const before = await paymentOf(paymentId);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion: before.version,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    });
  });

  describe('RefundPayment', () => {
    async function captured(job: Job): Promise<string> {
      const paymentId = await authorized(job);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          reason: 'the work is done',
          actor: person(STAFF),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      await app.providerCalls.advance(followUpOf(asked));
      return paymentId;
    }

    test('with no active refund policy every refund is refused (OD-W6-06)', async () => {
      const job = seedJob(world);
      const paymentId = await captured(job);
      const before = await paymentOf(paymentId);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
            amount: { amount_minor: 500, currency: 'USD' },
            reason: 'test',
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
      expect(error.details).toEqual({ policy: 'commerce.refund' });
      expect((await paymentOf(paymentId)).refunds).toEqual([]);
    });

    test('a staff refund of part of the capture, against its own recorded ask, with the reason audited', async () => {
      const job = seedJob(world);
      const paymentId = await captured(job);
      world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
      const before = await paymentOf(paymentId);
      fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 500n));
      const asked = await inTx((tx) =>
        app.commands.refundPayment(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion: before.version,
          amount: { amount_minor: 500, currency: 'USD' },
          reason: 'test refund at the homeowner request',
        }),
      );
      expect(asked.data.payment.refunds).toEqual([
        expect.objectContaining({
          status: 'REQUESTED',
          amount: { amount_minor: 500, currency: 'USD' },
        }),
      ]);
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.sentInputs('refund')[0]).toMatchObject({ captureReference: 'ch_1' });
      const now = await paymentOf(paymentId);
      expect(now.state).toBe('PARTIALLY_REFUNDED');
      expect(now.refunds[0]?.status).toBe('COMPLETED');
      const audit = (await readAuditEvents(db(), { actorId: STAFF }))
        .filter((row) => row.resource_id === paymentId && row.action === 'payment.refund')
        .map((row) => row.reason);
      expect(audit).toEqual(['test refund at the homeowner request']);
    });

    test('FIX-COM-004 Part 4: a refund replayed after its key was deleted refunds nothing more', async () => {
      const job = seedJob(world);
      const paymentId = await captured(job);
      world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
      const before = await paymentOf(paymentId);
      fake.scripts.refund.script(
        answer('SUCCEEDED', 're_1', 500n),
        answer('SUCCEEDED', 're_2', 500n),
      );
      const ask = () =>
        inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
            amount: { amount_minor: 500, currency: 'USD' },
            reason: 'test refund',
          }),
        );
      const first = await ask();
      expect(await app.providerCalls.advance(followUpOf(first))).toMatchObject({ kind: 'APPLIED' });
      const after = await paymentOf(paymentId);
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
        await inTx(
          async (tx) =>
            (
              await tx.query(
                'SELECT 1 FROM commerce.aggregate_operations WHERE aggregate_id = $1',
                [paymentId],
              )
            ).rows,
        ),
      ).toEqual([]);
      // the same request again, and the same operation advanced again
      expect((await appRejection(ask())).code).toBe('VERSION_CONFLICT');
      expect(await app.providerCalls.advance(followUpOf(first))).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await paymentOf(paymentId)).toEqual(after);
    });

    test('a malformed amount or reason is the request-invalid answer', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId: payment.id,
            amount: { amount_minor: 1.5, currency: 'USD' },
            reason: '',
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_REQUEST_INVALID');
    });
  });

  describe('a provider timeout (section 17; ADR-0019 PC-5)', () => {
    test('leaves the payment pending with one reconciliation item, and a repeated advance calls nothing', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      const first = await app.providerCalls.advance(followUpOf(asked));
      expect(first).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
        resolved: false,
      });
      const second = await app.providerCalls.advance(followUpOf(asked));
      expect(second).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationItemId: (first as { reconciliationItemId: string }).reconciliationItemId,
      });
      expect(fake.scripts.authorize.callCount).toBe(1);
      const now = await paymentOf(payment.id);
      expect(now.state).toBe('AUTHORIZATION_PENDING');
      expect(now.reconciliation_items).toHaveLength(1);
      expect(now.requests).toEqual([expect.objectContaining({ status: 'WAITING' })]);
    });

    test.each([
      {
        step: 'adjustAuthorization',
        subject: 'AUTHORIZATION_ADJUSTMENT',
        reference: 'pi_1',
        minor: 15_000n,
      },
      { step: 'capture', subject: 'CAPTURE', reference: 'ch_1', minor: 12_550n },
      { step: 'refund', subject: 'REFUND', reference: 're_1', minor: 500n },
    ] as const)(
      'FIX-COM-002 Part 16: a lost $step waits with one item; a read the provider can answer and a staff confirmation settle it, sent once',
      async ({ step, subject, reference, minor }) => {
        const job = seedJob(world);
        const paymentId = await authorized(job);
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        world.policies.set('commerce.refund', {
          version: 1,
          values: { staffRefundsAllowed: true },
        });
        const version = async () => (await paymentOf(paymentId)).version;
        const capture = async () => {
          const expectedVersion = await version();
          return inTx((tx) =>
            app.commands.capturePayment(tx, {
              reason: 'the work is done',
              actor: person(STAFF),
              paymentId,
              expectedVersion,
            }),
          );
        };
        const ask = async () => {
          if (step === 'capture') return capture();
          if (step === 'adjustAuthorization') {
            approveChange(world, job, usd(minor));
            const expectedVersion = await version();
            return inTx((tx) =>
              app.commands.adjustAuthorization(tx, {
                actor: person(job.payerUserId),
                paymentId,
                expectedVersion,
              }),
            );
          }
          fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
          await app.providerCalls.advance(followUpOf(await capture()));
          const expectedVersion = await version();
          return inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(STAFF),
              paymentId,
              expectedVersion,
              amount: { amount_minor: Number(minor), currency: 'USD' },
              reason: 'test',
            }),
          );
        };
        const lost = followUpOf(await ask());
        const pending = await paymentOf(paymentId);
        fake.scripts[step].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, step));
        for (let run = 0; run < 2; run += 1) {
          expect(await app.providerCalls.advance(lost)).toMatchObject({
            reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
            resolved: false,
          });
        }
        const unclear = await paymentOf(paymentId);
        expect(unclear.state).toBe(pending.state);
        expect(unclear.reconciliation_items.map((item) => [item.kind, item.status])).toEqual([
          ['PROVIDER_OUTCOME_UNKNOWN', 'OPEN'],
        ]);

        const reconcile = async (action: 'READ' | 'CONFIRM') => {
          const expectedVersion = await version();
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(STAFF),
              paymentId,
              operationId: lost.operationId,
              action,
              reason: 'the answer was lost',
              expectedVersion,
            }),
          );
        };
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject,
            status: 'SUCCEEDED',
            providerReference: reference,
            amount: usd(minor),
            occurredAt: PROVIDER_TIME,
          }),
        );
        expect(
          await app.providerCalls.advance(followUpOf(await reconcile('READ')), {
            resolverUserId: STAFF,
          }),
        ).toMatchObject({ reconciliationKind: 'CONFIRMATION_REQUIRED', resolved: false });
        expect((await paymentOf(paymentId)).state).toBe(pending.state);

        expect((await reconcile('CONFIRM')).data.result).toBe('APPLIED');
        const now = await paymentOf(paymentId);
        expect(now.reconciliation_items.map((item) => item.status)).toEqual(['RESOLVED']);
        expect(fake.scripts[step].callCount).toBe(1);
        expect({
          state: now.state,
          holds: now.authorizations.length,
          refunds: now.refunds.map((refund) => refund.status),
        }).toEqual(
          {
            adjustAuthorization: { state: 'AUTHORIZED', holds: 2, refunds: [] },
            capture: { state: 'CAPTURED', holds: 1, refunds: [] },
            refund: { state: 'PARTIALLY_REFUNDED', holds: 1, refunds: ['COMPLETED'] },
          }[step],
        );
      },
    );
  });
  describe('FIX-COM-004 review MAJOR-1: a cancelled work order is never charged (G-COM-004-1 a)', () => {
    const cancel = (job: Job, state = 'CANCELLED'): void => {
      const view = world.scopes.get(job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, { ...view, workOrderState: state });
    };

    const itemsOf = (paymentId: string) =>
      rows<{ kind: string }>(
        'SELECT kind FROM commerce.reconciliation_items WHERE payment_id = $1',
        [paymentId],
      );
    const intentOf = (operationId: string) =>
      rows<{ resolution: string | null }>(
        'SELECT resolution FROM commerce.provider_call_intents WHERE operation_id = $1',
        [operationId],
      );

    test('re-review N-1: a capture the provider did not take is not re-sent by a staff READ once the work order is cancelled', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      const asked = await inTx((tx) =>
        app.commands.capturePayment(tx, {
          reason: 'the work is done',
          actor: person(STAFF),
          paymentId,
          expectedVersion: before.version,
        }),
      );
      await app.providerCalls.advance(followUpOf(asked));
      expect(fake.scripts.capture.callCount).toBe(1);
      cancel(job);
      const operationId = followUpOf(asked).operationId;
      const version = (await paymentOf(paymentId)).version;
      const read = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId,
          operationId,
          action: 'READ',
          reason: 'send the capture again',
          expectedVersion: version,
        }),
      );
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
      const outcome = await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
      });
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await itemsOf(paymentId)).toHaveLength(1);
      expect(await intentOf(operationId)).toEqual([{ resolution: 'RECONCILIATION' }]);
      expect((await paymentOf(paymentId)).state).toBe('CAPTURE_PENDING');
    });

    test('re-review N-1: a replayed authorization after the cancellation sends nothing', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      cancel(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
      const outcome = await app.providerCalls.advance(followUpOf(asked), { noResend: true });
      expect(outcome).toMatchObject({
        reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
        resolved: true,
      });
      expect(fake.scripts.authorize.callCount).toBe(0);
      expect((await paymentOf(payment.id)).state).toBe('AUTHORIZATION_PENDING');
    });

    test('re-review N-1: an unknown state withholds the call but leaves the intent open for a person', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      cancel(job, 'SOMETHING_NEW');
      const outcome = await app.providerCalls.advance(followUpOf(asked));
      expect(outcome).toMatchObject({
        reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
        resolved: false,
      });
      expect(fake.scripts.authorize.callCount).toBe(0);
    });

    test('re-review N-1: an answer to a call sent before the cancellation is still applied', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      const operationId = followUpOf(asked).operationId;
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'authorize',
          input: {
            operationId,
            customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: job.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
      cancel(job);
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.scripts.authorize.callCount).toBe(1);
      expect((await paymentOf(payment.id)).state).toBe('AUTHORIZED');
    });

    describe('G-COM-002-22: the job was taken back from the company of the payment', () => {
      type Standing = PaymentParties['assignmentStanding'];
      const stands = (job: Job, assignmentStanding: Standing): void => {
        const parties = world.parties.get(job.serviceRequestId);
        if (parties === undefined) throw new Error('no parties');
        world.parties.set(job.serviceRequestId, { ...parties, assignmentStanding });
      };
      const withFee = (): void => {
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
      };
      const hold = (job: Job, payment: { id: string; version: number }) => (tx: Transaction) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        });
      const raise = (job: Job, payment: { id: string; version: number }) => (tx: Transaction) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
        });
      const charge = (payment: { id: string; version: number }) => (tx: Transaction) =>
        app.commands.capturePayment(tx, {
          reason: 'the work is done',
          actor: person(STAFF),
          paymentId: payment.id,
          expectedVersion: payment.version,
        });

      test.each([
        ['TAKEN_BACK', 'ASSIGNMENT_TAKEN_BACK'],
        ['UNKNOWN', 'ASSIGNMENT_END_UNKNOWN'],
      ] as const)(
        'when it is %s a hold, a raise and a charge are refused, nothing is written and nothing is sent',
        async (standing, reason) => {
          withFee();
          const fresh = seedJob(world);
          const { payment } = await created(fresh);
          const held = seedJob(world);
          const heldId = await authorized(held);
          const before = await paymentOf(heldId);
          // a raise is otherwise allowed: a higher price was approved
          approveChange(world, held, usd(held.price.amountMinor + 1_000n));
          stands(fresh, standing);
          stands(held, standing);
          const sent = fake.scripts.authorize.callCount;
          for (const ask of [hold(fresh, payment), raise(held, before), charge(before)]) {
            const error = await appRejection(inTx(ask));
            expect([error.code, error.details]).toEqual([
              'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
              { reason },
            ]);
          }
          expect((await paymentOf(payment.id)).state).toBe('CREATED');
          expect(await paymentOf(heldId)).toMatchObject({
            state: 'AUTHORIZED',
            version: before.version,
          });
          expect(fake.scripts.authorize.callCount).toBe(sent);
          expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
          expect(fake.scripts.capture.callCount).toBe(0);
        },
      );

      test('a job whose completion ended the assignment is still held, raised and charged', async () => {
        withFee();
        const job = seedJob(world);
        stands(job, 'COMPLETED');
        const id = await authorized(job);
        const price = usd(job.price.amountMinor + 1_000n);
        approveChange(world, job, price);
        fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', 'pi_1', price.amountMinor));
        const raised = await inTx(raise(job, await paymentOf(id)));
        expect(await app.providerCalls.advance(followUpOf(raised))).toMatchObject({
          kind: 'APPLIED',
        });
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', price.amountMinor));
        const charged = await inTx(charge(await paymentOf(id)));
        expect(await app.providerCalls.advance(followUpOf(charged))).toMatchObject({
          kind: 'APPLIED',
        });
        expect((await paymentOf(id)).state).toBe('CAPTURED');
      });

      /** One committed ask of each kind, its call not yet sent. */
      async function askOf(step: 'hold' | 'raise' | 'charge') {
        withFee();
        const job = seedJob(world);
        if (step === 'hold') {
          const { payment } = await created(job);
          return { job, id: payment.id, asked: await inTx(hold(job, payment)) };
        }
        const id = await authorized(job);
        if (step === 'raise') approveChange(world, job, usd(job.price.amountMinor + 1_000n));
        const payment = await paymentOf(id);
        return {
          job,
          id,
          asked: await inTx(step === 'raise' ? raise(job, payment) : charge(payment)),
        };
      }

      test.each(['hold', 'raise', 'charge'] as const)(
        'taken back between the ask and the send of a %s: nothing is sent, the request ends and staff see why; an unknown end stays open for a person',
        async (step) => {
          const script = {
            hold: fake.scripts.authorize,
            raise: fake.scripts.adjustAuthorization,
            charge: fake.scripts.capture,
          }[step];
          for (const [standing, resolution] of [
            ['TAKEN_BACK', 'RECONCILIATION'],
            ['UNKNOWN', null],
          ] as const) {
            const { job, id, asked } = await askOf(step);
            const operationId = followUpOf(asked).operationId;
            stands(job, standing);
            const sent = script.callCount;
            expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
              reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
              resolved: resolution !== null,
            });
            expect(script.callCount).toBe(sent);
            expect(await intentOf(operationId)).toEqual([{ resolution }]);
            expect(await itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE' }]);
            // no call was recorded, so nothing counts as an unclear answer
            expect(await inTx((tx) => readPaymentCall(tx, operationId))).toBeUndefined();
          }
        },
      );

      describe('the work is completed and the job cancelled between the two reads of the last check', () => {
        /** A charge whose last check read the work order before both, and its assignment after them. */
        async function betweenTheReads(workOrderState: string, then: () => void = () => undefined) {
          const { job, id, asked } = await askOf('charge');
          const scope = world.scopes.get(job.workOrderId);
          if (scope === undefined) throw new Error('no scope');
          let reads = 0;
          world.afterScopeRead = () => {
            reads += 1;
            if (reads > 1) return;
            world.scopes.set(job.workOrderId, { ...scope, workOrderState });
            world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
            then();
          };
          fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
          const outcome = await app.providerCalls.advance(followUpOf(asked));
          return { id, outcome, operationId: followUpOf(asked).operationId };
        }

        test.each(['COMPLETED', 'CUSTOMER_REVIEW'])(
          '%s: the work was done, so the charge is sent and nothing is closed',
          async (state) => {
            const { id, outcome } = await betweenTheReads(state);
            expect(outcome).toMatchObject({ kind: 'APPLIED' });
            expect(fake.scripts.capture.callCount).toBe(1);
            expect((await paymentOf(id)).state).toBe('CAPTURED');
            expect(await itemsOf(id)).toEqual([]);
          },
        );

        test.each([
          ['still open, so the job was taken back', 'IN_PROGRESS'],
          ['closed meanwhile, which refuses completed work too', 'CLOSED'],
        ])('%s: nothing is sent and the request ends', async (_, state) => {
          const { id, outcome, operationId } = await betweenTheReads(state);
          expect(outcome).toMatchObject({
            reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
            resolved: true,
          });
          expect(fake.scripts.capture.callCount).toBe(0);
          expect(await intentOf(operationId)).toEqual([{ resolution: 'RECONCILIATION' }]);
          expect(await itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE' }]);
        });

        test('the work order cannot be read again: nothing is sent and the request stays open for a person', async () => {
          const { outcome, operationId } = await betweenTheReads('COMPLETED', () => {
            world.failScope = true;
          });
          expect(outcome).toMatchObject({
            reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
            resolved: false,
          });
          expect(fake.scripts.capture.callCount).toBe(0);
          expect(await intentOf(operationId)).toEqual([{ resolution: null }]);
        });
      });

      test('a charge the provider did not take is not sent again by a staff READ once the job was taken back', async () => {
        const { job, id, asked } = await askOf('charge');
        fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
        await app.providerCalls.advance(followUpOf(asked));
        expect(fake.scripts.capture.callCount).toBe(1);
        stands(job, 'TAKEN_BACK');
        const operationId = followUpOf(asked).operationId;
        const read = await inTx(async (tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: id,
            operationId,
            action: 'READ',
            reason: 'send the charge again',
            expectedVersion: (await paymentOf(id)).version,
          }),
        );
        expect(
          await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF }),
        ).toMatchObject({ reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE', resolved: true });
        expect(fake.scripts.capture.callCount).toBe(1);
        expect(await intentOf(operationId)).toEqual([{ resolution: 'RECONCILIATION' }]);
      });

      test('taken back while the call is on its way: its answer is applied, and a refund still works', async () => {
        withFee();
        world.policies.set('commerce.refund', {
          version: 1,
          values: { staffRefundsAllowed: true },
        });
        const { job, id, asked } = await askOf('charge');
        const sender = composeFor(
          db(),
          world,
          registerPaymentProviders({
            gateway: {
              ...fake.gateway,
              capture: async (input, context) => {
                stands(job, 'TAKEN_BACK');
                return fake.gateway.capture(input, context);
              },
            },
            payouts: fake.payouts,
          }),
        );
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
        expect(await sender.providerCalls.advance(followUpOf(asked))).toMatchObject({
          kind: 'APPLIED',
        });
        const captured = await paymentOf(id);
        expect(captured.state).toBe('CAPTURED');
        fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 100n));
        const refund = await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId: id,
            amount: { amount_minor: 100, currency: 'USD' },
            reason: 'the job was taken back',
            expectedVersion: captured.version,
          }),
        );
        expect(await app.providerCalls.advance(followUpOf(refund))).toMatchObject({
          kind: 'APPLIED',
        });
        expect((await paymentOf(id)).state).toBe('PARTIALLY_REFUNDED');
      });

      describe('G-COM-002-27: a charge made although the job was taken back during the call', () => {
        const TOLD = [{ kind: 'CHARGED_JOB_TAKEN_BACK', status: 'OPEN' }];
        const shown = (id: string) =>
          inTx(
            async (tx) =>
              (
                await tx.query<{ kind: string; status: string }>(
                  'SELECT kind, status FROM commerce.reconciliation_items WHERE payment_id = $1',
                  [id],
                )
              ).rows,
          );
        /** A charge during whose call `during` runs; the provider then answers that it was made. */
        async function chargedWhile(
          during: (job: Job, id: string, operationId: string) => unknown,
        ) {
          const { job, id, asked } = await askOf('charge');
          const { operationId } = followUpOf(asked);
          const sender = composeFor(
            db(),
            world,
            registerPaymentProviders({
              gateway: {
                ...fake.gateway,
                capture: async (input, context) => {
                  await during(job, id, operationId);
                  return fake.gateway.capture(input, context);
                },
              },
              payouts: fake.payouts,
            }),
          );
          fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
          const outcome = await sender.providerCalls.advance(followUpOf(asked));
          return { job, id, asked, outcome };
        }
        const workOrderIs = (job: Job, workOrderState: string): void => {
          const scope = world.scopes.get(job.workOrderId);
          if (scope === undefined) throw new Error('no scope');
          world.scopes.set(job.workOrderId, { ...scope, workOrderState });
        };

        test.each([
          [
            'taken back',
            (job: Job) => {
              stands(job, 'TAKEN_BACK');
            },
          ],
          [
            'cancelled with its work order',
            (job: Job) => {
              workOrderIs(job, 'CANCELLED');
            },
          ],
          [
            'ended in a way Fixora does not know',
            (job: Job) => {
              stands(job, 'UNKNOWN');
            },
          ],
          ['not readable', () => (world.failScope = true)],
        ])(
          'the job is %s: the charge stays recorded and a person is told once',
          async (_, during) => {
            const { id, asked, outcome } = await chargedWhile(during);
            expect(outcome).toMatchObject({ kind: 'APPLIED' });
            expect((await paymentOf(id)).state).toBe('CAPTURED');
            expect(await shown(id)).toEqual(TOLD);
            // the same request again tells nobody twice
            await app.providerCalls.advance(followUpOf(asked));
            expect(await shown(id)).toEqual(TOLD);
            expect(fake.scripts.capture.callCount).toBe(1);
          },
        );

        test.each([1, 2])(
          'look %i at the job never answers: the charge is recorded all the same, and a person is told',
          async (hangs) => {
            const never = new Promise<never>(() => undefined);
            const scopes = world.scopes;
            const read = scopes.get.bind(scopes);
            const { id, outcome } = await chargedWhile((job) => {
              stands(job, 'TAKEN_BACK');
              let looks = 0;
              scopes.get = (workOrderId) => {
                looks += 1;
                return looks < hangs ? read(workOrderId) : (never as never);
              };
            }).finally(() => {
              scopes.get = read;
            });
            expect(outcome).toMatchObject({ kind: 'APPLIED' });
            expect((await paymentOf(id)).state).toBe('CAPTURED');
            expect(await shown(id)).toEqual(TOLD);
          },
          JOB_OF_CHARGE_LIMIT_MS + 5_000,
        );

        test('the item is recorded as about the request of this charge', async () => {
          const { id, asked } = await chargedWhile((job) => {
            stands(job, 'TAKEN_BACK');
          });
          const { operationId } = followUpOf(asked);
          const [item] = (await paymentOf(id)).reconciliation_items;
          expect(
            await inTx(async (tx) => [
              await reconciliationRepository.operationOfItem(tx, String(item?.id)),
              (await reconciliationRepository.listItemsOfOperation(tx, operationId)).map(
                (about) => about.kind,
              ),
            ]),
          ).toEqual([operationId, ['CHARGED_JOB_TAKEN_BACK']]);
        });

        test.each(['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'])(
          'the work was done (%s) before the job was cancelled: nobody is told',
          async (state) => {
            const { id } = await chargedWhile((job) => {
              workOrderIs(job, state);
              world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
            });
            expect((await paymentOf(id)).state).toBe('CAPTURED');
            expect(await shown(id)).toEqual([]);
          },
        );

        test('the work is completed and the job cancelled between the two reads after the charge: nobody is told', async () => {
          const { id } = await chargedWhile((job) => {
            let reads = 0;
            world.afterScopeRead = () => {
              reads += 1;
              if (reads > 1) return;
              workOrderIs(job, 'COMPLETED');
              world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
            };
          });
          expect(await shown(id)).toEqual([]);
        });

        test("the provider's report is recorded before its answer: one item, not two", async () => {
          const { id } = await chargedWhile(async (job, _id, operationId) => {
            stands(job, 'TAKEN_BACK');
            const verified = await verifiedPaymentWebhook(
              'evt_early_charge',
              paymentWebhookData({
                subject: 'CAPTURE',
                outcome: 'CONFIRMED',
                providerReference: 'ch_1',
                amount: job.price,
                operationId,
                occurredAt: PROVIDER_TIME,
              }),
            );
            await inTx(async (tx) =>
              app.providerWebhooks.record(
                tx,
                await readPaymentWebhook(tx, verified, fake.providers.provider),
              ),
            );
          });
          expect((await paymentOf(id)).state).toBe('CAPTURED');
          expect(await shown(id)).toEqual(TOLD);
        });

        test('the answer is lost and a person confirms the charge later: that person is told', async () => {
          const { job, id, asked } = await askOf('charge');
          fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
          await app.providerCalls.advance(followUpOf(asked));
          stands(job, 'TAKEN_BACK');
          const step = async (action: 'READ' | 'CONFIRM') =>
            inTx(async (tx) =>
              app.commands.reconcilePayment(tx, {
                actor: person(STAFF),
                paymentId: id,
                operationId: followUpOf(asked).operationId,
                action,
                reason: 'the job was taken back',
                expectedVersion: (await paymentOf(id)).version,
              }),
            );
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true,
              subject: 'CAPTURE',
              status: 'SUCCEEDED',
              providerReference: 'ch_1',
              amount: job.price,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await app.providerCalls.advance(followUpOf(await step('READ')), {
            resolverUserId: STAFF,
          });
          await step('CONFIRM');
          expect((await paymentOf(id)).state).toBe('CAPTURED');
          expect((await shown(id)).filter((item) => item.status === 'OPEN')).toEqual(TOLD);
        });

        test('a declined charge took nothing, so nobody is told about the job', async () => {
          const { job, id, asked } = await askOf('charge');
          fake.scripts.capture.script(answer('DECLINED', 'ch_1', job.price.amountMinor));
          await app.providerCalls.advance(followUpOf(asked));
          expect((await shown(id)).map((item) => item.kind)).toEqual(['PROVIDER_DECLINED']);
        });

        test('while the item is open the money can be given back, also after a declined refund; then it is closed', async () => {
          world.policies.set('commerce.refund', {
            version: 1,
            values: { staffRefundsAllowed: true },
          });
          const { id } = await chargedWhile((job) => {
            stands(job, 'TAKEN_BACK');
          });
          const refund = async (minor: number) =>
            inTx(async (tx) =>
              app.commands.refundPayment(tx, {
                actor: person(STAFF),
                paymentId: id,
                amount: { amount_minor: minor, currency: 'USD' },
                reason: 'the job was taken back',
                expectedVersion: (await paymentOf(id)).version,
              }),
            );
          const first = await refund(100);
          fake.scripts.refund.script(answer('DECLINED', 're_1', 100n));
          await app.providerCalls.advance(followUpOf(first));
          const again = await inTx(async (tx) =>
            app.commands.retryDeclinedRefund(tx, {
              actor: person(STAFF),
              paymentId: id,
              refundId: String(first.data.refund_id),
              reason: 'the bank said try again',
              expectedVersion: (await paymentOf(id)).version,
            }),
          );
          fake.scripts.refund.script(answer('SUCCEEDED', 're_2', 100n));
          expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({
            kind: 'APPLIED',
          });
          const item = (await paymentOf(id)).reconciliation_items.find(
            (i) => i.kind === 'CHARGED_JOB_TAKEN_BACK',
          );
          await inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(STAFF),
              paymentId: id,
              reconciliationItemId: item?.id,
              expectedVersion: item?.version,
              reason: 'the money was given back',
            }),
          );
          expect((await shown(id)).filter((i) => i.status === 'OPEN')).toEqual([]);
        });
      });

      test('taken back while the provider gives no answer: a staff read of the call still settles it', async () => {
        const { job, id, asked } = await askOf('hold');
        fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
        await app.providerCalls.advance(followUpOf(asked));
        stands(job, 'TAKEN_BACK');
        const operationId = followUpOf(asked).operationId;
        const step = async (action: 'READ' | 'CONFIRM') =>
          inTx(async (tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(STAFF),
              paymentId: id,
              operationId,
              action,
              reason: 'the job was taken back',
              expectedVersion: (await paymentOf(id)).version,
            }),
          );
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
        await app.providerCalls.advance(followUpOf(await step('READ')), { resolverUserId: STAFF });
        await step('CONFIRM');
        expect((await paymentOf(id)).state).toBe('AUTHORIZED');
      });
    });

    // FIX-COM-002 P3-7: two advances of one ask overlap (the after-commit step and a replayed key)
    describe('two overlapping advances: a sent call is never closed as not sent (P3-7)', () => {
      const deferred = <T = void>() => {
        let resolve: (value: T) => void = () => undefined;
        const promise = new Promise<T>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      };
      /** The same scripted provider, its `capture` paused once entered until `gate` opens. */
      const paused = (entered: () => void, gate: Promise<void>) =>
        registerPaymentProviders({
          gateway: {
            ...fake.gateway,
            capture: async (input, context) => {
              entered();
              await gate;
              return fake.gateway.capture(input, context);
            },
          },
          payouts: fake.payouts,
        });
      /** A capture asked and committed; its after-commit advance is left to the test. */
      async function askCapture(job: Job) {
        const paymentId = await authorized(job);
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        const before = await paymentOf(paymentId);
        const asked = await inTx((tx) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
          }),
        );
        const followUp = followUpOf(asked);
        return { paymentId, followUp, operationId: followUp.operationId };
      }
      /**
       * The work order as the approved-scope port answers it: the first read runs `first`; every
       * later read answers `later` (the open view, or the work order cancelled).
       */
      function scopeReads(
        job: Job,
        first: (open: ApprovedScopeView) => Promise<ApprovedScopeView>,
        later: 'OPEN' | 'CANCELLED',
      ): void {
        const open = world.scopes.get(job.workOrderId);
        if (open === undefined) throw new Error('no scope');
        let reads = 0;
        const get = world.scopes.get.bind(world.scopes);
        world.scopes.get = ((id: string) => {
          if (id !== job.workOrderId) return get(id);
          reads += 1;
          if (reads === 1) return first(open);
          return later === 'OPEN' ? open : { ...open, workOrderState: 'CANCELLED' };
        }) as never;
      }

      test('A claims and sends while B finds the work order cancelled: B leaves the intent open and A applies its answer', async () => {
        const job = seedJob(world);
        const { paymentId, followUp, operationId } = await askCapture(job);
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
        const bChecking = deferred();
        const aSending = deferred();
        const gate = deferred();
        const sender = composeFor(db(), world, paused(aSending.resolve, gate.promise));
        // B reads first; while it reads, A finds it chargeable, claims and sends; then B finds the
        // work order cancelled, with A's call in flight
        scopeReads(
          job,
          async (open) => {
            bChecking.resolve();
            await aSending.promise;
            return { ...open, workOrderState: 'CANCELLED' };
          },
          'OPEN',
        );
        const a = (async () => {
          await bChecking.promise;
          return sender.providerCalls.advance(followUp);
        })();
        const b = await app.providerCalls.advance(followUp, { noResend: true });
        expect(b).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
        expect(await intentOf(operationId)).toEqual([{ resolution: null }]);
        expect(await itemsOf(paymentId)).toEqual([]);
        gate.resolve();
        expect(await a).toMatchObject({ kind: 'APPLIED' });
        expect(fake.scripts.capture.callCount).toBe(1);
        expect(await intentOf(operationId)).toEqual([{ resolution: 'APPLIED' }]);
        expect(await itemsOf(paymentId)).toEqual([]);
        expect((await paymentOf(paymentId)).state).toBe('CAPTURED');
      });

      test('B closes the intent while A is about to send: the claim sees it closed and nothing is sent', async () => {
        const job = seedJob(world);
        const { paymentId, followUp, operationId } = await askCapture(job);
        fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
        const aChecking = deferred();
        const b = (async () => {
          await aChecking.promise;
          return app.providerCalls.advance(followUp, { noResend: true });
        })();
        // A reads first and finds it chargeable, but only answers once B has closed the intent
        scopeReads(
          job,
          async (open) => {
            aChecking.resolve();
            await b;
            return open;
          },
          'CANCELLED',
        );
        const a = await app.providerCalls.advance(followUp);
        expect(await b).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
          resolved: true,
        });
        expect(a).toEqual({ kind: 'RESOLVED', resolution: 'RECONCILIATION' });
        expect(fake.scripts.capture.callCount).toBe(0);
        expect(await inTx((tx) => readPaymentCall(tx, operationId))).toBeUndefined();
        expect(await itemsOf(paymentId)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE' }]);
        expect((await paymentOf(paymentId)).state).toBe('CAPTURE_PENDING');
      });
    });

    test('CreatePayment is refused for a cancelled work order, and nothing is written', async () => {
      const job = seedJob(world);
      cancel(job);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const error = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_APPROVED_PRICE_UNAVAILABLE');
      expect(error.details).toEqual({ reason: 'WORK_ORDER_CANCELLED' });
      expect(
        await rows('SELECT id FROM commerce.payments WHERE work_order_id = $1', [job.workOrderId]),
      ).toEqual([]);
    });

    test('AuthorizePayment is refused once the work order is cancelled: no intent, no call', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      cancel(job);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(job.payerUserId),
            paymentId: payment.id,
            expectedVersion: payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      );
      expect(error.details).toEqual({ reason: 'WORK_ORDER_CANCELLED' });
      expect(fake.scripts.authorize.callCount).toBe(0);
      expect((await paymentOf(payment.id)).state).toBe('CREATED');
      expect(
        await rows('SELECT 1 FROM commerce.provider_call_intents WHERE payment_id = $1', [
          payment.id,
        ]),
      ).toEqual([]);
    });

    test('AdjustAuthorization and CapturePayment are refused for a cancelled work order', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      approveChange(world, job, usd(15_000n));
      cancel(job);
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      for (const ask of [
        (tx: Transaction) =>
          app.commands.adjustAuthorization(tx, {
            actor: person(job.payerUserId),
            paymentId,
            expectedVersion: before.version,
          }),
        (tx: Transaction) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
          }),
      ]) {
        const error = await appRejection(inTx(ask));
        expect(error.details).toEqual({ reason: 'WORK_ORDER_CANCELLED' });
      }
      expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
      expect(fake.scripts.capture.callCount).toBe(0);
      const after = await paymentOf(paymentId);
      expect(after.state).toBe('AUTHORIZED');
      expect(after.version).toBe(before.version);
    });

    test('a state Commerce does not know refuses; COMPLETED and CUSTOMER_REVIEW still allow the capture (OD-W6-03)', async () => {
      const job = seedJob(world);
      cancel(job, 'SOMETHING_NEW');
      const error = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        ),
      );
      expect(error.details).toEqual({ reason: 'WORK_ORDER_STATE_UNKNOWN' });
      for (const state of ['COMPLETED', 'CUSTOMER_REVIEW']) {
        const done = seedJob(world);
        const paymentId = await authorized(done);
        cancel(done, state);
        world.policies.set('commerce.platform-fee', {
          version: 1,
          values: { feeRateBps: TEST_FEE_BPS },
        });
        const before = await paymentOf(paymentId);
        const asked = await inTx((tx) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
          }),
        );
        expect(asked.data.payment.state).toBe('CAPTURE_PENDING');
      }
    });

    test('OD-COM-004-01 (owner 2026-11-28): a CLOSED work order refuses create, authorize, raise and capture', async () => {
      const fresh = seedJob(world);
      cancel(fresh, 'CLOSED');
      await inTx((tx) => seedProfile(tx, fresh, fake.providers.provider));
      const notCreated = await appRejection(
        inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(fresh.payerUserId),
            workOrderId: fresh.workOrderId,
          }),
        ),
      );
      expect(notCreated.details).toEqual({ reason: 'WORK_ORDER_CLOSED' });
      const pending = seedJob(world);
      const { payment } = await created(pending);
      cancel(pending, 'CLOSED');
      const notHeld = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(pending.payerUserId),
            paymentId: payment.id,
            expectedVersion: payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      );
      expect(notHeld.details).toEqual({ reason: 'WORK_ORDER_CLOSED' });
      const held = seedJob(world);
      const paymentId = await authorized(held);
      approveChange(world, held, usd(15_000n));
      cancel(held, 'CLOSED');
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const before = await paymentOf(paymentId);
      for (const ask of [
        (tx: Transaction) =>
          app.commands.adjustAuthorization(tx, {
            actor: person(held.payerUserId),
            paymentId,
            expectedVersion: before.version,
          }),
        (tx: Transaction) =>
          app.commands.capturePayment(tx, {
            reason: 'the work is done',
            actor: person(STAFF),
            paymentId,
            expectedVersion: before.version,
          }),
      ]) {
        expect((await appRejection(inTx(ask))).details).toEqual({ reason: 'WORK_ORDER_CLOSED' });
      }
      expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test('OD-COM-004-01: a call not yet sent is withheld once the work order is CLOSED; an answer sent before the close is applied', async () => {
      const job = seedJob(world);
      const { payment } = await created(job);
      const asked = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      cancel(job, 'CLOSED');
      const withheld = await app.providerCalls.advance(followUpOf(asked), { noResend: true });
      expect(withheld).toMatchObject({
        reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
        resolved: true,
      });
      expect(fake.scripts.authorize.callCount).toBe(0);
      const sent = seedJob(world);
      const created2 = await created(sent);
      fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_2', sent.price.amountMinor));
      const asked2 = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(sent.payerUserId),
          paymentId: created2.payment.id,
          expectedVersion: created2.payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      );
      const operationId = followUpOf(asked2).operationId;
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'authorize',
          input: {
            operationId,
            customerReference: `cus_${sent.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: sent.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
      cancel(sent, 'CLOSED');
      expect(await app.providerCalls.advance(followUpOf(asked2))).toMatchObject({
        kind: 'APPLIED',
      });
      expect((await paymentOf(created2.payment.id)).state).toBe('AUTHORIZED');
    });
  });
});
