import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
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
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  type World,
  KINDS_OF_A_PAYMENT,
  peopleAskedFor,
  putAway,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  seedJob,
  seedProfile,
  usd,
  type TestApplication,
  runtimeFor,
} from './application.test-support.js';
import { whileWaiting } from './waiting-request.test-support.js';

/**
 * An alert that money may be in the wrong place, which one person cannot click away (FIX-COM-005 box 4;
 * `docs/implementation/FIX-COM-005-alerts-plan.md`): one person states how it ended at the provider, ANOTHER one
 * confirms. It moves no money and lifts nothing. $125.50 were charged. Test amounts and references only.
 */
const AT = new Date('2026-12-28T09:59:58.000Z');
const FIFTY = usd(5_000n);
const SIXTY = usd(6_000n);
/** Two staff members who had no part in the money. */
const THIRD: string = randomUUID();
const FOURTH: string = randomUUID();

type Status = 'SUCCEEDED' | 'DECLINED' | 'PENDING';
interface Shown {
  readonly providerReference: string;
  readonly status: Status;
  readonly amount: Money;
}
interface Asked {
  readonly paymentId: string;
  readonly refundId: string;
  readonly ask: FollowUp;
  readonly reference: string;
}
interface Item {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly status: string;
}

describe('an alert about money needs two people', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: TestApplication;
  let appended: CommerceOutboxEventInput[] = [];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  beforeEach(() => {
    world = newWorld();
    // a provider of its own for each test: a report that names no request counts for the whole provider
    fake = createScriptedPaymentProvider({ provider: `scripted-${randomUUID().slice(0, 8)}` });
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const answer = (status: Status, reference: string | null, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const sent = () => fake.scripts.refund.callCount;
  const openKinds = async (id: string) =>
    (await paymentOf(id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind)
      .sort();

  async function askRefund(paymentId: string, actor = STAFF, minor = 5_000): Promise<Asked> {
    const { version } = await paymentOf(paymentId);
    const refund = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(actor),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: minor, currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return {
      paymentId,
      refundId: String(refund.data.refund_id),
      ask: followUpOf(refund),
      reference: `re_${randomUUID().slice(0, 12)}`,
    };
  }
  /** A payment whose homeowner asked for a hold, and what the provider answered. */
  async function heldBy(answered: 'YES' | 'NEVER_TAKEN') {
    const job = seedJob(world);
    const charge = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(
      answered === 'YES'
        ? answer('SUCCEEDED', charge, job.price)
        : scriptedFailure(PROVIDER_REJECTED, 'authorize'),
    );
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    return { paymentId: payment.id, charge, price: job.price };
  }
  async function askCharge(paymentId: string): Promise<FollowUp> {
    const { version } = await paymentOf(paymentId);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    );
  }
  async function captured(): Promise<string> {
    const { paymentId, charge, price } = await heldBy('YES');
    fake.scripts.capture.script(answer('SUCCEEDED', charge, price));
    const ask = await askCharge(paymentId);
    expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
    return paymentId;
  }

  async function report(data: Parameters<typeof paymentWebhookData>[0]): Promise<void> {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      return app.providerWebhooks.record(tx, delivery);
    });
  }
  const reported = (of: Asked, outcome: 'CONFIRMED' | 'DECLINED', amount: Money | null) =>
    report({
      subject: 'REFUND',
      outcome,
      providerReference: of.reference,
      amount,
      occurredAt: AT,
      operationId: of.ask.operationId,
    });

  const listed = (...refunds: Shown[]) => succeed({ complete: true, refunds });
  const shown = (providerReference: string, status: Status, amount = FIFTY): Shown => ({
    providerReference,
    status,
    amount,
  });
  /** A staff member asks the provider for every refund of the payment, and it shows these. */
  async function look(
    of: Asked,
    refunds: readonly Shown[] | 'NOT_WHOLE',
    amount = FIFTY,
    status: Status = 'SUCCEEDED',
  ) {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status,
        providerReference: of.reference,
        amount,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(
      refunds === 'NOT_WHOLE' ? succeed({ complete: false }) : listed(...refunds),
    );
    const { version } = await paymentOf(of.paymentId);
    const read = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'READ',
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );
    return app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
  }
  const openItem = async (paymentId: string, kind = 'PROVIDER_ANSWER_CONFLICT') => {
    const found = (await paymentOf(paymentId)).reconciliation_items.find(
      (i) => i.status === 'OPEN' && i.kind === kind,
    );
    if (found === undefined) throw new Error(`no open item ${kind}`);
    return found;
  };
  /** STAFF asked for $50 and the provider paid it; later it tells of $60 under the same request. */
  async function paidOtherwise(): Promise<Asked> {
    const of = await askRefund(await captured());
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({ kind: 'APPLIED' });
    await reported(of, 'CONFIRMED', SIXTY);
    expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    return of;
  }

  /**
   * The same, and the provider's list was seen with a second refund before: that list is then asked for again.
   * $60 were asked for and $50 were paid, which two people confirmed.
   */
  async function listDiffered(): Promise<Asked> {
    const of = await askRefund(await captured(), STAFF, 6_000);
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
    await app.providerCalls.advance(of.ask);
    await look(of, [shown(of.reference, 'SUCCEEDED'), shown('re_second', 'SUCCEEDED')]);
    const payment = await paymentOf(of.paymentId);
    await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'CONFIRM',
        reason: 'the provider shows it',
        expectedVersion: payment.version,
        providerReadId: payment.intents.find((i) => i.operation_id === of.ask.operationId)
          ?.provider_read?.id,
      }),
    );
    await reported(of, 'CONFIRMED', SIXTY);
    return of;
  }

  const FOUND = 'EXTRA_MONEY_CAME_BACK';
  const settle = (item: Item, actor: string, more: Record<string, unknown>) =>
    inTx((tx) =>
      app.commands.settleReconciliationItemOutside(tx, {
        actor: person(actor),
        reconciliationItemId: item.id,
        reason: 'looked at both at the provider',
        expectedVersion: item.version,
        action: 'STATE',
        ...more,
      }),
    );
  const state = async (item: Item, actor = THIRD, finding = FOUND): Promise<string> => {
    const done = await settle(item, actor, { finding });
    const statement = done.data.reconciliation_item.statement;
    expect(done.data.reconciliation_item).toMatchObject({ status: 'OPEN', version: item.version });
    expect(statement).toMatchObject({ finding });
    return String(statement?.id);
  };
  const confirm = (item: Item, statementId: string, actor = FOURTH) =>
    settle(item, actor, { action: 'CONFIRM', statementId });
  const withdraw = (item: Item, statementId: string, actor = THIRD) =>
    settle(item, actor, { action: 'WITHDRAW', statementId });
  const closeAlone = (paymentId: string, item: Item, actor = THIRD) =>
    inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(actor),
        paymentId,
        reconciliationItemId: item.id,
        reason: 'looked at it',
        expectedVersion: item.version,
      }),
    );
  const why = async (work: Promise<unknown>) =>
    ((await appRejection(work)).details as { readonly reason?: string } | undefined)?.reason;
  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const sweep = () =>
    app.jobs.reconcileProviderFacts({
      now: new Date(world.now.getTime() + 11 * 60_000),
      factBatch: 1000,
    });
  /** The open item, as listed, about a record at the provider that no payment has. */
  const looseItem = async (providerReference: string) => {
    const { items } = await app.queries.listReconciliationItems('OPEN');
    const found = items.find((i) => i.provider_record?.reference === providerReference);
    if (found === undefined) throw new Error('not listed');
    return found;
  };
  const statusesOf = async (item: Item) =>
    (
      await rows<{ status: string }>(
        'SELECT status FROM commerce.item_settlements WHERE reconciliation_item_id = $1 ORDER BY created_at, id',
        [item.id],
      )
    ).map((row) => row.status);
  /** An item of this kind about the request, as one that was opened before this rule existed. */
  const itemAbout = async (paymentId: string, kind: string, operationId: string) => {
    const id = randomUUID();
    await inTx(async (tx) => {
      await reconciliationRepository.createReconciliationItem(tx, {
        id,
        kind,
        paymentId,
        difference: usd(0n),
        detectedAt: world.now,
      });
      await reconciliationRepository.recordItemOperation(tx, id, operationId);
    });
    const found = (await paymentOf(paymentId)).reconciliation_items.find((i) => i.id === id);
    if (found === undefined) throw new Error('the item is not shown');
    return found;
  };
  const operationOf = async (paymentId: string, command: string) => {
    const found = (await paymentOf(paymentId)).intents.find((i) => i.command === command);
    if (found === undefined) throw new Error(`no request ${command}`);
    return found.operation_id;
  };

  describe('the two steps', () => {
    test('one person states it, another confirms: the item is closed, and no money, state or block moved', async () => {
      const of = await paidOtherwise();
      const before = await paymentOf(of.paymentId);
      const item = await openItem(of.paymentId);
      expect(item.outside).toEqual({ statement: null });
      expect(await why(closeAlone(of.paymentId, item))).toBe('OUTSIDE_NEEDS_TWO');
      expect(await paymentOf(of.paymentId)).toEqual(before);

      const calls = sent();
      const id = await state(item);
      expect((await openItem(of.paymentId)).outside).toMatchObject({
        statement: { id, finding: FOUND, stands: true },
      });
      // stating it is no closing, and alone nobody goes further
      expect(await why(closeAlone(of.paymentId, item, FOURTH))).toBe('OUTSIDE_NEEDS_TWO');
      expect(await why(confirm(item, id, THIRD))).toBe('SECOND_PERSON_NEEDED');
      expect(await why(state(item, FOURTH))).toBe('ALREADY_STATED');

      expect((await confirm(item, id)).data.reconciliation_item).toMatchObject({
        status: 'RESOLVED',
        statement: null,
      });
      const after = await paymentOf(of.paymentId);
      const closed = after.reconciliation_items.find((i) => i.id === item.id);
      expect(closed).toMatchObject({ status: 'RESOLVED', resolved_by_user_id: FOURTH });
      expect(closed).not.toHaveProperty('outside');
      expect([after.state, after.version, after.refunds, after.requests]).toEqual([
        before.state,
        before.version,
        before.refunds,
        before.requests,
      ]);
      expect(sent()).toBe(calls);
      expect((await appRejection(confirm(item, id))).code).toBe('VERSION_CONFLICT');
      expect(await statusesOf(item)).toEqual(['CONFIRMED']);

      const audited = async (actorId: string) =>
        (await readAuditEvents(db(), { actorId })).filter(
          (row) => (row.after_summary as { settlement_id?: string }).settlement_id === id,
        );
      expect(await audited(THIRD)).toMatchObject([
        {
          action: 'payment.reconciliation-item.state-outside',
          after_summary: { settlement_id: id, settled_outside: FOUND, stated_by_user_id: THIRD },
        },
      ]);
      expect(await audited(FOURTH)).toMatchObject([
        {
          action: 'payment.reconciliation-item.resolve',
          after_summary: { settlement_id: id, settled_outside: FOUND, stated_by_user_id: THIRD },
        },
      ]);
    });

    test('whoever asked for the money may state it, and never confirms it', async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const first = await state(item);
      expect(await why(confirm(item, first, STAFF))).toBe('OWN_ACT');
      // with only these two people the item still ends: they change places
      expect(await why(withdraw(item, first, STAFF))).toBe('NOT_YOUR_STATEMENT');
      await withdraw(item, first);
      const second = await state(item, STAFF);
      await confirm(item, second, THIRD);
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await statusesOf(item)).toEqual(['WITHDRAWN', 'CONFIRMED']);
    });

    test('whoever confirmed what the refund gave back does not confirm this either', async () => {
      const of = await listDiffered();
      const item = await openItem(of.paymentId);
      expect(await why(confirm(item, await state(item), OTHER_STAFF))).toBe('OWN_ACT');
    });

    test.each(['capture', 'refund'] as const)(
      'the answer to a %s was lost: whoever confirmed what the provider shows of it does not confirm an alert about it',
      async (operation) => {
        const isRefund = operation === 'refund';
        const { paymentId, charge, price } = await heldBy('YES');
        const ask = async (): Promise<FollowUp> => {
          if (isRefund) {
            fake.scripts.capture.script(answer('SUCCEEDED', charge, price));
            await app.providerCalls.advance(await askCharge(paymentId));
            return (await askRefund(paymentId)).ask;
          }
          return askCharge(paymentId);
        };
        const asked = await ask();
        const { operationId } = asked;
        const amount = isRefund ? FIFTY : price;
        const reference = isRefund ? `re_${randomUUID().slice(0, 12)}` : charge;
        fake.scripts[operation].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation));
        await app.providerCalls.advance(asked);
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: isRefund ? 'REFUND' : 'CAPTURE',
            status: 'SUCCEEDED',
            providerReference: reference,
            amount,
            occurredAt: AT,
          }),
        );
        const reconcile = async (action: 'READ' | 'CONFIRM', actor: string) => {
          const { version, intents } = await paymentOf(paymentId);
          const read = intents.find((i) => i.operation_id === operationId)?.provider_read?.id;
          return inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(actor),
              paymentId,
              operationId,
              action,
              reason: 'looked at the provider',
              expectedVersion: version,
              ...(action === 'READ' || read === undefined ? {} : { providerReadId: read }),
            }),
          );
        };
        await app.providerCalls.advance(followUpOf(await reconcile('READ', STAFF)), {
          resolverUserId: STAFF,
        });
        await reconcile('CONFIRM', OTHER_STAFF);
        expect(await openKinds(paymentId)).toEqual([]);
        await report({
          subject: isRefund ? 'REFUND' : 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          amount: isRefund ? SIXTY : FIFTY,
          occurredAt: AT,
          operationId,
        });
        const item = await openItem(paymentId);
        const statement = await state(item);
        expect(await why(confirm(item, statement, OTHER_STAFF))).toBe('OWN_ACT');
        await confirm(item, statement);
      },
    );

    test.each(['refund', 'capture'] as const)(
      'the provider did not take a %s: whoever sent it once more does not confirm an alert about it',
      async (operation) => {
        const isRefund = operation === 'refund';
        const held = await heldBy('YES');
        const { paymentId } = held;
        if (isRefund) {
          fake.scripts.capture.script(answer('SUCCEEDED', held.charge, held.price));
          await app.providerCalls.advance(await askCharge(paymentId));
        }
        const asked = isRefund ? (await askRefund(paymentId)).ask : await askCharge(paymentId);
        fake.scripts[operation].script(scriptedFailure(PROVIDER_UNAVAILABLE, operation));
        await app.providerCalls.advance(asked);
        const { version } = await paymentOf(paymentId);
        const again = await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(OTHER_STAFF),
            paymentId,
            operationId: asked.operationId,
            action: 'SEND_AGAIN',
            reason: 'it never arrived',
            expectedVersion: version,
          }),
        );
        const reference = isRefund ? `re_${randomUUID().slice(0, 12)}` : held.charge;
        fake.scripts[operation].script(
          answer('SUCCEEDED', reference, isRefund ? FIFTY : held.price),
        );
        expect(
          await app.providerCalls.advance(followUpOf(again), { resolverUserId: OTHER_STAFF }),
        ).toMatchObject({ kind: 'APPLIED' });
        await report({
          subject: isRefund ? 'REFUND' : 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: reference,
          amount: isRefund ? SIXTY : FIFTY,
          occurredAt: AT,
          operationId: asked.operationId,
        });
        const item = await openItem(paymentId);
        const statement = await state(item);
        expect(await why(confirm(item, statement, OTHER_STAFF))).toBe('OWN_ACT');
        await confirm(item, statement);
      },
    );

    test.each([
      ['tried again', 'the first is told of as paid too'],
      ['tried again', 'the second is told of with another amount'],
      // nothing links these two
      ['asked for as a new one', 'the first is told of as paid too'],
      ['asked for as a new one', 'the second is told of with another amount'],
    ] as const)(
      'a declined refund was %s by a colleague, and %s: neither who asked for the one nor for the other confirms',
      async (how, told) => {
        const first = await askRefund(await captured());
        fake.scripts.refund.script(answer('DECLINED', first.reference, null));
        await app.providerCalls.advance(first.ask);
        await look(first, [], FIFTY, 'DECLINED');
        const { version } = await paymentOf(first.paymentId);
        const triedAgain = async (): Promise<Asked> => {
          const retried = await inTx((tx) =>
            app.commands.retryDeclinedRefund(tx, {
              actor: person(OTHER_STAFF),
              paymentId: first.paymentId,
              refundId: first.refundId,
              expectedVersion: version,
              reason: 'once more',
            }),
          );
          return { ...first, ask: followUpOf(retried), reference: 're_once_more' };
        };
        const second = await (how === 'tried again'
          ? triedAgain()
          : askRefund(first.paymentId, OTHER_STAFF));
        fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
        expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
        await (told === 'the first is told of as paid too'
          ? reported(first, 'CONFIRMED', FIFTY)
          : reported(second, 'CONFIRMED', SIXTY));
        const item = await openItem(first.paymentId);
        const statement = await state(item);
        for (const one of [STAFF, OTHER_STAFF]) {
          expect(await why(confirm(item, statement, one))).toBe('OWN_ACT');
        }
        await confirm(item, statement);
      },
    );

    test('a statement that was taken back or replaced is not confirmed, and somebody states it anew', async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const first = await state(item);
      await withdraw(item, first);
      expect((await openItem(of.paymentId)).outside).toEqual({ statement: null });
      expect(await why(confirm(item, first))).toBe('STATEMENT_REPLACED');
      expect(await why(withdraw(item, first))).toBe('STATEMENT_REPLACED');
      const second = await state(item);
      expect(await why(confirm(item, first))).toBe('STATEMENT_REPLACED');
      await confirm(item, second);
    });

    test('the second person names the finding on the screen: another one is refused, nothing new is stated, and the statement still waits', async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const statementId = await state(item);
      const seen = (finding: string, actor = FOURTH) =>
        settle(item, actor, { action: 'CONFIRM', statementId, finding });
      expect(await why(seen('REPORT_WAS_WRONG'))).toBe('FINDING_NOT_AS_SEEN');
      expect(await why(seen('REPORT_WAS_WRONG', THIRD))).toBe('SECOND_PERSON_NEEDED');
      expect(await statusesOf(item)).toEqual(['STATED']);
      expect((await openItem(of.paymentId)).outside).toMatchObject({
        statement: { id: statementId, finding: FOUND, stands: true },
      });
      const done = await seen(FOUND);
      expect(done.data.reconciliation_item).toMatchObject({ status: 'RESOLVED', statement: null });
      expect(await statusesOf(item)).toEqual(['CONFIRMED']);
    });

    test('two people state it at once, and two confirm it at once: one of each', async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const outcomes = async (work: readonly Promise<unknown>[]) =>
        (await Promise.allSettled(work)).map((one) => one.status).sort();
      expect(await outcomes([state(item, THIRD), state(item, FOURTH)])).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const { statement } = (await openItem(of.paymentId)).outside ?? {};
      const others = [randomUUID(), randomUUID()].map((one) =>
        confirm(item, String(statement?.id), one),
      );
      expect(await outcomes(others)).toEqual(['fulfilled', 'rejected']);
      expect(await statusesOf(item)).toEqual(['CONFIRMED']);
    });

    test('neither the payer nor a request that names something else gets in', async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const { payer_user_id: payer } = await paymentOf(of.paymentId);
      expect((await appRejection(settle(item, payer, { finding: FOUND }))).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      for (const wrong of [
        { finding: 'LOSS_ACCEPTED' },
        { finding: undefined },
        { finding: FOUND, statementId: randomUUID() },
        { action: 'CONFIRM', finding: 'LOSS_ACCEPTED', statementId: randomUUID() },
        { action: 'CONFIRM', finding: null, statementId: randomUUID() },
        { action: 'CONFIRM', finding: FOUND },
        { action: 'WITHDRAW', finding: FOUND, statementId: randomUUID() },
        { action: 'CLOSE' },
        { action: 'CONFIRM' },
      ]) {
        expect((await appRejection(settle(item, THIRD, wrong))).code).toBe(
          'COMMERCE_REQUEST_INVALID',
        );
      }
      const stale = { ...item, version: item.version + 1 };
      for (const work of [
        () => settle(stale, THIRD, { finding: FOUND }),
        () => withdraw(stale, randomUUID()),
      ]) {
        expect((await appRejection(work())).code).toBe('VERSION_CONFLICT');
      }
    });
  });

  describe('news in between voids a statement', () => {
    const voided = async (
      between: (of: Asked) => Promise<unknown>,
      setup: () => Promise<Asked> = paidOtherwise,
    ) => {
      const of = await setup();
      const item = await openItem(of.paymentId);
      const first = await state(item);
      await between(of);
      const now = (await paymentOf(of.paymentId)).reconciliation_items.find(
        (i) => i.id === item.id,
      );
      if (now === undefined) throw new Error('the item is gone');
      expect(now.outside).toMatchObject({ statement: { id: first, stands: false } });
      expect(await why(confirm(now, first))).toBe('STATEMENT_VOID');
      return { of, item: now, first };
    };

    test('a newer report', async () => {
      const { item } = await voided((of) => reported(of, 'CONFIRMED', usd(7_000n)));
      // anybody states it anew: the void one is no obstacle
      const second = await state(item, FOURTH);
      await confirm(item, second, THIRD);
      expect(await statusesOf(item)).toEqual(['VOID', 'CONFIRMED']);
    });

    test('a look at the provider that finds something else than before', async () => {
      await voided((of) => look(of, 'NOT_WHOLE'), listDiffered);
    });

    test('another refund was asked for meanwhile', async () => {
      await voided(async (of) => {
        const more = await askRefund(of.paymentId, OTHER_STAFF, 1_000).catch(() => undefined);
        if (more === undefined) await reported(of, 'DECLINED', null);
      });
    });

    test('whoever stated it is no longer staff', async () => {
      const former = randomUUID();
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      const first = await state(item, former);
      world.formerStaff.add(former);
      expect((await openItem(of.paymentId)).outside).toMatchObject({
        statement: { stands: false },
      });
      expect(await why(confirm(item, first))).toBe('STATEMENT_VOID');
      await confirm(item, await state(item));
    });

    test('a report that joined the item, also when nothing else tells of it', async () => {
      const { paymentId } = await paidOtherwise();
      const item = await openItem(paymentId);
      const statement = await state(item);
      await inTx((tx) => reconciliationRepository.reportJoinedItem(tx, item.id, randomUUID()));
      const now = await openItem(paymentId);
      expect(now).toMatchObject({
        version: item.version + 1,
        outside: { statement: { stands: false } },
      });
      expect(await why(confirm(now, statement))).toBe('STATEMENT_VOID');
    });

    test('a look at a lost request that finds a cancelled hold where it found none', async () => {
      const paymentId = await captured();
      const operationId = await operationOf(paymentId, 'AuthorizePayment');
      const looked = (shownHolds: readonly string[]) =>
        inTx((tx) =>
          runtimeFor(db(), world, fake.providers).intents.recordNotTakenCheck(tx, {
            id: randomUUID(),
            paymentId,
            operationId,
            readByUserId: STAFF,
            nothingTaken: true,
            holdGone: false,
            startedAt: AT,
            startedOrder: 1,
            shownHolds,
          }),
        );
      await looked([]);
      const item = await itemAbout(paymentId, 'PROVIDER_ANSWER_CONFLICT', operationId);
      const statement = await state(item);
      await looked([]);
      expect((await openItem(paymentId)).outside).toMatchObject({ statement: { stands: true } });
      await looked(['pi_gone']);
      expect((await openItem(paymentId)).outside).toMatchObject({ statement: { stands: false } });
      expect(await why(confirm(item, statement))).toBe('STATEMENT_VOID');
    });

    test('nothing happened: the same look twice leaves it standing', async () => {
      const of = await listDiffered();
      const same = () => look(of, []);
      await same();
      const id = await state(await openItem(of.paymentId));
      await same();
      const item = await openItem(of.paymentId);
      expect(item.outside).toMatchObject({ statement: { stands: true } });
      await confirm(item, id);
    });
  });

  describe('one person closes it only once a newer look shows that everything agrees', () => {
    const AGREES = (of: Asked) => [shown(of.reference, 'SUCCEEDED')];
    /** The item about the refund, after these looks. */
    const itemAfter = async (work: (of: Asked) => Promise<unknown>) => {
      const of = await listDiffered();
      await work(of);
      return { of, item: await openItem(of.paymentId) };
    };

    test.each([
      ['no look since the report', () => Promise.resolve()],
      ['the refund is not in the list', (of: Asked) => look(of, [])],
      ['the list was not read to its end', (of: Asked) => look(of, 'NOT_WHOLE')],
      [
        'the list shows the other amount',
        (of: Asked) => look(of, [shown(of.reference, 'SUCCEEDED', SIXTY)]),
      ],
      [
        'the list still shows a second refund',
        (of: Asked) => look(of, [...AGREES(of), shown('re_second', 'SUCCEEDED')]),
      ],
      [
        'the look came before the newest report',
        async (of: Asked) => {
          await look(of, AGREES(of));
          await reported(of, 'CONFIRMED', usd(7_000n));
        },
      ],
      [
        'the newest look does not agree any more',
        async (of: Asked) => {
          await look(of, AGREES(of));
          await look(of, 'NOT_WHOLE');
        },
      ],
    ])('%s: refused', async (_name, work) => {
      const { of, item } = await itemAfter(work);
      expect(item.outside).toBeDefined();
      expect(await why(closeAlone(of.paymentId, item))).toBe('OUTSIDE_NEEDS_TWO');
    });

    test('the whole list was read afterwards, and it holds this refund and this amount: one person', async () => {
      const { of, item } = await itemAfter((one) => look(one, AGREES(one)));
      expect(item).not.toHaveProperty('outside');
      expect(await why(state(item))).toBe('ONE_PERSON_CLOSES');
      // the item about the second refund that was listed before, too: it is not there any more
      while ((await openKinds(of.paymentId)).length > 0) {
        await closeAlone(of.paymentId, await openItem(of.paymentId));
      }
    });

    test('a statement waits when the look comes: the item is closed by one, and the statement never confirmed', async () => {
      const of = await listDiffered();
      const id = await state(await openItem(of.paymentId));
      await look(of, AGREES(of));
      const item = await openItem(of.paymentId);
      expect(await why(confirm(item, id))).toBe('ONE_PERSON_CLOSES');
      await closeAlone(of.paymentId, item);
      expect(await statusesOf(item)).toEqual(['STATED']);
    });
  });

  describe('which alerts', () => {
    test.each([
      [
        'a hold that the provider first refused and later tells of',
        'AUTHORIZATION',
        'AuthorizePayment',
        async () => (await heldBy('NEVER_TAKEN')).paymentId,
      ],
      ['a charge told of with another amount', 'CAPTURE', 'CapturePayment', captured],
    ] as const)('%s', async (_name, subject, command, setup) => {
      const paymentId = await setup();
      const [recorded] = await rows<{ reference: string }>(
        'SELECT provider_reference AS reference FROM commerce.payment_captures WHERE payment_id = $1',
        [paymentId],
      );
      await report({
        subject,
        outcome: 'CONFIRMED',
        providerReference: recorded?.reference ?? `pi_${randomUUID().slice(0, 12)}`,
        amount: usd(9_900n),
        occurredAt: AT,
        operationId: await operationOf(paymentId, command),
      });
      const item = await openItem(paymentId);
      expect(item.outside).toEqual({ statement: null });
      expect(await why(closeAlone(paymentId, item))).toBe('OUTSIDE_NEEDS_TWO');
      await confirm(item, await state(item, THIRD, 'HOLD_ENDED_AT_PROVIDER'));
      expect(await openKinds(paymentId)).not.toContain('PROVIDER_ANSWER_CONFLICT');
    });

    test.each([
      ['CapturePayment', 'PROVIDER_CALL_MISMATCH'],
      ['AuthorizePayment', 'PROVIDER_CALL_MISMATCH'],
      ['AuthorizePayment', 'PROVIDER_ANSWER_CONFLICT'],
      ['CapturePayment', 'PROVIDER_ANSWER_CONFLICT'],
    ] as const)('an item of %s that was open before: %s needs two', async (command, kind) => {
      const paymentId = await captured();
      const item = await itemAbout(paymentId, kind, await operationOf(paymentId, command));
      expect(item.outside).toEqual({ statement: null });
      expect(await why(closeAlone(paymentId, item))).toBe('OUTSIDE_NEEDS_TWO');
      await confirm(item, await state(item));
    });

    test.each(['PROVIDER_CALL_NOT_SENT', 'PROVIDER_FACT_REFUSED', 'PROVIDER_NOT_APPLIED'])(
      'an ordinary alert (%s) is one person’s, and the two steps are refused for it',
      async (kind) => {
        const paymentId = await captured();
        const item = await itemAbout(
          paymentId,
          kind,
          await operationOf(paymentId, 'CapturePayment'),
        );
        expect(item).not.toHaveProperty('outside');
        expect(await why(state(item))).toBe('ONE_PERSON_CLOSES');
        await closeAlone(paymentId, item);
      },
    );

    test.each(['AuthorizePayment', 'CapturePayment', 'RefundPayment'] as const)(
      'every kind of alert about %s: the page asks for as many people as the server',
      async (command) => {
        const { paymentId } = await paidOtherwise();
        const operationId = await operationOf(paymentId, command);
        for (const kind of KINDS_OF_A_PAYMENT) await itemAbout(paymentId, kind, operationId);
        const asked = await peopleAskedFor(app, inTx, paymentId);
        await inTx((tx) =>
          putAway(
            tx,
            asked.map(({ id }) => id),
            world.now,
          ),
        );
        expect(asked).toHaveLength(KINDS_OF_A_PAYMENT.length + 1);
        // refused both ways, before anybody asks how many people it takes
        const stays = asked.filter((one) => one.server === 'REQUEST_STUCK');
        expect(stays.map(({ kind }) => kind)).toEqual(['CHARGED_JOB_ENDED']);
        expect(asked.filter((one) => one.page !== one.server && !stays.includes(one))).toEqual([]);
        expect(new Set(asked.map(({ page }) => page))).toEqual(new Set(['ONE', 'TWO']));
      },
    );

    test('a customer record whose number had carried another request: the request ends with the item, not before', async () => {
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
      const id = await inTx((tx) =>
        openCustomerItem(
          tx,
          { paymentId: payment.id, job },
          fake.providers.provider,
          'PROVIDER_CALL_MISMATCH',
          'STILL_OPEN',
        ),
      );
      const ended = async () =>
        (
          await rows<{ resolution: string | null }>(
            'SELECT resolution FROM commerce.customer_reference_intents WHERE payment_id = $1',
            [payment.id],
          )
        ).map((row) => row.resolution);
      const item = await openItem(payment.id, 'PROVIDER_CALL_MISMATCH');
      expect(item).toMatchObject({ id, outside: { statement: null } });
      expect(await why(closeAlone(payment.id, item))).toBe('OUTSIDE_NEEDS_TWO');
      const statement = await state(item);
      expect(await ended()).toEqual([null]);
      await confirm(item, statement);
      expect(await ended()).toEqual(['NOT_APPLIED']);
      expect(await openKinds(payment.id)).toEqual([]);
    });

    test('what the ordinary close refuses is refused here too: nothing gets easier', async () => {
      const of = await askRefund(await captured(), STAFF, 6_000);
      // the provider paid another amount than asked: that is confirmed with its own command
      fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
      await app.providerCalls.advance(of.ask);
      await look(of, [shown(of.reference, 'SUCCEEDED')]);
      const open = (await paymentOf(of.paymentId)).reconciliation_items.filter(
        (i) => i.status === 'OPEN',
      );
      const last = open.find((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT');
      if (last === undefined) throw new Error('no item');
      for (const item of open) if (item !== last) await confirm(item, await state(item));
      // the last one that tells of it stays until two people recorded what was given back
      expect(await why(closeAlone(of.paymentId, last))).toBe('CONFIRMATION_WAITING');
      expect(await why(state(last))).toBe('CONFIRMATION_WAITING');
    });

    test.each([
      ['CAPTURE', 'UNMATCHED_CAPTURE', true],
      ['REFUND', 'UNMATCHED_REFUND', true],
      ['PAYOUT_PAID', 'UNMATCHED_PAYOUT', true],
      ['AUTHORIZATION', 'UNMATCHED_AUTHORIZATION', false],
    ] as const)('a report of a %s that no payment has', async (subject, kind, needsTwo) => {
      const providerReference = `obj_${randomUUID().slice(0, 12)}`;
      const data = {
        subject,
        outcome: 'CONFIRMED' as const,
        providerReference,
        amount: FIFTY,
        occurredAt: AT,
      };
      await report(data);
      await sweep();
      const shownItem = () => looseItem(providerReference);
      const item = await shownItem();
      expect(item.kind).toBe(kind);
      const alone = () =>
        inTx((tx) =>
          app.commands.resolveUnmatchedReconciliationItem(tx, {
            actor: person(THIRD),
            reconciliationItemId: item.id,
            reason: 'looked at it',
            expectedVersion: item.version,
          }),
        );
      if (!needsTwo) {
        expect(item).not.toHaveProperty('outside');
        expect(await why(state(item))).toBe('ONE_PERSON_CLOSES');
        await alone();
        return;
      }
      expect(item).toMatchObject({ outside: { statement: null } });
      expect(item).not.toHaveProperty('waits_for_second_person');
      expect(await why(alone())).toBe('OUTSIDE_NEEDS_TWO');
      const first = await state(item, THIRD, 'BELONGS_TO_OTHER_RECORD');
      expect(await shownItem()).toMatchObject({
        waits_for_second_person: true,
        outside: { statement: { id: first, stands: true } },
      });
      expect(await why(confirm(item, first, THIRD))).toBe('SECOND_PERSON_NEEDED');
      // another report about the same object is news
      await report({ ...data, amount: SIXTY });
      expect((await shownItem()).outside).toMatchObject({ statement: { stands: false } });
      expect(await why(confirm(await shownItem(), first))).toBe('STATEMENT_VOID');
      const now = await shownItem();
      await confirm(now, await state(now));
    });

    const strangeCharge = (providerReference: string, amount: Money) =>
      report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference,
        amount,
        occurredAt: AT,
      });

    test('a report that was kept, but not on the page yet, voids what was stated without it', async () => {
      const reference = `obj_${randomUUID().slice(0, 12)}`;
      await strangeCharge(reference, FIFTY);
      await sweep();
      const read = await looseItem(reference);
      expect(read.provider_record).not.toHaveProperty('later');
      await strangeCharge(reference, SIXTY);
      const unseen = await state(read, THIRD, 'REPORT_WAS_WRONG');
      await sweep();
      const now = await looseItem(reference);
      expect(now).toMatchObject({
        version: read.version + 1,
        outside: { statement: { id: unseen, stands: false } },
        provider_record: {
          amount: { amount_minor: 5_000 },
          later: { count: 1, outcome: 'CONFIRMED', amount: { amount_minor: 6_000 } },
        },
      });
      expect(await why(confirm(now, unseen))).toBe('STATEMENT_VOID');
      await confirm(now, await state(now));
    });

    test('closed by two before a later report joined: that report gets an item of its own, once', async () => {
      const reference = `obj_${randomUUID().slice(0, 12)}`;
      await strangeCharge(reference, FIFTY);
      await sweep();
      const read = await looseItem(reference);
      world.now = new Date(world.now.getTime() + 60_000);
      await strangeCharge(reference, SIXTY);
      await confirm(read, await state(read, THIRD, 'REPORT_WAS_WRONG'));
      await sweep();
      await sweep();
      const { items } = await app.queries.listReconciliationItems('OPEN');
      const own = items.filter((i) => i.provider_record?.reference === reference);
      expect(own.map((i) => i.provider_record?.amount)).toEqual([
        { amount_minor: 6_000, currency: 'USD' },
      ]);
      expect(own[0]?.id).not.toBe(read.id);
    });

    test('a report that joins the item while a person states it: that person reads it first', async () => {
      const reference = `obj_${randomUUID().slice(0, 12)}`;
      await strangeCharge(reference, FIFTY);
      await sweep();
      const read = await looseItem(reference);
      await strangeCharge(reference, SIXTY);
      const [second] = await rows<{ id: string }>(
        `SELECT e.id FROM commerce.provider_events e JOIN commerce.provider_event_fact_amounts a
             ON a.provider_event_id = e.id
          WHERE e.provider_object_reference = $1 AND a.amount_minor = 6000`,
        [reference],
      );
      const { late } = await whileWaiting(inTx, {
        lock: (tx) =>
          reconciliationRepository.lockProviderObject(tx, fake.providers.provider, reference),
        late: () => state(read),
        waitsIn: "query LIKE '%advisory%'",
        write: (tx) => reconciliationRepository.reportJoinedItem(tx, read.id, String(second?.id)),
      });
      expect((await appRejection(late)).code).toBe('VERSION_CONFLICT');
      expect((await looseItem(reference)).outside).toEqual({ statement: null });
    });

    test('an item of a payment that is closed while a person states it: nothing is stated', async () => {
      const { paymentId } = await paidOtherwise();
      const read = await openItem(paymentId);
      const { late } = await whileWaiting(inTx, {
        lock: (tx) => paymentRepository.lockPayment(tx, paymentId),
        late: () => state(read),
        waitsIn: "query LIKE '%commerce.payments%'",
        write: (tx) =>
          reconciliationRepository.resolveReconciliationItem(tx, {
            id: read.id,
            version: read.version,
            resolvedByUserId: FOURTH,
            resolvedAt: world.now,
          }),
      });
      expect((await appRejection(late)).code).toBe('VERSION_CONFLICT');
      expect(await statusesOf(read)).toEqual([]);
    });
  });

  describe('the database', () => {
    const stated = async () => {
      const of = await paidOtherwise();
      const item = await openItem(of.paymentId);
      return { item, id: await state(item) };
    };
    const change = (sql: string, params: readonly unknown[]) =>
      inTx((tx) => tx.query(sql, params as never));

    test('refuses one person as both, a rewritten or deleted statement, and a second one that waits', async () => {
      const { item, id } = await stated();
      const refusals = [
        () =>
          change(
            `UPDATE commerce.item_settlements SET status = 'CONFIRMED', ended_at = now(),
             confirmed_by_user_id = stated_by_user_id WHERE id = $1`,
            [id],
          ),
        () =>
          change(
            `UPDATE commerce.item_settlements SET status = 'CONFIRMED', ended_at = now() WHERE id = $1`,
            [id],
          ),
        () =>
          change(
            `UPDATE commerce.item_settlements SET finding = 'REPORT_WAS_WRONG' WHERE id = $1`,
            [id],
          ),
        () => change('DELETE FROM commerce.item_settlements WHERE id = $1', [id]),
        () =>
          change(
            `INSERT INTO commerce.item_settlements
             (reconciliation_item_id, finding, evidence, stated_by_user_id, stated_at)
           SELECT reconciliation_item_id, finding, evidence, $2, now()
             FROM commerce.item_settlements WHERE id = $1`,
            [id, FOURTH],
          ),
      ];
      for (const one of refusals) await expect(one()).rejects.toThrow();
      await confirm(item, id);
      await expect(
        change(`UPDATE commerce.item_settlements SET status = 'VOID' WHERE id = $1`, [id]),
      ).rejects.toThrow();
    });
  });
});
