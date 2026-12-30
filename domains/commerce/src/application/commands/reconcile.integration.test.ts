import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { createTelemetry, runWithContext } from '@fixora/platform-observability';
import {
  callPaymentProvider,
  readPaymentCall,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  composeFor,
  followUpOf,
  runtimeFor,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
  seedProfile,
  usd,
} from './application.test-support.js';
import { applyResult } from './advance.js';

/**
 * FIX-COM-002 acceptance "A provider timeout leaves the payment pending with a reconciliation item;
 * a later read of the provider's state settles it", under ADR-0019 PC-5 and PC-5a option B (plan
 * D-6): the read settles the call record, a named staff member confirms, and only then do the
 * FIX-COM-003 rules move the payment. Who may confirm: staff, never the payer, never a member of the
 * company being paid (FIX-COM-006 third review Maj4).
 */
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');

describe('FIX-COM-002 Part 1: ReconcilePayment for the payment calls', () => {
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

  const staffView = (id: string) => app.queries.getPaymentAsStaff(id);

  /** A payment whose authorization call timed out: AUTHORIZATION_PENDING with an open item. */
  async function timedOut(job: Job): Promise<{ paymentId: string; operationId: string }> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const followUp = asked.followUp;
    if (followUp === undefined) throw new Error('no follow-up');
    await app.providerCalls.advance(followUp);
    return { paymentId: payment.id, operationId: followUp.operationId };
  }

  const read = (paymentId: string, operationId: string, actor = STAFF) =>
    inTx(async (tx) => {
      const version = (await app.queries.getPaymentAsStaff(paymentId)).version;
      return app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId,
        operationId,
        action: 'READ',
        reason: 'the authorization answer was lost',
        expectedVersion: version,
      });
    });

  const confirm = (paymentId: string, operationId: string, actor = STAFF) =>
    inTx(async (tx) => {
      const version = (await app.queries.getPaymentAsStaff(paymentId)).version;
      return app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId,
        operationId,
        action: 'CONFIRM',
        reason: 'the provider record shows the hold',
        expectedVersion: version,
      });
    });

  const providerShowsTheHold = (minor = 12_550n): void => {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'AUTHORIZATION',
        status: 'SUCCEEDED',
        providerReference: 'pi_1',
        amount: usd(minor),
        occurredAt: PROVIDER_TIME,
      }),
    );
  };

  test('Part 15: the id was claimed with another request (MISMATCH): one item, the request closed, nothing sent under it', async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const followUp = followUpOf(asked);
    // a defect elsewhere: the same id already carries a request for another amount
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await callPaymentProvider(
      handle.db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId: followUp.operationId,
          customerReference: 'cus_other',
          paymentMethodReference: 'pm_test_1',
          amount: usd(1n),
        },
      },
      { correlationId: 'defect', cancellation: NEVER_CANCELLED },
    );
    for (let run = 0; run < 2; run += 1) await app.providerCalls.advance(followUp);
    const now = await staffView(payment.id);
    expect(now.reconciliation_items.map((item) => [item.kind, item.status])).toEqual([
      ['PROVIDER_CALL_MISMATCH', 'OPEN'],
    ]);
    expect(now.intents.map((intent) => intent.resolution)).toEqual(['RECONCILIATION']);
    expect(now.state).toBe('AUTHORIZATION_PENDING');
    expect(fake.scripts.authorize.callCount).toBe(1);
    // G-COM-005-29: only two people end this, after a read, so the alert that shows it cannot be closed
    const item = now.reconciliation_items[0];
    const closing = await appRejection(
      inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId: payment.id,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        }),
      ),
    );
    expect(closing.details).toEqual({ reason: 'REQUEST_STUCK' });
    expect((await staffView(payment.id)).reconciliation_items).toEqual(now.reconciliation_items);
  });

  test('a timeout, a bound read, then a staff confirmation: AUTHORIZED, the item resolved by that person', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await timedOut(job);
    expect((await staffView(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    // FIX-COM-006 P2-D3: the payee's recorded account narrows the read by operation id
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));

    // a confirmation before the read has nothing established to confirm
    const early = await appRejection(confirm(paymentId, operationId));
    expect(early.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
    expect(early.details).toEqual({ reason: 'OPEN' });

    providerShowsTheHold();
    const asked = await read(paymentId, operationId);
    expect(asked.followUp).toEqual({ operationId, read: true });
    // the read settles the CALL RECORD only: the fact needs a person (PC-5a option B)
    expect(
      await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF }),
    ).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'CONFIRMATION_REQUIRED',
      resolved: false,
    });
    // P2-D3 (ADR-0021 SC-7): bound to the operation id, on the payee's recorded account, from the
    // call record's claim time; an authorization read names no payment, and names the payer's
    // customer record so that a request without an answer can be looked for in its list
    const sentRead = fake.sentInputs('getPaymentStatus')[0] as Record<string, unknown>;
    expect(fake.sentInputs('getPaymentStatus')).toHaveLength(1);
    expect(sentRead).toEqual({
      operationId,
      subject: 'AUTHORIZATION',
      accountReference: `acct_${job.payeeOrganizationId.slice(0, 12)}`,
      notBefore: expect.any(Date) as unknown,
      customerReference: expect.any(String) as unknown,
    });
    // never sent again (PC-5)
    expect(fake.scripts.authorize.callCount).toBe(1);
    expect((await staffView(paymentId)).state).toBe('AUTHORIZATION_PENDING');

    const confirmed = await confirm(paymentId, operationId);
    expect(confirmed.data.result).toBe('APPLIED');
    const now = await staffView(paymentId);
    expect(now.state).toBe('AUTHORIZED');
    expect(now.authorizations).toHaveLength(1);
    expect(now.reconciliation_items).toEqual([
      expect.objectContaining({
        kind: 'PROVIDER_OUTCOME_UNKNOWN',
        status: 'RESOLVED',
        resolved_by_user_id: STAFF,
      }),
    ]);
    expect(now.intents).toEqual([expect.objectContaining({ resolution: 'APPLIED' })]);
    const audit = (await readAuditEvents(handle.db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === paymentId && row.action.startsWith('payment.reconcile.'),
    );
    expect(audit.map((r) => r.action)).toEqual([
      'payment.reconcile.read',
      'payment.reconcile.confirm',
    ]);
    expect(audit[1]?.after_summary).toMatchObject({
      confirmed_by_user_id: STAFF,
      result: 'APPLIED',
    });
    // a resolved call is not reconciled again
    const again = await appRejection(confirm(paymentId, operationId));
    expect(again.details).toEqual({ reason: 'RESOLVED' });
  });

  test('the payer and a member of the payee company may not confirm; nothing moves', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await timedOut(job);
    providerShowsTheHold();
    const asked = await read(paymentId, operationId);
    await app.providerCalls.advance(followUpOf(asked));
    const payer = await appRejection(confirm(paymentId, operationId, job.payerUserId));
    expect(payer.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    world.memberships.set(OTHER_STAFF, [job.payeeOrganizationId]);
    const member = await appRejection(confirm(paymentId, operationId, OTHER_STAFF));
    expect(member.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    const now = await staffView(paymentId);
    expect(now.state).toBe('AUTHORIZATION_PENDING');
    expect(now.intents).toEqual([expect.objectContaining({ resolution: null })]);
  });

  test('a read that finds another amount does not settle the call; it stays with a person', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await timedOut(job);
    providerShowsTheHold(12_000n);
    const asked = await read(paymentId, operationId);
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
    });
    const blocked = await appRejection(confirm(paymentId, operationId));
    expect(blocked.details).toEqual({ reason: 'OPEN' });
    expect((await staffView(paymentId)).state).toBe('AUTHORIZATION_PENDING');
  });

  test('an authorization the provider did not take (PROVIDER_UNAVAILABLE) is never sent again from the record, which keeps no payment method (G-COM-002-2)', async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const operationId = followUpOf(asked).operationId;
    // the ask is closed at once: not even its own follow-up, which holds the card, sends it again
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_NOT_APPLIED',
      resolved: true,
    });
    expect(await app.providerCalls.advance(followUpOf(asked))).toEqual({
      kind: 'RESOLVED',
      resolution: 'RECONCILIATION',
    });
    // and a person's READ finds nothing left to ask about
    expect((await appRejection(read(payment.id, operationId))).code).toBe(
      'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
    );
    expect(fake.sentOperationIds('authorize')).toEqual([operationId]);
    const now = await staffView(payment.id);
    expect(now.state).toBe('AUTH_FAILED');
    expect(now.intents).toEqual([expect.objectContaining({ resolution: 'RECONCILIATION' })]);
    expect(JSON.stringify(now)).not.toContain('pm_test_1');
  });

  test('an authorization whose call was never recorded (the after-commit step was lost) is never sent from the record', async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const operationId = followUpOf(asked).operationId;
    const again = await read(payment.id, operationId);
    expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      resolved: false,
    });
    expect(fake.scripts.authorize.callCount).toBe(0);
  });

  /** An asked authorization whose call timed out at the provider, with no Commerce step applied. */
  async function askedUnknown(job: Job) {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return { paymentId: payment.id, followUp: followUpOf(asked) };
  }

  /**
   * The command's own advance and a staff READ in each of the three orders a race can produce, made
   * deterministic (CI run 46230548152 flaked on the order "the READ after the call's unclear
   * answer"): the call is held in flight by a gate until the test releases it.
   */
  const metrics: Readonly<Record<string, string>>[] = [];
  const recordingTelemetry = createTelemetry({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    exporter: {
      export: (record) => {
        if (record.kind === 'metric' && record.name === 'commerce.commands') {
          metrics.push(record.labels);
        }
      },
    },
  });

  async function askedUnknownHeld(job: Job) {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // resolved once the call reached the provider: its claim is committed and it is in flight
    let reached: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gateway = {
      ...fake.gateway,
      authorize: async () => {
        reached();
        await gate;
        throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
          provider: fake.providers.provider,
          operation: 'authorize',
        });
      },
    };
    const held = composeFor(
      handle.db(),
      world,
      registerPaymentProviders({ gateway: gateway, payouts: fake.payouts }),
      { telemetry: recordingTelemetry },
    );
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      held.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    const asked = await inTx((tx) =>
      held.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return {
      held,
      paymentId: payment.id,
      followUp: followUpOf(asked),
      entered,
      release: () => {
        open();
      },
    };
  }

  const exactlyOneItem = async (paymentId: string) => {
    const view = await staffView(paymentId);
    expect(view.reconciliation_items).toHaveLength(1);
    expect(view.intents[0]?.reconciliation_item_id).toBe(view.reconciliation_items[0]?.id);
  };

  test('review M2, order 1: the READ after the call answered unclear, its status read failing: one item, no throw', async () => {
    for (const read_ of ['not scripted', 'unavailable'] as const) {
      const job = seedJob(world);
      const { held, paymentId, followUp, release } = await askedUnknownHeld(job);
      const readAsk = await read(paymentId, followUp.operationId);
      release();
      expect(await held.providerCalls.advance(followUp)).toMatchObject({ kind: 'RECONCILIATION' });
      // the bound read the READ asks for cannot be answered: it settles nothing (ADR-0019 PC-5)
      if (read_ === 'unavailable') {
        fake.scripts.getPaymentStatus.script(
          scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
        );
      }
      metrics.length = 0;
      const outcome = await held.providerCalls.advance(followUpOf(readAsk), {
        resolverUserId: STAFF,
      });
      expect(outcome, read_).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
        resolved: false,
      });
      await exactlyOneItem(paymentId);
      // G-COM-002-5 (FIX-COM-006 Part 2, P2-D13): the unsettled read is counted by its error code
      const unsettled = metrics.filter(
        (labels) => labels.operation === 'ReconcilePaymentRead' && labels.result === 'unsettled',
      );
      expect(unsettled, read_).toHaveLength(1);
      if (read_ === 'unavailable') {
        expect(unsettled[0]?.error_code).toBe('PROVIDER_UNAVAILABLE');
      }
    }
  });

  test('review M2, order 2: the READ while the call is in flight: one item, nothing applied', async () => {
    const job = seedJob(world);
    const { held, paymentId, followUp, entered, release } = await askedUnknownHeld(job);
    const readAsk = await read(paymentId, followUp.operationId);
    const advancing = held.providerCalls.advance(followUp);
    let duringCall;
    try {
      // the call must be in flight before the READ runs; an advance that ends first fails here
      await Promise.race([
        entered,
        advancing.then((outcome) => {
          throw new Error(`the call ended before it reached the provider: ${outcome.kind}`);
        }),
      ]);
      duringCall = await held.providerCalls.advance(followUpOf(readAsk), {
        resolverUserId: STAFF,
      });
    } finally {
      release();
    }
    const outcomes = [duringCall, await advancing];
    expect(outcomes.map((o) => o.kind)).not.toContain('APPLIED');
    await exactlyOneItem(paymentId);
  });

  test('review M2, order 3: the READ before the call is claimed, then the call: one item, nothing applied', async () => {
    const job = seedJob(world);
    const { held, paymentId, followUp, release } = await askedUnknownHeld(job);
    let before;
    try {
      const readAsk = await read(paymentId, followUp.operationId);
      before = await held.providerCalls.advance(followUpOf(readAsk), { resolverUserId: STAFF });
    } finally {
      release();
    }
    const outcomes = [before, await held.providerCalls.advance(followUp)];
    expect(outcomes.map((o) => o.kind)).not.toContain('APPLIED');
    await exactlyOneItem(paymentId);
  });

  test('review M2: two staff READs at once open exactly one item; once resolved, a further advance adds none', async () => {
    for (let round = 0; round < 5; round += 1) {
      const job = seedJob(world);
      const { paymentId, followUp } = await askedUnknown(job);
      // the command's own advance never ran: the record path, never sent (G-COM-002-2)
      const [first, second] = await Promise.all([
        read(paymentId, followUp.operationId),
        read(paymentId, followUp.operationId),
      ]);
      await Promise.all([
        app.providerCalls.advance(followUpOf(first), { resolverUserId: STAFF }),
        app.providerCalls.advance(followUpOf(second), { resolverUserId: STAFF }),
      ]);
      const view = await staffView(paymentId);
      expect(view.reconciliation_items, `round ${String(round)}`).toHaveLength(1);
      // review round 2, B1: never sent keeps the intent open, so a late answer is not lost
      expect(view.intents).toEqual([expect.objectContaining({ resolution: null })]);
      expect(
        await app.providerCalls.advance({ operationId: followUp.operationId, read: false }),
      ).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: false,
      });
      expect((await staffView(paymentId)).reconciliation_items).toHaveLength(1);
    }
    expect(fake.scripts.authorize.callCount).toBe(0);
  });

  test("review round 2, B1: a READ ahead of the first call's claim, then that call's answer: one item, and the answer is applied", async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const createdPayment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const payment = createdPayment.data.payment;
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const followUp = followUpOf(asked);
    const early = await read(payment.id, followUp.operationId);
    expect(
      await app.providerCalls.advance(followUpOf(early), { resolverUserId: STAFF }),
    ).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      resolved: false,
    });
    fake.scripts.authorize.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'pi_1',
        amount: usd(12_550n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    // the first attempt's own after-commit call arrives late, with its method reference
    expect(await app.providerCalls.advance(followUp)).toMatchObject({ kind: 'APPLIED' });
    const view = await staffView(payment.id);
    expect(view.state).toBe('AUTHORIZED');
    expect(view.intents).toEqual([expect.objectContaining({ resolution: 'APPLIED' })]);
    expect(view.reconciliation_items).toHaveLength(1);
    expect(fake.scripts.authorize.callCount).toBe(1);
  });

  test('review MINOR-2: a refused confirmer in CONFIRM is a refusal; the intent stays open and no fact is marked refused', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await timedOut(job);
    providerShowsTheHold();
    await app.providerCalls.advance(followUpOf(await read(paymentId, operationId)));
    const runtime = runtimeFor(handle.db(), world, fake.providers);
    // below the command's own payer check: the rule itself refuses the payer as confirmer
    const error = await appRejection(
      inTx(async (tx) => {
        const intent = await runtime.intents.lockIntent(tx, operationId);
        const result = await readPaymentCall(tx, operationId);
        const itemId = intent?.reconciliationItemId;
        if (intent === undefined || typeof itemId !== 'string' || result === undefined) {
          throw new Error('setup');
        }
        return applyResult(
          runtime,
          tx,
          intent,
          result,
          {
            source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
            confirmer: { kind: 'PERSON', userId: job.payerUserId },
          },
          { actor: { type: 'user', id: job.payerUserId } },
        );
      }),
    );
    expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    const view = await staffView(paymentId);
    expect(view.state).toBe('AUTHORIZATION_PENDING');
    expect(view.intents).toEqual([expect.objectContaining({ resolution: null })]);
    expect(view.reconciliation_items).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' }),
    ]);
  });

  test('an unknown operation id, or one of another payment, is not found', async () => {
    const job = seedJob(world);
    const { paymentId } = await timedOut(job);
    const error = await appRejection(read(paymentId, randomUUID()));
    expect(error.code).toBe('COMMERCE_INTENT_NOT_FOUND');
  });
});
