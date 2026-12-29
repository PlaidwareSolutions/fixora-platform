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
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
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
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
} from './application.test-support.js';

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

  async function waiting(how: How): Promise<Waiting> {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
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
      app.commands.resolveReconciliationItem(tx, {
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
  async function report(data: Parameters<typeof paymentWebhookData>[0]) {
    const verified = await verifiedPaymentWebhook(`evt_${randomUUID()}`, paymentWebhookData(data));
    await inTx(async (tx) => {
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, delivery);
    });
  }
  async function ended(how: Exclude<How, 'NEVER_SENT'> = 'DECLINED'): Promise<Waiting> {
    const of = await waiting(how);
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
        app.commands.resolveReconciliationItem(tx, {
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
    async function refund(of: Pick<Waiting, 'id'>, amount: Money, result: 'PAID' | 'LOST') {
      const { version } = await paymentOf(of.id);
      const asked = followUpOf(
        await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId: of.id,
            expectedVersion: version,
            amount: { amount_minor: Number(amount.amountMinor), currency: 'USD' },
            reason: 'this charge is owed back',
          }),
        ),
      );
      fake.scripts.refund.script(
        result === 'PAID'
          ? answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, amount)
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
        await new Promise((done) => setTimeout(done, 300));
      });
      expect(await recording).toMatchObject({ code: 'COMMERCE_LIVE_PAYMENT_EXISTS' });
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      await confirmed();
      expect((await paymentOf(of.id)).charge_difference?.reason).toBe('OTHER_PAYMENT');
    });
  });
});
