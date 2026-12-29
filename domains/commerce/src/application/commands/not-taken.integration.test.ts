import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook, registerPaymentProviders } from '@fixora/platform-payments';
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

import type { CommerceApplication, FollowUp } from '../../contracts/application.js';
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
  usd,
} from './application.test-support.js';

/**
 * G-COM-002-16 (FIX-COM-005 box 2): the answer to a request was lost and the provider knows nothing about it.
 * Nothing sends it a second time. Once it cannot arrive any more, one person reads the provider's own record and
 * another confirms that it shows that nothing was taken; only then can the card, the raise, the charge or the
 * refund be asked for again.
 */
const WINDOW = 23 * 3_600;
const RAISED = 15_000n;
const REFUNDED = 6_000n;
const AT = new Date('2026-11-27T09:59:58.000Z');
const THIRD_STAFF = randomUUID();
const OPERATIONS = ['authorize', 'adjustAuthorization', 'capture', 'refund'] as const;
type Operation = (typeof OPERATIONS)[number];

interface Asked {
  readonly operation: Operation;
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  readonly ask: FollowUp;
  readonly amount: Money;
}

const NOT_FOUND = succeed({ found: false as const });
const NO_ANSWER = scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus');

describe('G-COM-002-16: a request whose answer was lost and that never arrived', () => {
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
  const itemsOf = async (id: string) =>
    (await paymentOf(id)).reconciliation_items.map((i) => `${i.kind}:${i.status}`);
  const age = (of: Asked, seconds: number) =>
    inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));
  const done = (reference: string, amount: Money) =>
    succeed({ status: 'SUCCEEDED' as const, providerReference: reference, amount, occurredAt: AT });

  async function newPayment(job: Job) {
    return (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment.id;
  }

  /** What each kind of request is asked for by, the first time and again. */
  async function askFor(operation: Operation, job: Job, id: string, actor = STAFF) {
    const { version } = await paymentOf(id);
    const of = { paymentId: id, expectedVersion: version };
    const asked = await inTx((tx) => {
      switch (operation) {
        case 'authorize':
          return app.commands.authorizePayment(tx, {
            ...of,
            actor: person(job.payerUserId),
            paymentMethodReference: 'pm_test_1',
          });
        case 'adjustAuthorization':
          return app.commands.adjustAuthorization(tx, { ...of, actor: person(job.payerUserId) });
        case 'capture':
          return app.commands.capturePayment(tx, {
            ...of,
            actor: person(actor),
            reason: 'the work is done',
          });
        case 'refund':
          return app.commands.refundPayment(tx, {
            ...of,
            actor: person(actor),
            amount: { amount_minor: Number(REFUNDED), currency: 'USD' },
            reason: 'the customer gets it back',
          });
      }
    });
    return followUpOf(asked);
  }

  /** A request whose answer was lost. */
  async function lost(
    operation: Operation,
    failure: typeof PROVIDER_OUTCOME_UNKNOWN = PROVIDER_OUTCOME_UNKNOWN,
  ): Promise<Asked> {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const id = await newPayment(job);
    if (operation !== 'authorize') {
      fake.scripts.authorize.script(done(hold, job.price));
      await app.providerCalls.advance(await askFor('authorize', job, id));
    }
    if (operation === 'adjustAuthorization') approveChange(world, job, usd(RAISED));
    if (operation === 'refund') {
      fake.scripts.capture.script(done(hold, job.price));
      await app.providerCalls.advance(await askFor('capture', job, id));
    }
    const ask = await askFor(operation, job, id);
    fake.scripts[operation].script(scriptedFailure(failure, operation));
    expect(await app.providerCalls.advance(ask)).toMatchObject({ resolved: false });
    const amount =
      operation === 'adjustAuthorization'
        ? usd(RAISED)
        : operation === 'refund'
          ? usd(REFUNDED)
          : job.price;
    return { operation, job, id, hold, ask, amount };
  }

  /** What the provider shows of a hold: how much is held. */
  const held = (of: Asked, amount: Money) =>
    succeed({
      found: true as const,
      subject: 'AUTHORIZATION' as const,
      status: 'SUCCEEDED' as const,
      providerReference: of.hold,
      amount,
      occurredAt: AT,
    });

  /** The provider's own record when this request never arrived. */
  function untouched(of: Asked) {
    switch (of.operation) {
      case 'authorize':
      case 'refund':
        return succeed({ found: false as const, nothingTaken: true as const });
      case 'adjustAuthorization':
        return held(of, of.job.price);
      case 'capture':
        return succeed({ found: false as const, holdStands: true as const });
    }
  }

  async function reconcile(
    of: Asked,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM_NOT_TAKEN',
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

  /** One person's question; `null`: too early, so the provider is not asked for the proof. */
  async function look(of: Asked, shows: unknown = untouched(of), actor = STAFF) {
    // the request is asked about first, and for a charge its hold is read for a result to confirm
    const others = of.operation === 'capture' ? 2 : 1;
    fake.scripts.getPaymentStatus.script(
      ...(Array.from({ length: others }, () => NOT_FOUND) as never[]),
      ...(shows === null ? [] : [shows as never]),
    );
    if (of.operation === 'refund' && shows !== null) {
      fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
    }
    const sent = fake.scripts[of.operation].callCount;
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', actor)), {
      resolverUserId: actor,
    });
    expect(fake.scripts[of.operation].callCount).toBe(sent);
    return (await requestOf(of)).not_taken?.read ?? null;
  }

  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(of, 'CONFIRM_NOT_TAKEN', actor, (await requestOf(of)).not_taken?.read?.id);
  const closeConflict = async (of: Asked) => {
    const item = (await paymentOf(of.id)).reconciliation_items.find(
      (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.status === 'OPEN',
    );
    if (item === undefined) throw new Error('no conflict is open');
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.id,
        reconciliationItemId: item.id,
        reason: 'looked at the provider',
        expectedVersion: item.version,
      }),
    );
  };
  const refusalOf = async (act: Promise<unknown>) => (await appRejection(act)).details;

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

  describe.each(OPERATIONS)('%s', (operation) => {
    test('two people end it, nothing is sent meanwhile, and then it can be asked for again', async () => {
      const of = await lost(operation);
      // it may still arrive: the question sends nothing, and there is nothing to confirm
      expect(await look(of, null)).toBeNull();
      const early = (await requestOf(of)).not_taken;
      expect(Date.parse(early?.possible_from ?? '')).toBeGreaterThan(Date.now());
      expect(await refusalOf(reconcile(of, 'SEND_AGAIN', STAFF))).toMatchObject({
        reason: 'NOTHING_TO_SEND',
      });
      expect(
        await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, randomUUID())),
      ).toEqual({ reason: 'READ_REPLACED' });
      if (operation !== 'capture') {
        // the dead end that this test is about
        await appRejection(askFor(operation, of.job, of.id, THIRD_STAFF));
      }

      await age(of, WINDOW + 1);
      const read = await look(of);
      expect(read).toMatchObject({ nothing_taken: true, read_by_user_id: STAFF });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect((await requestOf(of)).resolution).toBeNull();
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });

      const after = await requestOf(of);
      expect(after).toMatchObject({ resolution: 'RECONCILIATION', not_taken: null });
      expect(after.not_taken_at).not.toBeNull();
      expect((await itemsOf(of.id)).sort()).toEqual(
        operation === 'capture'
          ? ['PROVIDER_NOT_APPLIED:OPEN', 'PROVIDER_OUTCOME_UNKNOWN:RESOLVED']
          : ['PROVIDER_OUTCOME_UNKNOWN:RESOLVED'],
      );
      const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm-not-taken',
      );
      expect(audit).toMatchObject([
        { after_summary: { operation_id: of.ask.operationId, read_by_user_id: STAFF } },
      ]);
      // once only
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', THIRD_STAFF, read?.id))).toEqual({
        reason: 'NOTHING_TO_CONFIRM',
      });

      await again(of);
    });

    test('a read that proves nothing cannot be confirmed: not found, no answer, or an older one', async () => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      const proof = await look(of);
      for (const shows of [NOT_FOUND, NO_ANSWER]) {
        expect(await look(of, shows)).toMatchObject({ nothing_taken: false });
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      }
      // the older one did, and is not the newest any more
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, proof?.id))).toEqual({
        reason: 'READ_REPLACED',
      });
      expect((await requestOf(of)).resolution).toBeNull();
    });

    test('a report about the request after the read: it is not confirmed', async () => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      await look(of);
      // a report that does not fit: it settles nothing, and says that the provider knows the request
      await report({
        subject: (
          {
            authorize: 'AUTHORIZATION',
            adjustAuthorization: 'AUTHORIZATION_ADJUSTMENT',
            capture: 'CAPTURE',
            refund: 'REFUND',
          } as const
        )[operation],
        outcome: 'CONFIRMED',
        providerReference:
          operation === 'authorize' || operation === 'refund'
            ? `x_${randomUUID().slice(0, 12)}`
            : of.hold,
        amount: usd(of.amount.amountMinor - 1n),
        operationId: of.ask.operationId,
      });
      const read = (await requestOf(of)).not_taken?.read;
      const refused = await refusalOf(
        reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id ?? randomUUID()),
      );
      expect(refused).toEqual({ reason: 'REPORT_DISAGREES' });
      expect((await requestOf(of)).not_taken_at).toBeNull();
    });

    test('never by or for the homeowner or the company, nor without naming a read', async () => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      const read = await look(of);
      const before = await paymentOf(of.id);
      world.memberships.set(THIRD_STAFF, [of.job.payeeOrganizationId]);
      for (const actor of [of.job.payerUserId, THIRD_STAFF]) {
        await appRejection(reconcile(of, 'CONFIRM_NOT_TAKEN', actor, read?.id));
      }
      await appRejection(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF));
      expect(await paymentOf(of.id)).toEqual(before);
      world.memberships.delete(THIRD_STAFF);
    });
  });

  test.each(['capture', 'refund'] as const)(
    '%s: not taken twice and closed after 23 hours: no answer proves it, and two people still can',
    async (operation) => {
      const of = await lost(operation, PROVIDER_UNAVAILABLE);
      fake.scripts[operation].script(scriptedFailure(PROVIDER_UNAVAILABLE, operation));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'SEND_AGAIN', STAFF)));
      expect(fake.scripts[operation].callCount).toBe(2);
      await age(of, WINDOW + 1);
      // the question closes it, asks what became of it, and then for the proof
      fake.scripts.getPaymentStatus.script(NOT_FOUND, untouched(of));
      if (operation === 'refund') {
        const none = succeed({ complete: true as const, refunds: [] });
        fake.scripts.listRefunds.script(none, none);
      }
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      expect(await requestOf(of)).toMatchObject({
        resolution: 'RECONCILIATION',
        not_taken: { read: { nothing_taken: true } },
      });
      await confirm(of);
      await again(of);
    },
  );

  test('a refund at the provider that Fixora does not know: it may be this one', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    fake.scripts.getPaymentStatus.script(NOT_FOUND, untouched(of));
    fake.scripts.listRefunds.script(
      succeed({
        complete: true as const,
        refunds: [{ providerReference: 're_unknown', amount: of.amount, status: 'SUCCEEDED' }],
      }),
    );
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    // a person is told, and only a newer list that agrees with the records lets it be ended
    expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
    expect(await itemsOf(of.id)).not.toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    // whoever saw the list agree does not ask for the refund as well
    expect(await refusalOf(askFor('refund', of.job, of.id, STAFF))).toMatchObject({
      precondition: 'SECOND_PERSON_NEEDED',
    });
    await again(of);
  });

  test('reads that overlap: one that began before the other was kept proves nothing', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    const { intents } = runtimeFor(db(), world, fake.providers);
    const now = Date.now();
    const keep = (nothingTaken: boolean, startedAt: number) =>
      inTx((tx) =>
        intents.recordNotTakenCheck(tx, {
          id: randomUUID(),
          paymentId: of.id,
          operationId: of.ask.operationId,
          readByUserId: STAFF,
          nothingTaken,
          startedAt: new Date(startedAt),
        }),
      );
    // the first one is slow: it began before the second, and is kept after the second began
    await keep(false, now - 2_000);
    await keep(true, now - 1_000);
    expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
  });

  test.each(['authorize', 'refund'] as const)(
    '%s: a slow read that does not agree is kept after two people ended it: a person is told',
    async (operation) => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      const { gateway, payouts } = fake.providers;
      let release: () => void = () => undefined;
      let begun: () => void = () => undefined;
      const started = new Promise<void>((resolve) => (begun = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      const before = fake.scripts.getPaymentStatus.callCount;
      const slow = composeFor(
        db(),
        world,
        registerPaymentProviders({
          payouts,
          gateway: Object.freeze({
            ...gateway,
            getPaymentStatus: async (...input: Parameters<typeof gateway.getPaymentStatus>) => {
              const answer = await gateway.getPaymentStatus(...input);
              if (fake.scripts.getPaymentStatus.callCount === before + 2) {
                begun();
                await gate;
              }
              return answer;
            },
          }),
        }),
      );
      fake.scripts.getPaymentStatus.script(
        NOT_FOUND,
        operation === 'refund' ? untouched(of) : NOT_FOUND,
      );
      const asked = followUpOf(await reconcile(of, 'READ', THIRD_STAFF));
      const late = runWithContext({ correlation_id: randomUUID() }, () =>
        slow.providerCalls.advance(asked, { resolverUserId: THIRD_STAFF }),
      );
      await started;
      await look(of);
      await confirm(of);
      expect(await itemsOf(of.id)).not.toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      if (operation === 'refund') {
        fake.scripts.listRefunds.script(
          succeed({
            complete: true as const,
            refunds: [{ providerReference: 're_unknown', amount: of.amount, status: 'SUCCEEDED' }],
          }),
        );
      }
      release();
      await late;
      expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      if (operation === 'refund') {
        await closeConflict(of);
        expect(await refusalOf(askFor('refund', of.job, of.id, OTHER_STAFF))).toMatchObject({
          precondition: 'EARLIER_REFUND_NOT_CHECKED',
        });
        // nothing else is left to ask about it, so a question reads the provider's list again
        expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
        fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
        await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
          resolverUserId: STAFF,
        });
        // one person saw it, so somebody else may ask for the refund; a second one may still look
        expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
        await again(of);
      }
    },
  );

  test('a refund that nobody knows is reported after two people ended this one: the list is read again', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    await look(of);
    await confirm(of);
    expect((await paymentOf(of.id)).refund_list_operation_id).toBeUndefined();
    await report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      operationId: null,
      providerReference: 're_unknown',
      amount: usd(1_000n),
    });
    expect(await refusalOf(askFor('refund', of.job, of.id, OTHER_STAFF))).toMatchObject({
      precondition: 'EARLIER_REFUND_NOT_CHECKED',
    });
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    // one person saw it, so somebody else may ask for the refund; a second one may still look
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    await again(of);
  });

  test('a hold that already has the raised amount: the raise did arrive', async () => {
    const of = await lost('adjustAuthorization');
    await age(of, WINDOW + 1);
    expect(await look(of, held(of, of.amount))).toMatchObject({ nothing_taken: false });
  });

  test('a read that began while the request could still arrive proves nothing', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    const id = randomUUID();
    await inTx((tx) =>
      runtimeFor(db(), world, fake.providers).intents.recordNotTakenCheck(tx, {
        id,
        paymentId: of.id,
        operationId: of.ask.operationId,
        readByUserId: STAFF,
        nothingTaken: true,
        startedAt: new Date(Date.now() - 3_600_000),
      }),
    );
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'TOO_EARLY' });
  });

  test('the database itself refuses one person for both steps, a read that proves nothing, and any change', async () => {
    const of = await lost('capture');
    await age(of, WINDOW + 1);
    await look(of);
    const { intents } = runtimeFor(db(), world, fake.providers);
    const { operationId } = of.ask;
    const latest = async () => {
      const check = await inTx((tx) => intents.latestNotTakenCheck(tx, operationId));
      if (check === undefined) throw new Error('no read was kept');
      return check;
    };
    const check = await latest();
    const write = (input: Parameters<typeof intents.confirmNotTaken>[1]) =>
      inTx((tx) => intents.confirmNotTaken(tx, input));
    await expect(write({ operationId, check, confirmedByUserId: STAFF })).rejects.toThrow();
    // a made-up reader does not get around it: the read names its own
    await expect(
      write({
        operationId,
        check: { ...check, readByUserId: THIRD_STAFF },
        confirmedByUserId: STAFF,
      }),
    ).rejects.toThrow();
    await look(of, NOT_FOUND);
    const unproven = await latest();
    for (const nothingTaken of [false, true]) {
      await expect(
        write({
          operationId,
          check: { ...unproven, nothingTaken },
          confirmedByUserId: OTHER_STAFF,
        }),
      ).rejects.toThrow();
    }
    for (const sql of [
      'UPDATE commerce.not_taken_reads SET nothing_taken = true',
      'DELETE FROM commerce.not_taken_reads',
    ]) {
      await expect(inTx((tx) => tx.query(sql))).rejects.toThrow();
    }
  });

  describe('news that comes after two people ended it', () => {
    async function ended(operation: Operation): Promise<Asked> {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      await look(of);
      await confirm(of);
      return of;
    }

    test('the hold was made after all: a person is told, and no other card is held', async () => {
      const of = await ended('authorize');
      await report({
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      await appRejection(newPayment(of.job).then((next) => askFor('authorize', of.job, next)));
    });

    test('the hold was raised after all: no other raise', async () => {
      const of = await ended('adjustAuthorization');
      await report({
        subject: 'AUTHORIZATION_ADJUSTMENT',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      await appRejection(askFor('adjustAuthorization', of.job, of.id));
    });

    test('the card was charged after all: it is not charged again', async () => {
      const of = await ended('capture');
      await report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: usd(of.amount.amountMinor - 1n),
      });
      await expect(again(of)).rejects.toThrow();
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('the refund was paid after all: no other one goes out, and it can still be recorded', async () => {
      const of = await ended('refund');
      const reference = `re_${randomUUID().slice(0, 12)}`;
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
        precondition: 'EARLIER_ANSWER_IN_CONFLICT',
      });
      // whoever closes the item, what was reported still counts
      await closeConflict(of);
      expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
        precondition: 'EARLIER_REFUND_NOT_CHECKED',
      });
      expect(fake.scripts.refund.callCount).toBe(1);

      const paid = {
        subject: 'REFUND' as const,
        status: 'SUCCEEDED' as const,
        providerReference: reference,
        amount: of.amount,
        occurredAt: AT,
      };
      fake.scripts.getPaymentStatus.script(succeed({ found: true as const, ...paid }));
      fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [paid] }));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      await inTx(async (tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(THIRD_STAFF),
          paymentId: of.id,
          operationId: of.ask.operationId,
          action: 'CONFIRM',
          providerReadId: (await requestOf(of)).provider_read?.id,
          reason: 'the provider shows it as paid',
          expectedVersion: (await paymentOf(of.id)).version,
        }),
      );
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
    });
  });

  async function again(of: Asked): Promise<void> {
    switch (of.operation) {
      case 'authorize': {
        expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
        const next = await newPayment(of.job);
        const hold = `pi_${randomUUID().slice(0, 12)}`;
        fake.scripts.authorize.script(done(hold, of.job.price));
        const ask = await askFor('authorize', of.job, next);
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
        return;
      }
      case 'capture': {
        const { version } = await paymentOf(of.id);
        const ask = followUpOf(
          await inTx((tx) =>
            app.commands.retryDeclinedCapture(tx, {
              actor: person(THIRD_STAFF),
              paymentId: of.id,
              expectedVersion: version,
              reason: 'it never arrived',
            }),
          ),
        );
        fake.scripts.capture.script(done(of.hold, of.job.price));
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
        expect((await paymentOf(of.id)).state).toBe('CAPTURED');
        return;
      }
      default: {
        const ask = await askFor(of.operation, of.job, of.id, THIRD_STAFF);
        fake.scripts[of.operation].script(
          done(of.operation === 'refund' ? `re_${randomUUID().slice(0, 12)}` : of.hold, of.amount),
        );
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      }
    }
  }
});
