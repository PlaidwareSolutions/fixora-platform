import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_REJECTED } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  latestClosedCallRead,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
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
  type TestApplication as CommerceApplication,
  approveChange,
  closeAlert,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  usd,
} from './application.test-support.js';
import { openReconciliation } from './advance.js';
import { unsettledHoldsOf } from './several-holds.js';

const RAISED = usd(15_000n);
const AT = new Date('2026-11-27T09:59:58.000Z');
const HOLDS = ['authorize', 'replaceAuthorization'] as const;
type Operation = (typeof HOLDS)[number];
const SUBJECT = {
  authorize: 'AUTHORIZATION',
  replaceAuthorization: 'AUTHORIZATION_REPLACEMENT',
} as const;
const WINDOW = 23 * 3_600;
const NOTHING = succeed({ found: false as const });

interface Asked {
  readonly operation: Operation;
  readonly job: Job;
  readonly id: string;
  readonly amount: Money;
  readonly hold: string;
  readonly second: string;
  /** The recorded hold that a new one takes the place of; empty for a first hold. */
  readonly earlier: string;
  readonly ask: FollowUp;
}

/**
 * G-COM-005-51: the lost answer to a request for a hold is found later, by a look, by the regular check or in a report,
 * while more than one hold is named for the request. What was found is about one of them.
 */
describe('a lost answer is found, and another hold is named', () => {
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
    fake = createScriptedPaymentProvider({
      provider: `test-${randomUUID().slice(0, 8)}`,
      raisesHolds: false,
    });
    app = composeFor(db(), world, fake.providers);
  });
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const versionOf = async (id: string) => (await paymentOf(id)).version;
  const newHold = () => `pi_${randomUUID().slice(0, 12)}`;
  const later = () => {
    world.now = new Date(world.now.getTime() + 1_000);
  };
  const made = (reference: string, amount: Money) =>
    succeed({ status: 'SUCCEEDED' as const, providerReference: reference, amount, occurredAt: AT });

  const declined = (providerReference: string) =>
    succeed({ status: 'DECLINED' as const, providerReference, amount: null, occurredAt: AT });

  async function ask(operation: Operation): Promise<Asked> {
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
    const first = followUpOf(
      await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_1',
        }),
      ),
    );
    const of = {
      operation,
      job,
      id: payment.id,
      hold: newHold(),
      second: newHold(),
      earlier: operation === 'authorize' ? '' : newHold(),
    };
    if (operation === 'authorize') return { ...of, amount: job.price, ask: first };
    fake.scripts.authorize.script(made(of.earlier, job.price));
    await app.providerCalls.advance(first);
    later();
    approveChange(world, job, RAISED);
    const expectedVersion = await versionOf(payment.id);
    const next = followUpOf(
      await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion,
          scopeVersionId: world.scopes.get(job.workOrderId)?.current?.scopeVersionId,
        }),
      ),
    );
    return { ...of, amount: RAISED, ask: next };
  }
  async function lost(operation: Operation): Promise<Asked> {
    const of = await ask(operation);
    fake.scripts[operation].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation));
    await app.providerCalls.advance(of.ask);
    later();
    return of;
  }
  async function reported(
    of: Asked,
    hold: string,
    amount: Money | null,
    subject:
      'AUTHORIZATION' | 'AUTHORIZATION_REPLACEMENT' | 'AUTHORIZATION_RELEASE' | 'CAPTURE' = SUBJECT[
      of.operation
    ],
    outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED',
  ) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject,
        outcome,
        providerReference: hold,
        amount,
        operationId: of.ask.operationId,
        occurredAt: AT,
      }),
    );
    const delivery = await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const read = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, read);
      return read;
    });
    await settleCallFromWebhook(db(), delivery);
    later();
  }
  async function decide(
    of: Asked,
    action: 'READ' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN',
    actor: string,
    providerReadId?: string,
  ) {
    const expectedVersion = await versionOf(of.id);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action,
        reason: 'what became of it',
        expectedVersion,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  }
  const found = (of: Asked, status: 'SUCCEEDED' | 'DECLINED' = 'SUCCEEDED') =>
    succeed({
      found: true as const,
      subject: SUBJECT[of.operation],
      status,
      providerReference: of.hold,
      amount: status === 'SUCCEEDED' ? of.amount : null,
      occurredAt: AT,
    });
  async function look(of: Asked, ...shows: unknown[]) {
    if (shows.length > 0) fake.scripts.getPaymentStatus.script(...(shows as never[]));
    const outcome = await app.providerCalls.advance(followUpOf(await decide(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    expect(fake.scripts.getPaymentStatus.remaining).toBe(0);
    later();
    return outcome;
  }
  const requestOf = async (of: Asked) => {
    const one = (await paymentOf(of.id)).intents.find((i) => i.operation_id === of.ask.operationId);
    if (one === undefined) throw new Error('the request is not shown');
    return one;
  };
  const openItems = async (of: Asked) =>
    (await paymentOf(of.id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind);
  const refusalOf = async (act: Promise<unknown>) =>
    ((await appRejection(act)).details as { reason?: string } | undefined)?.reason;
  const wrong = usd(1n);
  /** The hold that staff are asked to look at next. */
  const nextHold = (of: Asked): Promise<string> =>
    inTx(async (tx) => {
      const runtime = runtimeFor(db(), world, fake.providers);
      const payment = await runtime.payments.loadPayment(tx, of.id);
      const intent = await runtime.intents.loadIntent(tx, of.ask.operationId);
      const next =
        intent === undefined
          ? undefined
          : (await unsettledHoldsOf(runtime, tx, payment, intent))[0]?.reference;
      if (next === undefined || next === null) throw new Error('no hold to look at');
      return next;
    });
  const listed = (of: Asked, hold: string, gone = true) => ({
    providerReference: hold,
    operationId: of.ask.operationId,
    gone,
  });
  /** One person's look at every hold of the homeowner; `possible_from` has passed. */
  async function lookAtAll(of: Asked, ...holds: readonly ReturnType<typeof listed>[]) {
    await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, WINDOW + 1));
    fake.scripts.listHolds.script(succeed({ complete: true as const, holds }));
    await look(of);
    expect(fake.scripts.listHolds.remaining).toBe(0);
    return (await requestOf(of)).not_taken?.read;
  }
  const confirmAll = async (of: Asked, actor: string) =>
    decide(
      of,
      'CONFIRM_NOT_TAKEN',
      actor,
      (await requestOf(of)).not_taken?.read?.id ?? randomUUID(),
    );
  /** What the provider shows of a hold that is cancelled: it is asked whether it was charged. */
  const cancelled = (hold: string) =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status: 'DECLINED' as const,
      providerReference: hold,
      amount: null,
      occurredAt: AT,
    });
  const confirmRead = async (of: Asked, actor: string) =>
    decide(
      of,
      'CONFIRM',
      actor,
      (await inTx((tx) => latestClosedCallRead(tx, of.ask.operationId)))?.id ?? randomUUID(),
    );
  const askAnotherCard = async (of: Asked) => {
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(of.job.payerUserId),
          workOrderId: of.job.workOrderId,
        }),
      )
    ).data;
    return inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(of.job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_2',
      }),
    );
  };
  const openItem = async (of: Asked) => {
    const [item] = (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
    if (item === undefined) throw new Error('no open item');
    return item;
  };
  const closeAlone = async (of: Asked, actor: string) => {
    const item = await openItem(of);
    return inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(actor),
        paymentId: of.id,
        reconciliationItemId: item.id,
        reason: 'looked at it',
        expectedVersion: item.version,
      }),
    );
  };
  /** The one open item is closed by nobody alone, and by two people who looked at the provider. */
  async function twoPeopleClose(of: Asked, waits?: () => Promise<unknown>) {
    expect(await refusalOf(closeAlone(of, STAFF))).toBe('OUTSIDE_NEEDS_TWO');
    const item = await openItem(of);
    const step = (actor: string, more: Record<string, unknown>) =>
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
    const stated = await step(STAFF, { finding: 'HOLD_ENDED_AT_PROVIDER' });
    const statementId = stated.data.reconciliation_item.statement?.id;
    expect(await refusalOf(step(STAFF, { action: 'CONFIRM', statementId }))).toBe(
      'SECOND_PERSON_NEEDED',
    );
    if (waits !== undefined) await appRejection(waits());
    await step(OTHER_STAFF, { action: 'CONFIRM', statementId });
  }
  const askNewHold = async (of: Asked) => {
    const expectedVersion = await versionOf(of.id);
    return inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(of.job.payerUserId),
        paymentId: of.id,
        expectedVersion,
        scopeVersionId: world.scopes.get(of.job.workOrderId)?.current?.scopeVersionId,
      }),
    );
  };

  /** Every order in which a lost answer is found while two holds are named. */
  const ORDERS: readonly (readonly [string, (operation: Operation) => Promise<Asked>])[] = [
    [
      'both are reported, and a look finds one as asked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, wrong);
        await reported(of, of.second, wrong);
        // the look by the number finds one, and then the holds are asked about
        await look(of, found(of), ...(operation === 'authorize' ? [] : [NOTHING]));
        return of;
      },
    ],
    [
      'both are reported, and a look finds one as declined',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, wrong);
        await reported(of, of.second, wrong);
        await look(of, found(of, 'DECLINED'), ...(operation === 'authorize' ? [] : [NOTHING]));
        return of;
      },
    ],
    [
      'both are reported, and the regular check finds one as asked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, wrong);
        await reported(of, of.second, wrong);
        fake.scripts.getPaymentStatus.script(found(of));
        await app.jobs.reconcileProviderFacts({ now: sweepLater() });
        expect(fake.scripts.getPaymentStatus.remaining).toBe(0);
        return of;
      },
    ],
    [
      'one is reported as asked, and then the other one',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, of.amount);
        await reported(of, of.second, wrong);
        return of;
      },
    ],
    [
      'one is reported, and then the other one as asked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.second, wrong);
        await reported(of, of.hold, of.amount);
        return of;
      },
    ],
    [
      'a look finds one as asked, and then the other one is reported',
      async (operation) => {
        const of = await lost(operation);
        await look(of, found(of));
        expect((await requestOf(of)).provider_answer.needs_confirmation).toBe(true);
        await reported(of, of.second, wrong);
        return of;
      },
    ],
    [
      'both are reported without an amount, and a look finds one as declined',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, null);
        await reported(of, of.second, null);
        await look(of, found(of, 'DECLINED'), ...(operation === 'authorize' ? [] : [NOTHING]));
        return of;
      },
    ],
    [
      'only the other one is reported, without an amount, and a look finds one as declined',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.second, null);
        await look(of, found(of, 'DECLINED'), ...(operation === 'authorize' ? [] : [NOTHING]));
        return of;
      },
    ],
    [
      'only the other one is reported, without an amount, and a look finds one as asked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.second, null);
        await look(of, found(of), ...(operation === 'authorize' ? [] : [NOTHING]));
        return of;
      },
    ],
    [
      'one is reported as declined and the other one without an amount, and nobody looked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.hold, null, SUBJECT[operation], 'DECLINED');
        await reported(of, of.second, null);
        return of;
      },
    ],
    [
      'one is reported without an amount and the other one as declined, and nobody looked',
      async (operation) => {
        const of = await lost(operation);
        await reported(of, of.second, null);
        await reported(of, of.hold, null, SUBJECT[operation], 'DECLINED');
        return of;
      },
    ],
  ];

  describe.each(ORDERS)('%s', (_name, arrange) => {
    test.each(HOLDS)(
      '%s: one person cannot confirm it, and a way for two is offered',
      async (operation) => {
        const of = await arrange(operation);
        const before = await paymentOf(of.id);
        expect(await refusalOf(decide(of, 'CONFIRM', STAFF))).toBe('REPORT_DISAGREES');
        expect(await paymentOf(of.id)).toEqual(before);
        expect(await openItems(of)).not.toEqual([]);
        const request = await requestOf(of);
        // the page says that nobody knows, offers no confirmation, and offers the look at both holds
        expect(request).toMatchObject({
          resolution: null,
          provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
        });
        if (operation === 'authorize') {
          expect(request.not_taken).toMatchObject({ every_hold: true });
        } else {
          expect(before.reported_charge).toMatchObject({
            operation_id: of.ask.operationId,
            holds_to_settle: 2,
          });
        }
      },
    );

    test('authorize: no new card until two people settled every named hold', async () => {
      const of = await arrange('authorize');
      await appRejection(askAnotherCard(of));
      // one of them stands: nobody can confirm it
      expect(await lookAtAll(of, listed(of, of.hold), listed(of, of.second, false))).toMatchObject({
        nothing_taken: false,
      });
      expect(await refusalOf(confirmAll(of, OTHER_STAFF))).toBe('NOTHING_TO_CONFIRM');
      // one of them is not in the list
      expect(await lookAtAll(of, listed(of, of.hold))).toMatchObject({ nothing_taken: false });
      expect(await lookAtAll(of, listed(of, of.hold), listed(of, of.second))).toMatchObject({
        nothing_taken: true,
        read_by_user_id: STAFF,
      });
      expect(await refusalOf(confirmAll(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      await appRejection(askAnotherCard(of));
      await confirmAll(of, OTHER_STAFF);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      // who confirmed is kept with the request, as whenever two people end one
      expect(await requestOf(of)).toMatchObject({ not_taken_by_user_id: OTHER_STAFF });
      expect(await openItems(of)).toEqual([]);
      await askAnotherCard(of);
    });

    test('replaceAuthorization: each hold is settled by two people, the earlier one stays, and then a new hold can be asked for', async () => {
      const of = await arrange('replaceAuthorization');
      const { authorizations } = await paymentOf(of.id);
      await appRejection(askNewHold(of));
      for (const left of [1, 0]) {
        const hold = await nextHold(of);
        await look(of, cancelled(hold));
        expect(await refusalOf(confirmRead(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
        await appRejection(askNewHold(of));
        await confirmRead(of, OTHER_STAFF);
        expect((await paymentOf(of.id)).reported_charge?.holds_to_settle ?? 0).toBe(left);
      }
      const after = await paymentOf(of.id);
      expect(after).toMatchObject({ state: 'AUTHORIZED', authorizations });
      expect(await openItems(of)).toEqual([]);
      await askNewHold(of);
    });
  });

  test.each(HOLDS)(
    '%s: with one named hold one person confirms it as before',
    async (operation) => {
      const of = await lost(operation);
      await reported(of, of.hold, wrong);
      await look(of, found(of));
      expect((await requestOf(of)).provider_answer.needs_confirmation).toBe(true);
      await decide(of, 'CONFIRM', STAFF);
      expect(await requestOf(of)).toMatchObject({ resolution: 'APPLIED' });
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZED');
      expect(await openItems(of)).toEqual([]);
    },
  );

  describe('the process stops after the call answered for itself, and another hold was reported before', () => {
    async function savedOnly(
      operation: Operation,
      answer: 'SUCCEEDED' | 'DECLINED' = 'SUCCEEDED',
      other: 'hold' | 'second' = 'second',
    ): Promise<Asked> {
      const of = await ask(operation);
      const { gateway, payouts } = fake.providers;
      const during = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          [operation]: async (...args: never[]) => {
            await reported(of, of[other], null);
            // from here on nothing of Commerce can be written
            Object.defineProperty(world, 'now', {
              configurable: true,
              get: () => {
                throw new Error('the process stopped');
              },
            });
            return (gateway[operation] as unknown as (...a: never[]) => unknown)(...args);
          },
        }),
        payouts,
      });
      fake.scripts[operation].script(
        answer === 'SUCCEEDED' ? made(of.hold, of.amount) : declined(of.hold),
      );
      const at = new Date(world.now.getTime() + 60_000);
      await expect(composeFor(db(), world, during).providerCalls.advance(of.ask)).rejects.toThrow(
        'the process stopped',
      );
      Object.defineProperty(world, 'now', { value: at, writable: true, configurable: true });
      return of;
    }

    test.each(HOLDS)(
      '%s: that answer settles the request, none of the looks for two, and a person keeps the item',
      async (operation) => {
        const of = await savedOnly(operation);
        expect(await requestOf(of)).toMatchObject({
          resolution: null,
          not_taken: null,
          provider_answer: { status: 'CONFIRMED', needs_confirmation: false },
        });
        expect((await paymentOf(of.id)).reported_charge).toBeNull();
        await look(of);
        expect(await requestOf(of)).toMatchObject({ resolution: 'APPLIED' });
        expect((await paymentOf(of.id)).authorizations.at(-1)).toMatchObject({
          amount: { amount_minor: Number(of.amount.amountMinor) },
        });
        expect(await openItems(of)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
        await twoPeopleClose(of);
        expect(await openItems(of)).toEqual([]);
      },
    );

    test('authorize: the answer was "declined": the item stays, and another card waits until two people closed it', async () => {
      const of = await savedOnly('authorize', 'DECLINED');
      await look(of);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect(await requestOf(of)).toMatchObject({ resolution: 'APPLIED' });
      expect(await openItems(of)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      expect((await appRejection(askAnotherCard(of))).details).toEqual({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
      await twoPeopleClose(of, () => askAnotherCard(of));
      expect(await openItems(of)).toEqual([]);
      await askAnotherCard(of);
    });

    test('replaceAuthorization: the answer was "declined": each hold is settled by two people', async () => {
      const of = await savedOnly('replaceAuthorization', 'DECLINED');
      await look(of);
      expect(await refusalOf(closeAlone(of, STAFF))).toBe('REQUEST_STUCK');
      await appRejection(askNewHold(of));
      for (const left of [1, 0]) {
        await look(of, cancelled(await nextHold(of)));
        await confirmRead(of, OTHER_STAFF);
        expect((await paymentOf(of.id)).reported_charge?.holds_to_settle ?? 0).toBe(left);
      }
      expect(await openItems(of)).toEqual([]);
      await askNewHold(of);
    });

    test('authorize: the answer was "declined" and only the same hold was reported without an amount: another card is taken at once', async () => {
      const of = await savedOnly('authorize', 'DECLINED', 'hold');
      await look(of);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      await askAnotherCard(of);
    });

    test('authorize: the same hold was reported without an amount: one person closes the doubt', async () => {
      const of = await savedOnly('authorize', 'SUCCEEDED', 'hold');
      await app.providerCalls.advance(of.ask);
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZED');
      expect(await openItems(of)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      await closeAlone(of, STAFF);
    });
  });

  /** The request's one item was opened for another reason, before the call answered for itself. */
  const openedAs = (of: Asked, kind: 'SWEEP_ADVANCE_FAILED' | 'PROVIDER_NOT_APPLIED') =>
    inTx(async (tx) => {
      const runtime = runtimeFor(db(), world, fake.providers);
      const intent = await runtime.intents.lockIntent(tx, of.ask.operationId);
      if (intent === undefined) throw new Error('no request');
      await openReconciliation(runtime, tx, intent, kind, {
        resolve: false,
        actor: { type: 'system', id: 'test' },
      });
    });
  const closeAllByTwo = async (of: Asked) => {
    for (const item of (await paymentOf(of.id)).reconciliation_items) {
      if (item.status !== 'OPEN') continue;
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.id,
          reconciliationItemId: item.id,
          reason: 'looked at the provider',
          expectedVersion: item.version,
        }),
      );
    }
  };
  const chargeOf = async (of: Asked) => {
    const expectedVersion = await versionOf(of.id);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: of.id,
        expectedVersion,
        reason: 'the work is done',
      }),
    );
  };
  const IN_CONFLICT = { precondition: 'EARLIER_ANSWER_IN_CONFLICT' };
  const conflictsOf = async (of: Asked) =>
    (await openItems(of)).filter((kind) => kind === 'PROVIDER_ANSWER_CONFLICT').length;

  test.each(['PROVIDER_OUTCOME_UNKNOWN', 'SWEEP_ADVANCE_FAILED', 'PROVIDER_NOT_APPLIED'] as const)(
    'G-COM-005-59: a new hold is declined while its item is open as %s, and then reported as made: an alert of its own, and nothing more is held',
    async (kind) => {
      const of = await ask('replaceAuthorization');
      if (kind !== 'PROVIDER_OUTCOME_UNKNOWN') await openedAs(of, kind);
      const { gateway, payouts } = fake.providers;
      const during = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          replaceAuthorization: async (
            ...args: Parameters<typeof gateway.replaceAuthorization>
          ) => {
            if (kind === 'PROVIDER_OUTCOME_UNKNOWN') await reported(of, of.hold, null);
            return gateway.replaceAuthorization(...args);
          },
        }),
        payouts,
      });
      fake.scripts.replaceAuthorization.script(declined(of.hold));
      await composeFor(db(), world, during).providerCalls.advance(of.ask);
      later();
      expect(await openItems(of)).toContain(kind);
      await reported(of, of.hold, of.amount);
      await reported(of, of.hold, of.amount);
      expect(await conflictsOf(of)).toBe(1);
      expect((await appRejection(askNewHold(of))).details).toMatchObject(IN_CONFLICT);
      await closeAllByTwo(of);
      await askNewHold(of);
    },
  );

  test.each(['PROVIDER_NOT_APPLIED', 'SWEEP_ADVANCE_FAILED'] as const)(
    'G-COM-005-59: the provider refused a new hold without trying it, its item is open as %s, and it is reported as made: an alert of its own, and nothing more is held',
    async (kind) => {
      const of = await ask('replaceAuthorization');
      if (kind !== 'PROVIDER_NOT_APPLIED') await openedAs(of, kind);
      fake.scripts.replaceAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'replaceAuthorization'),
      );
      await app.providerCalls.advance(of.ask);
      later();
      expect(await openItems(of)).toContain(kind);
      await reported(of, of.hold, of.amount);
      await reported(of, of.hold, of.amount);
      expect(await conflictsOf(of)).toBe(1);
      expect((await appRejection(askNewHold(of))).details).toMatchObject(IN_CONFLICT);
      await closeAllByTwo(of);
      await askNewHold(of);
    },
  );

  test.each(
    HOLDS.flatMap((operation) =>
      (['SWEEP_ADVANCE_FAILED', 'PROVIDER_NOT_APPLIED'] as const).map(
        (kind) => [operation, kind] as const,
      ),
    ),
  )(
    'G-COM-005-51: %s: another hold is reported without an amount while the item is open as %s: one person does not close it',
    async (operation, kind) => {
      const of = await ask(operation);
      await openedAs(of, kind);
      const { gateway, payouts } = fake.providers;
      const during = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          [operation]: async (...args: never[]) => {
            await reported(of, of.second, null);
            return (gateway[operation] as unknown as (...a: never[]) => unknown)(...args);
          },
        }),
        payouts,
      });
      fake.scripts[operation].script(made(of.hold, of.amount));
      await composeFor(db(), world, during).providerCalls.advance(of.ask);
      later();
      expect(await requestOf(of)).toMatchObject({ resolution: 'APPLIED' });
      expect(await openItems(of)).toEqual([kind]);
      await twoPeopleClose(of);
      expect(await openItems(of)).toEqual([]);
    },
  );

  describe('G-COM-005-51: the provider refuses the request, and another hold was reported for it', () => {
    /** `kind`: what its one item was opened for. */
    async function refusedBesideAnother(
      operation: Operation,
      kind: 'SWEEP_ADVANCE_FAILED' | 'PROVIDER_OUTCOME_UNKNOWN',
    ): Promise<Asked> {
      const of = await ask(operation);
      if (kind === 'SWEEP_ADVANCE_FAILED') await openedAs(of, kind);
      const { gateway, payouts } = fake.providers;
      const during = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          [operation]: async (...args: never[]) => {
            await reported(of, of.second, null);
            return (gateway[operation] as unknown as (...a: never[]) => unknown)(...args);
          },
        }),
        payouts,
      });
      fake.scripts[operation].script(scriptedFailure(PROVIDER_REJECTED, operation));
      await composeFor(db(), world, during).providerCalls.advance(of.ask);
      later();
      expect(await requestOf(of)).toMatchObject({ resolution: 'RECONCILIATION' });
      expect(await openItems(of)).toEqual([kind]);
      return of;
    }
    const KINDS = ['SWEEP_ADVANCE_FAILED', 'PROVIDER_OUTCOME_UNKNOWN'] as const;

    test.each(KINDS)(
      'a first hold (%s): the payment waits, so nobody closes the last item, neither one person nor two; the look at every hold ends both, and another card is taken',
      async (kind) => {
        const of = await refusedBesideAnother('authorize', kind);
        await appRejection(askAnotherCard(of));
        expect(await refusalOf(closeAlone(of, STAFF))).toBe('REQUEST_STUCK');
        const item = await openItem(of);
        const outside = inTx((tx) =>
          app.commands.settleReconciliationItemOutside(tx, {
            actor: person(STAFF),
            reconciliationItemId: item.id,
            reason: 'looked at both at the provider',
            expectedVersion: item.version,
            action: 'STATE',
            finding: 'HOLD_ENDED_AT_PROVIDER',
          }),
        );
        expect(await refusalOf(outside)).toBe('REQUEST_STUCK');
        expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
        expect(await openItems(of)).toEqual([kind]);
        // the other hold still stands: the look ends nothing, and the item stays
        await lookAtAll(of, listed(of, of.second, false));
        await appRejection(confirmAll(of, OTHER_STAFF));
        expect(await openItems(of)).toEqual([kind]);
        await lookAtAll(of, listed(of, of.second));
        expect(await refusalOf(confirmAll(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
        await confirmAll(of, OTHER_STAFF);
        expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
        expect(await openItems(of)).toEqual([]);
        await askAnotherCard(of);
      },
    );

    test.each(KINDS)(
      'a new hold (%s): the payment keeps its earlier hold and waits for nothing; one person does not close the item, two do, and then a new hold can be asked for',
      async (kind) => {
        const of = await refusedBesideAnother('replaceAuthorization', kind);
        await appRejection(askNewHold(of));
        await twoPeopleClose(of, () => askNewHold(of));
        expect((await paymentOf(of.id)).state).toBe('AUTHORIZED');
        expect(await openItems(of)).toEqual([]);
        await askNewHold(of);
      },
    );
  });

  describe('G-COM-005-60: the call answered, and then another hold is reported under its number', () => {
    test.each(HOLDS)(
      '%s, declined: one alert, no other hold until two people closed it',
      async (operation) => {
        const of = await ask(operation);
        fake.scripts[operation].script(declined(of.hold));
        await app.providerCalls.advance(of.ask);
        later();
        await reported(of, of.second, of.amount);
        await reported(of, of.second, of.amount);
        expect(await conflictsOf(of)).toBe(1);
        const next = () => (operation === 'authorize' ? askAnotherCard(of) : askNewHold(of));
        expect((await appRejection(next())).details).toMatchObject(IN_CONFLICT);
        if (operation === 'authorize') {
          await twoPeopleClose(of);
        } else {
          // of a new hold each named one is looked at by itself, and two people settle each
          for (const left of [1, 0]) {
            await look(of, cancelled(await nextHold(of)));
            await confirmRead(of, OTHER_STAFF);
            expect((await paymentOf(of.id)).reported_charge?.holds_to_settle ?? 0).toBe(left);
          }
        }
        expect(await openItems(of)).toEqual([]);
        await next();
      },
    );

    test.each(HOLDS)(
      '%s, made: one alert, and nothing is charged until two people closed it',
      async (operation) => {
        const of = await ask(operation);
        fake.scripts[operation].script(made(of.hold, of.amount));
        await app.providerCalls.advance(of.ask);
        later();
        await reported(of, of.second, of.amount);
        expect(await openItems(of)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
        expect((await appRejection(chargeOf(of))).details).toMatchObject(IN_CONFLICT);
        await twoPeopleClose(of);
        await chargeOf(of);
      },
    );

    test('a report that the other hold was declined tells of nothing', async () => {
      const of = await ask('authorize');
      fake.scripts.authorize.script(declined(of.hold));
      await app.providerCalls.advance(of.ask);
      later();
      await reported(of, of.second, null, 'AUTHORIZATION', 'DECLINED');
      expect(await openItems(of)).toEqual([]);
      await askAnotherCard(of);
    });
  });

  test('authorize: an ordinary "declined": another card is taken at once', async () => {
    const of = await ask('authorize');
    fake.scripts.authorize.script(declined(of.hold));
    await app.providerCalls.advance(of.ask);
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    expect(await openItems(of)).toEqual([]);
    await askAnotherCard(of);
  });

  test('authorize: one hold is reported with another amount and another one without: no look at one of them ends it', async () => {
    const of = await lost('authorize');
    await reported(of, of.hold, wrong);
    await reported(of, of.second, null);
    expect(await requestOf(of)).toMatchObject({ not_taken: { every_hold: true } });
    await lookAtAll(of, listed(of, of.hold), listed(of, of.second));
    expect(await refusalOf(confirmAll(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
    await confirmAll(of, OTHER_STAFF);
    await askAnotherCard(of);
  });

  test.each(HOLDS)(
    '%s: another hold is reported without an amount after a look showed one gone: that look ends nothing',
    async (operation) => {
      const of = await lost(operation);
      await reported(of, of.hold, wrong);
      await look(of, NOTHING, cancelled(of.hold));
      await reported(of, of.second, null);
      await appRejection(confirmRead(of, OTHER_STAFF));
      expect(await openItems(of)).not.toEqual([]);
      expect((await paymentOf(of.id)).state).not.toBe('AUTH_FAILED');
    },
  );

  test('authorize: one of the holds was said to be charged: once two people settled each, another card is taken at once', async () => {
    const of = await lost('authorize');
    await reported(of, of.hold, wrong);
    await reported(of, of.second, wrong);
    await reported(of, of.hold, wrong, 'CAPTURE');
    for (const left of [1, 0]) {
      await look(of, ...(left === 1 ? [NOTHING] : []), cancelled(await nextHold(of)));
      await confirmRead(of, OTHER_STAFF);
      expect((await paymentOf(of.id)).reported_charge?.holds_to_settle ?? 0).toBe(left);
    }
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    expect(await openItems(of)).toEqual([]);
    await askAnotherCard(of);
  });

  test('a charge: one person confirms the charge of the new hold, and an item about the earlier one stays, also when the report named this charge', async () => {
    const of = await ask('replaceAuthorization');
    fake.scripts.replaceAuthorization.script(made(of.hold, of.amount));
    await app.providerCalls.advance(of.ask);
    later();
    const expectedVersion = await versionOf(of.id);
    const charge = followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: of.id,
          expectedVersion,
          reason: 'the work is done',
        }),
      ),
    );
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    await app.providerCalls.advance(charge);
    later();
    const asked = { ...of, ask: charge };
    await reported(asked, of.earlier, of.job.price, 'CAPTURE');
    await reported(asked, of.hold, of.amount, 'CAPTURE');
    expect(await openItems(asked)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
    await decide(asked, 'CONFIRM', STAFF);
    expect((await paymentOf(of.id)).state).toBe('CAPTURED');
    expect(await openItems(asked)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
  });

  test('a release: reported as done after its answer was lost, and then the hold is said to be charged: one person cannot confirm it, two people settle it', async () => {
    const of = await ask('authorize');
    fake.scripts.authorize.script(made(of.hold, of.amount));
    await app.providerCalls.advance(of.ask);
    later();
    const scope = world.scopes.get(of.job.workOrderId);
    if (scope === undefined) throw new Error('no job');
    world.scopes.set(of.job.workOrderId, {
      ...scope,
      workOrderState: 'CANCELLED',
      workStart: 'NOT_STARTED',
    });
    fake.scripts.releaseAuthorization.script(
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
    );
    await app.jobs.releaseHolds({ now: world.now });
    later();
    const release = (await paymentOf(of.id)).hold_release_request;
    if (release === null) throw new Error('no request to free the hold');
    const asked = { ...of, ask: { ...of.ask, operationId: release.operation_id } };
    await reported(asked, of.hold, of.amount, 'AUTHORIZATION_RELEASE');
    await reported({ ...asked, ask: of.ask }, of.hold, of.amount, 'CAPTURE');
    const { data } = await decide(asked, 'CONFIRM', STAFF);
    expect(data).toMatchObject({ result: 'RECONCILIATION' });
    expect((await paymentOf(of.id)).hold_release).toBe('PENDING');
    expect(await openItems(of)).not.toEqual([]);
    await look(asked, cancelled(of.hold));
    expect(await refusalOf(confirmRead(asked, STAFF))).toBe('SECOND_PERSON_NEEDED');
    await confirmRead(asked, OTHER_STAFF);
    expect((await paymentOf(of.id)).hold_release).toBe('RELEASED');
    expect(await openItems(of)).toEqual([]);
  });
});
