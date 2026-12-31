import { randomUUID } from 'node:crypto';

import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import type { Money } from '@fixora/money';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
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

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import { HOLD_VALIDITY_MS } from '../../domain/state-machines/payment-operations.js';
import {
  appRejection,
  usd,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  runtimeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  seedJob,
  seedProfile,
  settleOpenCaptures,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { keptHoldRepository } from '../../infrastructure/repositories/kept-hold-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { payWaitingOf } from '../queries/contractor-payouts.js';
import { TAKEN_BACK_SETTLES_MS } from './hold-release.js';

/**
 * G-COM-005-14: a payment whose hold ended before it was charged ends as well, so that the homeowner can
 * enter a card again; until then its last alert stays. G-COM-005-24: once anything says that the hold of
 * an ended payment was charged after all, no other card of the job is held or charged.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
type How = 'DECLINED' | 'NEVER_SENT' | 'UNANSWERED';

interface Waiting {
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  readonly ask: FollowUp;
}

const notApplicable = (reason: string) => ({
  code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
  details: { reason },
});
const nothing = succeed({ found: false as const });

/** Until `other`, a second session, waits for a row that `tx` holds; it must not end before that. */
async function untilItWaits(tx: Transaction, other: Promise<unknown>): Promise<void> {
  const progress = { ended: false };
  const end = () => {
    progress.ended = true;
  };
  other.then(end, end);
  const waits = async () => {
    // a transaction reads the activity once and keeps it
    await tx.query('SELECT pg_stat_clear_snapshot()');
    const { rows } = await tx.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%commerce.payments%'",
    );
    return rows.length > 0;
  };
  while (!progress.ended && !(await waits())) {
    await new Promise((next) => setTimeout(next, 10));
  }
  expect(progress.ended).toBe(false);
}

describe('G-COM-005-14: the hold ended before the charge', () => {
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

  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const itemsOf = async (id: string) =>
    (await paymentOf(id)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();
  const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const holdReads = (of: Waiting, status: 'SUCCEEDED' | 'DECLINED') =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status,
      providerReference: of.hold,
      amount: status === 'SUCCEEDED' ? of.job.price : null,
      occurredAt: AT,
    });
  const later = (ms: number) => {
    world.now = new Date(world.now.getTime() + ms);
  };

  /** A new payment of the job; `hold` asks for its card hold as the homeowner does. */
  async function newPayment(job: Job): Promise<string> {
    const made = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return made.data.payment.id;
  }
  async function holdCard(job: Job, id: string): Promise<string> {
    const reference = `pi_${randomUUID().slice(0, 12)}`;
    const { version } = await paymentOf(id);
    const asked = followUpOf(
      await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion: version,
          paymentMethodReference: 'pm_test_1',
        }),
      ),
    );
    fake.scripts.authorize.script(answer('SUCCEEDED', reference, job.price));
    expect(await app.providerCalls.advance(asked)).toMatchObject({ kind: 'APPLIED' });
    return reference;
  }
  async function charge(id: string): Promise<FollowUp> {
    const { version } = await paymentOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    );
  }

  async function waiting(how: How, known?: Job): Promise<Waiting> {
    const job = known ?? seedJob(world);
    if (known === undefined) await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const id = await newPayment(job);
    const hold = await holdCard(job, id);
    const ask = await charge(id);
    if (how === 'NEVER_SENT') {
      const view = world.scopes.get(job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, { ...view, workOrderState: 'CANCELLED' });
      await app.providerCalls.advance(ask);
      world.scopes.set(job.workOrderId, view);
      expect(fake.scripts.capture.callCount).toBe(0);
    } else {
      fake.scripts.capture.script(
        how === 'DECLINED'
          ? answer('DECLINED', hold, null)
          : scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
      );
      await app.providerCalls.advance(ask);
    }
    expect((await paymentOf(id)).state).toBe('CAPTURE_PENDING');
    return { job, id, hold, ask };
  }

  async function look(of: Waiting) {
    const { version } = await paymentOf(of.id);
    const asked = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action: 'READ',
        reason: 'is the hold still there',
        expectedVersion: version,
      }),
    );
    return app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
  }
  const readOf = async (of: Waiting) =>
    (await paymentOf(of.id)).intents.find((i) => i.operation_id === of.ask.operationId)
      ?.provider_read;
  async function confirm(of: Waiting, actor = OTHER_STAFF) {
    const { version } = await paymentOf(of.id);
    const read = await readOf(of);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action: 'CONFIRM',
        providerReadId: read?.id,
        reason: 'the provider shows the hold as gone',
        expectedVersion: version,
      }),
    );
  }
  async function closeLast(of: Waiting, actor = STAFF) {
    const open = (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
    expect(open).toHaveLength(1);
    return inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(actor),
        paymentId: of.id,
        reconciliationItemId: open[0]?.id,
        reason: 'looked at it',
        expectedVersion: open[0]?.version,
      }),
    );
  }
  async function refused(of: Waiting, act: () => Promise<unknown>) {
    const before = await paymentOf(of.id);
    const { code, details } = await appRejection(act());
    expect(await paymentOf(of.id)).toEqual(before);
    return { code, details };
  }
  async function chargeReported(of: Waiting, operationId: string | null = of.ask.operationId) {
    await report({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: of.hold,
      amount: of.job.price,
      ...(operationId === null ? {} : { operationId }),
      occurredAt: AT,
    });
  }
  /** The homeowner's bank disputes a charge of the hold: the dispute has a reference of its own. */
  const disputeReported = (of: Waiting) =>
    report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      dispute: { stage: 'OPENED', disputedReference: of.hold },
      amount: of.job.price,
      occurredAt: AT,
    });
  async function report(data: Parameters<typeof paymentWebhookData>[0], receipt = true) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    await inTx(async (tx) => {
      // as the API does it: the regular check restores only a report with a receipt
      if (receipt) await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, delivery);
    });
  }
  async function ended(how: Exclude<How, 'NEVER_SENT'> = 'DECLINED', job?: Job): Promise<Waiting> {
    const of = await waiting(how, job);
    fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
    await look(of);
    await confirm(of);
    return of;
  }

  test.each(['DECLINED', 'UNANSWERED'] as const)(
    '%s, and the provider shows the hold as gone: a person confirms it, the payment ends, and a new card pays once',
    async (how) => {
      const of = await waiting(how);
      expect(await refused(of, () => closeLast(of))).toEqual(
        notApplicable(how === 'DECLINED' ? 'REQUEST_STUCK' : 'INTENT_OPEN'),
      );
      // a charge is not found by its own id, so its hold is read next
      if (how === 'UNANSWERED') fake.scripts.getPaymentStatus.script(nothing);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      // a read alone moves nothing
      expect((await paymentOf(of.id)).state).toBe('CAPTURE_PENDING');
      expect(await confirm(of)).toMatchObject({
        outcome: 'changed',
        data: { payment: { state: 'AUTH_FAILED' }, result: 'APPLIED' },
      });
      const after = await paymentOf(of.id);
      const own = after.intents.find((i) => i.operation_id === of.ask.operationId);
      expect(own).toMatchObject({ resolution: 'RECONCILIATION' });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([]);
      // nobody declined the card at this step: nothing is announced about the homeowner
      expect(
        appended.filter((e) => e.event_type === 'fixora.commerce.payment_authorization_failed'),
      ).toEqual([]);
      const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm',
      );
      expect(audit).toMatchObject([
        {
          before_summary: { state: 'CAPTURE_PENDING' },
          after_summary: { state: 'AUTH_FAILED', provider_read: 'DECLINED' },
        },
      ]);

      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      const again = await charge(next);
      fake.scripts.capture.script(answer('SUCCEEDED', reference, of.job.price));
      expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(next)).state).toBe('CAPTURED');
    },
  );

  test.each([
    ['still held', nothing],
    ['the provider did not answer', scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus')],
  ])('%s: nothing can be confirmed and the alert stays', async (_name, shown) => {
    const of = await waiting('DECLINED');
    fake.scripts.getPaymentStatus.script(shown);
    await look(of);
    expect(await refused(of, () => confirm(of))).toEqual(notApplicable('NOTHING_TO_CONFIRM'));
    expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
  });

  test('a charge was reported, before or after the read: one person does not end the payment', async () => {
    for (const first of [true, false]) {
      const of = await waiting('DECLINED');
      if (first) await chargeReported(of);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      if (!first) await chargeReported(of);
      expect(await refused(of, () => confirm(of, STAFF))).toEqual(
        notApplicable(first ? 'SECOND_PERSON_NEEDED' : 'CHARGE_REPORTED'),
      );
      expect((await paymentOf(of.id)).state).toBe('CAPTURE_PENDING');
    }
  });

  test('FIX-COM-005 box 4: the report was false: one person asks, another confirms, and a card can be entered again', async () => {
    const of = await waiting('DECLINED');
    await chargeReported(of);
    fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
    await look(of);
    await confirm(of);
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([]);
    await holdCard(of.job, await newPayment(of.job));
    // and a report after that read counts again: the new card is not charged
    await chargeReported(of);
    expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN')).length).toBeGreaterThan(0);
  });

  /** An open item that asks a person to look for a second customer record; nothing about money closes it. */
  async function spareItem(of: Waiting) {
    const itemId = await inTx((tx) =>
      openCustomerItem(tx, { paymentId: of.id, job: of.job }, fake.providers.provider),
    );
    return async () => {
      const open = (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
      expect(open.map((i) => i.id)).toEqual([itemId]);
    };
  }

  test('two people find a report false, or a hold gone: an item about the customer record stays open', async () => {
    const of = await waiting('DECLINED');
    await chargeReported(of);
    const onlySpareIsOpen = await spareItem(of);
    fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
    await look(of);
    await confirm(of);
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    await onlySpareIsOpen();
  });

  test('two confirmations at once: one ends it', async () => {
    const of = await waiting('DECLINED');
    fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
    await look(of);
    const both = await Promise.allSettled([confirm(of), confirm(of, STAFF)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
  });

  describe('a charge that was never sent', () => {
    test('while the hold can still be there its last alert stays; after that, closing it ends the payment', async () => {
      const of = await waiting('NEVER_SENT');
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
      later(HOLD_VALIDITY_MS - 1);
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
      later(1);
      expect(await closeLast(of)).toMatchObject({ data: { payment: { state: 'AUTH_FAILED' } } });
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconciliation-item.resolve',
      );
      expect(audit).toMatchObject([
        { after_summary: { state: 'AUTH_FAILED', payment_ended: 'NEVER_SENT_AND_LAPSED' } },
      ]);
      await holdCard(of.job, await newPayment(of.job));
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
    });

    test('the hold was reported as charged all the same: it does not end', async () => {
      const of = await waiting('NEVER_SENT');
      await chargeReported(of, null);
      later(HOLD_VALIDITY_MS);
      const open = (await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'));
      if (open.length === 1) {
        expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
      }
      expect((await paymentOf(of.id)).state).toBe('CAPTURE_PENDING');
    });

    test('a declined charge whose hold ran out is not ended by closing its alert: the provider is asked', async () => {
      const of = await waiting('DECLINED');
      later(HOLD_VALIDITY_MS);
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      await confirm(of);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    });
  });

  describe('news that the old hold was charged after all (G-COM-005-24)', () => {
    test.each([
      ['names the request', true, 'EARLIER_REQUEST_UNDECIDED'],
      ['names only the hold', false, 'EARLIER_ANSWER_IN_CONFLICT'],
    ])('before a new card: none is held; the report %s', async (_name, joined, reason) => {
      const of = await ended();
      const next = await newPayment(of.job);
      await chargeReported(of, joined ? of.ask.operationId : null);
      const calls = fake.scripts.authorize.callCount;
      const { version } = await paymentOf(next);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(of.job.payerUserId),
            paymentId: next,
            expectedVersion: version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      );
      expect(error.details).toEqual({ precondition: reason });
      expect(fake.scripts.authorize.callCount).toBe(calls);
      // nothing moves this payment any more, so the alert that shows why stays
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
    });

    test('a dispute of the old hold says so too: no new card is held', async () => {
      const of = await ended();
      const next = await newPayment(of.job);
      await disputeReported(of);
      const calls = fake.scripts.authorize.callCount;
      expect((await appRejection(holdCard(of.job, next))).details).toEqual({
        precondition: 'EARLIER_ANSWER_IN_CONFLICT',
      });
      expect(fake.scripts.authorize.callCount).toBe(calls);
      // a person sees why, once, and cannot close that away
      const conflict = ['PROVIDER_ANSWER_CONFLICT:OPEN'];
      const open = async () => (await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'));
      expect(await open()).toEqual(conflict);
      await disputeReported(of);
      expect(await open()).toEqual(conflict);
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
    });

    test('a dispute that comes before the payment ended adds no alert: the payment cannot end any more', async () => {
      const of = await waiting('DECLINED');
      const other = { ...of, hold: `pi_${randomUUID().slice(0, 12)}` };
      await disputeReported(other);
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      await disputeReported(of);
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      expect(await refused(of, () => confirm(of))).toEqual(notApplicable('CHARGE_REPORTED'));
    });

    test('a report that names the request beside one that names only the hold: two alerts, and one of them always stays', async () => {
      const of = await ended();
      await chargeReported(of, null);
      await chargeReported(of);
      const open = (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
      expect(open.map((i) => i.kind)).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
        'PROVIDER_ANSWER_CONFLICT',
      ]);
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(STAFF),
          paymentId: of.id,
          reconciliationItemId: open[0]?.id,
          reason: 'the other alert says the same',
          expectedVersion: open[0]?.version,
        }),
      );
      expect(await refused(of, () => closeLast(of))).toEqual(notApplicable('REQUEST_STUCK'));
    });

    test('a report that names only the hold at the moment the new card is charged: never both unseen', async () => {
      // the charge asked first: the report waits for the old payment, and the send sees it
      const first = await ended();
      const second = await newPayment(first.job);
      await holdCard(first.job, second);
      const { version } = await paymentOf(second);
      let reporting: Promise<void> | undefined;
      let settled = false;
      const asked = await inTx(async (tx) => {
        const result = await app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: second,
          expectedVersion: version,
          reason: 'the work is done',
        });
        reporting = chargeReported(first, null).then(() => {
          settled = true;
        });
        await new Promise((done) => setTimeout(done, 300));
        // it locks the ended payment before it is saved, and the charge has looked at that payment
        expect(settled).toBe(false);
        return result;
      });
      await reporting;
      const calls = fake.scripts.capture.callCount;
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      expect(fake.scripts.capture.callCount).toBe(calls);
    });

    test('a report that names only the hold at the moment the payment ends: a person sees it on the ended payment', async () => {
      const of = await waiting('DECLINED');
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      const { version } = await paymentOf(of.id);
      const read = await readOf(of);
      let reporting: Promise<void> | undefined;
      await inTx(async (tx) => {
        await app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.id,
          operationId: of.ask.operationId,
          action: 'CONFIRM',
          providerReadId: read?.id,
          reason: 'the provider shows the hold as gone',
          expectedVersion: version,
        });
        // the end is not saved yet: the report has to wait for it, or it would see a payment that goes on
        reporting = chargeReported(of, null);
        await new Promise((done) => setTimeout(done, 300));
      });
      await reporting;
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
      ]);
      expect((await appRejection(newPayment(of.job))).details).toEqual({
        precondition: 'EARLIER_ANSWER_IN_CONFLICT',
      });
    });

    test('after the charge of the new card was declined: staff cannot try it again', async () => {
      const of = await ended();
      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      const ask = await charge(next);
      fake.scripts.capture.script(answer('DECLINED', reference, null));
      await app.providerCalls.advance(ask);
      await chargeReported(of);
      const before = await paymentOf(next);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(STAFF),
            paymentId: next,
            expectedVersion: before.version,
            reason: 'the customer asked for another try',
          }),
        ),
      );
      expect(error).toMatchObject({ details: { precondition: 'CHARGE_REPORTED' } });
      expect(await paymentOf(next)).toEqual(before);
    });

    test('a report that names only the hold of a payment that did not end opens no alert of its own', async () => {
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const id = await newPayment(job);
      const hold = await holdCard(job, id);
      const ask = await charge(id);
      await chargeReported({ job, id, hold, ask }, null);
      expect(await itemsOf(id)).toEqual([]);
    });

    test('two reports at once that name only the hold share one alert', async () => {
      const of = await ended();
      await Promise.all([chargeReported(of, null), chargeReported(of, null)]);
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
      ]);
    });

    test.each([
      ['names the request', true],
      ['names only the hold', false],
    ])(
      'after the new card was held: it is not charged, and a person sees why on the old payment; the report %s',
      async (_name, joined) => {
        const of = await ended();
        const next = await newPayment(of.job);
        await holdCard(of.job, next);
        await chargeReported(of, joined ? of.ask.operationId : null);
        expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
        const calls = fake.scripts.capture.callCount;
        const error = await appRejection(charge(next));
        expect(error).toMatchObject({ details: { precondition: 'CHARGE_REPORTED' } });
        expect(fake.scripts.capture.callCount).toBe(calls);
      },
    );

    test('after staff pressed charge, before it is sent: nothing is sent and the new payment has an alert', async () => {
      const of = await ended();
      const next = await newPayment(of.job);
      await holdCard(of.job, next);
      const ask = await charge(next);
      await chargeReported(of);
      const calls = fake.scripts.capture.callCount;
      expect(await app.providerCalls.advance(ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.capture.callCount).toBe(calls);
    });

    test('a colleague asked before the payment ended, and the late answer shows a charge: a person is told', async () => {
      const of = await waiting('DECLINED');
      fake.scripts.getPaymentStatus.script(holdReads(of, 'DECLINED'));
      await look(of);
      const { gateway, payouts } = fake.providers;
      let release: () => void = () => undefined;
      let begun: () => void = () => undefined;
      const gate = new Promise<void>((done) => (release = done));
      const started = new Promise<void>((done) => (begun = done));
      const { registerPaymentProviders } = await import('@fixora/platform-payments');
      const slow = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          getPaymentStatus: async (...args: Parameters<typeof gateway.getPaymentStatus>) => {
            begun();
            await gate;
            return gateway.getPaymentStatus(...args);
          },
        }),
        payouts,
      });
      const late = composeFor(db(), world, slow, { outbox }).providerCalls.advance(
        { ...of.ask, read: true },
        { resolverUserId: STAFF },
      );
      await started;
      await confirm(of);
      fake.scripts.getPaymentStatus.script(holdReads(of, 'SUCCEEDED'));
      release();
      expect(await late).toMatchObject({ reconciliationKind: 'PROVIDER_ANSWER_CONFLICT' });
      expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      const next = await newPayment(of.job).catch(() => undefined);
      if (next !== undefined) {
        expect((await appRejection(holdCard(of.job, next))).details).toEqual({
          precondition: 'EARLIER_REQUEST_UNDECIDED',
        });
      }
    });
  });

  describe('the charge of an ended payment is recorded (G-COM-005-16)', () => {
    /** One person asks the provider about the hold, and another one confirms the charge it shows. */
    async function recordCharge(of: Waiting, amount: Money) {
      const ask = await askAboutHold(of, amount);
      return ask();
    }
    async function askAboutHold(of: Waiting, amount: Money, asker = STAFF) {
      const { version, reported_charge } = await paymentOf(of.id);
      const operationId = reported_charge?.operation_id;
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: of.hold,
          amount,
          occurredAt: AT,
        }),
      );
      const asked = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(asker),
          paymentId: of.id,
          operationId,
          action: 'READ',
          reason: 'was it charged',
          expectedVersion: version,
        }),
      );
      await app.providerCalls.advance(followUpOf(asked), { resolverUserId: asker });
      const seen = await paymentOf(of.id);
      const read = seen.intents.find((i) => i.operation_id === operationId)?.provider_read;
      return (actor = OTHER_STAFF, tx?: Transaction) => {
        const run = (inside: Transaction) =>
          app.commands.reconcilePayment(inside, {
            actor: person(actor),
            paymentId: of.id,
            operationId,
            action: 'CONFIRM',
            providerReadId: read?.id,
            reason: 'the provider shows this charge',
            expectedVersion: seen.version,
          });
        return tx === undefined ? inTx(run) : run(tx);
      };
    }
    beforeEach(() => {
      world.policies.set('commerce.refund', {
        version: 1,
        values: { staffRefundsAllowed: true },
      });
    });
    async function refund(
      of: Pick<Waiting, 'id'>,
      amount: Money,
      result: 'PAID' | 'LOST',
      actor = STAFF,
      reference = `re_${randomUUID().slice(0, 12)}`,
    ) {
      const { version } = await paymentOf(of.id);
      const asked = followUpOf(
        await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(actor),
            paymentId: of.id,
            expectedVersion: version,
            amount: { amount_minor: Number(amount.amountMinor), currency: 'USD' },
            reason: 'this charge is owed back',
          }),
        ),
      );
      fake.scripts.refund.script(
        result === 'PAID'
          ? answer('SUCCEEDED', reference, amount)
          : scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'),
      );
      await app.providerCalls.advance(asked);
      return asked;
    }
    /** The company is told that its pay for the job waits, and nothing else. */
    async function payWaits(of: Waiting) {
      const report = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
      expect(report).toMatchObject({ unfinished_jobs: [], has_more: false });
      return report.pay_waiting.map((row) => {
        expect(Object.keys(row).sort()).toEqual(['since', 'work_order_id']);
        return row.work_order_id;
      });
    }
    const wire = (amount: Money) => ({
      amount_minor: Number(amount.amountMinor),
      currency: amount.currency,
    });

    test('a newer payment of the job stands: the charge is owed back whole, and the newer one is charged only once it was given back for certain', async () => {
      const of = await ended();
      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      await chargeReported(of);
      const confirmed = await askAboutHold(of, of.job.price);
      expect(await refused(of, () => confirmed(STAFF))).toEqual(
        notApplicable('SECOND_PERSON_NEEDED'),
      );
      expect(await payWaits(of)).toEqual([]);
      await confirmed();
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      const recorded = await paymentOf(of.id);
      expect(recorded).toMatchObject({
        state: 'CAPTURED',
        fee_splits: [],
        payouts: [],
        unfinished_work_charge: null,
        charge_difference: {
          reason: 'OTHER_PAYMENT',
          authorized: wire(of.job.price),
          owed_back: wire(of.job.price),
        },
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([]);
      const viewer = { kind: 'payer' as const, userId: of.job.payerUserId };
      expect(await app.queries.getPaymentStatus(viewer, of.job.workOrderId)).toMatchObject({
        payment: { id: next, state: 'AUTHORIZED' },
        charged_beside: [of.id],
      });

      const calls = fake.scripts.capture.callCount;
      const notCharged = async () => {
        expect(await appRejection(charge(next))).toMatchObject({
          details: { precondition: 'CHARGE_REPORTED' },
        });
        expect((await appRejection(newPayment(of.job))).code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
      };
      await notCharged();
      const some = usd(700n);
      const rest = usd(of.job.price.amountMinor - 700n);
      await refund(of, some, 'PAID');
      expect((await paymentOf(of.id)).charge_difference?.owed_back).toEqual(wire(rest));
      await notCharged();
      // nobody knows whether the rest was paid: it is still owed, and nothing is charged
      const lost = await refund(of, rest, 'LOST');
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      expect((await paymentOf(of.id)).charge_difference?.owed_back).toEqual(wire(rest));
      await notCharged();
      // staff ask the provider, which shows it as paid, and confirm it
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'REFUND' as const,
          status: 'SUCCEEDED' as const,
          providerReference: `re_${randomUUID().slice(0, 12)}`,
          amount: rest,
          occurredAt: AT,
        }),
      );
      for (const action of ['READ', 'CONFIRM'] as const) {
        const { version } = await paymentOf(of.id);
        const asked = await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(action === 'READ' ? STAFF : OTHER_STAFF),
            paymentId: of.id,
            operationId: lost.operationId,
            action,
            reason: 'was it paid',
            expectedVersion: version,
          }),
        );
        if (action === 'CONFIRM') continue;
        await notCharged();
        await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
        if ((await paymentOf(of.id)).state === 'REFUNDED') break;
        await notCharged();
      }
      expect(await paymentOf(of.id)).toMatchObject({
        state: 'REFUNDED',
        charge_difference: { owed_back: { amount_minor: 0 } },
      });
      expect(await payWaits(of)).toEqual([]);
      expect(fake.scripts.capture.callCount).toBe(calls);
      const ask = await charge(next);
      fake.scripts.capture.script(answer('SUCCEEDED', reference, of.job.price));
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(next)).fee_splits).toHaveLength(1);
    });

    test.each([
      ['less than', -700n],
      ['more than', 700n],
    ] as const)(
      'no other payment stands and it was %s authorized: it is the charge of the job, only what is above is owed back, and no other card is asked for',
      async (_name, more) => {
        const of = await ended();
        await chargeReported(of);
        const charged = usd(of.job.price.amountMinor + more);
        await recordCharge(of, charged);
        expect(await paymentOf(of.id)).toMatchObject({
          state: 'CAPTURED',
          capture: { amount: wire(charged) },
          fee_splits: [],
          payouts: [],
          charge_difference: {
            reason: 'APPROVED_PRICE',
            owed_back: { amount_minor: more > 0n ? Number(more) : 0 },
          },
        });
        expect(await payWaits(of)).toEqual([of.job.workOrderId]);
        if (more > 0n) {
          // what is above was given back: what the company is paid is still a person's decision
          await refund(of, usd(more), 'PAID');
          expect((await paymentOf(of.id)).charge_difference?.owed_back.amount_minor).toBe(0);
          expect(await payWaits(of)).toEqual([of.job.workOrderId]);
        }
        expect((await appRejection(newPayment(of.job))).code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
      },
    );

    test("the homeowner starts a new payment at the moment the charge is recorded as the job's own: one of them is refused, and a second press records it beside", async () => {
      const of = await ended();
      await chargeReported(of);
      const confirmed = await askAboutHold(of, of.job.price);
      // the new payment is inserted as `createPayment` does, by a session that looked before the report
      const id = randomUUID();
      let recording: Promise<unknown> | undefined;
      await inTx(async (tx) => {
        await tx.query(
          `INSERT INTO commerce.payments (id, work_order_id, payer_user_id, payee_organization_id, provider, currency)
           SELECT $1, work_order_id, payer_user_id, payee_organization_id, provider, currency
             FROM commerce.payments WHERE id = $2`,
          [id, of.id],
        );
        recording = appRejection(confirmed());
        await untilItWaits(tx, recording);
      });
      expect(await recording).toMatchObject({ code: 'COMMERCE_LIVE_PAYMENT_EXISTS' });
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      await confirmed();
      expect((await paymentOf(of.id)).charge_difference?.reason).toBe('OTHER_PAYMENT');
    });

    const viewer = (of: Waiting) => ({ kind: 'payer' as const, userId: of.job.payerUserId });
    const statusOf = (of: Waiting) => app.queries.getPaymentStatus(viewer(of), of.job.workOrderId);

    test("an older payment is recorded as the job's own after a newer one had failed: the homeowner is shown the one that was charged", async () => {
      const of = await ended();
      const newer = await ended('DECLINED', of.job);
      expect(await statusOf(of)).toMatchObject({ payment: { id: newer.id, state: 'AUTH_FAILED' } });
      await chargeReported(of);
      await recordCharge(of, usd(of.job.price.amountMinor + 700n));
      expect(await statusOf(of)).toMatchObject({
        payment: { id: of.id, state: 'CAPTURED' },
        charged_beside: [],
      });
      expect((await app.queries.getPayment(viewer(of), of.id)).charge_difference).toMatchObject({
        reason: 'APPROVED_PRICE',
        owed_back: { amount_minor: 700 },
      });
      // the newer one was charged as well: it stands beside, and each of them is told once
      await chargeReported(newer);
      await recordCharge(newer, of.job.price);
      expect(await statusOf(of)).toMatchObject({
        payment: { id: of.id, state: 'CAPTURED' },
        charged_beside: [newer.id],
      });
      const beside = await app.queries.getPayment(viewer(of), newer.id);
      expect(beside.charge_difference).toMatchObject({
        reason: 'OTHER_PAYMENT',
        owed_back: wire(of.job.price),
        other_payment_charged: true,
      });
      // the job's own charge still waits for a decision about the company's pay
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
    });

    test('an item about the customer record never stands in for the one that tells of the charge', async () => {
      const of = await ended();
      await chargeReported(of);
      const open = async () =>
        (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
      const closeItem = async (id: string) => {
        const item = (await open()).find((i) => i.id === id);
        return inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId: of.id,
            reconciliationItemId: id,
            reason: 'looked at it',
            expectedVersion: item?.version,
          }),
        );
      };
      const [telling, ...more] = await open();
      if (telling === undefined || more.length > 0) throw new Error('one item tells of the charge');
      const spare = await inTx((tx) =>
        openCustomerItem(tx, { paymentId: of.id, job: of.job }, fake.providers.provider),
      );
      expect(await refused(of, () => closeItem(telling.id))).toEqual(
        notApplicable('REQUEST_STUCK'),
      );

      // an older version of the server let it be closed: the other one is the last visible sign now
      await inTx((tx) =>
        tx.query(
          `UPDATE commerce.reconciliation_items
              SET status = 'RESOLVED', resolved_by_user_id = $2, resolved_at = now(), version = version + 1
            WHERE id = $1`,
          [telling.id, STAFF],
        ),
      );
      expect(await refused(of, () => closeItem(spare))).toEqual(notApplicable('REQUEST_STUCK'));

      // a read opens an item of its own, and the other one can be closed
      await askAboutHold(of, of.job.price);
      const now = await open();
      expect(now.map((i) => i.id)).toContain(spare);
      expect(now).toHaveLength(2);
      await closeItem(spare);
      expect((await open()).map((i) => i.id)).not.toContain(spare);
    });

    test('an item about the customer record stays open when two people record the charge', async () => {
      const of = await ended();
      await chargeReported(of);
      const onlySpareIsOpen = await spareItem(of);
      await recordCharge(of, of.job.price);
      expect((await paymentOf(of.id)).state).toBe('CAPTURED');
      await onlySpareIsOpen();
    });

    test('the job ended before the charge was recorded: it is the charge of an ended job, not of work that goes on', async () => {
      const of = await ended();
      const view = world.scopes.get(of.job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      await chargeReported(of);
      const confirmed = await askAboutHold(of, usd(700n));
      // what became of the job is not known at that moment: nothing is recorded
      world.scopes.delete(of.job.workOrderId);
      expect(await refused(of, () => confirmed())).toEqual(notApplicable('JOB_UNKNOWN'));
      world.scopes.set(of.job.workOrderId, {
        ...view,
        workOrderState: 'CANCELLED',
        workStart: 'STARTED',
      });
      await confirmed();
      expect(await paymentOf(of.id)).toMatchObject({
        state: 'CAPTURED',
        charge_difference: null,
        unfinished_work_charge: { amount: wire(usd(700n)), charged_for: null },
      });
      // no amount and no list says that somebody has to look at it: the item does
      await app.jobs.tellOfUndecidedPay();
      expect(await itemsOf(of.id)).toContain('PAY_WAITS_CHARGE_DIFFERS:OPEN');
      const report_ = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
      expect(report_.pay_waiting).toEqual([]);
      expect(report_.unfinished_jobs).toHaveLength(1);
    });

    test('FIX-CON-010: a freed hold, a reported charge and a waiting pay are read by their own company only', async () => {
      const stopped = (job: Job) => {
        const view = world.scopes.get(job.workOrderId);
        if (view === undefined) throw new Error('no scope');
        world.scopes.set(job.workOrderId, {
          ...view,
          workOrderState: 'CANCELLED',
          workStart: 'STARTED',
        });
      };
      const jobOf = async (company: string) => {
        const job: Job = { ...seedJob(world), payeeOrganizationId: company };
        const parties = world.parties.get(job.serviceRequestId);
        if (parties === undefined) throw new Error('no parties');
        world.parties.set(job.serviceRequestId, { ...parties, payeeOrganizationId: company });
        await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
        return job;
      };
      /** One row for each of the three queries behind the two lists. */
      const seeded = async () => {
        const company = randomUUID();
        const freed = await jobOf(company);
        const id = await newPayment(freed);
        await holdCard(freed, id);
        stopped(freed);
        await app.jobs.releaseHolds({ now: world.now });
        const { version } = await paymentOf(id);
        await inTx((tx) =>
          app.commands.freeKeptHold(tx, {
            actor: person(STAFF),
            paymentId: id,
            expectedVersion: version,
            reason: 'nothing is owed',
          }),
        );
        const reported = await ended('DECLINED', await jobOf(company));
        await chargeReported(reported);
        stopped(reported.job);
        await recordCharge(reported, usd(700n));
        const waits = await ended('DECLINED', await jobOf(company));
        await holdCard(waits.job, await newPayment(waits.job));
        await chargeReported(waits);
        await recordCharge(waits, waits.job.price);
        return {
          company,
          reads: {
            unfinished: [
              `${freed.workOrderId} NOTHING_CHARGED`,
              `${reported.job.workOrderId} CHARGED`,
            ].sort(),
            waiting: [waits.job.workOrderId],
          },
        };
      };
      const read = async (company: string) => {
        const { unfinished_jobs, pay_waiting } = await app.queries.getContractorPayouts(company);
        return {
          unfinished: unfinished_jobs.map((row) => `${row.work_order_id} ${row.outcome}`).sort(),
          waiting: pay_waiting.map((row) => row.work_order_id),
        };
      };
      const one = await seeded();
      const other = await seeded();
      expect(await read(one.company)).toEqual(one.reads);
      expect(await read(other.company)).toEqual(other.reads);
      expect(await read(randomUUID())).toEqual({ unfinished: [], waiting: [] });
    });

    /** An ended payment whose charge is recorded beside a newer one, which holds the card. */
    async function besideAnother(job?: Job) {
      const of = await ended('DECLINED', job);
      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      await chargeReported(of);
      await recordCharge(of, of.job.price);
      return { of, next, reference };
    }
    test('all of the second charge was given back and that refund is reported as failed: the pay waits again, before anybody settled it', async () => {
      const { of } = await besideAnother();
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      const reference = `re_${randomUUID().slice(0, 12)}`;
      const rest = usd(of.job.price.amountMinor - 700n);
      await refund(of, usd(700n), 'PAID');
      const { operationId } = await refund(of, rest, 'PAID', STAFF, reference);
      expect((await paymentOf(of.id)).state).toBe('REFUNDED');
      expect(await payWaits(of)).toEqual([]);
      await report({
        subject: 'REFUND',
        outcome: 'DECLINED',
        providerReference: reference,
        amount: rest,
        occurredAt: AT,
        operationId,
      });
      // the report alone moves nothing, and the money is not back
      expect((await paymentOf(of.id)).state).toBe('REFUNDED');
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
    });

    /** Whether staff have an open item that the pay waits for a rule (FIX-COM-005 box 4). */
    async function toldOfPay(of: Pick<Waiting, 'id'>) {
      await app.jobs.tellOfUndecidedPay();
      await app.jobs.tellOfUndecidedPay();
      return (await itemsOf(of.id)).filter((i) => i.startsWith('PAY_WAITS_'));
    }
    const TOLD = 'PAY_WAITS_CHARGE_DIFFERS:OPEN';

    test("FIX-COM-005 box 4: another amount was charged than agreed: staff have one item as long as the company's list says that its pay waits, and after the job ended until all of it was given back", async () => {
      const of = await ended();
      await chargeReported(of);
      expect(await toldOfPay(of)).toEqual([]);
      await recordCharge(of, usd(of.job.price.amountMinor + 700n));
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      expect(await toldOfPay(of)).toEqual([TOLD]);
      expect(await refused(of, () => closeAll(of, 'PAY_WAITS'))).toEqual(
        notApplicable('PAY_UNDECIDED'),
      );
      // what was above the agreed amount went back: that is no second question
      await refund(of, usd(700n), 'PAID');
      expect(await toldOfPay(of)).toEqual([TOLD]);

      // the job ends without completed work: no list says that this pay waits, so the item stays
      const view = world.scopes.get(of.job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(of.job.workOrderId, {
        ...view,
        workOrderState: 'CANCELLED',
        workStart: 'STARTED',
      });
      await app.jobs.releaseHolds({ now: world.now });
      const report = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
      expect(report.pay_waiting).toEqual([]);
      expect(await refused(of, () => closeAll(of, 'PAY_WAITS'))).toEqual(
        notApplicable('PAY_UNDECIDED'),
      );
      // until the homeowner has all of the charge back
      await refund(of, of.job.price, 'PAID');
      expect((await paymentOf(of.id)).state).toBe('REFUNDED');
      await closeAll(of, 'PAY_WAITS');
      expect(await toldOfPay(of)).toEqual(['PAY_WAITS_CHARGE_DIFFERS:RESOLVED']);
    });

    test.each(['NOT_CHARGED', 'WITHDRAWN', 'OVERTAKEN', 'none'] as const)(
      'G-COM-005-57: the item stays while the pay waits, also after a refund (%s)',
      async (decision) => {
        const of = await ended();
        await chargeReported(of);
        const { price } = of.job;
        if (decision !== 'none') {
          const id = randomUUID();
          await inTx(async (tx) => {
            const [hold] = await paymentRepository.listAuthorizations(tx, of.id);
            if (hold === undefined) throw new Error('no hold');
            await keptHoldRepository.recordDecision(tx, {
              id,
              paymentId: of.id,
              currency: price.currency,
              charge: {
                paymentAuthorizationId: hold.id,
                scopeVersionId: hold.scopeVersionId,
                held: hold.amount,
                limit: hold.amount,
                amount: hold.amount,
                evidence: { kind: 'VISIT', id: randomUUID() },
                chargedFor: 'WORK',
                proposedAuditId: randomUUID(),
              },
              proposedByUserId: randomUUID(),
              proposedAt: AT,
              decided: false,
            });
            if (decision === 'NOT_CHARGED' || decision === 'OVERTAKEN') {
              const by = { userId: randomUUID(), at: AT, onePersonAllowed: false };
              expect(await keptHoldRepository.confirmDecision(tx, id, by)).toBe(true);
            }
            expect(await keptHoldRepository.endDecision(tx, id, decision, AT)).toBe(true);
          });
        }
        await recordCharge(of, usd(price.amountMinor + 700n));
        const view = world.scopes.get(of.job.workOrderId);
        if (view === undefined) throw new Error('no scope');
        world.scopes.set(of.job.workOrderId, {
          ...view,
          workOrderState: 'CANCELLED',
          workStart: 'STARTED',
        });
        await app.jobs.releaseHolds({ now: world.now });
        expect(await toldOfPay(of)).toEqual([TOLD]);
        await refund(of, usd(700n), 'PAID');
        await refund(of, price, 'PAID');
        expect((await paymentOf(of.id)).state).toBe('REFUNDED');
        if (decision === 'NOT_CHARGED') {
          expect(await refused(of, () => closeAll(of, 'PAY_WAITS'))).toEqual(
            notApplicable('PAY_UNDECIDED'),
          );
          expect(await toldOfPay(of)).toEqual([TOLD]);
          return;
        }
        // nothing was decided before: with all of it given back nobody waits
        await closeAll(of, 'PAY_WAITS');
        expect(await toldOfPay(of)).toEqual(['PAY_WAITS_CHARGE_DIFFERS:RESOLVED']);
      },
    );

    test('FIX-COM-005 box 4: a charge beside another payment is told of until all of it was given back', async () => {
      const { of, next } = await besideAnother();
      expect(await toldOfPay(of)).toEqual([TOLD]);
      expect(await toldOfPay({ id: next })).toEqual([]);
      await refund(of, usd(700n), 'PAID');
      await refund(of, usd(of.job.price.amountMinor - 700n), 'PAID');
      expect(await payWaits(of)).toEqual([]);
      await closeAll(of, 'PAY_WAITS');
      expect(await toldOfPay(of)).toEqual(['PAY_WAITS_CHARGE_DIFFERS:RESOLVED']);
    });

    test('FIX-COM-005 box 4: two earlier payments of one job were charged: the pay waits with the one that stands, and is told once', async () => {
      const of = await ended();
      const newer = await ended('DECLINED', of.job);
      await chargeReported(of);
      await recordCharge(of, of.job.price);
      await chargeReported(newer);
      await recordCharge(newer, of.job.price);
      expect((await paymentOf(newer.id)).charge_difference?.reason).toBe('OTHER_PAYMENT');
      expect(await toldOfPay(newer)).toEqual([]);
      expect(await toldOfPay(of)).toEqual([TOLD]);
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
    });

    /** A later charge beside another payment, of another job of the same company. */
    async function laterOfSameCompany({ payeeOrganizationId }: Job) {
      const job = { ...seedJob(world), payeeOrganizationId };
      const parties = world.parties.get(job.serviceRequestId);
      if (parties === undefined) throw new Error('no parties');
      world.parties.set(job.serviceRequestId, { ...parties, payeeOrganizationId });
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      world.now = new Date(world.now.getTime() + 60_000);
      return { job, newer: (await besideAnother(job)).of };
    }

    test('charges that were given back never take the place of an older one whose refund failed, however many there are', async () => {
      const { of } = await besideAnother();
      const reference = `re_${randomUUID().slice(0, 12)}`;
      const rest = usd(of.job.price.amountMinor - 700n);
      await refund(of, usd(700n), 'PAID');
      const { operationId } = await refund(of, rest, 'PAID', STAFF, reference);
      for (let i = 0; i < 2; i += 1) {
        const { job, newer } = await laterOfSameCompany(of.job);
        await refund(newer, usd(700n), 'PAID');
        await refund(newer, usd(job.price.amountMinor - 700n), 'PAID');
      }
      const waiting = async (limit: number) => {
        const runtime = runtimeFor(db(), world, fake.providers);
        const rows = await inTx((tx) =>
          payWaitingOf(runtime, tx, of.job.payeeOrganizationId, limit),
        );
        return rows.map((row) => row.work_order_id);
      };
      for (const limit of [1, 2, 3]) expect(await waiting(limit)).toEqual([]);
      await report({
        subject: 'REFUND',
        outcome: 'DECLINED',
        providerReference: reference,
        amount: rest,
        occurredAt: AT,
        operationId,
      });
      expect((await paymentOf(of.id)).state).toBe('REFUNDED');
      for (const limit of [1, 2, 3, 4]) expect(await waiting(limit)).toEqual([of.job.workOrderId]);
      // the limit itself holds, and one that waits for certain comes first
      const { job } = await laterOfSameCompany(of.job);
      expect(await waiting(1)).toEqual([job.workOrderId]);
      expect(await waiting(2)).toEqual([job.workOrderId, of.job.workOrderId]);
    });

    test('charges that were given back never take the place of one that waits: the list has a limit', async () => {
      const { of } = await besideAnother();
      const { payeeOrganizationId } = of.job;
      const { job, newer } = await laterOfSameCompany(of.job);
      const first = async () => {
        const { keptHolds } = runtimeFor(db(), world, fake.providers);
        const rows = await inTx((tx) =>
          keptHolds.listWaitingPayOfPayee(tx, payeeOrganizationId, 1),
        );
        return rows.map((row) => row.workOrderId);
      };
      expect(await first()).toEqual([job.workOrderId]);
      await refund(newer, usd(700n), 'PAID');
      await refund(newer, usd(job.price.amountMinor - 700n), 'PAID');
      expect(await first()).toEqual([of.job.workOrderId]);
    });

    /** The homeowner disputes a charge: `ends` names the outcome as the provider reports it. */
    function disputeOf(of: Waiting, amount = of.job.price, receipt = true) {
      const reference = `dp_${randomUUID().slice(0, 12)}`;
      const tell = (stage: 'OPENED' | 'CLOSED_LOST' | 'CLOSED_WON' | 'CLOSED_OTHER', minutes = 1) =>
        report(
          {
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            providerReference: reference,
            dispute: { stage, disputedReference: of.hold },
            amount,
            occurredAt: new Date(AT.getTime() + (stage === 'OPENED' ? 0 : minutes * 60_000)),
          },
          receipt,
        );
      return Object.assign(tell, { reference });
    }
    /** One person closes the open items: all of them, or those whose kind starts as given. */
    async function closeAll(of: Waiting, kind = '') {
      for (const item of (await paymentOf(of.id)).reconciliation_items) {
        if (item.status !== 'OPEN' || !item.kind.startsWith(kind)) continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: of.id,
            reconciliationItemId: item.id,
            reason: 'looked at the dispute',
            expectedVersion: item.version,
          }),
        );
      }
    }
    const differenceOf = async (of: Waiting) => (await paymentOf(of.id)).charge_difference;
    const refundRefusal = async (of: Waiting, amount: Money, actor = STAFF) => {
      const sent = fake.scripts.refund.callCount;
      const { code, details } = await refused(of, () => refund(of, amount, 'PAID', actor));
      expect(fake.scripts.refund.callCount).toBe(sent);
      return { code, ...(details as { readonly rule?: string; readonly precondition?: string }) };
    };
    /** One person asks the provider, which shows that the refund was paid, and another confirms that. */
    async function confirmPaid(of: Waiting, asked: FollowUp, amount: Money) {
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'REFUND' as const,
          status: 'SUCCEEDED' as const,
          providerReference: `re_${randomUUID().slice(0, 12)}`,
          amount,
          occurredAt: AT,
        }),
      );
      const act = async (action: 'READ' | 'CONFIRM', actor: string) => {
        const { version } = await paymentOf(of.id);
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(actor),
            paymentId: of.id,
            operationId: asked.operationId,
            action,
            reason: 'was it paid',
            expectedVersion: version,
          }),
        );
      };
      await app.providerCalls.advance(followUpOf(await act('READ', STAFF)), {
        resolverUserId: STAFF,
      });
      await act('CONFIRM', OTHER_STAFF);
    }
    async function chargeNext(of: Waiting, next: string, reference: string) {
      const ask = await charge(next);
      fake.scripts.capture.script(answer('SUCCEEDED', reference, of.job.price));
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(next)).fee_splits).toHaveLength(1);
    }
    const chargeRefused = async (next: string) =>
      (await appRejection(charge(next))).details?.precondition;

    describe('the homeowner disputes such a charge', () => {
      const NOT_NOW = 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE';

      test('while the bank decides everything waits, and the words can say so', async () => {
        const { of, next } = await besideAnother();
        const tell = disputeOf(of);
        await tell('OPENED');
        const open = async () => {
          expect(await paymentOf(of.id)).toMatchObject({
            state: 'DISPUTED',
            charge_difference: { dispute_undecided: true, owed_back: wire(of.job.price) },
          });
          expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
          expect((await refundRefusal(of, usd(1n))).code).toBe(NOT_NOW);
          expect(await payWaits(of)).toEqual([of.job.workOrderId]);
        };
        await open();
        // staff looked at it, and the bank has not decided
        await closeAll(of);
        await open();
        // it ended, and nobody at Fixora looked at that yet
        await tell('CLOSED_LOST');
        await open();
      });

      test('lost, all of it: the bank gave the whole charge back, so no refund follows and the newer payment is charged', async () => {
        const { of, next, reference } = await besideAnother();
        const tell = disputeOf(of);
        await tell('OPENED');
        await tell('CLOSED_LOST');
        await closeAll(of);
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: false,
          owed_back: { amount_minor: 0 },
        });
        expect((await refundRefusal(of, usd(1n))).rule).toBe('REFUND_EXCEEDS_REFUNDABLE');
        expect(await payWaits(of)).toEqual([]);
        await chargeNext(of, next, reference);
      });

      test('lost, a part: exactly that counts as given back, and the rest is still owed and refunded', async () => {
        const { of, next, reference } = await besideAnother();
        const tell = disputeOf(of, usd(700n));
        await tell('OPENED');
        await tell('CLOSED_LOST');
        await closeAll(of);
        const rest = usd(of.job.price.amountMinor - 700n);
        expect((await differenceOf(of))?.owed_back).toEqual(wire(rest));
        expect((await refundRefusal(of, usd(rest.amountMinor + 1n))).rule).toBe(
          'REFUND_EXCEEDS_REFUNDABLE',
        );
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        await refund(of, usd(300n), 'PAID');
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        await refund(of, usd(rest.amountMinor - 300n), 'PAID');
        expect(await paymentOf(of.id)).toMatchObject({
          state: 'DISPUTED',
          charge_difference: { owed_back: { amount_minor: 0 } },
        });
        // the timeline is told of each refund, and that refunds alone did not reach the whole charge
        expect(
          appended
            .filter((e) => e.event_type === 'fixora.commerce.refund_completed')
            .map((e) => (e.payload as { readonly payment_state: string }).payment_state),
        ).toEqual(['PARTIALLY_REFUNDED', 'PARTIALLY_REFUNDED']);
        await chargeNext(of, next, reference);
      });

      test.each(['CLOSED_WON', 'CLOSED_OTHER'] as const)(
        '%s: the amount is still owed, and the refund passes every rule there is for one',
        async (ending) => {
          const { of, next, reference } = await besideAnother();
          const tell = disputeOf(of);
          await tell('OPENED');
          await tell(ending);
          await closeAll(of);
          expect(await differenceOf(of)).toMatchObject({
            dispute_undecided: false,
            owed_back: wire(of.job.price),
          });
          // nothing leaves by itself
          expect(fake.scripts.refund.callCount).toBe(0);
          expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
          // the rule of the owners, the version, the most that is left, and an earlier refund without an answer
          world.policies.set('commerce.refund', {
            version: 1,
            values: { staffRefundsAllowed: false },
          });
          const forbidden = await refundRefusal(of, usd(1n));
          expect(forbidden.code).not.toBe(NOT_NOW);
          world.policies.set('commerce.refund', {
            version: 1,
            values: { staffRefundsAllowed: true },
          });
          expect((await refundRefusal(of, usd(of.job.price.amountMinor + 1n))).rule).toBe(
            'REFUND_EXCEEDS_REFUNDABLE',
          );
          const lost = await refund(of, usd(700n), 'LOST');
          expect(await refundRefusal(of, usd(1n))).toMatchObject({
            precondition: 'EARLIER_REQUEST_UNDECIDED',
          });
          expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
          await confirmPaid(of, lost, usd(700n));
          const rest = usd(of.job.price.amountMinor - 700n);
          expect((await differenceOf(of))?.owed_back).toEqual(wire(rest));
          await closeAll(of);
          await refund(of, rest, 'PAID');
          expect((await differenceOf(of))?.owed_back.amount_minor).toBe(0);
          await chargeNext(of, next, reference);
        },
      );

      test.each([
        ['CLOSED_LOST', 0],
        ['CLOSED_WON', 1],
      ] as const)(
        'a refund was tried, the provider did not take it, and then the charge was disputed (%s): it is sent again only as far as it is still owed',
        async (ending, more) => {
          const { of } = await besideAnother();
          const { version } = await paymentOf(of.id);
          const asked = followUpOf(
            await inTx((tx) =>
              app.commands.refundPayment(tx, {
                actor: person(STAFF),
                paymentId: of.id,
                expectedVersion: version,
                amount: { amount_minor: 700, currency: 'USD' },
                reason: 'this charge is owed back',
              }),
            ),
          );
          fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
          await app.providerCalls.advance(asked);
          const tell = disputeOf(of);
          await tell('OPENED');
          const again = async (actor = OTHER_STAFF) => {
            const now = await paymentOf(of.id);
            const sent = fake.scripts.refund.callCount;
            const follow = followUpOf(
              await inTx((tx) =>
                app.commands.reconcilePayment(tx, {
                  actor: person(actor),
                  paymentId: of.id,
                  operationId: asked.operationId,
                  action: 'SEND_AGAIN',
                  reason: 'it is still owed',
                  expectedVersion: now.version,
                }),
              ),
            );
            await app.providerCalls.advance(follow, { resolverUserId: actor });
            return fake.scripts.refund.callCount - sent;
          };
          const notSent = async (actor?: string) =>
            (await refused(of, () => again(actor))).details?.precondition;
          // the bank has not decided: it waits, and it is not closed for good either
          expect(await notSent()).toBe('DISPUTE_REPORTED');
          await tell(ending);
          await closeAll(of, 'DISPUTE');
          // whoever closed the dispute's items is not the only one who looked
          expect(await notSent(STAFF)).toBe('SECOND_PERSON_NEEDED');
          fake.scripts.refund.script(
            answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, usd(700n)),
          );
          expect(await again()).toBe(more);
          expect((await differenceOf(of))?.owed_back.amount_minor).toBe(
            more === 0 ? 0 : Number(of.job.price.amountMinor) - 700,
          );
        },
      );

      test('a refund failed before the dispute, and the dispute was won: the next one leaves only after a check of the first at the provider', async () => {
        const { of, next } = await besideAnother();
        const { version } = await paymentOf(of.id);
        const first = followUpOf(
          await inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(STAFF),
              paymentId: of.id,
              expectedVersion: version,
              amount: { amount_minor: 700, currency: 'USD' },
              reason: 'this charge is owed back',
            }),
          ),
        );
        const reference = `re_${randomUUID().slice(0, 12)}`;
        fake.scripts.refund.script(answer('DECLINED', reference, null));
        await app.providerCalls.advance(first);
        const declined = (await paymentOf(of.id)).refunds[0];
        const tell = disputeOf(of);
        await tell('OPENED');
        await closeAll(of);
        // the bank decides: no refund at all, checked or not
        expect((await refundRefusal(of, usd(1n))).code).toBe(NOT_NOW);
        await tell('CLOSED_WON');
        await closeAll(of);
        const retry = async () => {
          const now = await paymentOf(of.id);
          return inTx((tx) =>
            app.commands.retryDeclinedRefund(tx, {
              actor: person(STAFF),
              paymentId: of.id,
              refundId: declined?.id,
              expectedVersion: now.version,
              reason: 'the bank decided for the charge',
            }),
          );
        };
        // both rules hold together: the dispute lets it go, and the check of the earlier refund does not yet
        const NOT_CHECKED = { precondition: 'EARLIER_REFUND_NOT_CHECKED' };
        expect(await refundRefusal(of, usd(1n))).toMatchObject(NOT_CHECKED);
        expect((await refused(of, retry)).details).toMatchObject(NOT_CHECKED);
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true as const,
            subject: 'REFUND' as const,
            status: 'DECLINED' as const,
            providerReference: reference,
            amount: null,
            occurredAt: AT,
          }),
        );
        fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
        const now = await paymentOf(of.id);
        const looked = followUpOf(
          await inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(OTHER_STAFF),
              paymentId: of.id,
              operationId: first.operationId,
              action: 'READ',
              reason: 'was it paid',
              expectedVersion: now.version,
            }),
          ),
        );
        await app.providerCalls.advance(looked, { resolverUserId: OTHER_STAFF });
        const sent = followUpOf(await retry());
        fake.scripts.refund.script(
          answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, usd(700n)),
        );
        expect(await app.providerCalls.advance(sent)).toMatchObject({ kind: 'APPLIED' });
        const rest = usd(of.job.price.amountMinor - 700n);
        await refund(of, rest, 'PAID');
        expect((await differenceOf(of))?.owed_back.amount_minor).toBe(0);
      });

      test('G-COM-005-42: one made by hand failed beside the dispute: a third person takes it back, the payment stays disputed, and nothing counts it once that ended', async () => {
        const { of, next } = await besideAnother();
        const act = async (actor: string, input: object) => {
          const { version } = await paymentOf(of.id);
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(actor),
              paymentId: of.id,
              reason: 'seen at the provider',
              expectedVersion: version,
              ...input,
            } as never),
          );
        };
        const { version } = await paymentOf(of.id);
        const first = followUpOf(
          await inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(STAFF),
              paymentId: of.id,
              expectedVersion: version,
              amount: { amount_minor: 700, currency: 'USD' },
              reason: 'this charge is owed back',
            }),
          ),
        );
        const reference = `re_${randomUUID().slice(0, 12)}`;
        fake.scripts.refund.script(answer('DECLINED', reference, null));
        await app.providerCalls.advance(first);
        const declined = (await paymentOf(of.id)).refunds[0];
        const byHand = `re_${randomUUID().slice(0, 12)}`;
        /** STAFF asks for the whole list, which shows the one made by hand like this. */
        const lookAt = async (status: 'SUCCEEDED' | 'DECLINED') => {
          later(60_000);
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true as const,
              subject: 'REFUND' as const,
              status: 'DECLINED' as const,
              providerReference: reference,
              amount: null,
              occurredAt: AT,
            }),
          );
          fake.scripts.listRefunds.script(
            succeed({
              complete: true as const,
              refunds: [{ providerReference: byHand, status, amount: usd(700n) }],
            }),
          );
          const { operationId } = first;
          const asked = await act(STAFF, { operationId, action: 'READ' });
          await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
          return paymentOf(of.id);
        };
        const [found] = (await lookAt('SUCCEEDED')).found_refunds ?? [];
        await act(OTHER_STAFF, {
          operationId: found?.operation_id,
          action: 'RECORD_FOUND_REFUND',
          providerReadId: found?.id,
        });
        const tell = disputeOf(of, usd(300n));
        await tell('OPENED');
        expect((await paymentOf(of.id)).state).toBe('DISPUTED');
        const [failed] = (await lookAt('DECLINED')).failed_found_refunds ?? [];
        const takeBack = (actor: string) =>
          act(actor, {
            operationId: failed?.operation_id,
            action: 'TAKE_BACK_FOUND_REFUND',
            providerReadId: failed?.id,
          });
        for (const actor of [STAFF, OTHER_STAFF]) {
          expect((await refused(of, () => takeBack(actor))).details).toMatchObject({
            precondition: 'SECOND_PERSON_NEEDED',
          });
        }
        const sent = fake.scripts.refund.callCount;
        await takeBack(randomUUID());
        await closeAll(of, 'PROVIDER_ANSWER_CONFLICT');
        const taken = async () => {
          const now = await paymentOf(of.id);
          expect(now.state).toBe('DISPUTED');
          expect(now.refunds.filter((r) => r.taken_back === true)).toMatchObject([
            { id: failed?.refund_id, completed_at: null, failed_at: expect.any(String) as string },
          ]);
          expect(now.refunds.filter((r) => r.not_paid === 'OWED').map((r) => r.id)).toEqual([
            declined?.id,
          ]);
          expect(
            now.reconciliation_items.filter(
              (i) => i.status === 'OPEN' && i.kind === 'PROVIDER_DECLINED',
            ),
          ).toHaveLength(1);
        };
        await taken();
        const retry = async (actor: string) => {
          const now = await paymentOf(of.id);
          return inTx((tx) =>
            app.commands.retryDeclinedRefund(tx, {
              actor: person(actor),
              paymentId: of.id,
              refundId: declined?.id,
              expectedVersion: now.version,
              reason: 'the bank decided for the charge',
            }),
          );
        };
        expect((await refundRefusal(of, usd(1n))).code).toBe(NOT_NOW);
        expect((await refused(of, () => retry(OTHER_STAFF))).code).toBe(NOT_NOW);
        expect(fake.scripts.refund.callCount).toBe(sent);

        await tell('CLOSED_WON');
        await closeAll(of, 'DISPUTE');
        await taken();
        // all of the charge is owed back: neither the bank nor the one made by hand gave anything
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: false,
          owed_back: wire(of.job.price),
        });
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        await lookAt('DECLINED');
        await closeAll(of, 'PROVIDER_ANSWER_CONFLICT');
        const again = followUpOf(await retry(OTHER_STAFF));
        fake.scripts.refund.script(
          answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, usd(700n)),
        );
        expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
        expect(fake.scripts.refund.callCount).toBe(sent + 1);
        expect((await differenceOf(of))?.owed_back).toEqual(
          wire(usd(of.job.price.amountMinor - 700n)),
        );
      });

      test('two endings that contradict each other: nobody knows what was given back, so nothing moves', async () => {
        const { of, next } = await besideAnother();
        const tell = disputeOf(of);
        await tell('OPENED');
        await tell('CLOSED_LOST');
        await tell('CLOSED_WON', 2);
        await closeAll(of);
        expect((await differenceOf(of))?.dispute_undecided).toBe(true);
        expect((await refundRefusal(of, usd(1n))).code).toBe(NOT_NOW);
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
      });

      test('after a part was refunded, and with a second dispute: each amount counts once', async () => {
        const { of, next, reference } = await besideAnother();
        await refund(of, usd(700n), 'PAID');
        expect((await paymentOf(of.id)).state).toBe('PARTIALLY_REFUNDED');
        const first = disputeOf(of, usd(300n));
        const second = disputeOf(of, usd(200n));
        await first('OPENED');
        await second('OPENED');
        await first('CLOSED_LOST');
        await closeAll(of);
        expect(await paymentOf(of.id)).toMatchObject({
          state: 'DISPUTED',
          charge_difference: { dispute_undecided: true },
        });
        await second('CLOSED_WON');
        await closeAll(of);
        const rest = usd(of.job.price.amountMinor - 700n - 300n);
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: false,
          owed_back: wire(rest),
        });
        await refund(of, rest, 'PAID');
        await chargeNext(of, next, reference);
      });

      test('the dispute came before two people recorded the charge: nothing is refunded before it is known, and then the same rules hold', async () => {
        const of = await ended();
        const next = await newPayment(of.job);
        const reference = await holdCard(of.job, next);
        await chargeReported(of);
        const tell = disputeOf(of);
        await tell('OPENED');
        await tell('CLOSED_LOST');
        await recordCharge(of, of.job.price);
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: true,
          owed_back: wire(of.job.price),
        });
        await refundRefusal(of, usd(1n));
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        // the regular check joins the kept reports to the charge that is recorded now
        for (const hours of [1, 2]) {
          await app.jobs.reconcileProviderFacts({ now: new Date(Date.now() + hours * 3_600_000) });
        }
        await closeAll(of);
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: false,
          owed_back: { amount_minor: 0 },
        });
        await chargeNext(of, next, reference);
      });

      test('an ordinary payment that is disputed after a part refund, or won, is not touched by this', async () => {
        const of = await ended();
        const next = await newPayment(of.job);
        const reference = await holdCard(of.job, next);
        await chargeNext(of, next, reference);
        const ordinary = { ...of, id: next, hold: reference };
        const tell = disputeOf(ordinary);
        await tell('OPENED');
        await tell('CLOSED_WON');
        await closeAll(ordinary);
        expect((await paymentOf(next)).charge_difference).toBeNull();
        expect((await refundRefusal(ordinary, usd(1n))).code).toBe(NOT_NOW);
      });

      test('a refund without an answer and a lost dispute over the rest: the refund counts only once the provider confirmed it', async () => {
        const { of, next, reference } = await besideAnother();
        const unclear = await refund(of, usd(700n), 'LOST');
        const tell = disputeOf(of, usd(of.job.price.amountMinor - 700n));
        await tell('OPENED');
        await tell('CLOSED_LOST');
        await closeAll(of, 'DISPUTE');
        expect(await differenceOf(of)).toMatchObject({
          dispute_undecided: false,
          owed_back: wire(usd(700n)),
        });
        expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        expect(await payWaits(of)).toEqual([of.job.workOrderId]);
        await confirmPaid(of, unclear, usd(700n));
        expect((await differenceOf(of))?.owed_back.amount_minor).toBe(0);
        await chargeNext(of, next, reference);
      });

      describe('a dispute that Fixora never recorded', () => {
        const CHECKER = randomUUID();
        type Standing = 'OPEN' | 'WON' | 'LOST' | 'OTHER';
        /** Reported as lost; the rules refused it, or its receipt is gone. Its items are closed. */
        async function notRecorded(why: 'REFUSED' | 'NO_RECEIPT') {
          if (why === 'REFUSED') {
            const made = await besideAnother();
            const tell = disputeOf(made.of, usd(made.of.job.price.amountMinor + 1n));
            await tell('OPENED');
            await tell('CLOSED_LOST');
            expect((await itemsOf(made.of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([
              'PROVIDER_FACT_REFUSED:OPEN',
              'PROVIDER_FACT_REFUSED:OPEN',
            ]);
            await closeAll(made.of);
            return { ...made, tell };
          }
          const of = await ended();
          const next = await newPayment(of.job);
          const reference = await holdCard(of.job, next);
          await chargeReported(of);
          const tell = disputeOf(of, of.job.price, false);
          await tell('OPENED');
          await tell('CLOSED_LOST');
          await recordCharge(of, of.job.price);
          for (const hours of [1, 2]) {
            await app.jobs.reconcileProviderFacts({
              now: new Date(Date.now() + hours * 3_600_000),
            });
          }
          expect(await itemsOf(of.id)).toContain('DISPUTE_NOT_RECORDED:OPEN');
          await closeAll(of);
          return { of, next, reference, tell };
        }
        /** One person asks the provider how every dispute of the charge ended. */
        async function check(
          of: Waiting,
          disputes: readonly (readonly [string, Standing, Money])[] | null,
        ) {
          fake.scripts.listDisputes.script(
            succeed(
              disputes === null
                ? { complete: false as const }
                : {
                    complete: true as const,
                    disputes: disputes.map(([providerReference, standing, amount]) => ({
                      providerReference,
                      standing,
                      amount,
                    })),
                  },
            ),
          );
          const { version } = await paymentOf(of.id);
          const { checkFollowUp } = await inTx((tx) =>
            app.commands.checkPaymentDisputes(tx, {
              actor: person(CHECKER),
              paymentId: of.id,
              reason: 'the report was refused',
              expectedVersion: version,
            }),
          );
          return app.disputeChecks.run(checkFollowUp);
        }
        async function nothingMoves(of: Waiting, next: string) {
          expect(await paymentOf(of.id)).toMatchObject({
            state: 'CAPTURED',
            dispute_return: { undecided: true, amount: { amount_minor: 0 } },
            charge_difference: { dispute_undecided: true, owed_back: wire(of.job.price) },
          });
          for (const actor of [STAFF, OTHER_STAFF, CHECKER]) {
            expect((await refundRefusal(of, usd(700n), actor)).precondition).toBe(
              'DISPUTE_REPORTED',
            );
          }
          expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
          expect(await payWaits(of)).toEqual([of.job.workOrderId]);
        }

        test.each(['REFUSED', 'NO_RECEIPT'] as const)(
          '%s, and its items were closed: nobody knows whether the bank gave the money back, so nothing moves',
          async (why) => {
            const { of, next } = await notRecorded(why);
            await nothingMoves(of, next);
          },
        );

        test('a refund that was asked for before it is neither sent nor tried again', async () => {
          const { of } = await besideAnother();
          const { version } = await paymentOf(of.id);
          const asked = followUpOf(
            await inTx((tx) =>
              app.commands.refundPayment(tx, {
                actor: person(STAFF),
                paymentId: of.id,
                expectedVersion: version,
                amount: { amount_minor: 700, currency: 'USD' },
                reason: 'this charge is owed back',
              }),
            ),
          );
          fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
          await app.providerCalls.advance(asked);
          const tell = disputeOf(of, usd(of.job.price.amountMinor + 1n));
          await tell('OPENED');
          await tell('CLOSED_LOST');
          await closeAll(of, 'PROVIDER_FACT_REFUSED');
          const sent = fake.scripts.refund.callCount;
          await app.providerCalls.advance({ operationId: asked.operationId, read: false });
          const { details } = await refused(of, async () => {
            const now = await paymentOf(of.id);
            return inTx((tx) =>
              app.commands.reconcilePayment(tx, {
                actor: person(OTHER_STAFF),
                paymentId: of.id,
                operationId: asked.operationId,
                action: 'SEND_AGAIN',
                reason: 'it is still owed',
                expectedVersion: now.version,
              }),
            );
          });
          expect(details).toMatchObject({ precondition: 'DISPUTE_REPORTED' });
          expect(fake.scripts.refund.callCount).toBe(sent);
        });

        test.each([
          ['REFUSED', 'LOST', 'ALL', 0n],
          ['NO_RECEIPT', 'LOST', 'ALL', 0n],
          ['REFUSED', 'LOST', 'PART', 700n],
          ['REFUSED', 'WON', 'ALL', null],
          ['NO_RECEIPT', 'OTHER', 'ALL', null],
        ] as const)(
          '%s: a check at the provider shows it as %s (%s), so exactly that counts, and a third person refunds what is left',
          async (why, standing, much, left) => {
            const { of, next, reference, tell } = await notRecorded(why);
            const all = of.job.price.amountMinor;
            const amount =
              much === 'PART' ? usd(all - 700n) : usd(why === 'REFUSED' ? all + 1n : all);
            const finding = await check(of, [[tell.reference, standing, amount]]);
            expect(finding).toBe(standing === 'WON' ? 'ALL_WON' : standing);
            const rest = usd(left ?? all);
            expect(await differenceOf(of)).toMatchObject({
              dispute_undecided: false,
              owed_back: wire(rest),
            });
            // a check moves nothing
            expect(fake.scripts.refund.callCount).toBe(0);
            // neither who closed the report nor who asked the provider
            for (const actor of [STAFF, CHECKER]) {
              expect((await refundRefusal(of, usd(1n), actor)).precondition).toBe(
                'SECOND_PERSON_NEEDED',
              );
            }
            expect((await refundRefusal(of, usd(rest.amountMinor + 1n), OTHER_STAFF)).rule).toBe(
              'REFUND_EXCEEDS_REFUNDABLE',
            );
            if (rest.amountMinor > 0n) {
              expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
              await refund(of, usd(300n), 'PAID', OTHER_STAFF);
              await refund(of, usd(rest.amountMinor - 300n), 'PAID', OTHER_STAFF);
            }
            expect((await differenceOf(of))?.owed_back.amount_minor).toBe(0);
            await chargeNext(of, next, reference);
          },
        );

        test('a declined refund is not replaced before it is settled, and then only by a third person', async () => {
          const { of } = await besideAnother();
          const { version } = await paymentOf(of.id);
          const asked = followUpOf(
            await inTx((tx) =>
              app.commands.refundPayment(tx, {
                actor: person(STAFF),
                paymentId: of.id,
                expectedVersion: version,
                amount: { amount_minor: 700, currency: 'USD' },
                reason: 'this charge is owed back',
              }),
            ),
          );
          const declined = `re_${randomUUID().slice(0, 12)}`;
          fake.scripts.refund.script(answer('DECLINED', declined, null));
          await app.providerCalls.advance(asked);
          const refundId = (await paymentOf(of.id)).refunds[0]?.id;
          const tell = disputeOf(of, usd(of.job.price.amountMinor + 1n));
          await tell('OPENED');
          await tell('CLOSED_WON');
          await closeAll(of);
          const retry = async (actor: string) =>
            (
              await refused(of, async () => {
                const now = await paymentOf(of.id);
                return inTx((tx) =>
                  app.commands.retryDeclinedRefund(tx, {
                    actor: person(actor),
                    paymentId: of.id,
                    refundId,
                    expectedVersion: now.version,
                    reason: 'it is still owed',
                  }),
                );
              })
            ).details?.precondition;
          expect(await retry(OTHER_STAFF)).toBe('DISPUTE_REPORTED');
          await check(of, [[tell.reference, 'WON', of.job.price]]);
          expect(await retry(STAFF)).toBe('SECOND_PERSON_NEEDED');
          expect(await retry(CHECKER)).toBe('SECOND_PERSON_NEEDED');
          // the third person meets the ordinary rules of another try
          expect(await retry(OTHER_STAFF)).toBe('EARLIER_REFUND_NOT_CHECKED');
        });

        test('of an ended job: the homeowner sees what the bank gave back, the company only that it was charged, and staff what the item is about', async () => {
          const of = await ended();
          await chargeReported(of);
          const scope = world.scopes.get(of.job.workOrderId);
          if (scope === undefined) throw new Error('no scope');
          world.scopes.set(of.job.workOrderId, {
            ...scope,
            workOrderState: 'CANCELLED',
            workStart: 'STARTED',
          });
          await recordCharge(of, of.job.price);
          const seen = async () => ({
            homeowner: (await app.queries.getPayment(viewer(of), of.id)).dispute_return,
            company: (await app.queries.getContractorPayouts(of.job.payeeOrganizationId))
              .unfinished_jobs,
          });
          const row = {
            work_order_id: of.job.workOrderId,
            outcome: 'CHARGED',
            decided_at: expect.any(String) as string,
          };
          const none = { undecided: false, amount: wire(usd(0n)) };
          expect(await seen()).toEqual({
            homeowner: none,
            company: [row],
          });
          await refund(of, usd(300n), 'PAID');
          const tell = disputeOf(of, usd(of.job.price.amountMinor + 1n));
          await tell('CLOSED_LOST');
          const items = (await paymentOf(of.id)).reconciliation_items;
          expect(items.filter((i) => i.about_dispute).map((i) => i.kind)).toEqual([
            'PROVIDER_FACT_REFUSED',
          ]);
          await closeAll(of);
          expect(await seen()).toEqual({
            homeowner: { undecided: true, amount: wire(usd(0n)) },
            company: [row],
          });
          await check(of, [[tell.reference, 'LOST', usd(700n)]]);
          expect(await seen()).toEqual({
            homeowner: { undecided: false, amount: wire(usd(700n)) },
            company: [row],
          });
          await check(of, [[tell.reference, 'LOST', usd(of.job.price.amountMinor + 500n)]]);
          expect((await seen()).company).toEqual([row]);
        });

        test('a check that does not say how each dispute ended settles nothing', async () => {
          const { of, next, tell } = await notRecorded('REFUSED');
          const own = (standing: Standing) => [tell.reference, standing, of.job.price] as const;
          for (const [list, finding] of [
            [[own('OPEN')], 'OPEN'],
            [[own('LOST'), ['dp_other', 'LOST', usd(1n)]], 'UNKNOWN_DISPUTE'],
            [[], 'MISSING_DISPUTE'],
            [null, 'NOT_READ'],
          ] as const) {
            expect(await check(of, list)).toBe(finding);
            await nothingMoves(of, next);
          }
        });

        test('G-COM-005-34 (b): the list lacks the dispute: what is in no dispute can be refunded, and the newer payment still waits', async () => {
          const { of, next } = await besideAnother();
          const tell = disputeOf(of, usd(700n));
          await tell('OPENED');
          await closeAll(of);
          expect(await check(of, [])).toBe('MISSING_DISPUTE');
          const rest = usd(of.job.price.amountMinor - 700n);
          expect((await refundRefusal(of, usd(rest.amountMinor + 1n), OTHER_STAFF)).rule).toBe(
            'REFUND_EXCEEDS_REFUNDABLE',
          );
          await refund(of, rest, 'PAID', OTHER_STAFF);
          // nobody knows that the homeowner has the other 700 back, so no other card is charged
          expect((await differenceOf(of))?.dispute_undecided).toBe(true);
          expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
        });

        test('a report that comes after the check: nobody knows again until the next check', async () => {
          const { of, next, tell } = await notRecorded('REFUSED');
          await check(of, [[tell.reference, 'LOST', usd(700n)]]);
          expect((await differenceOf(of))?.dispute_undecided).toBe(false);
          await tell('CLOSED_LOST', 5);
          await closeAll(of);
          await nothingMoves(of, next);
        });

        test('two endings that contradict each other are settled by the same check', async () => {
          const { of, next, reference } = await besideAnother();
          const tell = disputeOf(of, usd(700n));
          await tell('OPENED');
          await tell('CLOSED_LOST');
          await tell('CLOSED_WON', 2);
          await closeAll(of);
          expect((await differenceOf(of))?.dispute_undecided).toBe(true);
          await check(of, [[tell.reference, 'LOST', usd(700n)]]);
          const rest = usd(of.job.price.amountMinor - 700n);
          expect(await differenceOf(of)).toMatchObject({
            dispute_undecided: false,
            owed_back: wire(rest),
          });
          for (const actor of [STAFF, CHECKER]) {
            expect((await refundRefusal(of, usd(1n), actor)).precondition).toBe(
              'SECOND_PERSON_NEEDED',
            );
          }
          await refund(of, rest, 'PAID', OTHER_STAFF);
          await chargeNext(of, next, reference);
        });

        describe('the reports agree, and the provider shows something else', () => {
          /** The dispute was recorded, `stage` ended it, and its items are closed. */
          async function agreed(stage: 'CLOSED_WON' | 'CLOSED_LOST') {
            const made = await besideAnother();
            const tell = disputeOf(made.of);
            await tell('OPENED');
            await tell(stage);
            await closeAll(made.of);
            expect((await differenceOf(made.of))?.dispute_undecided).toBe(false);
            return { ...made, tell };
          }
          const undecided = async (of: Waiting, next: string) => {
            expect(await paymentOf(of.id)).toMatchObject({
              dispute_return: { undecided: true, amount: { amount_minor: 0 } },
              charge_difference: { dispute_undecided: true },
            });
            for (const amount of [usd(1n), of.job.price]) {
              expect((await refundRefusal(of, amount, OTHER_STAFF)).code).toBe(NOT_NOW);
            }
            expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
          };

          test.each([
            ['CLOSED_WON', 'UNKNOWN_DISPUTE'],
            ['CLOSED_WON', 'OPEN'],
            ['CLOSED_WON', 'MISSING_DISPUTE'],
            ['CLOSED_WON', 'NOT_READ'],
            ['CLOSED_LOST', 'OPEN'],
          ] as const)(
            'reported %s, checked %s: nothing is refunded and the newer payment is not charged',
            async (stage, finding) => {
              const { of, next, tell } = await agreed(stage);
              const own = (standing: Standing) => [tell.reference, standing, of.job.price] as const;
              const list = {
                UNKNOWN_DISPUTE: [own('WON'), ['dp_other', 'LOST', of.job.price]] as const,
                OPEN: [own('OPEN')],
                MISSING_DISPUTE: [],
                NOT_READ: null,
              }[finding];
              expect(await check(of, list)).toBe(finding);
              await undecided(of, next);
            },
          );

          test('a check that shows a loss, then a late report: nobody knows until the next check', async () => {
            const { of, next, tell } = await agreed('CLOSED_WON');
            await check(of, [[tell.reference, 'LOST', of.job.price]]);
            expect(await differenceOf(of)).toMatchObject({
              dispute_undecided: false,
              owed_back: { amount_minor: 0 },
            });
            await tell('CLOSED_WON', 5);
            await closeAll(of);
            await undecided(of, next);
          });

          test('whoever only asked for a check does not ask for the refund, also when every report was recorded', async () => {
            const { of, tell } = await agreed('CLOSED_WON');
            await check(of, [[tell.reference, 'WON', of.job.price]]);
            expect((await refundRefusal(of, usd(1n), CHECKER)).precondition).toBe(
              'SECOND_PERSON_NEEDED',
            );
            await refund(of, of.job.price, 'PAID', OTHER_STAFF);
          });
        });

        test('no dispute was reported, or the payment is an ordinary one: there is nothing to ask', async () => {
          const { of, next } = await besideAnother();
          for (const each of [of, { ...of, id: next }]) {
            const { code, details } = await refused(each, () => check(each, []));
            expect({ code, details }).toEqual(notApplicable('NOT_DISPUTED'));
          }
          expect(fake.scripts.listDisputes.callCount).toBe(0);
        });
      });
    });

    test('the job is taken back after the charge was recorded: what it is for changes only once no start can still be on its way', async () => {
      const of = await ended();
      await chargeReported(of);
      await recordCharge(of, of.job.price);
      world.assignmentEnds.set(of.job.serviceRequestId, 'STAFF_TAKEOVER');
      world.assignmentEndedAt.set(of.job.serviceRequestId, world.now);
      const check = () => app.jobs.releaseHolds({ now: world.now });
      const isFor = async () => ({
        work: (await paymentOf(of.id)).charge_difference !== null,
        ended: (await paymentOf(of.id)).unfinished_work_charge !== null,
      });
      later(TAKEN_BACK_SETTLES_MS);
      await check();
      expect(await isFor()).toEqual({ work: true, ended: false });
      later(1);
      await check();
      expect(await isFor()).toEqual({ work: false, ended: true });
    });

    test('the check waits for whoever holds the payment before it corrects what a charge is for', async () => {
      const of = await ended();
      await chargeReported(of);
      await recordCharge(of, of.job.price);
      const view = world.scopes.get(of.job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(of.job.workOrderId, {
        ...view,
        workOrderState: 'CANCELLED',
        workStart: 'STARTED',
      });
      let run: Promise<unknown> | undefined;
      await inTx(async (tx) => {
        await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [of.id]);
        run = app.jobs.releaseHolds({ now: world.now });
        await untilItWaits(tx, run);
      });
      expect(await run).toMatchObject({ outcomes: { charge_corrected: 1 } });
      expect((await paymentOf(of.id)).unfinished_work_charge).not.toBeNull();
    });

    test('two earlier payments were charged: a new card, or the charge of the newer one, waits for both', async () => {
      const of = await ended();
      const second = await ended('DECLINED', of.job);
      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      for (const each of [of, second]) {
        await chargeReported(each);
        await recordCharge(each, of.job.price);
      }
      expect(await statusOf(of)).toMatchObject({
        payment: { id: next },
        charged_beside: [of.id, second.id],
      });
      // one row for the job
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      await refund(of, usd(1n), 'PAID');
      await refund(of, usd(of.job.price.amountMinor - 1n), 'PAID');
      expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
      expect(await payWaits(of)).toEqual([of.job.workOrderId]);
      const tell = disputeOf(second);
      await tell('OPENED');
      expect(await chargeRefused(next)).toBe('CHARGE_REPORTED');
      await tell('CLOSED_LOST');
      await closeAll(second);
      expect(await payWaits(of)).toEqual([]);
      await chargeNext(of, next, reference);
    });

    test.each(['REFUNDED', 'LOST_DISPUTE'] as const)(
      'the newer payment failed: another card is asked for only once all of the earlier charge was given back (%s)',
      async (how) => {
        const of = await ended();
        const second = await waiting('DECLINED', of.job);
        await chargeReported(of);
        await recordCharge(of, of.job.price);
        fake.scripts.getPaymentStatus.script(holdReads(second, 'DECLINED'));
        await look(second);
        await confirm(second);
        const refusal = async () => (await appRejection(newPayment(of.job))).code;
        expect(await statusOf(of)).toMatchObject({
          payment: { id: second.id, state: 'AUTH_FAILED' },
          charged_beside: [of.id],
        });
        expect(await refusal()).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
        if (how === 'REFUNDED') {
          await refund(of, usd(700n), 'PAID');
          expect(await refusal()).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
          await refund(of, usd(of.job.price.amountMinor - 700n), 'PAID');
        } else {
          const tell = disputeOf(of);
          await tell('OPENED');
          expect(await refusal()).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
          await tell('CLOSED_LOST');
          await closeAll(of);
        }
        const next = await newPayment(of.job);
        await chargeNext(of, next, await holdCard(of.job, next));
      },
    );

    test('the newer payment was charged before the earlier charge was found: its payout goes its way, and nobody is told that it waits', async () => {
      await inTx(settleOpenCaptures);
      const of = await ended();
      const next = await newPayment(of.job);
      const reference = await holdCard(of.job, next);
      await chargeNext(of, next, reference);
      await chargeReported(of);
      await recordCharge(of, of.job.price);
      expect(await statusOf(of)).toMatchObject({
        payment: { id: next, state: 'CAPTURED' },
        charged_beside: [of.id],
      });
      const told = async () => {
        expect(await differenceOf(of)).toMatchObject({
          reason: 'OTHER_PAYMENT',
          owed_back: wire(of.job.price),
          other_payment_charged: true,
        });
        expect(await payWaits(of)).toEqual([]);
      };
      await told();
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: reference,
          amount: of.job.price,
          occurredAt: AT,
          processingFee: usd(300n),
        }),
      );
      await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) });
      expect((await paymentOf(next)).payouts).toHaveLength(1);
      expect((await paymentOf(of.id)).payouts).toEqual([]);
      await told();
      // the payout is stopped or failed: that has its own words, and this charge is still not why
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query("UPDATE commerce.payouts SET state = 'FAILED' WHERE payment_id = $1", [
          next,
        ]);
      });
      await told();
      await refund({ id: next }, usd(700n), 'PAID');
      await told();
    });
  });

  test('G-COM-005-60: a second hold of the applied request, told of after the end: an alert on the payment at once, and no new card until two people closed it', async () => {
    const of = await ended();
    const first = (await paymentOf(of.id)).intents.find((i) => i.command === 'AuthorizePayment');
    expect(first?.resolution).toBe('APPLIED');
    const reference = `pi_${randomUUID().slice(0, 12)}`;
    await report({
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: of.job.price,
      occurredAt: AT,
      operationId: first?.operation_id ?? '',
    });
    const alert = async () =>
      (await paymentOf(of.id)).reconciliation_items.find(
        (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.status === 'OPEN',
      );
    expect(await alert()).toBeDefined();
    for (const hours of [1, 2, 30]) {
      await app.jobs.reconcileProviderFacts({
        now: new Date(Date.now() + hours * 3_600_000),
      });
    }
    // the regular check opens no second one without a payment
    const told = await inTx((tx) =>
      tx.query(
        `SELECT i.kind, i.status FROM commerce.reconciliation_items i
           JOIN commerce.provider_events e ON e.id = i.provider_event_id
          WHERE e.provider_object_reference = $1`,
        [reference],
      ),
    );
    expect(told.rows).toEqual([{ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }]);
    const next = async () => holdCard(of.job, await newPayment(of.job));
    expect((await appRejection(next())).details).toMatchObject({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
    const item = await alert();
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.id,
        reconciliationItemId: item?.id,
        reason: 'looked at the provider',
        expectedVersion: item?.version,
      }),
    );
    await next();
  });
});
