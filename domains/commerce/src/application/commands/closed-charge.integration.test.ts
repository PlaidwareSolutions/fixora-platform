import { randomUUID } from 'node:crypto';

import { type Money, applyRate, basisPoints } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  readPaymentCall,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  forgetAnswerAmounts,
  paymentWebhookData,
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
import {
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { chargedFeeRule } from './provider-record.js';

/**
 * G-COM-005-12: a charge the provider made although Fixora's attempt reads declined or unknown
 * (ADR-0019 PC-5, third amendment of 2026-12-24), on a real PostgreSQL with the scripted provider. The
 * rule every test serves: only the provider's record of the hold itself, showing exactly the held
 * amount as charged and confirmed by a person who saw it, records the charge; it is recorded once, and
 * the card is never asked again. Test amounts and references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');
const ROUNDS = 12;

const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  amount: Money | null,
) => succeed({ status, providerReference: reference, amount, occurredAt: ANSWERED });

interface Asked {
  readonly job: Job;
  readonly paymentId: string;
  /** The provider's reference of the hold; unique, so no other test's report can match it. */
  readonly hold: string;
  /** The last request to charge that was sent. */
  readonly ask: FollowUp;
}

describe('G-COM-005-12: a charge that worked although its attempt reads declined or unknown', () => {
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
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const versionOf = async (id: string) => (await paymentOf(id)).version;
  const intentOf = async (of: Asked, operationId = of.ask.operationId) =>
    (await paymentOf(of.paymentId)).intents.find((i) => i.operation_id === operationId);
  const readOf = async (of: Asked) => (await intentOf(of))?.provider_read;
  const kindsOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();
  const charged = () => appended.filter((e) => e.event_type === 'fixora.commerce.payment_captured');
  const capturesOf = async (of: Asked) =>
    inTx(async (tx: Transaction) => {
      const { rows } = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM commerce.payment_captures WHERE payment_id = $1',
        [of.paymentId],
      );
      return rows[0]?.n;
    });

  /** A held payment, asked to be charged and not sent yet. */
  async function asked(): Promise<Asked> {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', hold, job.price));
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    const version = await versionOf(payment.id);
    const charge = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
    return { job, paymentId: payment.id, hold, ask: followUpOf(charge) };
  }

  type Step = ReturnType<typeof answer>;
  async function sent(step: (of: Asked) => Step): Promise<Asked> {
    const of = await asked();
    fake.scripts.capture.script(step(of));
    await app.providerCalls.advance(of.ask);
    return of;
  }
  const declined = () => sent((of) => answer('DECLINED', of.hold, null));
  const unknown = () => sent(() => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));

  async function retryAsked(of: Asked): Promise<Asked> {
    const expectedVersion = await versionOf(of.paymentId);
    const again = await inTx((tx) =>
      app.commands.retryDeclinedCapture(tx, {
        actor: person(STAFF),
        paymentId: of.paymentId,
        expectedVersion,
        reason: 'another try',
      }),
    );
    return { ...of, ask: followUpOf(again) };
  }

  const shows = (
    of: Asked,
    status: 'SUCCEEDED' | 'DECLINED' | 'PENDING' = 'SUCCEEDED',
    over: {
      readonly reference?: string;
      readonly amount?: Money | null;
      readonly platformFee?: Money;
    } = {},
  ) =>
    succeed({
      found: true,
      subject: 'CAPTURE',
      status,
      providerReference: over.reference ?? of.hold,
      amount: over.amount === undefined ? of.job.price : over.amount,
      occurredAt: REPORTED,
      ...(over.platformFee === undefined ? {} : { platformFee: over.platformFee }),
    });
  const showsNothing = succeed({ found: false as const });

  interface Over {
    readonly actor?: string;
    readonly readId?: string;
    readonly version?: number;
  }
  async function reconcile(of: Asked, action: 'READ' | 'SEND_AGAIN' | 'CONFIRM', over: Over = {}) {
    const version = over.version ?? (await versionOf(of.paymentId));
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(over.actor ?? STAFF),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action,
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(over.readId === undefined ? {} : { providerReadId: over.readId }),
      }),
    );
  }
  /** A staff READ, run as the route runs it: the command, then the read after its commit. */
  async function look(of: Asked, actor = STAFF, action: 'READ' | 'SEND_AGAIN' = 'READ') {
    const result = await reconcile(of, action, { actor });
    return app.providerCalls.advance(followUpOf(result), { resolverUserId: actor });
  }
  async function seenCharged(of: Asked, platformFee?: Money): Promise<string> {
    // an open request is first asked about by its own id, where a charge leaves nothing to find
    const open = (await intentOf(of))?.resolution === null;
    fake.scripts.getPaymentStatus.script(
      ...(open ? [showsNothing] : []),
      shows(of, 'SUCCEEDED', platformFee === undefined ? {} : { platformFee }),
    );
    await look(of);
    const read = await readOf(of);
    expect(read?.found).toBe('SUCCEEDED');
    return String(read?.id);
  }
  const confirm = (of: Asked, readId: string, over: Over = {}) =>
    reconcile(of, 'CONFIRM', { ...over, readId });

  /** A refused step records nothing and asks the card nothing. */
  async function refused(of: Asked, step: () => Promise<unknown>) {
    const before = await kindsOf(of);
    const calls = fake.scripts.capture.callCount;
    const error = await appRejection(step());
    expect((await paymentOf(of.paymentId)).state).toBe('CAPTURE_PENDING');
    expect(await kindsOf(of)).toEqual(before);
    expect(charged()).toEqual([]);
    expect(fake.scripts.capture.callCount).toBe(calls);
    return { code: error.code, details: error.details };
  }
  const notApplicable = (reason: string) => ({
    code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
    details: { reason },
  });

  async function report(
    of: Asked,
    outcome: 'CONFIRMED' | 'DECLINED',
    over: {
      readonly reference?: string;
      readonly amount?: Money | null;
      readonly from?: string;
      readonly settles?: boolean;
    } = {},
  ) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID().slice(0, 12)}`,
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome,
        providerReference: over.reference ?? of.hold,
        amount: over.amount === undefined ? of.job.price : over.amount,
        occurredAt: REPORTED,
        operationId: over.from ?? of.ask.operationId,
      }),
    );
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    if (over.settles === true) {
      expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    }
    return inTx((tx) => app.providerWebhooks.record(tx, delivery));
  }

  /** Closes the alert about conflicting answers; the last alert of a stuck charge stays (FIX-COM-005 box 4). */
  async function closeConflict(of: Asked, actor: string): Promise<void> {
    for (const item of (await paymentOf(of.paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN' || item.kind !== 'PROVIDER_ANSWER_CONFLICT') continue;
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  /** The charge is on the books once, the card was not asked again, and no question is left open. */
  async function chargedOnce(of: Asked, calls: number) {
    const payment = await paymentOf(of.paymentId);
    expect(payment).toMatchObject({ state: 'CAPTURED' });
    expect(await capturesOf(of)).toBe(1);
    expect(payment.fee_splits).toHaveLength(1);
    expect(charged()).toHaveLength(1);
    expect(fake.scripts.capture.callCount).toBe(calls);
    expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
  }

  describe('the hold shows the charge', () => {
    test.each([
      ['declined', declined, 'PROVIDER_DECLINED'],
      [
        'refused for another reason than the card',
        () => sent(() => scriptedFailure(PROVIDER_REJECTED, 'capture')),
        'PROVIDER_NOT_APPLIED',
      ],
      [
        'sent twice and then declined',
        async () => {
          const of = await sent(() => scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
          fake.scripts.capture.script(answer('DECLINED', of.hold, null));
          await look(of, STAFF, 'SEND_AGAIN');
          return of;
        },
        'PROVIDER_NOT_APPLIED',
      ],
    ] as const)(
      'a closed attempt (%s): READ moves nothing; CONFIRM records the charge once',
      async (_name, attempt, item) => {
        const of = await attempt();
        const calls = fake.scripts.capture.callCount;
        const before = await paymentOf(of.paymentId);
        expect((await intentOf(of))?.resolution).toBe('RECONCILIATION');
        const reads = fake.scripts.getPaymentStatus.callCount;
        fake.scripts.getPaymentStatus.script(shows(of));
        expect(await look(of)).toMatchObject({ reconciliationKind: 'CONFIRMATION_REQUIRED' });
        expect(fake.sentInputs('getPaymentStatus').slice(reads)).toEqual([
          { providerReference: of.hold, subject: 'CAPTURE' },
        ]);
        expect(await paymentOf(of.paymentId)).toMatchObject({
          version: before.version,
          state: 'CAPTURE_PENDING',
        });
        // the older item does not say that the money moved, so another one does
        expect(await kindsOf(of)).toEqual(['CONFIRMATION_REQUIRED:OPEN', `${item}:OPEN`]);

        const readId = String((await readOf(of))?.id);
        expect(await confirm(of, readId)).toMatchObject({
          outcome: 'changed',
          data: { result: 'APPLIED', payment: { state: 'CAPTURED' } },
        });
        await chargedOnce(of, calls);
        expect((await intentOf(of))?.resolution).toBe('RECONCILIATION');
        expect(await appRejection(confirm(of, readId))).toMatchObject(notApplicable('RESOLVED'));
        expect(await appRejection(reconcile(of, 'READ'))).toMatchObject(notApplicable('RESOLVED'));
      },
    );

    test('an attempt whose answer was lost: its open request is applied, and CONFIRM must name the read', async () => {
      const of = await unknown();
      const readId = await seenCharged(of);
      expect(await kindsOf(of)).toEqual([
        'CONFIRMATION_REQUIRED:OPEN',
        'PROVIDER_OUTCOME_UNKNOWN:OPEN',
      ]);
      expect(await refused(of, () => reconcile(of, 'CONFIRM'))).toEqual(notApplicable('OPEN'));
      await confirm(of, readId);
      await chargedOnce(of, 1);
      expect((await intentOf(of))?.resolution).toBe('APPLIED');
    });

    test('a second try that was declined too, or never answered: the last request sent stands for both', async () => {
      for (const last of [
        (of: Asked) => answer('DECLINED', of.hold, null),
        () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
      ]) {
        appended.length = 0;
        const first = await declined();
        const of = await retryAsked(first);
        fake.scripts.capture.script(last(of));
        await app.providerCalls.advance(of.ask);
        const calls = fake.scripts.capture.callCount;
        expect(await refused(first, () => reconcile(first, 'READ'))).toEqual(
          notApplicable('RESOLVED'),
        );
        await confirm(of, await seenCharged(of));
        await chargedOnce(of, calls);
        // news about the replaced first request is still a contradiction for a person
        await report(of, 'CONFIRMED', { from: first.ask.operationId });
        expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        expect(await capturesOf(of)).toBe(1);
      }
    });

    describe('two tries that carried different fees: the hold does not say which one was charged', () => {
      const twoTries = async (secondRateBps: number) => {
        const first = await declined();
        world.policies.set('commerce.platform-fee', {
          version: 2,
          values: { feeRateBps: secondRateBps },
        });
        const of = await retryAsked(first);
        fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
        await app.providerCalls.advance(of.ask);
        return of;
      };

      /** The charge is on the books once, with no fee, so the company's pay waits; the card was not asked again. */
      const chargedWithoutFee = async (of: Asked, calls: number) => {
        const { amountMinor } = of.job.price;
        const payer = { kind: 'payer' as const, userId: of.job.payerUserId };
        const payment = await paymentOf(of.paymentId);
        expect(payment).toMatchObject({
          state: 'CAPTURED',
          capture: { amount: { amount_minor: Number(amountMinor) } },
          fee_splits: [],
          recorded_charge: true,
          charge_difference: {
            reason: 'APPROVED_PRICE',
            authorized: { amount_minor: Number(amountMinor) },
            owed_back: { amount_minor: 0 },
          },
        });
        expect(await capturesOf(of)).toBe(1);
        expect(charged()).toHaveLength(1);
        expect(fake.scripts.capture.callCount).toBe(calls);
        expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
        // the payer is charged what they authorized, and nothing about an unfinished job is said
        expect(await app.queries.getPayment(payer, of.paymentId)).toMatchObject({
          state: 'CAPTURED',
          unfinished_work_charge: null,
        });
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 86_400_000) });
        const company = await app.queries.getContractorPayouts(of.job.payeeOrganizationId);
        expect(company.payouts).toEqual([]);
        expect(company.pay_waiting.map((row) => row.work_order_id)).toEqual([of.job.workOrderId]);
      };

      test.each([
        ['names no fee after tries with different ones', 2_000, undefined],
        ['names a fee that no try asked for', 2_000, usd(1n)],
        ['names another fee than the one that every try asked for', TEST_FEE_BPS, usd(1n)],
      ] as const)(
        'G-COM-005-21: the provider %s: never by one person; two people record the charge without a fee, and no payout follows',
        async (_name, bps, taken) => {
          const of = await twoTries(bps);
          const calls = fake.scripts.capture.callCount;
          const readId = await seenCharged(of, taken);
          expect((await paymentOf(of.paymentId)).reported_charge).toMatchObject({
            operation_id: of.ask.operationId,
            read_by_user_id: STAFF,
            shown: 'CHARGED',
          });
          expect(await refused(of, () => confirm(of, readId))).toEqual(
            notApplicable('SECOND_PERSON_NEEDED'),
          );
          expect(await kindsOf(of)).toContain('CONFIRMATION_REQUIRED:OPEN');
          expect(await confirm(of, readId, { actor: OTHER_STAFF })).toMatchObject({
            outcome: 'changed',
            data: { result: 'APPLIED', payment: { state: 'CAPTURED' } },
          });
          await chargedWithoutFee(of, calls);
          expect(await appRejection(confirm(of, readId, { actor: OTHER_STAFF }))).toMatchObject(
            notApplicable('RESOLVED'),
          );
        },
      );

      test('two confirmations at once record that charge once', async () => {
        const of = await twoTries(2_000);
        const calls = fake.scripts.capture.callCount;
        const readId = await seenCharged(of);
        const both = await Promise.allSettled(
          [1, 2].map(() => confirm(of, readId, { actor: OTHER_STAFF })),
        );
        expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
        await chargedWithoutFee(of, calls);
      });

      test('a report since the read that says something else stops it', async () => {
        const of = await twoTries(2_000);
        const readId = await seenCharged(of);
        await report(of, 'CONFIRMED', { amount: usd(of.job.price.amountMinor - 1n) });
        expect(await refused(of, () => confirm(of, readId, { actor: OTHER_STAFF }))).toEqual(
          notApplicable('REPORT_DISAGREES'),
        );
      });

      test('whoever closed an alert about conflicting answers does not record it either; somebody else does', async () => {
        const of = await twoTries(2_000);
        const calls = fake.scripts.capture.callCount;
        await report(of, 'CONFIRMED');
        await closeConflict(of, OTHER_STAFF);
        const readId = await seenCharged(of);
        for (const actor of [STAFF, OTHER_STAFF]) {
          expect(await refused(of, () => confirm(of, readId, { actor }))).toEqual(
            notApplicable('SECOND_PERSON_NEEDED'),
          );
        }
        await confirm(of, readId, { actor: randomUUID() });
        await chargedWithoutFee(of, calls);
      });

      test('a read that no person asked for is recorded by nobody', async () => {
        const of = await twoTries(2_000);
        fake.scripts.getPaymentStatus.script(shows(of));
        await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ')));
        const readId = String((await readOf(of))?.id);
        for (const actor of [STAFF, OTHER_STAFF]) {
          expect(await refused(of, () => confirm(of, readId, { actor }))).toEqual(
            notApplicable('FEES_DIFFER'),
          );
        }
        expect((await paymentOf(of.paymentId)).fee_splits).toEqual([]);
        expect(await kindsOf(of)).toContain('CONFIRMATION_REQUIRED:OPEN');
      });

      test.each([
        ['the first', TEST_FEE_BPS, 1],
        ['the second', 2_000, 2],
      ] as const)(
        'G-COM-005-21: the provider names the fee it took, that of %s try: the charge is split by exactly that rule',
        async (_name, bps, policyVersion) => {
          const of = await twoTries(2_000);
          const calls = fake.scripts.capture.callCount;
          const taken = applyRate(of.job.price, basisPoints(bps), 'down');
          await confirm(of, await seenCharged(of, taken));
          await chargedOnce(of, calls);
          const [split] = (await paymentOf(of.paymentId)).fee_splits;
          expect(split).toMatchObject({
            platform_fee: { amount_minor: Number(taken.amountMinor) },
            payee_amount: { amount_minor: Number(of.job.price.amountMinor - taken.amountMinor) },
            policy_version: policyVersion,
          });
        },
      );

      test('the same number in another currency is not the fee of any try', async () => {
        const of = await twoTries(2_000);
        const runtime = runtimeFor(db(), world, fake.providers);
        const ruleFor = (currency: Money['currency']) =>
          inTx(async (tx) => {
            const { amountMinor } = applyRate(of.job.price, basisPoints(2_000), 'down');
            const intents = await runtime.intents.listIntentsForPayment(tx, of.paymentId);
            const intent = intents.find((one) => one.operationId === of.ask.operationId);
            if (intent === undefined) throw new Error('no request');
            return chargedFeeRule(runtime, tx, intent, { amountMinor, currency });
          });
        expect(await ruleFor(of.job.price.currency)).toMatchObject({ rate: { bps: 2_000n } });
        expect(await ruleFor('CAD' as never)).toBeUndefined();
      });

      test('a later read that names no fee takes the answer back', async () => {
        const of = await twoTries(2_000);
        await seenCharged(of, applyRate(of.job.price, basisPoints(2_000), 'down'));
        const readId = await seenCharged(of);
        expect(await refused(of, () => confirm(of, readId))).toEqual(
          notApplicable('SECOND_PERSON_NEEDED'),
        );
      });

      test('a newer version of the rule with the same fee stops nothing', async () => {
        const of = await twoTries(TEST_FEE_BPS);
        const calls = fake.scripts.capture.callCount;
        await confirm(of, await seenCharged(of));
        await chargedOnce(of, calls);
      });
    });

    test('a second try that Fixora stopped before the send: the request that was sent is the one to ask about', async () => {
      const first = await declined();
      // it carried another fee, but never to the provider
      world.policies.set('commerce.platform-fee', { version: 2, values: { feeRateBps: 2_000 } });
      const second = await retryAsked(first);
      expect(await refused(first, () => reconcile(first, 'READ'))).toEqual(notApplicable('OPEN'));
      await report(first, 'CONFIRMED');
      await app.providerCalls.advance(second.ask);
      expect(fake.scripts.capture.callCount).toBe(1);
      await confirm(first, await seenCharged(first));
      await chargedOnce(first, 1);
      // the report that agrees changes nothing, whichever way it comes again
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    });

    test('is audited: who asked, what the record said, and who confirmed', async () => {
      const of = await declined();
      fake.scripts.getPaymentStatus.script(shows(of));
      await look(of, OTHER_STAFF);
      const readId = String((await readOf(of))?.id);
      await confirm(of, readId);
      const about = async (actorId: string, action: string) =>
        (await readAuditEvents(db(), { actorId })).filter(
          (r) => r.resource_id === of.paymentId && r.action === action,
        );
      const said = { provider_read: 'SUCCEEDED', provider_read_id: readId };
      expect(await about(OTHER_STAFF, 'payment.reconcile.read-result')).toMatchObject([
        { after_summary: { operation_id: of.ask.operationId, ...said } },
      ]);
      expect(await about(STAFF, 'payment.reconcile.confirm')).toMatchObject([
        {
          reason: 'looked at the provider',
          after_summary: { confirmed_by_user_id: STAFF, ...said },
        },
      ]);
    });
  });

  describe('what does not count', () => {
    test.each([
      // G-COM-005-16: a fact that two people record ("every payment that waits"), never one alone
      ['less than the hold', { amount: usd(12_549n) }, 'SECOND_PERSON_NEEDED'],
      ['more than the hold', { amount: usd(12_551n) }, 'SECOND_PERSON_NEEDED'],
      ['no amount', { amount: null }, 'NOTHING_TO_CONFIRM'],
      ['another hold', { reference: 'pi_not_this_one' }, 'NOTHING_TO_CONFIRM'],
    ] as const)('charged with %s', async (_name, over, reason) => {
      for (const attempt of [declined, unknown]) {
        const of = await attempt();
        const open = (await intentOf(of))?.resolution === null;
        fake.scripts.getPaymentStatus.script(
          ...(open ? [showsNothing] : []),
          shows(of, 'SUCCEEDED', over),
        );
        await look(of);
        const read = await readOf(of);
        expect(read?.found).toBe('NOTHING');
        expect(await refused(of, () => confirm(of, String(read?.id)))).toEqual(
          notApplicable(reason),
        );
      }
    });

    test('a hold that is still held, a charge in progress, or a read without an answer', async () => {
      const of = await declined();
      for (const [shown, found] of [
        [showsNothing, 'NOTHING'],
        [shows(of, 'PENDING', { amount: null }), 'NOTHING'],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), 'NOTHING'],
      ] as const) {
        fake.scripts.getPaymentStatus.script(shown);
        expect(await look(of)).toEqual({ kind: 'RESOLVED', resolution: 'RECONCILIATION' });
        const read = await readOf(of);
        expect(read?.found).toBe(found);
        expect(await refused(of, () => confirm(of, String(read?.id)))).toEqual(
          notApplicable('NOTHING_TO_CONFIRM'),
        );
      }
    });

    test.each([
      ['its request is open', false],
      ['a report that it was declined closed its request', true],
    ])('while the charge is still on its way, nobody asks about it: %s', async (_name, closed) => {
      const of = await asked();
      let started: () => void = () => undefined;
      let answerNow: () => void = () => undefined;
      const sending = new Promise<void>((done) => (started = done));
      const gate = new Promise<void>((done) => (answerNow = done));
      const { gateway, payouts } = fake.providers;
      const paused = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          capture: async (...args: Parameters<typeof gateway.capture>) => {
            started();
            await gate;
            return gateway.capture(...args);
          },
        }),
        payouts,
      });
      fake.scripts.capture.script(answer('SUCCEEDED', of.hold, of.job.price));
      const running = composeFor(db(), world, paused, { outbox }).providerCalls.advance(of.ask);
      await sending;
      if (closed) {
        await report(of, 'DECLINED');
        expect((await intentOf(of))?.resolution).toBe('RECONCILIATION');
        expect(await refused(of, () => reconcile(of, 'READ'))).toEqual(notApplicable('OPEN'));
      } else {
        await look(of);
      }
      const whileOut = await readOf(of);
      answerNow();
      await running;
      expect(whileOut).toBeNull();
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
      if (closed) await confirm(of, await seenCharged(of));
      await chargedOnce(of, 1);
    });
  });

  describe('something changed between the read and the confirmation', () => {
    test('a newer read, whatever it found, refuses the one the person saw', async () => {
      const of = await declined();
      const old = await seenCharged(of);
      fake.scripts.getPaymentStatus.script(showsNothing);
      await look(of);
      expect(await refused(of, () => confirm(of, old))).toEqual(notApplicable('READ_REPLACED'));
    });

    test('a report that it was declined stops the confirmation until the provider is asked again; an older one does not', async () => {
      const of = await declined();
      await report(of, 'DECLINED');
      const readId = await seenCharged(of);
      await report(of, 'DECLINED');
      expect(await refused(of, () => confirm(of, readId))).toEqual(
        notApplicable('REPORT_DISAGREES'),
      );
      await confirm(of, await seenCharged(of));
      await chargedOnce(of, 1);
    });

    /** What the provider shows is what was asked, and something said otherwise: two people, never one. */
    async function chargedByTwo(of: Asked) {
      const readId = await seenCharged(of);
      expect(await refused(of, () => confirm(of, readId))).toEqual(
        notApplicable('SECOND_PERSON_NEEDED'),
      );
      const { callCount } = fake.scripts.capture;
      await confirm(of, readId, { actor: OTHER_STAFF });
      // nothing is sent again
      await chargedOnce(of, callCount);
    }
    async function neverCharged(of: Asked) {
      const readId = await seenCharged(of);
      for (const actor of [STAFF, OTHER_STAFF]) {
        expect(await refused(of, () => confirm(of, readId, { actor }))).toEqual(
          notApplicable('REPORT_DISAGREES'),
        );
      }
    }

    test.each([
      ['another amount was charged needs a second person', { amount: usd(4_000n) }, chargedByTwo],
      ['another hold was charged stops it for good', { reference: 'pi_another_one' }, neverCharged],
      [
        'another hold was charged stops it for good, without an amount too',
        { reference: 'pi_another_one', amount: null },
        neverCharged,
      ],
    ] as const)(
      'a report that %s, also when it names the replaced attempt',
      async (_name, over, then) => {
        const first = await declined();
        const of = await retryAsked(first);
        fake.scripts.capture.script(answer('DECLINED', of.hold, null));
        await app.providerCalls.advance(of.ask);
        await report(of, 'CONFIRMED', { ...over, from: first.ask.operationId });
        await then(of);
      },
    );

    /** A report says it was declined while the call is on its way; then the call answers. */
    async function answeredLate(
      own: (of: Asked) => Step,
      over: { readonly settles?: boolean } = {},
    ): Promise<Asked> {
      const of = await asked();
      let answerNow: () => void = () => undefined;
      let started: () => void = () => undefined;
      const gate = new Promise<void>((done) => (answerNow = done));
      const sending = new Promise<void>((done) => (started = done));
      const { gateway, payouts } = fake.providers;
      const slow = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          capture: async (...args: Parameters<typeof gateway.capture>) => {
            started();
            await gate;
            return gateway.capture(...args);
          },
        }),
        payouts,
      });
      const outcome = composeFor(db(), world, slow, { outbox }).providerCalls.advance(of.ask);
      await sending;
      await report(of, 'DECLINED', { settles: over.settles === true });
      fake.scripts.capture.script(own(of));
      answerNow();
      await outcome;
      return of;
    }
    const FORTY = usd(4_000n);

    test.each([
      [
        'the only answer',
        async () => {
          const of = await sent((asked) => answer('SUCCEEDED', asked.hold, FORTY));
          expect(await kindsOf(of)).toEqual(['PROVIDER_FACT_REFUSED:OPEN']);
          return of;
        },
        chargedByTwo,
      ],
      [
        'after a report',
        () => answeredLate((of) => answer('SUCCEEDED', of.hold, FORTY)),
        chargedByTwo,
      ],
      [
        'after a report that settled the call',
        () => answeredLate((of) => answer('SUCCEEDED', of.hold, FORTY), { settles: true }),
        chargedByTwo,
      ],
      [
        'after a report, for another hold',
        () =>
          answeredLate((of) => answer('SUCCEEDED', 'pi_another_one', of.job.price), {
            settles: true,
          }),
        neverCharged,
      ],
    ] as const)(
      "the charge's own answer for another amount needs a second person, one for another hold stops it: %s",
      async (_name, attempt, then) => {
        await then(await attempt());
      },
    );

    test.each([false, true])(
      'its own answer saved before its amount was kept needs a second person too (a report had settled the call: %s)',
      async (settles) => {
        const of = await answeredLate((asked) => answer('SUCCEEDED', asked.hold, FORTY), {
          settles,
        });
        await inTx((tx) => forgetAnswerAmounts(tx, of.ask.operationId));
        await chargedByTwo(of);
      },
    );

    test.each([false, true])(
      'its own answer for the same amount and hold does not stop it (a report had settled the call: %s)',
      async (settles) => {
        const of = await answeredLate((asked) => answer('SUCCEEDED', asked.hold, asked.job.price), {
          settles,
        });
        await confirm(of, await seenCharged(of));
        await chargedOnce(of, 1);
      },
    );

    test('an answer that was recorded since and not applied yet goes the ordinary way, not by the read', async () => {
      let recorded = false;
      // the process stops after each transaction of the check in turn, until it stops right in between
      for (let stopAfter = 1; !recorded && stopAfter < 10; stopAfter += 1) {
        const of = await unknown();
        const readId = await seenCharged(of);
        fake.scripts.getPaymentStatus.script(shows(of, 'DECLINED'));
        const again = followUpOf(await reconcile(of, 'READ'));
        let done = 0;
        const stopping: Database = Object.freeze({
          ...db(),
          transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
            done += 1;
            if (done > stopAfter) return Promise.reject(new Error('the process stopped'));
            return db().transaction(work);
          },
        });
        await composeFor(stopping, world, fake.providers, { outbox })
          .providerCalls.advance(again, { resolverUserId: STAFF })
          .catch(() => undefined);
        const call = await inTx((tx) => readPaymentCall(tx, of.ask.operationId));
        recorded = call?.status === 'DECLINED' && (await intentOf(of))?.resolution === null;
        if (recorded) {
          expect(await refused(of, () => confirm(of, readId))).toEqual(
            notApplicable('READ_REPLACED'),
          );
        }
        fake.scripts.getPaymentStatus.reset();
      }
      expect(recorded).toBe(true);
    });

    test('a payment that moved meanwhile is a stale version', async () => {
      const of = await declined();
      const readId = await seenCharged(of);
      const version = (await versionOf(of.paymentId)) - 1;
      expect(await refused(of, () => confirm(of, readId, { version }))).toMatchObject({
        code: 'VERSION_CONFLICT',
      });
    });
  });

  describe('who may confirm', () => {
    test('never the payer and never a member of the company being paid', async () => {
      const of = await declined();
      const readId = await seenCharged(of);
      const member = randomUUID();
      world.memberships.set(member, [of.job.payeeOrganizationId]);
      for (const actor of [of.job.payerUserId, member]) {
        expect(await refused(of, () => confirm(of, readId, { actor }))).toMatchObject({
          code: 'COMMERCE_ACTOR_NOT_PERMITTED',
        });
      }
    });

    test('whoever closed an alert about conflicting answers on any attempt is refused; a colleague is not', async () => {
      const first = await declined();
      const of = await retryAsked(first);
      fake.scripts.capture.script(answer('DECLINED', of.hold, null));
      await app.providerCalls.advance(of.ask);
      await report(of, 'CONFIRMED', { from: first.ask.operationId });
      expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      await closeConflict(of, STAFF);
      expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:RESOLVED');
      const readId = await seenCharged(of);
      expect(await refused(of, () => confirm(of, readId, { actor: STAFF }))).toEqual(
        notApplicable('SECOND_PERSON_NEEDED'),
      );
      await confirm(of, readId, { actor: OTHER_STAFF });
      await chargedOnce(of, 2);
    });
  });

  test('a charge of another amount: whoever closed the alert about conflicting answers does not record it; somebody else does', async () => {
    const of = await declined();
    const amount = usd(of.job.price.amountMinor - 1n);
    await report(of, 'CONFIRMED', { amount });
    expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    await closeConflict(of, OTHER_STAFF);
    expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:RESOLVED');
    fake.scripts.getPaymentStatus.script(shows(of, 'SUCCEEDED', { amount }));
    await look(of);
    const readId = String((await readOf(of))?.id);
    expect(await refused(of, () => confirm(of, readId, { actor: OTHER_STAFF }))).toEqual(
      notApplicable('SECOND_PERSON_NEEDED'),
    );
    await confirm(of, readId, { actor: randomUUID() });
    expect(await paymentOf(of.paymentId)).toMatchObject({
      state: 'CAPTURED',
      capture: { amount: { amount_minor: Number(amount.amountMinor) } },
      fee_splits: [],
    });
  });

  describe('the card is not asked again', () => {
    test('once the record showed the charge, no second try is asked or sent, whatever a later read says', async () => {
      const pressed = await declined();
      await seenCharged(pressed);
      fake.scripts.getPaymentStatus.script(showsNothing);
      await look(pressed);
      expect(await refused(pressed, () => retryAsked(pressed))).toMatchObject({
        details: { precondition: 'CHARGE_REPORTED' },
      });
    });

    test('a second try pressed while the provider was being asked: the send is stopped', async () => {
      const first = await declined();
      let second: Asked | undefined;
      const { gateway, payouts } = fake.providers;
      const slow = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          getPaymentStatus: async (...args: Parameters<typeof gateway.getPaymentStatus>) => {
            second = await retryAsked(first);
            return gateway.getPaymentStatus(...args);
          },
        }),
        payouts,
      });
      const read = followUpOf(await reconcile(first, 'READ'));
      fake.scripts.getPaymentStatus.script(shows(first));
      await composeFor(db(), world, slow, { outbox }).providerCalls.advance(read, {
        resolverUserId: STAFF,
      });
      if (second === undefined) throw new Error('no second try');
      const { ask } = second;
      const outcome = await app.providerCalls.advance(ask);
      expect(outcome).toMatchObject({ reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
      expect(fake.scripts.capture.callCount).toBe(1);
      await confirm(first, await seenCharged(first));
      await chargedOnce(first, 1);
    });
  });

  test('the item that says the hold was charged cannot be closed instead of confirmed', async () => {
    for (const attempt of [declined, unknown]) {
      const of = await attempt();
      const readId = await seenCharged(of);
      const close = async (kind: string) => {
        const item = (await paymentOf(of.paymentId)).reconciliation_items.find(
          (i) => i.kind === kind,
        );
        if (item === undefined) throw new Error(`no ${kind} item`);
        return inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'looked at it',
            expectedVersion: item.version,
          }),
        );
      };
      const waiting = () => close('CONFIRMATION_REQUIRED');
      const reason = attempt === declined ? 'CONFIRMATION_WAITING' : 'INTENT_OPEN';
      expect(await refused(of, waiting)).toEqual(notApplicable(reason));
      if (attempt === declined) {
        // as the last alert of all it also shows a stuck request: the answer that names the way out wins
        await close('PROVIDER_DECLINED');
        expect(await kindsOf(of)).toEqual([
          'CONFIRMATION_REQUIRED:OPEN',
          'PROVIDER_DECLINED:RESOLVED',
        ]);
        expect(await refused(of, waiting)).toEqual(notApplicable(reason));
      }
      await confirm(of, readId);
      appended.length = 0;
    }
  });

  test('an open item about the customer record: the charge gets its own item, and confirming it leaves that one open', async () => {
    const of = await declined();
    const spare = await inTx((tx) => openCustomerItem(tx, of, fake.providers.provider));
    const readId = await seenCharged(of);
    const statusOfSpare = async () =>
      (await paymentOf(of.paymentId)).reconciliation_items.find((item) => item.id === spare)
        ?.status;
    expect(
      (await kindsOf(of)).filter((kind) => kind === 'CONFIRMATION_REQUIRED:OPEN'),
    ).toHaveLength(2);
    await confirm(of, readId);
    expect((await paymentOf(of.paymentId)).state).toBe('CAPTURED');
    expect(await statusOfSpare()).toBe('OPEN');
    expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([
      'CONFIRMATION_REQUIRED:OPEN',
    ]);
  });

  test('nor can it when a newer check shows a charge of another amount', async () => {
    const of = await declined();
    await seenCharged(of);
    fake.scripts.getPaymentStatus.script(shows(of, 'SUCCEEDED', { amount: usd(4_000n) }));
    await look(of);
    expect(await kindsOf(of)).toContain('CONFIRMATION_REQUIRED:OPEN');
    const item = (await paymentOf(of.paymentId)).reconciliation_items.find(
      (i) => i.kind === 'CONFIRMATION_REQUIRED',
    );
    const close = () =>
      inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        }),
      );
    expect(await refused(of, close)).toEqual(notApplicable('CONFIRMATION_WAITING'));
  });

  describe('news after the confirmation', () => {
    const less = () => ({ amount: usd(4_000n) });
    const elsewhere = () => ({ reference: `pi_${randomUUID().slice(0, 12)}` });
    test.each([
      ['less, of a declined one', declined, less, 'RECONCILIATION'],
      ['less, of a lost one', unknown, less, 'RECONCILIATION'],
      ['on another hold, of a lost one', unknown, elsewhere, 'RECONCILIATION'],
      // the call record names another hold, so the report joins nothing yet: the sweep judges it
      ['on another hold, of a declined one', declined, elsewhere, 'HELD'],
    ] as const)(
      'a report that something else was charged is never taken for the same: %s',
      async (_name, attempt, over, disposition) => {
        const of = await attempt();
        await confirm(of, await seenCharged(of));
        expect(await report(of, 'CONFIRMED', over())).toMatchObject({ disposition });
        const alerted = (await kindsOf(of)).includes('PROVIDER_ANSWER_CONFLICT:OPEN');
        expect(alerted).toBe(disposition === 'RECONCILIATION');
        expect(await capturesOf(of)).toBe(1);
      },
    );

    test.each([
      ['declined', declined],
      ['unknown', unknown],
    ] as const)(
      'a report that agrees changes nothing; one that says declined moves nothing and reaches a person (%s)',
      async (_name, attempt) => {
        const of = await attempt();
        await confirm(of, await seenCharged(of));
        const before = await paymentOf(of.paymentId);
        for (let i = 0; i < 2; i += 1) {
          expect(await report(of, 'CONFIRMED')).toMatchObject({ disposition: 'ALREADY_APPLIED' });
        }
        expect(await paymentOf(of.paymentId)).toEqual(before);
        await chargedOnce(of, 1);
        expect(await report(of, 'DECLINED')).toMatchObject({ disposition: 'RECONCILIATION' });
        expect((await paymentOf(of.paymentId)).state).toBe('CAPTURED');
        expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      },
    );
  });

  describe('two at once', () => {
    test('two confirmations of one read: the charge is recorded once', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await (round % 2 === 0 ? declined : unknown)();
        const readId = await seenCharged(of);
        const version = await versionOf(of.paymentId);
        appended.length = 0;
        const done = await Promise.allSettled([
          confirm(of, readId, { version }),
          confirm(of, readId, { version, actor: OTHER_STAFF }),
        ]);
        expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(charged()).toHaveLength(1);
        expect(await capturesOf(of)).toBe(1);
      }
    });

    test('a confirmation and a report of the same charge: recorded once, in either order', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await (round % 2 === 0 ? declined : unknown)();
        const readId = await seenCharged(of);
        const version = await versionOf(of.paymentId);
        appended.length = 0;
        const [confirmed] = await Promise.allSettled([
          confirm(of, readId, { version }),
          report(of, 'CONFIRMED'),
        ]);
        expect(await capturesOf(of)).toBe(confirmed.status === 'fulfilled' ? 1 : 0);
        expect(charged()).toHaveLength(confirmed.status === 'fulfilled' ? 1 : 0);
        // a report that came first leaves the charge to a person, who can still confirm
        if (confirmed.status === 'rejected') {
          expect((await kindsOf(of)).some((kind) => kind.endsWith(':OPEN'))).toBe(true);
        }
      }
    });
  });
});
