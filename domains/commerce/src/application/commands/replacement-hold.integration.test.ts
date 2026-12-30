import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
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

import { HOLD_VALIDITY_MS } from '../../domain/state-machines/payment-operations.js';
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
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * G-HO-013-H5-1 (ADR-0023 RH-11 to RH-15): a new hold takes the place of the one on the card, for a new total or
 * once the earlier one ran out, and the earlier one is freed. Never two charges, and never the old and the new
 * hold charged. PostgreSQL, scripted provider.
 */
const NEW_TOTAL = usd(20_000n);
/** One second after a request can no longer arrive. */
const TOO_OLD = 24 * 3600 + 1;

describe('G-HO-013-H5-1: a new hold in place of the earlier one', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let job: Job;
  let id: string;
  /** The provider's references: new for each test, because a report is matched by them in the whole database. */
  let OLD: string;
  let NEW: string;

  const compose = (raisesHolds: boolean) => {
    fake = createScriptedPaymentProvider({ raisesHolds });
    app = composeFor(handle.db(), world, fake.providers);
  };
  const answered = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: new Date() } as never);
  const made = (reference = NEW, amount = NEW_TOTAL) => answered('SUCCEEDED', reference, amount);
  const declined = () => answered('DECLINED', NEW, null);
  const freed = (reference = OLD, amount = job.price) =>
    succeed({
      status: 'SUCCEEDED',
      providerReference: reference,
      amount,
      occurredAt: new Date(),
      holdAlreadyEnded: false,
    } as never);

  const staffView = () => app.queries.getPaymentAsStaff(id);
  const itemsOf = async () =>
    (await staffView()).reconciliation_items.map((i) => `${i.kind}:${i.status}`);
  const status = async () => {
    const { payment } = await app.queries.getPaymentStatus(
      { kind: 'payer', userId: job.payerUserId },
      job.workOrderId,
    );
    if (payment === null) throw new Error('the work order has a payment');
    return payment;
  };
  const amounts = async () => (await staffView()).authorizations.map((a) => a.amount.amount_minor);

  const scopeNow = () => world.scopes.get(job.workOrderId)?.current?.scopeVersionId;
  /** The payer asks for the hold, at the version and the scope the page shows. */
  const ask = async (card?: string, by = app, scopeVersionId: unknown = scopeNow()) => {
    const { version } = await status();
    return inTx((tx) =>
      by.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: version,
        scopeVersionId,
        ...(card === undefined ? {} : { paymentMethodReference: card }),
      }),
    );
  };
  const refusal = async (act: Promise<unknown>) => (await appRejection(act)).details;
  /** Asks, and lets the provider answer. */
  async function askAndSend(answer: unknown, card?: string) {
    fake.scripts.replaceAuthorization.script(answer as never);
    const followUp = followUpOf(await ask(card));
    const outcome = await app.providerCalls.advance(followUp);
    return { ...followUp, outcome };
  }
  const sweep = (now = world.now) => app.jobs.releaseHolds({ now });
  const charge = async () => {
    const { version } = await status();
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
  };
  const reconcile = async (
    operationId: string,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN',
    actor = STAFF,
    providerReadId?: string,
  ) => {
    const { version } = await staffView();
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: id,
        operationId,
        action,
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  };
  async function report(
    data: Pick<
      Parameters<typeof paymentWebhookData>[0],
      'subject' | 'outcome' | 'providerReference' | 'amount' | 'operationId' | 'dispute'
    >,
  ) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({ ...data, occurredAt: new Date() }),
    );
    await inTx(async (tx) => {
      await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
    });
  }

  /** The approved price is held on the card. */
  async function held(): Promise<void> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const created = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    id = created.data.payment.id;
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: created.data.payment.version,
        paymentMethodReference: 'pm_first',
      }),
    );
    fake.scripts.authorize.script(made(OLD, job.price));
    expect((await app.providerCalls.advance(followUpOf(asked))).kind).toBe('APPLIED');
    // what follows is later: the requests of a payment are listed by their time
    world.now = new Date(world.now.getTime() + 1_000);
  }

  beforeEach(async () => {
    OLD = `pi_old_${randomUUID()}`;
    NEW = `pi_new_${randomUUID()}`;
    // the regular check sends what is open of every payment: nothing is left open by an earlier test
    await inTx((tx) =>
      tx.query(
        `UPDATE commerce.provider_call_intents SET resolution = CASE WHEN reconciliation_item_id IS NULL THEN 'APPLIED' ELSE 'RECONCILIATION' END, resolved_at = greatest(now(), asked_at)
         WHERE resolution IS NULL`,
      ),
    );
    world = newWorld();
    world.now = new Date();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    compose(false);
    job = seedJob(world);
    await held();
  });

  /** It never arrived: one person asks the provider after its time, and another one ends it. */
  const endedByTwo = async (operationId: string, seen: object = { nothingTaken: true }) => {
    await inTx((tx) => ageTestPaymentCall(tx, operationId, TOO_OLD));
    const nothing = succeed({ found: false, ...seen } as never);
    fake.scripts.getPaymentStatus.script(nothing, nothing);
    await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
      resolverUserId: STAFF,
    });
    const read = (await staffView()).intents.find((i) => i.operation_id === operationId)?.not_taken
      ?.read;
    expect(read).toMatchObject({ nothing_taken: true, hold_gone: false });
    expect(
      await refusal(reconcile(operationId, 'CONFIRM_NOT_TAKEN', STAFF, read?.id)),
    ).toMatchObject({ reason: 'SECOND_PERSON_NEEDED' });
    await reconcile(operationId, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id);
  };

  describe('the new total', () => {
    beforeEach(() => {
      approveChange(world, job, NEW_TOTAL);
    });

    test('the new hold first, then the earlier one is freed, and only the new one is charged, once', async () => {
      expect(await status()).toMatchObject({
        hold_raise: 'NEEDED',
        hold_replacement: { reason: 'NEW_TOTAL', standing: 'NEEDED', both_holds_may_show: true },
      });
      const { outcome } = await askAndSend(made());
      expect(outcome).toMatchObject({ kind: 'APPLIED' });
      expect(fake.sentInputs('adjustAuthorization')).toHaveLength(0);
      expect(fake.sentInputs('replaceAuthorization')).toMatchObject([
        { replacedAuthorizationReference: OLD, amount: NEW_TOTAL },
      ]);
      expect(fake.sentInputs('replaceAuthorization')[0]).not.toHaveProperty(
        'paymentMethodReference',
      );
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
      expect((await staffView()).authorizations.map((a) => a.replaces_hold)).toEqual([
        undefined,
        true,
      ]);
      // the approved work is covered before anything is freed
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      expect(await status()).toMatchObject({ hold_raise: null, hold_replacement: null });

      fake.scripts.releaseAuthorization.script(freed());
      await sweep();
      expect(fake.sentInputs('releaseAuthorization')).toMatchObject([
        { authorizationReference: OLD, amount: job.price },
      ]);
      const after = await staffView();
      expect(after).toMatchObject({
        state: 'AUTHORIZED',
        hold_release: null,
        hold_release_request: null,
        replaced_hold_releases: [{ resolution: 'APPLIED' }],
        reconciliation_items: [],
      });
      expect(after.intents.map((i) => [i.command, i.replaces_hold])).toEqual([
        ['AuthorizePayment', undefined],
        ['AdjustAuthorization', true],
      ]);
      // nothing is freed twice
      await sweep();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(1);

      fake.scripts.capture.script(made(NEW));
      expect(await app.providerCalls.advance(followUpOf(await charge()))).toMatchObject({
        kind: 'APPLIED',
      });
      expect(fake.sentInputs('capture')).toMatchObject([
        { authorizationReference: NEW, amount: NEW_TOTAL },
      ]);
    });

    test('declined: the earlier hold stays, a person has an item, and another card is taken later', async () => {
      await askAndSend(declined());
      expect(await amounts()).toEqual([Number(job.price.amountMinor)]);
      expect(await itemsOf()).toEqual(['PROVIDER_DECLINED:OPEN']);
      expect(await status()).toMatchObject({
        state: 'AUTHORIZED',
        hold_raise: 'NOT_RAISED',
        hold_replacement: { reason: 'NEW_TOTAL', standing: 'NOT_RAISED' },
      });
      // the new total is not covered, so nothing is charged, and nothing was freed
      expect(await refusal(charge())).toMatchObject({ precondition: 'HOLD_NOT_CURRENT' });
      await sweep();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);

      await askAndSend(made(), 'pm_other');
      expect(fake.sentInputs('replaceAuthorization').at(-1)).toMatchObject({
        paymentMethodReference: 'pm_other',
      });
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
      // no card reference is kept
      const stored = await inTx((tx) =>
        tx.query(
          `SELECT i::text AS row FROM commerce.provider_call_intents i WHERE payment_id = $1`,
          [id],
        ),
      );
      expect(JSON.stringify(stored.rows)).not.toContain('pm_other');
    });

    test('card entry for the new hold is served, and refused when none is needed', async () => {
      fake.scripts.createPaymentEntry.script(
        succeed({
          kind: 'PROVIDER_HOSTED_FIELDS',
          entryReference: 'seti_1',
          clientToken: 'seti_1_token',
          accountReference: 'acct_1',
          expiresAt: new Date(Date.now() + 1_800_000),
        } as never),
      );
      const entry = () =>
        app.paymentEntry.prepare({
          actor: person(job.payerUserId),
          paymentId: id,
          cancellation: new AbortController().signal,
        });
      expect(await entry()).toBeDefined();
      await askAndSend(made());
      expect(await refusal(entry())).toMatchObject({ precondition: 'SCOPE_VERSION_ALREADY_HELD' });
      expect(fake.scripts.createPaymentEntry.callCount).toBe(1);
    });

    test('the entered card was lost before the send: nothing is sent, and never on the earlier card', async () => {
      const { operationId } = followUpOf(await ask('pm_other'));
      await app.providerCalls.advance({ operationId, read: false });
      expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
      expect(await amounts()).toHaveLength(1);
    });

    test('two requests at once: one is recorded, and one hold is made', async () => {
      const results = await Promise.allSettled([ask(), ask('pm_other')]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await refusal(ask())).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
      expect(await status()).toMatchObject({
        hold_raise: 'WAITING',
        hold_replacement: { standing: 'WAITING', both_holds_may_show: true },
      });
      // no charge while a second hold may still be made
      expect(await refusal(charge())).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
    });

    test('the answer was lost: nothing more is asked or charged; what the provider shows is confirmed', async () => {
      const { operationId } = await askAndSend(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'replaceAuthorization'),
      );
      expect(await status()).toMatchObject({ hold_replacement: { standing: 'CHECKING' } });
      expect(await refusal(ask('pm_other'))).toMatchObject({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
      expect(await refusal(charge())).toMatchObject({ precondition: 'EARLIER_REQUEST_UNDECIDED' });
      expect(await refusal(reconcile(operationId, 'SEND_AGAIN'))).toMatchObject({
        reason: 'NOTHING_TO_SEND',
      });

      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'AUTHORIZATION_REPLACEMENT',
          status: 'SUCCEEDED',
          providerReference: NEW,
          amount: NEW_TOTAL,
          occurredAt: new Date(),
        } as never),
      );
      await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
        resolverUserId: STAFF,
      });
      await reconcile(operationId, 'CONFIRM', OTHER_STAFF);
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
      expect(fake.scripts.replaceAuthorization.callCount).toBe(1);
      fake.scripts.releaseAuthorization.script(freed());
      await sweep();
      expect((await staffView()).replaced_hold_releases).toMatchObject([{ resolution: 'APPLIED' }]);
    });

    test('it never arrived: two people end it after its time, and the payer asks again', async () => {
      const { operationId } = await askAndSend(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'replaceAuthorization'),
      );
      await endedByTwo(operationId);
      expect(await status()).toMatchObject({ state: 'AUTHORIZED', hold_raise: 'NOT_RAISED' });
      await askAndSend(made());
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
    });

    describe('it never arrived, and a hold is reported (G-COM-005-15)', () => {
      const nothing = succeed({ found: false, nothingTaken: true } as never);
      /** The answer about the new hold is lost, and its time is over. */
      const lost = async (card?: string) => {
        const { operationId } = await askAndSend(
          scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'replaceAuthorization'),
          card,
        );
        await inTx((tx) => ageTestPaymentCall(tx, operationId, TOO_OLD));
        return operationId;
      };
      const look = async (operationId: string) => {
        fake.scripts.getPaymentStatus.script(nothing, nothing);
        await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
          resolverUserId: STAFF,
        });
        return (await staffView()).intents.find((i) => i.operation_id === operationId)?.not_taken
          ?.read;
      };
      const stray = () =>
        report({
          subject: 'AUTHORIZATION',
          outcome: 'CONFIRMED',
          providerReference: NEW,
          amount: NEW_TOTAL,
        });
      const inList = (reference: string, operationId: string | null) => ({
        providerReference: reference,
        operationId,
        gone: false,
      });

      test('one that names no request: the list must show only holds of other requests', async () => {
        // an earlier new hold was declined: a request of its own, which the list may name
        const { operationId: earlier } = await askAndSend(declined());
        const first = (await staffView()).intents[0]?.operation_id ?? '';
        const operationId = await lost('pm_other');
        await stray();
        const known = [inList(OLD, first), inList('pi_other', earlier)];
        fake.scripts.listHolds.script(
          succeed({ complete: true, holds: [...known, inList(NEW, null)] } as never),
        );
        expect(await look(operationId)).toMatchObject({ nothing_taken: false });
        fake.scripts.listHolds.script(succeed({ complete: true, holds: known } as never));
        expect(await look(operationId)).toMatchObject({ nothing_taken: true, hold_gone: false });
      });

      test('told of after two people ended it: the next new hold waits until a person closed the item', async () => {
        const operationId = await lost();
        const read = await look(operationId);
        expect(fake.scripts.listHolds.callCount).toBe(0);
        await reconcile(operationId, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id);
        await report({
          subject: 'AUTHORIZATION_REPLACEMENT',
          outcome: 'CONFIRMED',
          providerReference: NEW,
          amount: NEW_TOTAL,
          operationId,
        });
        expect(await itemsOf()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        expect(await refusal(ask())).toMatchObject({ precondition: 'EARLIER_ANSWER_IN_CONFLICT' });
        for (const item of (await staffView()).reconciliation_items) {
          if (item.status !== 'OPEN') continue;
          await inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(STAFF),
              paymentId: id,
              reconciliationItemId: item.id,
              reason: 'looked at the provider',
              expectedVersion: item.version,
            }),
          );
        }
        await askAndSend(made(`${NEW}_2`));
        expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
      });

      test('a hold that only such a report names is known by its reference', async () => {
        const operationId = await lost();
        await report({
          subject: 'AUTHORIZATION_REPLACEMENT',
          outcome: 'CONFIRMED',
          providerReference: NEW,
          amount: job.price,
          operationId,
        });
        const { providerEvents } = runtimeFor(handle.db(), world, fake.providers);
        expect(
          await inTx((tx) =>
            providerEvents.findHoldRequestOfReference(tx, {
              provider: fake.providers.provider,
              providerReference: NEW,
            }),
          ),
        ).toBe(operationId);
      });
    });

    test.each([
      ['was not reached', PROVIDER_UNAVAILABLE],
      ['refused the request', PROVIDER_REJECTED],
    ])('the provider %s: the request is closed, and it can be asked for again', async (_n, how) => {
      await askAndSend(scriptedFailure(how, 'replaceAuthorization'));
      expect((await status()).hold_replacement).toMatchObject({ standing: 'NOT_RAISED' });
      expect(await itemsOf()).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      await askAndSend(made(), 'pm_other');
      expect(await amounts()).toHaveLength(2);
    });

    test('RH-13: the earlier hold cannot be freed: a person is told, and the new one is charged all the same', async () => {
      await askAndSend(made());
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await sweep();
      expect(await itemsOf()).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      expect((await status()).state).toBe('AUTHORIZED');
      fake.scripts.capture.script(made(NEW));
      expect(await app.providerCalls.advance(followUpOf(await charge()))).toMatchObject({
        kind: 'APPLIED',
      });
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('RH-13: a release that was refused and is reported as done later: staff see it, and can close the item', async () => {
      await askAndSend(made());
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await sweep();
      const [refused] = (await staffView()).replaced_hold_releases;
      expect(refused).toMatchObject({ resolution: 'RECONCILIATION', freed: false });
      await report({
        subject: 'AUTHORIZATION_RELEASE',
        outcome: 'CONFIRMED',
        providerReference: OLD,
        amount: job.price,
        operationId: refused?.operation_id ?? '',
      });
      const after = await staffView();
      expect(after.replaced_hold_releases).toMatchObject([{ freed: true }]);
      expect(await itemsOf()).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      const [item] = after.reconciliation_items;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId: id,
          reconciliationItemId: item?.id,
          reason: 'the provider has freed it since',
          expectedVersion: item?.version,
        }),
      );
      expect(await itemsOf()).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
    });

    test.each([
      ['refused by the provider', PROVIDER_REJECTED, 'PROVIDER_NOT_APPLIED:OPEN'],
      ['ended by two people', PROVIDER_OUTCOME_UNKNOWN, 'PROVIDER_OUTCOME_UNKNOWN:RESOLVED'],
    ])(
      'a new hold %s and confirmed by a later report: a person is told, once, and it is never charged',
      async (_n, how, first) => {
        const { operationId } = await askAndSend(scriptedFailure(how, 'replaceAuthorization'));
        if (how === PROVIDER_OUTCOME_UNKNOWN) {
          await inTx((tx) => ageTestPaymentCall(tx, operationId, TOO_OLD));
          const nothing = succeed({ found: false, nothingTaken: true } as never);
          fake.scripts.getPaymentStatus.script(nothing, nothing);
          await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
            resolverUserId: STAFF,
          });
          const read = (await staffView()).intents.find((i) => i.operation_id === operationId)
            ?.not_taken?.read;
          await reconcile(operationId, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id);
        }
        expect(await itemsOf()).toEqual([first]);
        for (let times = 0; times < 2; times += 1) {
          await report({
            subject: 'AUTHORIZATION_REPLACEMENT',
            outcome: 'CONFIRMED',
            providerReference: NEW,
            amount: NEW_TOTAL,
            operationId,
          });
        }
        expect((await itemsOf()).sort()).toEqual([first, 'PROVIDER_ANSWER_CONFLICT:OPEN'].sort());
        expect(await amounts()).toEqual([Number(job.price.amountMinor)]);
        expect(await refusal(charge())).toMatchObject({
          precondition: 'EARLIER_ANSWER_IN_CONFLICT',
        });
      },
    );

    test('RH-14: the provider says that the earlier hold was charged: the new one is not, and the item stays', async () => {
      await askAndSend(made());
      fake.scripts.releaseAuthorization.script(answered('DECLINED', OLD, null));
      await sweep();
      expect(await itemsOf()).toEqual(['PROVIDER_DECLINED:OPEN']);
      expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      // the payer reads that a person is checking it, not that all is well
      expect(await status()).toMatchObject({
        hold_raise: 'CHECKING',
        hold_replacement: { reason: 'NEW_TOTAL', standing: 'CHECKING', both_holds_may_show: true },
      });
      const [item] = (await staffView()).reconciliation_items;
      if (item === undefined) throw new Error('no item');
      const closing = inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(OTHER_STAFF),
          paymentId: id,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
      expect(await refusal(closing)).toMatchObject({ reason: 'REQUEST_STUCK' });
      // nor is a third hold made
      approveChange(world, job, usd(30_000n));
      expect(await refusal(ask())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test('RH-14: a charge of the earlier hold is reported after the ask to charge: it is not sent', async () => {
      await askAndSend(made());
      const asked = followUpOf(await charge());
      await report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: OLD,
        amount: job.price,
        operationId: null,
      });
      await app.providerCalls.advance(asked);
      expect(fake.scripts.capture.callCount).toBe(0);
      expect((await status()).state).not.toBe('CAPTURED');
    });

    const chargeReported = (reference: string, amount: Money) =>
      report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amount,
        operationId: null,
      });
    const disputeReported = (reference: string, amount: Money) =>
      report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID().slice(0, 12)}`,
        dispute: { stage: 'OPENED', disputedReference: reference },
        amount,
        operationId: null,
      });
    const NEWS = [
      ['a report', chargeReported],
      ['a dispute', disputeReported],
    ] as const;

    test.each(NEWS)(
      'G-COM-005-24: %s of a charge before the new hold is asked for: it is refused, with the same card and with another',
      async (_name, tell) => {
        await tell(OLD, job.price);
        for (const card of [undefined, 'pm_other']) {
          expect(await refusal(ask(card))).toMatchObject({ precondition: 'CHARGE_REPORTED' });
        }
        expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
      },
    );

    test.each(NEWS)(
      '%s of a charge between the question and the send: no second hold, and a person has it',
      async (_name, tell) => {
        fake.scripts.replaceAuthorization.script(made());
        const asked = followUpOf(await ask());
        await tell(OLD, job.price);
        await app.providerCalls.advance(asked);
        expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
        expect(await amounts()).toHaveLength(1);
        expect(await itemsOf()).toEqual(['PROVIDER_CALL_NOT_SENT:OPEN']);
      },
    );

    /** Whether the report waited while someone else held the payment. */
    const waitsForThePayment = async (tell: () => Promise<unknown>) => {
      let told: Promise<unknown> = Promise.resolve();
      const progress = { ended: false };
      await inTx(async (tx) => {
        await tx.query('SELECT 1 FROM commerce.payments WHERE id = $1 FOR UPDATE', [id]);
        const end = () => {
          progress.ended = true;
        };
        told = tell();
        told.then(end, end);
        const waits = async () => {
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
      });
      await told;
    };

    test('a dispute waits for the payment, so no new hold passes it unseen', async () => {
      const asked = followUpOf(await ask());
      await waitsForThePayment(() => disputeReported(OLD, job.price));
      await app.providerCalls.advance(asked);
      expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
    });

    test.each([
      ['the new hold', () => NEW],
      ['the earlier hold', () => OLD],
    ])('a dispute of %s waits for the payment too: no charge passes it', async (_name, which) => {
      await askAndSend(made());
      const asked = followUpOf(await charge());
      await waitsForThePayment(() => disputeReported(which(), NEW_TOTAL));
      await app.providerCalls.advance(asked);
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test('RH-15: the job ends while both holds stand: both are freed, with no charge', async () => {
      await askAndSend(made());
      const scope = world.scopes.get(job.workOrderId);
      if (scope === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, {
        ...scope,
        workOrderState: 'CANCELLED',
        workStart: 'NOT_STARTED',
      });
      fake.scripts.releaseAuthorization.script(freed(), freed(NEW, NEW_TOTAL));
      await sweep();
      await sweep();
      expect(
        fake
          .sentInputs('releaseAuthorization')
          .map((i) => (i as { authorizationReference: string }).authorizationReference)
          .sort(),
      ).toEqual([NEW, OLD]);
      expect((await staffView()).hold_release).toBe('RELEASED');
      expect(fake.scripts.capture.callCount).toBe(0);
    });

    test('the same answer once more records nothing twice', async () => {
      const { operationId } = await askAndSend(made());
      await report({
        subject: 'AUTHORIZATION_REPLACEMENT',
        outcome: 'CONFIRMED',
        providerReference: NEW,
        amount: NEW_TOTAL,
        operationId,
      });
      expect(await amounts()).toHaveLength(2);
      expect((await staffView()).replaced_hold_releases).toHaveLength(1);
      expect(await itemsOf()).toEqual([]);
    });

    test('a further change: the second new hold replaces the first, and each earlier one is freed once', async () => {
      await askAndSend(made());
      const more = usd(30_000n);
      world.now = new Date(world.now.getTime() + 1_000);
      approveChange(world, job, more);
      await askAndSend(made('pi_third', more));
      fake.scripts.releaseAuthorization.script(freed(), freed(NEW, NEW_TOTAL));
      await sweep();
      expect(
        fake
          .sentInputs('releaseAuthorization')
          .map((i) => (i as { authorizationReference: string }).authorizationReference),
      ).toEqual([OLD, NEW]);
      expect(await itemsOf()).toEqual([]);
    });
  });

  /** G-COM-002-7: the reason of the new hold decides whether the company is asked about, never the card. */
  describe('the company is not active, and no answer is recent', () => {
    const CARDS = [
      ['the same card', undefined],
      ['another card', 'pm_other'],
    ] as const;
    const question = () =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        app.payeeStatus.askBeforeFirstHold({ actor: person(job.payerUserId), paymentId: id }),
      );
    const says = (state: 'ACTIVE' | 'RESTRICTED') => {
      fake.scripts.getPayeeStatus.script(
        succeed({ status: state, occurredAt: new Date() } as never),
      );
    };
    const asked = () => fake.scripts.getPayeeStatus.callCount;
    const entry = () => {
      fake.scripts.createPaymentEntry.script(
        succeed({
          kind: 'PROVIDER_HOSTED_FIELDS',
          entryReference: 'seti_1',
          clientToken: 'seti_1_token',
          accountReference: 'acct_1',
          expiresAt: new Date(Date.now() + 1_800_000),
        } as never),
      );
      return app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId: id });
    };
    const told = async () =>
      (
        await inTx((tx) =>
          tx.query(
            `SELECT i.kind, i.status FROM commerce.reconciliation_items i
               JOIN commerce.payee_status_items s ON s.reconciliation_item_id = i.id
              WHERE s.payee_organization_id = $1`,
            [job.payeeOrganizationId],
          ),
        )
      ).rows;
    /** Every stored answer is gone, so only a fresh one can say ACTIVE; the table itself refuses this. */
    const forget = () =>
      inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          `DELETE FROM commerce.payee_status_readings r USING commerce.payee_provider_references p
            WHERE p.id = r.payee_provider_reference_id AND p.payee_organization_id = $1`,
          [job.payeeOrganizationId],
        );
        await tx.query('SET LOCAL session_replication_role = origin');
      });
    const lapse = () => {
      world.now = new Date(Date.now() + HOLD_VALIDITY_MS + 60_000);
    };

    beforeEach(forget);

    describe.each([
      ['the earlier hold stands', () => undefined],
      ['the earlier hold ran out', lapse],
    ])('approved extra work, %s', (_when, prepare) => {
      beforeEach(() => {
        approveChange(world, job, NEW_TOTAL);
        prepare();
      });

      test.each(CARDS)(
        '%s: the new total is held; nobody is asked or told',
        async (_card, card) => {
          if (card !== undefined) expect(await entry()).toBeDefined();
          await question();
          expect((await askAndSend(made(), card)).outcome).toMatchObject({ kind: 'APPLIED' });
          expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
          expect([asked(), await told()]).toEqual([0, []]);
        },
      );
    });

    describe('the same total after the hold ran out', () => {
      beforeEach(lapse);

      test.each(CARDS)(
        '%s: refused, nothing is saved, a person is told; held once the company is active',
        async (_card, card) => {
          const before = await staffView();
          if (card !== undefined) {
            says('RESTRICTED');
            expect((await appRejection(entry())).code).toBe('COMMERCE_PAYEE_NOT_READY');
            expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
          }
          says('RESTRICTED');
          await question();
          expect((await appRejection(ask(card))).code).toBe('COMMERCE_PAYEE_NOT_READY');
          expect(await told()).toEqual([{ kind: 'PAYEE_NOT_READY', status: 'OPEN' }]);
          expect(await staffView()).toEqual(before);
          expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
          expect((await status()).hold_replacement).toMatchObject({
            reason: 'HOLD_RAN_OUT',
            standing: 'NEEDED',
          });

          says('ACTIVE');
          await question();
          expect((await askAndSend(made(NEW, job.price), card)).outcome).toMatchObject({
            kind: 'APPLIED',
          });
        },
      );

      test.each(CARDS)(
        '%s: the provider cannot be asked: refused, nothing is saved or held, a person is told once',
        async (_card, card) => {
          const before = await staffView();
          fake.scripts.getPayeeStatus.script(
            scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'getPayeeStatus'),
          );
          await question();
          expect(asked()).toBe(1);
          for (let press = 0; press < 2; press += 1) {
            expect((await appRejection(ask(card))).code).toBe('COMMERCE_PAYEE_NOT_READY');
          }
          expect(await told()).toEqual([{ kind: 'PAYEE_NOT_READY', status: 'OPEN' }]);
          expect(await staffView()).toEqual(before);
          expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
        },
      );

      test('no recent answer: a fresh question lets an active company through; the command alone does not', async () => {
        expect((await appRejection(ask())).code).toBe('COMMERCE_PAYEE_NOT_READY');
        says('ACTIVE');
        await question();
        expect(asked()).toBe(1);
        expect((await askAndSend(made(NEW, job.price))).outcome).toMatchObject({ kind: 'APPLIED' });
      });
    });

    test('a raise, the release of the replaced hold and the charge wait for nothing', async () => {
      approveChange(world, job, NEW_TOTAL);
      await askAndSend(made());
      fake.scripts.releaseAuthorization.script(freed());
      await sweep();
      fake.scripts.capture.script(made(NEW));
      expect(await app.providerCalls.advance(followUpOf(await charge()))).toMatchObject({
        kind: 'APPLIED',
      });
      expect((await staffView()).replaced_hold_releases).toMatchObject([{ resolution: 'APPLIED' }]);

      compose(true);
      job = seedJob(world);
      await held();
      await forget();
      approveChange(world, job, NEW_TOTAL);
      await question();
      fake.scripts.adjustAuthorization.script(made(OLD));
      expect(await app.providerCalls.advance(followUpOf(await ask()))).toMatchObject({
        kind: 'APPLIED',
      });
      expect([asked(), await told()]).toEqual([0, []]);
    });
  });

  describe('G-COM-005-33: the approved scope changed after the page was read', () => {
    /** The page still shows `seen`: refused as out of date, nothing asked; for what is shown now it is asked. */
    const outOfDate = async (seen: unknown, card?: string) => {
      const before = await staffView();
      expect((await appRejection(ask(card, app, seen))).code).toBe('VERSION_CONFLICT');
      expect(await staffView()).toEqual(before);
      expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
      expect((await askAndSend(made(NEW, usd(25_000n)), card)).outcome).toMatchObject({
        kind: 'APPLIED',
      });
    };

    test.each([
      ['the same card', undefined, false],
      ['another card', 'pm_other', false],
      ['another card where the account can raise a hold', 'pm_other', true],
    ])('%s', async (_what, card, raisesHolds) => {
      if (raisesHolds) {
        compose(true);
        job = seedJob(world);
        await held();
      }
      approveChange(world, job, NEW_TOTAL);
      const seen = scopeNow();
      approveChange(world, job, usd(25_000n));
      await outOfDate(seen, card);
      expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
    });

    test('a hold that ran out: agreed to at the old total, never made at the new one', async () => {
      world.now = new Date(Date.now() + HOLD_VALIDITY_MS + 60_000);
      const seen = scopeNow();
      approveChange(world, job, usd(25_000n));
      await outOfDate(seen);
    });

    test('after a raise that was declined', async () => {
      compose(true);
      job = seedJob(world);
      await held();
      approveChange(world, job, NEW_TOTAL);
      const seen = scopeNow();
      approveChange(world, job, usd(25_000n));
      fake.scripts.adjustAuthorization.script(answered('DECLINED', OLD, null));
      await app.providerCalls.advance(followUpOf(await ask()));
      await outOfDate(seen);
      expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
    });
  });

  describe('where the account can raise a hold', () => {
    beforeEach(async () => {
      compose(true);
      job = seedJob(world);
      await held();
      approveChange(world, job, NEW_TOTAL);
    });

    test('it is raised first; declined, a new hold is offered with the sentence about two holds', async () => {
      expect(await status()).toMatchObject({ hold_raise: 'NEEDED', hold_replacement: null });
      fake.scripts.adjustAuthorization.script(answered('DECLINED', OLD, null));
      await app.providerCalls.advance(followUpOf(await ask()));
      expect(await status()).toMatchObject({
        hold_raise: 'NOT_RAISED',
        hold_replacement: { reason: 'NEW_TOTAL', both_holds_may_show: true },
      });
      await askAndSend(made());
      expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
    });

    test('the provider refuses the raise itself: the same raise is not offered again, and nothing is said about the card', async () => {
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'adjustAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(await ask()));
      expect(await status()).toMatchObject({
        hold_raise: 'NOT_RAISED',
        hold_replacement: {
          reason: 'NEW_TOTAL',
          standing: 'NOT_RAISED',
          both_holds_may_show: true,
        },
      });
      expect(await notAccepted()).toBeUndefined();
      // nor by a new hold that the provider refuses, for example because the earlier card cannot be read
      next();
      fake.scripts.replaceAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'replaceAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(await ask()));
      expect((await status()).hold_replacement).toMatchObject({ standing: 'NOT_RAISED' });
      expect(await notAccepted()).toBeUndefined();
      // the same card once more is a new hold, never the refused raise
      await askAndSend(made());
      expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
    });

    const notAccepted = async () => (await status()).hold_replacement?.method_not_accepted;
    /** The requests are told apart by when they were asked. */
    const next = () => {
      world.now = new Date(world.now.getTime() + 1_000);
    };
    const declineNew = async (card?: string) => {
      next();
      fake.scripts.replaceAuthorization.script(answered('DECLINED', NEW, null));
      await app.providerCalls.advance(followUpOf(await ask(card)));
    };

    test('declined: the page is told which card, and both once both were', async () => {
      fake.scripts.adjustAuthorization.script(answered('DECLINED', OLD, null));
      await app.providerCalls.advance(followUpOf(await ask()));
      expect(await notAccepted()).toBe('EARLIER_CARD');
      await declineNew('pm_other');
      expect(await notAccepted()).toBe('BOTH_CARDS');
      await declineNew();
      expect(await notAccepted()).toBe('BOTH_CARDS');
      // the last one was refused for another reason: nothing is said about its card
      next();
      fake.scripts.replaceAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'replaceAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(await ask('pm_third')));
      expect(await notAccepted()).toBeUndefined();
    });

    test('only the entered card was declined: the earlier one was not declined for this total', async () => {
      await declineNew('pm_other');
      // the hold of the earlier card can still be raised, so no new hold is offered instead
      expect(await status()).toMatchObject({ hold_raise: 'NOT_RAISED', hold_replacement: null });
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'adjustAuthorization'),
      );
      next();
      await app.providerCalls.advance(followUpOf(await ask()));
      expect(await notAccepted()).toBeUndefined();
      await declineNew('pm_other');
      expect(await notAccepted()).toBe('ENTERED_CARD');
    });

    test('a raise that never arrived says nothing about the card: it is raised again', async () => {
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'adjustAuthorization'),
      );
      const first = followUpOf(await ask());
      await app.providerCalls.advance(first);
      // the hold still keeps the earlier amount
      await endedByTwo(first.operationId, { holdStands: true, heldAmount: job.price });
      const { hold_raise, hold_replacement } = await status();
      expect([hold_raise, hold_replacement]).toEqual(['NOT_RAISED', null]);
    });

    test('another card is always a new hold: a hold cannot move to it', async () => {
      await askAndSend(made(), 'pm_other');
      expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
    });

    test('a raise that is not decided stands in the way of a new hold, also with another card', async () => {
      fake.scripts.adjustAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'adjustAuthorization'),
      );
      await app.providerCalls.advance(followUpOf(await ask()));
      expect(await refusal(ask('pm_other'))).toMatchObject({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
    });
  });

  describe('a hold that ran out, at the same approved price', () => {
    const lapse = () => {
      world.now = new Date(Date.now() + HOLD_VALIDITY_MS + 60_000);
    };

    test('not for a changed work order of the same total either', async () => {
      approveChange(world, job, job.price);
      expect((await status()).hold_replacement).toBeNull();
      expect(await refusal(ask('pm_other'))).toMatchObject({ rule: 'HOLD_NOT_RAISED' });
    });

    test('not before its time', async () => {
      expect((await status()).hold_replacement).toBeNull();
      expect(await refusal(ask())).toMatchObject({ precondition: 'SCOPE_VERSION_ALREADY_HELD' });
      expect(await refusal(ask('pm_other'))).toMatchObject({
        precondition: 'SCOPE_VERSION_ALREADY_HELD',
      });
    });

    test('a new hold of the same total: no word about two holds, and the new one is charged', async () => {
      lapse();
      expect(await status()).toMatchObject({
        hold_raise: null,
        hold_replacement: {
          reason: 'HOLD_RAN_OUT',
          standing: 'NEEDED',
          both_holds_may_show: false,
        },
      });
      await askAndSend(made(NEW, job.price));
      expect(await amounts()).toEqual([
        Number(job.price.amountMinor),
        Number(job.price.amountMinor),
      ]);
      fake.scripts.releaseAuthorization.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: OLD,
          amount: job.price,
          occurredAt: new Date(),
          holdAlreadyEnded: true,
        } as never),
      );
      await sweep();
      expect(await itemsOf()).toEqual([]);
      fake.scripts.capture.script(made(NEW, job.price));
      expect(await app.providerCalls.advance(followUpOf(await charge()))).toMatchObject({
        kind: 'APPLIED',
      });
    });

    test('the same card fails: NOT_RAISED, and another card is taken', async () => {
      lapse();
      await askAndSend(declined());
      expect(await status()).toMatchObject({
        hold_raise: null,
        hold_replacement: { reason: 'HOLD_RAN_OUT', standing: 'NOT_RAISED' },
      });
      await askAndSend(made(NEW, job.price), 'pm_other');
      expect(await amounts()).toHaveLength(2);
    });
  });
});
