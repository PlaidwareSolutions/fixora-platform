import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_INVALID_RESPONSE, PROVIDER_OUTCOME_UNKNOWN } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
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

import type { FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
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
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { askForRelease } from './hold-release.js';

/**
 * G-COM-002-16 and G-COM-002-33: the provider answered a raise or a refund with "pending" and never reported on it.
 * A person asks what its own record shows now; what that settles, a person confirms. While it shows "pending"
 * still, everything goes on waiting.
 */
const WINDOW = 23 * 3_600;
const RAISED = usd(15_000n);
const PART = usd(6_000n);
const AT = new Date('2026-11-27T09:59:58.000Z');

interface Asked {
  readonly operation: 'adjustAuthorization' | 'refund';
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  /** The provider's name of the refund; of a raise, the hold. */
  readonly reference: string;
  readonly ask: FollowUp;
}

describe('a raise or a refund that the provider answered with "pending"', () => {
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
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    // a provider of its own per test: the regular check frees the holds of every payment of its provider
    fake = createScriptedPaymentProvider({ provider: `test-${randomUUID().slice(0, 8)}` });
    app = composeFor(db(), world, fake.providers);
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const requestOf = async (of: Asked) => {
    const found = (await paymentOf(of.id)).intents.find(
      (i) => i.operation_id === of.ask.operationId,
    );
    if (found === undefined) throw new Error('the request is not shown');
    return found;
  };
  const openItems = async (id: string) =>
    (await paymentOf(id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind);
  const age = (of: Asked, seconds = WINDOW + 1) =>
    inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));
  const refusalOf = async (act: Promise<unknown>) => (await appRejection(act)).details;
  const answered = (status: 'SUCCEEDED' | 'PENDING', reference: string, amount: Money) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });

  async function askFor(
    command: 'authorizePayment' | 'adjustAuthorization' | 'capturePayment' | 'refundPayment',
    { job, id }: { readonly job: Job; readonly id: string },
    actor = STAFF,
  ) {
    const of = { paymentId: id, expectedVersion: (await paymentOf(id)).version };
    return followUpOf(
      await inTx((tx) => {
        switch (command) {
          case 'authorizePayment':
            return app.commands.authorizePayment(tx, {
              ...of,
              actor: person(job.payerUserId),
              paymentMethodReference: 'pm_test_1',
            });
          case 'adjustAuthorization':
            return app.commands.adjustAuthorization(tx, { ...of, actor: person(job.payerUserId) });
          case 'capturePayment':
            return app.commands.capturePayment(tx, { ...of, actor: person(actor), reason: 'done' });
          case 'refundPayment':
            return app.commands.refundPayment(tx, {
              ...of,
              actor: person(actor),
              amount: { amount_minor: Number(PART.amountMinor), currency: 'USD' },
              reason: 'the customer gets it back',
            });
        }
      }),
    );
  }

  /** A request that the provider took, and answered with "pending"; or one with another first answer. */
  async function pending(
    operation: Asked['operation'],
    answer: 'PENDING' | 'LOST' | 'DECLINED' = 'PENDING',
  ) {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const created = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const { id } = created.data.payment;
    fake.scripts.authorize.script(answered('SUCCEEDED', hold, job.price));
    await app.providerCalls.advance(await askFor('authorizePayment', { job, id }));
    let ask: FollowUp;
    let reference = hold;
    if (operation === 'refund') {
      fake.scripts.capture.script(answered('SUCCEEDED', hold, job.price));
      await app.providerCalls.advance(await askFor('capturePayment', { job, id }));
      reference = `re_${randomUUID().slice(0, 12)}`;
      ask = await askFor('refundPayment', { job, id });
    } else {
      approveChange(world, job, RAISED);
      ask = await askFor('adjustAuthorization', { job, id });
    }
    fake.scripts[operation].script(
      answer === 'LOST'
        ? scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation, fake.providers.provider)
        : answer === 'DECLINED'
          ? succeed({
              status: 'DECLINED' as const,
              providerReference: null,
              amount: null,
              occurredAt: AT,
            })
          : answered('PENDING', reference, operation === 'refund' ? PART : RAISED),
    );
    await app.providerCalls.advance(ask);
    const of: Asked = { operation, job, id, hold, reference, ask };
    // no answer can come any more
    await age(of, 300);
    return of;
  }

  const refundIs = (
    of: Asked,
    status: 'SUCCEEDED' | 'PENDING' | 'DECLINED',
    amount: Money | null = PART,
  ) =>
    succeed({
      found: true as const,
      subject: 'REFUND' as const,
      status,
      providerReference: of.reference,
      amount,
      occurredAt: AT,
    });
  const held = (amount: Money, raisedBy?: string) =>
    succeed({
      found: false as const,
      holdStands: true as const,
      heldAmount: amount,
      ...(raisedBy === undefined ? {} : { raisedBy }),
    });
  const holdGone = (of: Asked) =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status: 'DECLINED' as const,
      providerReference: of.hold,
      amount: null,
      occurredAt: AT,
    });

  async function reconcile(
    of: Asked,
    action: 'READ' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN',
    actor: string,
    providerReadId?: string,
  ) {
    const { version } = await paymentOf(of.id);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action,
        reason: 'what became of it',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  }

  const listOf = (of: Asked, status: 'SUCCEEDED' | 'PENDING' | 'DECLINED', amount = PART) =>
    succeed({
      complete: true as const,
      refunds: [{ providerReference: of.reference, status, amount }],
    });

  /** One person's question, answered in this order. Every answer is used, and nothing else is asked. */
  async function look(of: Asked, shows: readonly unknown[], actor = STAFF) {
    fake.scripts.getPaymentStatus.script(...(shows as never[]));
    const sent = fake.scripts[of.operation].callCount;
    const before = fake.scripts.getPaymentStatus.callCount;
    const outcome = await app.providerCalls.advance(
      followUpOf(await reconcile(of, 'READ', actor)),
      {
        resolverUserId: actor,
      },
    );
    expect(fake.scripts[of.operation].callCount).toBe(sent);
    expect(fake.scripts.getPaymentStatus.callCount - before).toBe(shows.length);
    return outcome;
  }
  const lookRefund = (of: Asked, status: 'SUCCEEDED' | 'PENDING' | 'DECLINED', amount?: Money) => {
    fake.scripts.listRefunds.script(listOf(of, status, amount));
    return look(of, [refundIs(of, status, amount)]);
  };
  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(of, 'CONFIRM', actor, (await requestOf(of)).provider_read?.id);

  async function report(data: Omit<Parameters<typeof paymentWebhookData>[0], 'occurredAt'>) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({ ...data, occurredAt: AT }),
    );
    await inTx(async (tx) => {
      await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
    });
  }

  describe('a refund', () => {
    test('it was paid: one person confirms that, and the late report changes nothing', async () => {
      const of = await pending('refund');
      expect(await lookRefund(of, 'SUCCEEDED')).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      // by the name that the provider gave it in its answer
      expect(fake.sentInputs('getPaymentStatus').at(-1)).toEqual({
        subject: 'REFUND',
        providerReference: of.reference,
      });
      expect((await requestOf(of)).resolution).toBeNull();
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
      expect((await paymentOf(of.id)).refunds).toMatchObject([
        { status: 'COMPLETED', amount: { amount_minor: Number(PART.amountMinor) } },
      ]);
      expect(await openItems(of.id)).toEqual([]);
      const { version } = await paymentOf(of.id);
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: of.reference,
        amount: PART,
        operationId: of.ask.operationId,
      });
      const after = await paymentOf(of.id);
      expect(after.version).toBe(version);
      expect(after.refunds).toHaveLength(1);
      expect(await openItems(of.id)).toEqual([]);
    });

    test('it was paid, and no report ever comes: the rest can be given back', async () => {
      const of = await pending('refund');
      await lookRefund(of, 'SUCCEEDED');
      await confirm(of);
      const next = await askFor('refundPayment', of, OTHER_STAFF);
      fake.scripts.refund.script(answered('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, PART));
      expect(await app.providerCalls.advance(next)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(of.id)).refunds).toMatchObject([
        { status: 'COMPLETED' },
        { status: 'COMPLETED' },
      ]);
    });

    test('it failed: a person confirms that, then two people see that nothing was paid, and it is asked for again', async () => {
      const of = await pending('refund');
      expect(await lookRefund(of, 'DECLINED')).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      // nothing was settled by the question alone
      expect((await requestOf(of)).resolution).toBeNull();
      await appRejection(askFor('refundPayment', of, OTHER_STAFF));
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
      expect((await requestOf(of)).resolution).toBe('RECONCILIATION');
      expect(await openItems(of.id)).toEqual(['PROVIDER_DECLINED']);
      // the provider's own report comes late and says the same
      await report({
        subject: 'REFUND',
        outcome: 'DECLINED',
        providerReference: of.reference,
        amount: PART,
        operationId: of.ask.operationId,
      });
      expect(await openItems(of.id)).toEqual(['PROVIDER_DECLINED']);

      // from here it goes as after a report that says so: two people see that nothing was paid
      await age(of);
      fake.scripts.listRefunds.script(listOf(of, 'DECLINED'), listOf(of, 'DECLINED'));
      await look(of, [refundIs(of, 'DECLINED'), refundIs(of, 'DECLINED')]);
      const read = (await requestOf(of)).not_taken?.read?.id;
      await reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read);
      expect((await paymentOf(of.id)).refunds).toMatchObject([
        { status: 'REQUESTED', not_paid: 'OWED' },
      ]);
      const ask = await askFor('refundPayment', of, STAFF);
      fake.scripts.refund.script(answered('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, PART));
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
    });

    test.each([
      ['still pending', (of: Asked) => refundIs(of, 'PENDING')],
      ['not found', () => succeed({ found: false as const })],
      [
        'unreadable',
        () =>
          scriptedFailure(PROVIDER_INVALID_RESPONSE, 'getPaymentStatus', fake.providers.provider),
      ],
    ])('%s: it goes on waiting, and nothing can be confirmed', async (_, shows) => {
      const of = await pending('refund');
      fake.scripts.listRefunds.script(listOf(of, 'PENDING'));
      expect(await look(of, [shows(of)])).toEqual({ kind: 'WAITING', reason: 'PENDING' });
      const request = await requestOf(of);
      expect(request).toMatchObject({ resolution: null, provider_read: { found: 'NOTHING' } });
      expect(await openItems(of.id)).toEqual([]);
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      await appRejection(askFor('refundPayment', of, OTHER_STAFF));
      // and later it was paid
      await lookRefund(of, 'SUCCEEDED');
      await confirm(of);
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
      expect(await openItems(of.id)).toEqual([]);
    });

    test('reported as paid after the read that showed it as failed: nobody confirms "failed"', async () => {
      const of = await pending('refund');
      await lookRefund(of, 'DECLINED');
      const read = (await requestOf(of)).provider_read?.id;
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: of.reference,
        amount: PART,
        operationId: of.ask.operationId,
      });
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
      await appRejection(reconcile(of, 'CONFIRM', OTHER_STAFF, read));
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
    });

    test.each(['BEFORE', 'AFTER'] as const)(
      'reported as paid under another name %s the read that showed it as failed: nobody confirms "failed"',
      async (when) => {
        const of = await pending('refund');
        const paid = () =>
          report({
            subject: 'REFUND',
            outcome: 'CONFIRMED',
            providerReference: `re_${randomUUID().slice(0, 12)}`,
            amount: PART,
            operationId: of.ask.operationId,
          });
        if (when === 'BEFORE') await paid();
        await lookRefund(of, 'DECLINED');
        const read = (await requestOf(of)).provider_read?.id;
        if (when === 'AFTER') await paid();
        expect(await refusalOf(reconcile(of, 'CONFIRM', OTHER_STAFF, read))).toEqual({
          reason: 'REPORT_DISAGREES',
        });
        expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'REQUESTED' }]);
      },
    );

    test('failed, beside a refund by hand that the list shows: the difference stays open after "failed" is confirmed', async () => {
      const of = await pending('refund');
      const byHand = { providerReference: `re_${randomUUID().slice(0, 12)}`, amount: PART };
      fake.scripts.listRefunds.script(
        succeed({
          complete: true as const,
          refunds: [
            { providerReference: of.reference, status: 'DECLINED' as const, amount: PART },
            { ...byHand, status: 'SUCCEEDED' as const },
          ],
        }),
      );
      await look(of, [refundIs(of, 'DECLINED')]);
      expect(await openItems(of.id)).toContain('PROVIDER_ANSWER_CONFLICT');
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
      expect([...(await openItems(of.id))].sort()).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
        'PROVIDER_DECLINED',
      ]);
    });

    test('paid for another amount: two people confirm that', async () => {
      const of = await pending('refund');
      const other = usd(5_000n);
      await lookRefund(of, 'SUCCEEDED', other);
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      await confirm(of);
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
      expect((await requestOf(of)).resolution).toBe('APPLIED');
    });
  });

  describe('a raise', () => {
    const conflicts = async (of: Asked) => openItems(of.id);

    test.each(['PENDING', 'LOST'] as const)(
      '%s, and the hold keeps the new amount: a person confirms the raise once, and the late report changes nothing',
      async (answer) => {
        const of = await pending('adjustAuthorization', answer);
        // a lost answer is asked about by its id first
        const byId = answer === 'LOST' ? [succeed({ found: false as const })] : [];
        expect(await look(of, [...byId, held(RAISED, of.ask.operationId)])).toMatchObject({
          reconciliationKind: 'CONFIRMATION_REQUIRED',
        });
        expect((await requestOf(of)).resolution).toBeNull();
        expect((await paymentOf(of.id)).authorizations).toHaveLength(1);
        const read = (await requestOf(of)).provider_read?.id;
        expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
        const raised = await paymentOf(of.id);
        expect(raised.authorizations.map((a) => a.amount.amount_minor)).toEqual([
          Number(of.job.price.amountMinor),
          Number(RAISED.amountMinor),
        ]);
        expect(await conflicts(of)).toEqual([]);

        // the same read again, by a colleague
        await appRejection(reconcile(of, 'CONFIRM', STAFF, read));
        // and the report that comes after all
        await report({
          subject: 'AUTHORIZATION_ADJUSTMENT',
          outcome: 'CONFIRMED',
          providerReference: of.hold,
          amount: RAISED,
          operationId: of.ask.operationId,
        });
        const after = await paymentOf(of.id);
        expect(after.version).toBe(raised.version);
        expect(after.authorizations).toHaveLength(2);
        expect(await conflicts(of)).toEqual([]);

        // nothing is left to ask about it
        await appRejection(reconcile(of, 'READ', STAFF));

        // the raised hold is charged as any other
        fake.scripts.capture.script(answered('SUCCEEDED', of.hold, RAISED));
        expect(await app.providerCalls.advance(await askFor('capturePayment', of))).toMatchObject({
          kind: 'APPLIED',
        });
      },
    );

    test.each(['the work is done', 'the job is cancelled'] as const)(
      'confirmed, no report ever comes, and %s: nothing is in the way',
      async (what) => {
        const of = await pending('adjustAuthorization');
        await look(of, [held(RAISED, of.ask.operationId)]);
        await confirm(of);
        if (what === 'the work is done') {
          fake.scripts.capture.script(answered('SUCCEEDED', of.hold, RAISED));
          const ask = await askFor('capturePayment', of);
          expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
          return;
        }
        const scope = world.scopes.get(of.job.workOrderId);
        if (scope === undefined) throw new Error('no job');
        world.scopes.set(of.job.workOrderId, {
          ...scope,
          workOrderState: 'CANCELLED',
          workStart: 'NOT_STARTED',
        });
        fake.scripts.releaseAuthorization.script(
          succeed({
            status: 'SUCCEEDED' as const,
            providerReference: of.hold,
            amount: RAISED,
            occurredAt: AT,
            holdAlreadyEnded: false,
          } as never),
        );
        await app.jobs.releaseHolds({ now: world.now });
        expect(fake.sentInputs('releaseAuthorization')).toMatchObject([
          { authorizationReference: of.hold },
        ]);
        expect(await paymentOf(of.id)).toMatchObject({ hold_release: 'RELEASED' });
      },
    );

    test('the report comes between the read and the confirmation: the raise is recorded once', async () => {
      const of = await pending('adjustAuthorization');
      await look(of, [held(RAISED, of.ask.operationId)]);
      const read = (await requestOf(of)).provider_read?.id;
      await report({
        subject: 'AUTHORIZATION_ADJUSTMENT',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: RAISED,
        operationId: of.ask.operationId,
      });
      await appRejection(reconcile(of, 'CONFIRM', OTHER_STAFF, read));
      expect((await paymentOf(of.id)).authorizations).toHaveLength(2);
    });

    const reportRaise = (
      of: Asked,
      outcome: 'CONFIRMED' | 'DECLINED',
      amount: Money,
      operationId: string | null = of.ask.operationId,
    ) =>
      report({
        subject: 'AUTHORIZATION_ADJUSTMENT',
        outcome,
        providerReference: of.hold,
        amount,
        operationId,
      });

    test.each(['BEFORE', 'AFTER'] as const)(
      'a report that names only the hold tells of another raised amount %s the read: nobody confirms the asked one',
      async (when) => {
        const of = await pending('adjustAuthorization');
        const other = () => reportRaise(of, 'CONFIRMED', usd(RAISED.amountMinor - 1n), null);
        if (when === 'BEFORE') await other();
        await look(of, [held(RAISED, of.ask.operationId)]);
        if (when === 'AFTER') await other();
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
        expect((await paymentOf(of.id)).authorizations).toHaveLength(1);
      },
    );

    test('confirmed, and reported as refused after all: no further raise is asked for', async () => {
      const of = await pending('adjustAuthorization');
      await look(of, [held(RAISED, of.ask.operationId)]);
      await confirm(of);
      await reportRaise(of, 'DECLINED', RAISED);
      approveChange(world, of.job, usd(RAISED.amountMinor + 1_000n));
      expect(await refusalOf(askFor('adjustAuthorization', of))).toEqual({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
    });

    test('the hold keeps the old amount: that proves nothing while it is pending', async () => {
      const of = await pending('adjustAuthorization');
      await age(of);
      const old = held(of.job.price);
      expect(await look(of, [old, old])).toEqual({ kind: 'WAITING', reason: 'PENDING' });
      expect(await requestOf(of)).toMatchObject({
        resolution: null,
        provider_read: { found: 'NOTHING' },
        not_taken: { read: { nothing_taken: false } },
      });
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      const notTaken = (await requestOf(of)).not_taken?.read?.id;
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, notTaken))).toEqual({
        reason: 'NOTHING_TO_CONFIRM',
      });
      await appRejection(askFor('capturePayment', of));
      // and an amount that is neither the old one nor the new one
      const other = held(usd(RAISED.amountMinor - 1n));
      expect(await look(of, [other, other])).toEqual({ kind: 'WAITING', reason: 'PENDING' });
    });

    test.each(['PENDING', 'LOST'] as const)(
      '%s, and the hold keeps the new amount without naming this raise: nothing can be confirmed or ended',
      async (answer) => {
        const of = await pending('adjustAuthorization', answer);
        await age(of);
        const byId = answer === 'LOST' ? [succeed({ found: false as const })] : [];
        for (const raisedBy of [undefined, randomUUID()]) {
          const shown = held(RAISED, raisedBy);
          await look(of, [...byId, shown, shown]);
          expect(await requestOf(of)).toMatchObject({
            resolution: null,
            provider_read: { found: 'NOTHING' },
            not_taken: { read: { nothing_taken: false } },
          });
          expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
        }
        expect((await paymentOf(of.id)).authorizations).toHaveLength(1);
      },
    );

    test('its answer was lost, and the hold names it but keeps the old amount: nobody can end it as never made', async () => {
      const of = await pending('adjustAuthorization', 'LOST');
      await age(of);
      const shown = held(of.job.price, of.ask.operationId);
      await look(of, [succeed({ found: false as const }), shown, shown]);
      const request = await requestOf(of);
      expect(request).toMatchObject({
        provider_read: { found: 'NOTHING' },
        not_taken: { read: { nothing_taken: false } },
      });
      expect(
        await refusalOf(
          reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, request.not_taken?.read?.id),
        ),
      ).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    });

    test('the hold is gone and was never charged: two people end it, and its payment', async () => {
      const of = await pending('adjustAuthorization');
      // shown as raised first, and nobody confirmed that before the hold ended
      await look(of, [held(RAISED, of.ask.operationId)]);
      await age(of);
      await look(of, [holdGone(of), holdGone(of)]);
      const { not_taken: shown } = await requestOf(of);
      expect(shown?.read).toMatchObject({ nothing_taken: true, hold_gone: true });
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', STAFF, shown?.read?.id))).toEqual({
        reason: 'SECOND_PERSON_NEEDED',
      });
      const ended = await reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, shown?.read?.id);
      expect(ended.data).toMatchObject({ payment: { state: 'AUTH_FAILED' } });
      expect(await conflicts(of)).toEqual([]);
    });
  });

  describe('a refund whose request had ended without a name of the provider', () => {
    test.each([
      ['SUCCEEDED', 'COMPLETED'],
      ['DECLINED', 'REQUESTED'],
    ] as const)(
      'shown as pending once and then not found by its request, it is asked for by the name it had: %s',
      async (status, ends) => {
        const of = await pending('refund', 'DECLINED');
        expect((await requestOf(of)).resolution).toBe('RECONCILIATION');
        await lookRefund(of, 'PENDING');
        const waits = async () =>
          (await paymentOf(of.id)).reconciliation_items.find(
            (i) => i.kind === 'CONFIRMATION_REQUIRED' && i.status === 'OPEN',
          );
        expect(await waits()).toBeDefined();
        const reads = fake.sentInputs('getPaymentStatus').length;
        fake.scripts.listRefunds.script(listOf(of, status));
        await look(of, [succeed({ found: false as const }), refundIs(of, status)]);
        expect(fake.sentInputs('getPaymentStatus').slice(reads)).toMatchObject([
          { subject: 'REFUND', operationId: of.ask.operationId },
          { subject: 'REFUND', providerReference: of.reference },
        ]);
        expect((await requestOf(of)).provider_read).toMatchObject({ found: status });
        if (status === 'SUCCEEDED') {
          await confirm(of);
          expect(await openItems(of.id)).toEqual([]);
        } else {
          // the provider's record is clear, so a person can close the item that held everything back
          const item = await waits();
          await inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(OTHER_STAFF),
              paymentId: of.id,
              reconciliationItemId: item?.id,
              reason: 'the provider shows that it failed',
              expectedVersion: item?.version,
            }),
          );
          expect(await waits()).toBeUndefined();
        }
        expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: ends }]);
      },
    );
  });

  /**
   * What this does not end yet (G-COM-005-44). The provider answers a card's hold, charge or release at once, so
   * "pending" is unusual for them. If it happens and no report follows, staff see an item and nothing else moves.
   */
  describe('a hold, a new hold, a charge or a release that was answered with "pending"', () => {
    test.each([
      ['authorize', 'AUTHORIZATION_PENDING'],
      ['replaceAuthorization', 'AUTHORIZED'],
      ['capture', 'CAPTURE_PENDING'],
      // staff see the hold until it is freed
      ['releaseAuthorization', 'AUTHORIZED'],
    ] as const)('%s: nobody can end it, and a person is told', async (operation, state) => {
      if (operation === 'replaceAuthorization') {
        fake = createScriptedPaymentProvider({ raisesHolds: false });
        app = composeFor(db(), world, fake.providers);
      }
      const job = seedJob(world);
      const hold = `pi_${randomUUID().slice(0, 12)}`;
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const created = await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      );
      const { id } = created.data.payment;
      let ask = await askFor('authorizePayment', { job, id });
      let amount: Money = job.price;
      if (operation !== 'authorize') {
        fake.scripts.authorize.script(answered('SUCCEEDED', hold, job.price));
        await app.providerCalls.advance(ask);
      }
      if (operation === 'capture') ask = await askFor('capturePayment', { job, id });
      if (operation === 'replaceAuthorization') {
        approveChange(world, job, RAISED);
        amount = RAISED;
        const { version } = await paymentOf(id);
        ask = followUpOf(
          await inTx((tx) =>
            app.commands.adjustAuthorization(tx, {
              actor: person(job.payerUserId),
              paymentId: id,
              expectedVersion: version,
              scopeVersionId: world.scopes.get(job.workOrderId)?.current?.scopeVersionId,
            }),
          ),
        );
      }
      if (operation === 'releaseAuthorization') {
        const scope = world.scopes.get(job.workOrderId);
        if (scope === undefined) throw new Error('no job');
        world.scopes.set(job.workOrderId, {
          ...scope,
          workOrderState: 'CANCELLED',
          workStart: 'NOT_STARTED',
        });
        const asked = await inTx((tx) =>
          askForRelease(runtimeFor(db(), world, fake.providers), tx, id, {
            type: 'system',
            id: COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'],
          }),
        );
        if (asked.kind !== 'ASKED') throw new Error(asked.kind);
        ask = { ...ask, operationId: asked.operationId, read: false };
      }
      const name = operation === 'replaceAuthorization' ? `${hold}_new` : hold;
      fake.scripts[operation].script(answered('PENDING', name, amount));
      await app.providerCalls.advance(ask);
      expect(fake.scripts[operation].callCount).toBe(1);
      await inTx((tx) => ageTestPaymentCall(tx, ask.operationId, WINDOW + 1));
      const now = sweepLater();
      await app.jobs.reconcilePayments({ now, batch: 1000 });
      await app.jobs.reconcileProviderFacts({ now, factBatch: 1000, intentBatch: 1000 });
      const decide = async (action: 'READ' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN') => {
        const { version } = await paymentOf(id);
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: id,
            operationId: ask.operationId,
            action,
            reason: 'what became of it',
            expectedVersion: version,
            ...(action === 'READ' ? {} : { providerReadId: randomUUID() }),
          }),
        );
      };
      const reads = fake.scripts.getPaymentStatus.callCount;
      const outcome = await app.providerCalls.advance(followUpOf(await decide('READ')), {
        resolverUserId: STAFF,
      });
      expect(outcome).toMatchObject({ kind: 'WAITING' });
      // the provider is not even asked
      expect(fake.scripts.getPaymentStatus.callCount).toBe(reads);
      for (const action of ['CONFIRM', 'CONFIRM_NOT_TAKEN'] as const) {
        expect(await refusalOf(decide(action))).toBeDefined();
      }
      const after = await paymentOf(id);
      expect(after.state).toBe(state);
      const request = await inTx((tx) =>
        runtimeFor(db(), world, fake.providers).intents.lockIntent(tx, ask.operationId),
      );
      expect(request?.resolution).toBeNull();
      expect(await openItems(id)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
    });
  });
});
