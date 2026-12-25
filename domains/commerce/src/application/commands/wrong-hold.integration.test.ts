import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type StatusAnswer,
  readClosedCall,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedOutcome,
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
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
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
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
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
  async function asked(before?: Job): Promise<Asked> {
    const job = before ?? seedJob(world);
    if (before === undefined) await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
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
  }
  async function reconcile(of: Asked, action: 'READ' | 'CONFIRM', over: Over = {}) {
    const version = over.version ?? (await paymentOf(of.paymentId)).version;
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
    } = {},
  ) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID().slice(0, 12)}`,
      paymentWebhookData({
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: over.reference ?? of.hold,
        amount: over.amount === undefined ? wrong(of) : over.amount,
        occurredAt: REPORTED,
        ...(over.joined === false ? {} : { operationId: of.ask.operationId }),
      }),
    );
    return inTx(async (tx) => {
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
      shows(of, 'SUCCEEDED', of.hold, wrong(of)),
      shows(of, 'SUCCEEDED', of.hold, of.job.price),
      shows(of, 'DECLINED', 'pi_other'),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
    ]) {
      const read = await look(of, step);
      expect(read.found).toBe('NOTHING');
      expect(await refused(of, () => confirm(of, read.id))).toBe('NOTHING_TO_CONFIRM');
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

  test('never the payer, never a member of the company', async () => {
    const of = await wronglyHeld();
    const read = await look(of, shows(of, 'DECLINED'));
    expect(await refused(of, () => confirm(of, read.id, { actor: of.job.payerUserId }))).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    world.memberships.set(OTHER_STAFF, [of.job.payeeOrganizationId]);
    expect(await refused(of, () => confirm(of, read.id, { actor: OTHER_STAFF }))).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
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
      expect(await refused(of, () => reconcile(of, 'READ'))).toBe('RESOLVED');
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
      expect(await refused(of, () => reconcile(of, 'READ'))).toBe('RESOLVED');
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
      await inTx(async (tx) => {
        await tx.query(
          `INSERT INTO platform.payment_call_answers
             (operation_id, attempt, state, conflict, provider_reference)
           VALUES ($1, 2, 'SUCCEEDED', $2, $3)`,
          [of.ask.operationId, reason !== undefined, of.hold],
        );
        if (amount === null) return;
        await tx.query(
          `INSERT INTO platform.payment_call_answer_amounts
             (operation_id, attempt, amount_minor, currency) VALUES ($1, 2, $2, $3)`,
          [of.ask.operationId, amount.amountMinor.toString(), amount.currency],
        );
      });
      if (reason !== undefined) {
        expect(await refused(of, () => reconcile(of, 'READ'))).toBe(reason);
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
    expect(await refused(two, () => reconcile(two, 'READ'))).toBe('RESOLVED');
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

  test('own answer lost: a read kept after the confirmed one, and that shows nothing, keeps a new card away', async () => {
    // a READ of a colleague that was still on its way when the payment ended
    const of = await asked();
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await app.providerCalls.advance(of.ask);
    await report(of);
    fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
    const read = await look(of, shows(of, 'DECLINED'));
    await confirm(of, read.id);
    fake.scripts.getPaymentStatus.script(shows(of, 'PENDING'));
    await readClosedCall(
      db(),
      fake.providers,
      of.ask.operationId,
      { correlationId: randomUUID(), cancellation: NEVER_CANCELLED },
      { holdReference: of.hold },
    );
    const error = await appRejection(asked(of.job));
    expect(error.details).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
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
