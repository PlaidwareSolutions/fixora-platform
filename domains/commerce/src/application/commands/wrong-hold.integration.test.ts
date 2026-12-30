import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type StatusAnswer,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedOutcome,
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  keepLateTestAnswer,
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
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/records-repositories.js';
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
  clockWasAhead,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * G-COM-005-15 (FIX-COM-005 box 4; ADR-0019 PC-5, fourth amendment of 2026-12-25): the provider made a
 * hold of another amount than Fixora asked. The rule every test serves: the payment ends, and the
 * homeowner may enter a card again, only after Fixora itself read at the provider that this hold is
 * gone and a person who saw that read confirms it. Test amounts and references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');

interface Asked {
  readonly job: Job;
  readonly paymentId: string;
  readonly hold: string;
  readonly ask: FollowUp;
}

describe('G-COM-005-15: a hold of another amount than asked', () => {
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
  });

  const answer = (reference: string, amount: Money) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: reference,
      amount,
      occurredAt: ANSWERED,
    });
  /** The provider took the request for this hold and has not finished it. */
  const pending = (reference: string) =>
    succeed({
      status: 'PENDING' as const,
      providerReference: reference,
      amount: null,
      occurredAt: ANSWERED,
    });
  const wrong = (of: Pick<Asked, 'job'>) => usd(of.job.price.amountMinor - 1n);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const readOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).intents.find((i) => i.operation_id === of.ask.operationId)
      ?.provider_read;
  const kindsOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();

  /** A payment whose homeowner asked for a hold that is not sent yet. */
  async function asked(before?: Job, run = inTx): Promise<Asked> {
    const job = before ?? seedJob(world);
    if (before === undefined) await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await run((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    const result = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return {
      job,
      paymentId: payment.id,
      hold: `pi_${randomUUID().slice(0, 12)}`,
      ask: followUpOf(result),
    };
  }
  async function wronglyHeld(): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(answer(of.hold, wrong(of)));
    await app.providerCalls.advance(of.ask);
    expect(await kindsOf(of)).toEqual(['PROVIDER_FACT_REFUSED:OPEN']);
    return of;
  }

  /** The request's own answer was lost, and a report then told of the hold. */
  async function lostAnswer(): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await app.providerCalls.advance(of.ask);
    await report(of);
    // an open request is first asked about by its own id, which finds nothing
    fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
    return of;
  }
  /** A charge of the hold is reported, as the provider does it: by the hold's reference only. */
  const charged = (of: Asked, over: Parameters<typeof report>[1] = {}) =>
    report(of, { subject: 'CAPTURE', joined: false, ...over });

  const shows = (
    of: Asked,
    status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
    reference = of.hold,
    amount: Money | null = null,
  ) =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status,
      providerReference: reference,
      amount,
      occurredAt: REPORTED,
    });

  interface Over {
    readonly actor?: string;
    readonly readId?: string;
    readonly version?: number;
    readonly run?: typeof inTx;
  }
  async function reconcile(of: Asked, action: 'READ' | 'CONFIRM', over: Over = {}) {
    const version = over.version ?? (await paymentOf(of.paymentId)).version;
    return (over.run ?? inTx)((tx) =>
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
  async function look(of: Asked, step: ScriptedOutcome<StatusAnswer>) {
    fake.scripts.getPaymentStatus.script(step);
    const result = await reconcile(of, 'READ');
    await app.providerCalls.advance(followUpOf(result), { resolverUserId: STAFF });
    const read = await readOf(of);
    if (read === null || read === undefined) throw new Error('no read was kept');
    return read;
  }
  const confirm = (of: Asked, readId: string, over: Over = {}) =>
    reconcile(of, 'CONFIRM', { ...over, readId });

  async function report(
    of: Asked,
    over: {
      readonly reference?: string;
      readonly amount?: Money | null;
      readonly joined?: boolean;
      /** What the report is about: the hold, or a charge of it. */
      readonly subject?: 'AUTHORIZATION' | 'CAPTURE';
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      /** The homeowner's bank disputes a charge of this reference: the dispute has its own. */
      readonly disputes?: string;
    } = {},
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: over.disputes === undefined ? (over.subject ?? 'AUTHORIZATION') : 'DISPUTE',
        outcome: over.outcome ?? 'CONFIRMED',
        providerReference: over.reference ?? of.hold,
        ...(over.disputes === undefined
          ? {}
          : { dispute: { stage: 'OPENED' as const, disputedReference: over.disputes } }),
        amount: over.amount === undefined ? wrong(of) : over.amount,
        occurredAt: REPORTED,
        ...(over.joined === false ? {} : { operationId: of.ask.operationId }),
      }),
    );
    return inTx(async (tx) => {
      // as the route does: the sweep takes only a report with its receipt
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      return { ...(await app.providerWebhooks.record(tx, delivery)), delivery };
    });
  }

  /** The hold is reported while the request is out; then the request itself answers. */
  async function answeredLate(
    own: (of: Asked) => ReturnType<typeof answer> | ReturnType<typeof pending>,
  ): Promise<Asked> {
    const of = await asked();
    let started: () => void = () => undefined;
    let answerNow: () => void = () => undefined;
    const sending = new Promise<void>((done) => (started = done));
    const gate = new Promise<void>((done) => (answerNow = done));
    const { gateway, payouts } = fake.providers;
    const slow = registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        authorize: async (...args: Parameters<typeof gateway.authorize>) => {
          started();
          await gate;
          return gateway.authorize(...args);
        },
      }),
      payouts,
    });
    const outcome = composeFor(db(), world, slow, { outbox }).providerCalls.advance(of.ask);
    await sending;
    // a report of another amount never settles the call, so its own answer is still the recorded one
    expect(await settleCallFromWebhook(db(), (await report(of)).delivery)).toBe('NONE');
    fake.scripts.authorize.script(own(of));
    answerNow();
    await outcome;
    return of;
  }

  async function closeItem(of: Asked, kind: string): Promise<void> {
    for (const item of (await paymentOf(of.paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN' || item.kind !== kind) continue;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  /** A refused confirmation moves nothing and closes nothing. */
  async function refused(of: Asked, step: () => Promise<unknown>) {
    const before = await paymentOf(of.paymentId);
    const error = await appRejection(step());
    expect(await paymentOf(of.paymentId)).toEqual(before);
    expect(before.state).toBe('AUTHORIZATION_PENDING');
    return (error.details as { reason?: string } | undefined)?.reason ?? error.code;
  }

  /**
   * No single hold can be asked about: only every hold of the homeowner, by two people, and not before the
   * request can no longer arrive (`every-hold.ts`). A question before that asks the provider nothing.
   */
  async function onlyEveryHold(of: Asked): Promise<void> {
    const asks = () => fake.scripts.getPaymentStatus.callCount + fake.scripts.listHolds.callCount;
    const before = asks();
    const result = await reconcile(of, 'READ');
    await app.providerCalls.advance(followUpOf(result), { resolverUserId: STAFF });
    expect(asks()).toBe(before);
    const payment = await paymentOf(of.paymentId);
    expect(payment.state).toBe('AUTHORIZATION_PENDING');
    expect(
      payment.intents.find((i) => i.operation_id === of.ask.operationId)?.not_taken,
    ).toMatchObject({ every_hold: true, read: null });
  }

  test('READ sees the hold gone and moves nothing; CONFIRM ends the payment, and a new card works', async () => {
    const of = await wronglyHeld();
    const before = await paymentOf(of.paymentId);
    const read = await look(of, shows(of, 'DECLINED'));
    expect(read.found).toBe('DECLINED');
    expect(fake.sentInputs('getPaymentStatus')).toEqual([
      { providerReference: of.hold, subject: 'CAPTURE' },
    ]);
    expect(await paymentOf(of.paymentId)).toMatchObject({
      state: 'AUTHORIZATION_PENDING',
      version: before.version,
    });
    const events = appended.length;
    expect((await confirm(of, read.id)).data).toMatchObject({
      result: 'APPLIED',
      payment: { state: 'AUTH_FAILED' },
    });
    expect(await kindsOf(of)).toEqual(['PROVIDER_FACT_REFUSED:RESOLVED']);
    // nobody declined the card: nothing is announced about the homeowner
    expect(appended.slice(events).map((e) => e.event_type)).not.toContain(
      'fixora.commerce.payment_authorization_failed',
    );
    const audited = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === of.paymentId && row.action === 'payment.reconcile.confirm',
    );
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      reason: 'looked at the provider',
      after_summary: { provider_read: 'DECLINED', provider_read_id: read.id },
    });

    // the homeowner enters a card again
    const again = await asked(of.job);
    fake.scripts.authorize.script(answer(again.hold, of.job.price));
    expect(await app.providerCalls.advance(again.ask)).toMatchObject({ kind: 'APPLIED' });
    expect((await paymentOf(again.paymentId)).state).toBe('AUTHORIZED');
    // and nobody can ask about or end the old one again
    const reason = (await appRejection(confirm(of, read.id))).details;
    expect(reason).toMatchObject({ reason: 'RESOLVED' });
  });

  test('a person’s word alone never ends it: without a read, and with every read that does not show it gone', async () => {
    const of = await wronglyHeld();
    expect(await refused(of, () => reconcile(of, 'CONFIRM'))).toBe('NOTHING_TO_CONFIRM');
    expect(await refused(of, () => confirm(of, randomUUID()))).toBe('NOTHING_TO_CONFIRM');
    for (const step of [
      succeed({ found: false as const }),
      shows(of, 'PENDING'),
      shows(of, 'DECLINED', 'pi_other'),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
    ]) {
      const read = await look(of, step);
      expect(read.found).toBe('NOTHING');
      expect(await refused(of, () => confirm(of, read.id))).toBe('NOTHING_TO_CONFIRM');
    }
    // G-COM-005-16: a charge is a fact that two people record, never one alone
    for (const amount of [wrong(of), of.job.price]) {
      const read = await look(of, shows(of, 'SUCCEEDED', of.hold, amount));
      expect(read.found).toBe('NOTHING');
      expect(await refused(of, () => confirm(of, read.id))).toBe('SECOND_PERSON_NEEDED');
    }
    expect(await kindsOf(of)).toEqual(['PROVIDER_FACT_REFUSED:OPEN']);
    // a new payment stays refused meanwhile
    const error = await appRejection(asked(of.job));
    expect(error.code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
  });

  test('the read the person saw is the one confirmed: named, the latest, and of the version they saw', async () => {
    const of = await wronglyHeld();
    const first = await look(of, shows(of, 'DECLINED'));
    expect(await refused(of, () => reconcile(of, 'CONFIRM'))).toBe('COMMERCE_REQUEST_INVALID');
    const second = await look(of, succeed({ found: false as const }));
    expect(await refused(of, () => confirm(of, first.id))).toBe('READ_REPLACED');
    expect(await refused(of, () => confirm(of, second.id))).toBe('NOTHING_TO_CONFIRM');
    const third = await look(of, shows(of, 'DECLINED'));
    const { version } = await paymentOf(of.paymentId);
    expect(await refused(of, () => confirm(of, third.id, { version: version - 1 }))).toBe(
      'VERSION_CONFLICT',
    );
    await expect(confirm(of, third.id)).resolves.toBeDefined();
  });

  test('never the payer, never a member of the company: neither may ask or confirm', async () => {
    const of = await wronglyHeld();
    const read = await look(of, shows(of, 'DECLINED'));
    world.memberships.set(OTHER_STAFF, [of.job.payeeOrganizationId]);
    for (const actor of [of.job.payerUserId, OTHER_STAFF]) {
      expect(await refused(of, () => reconcile(of, 'READ', { actor }))).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      expect(await refused(of, () => confirm(of, read.id, { actor }))).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
    }
  });

  test.each([
    ['naming the request', true],
    ['naming only the hold', false],
  ] as const)(
    'a report of the hold since the read (%s) refuses it, until a newer read',
    async (_name, joined) => {
      const of = await wronglyHeld();
      const old = await look(of, shows(of, 'DECLINED'));
      await report(of, { joined });
      expect(await refused(of, () => confirm(of, old.id))).toBe('REPORT_DISAGREES');
      const fresh = await look(of, shows(of, 'DECLINED'));
      await expect(confirm(of, fresh.id)).resolves.toBeDefined();
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
    },
  );

  test('two different holds, or one of the asked amount, are not one wrong hold: nothing is read or ended', async () => {
    for (const other of ['another hold', 'the asked amount'] as const) {
      const of = await wronglyHeld();
      const read = await look(of, shows(of, 'DECLINED'));
      const reads = fake.scripts.getPaymentStatus.callCount;
      await report(
        of,
        other === 'another hold' ? { reference: 'pi_second' } : { amount: of.job.price },
      );
      await onlyEveryHold(of);
      expect(await refused(of, () => confirm(of, read.id))).toBe('RESOLVED');
      expect(fake.scripts.getPaymentStatus.callCount).toBe(reads);
    }
  });

  test("the call's own late answer counts: another hold or the asked amount is not one wrong hold", async () => {
    for (const own of [
      (of: Asked) => answer('pi_second', wrong(of)),
      (of: Asked) => answer(of.hold, of.job.price),
    ]) {
      const of = await answeredLate(own);
      await onlyEveryHold(of);
      expect(await refused(of, () => confirm(of, randomUUID()))).toBe('RESOLVED');
    }
    const agrees = await answeredLate((of) => answer(of.hold, wrong(of)));
    const read = await look(agrees, shows(agrees, 'DECLINED'));
    await confirm(agrees, read.id);
    expect((await paymentOf(agrees.paymentId)).state).toBe('AUTH_FAILED');
  });

  test('the job was taken back meanwhile: the payment still ends, and no new card is held for that company', async () => {
    // G-COM-002-22: only what charges a card asks about the job; ending a payment does not
    const of = await wronglyHeld();
    const parties = world.parties.get(of.job.serviceRequestId);
    if (parties === undefined) throw new Error('no parties');
    world.parties.set(of.job.serviceRequestId, { ...parties, assignmentStanding: 'TAKEN_BACK' });
    const read = await look(of, shows(of, 'DECLINED'));
    await confirm(of, read.id);
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
    const error = await appRejection(asked(of.job));
    expect(error.details).toMatchObject({ reason: 'ASSIGNMENT_TAKEN_BACK' });
  });

  // two attempts of one call: the second answer is kept beside the call's record, which stays the first's
  test.each([
    ['exactly the amount asked', (of: Asked) => of.job.price, 'RESOLVED'],
    ['something that differs, with no amount kept', () => null, 'RESOLVED'],
    ['the same wrong amount', wrong, undefined],
  ] as const)(
    'another attempt of the call answered %s: read and ended only when it agrees',
    async (_name, amountOf, reason) => {
      const of = await wronglyHeld();
      const amount = amountOf(of);
      await inTx((tx) =>
        keepLateTestAnswer(tx, of.ask.operationId, of.hold, {
          amount,
          conflict: reason !== undefined,
        }),
      );
      if (reason !== undefined) {
        await onlyEveryHold(of);
        expect(await refused(of, () => confirm(of, randomUUID()))).toBe(reason);
        return;
      }
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
    },
  );

  test("the call's own answer is still pending: about another hold nothing is read or ended, about the same one it is", async () => {
    // the first hold is gone, but the second one may still be made
    const two = await answeredLate(() => pending('pi_second'));
    await onlyEveryHold(two);
    expect(await refused(two, () => confirm(two, randomUUID()))).toBe('RESOLVED');
    expect((await kindsOf(two)).some((kind) => kind.endsWith(':OPEN'))).toBe(true);
    const error = await appRejection(asked(two.job));
    expect(error.code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');

    const one = await answeredLate((of) => pending(of.hold));
    const read = await look(one, shows(one, 'DECLINED'));
    await confirm(one, read.id);
    expect((await paymentOf(one.paymentId)).state).toBe('AUTH_FAILED');
  });

  // the runbook's way: staff cancel the hold on the provider's dashboard, which is reported by the
  // hold's reference and without an amount (FIX-COM-004 box 11)
  test.each([
    ['before the read', false],
    ['after the read', false],
    ['before the read', true],
    ['after the read', true],
  ] as const)(
    'a cancellation on the dashboard, reported %s (own answer lost: %s), does not stop the ending',
    async (when, lost) => {
      const of = lost ? await asked() : await wronglyHeld();
      if (lost) {
        fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
        await app.providerCalls.advance(of.ask);
        await report(of);
      }
      const cancelled = () => report(of, { joined: false, amount: null });
      if (when === 'before the read') await cancelled();
      // an open request is first asked about by its own id, which finds nothing
      if (lost) fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      const read = await look(of, shows(of, 'DECLINED'));
      if (when === 'after the read') await cancelled();
      await confirm(of, read.id);
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      const again = await asked(of.job);
      fake.scripts.authorize.script(answer(again.hold, of.job.price));
      expect(await app.providerCalls.advance(again.ask)).toMatchObject({ kind: 'APPLIED' });
    },
  );

  /** A colleague's READ is on its way when `meanwhile` happens; then the provider answers it. */
  async function readAcross(
    of: Asked,
    meanwhile: () => Promise<unknown>,
    step: ScriptedOutcome<StatusAnswer>,
  ) {
    let started: () => void = () => undefined;
    let answerNow: () => void = () => undefined;
    const sending = new Promise<void>((done) => (started = done));
    const gate = new Promise<void>((done) => (answerNow = done));
    const { gateway, payouts } = fake.providers;
    const slow = registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        getPaymentStatus: async (...args: Parameters<typeof gateway.getPaymentStatus>) => {
          if ('providerReference' in args[0]) {
            started();
            await gate;
          }
          return gateway.getPaymentStatus(...args);
        },
      }),
      payouts,
    });
    const result = await reconcile(of, 'READ', { actor: OTHER_STAFF });
    const outcome = composeFor(db(), world, slow, { outbox }).providerCalls.advance(
      followUpOf(result),
      { resolverUserId: OTHER_STAFF },
    );
    await sending;
    await meanwhile();
    fake.scripts.getPaymentStatus.script(step);
    answerNow();
    return outcome;
  }

  describe('a colleague’s READ was still on its way when the payment ended', () => {
    const arrange = async (lost: boolean, step: (of: Asked) => ScriptedOutcome<StatusAnswer>) => {
      const of = lost ? await lostAnswer() : await wronglyHeld();
      const read = await look(of, shows(of, 'DECLINED'));
      // the colleague's question about an open request first asks by its own id, too
      if (lost) fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      await readAcross(of, () => confirm(of, read.id), step(of));
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
      return of;
    };

    test.each([
      ['failed', true, () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus')],
      ['shows it still there', true, (of: Asked) => shows(of, 'PENDING')],
      ['failed', false, () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus')],
      ['shows it still there', false, (of: Asked) => shows(of, 'PENDING')],
    ] as const)(
      'it %s (own answer lost: %s): no new card, and a person has one open item, whose closing lets it through',
      async (_name, lost, step) => {
        const of = await arrange(lost, step);
        expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([
          'PROVIDER_OUTCOME_UNKNOWN:OPEN',
        ]);
        const error = await appRejection(asked(of.job));
        expect(error.details).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
        // a person looked at the provider and says so
        await closeItem(of, 'PROVIDER_OUTCOME_UNKNOWN');
        await expect(asked(of.job)).resolves.toBeDefined();
      },
    );

    test('it shows the hold as charged, and no report exists: its item cannot be closed, and no new card', async () => {
      const of = await arrange(false, (it) => shows(it, 'SUCCEEDED', it.hold, wrong(it)));
      const open = (await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'));
      expect(open).toEqual(['CONFIRMATION_REQUIRED:OPEN']);
      const closing = await appRejection(closeItem(of, 'CONFIRMATION_REQUIRED'));
      expect(closing.details).toMatchObject({ reason: 'REQUEST_STUCK' });
      const error = await appRejection(asked(of.job));
      expect(error.details).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
    });

    test('it was asked before the confirmed read: it is older news, so nobody is told and a new card works', async () => {
      const of = await wronglyHeld();
      const colleague = async () => {
        const read = await look(of, shows(of, 'DECLINED'));
        await confirm(of, read.id);
      };
      await readAcross(of, colleague, scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'));
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      await expect(asked(of.job)).resolves.toBeDefined();
    });

    test('it shows the hold gone as well: nobody is told and a new card works', async () => {
      const of = await arrange(true, (it) => shows(it, 'DECLINED'));
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      await expect(asked(of.job)).resolves.toBeDefined();
    });
  });

  describe('the provider reported that the hold was charged', () => {
    const sweepLater = () =>
      app.jobs.reconcileProviderFacts({
        now: new Date(world.now.getTime() + 3_600_000),
        factBatch: 1000,
        intentBatch: 1000,
      });
    const unmatched = async () =>
      inTx(async (tx) => {
        const { rows } = await tx.query<{ readonly count: string }>(
          "SELECT count(*)::text AS count FROM commerce.reconciliation_items WHERE kind = 'UNMATCHED_CAPTURE'",
        );
        return rows[0]?.count;
      });
    const told = async (of: Asked) =>
      (await kindsOf(of)).filter((kind) => kind === 'PROVIDER_ANSWER_CONFLICT:OPEN');

    test.each([
      ['before the read', false],
      ['before the read', true],
      ['after the read', false],
      ['after the read', true],
    ] as const)(
      '%s (own answer lost: %s): one person cannot end the payment, and the payment has an item that says so',
      async (when, lost) => {
        const of = lost ? await lostAnswer() : await wronglyHeld();
        if (when === 'before the read') await charged(of);
        let read = await look(of, shows(of, 'DECLINED'));
        if (when === 'after the read') await charged(of);
        // the read was kept for a second person only when the report was there already
        expect(await refused(of, () => confirm(of, read.id))).toBe(
          when === 'before the read' ? 'SECOND_PERSON_NEEDED' : 'CHARGE_REPORTED',
        );
        expect(await told(of)).toHaveLength(1);
        // a newer read alone does not talk the charge away, and the same report again adds no second item
        if (lost) fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
        read = await look(of, shows(of, 'DECLINED'));
        await charged(of);
        expect(await refused(of, () => confirm(of, read.id))).toBe('SECOND_PERSON_NEEDED');
        // reported again since that read: another person cannot confirm it either
        expect(await refused(of, () => confirm(of, read.id, { actor: OTHER_STAFF }))).toBe(
          'REPORT_DISAGREES',
        );
        expect(await told(of)).toHaveLength(1);
        expect((await appRejection(asked(of.job))).code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
        if (lost) return;
        // the item about the wrong hold stays, so this one may be closed; the sweep opens no new one
        await closeItem(of, 'PROVIDER_ANSWER_CONFLICT');
        await sweepLater();
        expect(await kindsOf(of)).toEqual([
          'PROVIDER_ANSWER_CONFLICT:RESOLVED',
          'PROVIDER_FACT_REFUSED:OPEN',
        ]);
      },
    );

    test.each([
      ['with its amount', {}],
      ['without an amount', { amount: null }],
    ] as const)(
      'after the payment ended, %s: no new card, and the item that says so stays',
      async (_name, over) => {
        for (const lost of [false, true]) {
          const of = lost ? await lostAnswer() : await wronglyHeld();
          const read = await look(of, shows(of, 'DECLINED'));
          await confirm(of, read.id);
          const before = await unmatched();
          expect(await charged(of, over)).toMatchObject({ disposition: 'HELD' });
          expect(await told(of)).toHaveLength(1);
          // the sweep finds it told already: no second item, and none that names no payment
          await sweepLater();
          expect(await told(of)).toHaveLength(1);
          expect(await unmatched()).toBe(before);
          expect((await appRejection(asked(of.job))).details).toMatchObject({
            precondition: 'EARLIER_ANSWER_IN_CONFLICT',
          });
          const error = await appRejection(closeItem(of, 'PROVIDER_ANSWER_CONFLICT'));
          expect(error.details).toMatchObject({ reason: 'REQUEST_STUCK' });
        }
      },
    );

    test('its item is closed all the same (as before this rule): the report alone refuses a new card', async () => {
      const of = await wronglyHeld();
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      await charged(of);
      const item = (await paymentOf(of.paymentId)).reconciliation_items.find(
        (i) => i.status === 'OPEN',
      );
      if (item === undefined) throw new Error('no open item');
      // past the command, which refuses it
      await inTx((tx) =>
        reconciliationRepository.resolveReconciliationItem(tx, {
          id: item.id,
          version: item.version,
          resolvedByUserId: STAFF,
          resolvedAt: world.now,
        }),
      );
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      expect((await appRejection(asked(of.job))).details).toMatchObject({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
    });

    test('after the new card was held: that one is not charged', async () => {
      world.policies.set('commerce.platform-fee', {
        version: 1,
        values: { feeRateBps: TEST_FEE_BPS },
      });
      const of = await wronglyHeld();
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      const again = await asked(of.job);
      fake.scripts.authorize.script(answer(again.hold, of.job.price));
      await app.providerCalls.advance(again.ask);
      const held = await paymentOf(again.paymentId);
      expect(held.state).toBe('AUTHORIZED');
      await charged(of);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.capturePayment(tx, {
            actor: person(STAFF),
            paymentId: again.paymentId,
            expectedVersion: held.version,
            reason: 'the work is done',
          }),
        ),
      );
      expect(error).toMatchObject({ details: { precondition: 'CHARGE_REPORTED' } });
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test.each([false, true])(
      'FIX-COM-005 box 4 (own answer lost: %s): the report was false; one person asks, another confirms, and a card can be entered again',
      async (lost) => {
        const of = lost ? await lostAnswer() : await wronglyHeld();
        await charged(of);
        const read = await look(of, shows(of, 'DECLINED'));
        const reported = async () =>
          (await app.queries.getPaymentAsStaff(of.paymentId)).reported_charge;
        expect(await reported()).toMatchObject({ read_by_user_id: STAFF, shown: 'GONE' });
        await confirm(of, read.id, { actor: OTHER_STAFF });
        expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
        expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
        expect(await reported()).toBeNull();
        await expect(asked(of.job)).resolves.toBeDefined();
      },
    );

    test('before Fixora knew the hold: refused all the same, and the sweep names the payment', async () => {
      const of = await asked();
      await charged(of);
      expect(await told(of)).toEqual([]);
      fake.scripts.authorize.script(answer(of.hold, wrong(of)));
      await app.providerCalls.advance(of.ask);
      const read = await look(of, shows(of, 'DECLINED'));
      expect(await refused(of, () => confirm(of, read.id))).toBe('SECOND_PERSON_NEEDED');
      await sweepLater();
      expect(await told(of)).toHaveLength(1);
    });

    /** G-COM-005-27: only a dispute says that the hold was charged. It names the hold, no request. */
    const disputed = (of: Asked, disputes = of.hold, over: Parameters<typeof report>[1] = {}) =>
      report(of, {
        disputes,
        reference: `dp_${randomUUID().slice(0, 12)}`,
        joined: false,
        ...over,
      });

    test.each([
      ['before the read', false],
      ['before the read', true],
      ['after the read', false],
      ['after the read', true],
    ] as const)(
      'G-COM-005-27: a dispute names the hold %s (own answer lost: %s): the payment cannot end, no new card, and its alert stays',
      async (when, lost) => {
        const of = lost ? await lostAnswer() : await wronglyHeld();
        if (when === 'before the read') await disputed(of);
        const read = await look(of, shows(of, 'DECLINED'));
        if (when === 'after the read') await disputed(of);
        expect(await refused(of, () => confirm(of, read.id))).toBe('CHARGE_REPORTED');
        expect((await appRejection(asked(of.job))).code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
        const open = (await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'));
        expect(open).toHaveLength(1);
        const error = await appRejection(closeItem(of, (open[0] ?? '').split(':')[0] ?? ''));
        expect(error.details).toMatchObject({ reason: lost ? 'INTENT_OPEN' : 'REQUEST_STUCK' });
      },
    );

    test('G-COM-005-24: a dispute of the wrong hold of a payment that goes on tells nobody twice, and waits for nothing', async () => {
      for (const lost of [false, true]) {
        const of = lost ? await lostAnswer() : await wronglyHeld();
        const before = await kindsOf(of);
        // somebody else works on that payment: the dispute is recorded all the same
        await inTx(async (tx) => {
          await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [
            of.paymentId,
          ]);
          await disputed(of);
        });
        expect(await kindsOf(of)).toEqual(before);
      }
    });

    test('G-COM-005-27: the dispute comes after the payment ended: no new card is held', async () => {
      for (const lost of [false, true]) {
        const of = lost ? await lostAnswer() : await wronglyHeld();
        const read = await look(of, shows(of, 'DECLINED'));
        await confirm(of, read.id);
        await disputed(of);
        const holds = fake.scripts.authorize.callCount;
        expect((await appRejection(asked(of.job))).details).toMatchObject({
          precondition: 'EARLIER_ANSWER_IN_CONFLICT',
        });
        expect(fake.scripts.authorize.callCount).toBe(holds);
      }
    });

    test('G-COM-005-27: the dispute comes after the new card was entered and before it is sent: nothing is held', async () => {
      const of = await wronglyHeld();
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      const again = await asked(of.job);
      await disputed(of);
      const holds = fake.scripts.authorize.callCount;
      await app.providerCalls.advance(again.ask);
      expect(fake.scripts.authorize.callCount).toBe(holds);
      expect((await paymentOf(again.paymentId)).state).not.toBe('AUTHORIZED');
    });

    test('G-COM-005-27: a dispute of another charge, or one the provider declined, stops nothing', async () => {
      const of = await wronglyHeld();
      await disputed(of, 'pi_somebody_else');
      await disputed(of, of.hold, { outcome: 'DECLINED' });
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
      await expect(asked(of.job)).resolves.toBeDefined();
    });

    test('G-COM-005-27: a reference of one provider says nothing about the same one of another', async () => {
      const of = await wronglyHeld();
      await disputed(of);
      const ask = (provider: string) =>
        inTx((tx) =>
          providerEventRepository.isDisputedCharge(tx, { provider, references: [of.hold] }),
        );
      expect(await ask(fake.providers.provider)).toBe(true);
      expect(await ask('another')).toBe(false);
    });

    test('a report that the charge was declined, or about another hold, stops nothing', async () => {
      const of = await wronglyHeld();
      await charged(of, { outcome: 'DECLINED', amount: null });
      await charged(of, { reference: 'pi_somebody_else' });
      expect(await told(of)).toEqual([]);
      const read = await look(of, shows(of, 'DECLINED'));
      await confirm(of, read.id);
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      await expect(asked(of.job)).resolves.toBeDefined();
    });
  });

  test('own answer lost: a report that names only the hold, since the read, refuses it until a newer read', async () => {
    const of = await lostAnswer();
    const old = await look(of, shows(of, 'DECLINED'));
    // it joins no request: only the hold's reference ties it to this one
    await report(of, { joined: false });
    expect(await refused(of, () => confirm(of, old.id))).toBe('REPORT_DISAGREES');
    fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
    const fresh = await look(of, shows(of, 'DECLINED'));
    await confirm(of, fresh.id);
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
  });

  test('G-COM-005-39: the same after the clock was set back: the report refuses it until a newer read', async () => {
    const of = await lostAnswer();
    const old = await look(of, shows(of, 'DECLINED'));
    await inTx((tx) => clockWasAhead(tx, of.paymentId));
    await report(of, { joined: false });
    expect(await refused(of, () => confirm(of, old.id))).toBe('REPORT_DISAGREES');
    fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
    const fresh = await look(of, shows(of, 'DECLINED'));
    expect(fresh.id).not.toBe(old.id);
    await confirm(of, fresh.id);
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
  });

  test('a hold that only a report told of, its own answer lost, ends the same way', async () => {
    const of = await asked();
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await app.providerCalls.advance(of.ask);
    await report(of);
    expect(await kindsOf(of)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
    fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
    const read = await look(of, shows(of, 'DECLINED'));
    await confirm(of, read.id);
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
    expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
    const again = await asked(of.job);
    fake.scripts.authorize.script(answer(again.hold, of.job.price));
    expect(await app.providerCalls.advance(again.ask)).toMatchObject({ kind: 'APPLIED' });
  });

  test('a hold of the asked amount, and one that was declined, are not asked about this way', async () => {
    const good = await asked();
    fake.scripts.authorize.script(answer(good.hold, good.job.price));
    await app.providerCalls.advance(good.ask);
    expect((await appRejection(reconcile(good, 'READ'))).details).toMatchObject({
      reason: 'RESOLVED',
    });
    expect((await paymentOf(good.paymentId)).state).toBe('AUTHORIZED');
    const none = await asked();
    fake.scripts.authorize.script(
      succeed({
        status: 'DECLINED' as const,
        providerReference: none.hold,
        amount: null,
        occurredAt: ANSWERED,
      }),
    );
    await app.providerCalls.advance(none.ask);
    expect((await appRejection(reconcile(none, 'READ'))).details).toMatchObject({
      reason: 'RESOLVED',
    });
    expect((await paymentOf(none.paymentId)).state).toBe('AUTH_FAILED');
  });

  test('whoever closed an alert about conflicting answers does not also end the payment', async () => {
    const of = await wronglyHeld();
    await inTx(async (tx) => {
      const item = await reconciliationRepository.createReconciliationItem(tx, {
        id: randomUUID(),
        kind: 'PROVIDER_ANSWER_CONFLICT',
        paymentId: of.paymentId,
        difference: usd(0n),
        detectedAt: world.now,
      });
      await reconciliationRepository.recordItemOperation(tx, item.id, of.ask.operationId);
    });
    await closeItem(of, 'PROVIDER_ANSWER_CONFLICT');
    // the last alert stays while the payment waits (box 4, part 1): only the confirmation ends it
    expect(await refused(of, () => closeItem(of, 'PROVIDER_FACT_REFUSED'))).toBe('REQUEST_STUCK');
    const read = await look(of, shows(of, 'DECLINED'));
    expect(await refused(of, () => confirm(of, read.id))).toBe('SECOND_PERSON_NEEDED');
    await expect(confirm(of, read.id, { actor: OTHER_STAFF })).resolves.toBeDefined();
  });

  test('two people confirm at once: the payment ends once', async () => {
    const of = await wronglyHeld();
    const read = await look(of, shows(of, 'DECLINED'));
    const { version } = await paymentOf(of.paymentId);
    const settled = await Promise.allSettled(
      [STAFF, OTHER_STAFF].map((actor) => confirm(of, read.id, { actor, version })),
    );
    expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
  });

  describe('a confirmation and a new card at once: a new hold is asked for only once the wrong one ended', () => {
    const tooEarly = { code: 'COMMERCE_LIVE_PAYMENT_EXISTS' };
    const found = async () => {
      const of = await wronglyHeld();
      return { of, read: await look(of, shows(of, 'DECLINED')) };
    };
    /** Whoever came first: the wrong one ended, the new payment is the only live one, held once. */
    const heldOnce = async (of: Asked, again: Asked) => {
      expect(await appRejection(asked(of.job))).toMatchObject(tooEarly);
      expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
      const sent = fake.scripts.authorize.callCount;
      fake.scripts.authorize.script(answer(again.hold, of.job.price));
      expect(await app.providerCalls.advance(again.ask)).toMatchObject({ kind: 'APPLIED' });
      expect(fake.scripts.authorize.callCount).toBe(sent + 1);
    };

    test('the card comes while the confirmation is written and not committed: refused as too early, then accepted', async () => {
      const { of, read } = await found();
      let early: unknown;
      await confirm(of, read.id, {
        run: (work) =>
          inTx(async (tx) => {
            const written = await work(tx);
            early = await appRejection(asked(of.job));
            return written;
          }),
      });
      expect(early).toMatchObject(tooEarly);
      await heldOnce(of, await asked(of.job));
    });

    test('the confirmation is committed while the request for the card is open: the card is accepted', async () => {
      const { of, read } = await found();
      const again = await asked(of.job, (work) =>
        inTx(async (tx) => {
          await tx.query('SELECT 1');
          await confirm(of, read.id);
          return work(tx);
        }),
      );
      await heldOnce(of, again);
    });

    test('both start together: the card is accepted, or refused as too early and for no other reason', async () => {
      for (let round = 0; round < 6; round += 1) {
        const { of, read } = await found();
        const [ended, card] = await Promise.allSettled([confirm(of, read.id), asked(of.job)]);
        expect(ended.status).toBe('fulfilled');
        if (card.status === 'rejected') expect(card.reason).toMatchObject(tooEarly);
        await heldOnce(of, card.status === 'fulfilled' ? card.value : await asked(of.job));
      }
    });
  });

  test('the hold is reported after the payment ended: nothing moves and a person is told', async () => {
    const of = await wronglyHeld();
    const read = await look(of, shows(of, 'DECLINED'));
    await confirm(of, read.id);
    expect(await report(of)).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await paymentOf(of.paymentId)).state).toBe('AUTH_FAILED');
    expect(await kindsOf(of)).toEqual([
      'PROVIDER_ANSWER_CONFLICT:OPEN',
      'PROVIDER_FACT_REFUSED:RESOLVED',
    ]);
  });
});
