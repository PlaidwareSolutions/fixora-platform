import { randomUUID } from 'node:crypto';

import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Money } from '@fixora/money';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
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
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { statusReadScopeOf } from './advance.js';
import {
  type Job,
  STAFF,
  TEST_FEE_BPS,
  type World,
  approveChange,
  composeFor,
  failingDatabase,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  racedDatabase,
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { TAKEN_BACK_SETTLES_MS, askForRelease } from './hold-release.js';

/**
 * G-COM-004-1 step 3 (ADR-0023; test money only): the hold of a job that ended before a charge is freed,
 * whole and once; a charge and a release never both happen; anything unclear stays with a person. Real
 * PostgreSQL, scripted provider.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
const ACTOR = {
  type: 'system' as const,
  id: COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'],
};
const HOLD = 'pi_hold';
const confirmed = (providerReference: string, amount: Money) =>
  succeed({ status: 'SUCCEEDED' as const, providerReference, amount, occurredAt: AT });
const declined = (providerReference: string) =>
  succeed({ status: 'DECLINED' as const, providerReference, amount: null, occurredAt: AT });

describe('G-COM-004-1 step 3: the hold of an ended job is freed', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };
  const appOn = (database: Database) => composeFor(database, world, fake.providers, { outbox });
  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    fake = createScriptedPaymentProvider();
    appended = [];
    app = appOn(db());
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const stateOf = async (paymentId: string) =>
    (
      await rows<{ state: string }>('SELECT state FROM commerce.payments WHERE id = $1', [
        paymentId,
      ])
    )[0]?.state;
  const itemsOf = async (paymentId: string) =>
    (
      await rows<{ kind: string }>(
        `SELECT kind FROM commerce.reconciliation_items WHERE payment_id = $1 AND status = 'OPEN' ORDER BY kind`,
        [paymentId],
      )
    ).map((item) => item.kind);
  const view = (paymentId: string) => app.queries.getPaymentAsStaff(paymentId);
  const events = () => appended.map((e) => e.event_type.replace('fixora.commerce.', ''));

  /** A payment with money held on the card. */
  async function held() {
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
        paymentMethodReference: 'pm_test',
      }),
    );
    fake.scripts.authorize.script(confirmed(HOLD, job.price));
    await app.providerCalls.advance(followUpOf(asked));
    return { job, paymentId: payment.id };
  }
  const cancelled = (job: Job) => {
    const scope = world.scopes.get(job.workOrderId);
    if (scope === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...scope, workOrderState: 'CANCELLED' });
  };
  const inState = (job: Job, workOrderState: string) => {
    const scope = world.scopes.get(job.workOrderId);
    if (scope === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...scope, workOrderState });
  };
  /** What Service Execution says about the start of the work, whatever the state is now. */
  const workStart = (job: Job, value: string) => {
    const scope = world.scopes.get(job.workOrderId);
    if (scope === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...scope, workStart: value });
  };
  const ask = (paymentId: string) =>
    inTx((tx) => askForRelease(runtimeFor(db(), world, fake.providers), tx, paymentId, ACTOR));
  async function asked(paymentId: string): Promise<string> {
    const result = await ask(paymentId);
    if (result.kind !== 'ASKED') throw new Error(`not asked: ${result.kind}`);
    return result.operationId;
  }
  const send = (operationId: string, by: CommerceApplication = app) =>
    by.providerCalls.advance({ operationId, read: false });
  /** `work`, to be started from inside another transaction and still run outside it. */
  function outside<T>(work: () => Promise<T>): () => Promise<T> {
    let open: () => void = () => undefined;
    const result = new Promise<void>((resolve) => {
      open = resolve;
    }).then(work);
    result.catch(() => undefined);
    return () => {
      open();
      return result;
    };
  }
  const freed = (amount: Money, holdAlreadyEnded: boolean | null = false) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: HOLD,
      amount,
      occurredAt: AT,
      holdAlreadyEnded,
    } as never);
  const captureAsk = async (paymentId: string, by: CommerceApplication = app) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      by.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
  };
  const raiseAsk = async (job: Job, paymentId: string) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: version,
      }),
    );
  };
  const reconcile = async (
    paymentId: string,
    operationId: string,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM',
  ) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId,
        operationId,
        action,
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );
  };
  const report = async (
    subject: 'AUTHORIZATION_RELEASE' | 'CAPTURE',
    operationId: string,
    amount: Money,
    by: CommerceApplication = app,
    outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED',
  ) => {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({
        subject,
        outcome,
        providerReference: subject === 'CAPTURE' ? 'ch_late' : HOLD,
        amount,
        operationId,
        occurredAt: AT,
      }),
    );
    return inTx(async (tx) =>
      by.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      ),
    );
  };
  /** A person closes the one open item of this kind. */
  const closeItem = async (paymentId: string, kind: string) => {
    const [item] = await rows<{ id: string; version: number }>(
      `SELECT id, version::int AS version FROM commerce.reconciliation_items
        WHERE payment_id = $1 AND status = 'OPEN' AND kind = $2`,
      [paymentId, kind],
    );
    if (item === undefined) throw new Error(`no open ${kind}`);
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(STAFF),
        paymentId,
        reconciliationItemId: item.id,
        reason: 'looked at it',
        expectedVersion: item.version,
      }),
    );
  };
  const nothingCharged = async (paymentId: string) => {
    expect(fake.scripts.capture.callCount).toBe(0);
    for (const table of ['payment_captures', 'platform_fees', 'processing_fees']) {
      expect(
        await rows(`SELECT 1 FROM commerce.${table} WHERE payment_id = $1`, [paymentId]),
        table,
      ).toEqual([]);
    }
  };

  test.each([
    [
      'its work order was cancelled',
      (job: Job) => {
        cancelled(job);
      },
    ],
    [
      'staff took it back from the company',
      (job: Job) => world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER'),
    ],
    [
      'the homeowner cancelled the request',
      (job: Job) => world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED'),
    ],
  ] as const)('%s: the whole hold is freed once, with no charge and no fee', async (_name, end) => {
    const { job, paymentId } = await held();
    const operationId = await asked(paymentId);
    // from here on no charge is possible, whatever the job looks like, and nothing was sent yet
    expect(await stateOf(paymentId)).toBe('VOID_PENDING');
    expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    expect((await appRejection(captureAsk(paymentId))).code).toBe(
      'COMMERCE_INVALID_STATE_TRANSITION',
    );
    end(job);

    fake.scripts.releaseAuthorization.script(freed(job.price));
    expect(await send(operationId)).toMatchObject({ kind: 'APPLIED' });
    expect(await stateOf(paymentId)).toBe('VOIDED');
    expect(await itemsOf(paymentId)).toEqual([]);
    await nothingCharged(paymentId);
    expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);

    // asked again, sent again: nothing more happens
    expect(await ask(paymentId)).toEqual({ kind: 'NOT_HELD' });
    expect((await send(operationId)).kind).toBe('RESOLVED');
    expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
  });

  test('a raised hold is freed whole, at the raised amount', async () => {
    const { job, paymentId } = await held();
    const raised = usd(20_000n);
    approveChange(world, job, raised);
    workStart(job, 'NOT_STARTED');
    const raise = followUpOf(await raiseAsk(job, paymentId));
    // while the raise has no answer nothing is released
    expect(await ask(paymentId)).toEqual({ kind: 'REQUEST_UNDECIDED' });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    fake.scripts.adjustAuthorization.script(confirmed(HOLD, raised));
    await app.providerCalls.advance(raise);
    cancelled(job);
    const operationId = await asked(paymentId);
    // the old amount would be another hold than the one Commerce knows: a person looks
    fake.scripts.releaseAuthorization.script(freed(raised));
    expect((await send(operationId)).kind).toBe('APPLIED');
    expect(
      await rows(
        'SELECT amount_minor::text AS amount FROM commerce.provider_call_intents WHERE operation_id = $1',
        [operationId],
      ),
    ).toEqual([{ amount: '20000' }]);
  });

  test('a raise held back because the job ended does not hold back the release', async () => {
    const { job, paymentId } = await held();
    approveChange(world, job, usd(20_000n));
    workStart(job, 'NOT_STARTED');
    const raise = followUpOf(await raiseAsk(job, paymentId));
    cancelled(job);
    await app.providerCalls.advance(raise);
    expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
    const operationId = await asked(paymentId);
    fake.scripts.releaseAuthorization.script(freed(job.price));
    expect((await send(operationId)).kind).toBe('APPLIED');
    expect(await stateOf(paymentId)).toBe('VOIDED');
  });

  describe('just before the send the job is asked for again', () => {
    test.each([
      ['the job goes on', () => undefined],
      [
        'nobody knows why the assignment ended',
        (job: Job) => world.assignmentEnds.set(job.serviceRequestId, 'SOMETHING_NEW'),
      ],
      [
        'the state of the work order is not known',
        (job: Job) => {
          inState(job, 'SOMETHING_NEW');
        },
      ],
      ['the work order is unknown', (job: Job) => world.scopes.delete(job.workOrderId)],
      [
        'it is cancelled, and its assignment ended because the work was completed',
        (job: Job) => {
          cancelled(job);
          world.assignmentEnds.set(job.serviceRequestId, 'WORK_COMPLETED');
        },
      ],
      [
        'it is cancelled, and nobody knows why its assignment ended',
        (job: Job) => {
          cancelled(job);
          world.assignmentEnds.set(job.serviceRequestId, 'SOMETHING_NEW');
        },
      ],
      [
        'it was taken back, and nobody knows when',
        (job: Job) => {
          const parties = world.parties.get(job.serviceRequestId);
          if (parties === undefined) throw new Error('no parties');
          world.parties.set(job.serviceRequestId, {
            ...parties,
            assignmentStanding: 'TAKEN_BACK',
            assignmentEndedAt: null,
          });
        },
      ],
    ] as const)('%s: nothing is sent and a person gets one item', async (_name, become) => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      become(job);
      for (let run = 0; run < 2; run += 1) {
        expect(await send(operationId)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'HOLD_NOT_RELEASED',
          resolved: false,
        });
      }
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
    });

    test('a domain that cannot be read: nothing is sent, nobody is told yet, and the next run frees the hold', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      world.failScope = true;
      expect(await send(operationId)).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
      expect(await itemsOf(paymentId)).toEqual([]);
      world.failScope = false;
      fake.scripts.releaseAuthorization.script(freed(job.price));
      expect((await send(operationId)).kind).toBe('APPLIED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
    });

    test('the work is completed while the two reads run: nothing is sent', async () => {
      const { job, paymentId } = await held();
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      const operationId = await asked(paymentId);
      world.afterScopeRead = () => {
        inState(job, 'COMPLETED');
      };
      expect(await send(operationId)).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });
  });

  describe('only a job on which no work was started frees its hold by itself (founder direction 3)', () => {
    const ends = [
      ['the work order was cancelled', cancelled],
      [
        'staff took the job back',
        (job: Job) => {
          inState(job, 'IN_PROGRESS');
          world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
        },
      ],
    ] as const;
    const notProven = ['STARTED', 'NOT_KNOWN', 'SOMETHING_NEW', ''] as const;
    test.each(ends.flatMap(([name, end]) => notProven.map((value) => [name, value, end] as const)))(
      '%s and the start of the work reads "%s": the hold stays and a person is told once',
      async (_name, value, end) => {
        const { job, paymentId } = await held();
        const operationId = await asked(paymentId);
        end(job);
        workStart(job, value);
        expect(await send(operationId)).toMatchObject({
          kind: 'RECONCILIATION',
          reconciliationKind: 'HOLD_NOT_RELEASED',
          resolved: true,
        });
        expect((await send(operationId)).kind).toBe('RESOLVED');
        expect(await stateOf(paymentId)).toBe('AUTHORIZED');
        expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
        await nothingCharged(paymentId);
      },
    );

    test('the answer has no word about the start at all: the hold stays', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      cancelled(job);
      workStart(job, undefined as never);
      expect(await send(operationId)).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('the work starts while the two reads of a job taken back run: the hold stays', async () => {
      const { job, paymentId } = await held();
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      const operationId = await asked(paymentId);
      world.afterScopeRead = () => {
        workStart(job, 'STARTED');
      };
      expect(await send(operationId)).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });
  });

  describe('a job taken back only moments ago: a start may still be on its way', () => {
    /** Taken back `ago` milliseconds before now. */
    async function takenBack(ago: number) {
      const { job, paymentId } = await held();
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      world.assignmentEndedAt.set(job.serviceRequestId, new Date(world.now.getTime() - ago));
      return { job, paymentId, operationId: await asked(paymentId) };
    }
    const later = async (ms: number, work: () => Promise<unknown>) => {
      const before = world.now;
      try {
        world.now = new Date(before.getTime() + ms);
        await work();
      } finally {
        world.now = before;
      }
    };

    test('nothing is sent and nobody is told; once no request from before can still run, the hold is freed', async () => {
      const { job, paymentId, operationId } = await takenBack(0);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await later(TAKEN_BACK_SETTLES_MS, async () => {
        expect(await send(operationId)).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
      });
      expect(await itemsOf(paymentId)).toEqual([]);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      await later(TAKEN_BACK_SETTLES_MS + 1, async () => {
        expect((await send(operationId)).kind).toBe('APPLIED');
      });
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('a start that is saved right after both questions were answered: the hold stays', async () => {
      const { job, paymentId, operationId } = await takenBack(1);
      // both questions read "not started"; the technician's request saves the start after them
      const early = appOn(
        racedDatabase(db(), /INSERT INTO platform\.payment_provider_calls/i, () => {
          workStart(job, 'STARTED');
          return Promise.resolve();
        }),
      );
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await send(operationId, early);
      workStart(job, 'STARTED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      await later(TAKEN_BACK_SETTLES_MS + 1, async () => {
        expect(await send(operationId)).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('a start already saved is seen at once', async () => {
      const { job, paymentId, operationId } = await takenBack(1);
      workStart(job, 'STARTED');
      expect(await send(operationId)).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });

    test('a cancelled work order needs no wait: a start is refused under its lock', async () => {
      const { job, paymentId, operationId } = await takenBack(1);
      cancelled(job);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      expect((await send(operationId)).kind).toBe('APPLIED');
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });
  });

  describe('a payment that waits for its charge keeps the alert of its hold until the case is decided', () => {
    const lapsed = async (paymentId: string, work: () => Promise<unknown>) => {
      const [hold] = await rows<{ at: Date }>(
        'SELECT authorized_at AS at FROM commerce.payment_authorizations WHERE payment_id = $1',
        [paymentId],
      );
      const before = world.now;
      try {
        world.now = new Date((hold?.at.getTime() ?? 0) + HOLD_VALIDITY_MS);
        await work();
      } finally {
        world.now = before;
      }
    };
    /** The alert of the regular check: it names no request. */
    const toldByCheck = (paymentId: string) =>
      inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.reconciliation_items
             (id, payment_id, kind, difference_minor, currency, detected_at)
           VALUES ($1, $2, 'HOLD_NOT_RELEASED', 0, 'USD', $3)`,
          [randomUUID(), paymentId, world.now],
        ),
      );

    test('the alert of the charge was closed while a release was asked for, and the ask was taken back', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      cancelled(job);
      await app.providerCalls.advance(charge);
      const operationId = await asked(paymentId);
      await closeItem(paymentId, 'WORK_ORDER_NOT_CHARGEABLE');
      workStart(job, 'STARTED');
      expect(await send(operationId)).toMatchObject({
        reconciliationKind: 'HOLD_NOT_RELEASED',
        resolved: true,
      });
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      const refused = await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'));
      expect(refused.details).toEqual({ reason: 'REQUEST_STUCK' });

      // also once the hold ran out: nobody decided what is owed for the work
      await lapsed(paymentId, async () => {
        const later = await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'));
        expect(later.details).toEqual({ reason: 'REQUEST_STUCK' });
      });
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      await nothingCharged(paymentId);
    });

    test('a charge still on its way when a started job is cancelled', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      workStart(job, 'STARTED');
      cancelled(job);
      await toldByCheck(paymentId);
      const stuck = { reason: 'REQUEST_STUCK' };
      expect((await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'))).details).toEqual(
        stuck,
      );
      // also once the hold ran out: the charge may still be sent
      await lapsed(paymentId, async () => {
        expect((await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'))).details).toEqual(
          stuck,
        );
      });
      // the charge is held back and has an alert of its own; after the hold ran out, closing that one ends
      // the payment, and the alert about the work still stays
      await app.providerCalls.advance(charge);
      await lapsed(paymentId, () => closeItem(paymentId, 'WORK_ORDER_NOT_CHARGEABLE'));
      expect(await stateOf(paymentId)).toBe('AUTH_FAILED');
      expect((await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'))).details).toEqual(
        stuck,
      );
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
    });
  });

  describe('the work was completed after the ask and nothing was sent: the ask is taken back', () => {
    const completedFirst = (job: Job) => {
      inState(job, 'COMPLETED');
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
    };
    const closeOnlyItem = (paymentId: string) => closeItem(paymentId, 'HOLD_NOT_RELEASED');

    test('the hold is back, a person is told once, and the finished work is charged as usual', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      completedFirst(job);
      expect(await send(operationId)).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'HOLD_NOT_RELEASED',
        resolved: true,
      });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await view(paymentId)).toMatchObject({ state: 'AUTHORIZED', hold_release: null });
      const audited = (
        await readAuditEvents(db(), {
          actorId: COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'],
        })
      ).filter(
        (row) => row.resource_id === paymentId && row.action === 'payment.hold-release.withdraw',
      );
      expect(audited).toMatchObject([
        {
          actor_type: 'system',
          before_summary: { state: 'VOID_PENDING' },
          after_summary: { state: 'AUTHORIZED', operation_id: operationId },
        },
      ]);
      expect((await send(operationId)).kind).toBe('RESOLVED');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      // nothing else shows the money that stays on the card, so the item stays until the payment moves
      const refused = await appRejection(closeOnlyItem(paymentId));
      expect(refused.details).toEqual({ reason: 'REQUEST_STUCK' });
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);

      fake.scripts.capture.script(confirmed('ch_1', job.price));
      await app.providerCalls.advance(followUpOf(await captureAsk(paymentId)));
      expect(await stateOf(paymentId)).toBe('CAPTURED');
      await closeOnlyItem(paymentId);
      expect(await itemsOf(paymentId)).toEqual([]);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(events()).not.toContain('payment_authorization_voided');
    });

    test('also once the hold is older than the provider keeps one the item stays: that decides nothing about the work', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      completedFirst(job);
      await send(operationId);
      const [hold] = await rows<{ at: Date }>(
        'SELECT authorized_at AS at FROM commerce.payment_authorizations WHERE payment_id = $1',
        [paymentId],
      );
      const before = world.now;
      try {
        for (const age of [HOLD_VALIDITY_MS - 1, HOLD_VALIDITY_MS, 10 * HOLD_VALIDITY_MS]) {
          world.now = new Date((hold?.at.getTime() ?? 0) + age);
          const refused = await appRejection(closeOnlyItem(paymentId));
          expect(refused.details).toEqual({ reason: 'REQUEST_STUCK' });
        }
      } finally {
        world.now = before;
      }
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });

    test('another open item does not let it go while the payment stands at its hold', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      completedFirst(job);
      await send(operationId);
      await inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.reconciliation_items
             (id, payment_id, kind, difference_minor, currency, detected_at)
           VALUES ($1, $2, 'SWEEP_ADVANCE_FAILED', 0, 'USD', now())`,
          [randomUUID(), paymentId],
        ),
      );
      const refused = await appRejection(closeOnlyItem(paymentId));
      expect(refused.details).toEqual({ reason: 'REQUEST_STUCK' });
    });

    test("an item opened before is kept, and a person's READ takes the ask back too", async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      expect(await send(operationId)).toMatchObject({ resolved: false });
      completedFirst(job);
      await app.providerCalls.advance(followUpOf(await reconcile(paymentId, operationId, 'READ')));
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
    });

    test('a charge the provider had refused to take can be tried again', async () => {
      const { job, paymentId } = await held();
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(followUpOf(await captureAsk(paymentId)));
      const operationId = await asked(paymentId);
      completedFirst(job);
      await send(operationId);
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      expect((await appRejection(closeOnlyItem(paymentId))).details).toEqual({
        reason: 'REQUEST_STUCK',
      });
      const { version } = await view(paymentId);
      const again = await inTx((tx) =>
        app.commands.retryDeclinedCapture(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      );
      fake.scripts.capture.script(confirmed('ch_2', job.price));
      await app.providerCalls.advance(followUpOf(again));
      expect(await stateOf(paymentId)).toBe('CAPTURED');
      await closeOnlyItem(paymentId);
    });

    test.each([
      ['has no clear answer', PROVIDER_OUTCOME_UNKNOWN],
      ['was refused', PROVIDER_REJECTED],
    ] as const)('never by itself once the provider has a release that %s', async (_n, failure) => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      cancelled(job);
      fake.scripts.releaseAuthorization.script(scriptedFailure(failure, 'releaseAuthorization'));
      await send(operationId);
      completedFirst(job);
      await send(operationId);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      expect((await appRejection(captureAsk(paymentId))).code).toBe(
        'COMMERCE_INVALID_STATE_TRANSITION',
      );
    });

    test('also when it did not reach the provider: nothing was freed, and nothing will be (FIX-COM-005 box 4)', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      cancelled(job);
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
      );
      await send(operationId);
      completedFirst(job);
      await send(operationId);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect((await send(operationId)).kind).toBe('RESOLVED');
      await captureAsk(paymentId);
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    });

    test('never when the provider reported on it, whatever the record of the call says', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      completedFirst(job);
      await send(operationId);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
    });

    test('another worker sends it at that very moment: the ask stays', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      completedFirst(job);
      let raced = false;
      // the first worker found the work completed; before it takes the ask back, the second one,
      // which still read the job as ended, claims the call and gets no clear answer
      const other = outside(async () => {
        cancelled(job);
        world.assignmentEnds.delete(job.serviceRequestId);
        fake.scripts.releaseAuthorization.script(
          scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
        );
        await send(operationId);
      });
      const slow = appOn(
        racedDatabase(
          db(),
          /SELECT[^;]*commerce\.provider_call_intents[^;]*FOR UPDATE/is,
          async () => {
            if (raced) return;
            raced = true;
            await other();
          },
        ),
      );
      expect(await send(operationId, slow)).toEqual({ kind: 'WAITING', reason: 'IN_PROGRESS' });
      expect(raced).toBe(true);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
    });

    test('taken back while another worker is about to claim it: nothing is sent', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      let raced = false;
      const slow = appOn(
        racedDatabase(
          db(),
          /SELECT[^;]*commerce\.provider_call_intents[^;]*FOR UPDATE/is,
          async () => {
            if (raced) return;
            raced = true;
            completedFirst(job);
            await send(operationId);
          },
        ),
      );
      await send(operationId, slow);
      expect(raced).toBe(true);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });

    test('a job that ends once more is not asked for again: one release for each payment', async () => {
      const { job, paymentId } = await held();
      const operationId = await asked(paymentId);
      completedFirst(job);
      await send(operationId);
      expect(await ask(paymentId)).toEqual({ kind: 'ASKED_BEFORE' });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });
  });

  describe('a charge and a release end in exactly one of the two', () => {
    test('the charge first: no release is asked for', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      expect(await ask(paymentId)).toEqual({ kind: 'CHARGE_NOT_RULED_OUT' });
      fake.scripts.capture.script(confirmed('ch_1', job.price));
      await app.providerCalls.advance(charge);
      expect(await stateOf(paymentId)).toBe('CAPTURED');
      expect(await ask(paymentId)).toEqual({ kind: 'NOT_HELD' });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test.each([0, 1, 2, 3])(
      'at the same moment, round %i: one wins, the other is refused',
      async () => {
        const { paymentId } = await held();
        const [charge, release] = await Promise.allSettled([captureAsk(paymentId), ask(paymentId)]);
        const asks = await rows<{ command: string }>(
          `SELECT command FROM commerce.provider_call_intents
          WHERE payment_id = $1 AND command IN ('CapturePayment', 'ReleaseAuthorization')`,
          [paymentId],
        );
        expect(asks).toHaveLength(1);
        if (charge.status === 'fulfilled') {
          expect(release).toMatchObject({ value: { kind: 'CHARGE_NOT_RULED_OUT' } });
          expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
        } else {
          expect(release).toMatchObject({ value: { kind: 'ASKED' } });
          expect(await stateOf(paymentId)).toBe('VOID_PENDING');
        }
      },
    );

    test('two at the same moment ask for one release', async () => {
      const { paymentId } = await held();
      const kinds = (await Promise.all([ask(paymentId), ask(paymentId)])).map((r) => r.kind);
      expect(kinds.sort()).toEqual(['ASKED', 'NOT_HELD']);
    });

    test('a charge that was held back because the job ended: its hold is freed', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      cancelled(job);
      await app.providerCalls.advance(charge);
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      expect((await send(operationId)).kind).toBe('APPLIED');
      expect(await stateOf(paymentId)).toBe('VOIDED');
      await nothingCharged(paymentId);
    });

    test.each([
      ['has no clear answer', () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture')],
      ['was declined', () => declined('ch_no')],
    ] as const)('a charge that %s: no release', async (_name, answer) => {
      const { paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      fake.scripts.capture.script(answer());
      await app.providerCalls.advance(charge);
      expect(await ask(paymentId)).toEqual({ kind: 'CHARGE_NOT_RULED_OUT' });
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    });

    test('a charge the provider refused to take at its only attempt: its hold is freed', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(charge);
      cancelled(job);
      expect((await ask(paymentId)).kind).toBe('ASKED');
    });

    test.each([
      ['before the ask', 'ASK'],
      ['between the ask and the send', 'SEND'],
      ['in the moment before the claim', 'CLAIM'],
    ] as const)(
      'a report that such a charge took money after all, %s: nothing is freed',
      async (_n, when) => {
        const { job, paymentId } = await held();
        const charge = followUpOf(await captureAsk(paymentId));
        cancelled(job);
        await app.providerCalls.advance(charge);
        const charged = () => report('CAPTURE', charge.operationId, job.price);
        if (when === 'ASK') {
          await charged();
          expect(await ask(paymentId)).toEqual({ kind: 'CHARGE_NOT_RULED_OUT' });
          return;
        }
        const operationId = await asked(paymentId);
        let sender = app;
        if (when === 'SEND') await charged();
        else {
          let reported = false;
          sender = appOn(
            racedDatabase(db(), /INSERT INTO platform\.payment_provider_calls/i, async () => {
              if (reported) return;
              reported = true;
              await charged();
            }),
          );
        }
        expect(await send(operationId, sender)).toMatchObject({
          reconciliationKind: 'HOLD_NOT_RELEASED',
        });
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
        expect(await itemsOf(paymentId)).toContain('HOLD_NOT_RELEASED');
        // nothing was sent and the hold may be charged, so staff settle the charge where they always do
        expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      },
    );

    test('a report still being saved when the release is about to be sent: nothing is freed', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      cancelled(job);
      await app.providerCalls.advance(charge);
      const operationId = await asked(paymentId);
      const verified = await verifiedPaymentWebhook(
        `evt_${randomUUID()}`,
        paymentWebhookData({
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: 'ch_late',
          amount: job.price,
          operationId: charge.operationId,
          occurredAt: AT,
        }),
      );
      const sending = outside(() => send(operationId));
      await inTx(async (tx) => {
        await app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        );
        // the report holds the payment and is not saved yet: the claim has to wait for it
        void sending();
        await new Promise((resolve) => setTimeout(resolve, 700));
      });
      expect(await sending()).toMatchObject({ reconciliationKind: 'HOLD_NOT_RELEASED' });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('a charge sent twice and refused the second time: the first may have taken money, so no release', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await app.providerCalls.advance(charge);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(
        followUpOf(await reconcile(paymentId, charge.operationId, 'SEND_AGAIN')),
      );
      expect(fake.scripts.capture.callCount).toBe(2);
      cancelled(job);
      expect(await ask(paymentId)).toEqual({ kind: 'CHARGE_NOT_RULED_OUT' });
    });
  });

  describe('what the provider answers', () => {
    async function sent(answer: unknown) {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(answer as never);
      return { job, paymentId, operationId, outcome: await send(operationId) };
    }

    test('two workers at once send it once', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await Promise.all([send(operationId), send(operationId)]);
      await send(operationId);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('the hold had lapsed already: freed, and the record says how it ended', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(freed(job.price, true));
      await send(operationId);
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await itemsOf(paymentId)).toEqual([]);
      const audited = await readAuditEvents(db(), {
        actorId: COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'],
      });
      expect(
        audited
          .filter((row) => row.resource_id === paymentId)
          .map((row) => row.after_summary)
          .filter((after) => (after as { operation_id: string }).operation_id === operationId),
      ).toEqual([expect.objectContaining({ hold_already_ended: true })]);
    });

    test('another amount than the hold: not freed in the books, a person looks', async () => {
      const { paymentId, outcome } = await sent(freed(usd(1n)));
      expect(outcome.kind).toBe('RECONCILIATION');
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      expect(await itemsOf(paymentId)).toHaveLength(1);
    });

    test('a lost answer is never sent again: a person reads the hold, confirms, and it is freed', async () => {
      const { job, paymentId, operationId } = await sent(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
      );
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      await send(operationId);
      // Stripe finds a release only by the hold it ended
      expect(
        await inTx((tx) =>
          statusReadScopeOf(runtimeFor(db(), world, fake.providers), tx, operationId),
        ),
      ).toEqual({
        paymentReference: HOLD,
        accountReference: `acct_${job.payeeOrganizationId.slice(0, 12)}`,
      });
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'AUTHORIZATION_RELEASE',
          status: 'SUCCEEDED',
          providerReference: HOLD,
          amount: job.price,
          occurredAt: AT,
        }),
      );
      expect(
        await app.providerCalls.advance(
          followUpOf(await reconcile(paymentId, operationId, 'READ')),
          { resolverUserId: STAFF },
        ),
      ).toMatchObject({ reconciliationKind: 'CONFIRMATION_REQUIRED', resolved: false });
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      await reconcile(paymentId, operationId, 'CONFIRM');
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await itemsOf(paymentId)).toEqual([]);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
    });

    test('the report arrives before the answer: one release, applied once', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      let reported = false;
      const early = appOn(
        racedDatabase(db(), /UPDATE platform\.payment_provider_calls/i, async () => {
          if (reported) return;
          reported = true;
          await report('AUTHORIZATION_RELEASE', operationId, job.price);
        }),
      );
      await send(operationId, early);
      expect(reported).toBe(true);
      expect(await stateOf(paymentId)).toBe('VOIDED');
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect(await itemsOf(paymentId)).toEqual([]);
    });

    test('reported freed, then answered as charged, and the process stops: the sweep tells a person once', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(declined(HOLD));
      const failing = failingDatabase(db(), 'STOP');
      let reported = false;
      const early = appOn(
        racedDatabase(failing.database, /UPDATE platform\.payment_provider_calls/i, async () => {
          if (reported) return;
          reported = true;
          await report('AUTHORIZATION_RELEASE', operationId, job.price);
        }),
      );
      failing.arm();
      await expect(send(operationId, early)).rejects.toThrow();
      expect(await itemsOf(paymentId)).toEqual([]);
      await app.jobs.reconcilePayments({ now: sweepLater() });
      await app.jobs.reconcilePayments({ now: sweepLater() });
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    });

    test('the provider was not reached: a person has it sent again, under the same operation', async () => {
      const { job, paymentId, operationId } = await sent(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
      );
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await app.providerCalls.advance(
        followUpOf(await reconcile(paymentId, operationId, 'SEND_AGAIN')),
        {
          resolverUserId: STAFF,
        },
      );
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await itemsOf(paymentId)).toEqual([]);
    });

    test('not reached, and the process stops: the sweep tells a person and leaves the request open, so it can be sent again', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
      );
      const failing = failingDatabase(db(), 'STOP');
      failing.arm();
      await expect(send(operationId, appOn(failing.database))).rejects.toThrow();
      expect(await itemsOf(paymentId)).toEqual([]);
      await app.jobs.reconcilePayments({ now: sweepLater() });
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      expect(
        await rows(
          'SELECT resolution FROM commerce.provider_call_intents WHERE operation_id = $1',
          [operationId],
        ),
      ).toEqual([{ resolution: null }]);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await app.providerCalls.advance(
        followUpOf(await reconcile(paymentId, operationId, 'SEND_AGAIN')),
        {
          resolverUserId: STAFF,
        },
      );
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await itemsOf(paymentId)).toEqual([]);
    });

    test.each([
      ['refused the request', () => scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization')],
      ['says that the hold was charged', () => declined(HOLD)],
    ] as const)(
      'the provider %s: it stays with a person, whose item cannot be closed away',
      async (_n, answer) => {
        const { paymentId } = await sent(answer());
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
        const [item] = await rows<{ id: string }>(
          'SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1',
          [paymentId],
        );
        expect(
          await appRejection(
            inTx((tx) =>
              app.commands.resolveReconciliationItem(tx, {
                actor: person(STAFF),
                paymentId,
                reconciliationItemId: item?.id ?? '',
                reason: 'closing it',
                expectedVersion: 1,
              }),
            ),
          ),
        ).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          details: { reason: 'REQUEST_STUCK' },
        });
        expect(await ask(paymentId)).toEqual({ kind: 'NOT_HELD' });
      },
    );

    test('refused, and then reported gone: the hold is freed in the books and the item can be closed', async () => {
      const { job, paymentId, operationId } = await sent(
        scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      expect(await stateOf(paymentId)).toBe('VOIDED');
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      const [item] = await rows<{ id: string }>(
        'SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1',
        [paymentId],
      );
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item?.id ?? '',
          reason: 'the provider shows it gone',
          expectedVersion: 1,
        }),
      );
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      expect(await itemsOf(paymentId)).toEqual([]);
      await nothingCharged(paymentId);
    });

    test('the provider was not reached, and two days later a person has it sent again: there is no time limit', async () => {
      const { job, paymentId, operationId } = await sent(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
      );
      await inTx((tx) => ageTestPaymentCall(tx, operationId, 48 * 3_600));
      fake.scripts.releaseAuthorization.script(freed(job.price, true));
      await app.providerCalls.advance(
        followUpOf(await reconcile(paymentId, operationId, 'SEND_AGAIN')),
      );
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(2);
      await nothingCharged(paymentId);
    });

    test.each([
      ['another amount than the hold', PROVIDER_REJECTED, usd(1n)],
      ['the hold, after the provider said it was charged', 'DECLINED', undefined],
    ] as const)('reported gone for %s: it stays with a person', async (_n, answer, amount) => {
      const { job, paymentId, operationId } = await sent(
        answer === 'DECLINED' ? declined(HOLD) : scriptedFailure(answer, 'releaseAuthorization'),
      );
      await report('AUTHORIZATION_RELEASE', operationId, amount ?? job.price);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      expect((await itemsOf(paymentId)).length).toBeGreaterThan(0);
    });

    describe('refused, and nobody reports anything: a person reads the hold and confirms that it is gone', () => {
      const holdReads = (status: 'SUCCEEDED' | 'DECLINED', job: Job, reference = HOLD) =>
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status,
          providerReference: reference,
          amount: status === 'SUCCEEDED' ? job.price : null,
          occurredAt: AT,
        });
      const look = async (paymentId: string, operationId: string) =>
        app.providerCalls.advance(followUpOf(await reconcile(paymentId, operationId, 'READ')), {
          resolverUserId: STAFF,
        });
      const readOf = async (paymentId: string) =>
        (await view(paymentId)).hold_release_request?.provider_read ?? null;
      const confirmRead = async (
        paymentId: string,
        operationId: string,
        readId?: string,
        by = STAFF,
      ) => {
        const { version } = await view(paymentId);
        const providerReadId = readId ?? (await readOf(paymentId))?.id;
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(by),
            paymentId,
            operationId,
            action: 'CONFIRM',
            providerReadId,
            reason: 'cancelled at the provider',
            expectedVersion: version,
          }),
        );
      };
      const refusedToFree = () => sent(scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'));

      test('the read alone moves nothing; the confirmation frees the hold in the books, once, and closes the item', async () => {
        const { job, paymentId, operationId } = await refusedToFree();
        fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
        await look(paymentId, operationId);
        expect(fake.sentInputs('getPaymentStatus')).toEqual([
          { providerReference: HOLD, subject: 'CAPTURE' },
        ]);
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
        expect(await readOf(paymentId)).toMatchObject({ found: 'DECLINED' });
        expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);

        expect((await confirmRead(paymentId, operationId)).data.result).toBe('APPLIED');
        expect(await stateOf(paymentId)).toBe('VOIDED');
        expect(await itemsOf(paymentId)).toEqual([]);
        expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
        expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
        await nothingCharged(paymentId);
        // a colleague a moment later, and the provider's own report after that
        const again = await appRejection(confirmRead(paymentId, operationId));
        expect(again.details).toEqual({ reason: 'RESOLVED' });
        await report('AUTHORIZATION_RELEASE', operationId, job.price);
        expect(await stateOf(paymentId)).toBe('VOIDED');
        expect(events().filter((e) => e === 'payment_authorization_voided')).toHaveLength(1);
      });

      test.each([
        [
          'the hold as charged for another amount',
          (job: Job) => holdReads('SUCCEEDED', { ...job, price: usd(1n) }),
          'SECOND_PERSON_NEEDED',
        ],
        [
          'another hold as gone',
          (job: Job) => holdReads('DECLINED', job, 'pi_other'),
          'NOTHING_TO_CONFIRM',
        ],
        ['nothing', () => succeed({ found: false as const }), 'NOTHING_TO_CONFIRM'],
        [
          'no answer',
          () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus') as never,
          'NOTHING_TO_CONFIRM',
        ],
      ] as const)(
        'a newer read that shows %s takes the earlier "gone" away, and the item stays',
        async (_name, shows, why) => {
          const { job, paymentId, operationId } = await refusedToFree();
          fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
          await look(paymentId, operationId);
          const older = (await readOf(paymentId))?.id;
          fake.scripts.getPaymentStatus.script(shows(job));
          await look(paymentId, operationId);
          expect(await readOf(paymentId)).toMatchObject({ found: 'NOTHING' });
          for (const [readId, reason] of [
            [older, 'READ_REPLACED'],
            [undefined, why],
          ] as const) {
            const refused = await appRejection(confirmRead(paymentId, operationId, readId));
            expect(refused.details).toEqual({ reason });
          }
          expect(await stateOf(paymentId)).toBe('VOID_PENDING');
          expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
        },
      );

      test('never by one person when the provider answered the release with "it was charged"', async () => {
        const { job, paymentId, operationId } = await sent(declined(HOLD));
        fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
        await look(paymentId, operationId);
        const refused = await appRejection(confirmRead(paymentId, operationId));
        expect(refused.details).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      });

      test('never by one person when a report said about the release that the hold was charged', async () => {
        const { job, paymentId, operationId } = await refusedToFree();
        await report('AUTHORIZATION_RELEASE', operationId, job.price, app, 'DECLINED');
        fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
        await look(paymentId, operationId);
        const refused = await appRejection(confirmRead(paymentId, operationId));
        expect(refused.details).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      });

      test('never by one person once a charge of the hold was reported, also after the read', async () => {
        const { job, paymentId } = await held();
        const charge = followUpOf(await captureAsk(paymentId));
        cancelled(job);
        await app.providerCalls.advance(charge);
        const operationId = await asked(paymentId);
        fake.scripts.releaseAuthorization.script(
          scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
        );
        await send(operationId);
        fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
        await look(paymentId, operationId);
        await report('CAPTURE', charge.operationId, job.price);
        const refused = await appRejection(confirmRead(paymentId, operationId));
        expect(refused.details).toEqual({ reason: 'CHARGE_REPORTED' });
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
        expect((await itemsOf(paymentId)).length).toBeGreaterThan(0);
        // FIX-COM-005 box 4: a newer read that still shows it gone says nothing about the other object that was
        // reported as charged, so no second person settles that either (a report of this hold: kept-holds)
        fake.scripts.getPaymentStatus.script(holdReads('DECLINED', job));
        await look(paymentId, operationId);
        for (const second of [undefined, randomUUID()]) {
          const still = await appRejection(confirmRead(paymentId, operationId, undefined, second));
          expect(still.details).toEqual({ reason: 'REPORT_DISAGREES' });
        }
        expect(await stateOf(paymentId)).toBe('VOID_PENDING');
        expect((await itemsOf(paymentId)).length).toBeGreaterThan(0);
      });

      test('a release that is done or still open is not read this way', async () => {
        const done = await held();
        cancelled(done.job);
        const freedId = await asked(done.paymentId);
        fake.scripts.releaseAuthorization.script(freed(done.job.price));
        await send(freedId);
        const refused = await appRejection(reconcile(done.paymentId, freedId, 'READ'));
        expect(refused.details).toEqual({ reason: 'RESOLVED' });
      });
    });

    test('reported gone while a report of a charge is there too: it stays with a person', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      cancelled(job);
      await app.providerCalls.advance(charge);
      const operationId = await asked(paymentId);
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await send(operationId);
      await report('CAPTURE', charge.operationId, job.price);
      await report('AUTHORIZATION_RELEASE', operationId, job.price);
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
    });
  });

  test('once freed: no charge, raise, new hold or new payment; a late report of a charge reaches a person', async () => {
    const { job, paymentId } = await held();
    const charge = followUpOf(await captureAsk(paymentId));
    cancelled(job);
    await app.providerCalls.advance(charge);
    const operationId = await asked(paymentId);
    fake.scripts.releaseAuthorization.script(freed(job.price));
    await send(operationId);
    // even if the work order looked alive again
    inState(job, 'IN_PROGRESS');
    const { version } = await view(paymentId);
    expect((await appRejection(captureAsk(paymentId))).code).toBe(
      'COMMERCE_INVALID_STATE_TRANSITION',
    );
    expect((await appRejection(raiseAsk(job, paymentId))).code).toBe(
      'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
    );
    await expect(
      inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId,
          expectedVersion: version,
          paymentMethodReference: 'pm_again',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId }),
    ).rejects.toThrow();
    await expect(
      inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      ),
    ).rejects.toThrow();
    await report('CAPTURE', charge.operationId, job.price);
    expect(await stateOf(paymentId)).toBe('VOIDED');
    expect(await itemsOf(paymentId)).not.toEqual([]);
  });

  describe('what starts it', () => {
    // the check reads every payment that holds money, so each test starts with none; the guards that
    // refuse such a change are off for this transaction only
    beforeEach(() =>
      inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          "UPDATE commerce.payments SET state = 'AUTH_FAILED' WHERE state IN ('AUTHORIZED', 'CAPTURE_PENDING', 'VOID_PENDING')",
        );
        await tx.query(
          "UPDATE commerce.provider_call_intents SET resolution = 'RECONCILIATION', resolved_at = asked_at WHERE resolution IS NULL",
        );
      }),
    );
    const check = (
      run: Parameters<CommerceApplication['jobs']['releaseHolds']>[0] = {},
      by = app,
    ) => by.jobs.releaseHolds({ now: world.now, ...run });
    const minutes = (n: number) => new Date(world.now.getTime() + n * 60_000);
    const news = (job: Job, by = app) => {
      const consumer = by.consumers.find((c) => c.name === 'commerce.work-order-cancelled');
      if (consumer === undefined) throw new Error('no consumer');
      return inTx((tx) =>
        consumer.handle(tx, {
          event_id: randomUUID(),
          event_type: consumer.eventType,
          event_version: 1,
          occurred_at: AT.toISOString(),
          payload: {
            work_order_id: job.workOrderId,
            service_request_id: job.serviceRequestId,
            state: 'CANCELLED',
            cause: 'SUPERSEDED',
            cancelled_at: AT.toISOString(),
          },
        }),
      );
    };
    /** The item stays until the case is decided, also once the hold is older than the provider keeps one. */
    const staysWhenLapsed = async (...paymentIds: readonly string[]) => {
      const closing = async (paymentId: string) => {
        const [item] = await rows<{ id: string }>(
          'SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1',
          [paymentId],
        );
        return inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item?.id ?? '',
            reason: 'the company was paid another way',
            expectedVersion: 1,
          }),
        );
      };
      for (const age of [0, HOLD_VALIDITY_MS]) {
        world.now = new Date(world.now.getTime() + age);
        for (const paymentId of paymentIds) {
          const refused = await appRejection(closing(paymentId));
          expect(refused.details).toEqual({ reason: 'REQUEST_STUCK' });
        }
      }
    };
    const releases = (paymentId: string) =>
      rows(
        `SELECT 1 FROM commerce.provider_call_intents
          WHERE payment_id = $1 AND command = 'ReleaseAuthorization'`,
        [paymentId],
      );

    test.each([
      [
        'cancelled',
        (job: Job) => {
          cancelled(job);
        },
      ],
      [
        'taken back by staff',
        (job: Job) => {
          world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
        },
      ],
      [
        'cancelled by the homeowner',
        (job: Job) => {
          world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
        },
      ],
    ] as const)(
      'the regular check alone frees the hold of a job that was %s, once',
      async (_n, end) => {
        const { job, paymentId } = await held();
        const other = await held();
        await check();
        expect([await stateOf(paymentId), await stateOf(other.paymentId)]).toEqual([
          'AUTHORIZED',
          'AUTHORIZED',
        ]);
        end(job);
        fake.scripts.releaseAuthorization.script(freed(job.price));
        await check();
        await check();
        expect([await stateOf(paymentId), await stateOf(other.paymentId)]).toEqual([
          'VOIDED',
          'AUTHORIZED',
        ]);
        expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
        expect(await itemsOf(paymentId)).toEqual([]);
        await nothingCharged(paymentId);
        const audited = await readAuditEvents(db(), {
          actorId: COMMERCE_SYSTEM_ACTORS['commerce.release-hold'],
        });
        expect(
          audited.filter(
            (row) => row.resource_id === paymentId && row.action === 'payment.hold-release.ask',
          ),
        ).toHaveLength(1);
      },
    );

    test('the news of the cancellation asks at once and sends nothing; the next check sends it; the same news again changes nothing', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      expect(await news(job)).toBe('applied');
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(await news(job)).toBe('skipped');
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await news(job)).toBe('skipped');
      expect(await releases(paymentId)).toHaveLength(1);
    });

    test.each(['STARTED', 'NOT_KNOWN'])(
      'cancelled after the start of the work reads %s: with the news or without it the hold stays, and a person is told once and keeps the alert',
      async (value) => {
        const withNews = await held();
        const found = await held();
        for (const { job } of [withNews, found]) {
          workStart(job, value);
          cancelled(job);
        }
        expect(await news(withNews.job)).toBe('applied');
        await check();
        await check();
        for (const { paymentId } of [withNews, found]) {
          expect(await stateOf(paymentId)).toBe('AUTHORIZED');
          expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
        }
        await staysWhenLapsed(withNews.paymentId, found.paymentId);
        await news(withNews.job);
        await check({ now: minutes(60) });
        for (const { paymentId } of [withNews, found]) {
          expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
          expect(await stateOf(paymentId)).toBe('AUTHORIZED');
          await nothingCharged(paymentId);
        }
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      },
    );

    test('the news and two workers at the same moment free the hold once', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await Promise.all([news(job), check(), check({}, appOn(db()))]);
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
      expect(await releases(paymentId)).toHaveLength(1);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect(await itemsOf(paymentId)).toEqual([]);
    });

    test('a news item that is not about a cancelled work order is refused before any write', async () => {
      const consumer = app.consumers.find((c) => c.name === 'commerce.work-order-cancelled');
      const { job, paymentId } = await held();
      const payload = { work_order_id: job.workOrderId, state: 'IN_PROGRESS' };
      await expect(
        inTx(async (tx) =>
          consumer?.handle(tx, {
            event_id: randomUUID(),
            event_type: consumer.eventType,
            event_version: 1,
            occurred_at: AT.toISOString(),
            payload,
          }),
        ),
      ).rejects.toThrow(/state is not CANCELLED/);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });

    test('a cancelled job with no payment is left alone, and nothing is freed of a charged one: a person is told (G-COM-002-27)', async () => {
      const none = seedJob(world);
      cancelled(none);
      expect(await news(none)).toBe('skipped');
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      fake.scripts.capture.script(confirmed('ch_1', job.price));
      await app.providerCalls.advance(charge);
      cancelled(job);
      expect(await news(job)).toBe('skipped');
      await check();
      expect(await stateOf(paymentId)).toBe('CAPTURED');
      expect(await itemsOf(paymentId)).toEqual(['CHARGED_JOB_ENDED']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('a hold that lands after the news is freed by the next check', async () => {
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
      const ask = await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test',
        }),
      );
      // the job is cancelled while the provider is asked
      let told = false;
      const slow = appOn(
        racedDatabase(db(), /UPDATE platform\.payment_provider_calls/i, async () => {
          if (told) return;
          told = true;
          cancelled(job);
          expect(await news(job)).toBe('skipped');
        }),
      );
      fake.scripts.authorize.script(confirmed(HOLD, job.price));
      await slow.providerCalls.advance(followUpOf(ask));
      expect(told).toBe(true);
      expect(await stateOf(payment.id)).toBe('AUTHORIZED');
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(payment.id)).toBe('VOIDED');
    });

    test('a charge held back because the job ended: the check finds that payment too', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      cancelled(job);
      await app.providerCalls.advance(charge);
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('completed, then cancelled, and the news comes late: the hold stays and a person is told once and keeps the alert', async () => {
      const { job, paymentId } = await held();
      inState(job, 'COMPLETED');
      world.assignmentEnds.set(job.serviceRequestId, 'REQUEST_CANCELLED');
      await check();
      await check();
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      await staysWhenLapsed(paymentId);
      await check();
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('a declined charge on a job that then ended: its open item already shows the payment, so none is added and nothing is freed', async () => {
      const { job, paymentId } = await held();
      const charge = followUpOf(await captureAsk(paymentId));
      fake.scripts.capture.script(declined('ch_no'));
      await app.providerCalls.advance(charge);
      cancelled(job);
      const [payment] = await rows<{ at: Date }>(
        'SELECT state_changed_at AS at FROM commerce.payments WHERE id = $1',
        [paymentId],
      );
      const at = payment?.at.getTime() ?? 0;
      for (const n of [1, 11, 21]) await check({ now: new Date(at + n * 60_000) });
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_DECLINED']);
      // the last item about a waiting charge cannot be closed (G-COM-005-14), so the payment stays shown
      const [item] = await rows<{ id: string }>(
        'SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1',
        [paymentId],
      );
      const closing = inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item?.id ?? '',
          reason: 'the card was declined',
          expectedVersion: 1,
        }),
      );
      expect((await appRejection(closing)).details).toMatchObject({ reason: 'REQUEST_STUCK' });
      expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test('the work is completed between the ask and the send of one check: the finished work can be charged', async () => {
      const { job, paymentId } = await held();
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      const during = appOn(
        racedDatabase(db(), /INSERT INTO commerce\.provider_call_intents/i, () => {
          inState(job, 'COMPLETED');
          return Promise.resolve();
        }),
      );
      await check({}, during);
      await check();
      await check({ now: minutes(60) });
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(await releases(paymentId)).toHaveLength(1);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      fake.scripts.capture.script(confirmed('ch_1', job.price));
      await app.providerCalls.advance(followUpOf(await captureAsk(paymentId)));
      expect(await stateOf(paymentId)).toBe('CAPTURED');
    });

    test('a raise still on its way when the job ends: a person is told ten minutes after that request, not after the hold', async () => {
      const { job, paymentId } = await held();
      const [payment] = await rows<{ at: Date }>(
        'SELECT state_changed_at AS at FROM commerce.payments WHERE id = $1',
        [paymentId],
      );
      const raisedAt = new Date((payment?.at.getTime() ?? 0) + 60 * 60_000);
      world.now = raisedAt;
      const raised = usd(20_000n);
      approveChange(world, job, raised);
      workStart(job, 'NOT_STARTED');
      const raise = followUpOf(await raiseAsk(job, paymentId));
      cancelled(job);
      await news(job);
      await check({ now: new Date(raisedAt.getTime() + 60_000) });
      expect(await itemsOf(paymentId)).toEqual([]);
      await check({ now: new Date(raisedAt.getTime() + 11 * 60_000) });
      expect(await itemsOf(paymentId)).toEqual(['HOLD_NOT_RELEASED']);
      await app.providerCalls.advance(raise);
    });

    test('a worker that cannot call the provider of the payment asks for nothing; one that can does', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const other = createScriptedPaymentProvider({ provider: 'other' });
      for (const providers of [undefined, other.providers]) {
        expect(await news(job, composeFor(db(), world, providers, { outbox }))).toBe('skipped');
      }
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('a release asked for at another provider is left alone too', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      await news(job);
      const other = createScriptedPaymentProvider({ provider: 'other' });
      expect(
        await composeFor(db(), world, other.providers, { outbox }).jobs.releaseHolds(),
      ).toMatchObject({ examined: 0, outcomes: {} });
      expect(await stateOf(paymentId)).toBe('VOID_PENDING');
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('a work order that keeps failing to be read: an open item about the customer record does not stand in for the alert', async () => {
      const { job, paymentId } = await held();
      await inTx((tx) => openCustomerItem(tx, { paymentId, job }, fake.providers.provider));
      cancelled(job);
      world.failScope = true;
      for (const n of [0, 30, 60, 90, 120, 150]) await check({ now: minutes(n) });
      const told = await itemsOf(paymentId);
      expect(told.filter((kind) => kind === 'SWEEP_ADVANCE_FAILED')).toHaveLength(1);
      expect(told).toHaveLength(2);
    });

    test('a work order that cannot be read is taken up later; when it keeps failing a person is told once', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      world.failScope = true;
      // failures close together count once
      for (const n of [0, 5, 10, 30, 60, 90]) await check({ now: minutes(n) });
      expect(await itemsOf(paymentId)).toEqual([]);
      await check({ now: minutes(120) });
      await check({ now: minutes(150) });
      expect(await itemsOf(paymentId)).toEqual(['SWEEP_ADVANCE_FAILED']);
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      // closed while it still fails: told again, after as many failures as the first time, not sooner
      await closeItem(paymentId, 'SWEEP_ADVANCE_FAILED');
      for (const n of [180, 210, 240]) await check({ now: minutes(n) });
      expect(await itemsOf(paymentId)).toEqual([]);
      await check({ now: minutes(270) });
      expect(await itemsOf(paymentId)).toEqual(['SWEEP_ADVANCE_FAILED']);
      for (const n of [300, 330, 360, 390, 420, 450]) await check({ now: minutes(n) });
      expect(await itemsOf(paymentId)).toEqual(['SWEEP_ADVANCE_FAILED']);
      world.failScope = false;
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check({ now: minutes(455) });
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('a job taken back only moments ago: nothing is asked and nobody is told; the next check after the wait frees it', async () => {
      const { job, paymentId } = await held();
      world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
      world.assignmentEndedAt.set(job.serviceRequestId, world.now);
      expect((await check()).outcomes).toMatchObject({ job_just_taken_back: 1 });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
      expect(await itemsOf(paymentId)).toEqual([]);
      expect(await releases(paymentId)).toEqual([]);
      world.assignmentEndedAt.set(
        job.serviceRequestId,
        new Date(world.now.getTime() - TAKEN_BACK_SETTLES_MS - 1),
      );
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test.each([
      ['work was started and nobody completed it', 'STARTED', 'CANCELLED'],
      ['work was completed and the job taken back', 'STARTED', 'COMPLETED'],
    ])(
      '%s, and an alert about the charge is open: the case gets its own, which outlives the end of the payment',
      async (_name, start, state) => {
        const { job, paymentId } = await held();
        const charge = followUpOf(await captureAsk(paymentId));
        cancelled(job);
        await app.providerCalls.advance(charge);
        expect(await itemsOf(paymentId)).toEqual(['WORK_ORDER_NOT_CHARGEABLE']);
        workStart(job, start);
        inState(job, state);
        world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
        for (let run = 0; run < 2; run += 1) await check();
        expect(await itemsOf(paymentId)).toEqual([
          'HOLD_NOT_RELEASED',
          'WORK_ORDER_NOT_CHARGEABLE',
        ]);
        world.now = new Date(world.now.getTime() + HOLD_VALIDITY_MS);
        await closeItem(paymentId, 'WORK_ORDER_NOT_CHARGEABLE');
        expect(await stateOf(paymentId)).toBe('AUTH_FAILED');
        expect((await appRejection(closeItem(paymentId, 'HOLD_NOT_RELEASED'))).details).toEqual({
          reason: 'REQUEST_STUCK',
        });
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      },
    );

    test('a release that could not be sent because a domain was away is sent by a later run, also when a person was told meanwhile', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      await news(job);
      world.failScope = true;
      await check();
      await app.jobs.reconcilePayments({ now: sweepLater() });
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      world.failScope = false;
      fake.scripts.releaseAuthorization.script(freed(job.price));
      await check();
      expect(await stateOf(paymentId)).toBe('VOIDED');
    });

    test('a release the provider did not take is not sent again by the check', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
      );
      await check();
      await check();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      expect(await itemsOf(paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
    });

    test('payments that keep failing never keep a later one from being freed; a run stops when told', async () => {
      const stuck = [await held(), await held()];
      const last = await held();
      for (const { job } of stuck) world.scopes.delete(job.workOrderId);
      cancelled(last.job);
      expect(await check({ shouldStop: () => true })).toMatchObject({
        examined: 0,
        interrupted: true,
      });
      fake.scripts.releaseAuthorization.script(freed(last.job.price));
      for (let run = 0; run < 3; run += 1) await check({ batch: 1 });
      expect(await stateOf(last.paymentId)).toBe('VOIDED');
    });

    test('a payment held at another provider is left alone', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      const other = createScriptedPaymentProvider({ provider: 'other' });
      expect(
        await composeFor(db(), world, other.providers, { outbox }).jobs.releaseHolds(),
      ).toMatchObject({ examined: 0, providerComposed: true });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });

    test('without a payment provider nothing is read or written', async () => {
      const { job, paymentId } = await held();
      cancelled(job);
      expect(
        await composeFor(db(), world, undefined, { outbox }).jobs.releaseHolds(),
      ).toMatchObject({
        examined: 0,
        providerComposed: false,
      });
      expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    });
  });

  test('what the homeowner and staff read while it is freed and after', async () => {
    const { job, paymentId } = await held();
    cancelled(job);
    const operationId = await asked(paymentId);
    const own = async () =>
      (
        await app.queries.getPaymentStatus(
          { kind: 'payer', userId: job.payerUserId },
          job.workOrderId,
        )
      ).payment;
    expect(await own()).toMatchObject({ state: 'AUTHORIZED', hold_release: 'PENDING' });
    expect(await view(paymentId)).toMatchObject({
      state: 'AUTHORIZED',
      hold_release: 'PENDING',
      hold_release_request: { operation_id: operationId },
      intents: [expect.objectContaining({ command: 'AuthorizePayment' })],
    });
    fake.scripts.releaseAuthorization.script(freed(job.price));
    await send(operationId);
    expect(await view(paymentId)).toMatchObject({ state: 'CREATED', hold_release: 'RELEASED' });
    expect(await own()).toMatchObject({
      state: 'CREATED',
      hold_release: 'RELEASED',
      hold_raise: null,
    });
    expect(
      await app.queries.getPayment({ kind: 'payer', userId: job.payerUserId }, paymentId),
    ).toMatchObject({ state: 'CREATED', hold_release: 'RELEASED', authorizations: [] });
  });
});
