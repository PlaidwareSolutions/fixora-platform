import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type MoneyCallAnswer,
  type PaymentCallRequest,
  type StatusAnswer,
  callPaymentProvider,
  readPaymentWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedOutcome,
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

import type { CommerceApplication, FollowUp } from '../../contracts/application.js';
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
  person,
  seedJob,
  seedPayeeReference,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * G-COM-005-29 (FIX-COM-005 box 4): a hold whose answer and report disagree, and a hold or a charge whose request
 * number had already carried another request. One person reads at the provider what is there, another one confirms
 * it, and nothing is sent: the payment ends and the homeowner enters a card again, or the charge is tried again.
 * Real PostgreSQL, scripted provider, test amounts and references only.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
const WINDOW = 23 * 3_600;
const THIRD_STAFF = randomUUID();
const NOT_FOUND = succeed({ found: false as const });
const NOTHING = succeed({ found: false as const, nothingTaken: true as const });

type Step = ScriptedOutcome<StatusAnswer>;
type MoneyStep = ScriptedOutcome<MoneyCallAnswer>;
type Status = 'SUCCEEDED' | 'DECLINED' | 'PENDING';

interface Asked {
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  readonly ask: FollowUp;
}

describe('G-COM-005-29: nobody knows what became of a hold or a charge', () => {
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
    fake = createScriptedPaymentProvider();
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
  const itemsOf = async (of: Asked) =>
    (await paymentOf(of.id)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();
  /** Everything that a request to the provider could have moved money with. */
  const sends = () =>
    fake.scripts.authorize.callCount +
    fake.scripts.capture.callCount +
    fake.scripts.releaseAuthorization.callCount;
  const answer = (status: Status, reference: string | null, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });

  async function askHold(job: Job): Promise<Asked> {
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
        scopeVersionId: job.scopeVersionId,
      }),
    );
    return {
      job,
      id: payment.id,
      hold: `pi_${randomUUID().slice(0, 12)}`,
      ask: followUpOf(asked),
    };
  }
  async function asked(): Promise<Asked> {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    return askHold(job);
  }
  /** Sends under the number of this request without Commerce, which never hears the answer. */
  const sendAs = (request: PaymentCallRequest) =>
    callPaymentProvider(db(), fake.providers, request, {
      correlationId: 'test',
      cancellation: NEVER_CANCELLED,
    });
  const holdRequest = (of: Asked, amount: Money): PaymentCallRequest => ({
    operation: 'authorize',
    input: {
      operationId: of.ask.operationId,
      customerReference: 'cus_other',
      paymentMethodReference: 'pm_test_1',
      amount,
    },
  });

  async function report(
    of: Asked,
    over: {
      readonly subject?: 'AUTHORIZATION' | 'CAPTURE';
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      readonly reference?: string | null;
      readonly amount?: Money | null;
    } = {},
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const { subject = 'AUTHORIZATION', outcome = 'CONFIRMED' } = over;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject,
        outcome,
        providerReference: over.reference === undefined ? of.hold : over.reference,
        amount: over.amount === undefined ? of.job.price : over.amount,
        occurredAt: AT,
        ...(subject === 'CAPTURE' ? {} : { operationId: of.ask.operationId }),
      }),
    );
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, delivery);
    });
  }

  /** The provider answered one thing and reported another. */
  async function disagree(
    said: 'SUCCEEDED' | 'DECLINED',
    reported: Parameters<typeof report>[1] = {},
  ): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(answer(said, of.hold, said === 'DECLINED' ? null : of.job.price));
    await sendAs(holdRequest(of, of.job.price));
    await report(of, { outcome: said === 'SUCCEEDED' ? 'DECLINED' : 'CONFIRMED', ...reported });
    expect(await itemsOf(of)).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
    expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
    return of;
  }

  /** The number of the hold had already carried this other request for one. */
  async function numberUsed(was: (of: Asked) => MoneyStep): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(was(of));
    await sendAs(holdRequest(of, usd(100n)));
    const sent = sends();
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({
      reconciliationKind: 'PROVIDER_CALL_MISMATCH',
      resolved: true,
    });
    expect(sends()).toBe(sent);
    return of;
  }
  const lost = () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize');

  /** The provider's record of the hold itself. */
  const shows = (
    of: Asked,
    status: Status,
    amount: Money | null = null,
    platformFee?: Money,
  ): Step =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status,
      providerReference: of.hold,
      amount,
      occurredAt: AT,
      ...(platformFee === undefined ? {} : { platformFee }),
    });
  const stands = (of: Asked): Step =>
    succeed({ found: false as const, holdStands: true as const, heldAmount: of.job.price });

  async function reconcile(
    of: Asked,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN',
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
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  }
  async function look(of: Asked, ...steps: readonly Step[]) {
    fake.scripts.getPaymentStatus.script(...steps);
    const sent = sends();
    const calls = fake.scripts.getPaymentStatus.callCount;
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    expect(fake.scripts.getPaymentStatus.callCount).toBe(calls + steps.length);
    expect(sends()).toBe(sent);
  }
  const readId = async (of: Asked) => (await requestOf(of)).provider_read?.id ?? randomUUID();
  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(of, 'CONFIRM', actor, await readId(of));
  const confirmNotTaken = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(
      of,
      'CONFIRM_NOT_TAKEN',
      actor,
      (await requestOf(of)).not_taken?.read?.id ?? randomUUID(),
    );
  /** A refusal writes nothing. */
  async function refusal(of: Asked, act: () => Promise<unknown>) {
    const before = await paymentOf(of.id);
    const error = await appRejection(act());
    expect(await paymentOf(of.id)).toEqual(before);
    return (error.details as { reason?: string } | undefined)?.reason ?? error.code;
  }

  const closeByHand = async (of: Asked, kind: string) => {
    const item = (await paymentOf(of.id)).reconciliation_items.find((i) => i.kind === kind);
    return inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId: of.id,
        reconciliationItemId: item?.id,
        reason: 'looked at it',
        expectedVersion: item?.version,
      }),
    );
  };
  /** What the page gets when nothing can be asked or confirmed. */
  const NOBODY = { operation_id: null, read_by_user_id: null, shown: null, charged_amount: null };

  /** The payment ended without a charge, and the homeowner gets a hold with another card. */
  async function endedAndNewCard(of: Asked, stillOpen: readonly string[] = []): Promise<void> {
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    expect((await itemsOf(of)).filter((item) => item.endsWith(':OPEN'))).toEqual(stillOpen);
    const next = await askHold(of.job);
    fake.scripts.authorize.script(answer('SUCCEEDED', next.hold, next.job.price));
    expect(await app.providerCalls.advance(next.ask)).toMatchObject({ kind: 'APPLIED' });
    expect((await paymentOf(next.id)).state).toBe('AUTHORIZED');
  }

  /** Only every hold of the homeowner can be asked about, and not while the request may arrive (G-COM-005-15). */
  async function onlyEveryHold(of: Asked): Promise<void> {
    await look(of);
    expect((await requestOf(of)).not_taken).toMatchObject({ every_hold: true, read: null });
    expect(fake.scripts.listHolds.callCount).toBe(0);
    expect((await paymentOf(of.id)).reported_charge).toBeNull();
  }

  describe('a hold that something names', () => {
    const CASES: readonly (readonly [string, () => Promise<Asked>])[] = [
      ['answered "declined", reported as held', () => disagree('DECLINED')],
      ['answered "held", reported as declined', () => disagree('SUCCEEDED')],
      [
        'the number had carried a hold of another amount',
        () => numberUsed((of) => answer('SUCCEEDED', of.hold, usd(100n))),
      ],
      [
        'the number had carried a hold that was declined',
        () => numberUsed((of) => answer('DECLINED', of.hold, null)),
      ],
    ];

    test.each(CASES)(
      '%s: gone at the provider, a second person confirms, a new card works',
      async (_name, arrange) => {
        const of = await arrange();
        await look(of, shows(of, 'DECLINED'));
        expect(fake.sentInputs('getPaymentStatus')).toEqual([
          { providerReference: of.hold, subject: 'CAPTURE' },
        ]);
        expect((await paymentOf(of.id)).reported_charge).toMatchObject({
          operation_id: of.ask.operationId,
          read_by_user_id: STAFF,
          shown: 'GONE',
        });
        expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
        expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
        const sent = sends();
        expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
        expect(sends()).toBe(sent);
        const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
          (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm',
        );
        expect(audited).toMatchObject([
          { after_summary: { read_by_user_id: STAFF, confirmed_by_user_id: OTHER_STAFF } },
        ]);
        await endedAndNewCard(of);
      },
    );

    test.each(CASES)(
      '%s: still on the card, or not shown: nothing to confirm',
      async (_n, arrange) => {
        const of = await arrange();
        for (const step of [
          stands(of),
          NOT_FOUND as Step,
          scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus') as Step,
        ]) {
          await look(of, step);
          expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
        }
        // staff cancelled it at the provider
        await look(of, shows(of, 'DECLINED'));
        await confirm(of);
        await endedAndNewCard(of);
      },
    );

    test('shown as charged: two people record the charge, and no new card is held', async () => {
      const of = await disagree('DECLINED');
      await look(of, shows(of, 'SUCCEEDED', of.job.price));
      expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      await confirm(of);
      expect((await paymentOf(of.id)).state).toBe('CAPTURED');
      await appRejection(askHold(of.job));
    });

    test('the hold of the other request was charged: nobody knows whose card that was, so it is not recorded here', async () => {
      const of = await numberUsed((o) => answer('SUCCEEDED', o.hold, usd(100n)));
      await look(of, shows(of, 'SUCCEEDED', usd(100n)));
      expect(await refusal(of, () => confirm(of))).toBe('NOT_CONFIRMABLE');
      expect(await itemsOf(of)).toContain('PROVIDER_CALL_MISMATCH:OPEN');
      expect((await paymentOf(of.id)).reported_charge).toEqual(NOBODY);
    });

    test('reported again after the read, as held or as charged: the read is older news', async () => {
      const held = await disagree('SUCCEEDED');
      await look(held, shows(held, 'DECLINED'));
      await report(held);
      expect(await refusal(held, () => confirm(held))).toBe('REPORT_DISAGREES');
      // read once more, it counts
      await look(held, shows(held, 'DECLINED'));
      await confirm(held);

      const charged = await disagree('DECLINED');
      await look(charged, shows(charged, 'DECLINED'));
      await report(charged, { subject: 'CAPTURE' });
      expect(await refusal(charged, () => confirm(charged))).toBe('REPORT_DISAGREES');
      expect((await paymentOf(charged.id)).state).toBe('AUTHORIZATION_PENDING');
    });

    test('a newer read replaces the one that was seen', async () => {
      const of = await disagree('DECLINED');
      await look(of, shows(of, 'DECLINED'));
      const seen = await readId(of);
      await look(of, stands(of));
      expect(await refusal(of, () => reconcile(of, 'CONFIRM', OTHER_STAFF, seen))).toBe(
        'READ_REPLACED',
      );
    });

    test('never by the homeowner or a member of the company, and without a read nothing moves', async () => {
      const of = await disagree('DECLINED');
      expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
      await look(of, shows(of, 'DECLINED'));
      world.memberships.set(THIRD_STAFF, [of.job.payeeOrganizationId]);
      for (const actor of [of.job.payerUserId, THIRD_STAFF]) {
        await refusal(of, () => confirm(of, actor));
      }
      world.memberships.delete(THIRD_STAFF);
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
    });

    test('two confirm at the same moment: one ends the payment, the other one changes nothing', async () => {
      const of = await disagree('DECLINED');
      await look(of, shows(of, 'DECLINED'));
      const both = await Promise.allSettled([confirm(of), confirm(of, THIRD_STAFF)]);
      expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
      await endedAndNewCard(of);
    });

    test('two different holds are named: one that is gone says nothing about the other, so only every hold can be asked about', async () => {
      const of = await disagree('SUCCEEDED');
      // the same request reported under another reference
      await report(of, { reference: `pi_${randomUUID().slice(0, 12)}` });
      await onlyEveryHold(of);
      expect(await refusal(of, () => confirm(of))).toBe('RESOLVED');
    });

    test.each([
      ['with its amount', {}],
      ['without an amount', { amount: null }],
    ] as const)(
      'a report that names no hold beside a named one, %s: only every hold can be asked about, and nothing ends',
      async (_name, more) => {
        const of = await disagree('SUCCEEDED');
        await look(of, shows(of, 'DECLINED'));
        await report(of, { reference: null, ...more });
        await onlyEveryHold(of);
        expect(await refusal(of, () => confirm(of))).toBe('RESOLVED');
        expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
      },
    );

    test('the last alert still cannot be closed by hand', async () => {
      const of = await disagree('DECLINED');
      expect(await refusal(of, () => closeByHand(of, 'PROVIDER_ANSWER_CONFLICT'))).toBe(
        'REQUEST_STUCK',
      );
    });
  });

  describe('the number of a hold had carried another request, and nothing names its hold', () => {
    const CASES = [
      ['its answer was lost', lost],
      ['the provider refused it', () => scriptedFailure(PROVIDER_REJECTED, 'authorize')],
      ['its card was declined', () => answer('DECLINED', null, null)],
    ] as const;
    const age = (of: Asked) => inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, WINDOW + 1));

    test.each(CASES)(
      '%s: no hold under it at the provider, a second person confirms, a new card works',
      async (_name, was) => {
        const of = await numberUsed(was);
        // it may still arrive: nobody is asked, and nothing can be confirmed
        await look(of);
        expect((await requestOf(of)).not_taken).toMatchObject({ read: null });
        expect(await refusal(of, () => confirmNotTaken(of))).toBe('READ_REPLACED');

        await age(of);
        await look(of, NOTHING, NOT_FOUND);
        const [own, account] = fake.sentInputs('getPaymentStatus');
        expect(own).toHaveProperty('customerReference');
        expect(account).not.toHaveProperty('customerReference');
        expect(account).toMatchObject({ operationId: of.ask.operationId });
        expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: true });
        expect(await refusal(of, () => confirmNotTaken(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
        const sent = sends();
        await confirmNotTaken(of);
        expect(sends()).toBe(sent);
        expect(await itemsOf(of)).toEqual(['PROVIDER_CALL_MISMATCH:RESOLVED']);
        await endedAndNewCard(of);
      },
    );

    const found = (of: Asked): Step =>
      succeed({
        found: true as const,
        subject: 'AUTHORIZATION' as const,
        status: 'SUCCEEDED' as const,
        providerReference: of.hold,
        amount: usd(100n),
        occurredAt: AT,
      });
    const silent = scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus') as Step;
    test.each<readonly [string, (of: Asked) => readonly Step[]]>([
      ['a hold of it on this card', (of) => [found(of)]],
      ['a hold of it on another card', (of) => [NOTHING, found(of)]],
      [
        'a cancelled hold of the other request on this card',
        (of) => [succeed({ found: false as const, holdGone: of.hold })],
      ],
      ['a list that was not read', () => [NOT_FOUND]],
      ['no answer about this card', () => [silent]],
      ['no answer about the other cards', () => [NOTHING, silent]],
    ])('%s: nothing to confirm', async (_name, steps) => {
      const of = await numberUsed(lost);
      await age(of);
      await look(of, ...steps(of));
      expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
      expect(await refusal(of, () => confirmNotTaken(of))).toBe('NOTHING_TO_CONFIRM');
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
    });

    test('a report of its hold after the read: not confirmed that way; the hold itself is read then', async () => {
      const of = await numberUsed(lost);
      await age(of);
      await look(of, NOTHING, NOT_FOUND);
      const seen = (await requestOf(of)).not_taken?.read?.id;
      await report(of, { amount: usd(100n) });
      expect(await refusal(of, () => reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, seen))).toBe(
        'NOTHING_TO_CONFIRM',
      );
      await look(of, shows(of, 'DECLINED'));
      expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      await confirm(of);
      await endedAndNewCard(of);
    });

    test.each<readonly [string, (of: Asked) => MoneyStep]>([
      ['and that one was answered', (of) => answer('SUCCEEDED', of.hold, usd(100n))],
      ['and its answer was lost', () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture')],
    ])('it had carried a request of another kind, %s: nobody can ask', async (_name, was) => {
      const of = await asked();
      fake.scripts.capture.script(was(of));
      await sendAs({
        operation: 'capture',
        input: {
          operationId: of.ask.operationId,
          authorizationReference: of.hold,
          amount: usd(100n),
          platformFee: usd(0n),
        },
      });
      await app.providerCalls.advance(of.ask);
      await age(of);
      expect(await itemsOf(of)).toEqual(['PROVIDER_CALL_MISMATCH:OPEN']);
      expect(await refusal(of, () => reconcile(of, 'READ', STAFF))).toBe('RESOLVED');
      expect((await requestOf(of)).not_taken).toBeNull();
      expect((await paymentOf(of.id)).reported_charge).toEqual(NOBODY);
    });
  });

  describe('the number of a charge had carried another request', () => {
    async function charge(
      was: (of: Asked) => MoneyStep,
      amount = usd(100n),
      carried: 'capture' | 'authorize' = 'capture',
    ): Promise<Asked> {
      const of = await asked();
      fake.scripts.authorize.script(answer('SUCCEEDED', of.hold, of.job.price));
      await app.providerCalls.advance(of.ask);
      const { version } = await paymentOf(of.id);
      const ask = followUpOf(
        await inTx((tx) =>
          app.commands.capturePayment(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.id,
            expectedVersion: version,
            reason: 'the work is done',
          }),
        ),
      );
      fake.scripts[carried].script(was(of));
      await sendAs(
        carried === 'authorize'
          ? holdRequest({ ...of, ask }, amount)
          : {
              operation: 'capture',
              input: {
                operationId: ask.operationId,
                authorizationReference: of.hold,
                amount,
                platformFee: usd(0n),
              },
            },
      );
      expect(await app.providerCalls.advance(ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_MISMATCH',
        resolved: true,
      });
      return { ...of, ask };
    }
    const lostCharge = () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture');

    test('the hold stands and was not charged: two people see that, and the charge is tried again once', async () => {
      const of = await charge(lostCharge);
      await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, WINDOW + 1));
      await look(of, stands(of), stands(of));
      expect(await refusal(of, () => confirmNotTaken(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      const sent = sends();
      await confirmNotTaken(of);
      expect(sends()).toBe(sent);
      expect(await itemsOf(of)).toEqual([
        // it goes on telling of the other request, which may have charged another hold
        'PROVIDER_CALL_MISMATCH:OPEN',
        'PROVIDER_NOT_APPLIED:OPEN',
      ]);
      const { version } = await paymentOf(of.id);
      const retry = (staff: string) => () =>
        inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(staff),
            paymentId: of.id,
            expectedVersion: version,
            reason: 'the card was not charged',
          }),
        );
      // whoever confirmed that nothing was charged does not also charge again, and nothing is sent
      expect((await appRejection(retry(OTHER_STAFF)())).details).toEqual({
        precondition: 'SECOND_PERSON_NEEDED',
      });
      expect((await paymentOf(of.id)).version).toBe(version);
      expect(sends()).toBe(sent);
      const again = followUpOf(await retry(THIRD_STAFF)());
      fake.scripts.capture.script(answer('SUCCEEDED', of.hold, of.job.price));
      await app.providerCalls.advance(again);
      expect((await paymentOf(of.id)).state).toBe('CAPTURED');
      expect(sends()).toBe(sent + 1);
      expect(await itemsOf(of)).toEqual([
        'PROVIDER_CALL_MISMATCH:OPEN',
        'PROVIDER_NOT_APPLIED:RESOLVED',
      ]);
      await closeByHand(of, 'PROVIDER_CALL_MISMATCH');
      expect(await itemsOf(of)).toContain('PROVIDER_CALL_MISMATCH:RESOLVED');
    });

    test('the hold is gone: the payment ends, a new card works, and the other request is still told of', async () => {
      const of = await charge(lostCharge);
      await look(of, shows(of, 'DECLINED'));
      await confirm(of);
      const [last] = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm',
      );
      expect(last).toMatchObject({ after_summary: { closed_reconciliation_item_ids: '' } });
      await endedAndNewCard(of, ['PROVIDER_CALL_MISMATCH:OPEN']);
      await closeByHand(of, 'PROVIDER_CALL_MISMATCH');
      expect(await itemsOf(of)).toEqual(['PROVIDER_CALL_MISMATCH:RESOLVED']);
    });

    test('the other request answered that it charged this hold, and it is gone: two people end the payment', async () => {
      const of = await charge((o) => answer('SUCCEEDED', o.hold, usd(100n)));
      await look(of, shows(of, 'DECLINED'));
      expect((await paymentOf(of.id)).reported_charge).toMatchObject({
        operation_id: of.ask.operationId,
        read_by_user_id: STAFF,
        shown: 'GONE',
      });
      expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      await confirm(of);
      // the card may have been charged all the same: a person closes the item after looking
      await endedAndNewCard(of, ['PROVIDER_CALL_MISMATCH:OPEN']);
    });

    test('the other request took nothing by its one answer: nothing is left to tell', async () => {
      const of = await charge((o) => answer('DECLINED', o.hold, null));
      await look(of, shows(of, 'DECLINED'));
      await confirm(of);
      await endedAndNewCard(of);
    });

    const recordedWithoutFee = async (of: Asked, minor: bigint) => {
      expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      const sent = sends();
      await confirm(of);
      expect(sends()).toBe(sent);
      expect(await paymentOf(of.id)).toMatchObject({
        state: 'CAPTURED',
        capture: { amount: { amount_minor: Number(minor) } },
        fee_splits: [],
        payouts: [],
      });
    };

    test.each([100n, 12_550n])(
      'the hold was charged with %s, not as this request asked: two people record it, without a fee',
      async (minor) => {
        const of = await charge((o) => answer('SUCCEEDED', o.hold, usd(100n)));
        await look(of, shows(of, 'SUCCEEDED', usd(minor)));
        await recordedWithoutFee(of, minor);
        expect(await itemsOf(of)).not.toContain('PROVIDER_CALL_MISMATCH:OPEN');
      },
    );

    test.each<readonly [string, Money | undefined]>([
      ['no fee named', undefined],
      ['no fee taken', usd(0n)],
      ['another fee named', usd(700n)],
      ['exactly the fee of this request named', usd(1_255n)],
    ])(
      'the lost request charged exactly the amount of this one, %s: two people record it, without a fee',
      async (_name, platformFee) => {
        const of = await charge(lostCharge, usd(12_550n));
        const { price } = of.job;
        await look(of, shows(of, 'SUCCEEDED', price, platformFee));
        expect((await paymentOf(of.id)).reported_charge).toMatchObject({
          operation_id: of.ask.operationId,
          read_by_user_id: STAFF,
          shown: 'CHARGED',
        });
        await recordedWithoutFee(of, price.amountMinor);
        expect(await itemsOf(of)).toContain('PROVIDER_CALL_MISMATCH:OPEN');
      },
    );

    test('the number carried a request for a hold: a standing hold proves nothing, a hold that is gone ends the payment', async () => {
      const of = await charge(lost, usd(100n), 'authorize');
      await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, WINDOW + 1));
      expect((await requestOf(of)).not_taken).toBeNull();
      await look(of, stands(of));
      expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
      await look(of, shows(of, 'DECLINED'));
      await confirm(of);
      // a hold of somebody may stand under that number
      await endedAndNewCard(of, ['PROVIDER_CALL_MISMATCH:OPEN']);
    });

    test('the number carried a charge of another hold: what is read of this one is never confirmed, and nobody is told to try', async () => {
      const other = `pi_${randomUUID().slice(0, 12)}`;
      const of = await charge(() => answer('SUCCEEDED', other, usd(100n)));
      await look(of, shows(of, 'SUCCEEDED', of.job.price));
      expect(await refusal(of, () => confirm(of))).toBe('REPORT_DISAGREES');
      expect((await paymentOf(of.id)).reported_charge).toEqual(NOBODY);
      expect(await itemsOf(of)).toContain('PROVIDER_CALL_MISMATCH:OPEN');
    });
  });
});
