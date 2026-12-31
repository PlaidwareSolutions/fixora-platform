import { randomUUID } from 'node:crypto';

import { type Money, applyRate, basisPoints } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  callPaymentProvider,
  readPaymentWebhook,
  readUncomparedAnswer,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
  recordTestWebhookReceipt,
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
import { consumedFactRepository } from '../../infrastructure/repositories/repositories.js';
import {
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  clockWasAhead,
  keptByOldVersion,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  settleOpenCaptures,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { openUnlinkedItem } from './advance.js';
import { holdsSaidCharged, holdsToCheck } from './false-charge.js';
import { personActor } from './runtime.js';

/**
 * G-HO-013-H5-1 (ADR-0023 RH-11 to RH-15): a new hold takes the place of the one on the card, for a new total or
 * once the earlier one ran out, and the earlier one is freed. Never two charges, and never the old and the new
 * hold charged. PostgreSQL, scripted provider.
 */
const NEW_TOTAL = usd(20_000n);
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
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
  /** The provider takes a charge only once `gate` opens. */
  const pausedCaptures = (started: () => void, gate: Promise<void>) => {
    const { gateway, payouts } = fake.providers;
    return registerPaymentProviders({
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
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({ ...data, occurredAt: new Date() }),
    );
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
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
  const endedByTwo = async (
    operationId: string,
    seen: object = { nothingTaken: true },
    gone = false,
  ) => {
    await inTx((tx) => ageTestPaymentCall(tx, operationId, TOO_OLD));
    const nothing = succeed({ found: false, ...seen } as never);
    // the hold of a raise is looked at once more: for the new amount as well (G-COM-002-16)
    fake.scripts.getPaymentStatus.script(
      nothing,
      nothing,
      ...('holdStands' in seen ? [nothing] : []),
    );
    await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
      resolverUserId: STAFF,
    });
    const read = (await staffView()).intents.find((i) => i.operation_id === operationId)?.not_taken
      ?.read;
    expect(read).toMatchObject({ nothing_taken: true, hold_gone: gone });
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

    describe('G-COM-005-59: declined, and then reported as made', () => {
      const reportMade = (operationId: string, reference = NEW) =>
        report({
          subject: 'AUTHORIZATION_REPLACEMENT',
          outcome: 'CONFIRMED',
          providerReference: reference,
          amount: NEW_TOTAL,
          operationId,
        });
      const openItem = async (kind: string) => {
        const item = (await staffView()).reconciliation_items.find(
          (i) => i.kind === kind && i.status === 'OPEN',
        );
        if (item === undefined) throw new Error(`no open ${kind}`);
        return item;
      };
      const close = async (kind: string) => {
        const { id: reconciliationItemId, version } = await openItem(kind);
        return inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: id,
            reconciliationItemId,
            reason: 'looked at the provider',
            expectedVersion: version,
          }),
        );
      };
      const IN_CONFLICT = { precondition: 'EARLIER_ANSWER_IN_CONFLICT' };
      const BOTH = ['PROVIDER_ANSWER_CONFLICT:OPEN', 'PROVIDER_DECLINED:OPEN'];

      test('while the item is open: one alert of its own, no other card, no charge; two people end it, and the payment goes on', async () => {
        const { operationId } = await askAndSend(declined());
        await reportMade(operationId);
        await reportMade(operationId);
        expect((await itemsOf()).sort()).toEqual(BOTH);
        const calls = fake.scripts.replaceAuthorization.callCount;
        expect(await refusal(ask('pm_other'))).toMatchObject(IN_CONFLICT);
        await sweep();
        expect(fake.scripts.replaceAuthorization.callCount).toBe(calls);
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
        expect(await status()).toMatchObject({ hold_raise: 'CHECKING' });
        expect(await refusal(charge())).toBeDefined();
        expect(fake.scripts.capture.callCount).toBe(0);

        // the alert is about money: nobody closes it alone
        const alert = await openItem('PROVIDER_ANSWER_CONFLICT');
        const alone = inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId: id,
            reconciliationItemId: alert.id,
            reason: 'looked at it',
            expectedVersion: alert.version,
          }),
        );
        expect(await refusal(alone)).toMatchObject({ reason: 'OUTSIDE_NEEDS_TWO' });
        await close('PROVIDER_ANSWER_CONFLICT');
        await askAndSend(made(`${NEW}_2`), 'pm_other');
        expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
        await charge();
      });

      test('another card asked for and not sent yet: it is not sent', async () => {
        const { operationId } = await askAndSend(declined());
        const next = followUpOf(await ask('pm_other'));
        const calls = fake.scripts.replaceAuthorization.callCount;
        await reportMade(operationId);
        expect((await app.providerCalls.advance(next)).kind).toBe('WAITING');
        expect(fake.scripts.replaceAuthorization.callCount).toBe(calls);
        expect((await itemsOf()).sort()).toEqual(BOTH);
      });

      test('another card is held already: a person is told, and nothing is charged until two people looked', async () => {
        const { operationId } = await askAndSend(declined());
        await askAndSend(made(`${NEW}_2`), 'pm_other');
        await reportMade(operationId);
        expect(await itemsOf()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        expect(await refusal(charge())).toMatchObject(IN_CONFLICT);
        await close('PROVIDER_ANSWER_CONFLICT');
        await charge();
      });

      test('the item is closed before, or at the same moment: the alert is there all the same', async () => {
        for (const together of [false, true]) {
          const reference = `${NEW}_${String(together)}`;
          const { operationId } = await askAndSend(answered('DECLINED', reference, null));
          if (together) {
            await Promise.all([close('PROVIDER_DECLINED'), reportMade(operationId, reference)]);
          } else {
            await close('PROVIDER_DECLINED');
            await reportMade(operationId, reference);
          }
          expect(await openItem('PROVIDER_ANSWER_CONFLICT')).toBeDefined();
          expect(await refusal(ask('pm_other'))).toMatchObject(IN_CONFLICT);
          await close('PROVIDER_ANSWER_CONFLICT');
        }
      });

      test('the same decline again is no news: no alert, and another card is taken', async () => {
        const { operationId } = await askAndSend(declined());
        const { version } = await openItem('PROVIDER_DECLINED');
        await report({
          subject: 'AUTHORIZATION_REPLACEMENT',
          outcome: 'DECLINED',
          providerReference: NEW,
          amount: null,
          operationId,
        });
        expect(await itemsOf()).toEqual(['PROVIDER_DECLINED:OPEN']);
        // it joined the item, so whoever loaded the page before looks again
        expect((await openItem('PROVIDER_DECLINED')).version).toBe(version + 1);
        await askAndSend(made(`${NEW}_2`), 'pm_other');
        expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
      });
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

    test('it did arrive and is cancelled: two people end it, and the earlier hold stays as it was (G-COM-005-46)', async () => {
      const { operationId } = await askAndSend(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'replaceAuthorization'),
      );
      await endedByTwo(operationId, { holdGone: NEW }, true);
      expect(await status()).toMatchObject({ state: 'AUTHORIZED', hold_raise: 'NOT_RAISED' });
      // kept without the mark that ends a payment: an API of the version before reads that one so
      const marks = await inTx(async (tx) =>
        tx.query<{ hold_gone: boolean; nothing_taken: boolean }>(
          'SELECT hold_gone, nothing_taken FROM commerce.not_taken_reads WHERE operation_id = $1',
          [operationId],
        ),
      );
      expect(marks.rows).toEqual([{ hold_gone: false, nothing_taken: true }]);
      await askAndSend(made());
      expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
    });

    test('ended as cancelled, and reports about that hold follow: only one that says more tells a person (G-COM-005-46)', async () => {
      const { operationId } = await askAndSend(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'replaceAuthorization'),
      );
      await endedByTwo(operationId, { holdGone: NEW }, true);
      const openItems = async () =>
        (await staffView()).reconciliation_items.filter((i) => i.status === 'OPEN');
      const items = await openItems();
      const tell = (over: object) =>
        report({
          subject: 'AUTHORIZATION_REPLACEMENT',
          outcome: 'DECLINED',
          providerReference: NEW,
          amount: null,
          operationId,
          ...over,
        } as never);
      await tell({});
      await tell({ subject: 'AUTHORIZATION', outcome: 'CONFIRMED', operationId: null });
      await app.jobs.reconcileProviderFacts({ now: new Date(Date.now() + 3_600_000) });
      expect(await openItems()).toEqual(items);
      const next = await askAndSend(made(`pi_next_${randomUUID()}`));
      expect(next.operationId).not.toBe(operationId);
      await tell({ outcome: 'CONFIRMED', amount: usd(20_000n) });
      expect((await openItems()).length).toBe(items.length + 1);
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

      test.each([
        ['', false],
        [' and the clock was set back between them (G-COM-005-39)', true],
      ])(
        'one that names no request is reported after the look%s: that look is not confirmed',
        async (_what, setBack) => {
          const operationId = await lost();
          const read = await look(operationId);
          if (setBack) await inTx((tx) => clockWasAhead(tx, id));
          await stray();
          expect(
            await refusal(reconcile(operationId, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id)),
          ).toMatchObject({ reason: 'REPORT_DISAGREES' });
        },
      );

      test('cancelled by hand, and only that is reported: before the look or after it, two people end it (G-COM-005-46)', async () => {
        const gone = succeed({ found: false, holdGone: NEW } as never);
        const first = (await staffView()).intents[0]?.operation_id ?? '';
        const cancelReported = (providerReference: string) =>
          report({
            subject: 'AUTHORIZATION',
            outcome: 'CONFIRMED',
            providerReference,
            amount: null,
          });
        const lookGone = async (operationId: string) => {
          fake.scripts.getPaymentStatus.script(nothing, gone);
          await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ')), {
            resolverUserId: STAFF,
          });
          return (await staffView()).intents.find((i) => i.operation_id === operationId)?.not_taken
            ?.read;
        };
        const operationId = await lost();
        await cancelReported(NEW);
        const list = (isGone: boolean) =>
          succeed({
            complete: true,
            holds: [inList(OLD, first), { ...inList(NEW, operationId), gone: isGone }],
          } as never);
        // the list still shows it as standing
        fake.scripts.listHolds.script(list(false));
        expect(await lookGone(operationId)).toMatchObject({ nothing_taken: false });
        fake.scripts.listHolds.script(list(true));
        const read = await lookGone(operationId);
        expect(read).toMatchObject({ nothing_taken: true, hold_gone: true });
        // the same news once more
        await cancelReported(NEW);
        await reconcile(operationId, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id);
        expect(await status()).toMatchObject({ state: 'AUTHORIZED', hold_raise: 'NOT_RAISED' });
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
            closeAlert(app, tx, {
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
        closeAlert(app, tx, {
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
        closeAlert(app, tx, {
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

  /** Box 4 of FIX-COM-005 (ADR-0023 RH-14): two people settle what is said about one of two holds. */
  describe('a doubt about one of the holds ends through a command', () => {
    const OTHER_TOTAL = usd(15_000n);
    const shown = (
      status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
      reference: string,
      amount: Money | null,
    ) =>
      succeed({
        found: true,
        subject: 'CAPTURE',
        status,
        providerReference: reference,
        amount,
        occurredAt: new Date(),
      } as never);
    const gone = (reference: string) => shown('DECLINED', reference, null);
    const charged = (reference: string, amount: Money) => shown('SUCCEEDED', reference, amount);
    const stillHeld = () => succeed({ found: false, holdStands: true } as never);
    const saidCharged = (reference: string, amount: Money = job.price) =>
      report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amount,
        operationId: null,
      });
    const disputed = (reference: string, amount: Money = job.price) =>
      report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID()}`,
        dispute: { stage: 'OPENED', disputedReference: reference },
        amount,
        operationId: null,
      });
    const requestOf = async (command: string, replaces = false) => {
      const found = (await staffView()).intents.find(
        (i) => i.command === command && (i.replaces_hold === true) === replaces,
      );
      if (found === undefined) throw new Error(`no request ${command}`);
      return found.operation_id;
    };
    const oldRequest = () => requestOf('AuthorizePayment');
    const newRequest = () => requestOf('AdjustAuthorization', true);
    /** One person asks the provider about the hold that this request made. */
    const look = async (operationId: string, answer: unknown, actor = STAFF) => {
      fake.scripts.getPaymentStatus.script(answer as never);
      const before = fake.sentInputs('getPaymentStatus').length;
      await app.providerCalls.advance(followUpOf(await reconcile(operationId, 'READ', actor)), {
        resolverUserId: actor,
      });
      return fake.sentInputs('getPaymentStatus').slice(before);
    };
    const readOf = async (operationId: string) =>
      (await staffView()).intents.find((i) => i.operation_id === operationId)?.provider_read?.id;
    const confirm = async (operationId: string, actor = OTHER_STAFF) =>
      reconcile(operationId, 'CONFIRM', actor, await readOf(operationId));
    const openItems = async () => (await itemsOf()).filter((i) => i.endsWith(':OPEN'));
    const close = async () => {
      const item = (await staffView()).reconciliation_items.find((i) => i.status === 'OPEN');
      return inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          paymentId: id,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        }),
      );
    };
    const releases = () =>
      fake
        .sentInputs('releaseAuthorization')
        .map((i) => (i as { authorizationReference: string }).authorizationReference);
    const releaseSaysCharged = async () => {
      fake.scripts.releaseAuthorization.script(answered('DECLINED', OLD, null));
      await sweep();
    };
    const chargeNew = async () => {
      fake.scripts.capture.script(made(NEW));
      return app.providerCalls.advance(followUpOf(await charge()));
    };

    beforeEach(() => {
      approveChange(world, job, NEW_TOTAL);
    });

    describe('the earlier hold is said to be charged', () => {
      beforeEach(async () => {
        await askAndSend(made());
      });

      test('it is gone: a second person sets the word aside, and the new hold is charged, once', async () => {
        await releaseSaysCharged();
        expect(await staffView()).toMatchObject({ charge_in_doubt: true });
        const old = await oldRequest();
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: old,
          shown: null,
        });
        expect(await look(old, gone(OLD))).toMatchObject([{ providerReference: OLD }]);
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: old,
          shown: 'GONE',
          read_by_user_id: STAFF,
        });
        // the read alone changes nothing, and neither does the one who asked
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
        expect(await refusal(confirm(old, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(old);
        expect(await openItems()).toEqual([]);
        const after = await staffView();
        expect(after).toMatchObject({ state: 'AUTHORIZED', reported_charge: null });
        expect(after.replaced_hold_releases).toMatchObject([{ freed: true }]);
        expect(await staffView()).toMatchObject({ charge_in_doubt: false });
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
        expect(fake.sentInputs('capture')).toMatchObject([{ authorizationReference: NEW }]);
      });

      test('it is still on the card: the word is set aside, and an item says that it must be freed', async () => {
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, stillHeld());
        await confirm(old);
        expect(await openItems()).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
        expect((await staffView()).replaced_hold_releases).toMatchObject([{ freed: false }]);
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
        await close();
        expect(await openItems()).toEqual([]);
      });

      test('it was charged: the charge is recorded, the new hold is freed and never charged', async () => {
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, charged(OLD, job.price));
        expect((await staffView()).reported_charge).toMatchObject({
          shown: 'CHARGED',
          charged_amount: { amount_minor: Number(job.price.amountMinor) },
        });
        world.now = new Date(world.now.getTime() + 1_000);
        expect(await refusal(confirm(old, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(old);
        const after = await staffView();
        expect(after).toMatchObject({
          state: 'CAPTURED',
          recorded_charge: true,
          reported_charge: null,
        });
        expect(after.capture).toMatchObject({
          amount: { amount_minor: Number(job.price.amountMinor) },
        });
        expect(await openItems()).toEqual([]);
        await appRejection(charge());

        fake.scripts.releaseAuthorization.script(freed(NEW, NEW_TOTAL));
        await sweep();
        await sweep();
        expect(releases()).toEqual([OLD, NEW]);
        expect((await staffView()).replaced_hold_releases).toMatchObject([
          { freed: false },
          { amount: { amount_minor: 20_000 }, freed: true },
        ]);
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
      });

      test('while it is still to be freed, the provider answers that first', async () => {
        await saidCharged(OLD);
        const old = await oldRequest();
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: null });
        expect(await refusal(reconcile(old, 'READ'))).toMatchObject({ reason: 'OPEN' });
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        await look(old, gone(OLD));
        await confirm(old);
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
      });

      test('a report of the new hold stays when the one about the earlier hold is set aside', async () => {
        await releaseSaysCharged();
        await saidCharged(NEW, NEW_TOTAL);
        const old = await oldRequest();
        await look(old, gone(OLD));
        await confirm(old);
        expect(await openItems()).not.toEqual([]);
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
        const next = await newRequest();
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: next });
        expect(await look(next, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        await confirm(next);
        expect(await openItems()).toEqual([]);
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
      });

      /** The holds of the payment that a person can ask about now, or that something says were charged. */
      const inDoubt = (asked: typeof holdsSaidCharged = holdsToCheck) =>
        inTx(async (tx) => {
          const runtime = runtimeFor(handle.db(), world, fake.providers);
          const payment = await runtime.payments.loadPayment(tx, id);
          if (payment === undefined) throw new Error('no payment');
          return (await asked(runtime, tx, payment)).map((hold) => hold.reference);
        });
      const settledGone = async (operationId: string, reference: string) => {
        await look(operationId, gone(reference));
        await confirm(operationId);
      };
      const noCard = async () => {
        await sweep();
        return (await staffView()).state;
      };

      test('the new hold is the one that is gone: the payment ends without a charge, while the job goes on', async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        await saidCharged(NEW, NEW_TOTAL);
        await settledGone(await newRequest(), NEW);
        expect(await noCard()).toBe('AUTH_FAILED');
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
      });

      test('the new hold is gone while the earlier one is still in doubt: a person keeps an item until that is settled too', async () => {
        await releaseSaysCharged();
        await saidCharged(NEW, NEW_TOTAL);
        await settledGone(await newRequest(), NEW);
        expect(await noCard()).toBe('AUTH_FAILED');
        expect(await openItems()).not.toEqual([]);
        const old = await oldRequest();
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: old });
        await settledGone(old, OLD);
        expect(await staffView()).toMatchObject({ state: 'AUTH_FAILED', reported_charge: null });
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
      });

      test('the charge of the new hold was asked for and stopped: it is still owed after that, and is made once', async () => {
        const asked = followUpOf(await charge());
        await releaseSaysCharged();
        await app.providerCalls.advance(asked);
        expect(fake.scripts.capture.callCount).toBe(0);
        await settledGone(await oldRequest(), OLD);
        const after = await staffView();
        expect(after.state).toBe('CAPTURE_PENDING');
        expect(await openItems()).toEqual(['PROVIDER_CALL_NOT_SENT:OPEN']);
        const again = await inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(STAFF),
            paymentId: id,
            expectedVersion: after.version,
            reason: 'the report was false',
          }),
        );
        fake.scripts.capture.script(made(NEW));
        expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({
          kind: 'APPLIED',
        });
        expect(fake.sentInputs('capture')).toMatchObject([{ authorizationReference: NEW }]);
      });

      describe('the answer to the charge of the new hold is lost, that hold is seen gone, and then the earlier one is said to be charged', () => {
        let next: string;
        beforeEach(async () => {
          fake.scripts.releaseAuthorization.script(freed());
          await sweep();
          const asked = followUpOf(await charge());
          fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
          await app.providerCalls.advance(asked);
          next = asked.operationId;
          await inTx((tx) => ageTestPaymentCall(tx, next, TOO_OLD));
          await saidCharged(NEW, NEW_TOTAL);
          // an open request is first asked about by its own id, where a charge leaves nothing to find
          fake.scripts.getPaymentStatus.script(succeed({ found: false } as never));
          await look(next, gone(NEW));
          expect((await staffView()).reported_charge).toMatchObject({
            operation_id: next,
            shown: 'GONE',
          });
          expect(await inDoubt()).toEqual([]);
          await saidCharged(OLD);
          expect(await refusal(confirm(next))).toMatchObject({ reason: 'CHARGE_REPORTED' });
          expect(await inDoubt()).toEqual([OLD]);
          expect((await staffView()).reported_charge).toMatchObject({
            operation_id: await oldRequest(),
            shown: null,
          });
        });

        test('the earlier one is gone too: it is settled first, then the charge can be confirmed', async () => {
          await settledGone(await oldRequest(), OLD);
          expect((await staffView()).reported_charge).toMatchObject({
            operation_id: next,
            shown: 'GONE',
          });
          await confirm(next);
          expect(await staffView()).toMatchObject({ state: 'AUTH_FAILED', reported_charge: null });
          expect(await openItems()).toEqual([]);
          expect(fake.sentInputs('capture')).toHaveLength(1);
        });

        test('the earlier one was charged: that is recorded, and nothing more is charged', async () => {
          const old = await oldRequest();
          await look(old, charged(OLD, job.price));
          await confirm(old);
          expect(await staffView()).toMatchObject({ state: 'CAPTURED', recorded_charge: true });
          // what was said about the new hold is settled once the provider answered its release
          fake.scripts.releaseAuthorization.script(freed(NEW, NEW_TOTAL));
          await sweep();
          await sweep();
          const latest = await newRequest();
          expect((await staffView()).reported_charge).toMatchObject({ operation_id: latest });
          await settledGone(latest, NEW);
          expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
          expect(await openItems()).toEqual([]);
          expect(fake.sentInputs('capture')).toHaveLength(1);
        });
      });

      describe('the charge of the new hold stalls, a person sees that hold gone, and then the charge answers that it worked', () => {
        /** Lets the charge answer; resolves once that is saved, and compared when `compared`. */
        let answers: (named?: string) => Promise<unknown>;
        let next: string;
        /** `word`: what is said to be charged before the look. `null`: nothing. */
        const stall = async (word: 'earlier' | 'new' | null, compared = true) => {
          fake.scripts.releaseAuthorization.script(freed());
          await sweep();
          const asked = followUpOf(await charge());
          next = asked.operationId;
          const sending = deferred();
          const gate = deferred();
          const paused = pausedCaptures(sending.resolve, gate.promise);
          const sent = compared
            ? composeFor(handle.db(), world, paused).providerCalls.advance(asked)
            : callPaymentProvider(
                handle.db(),
                paused,
                {
                  operation: 'capture',
                  input: {
                    operationId: next,
                    authorizationReference: NEW,
                    amount: NEW_TOTAL,
                    platformFee: applyRate(NEW_TOTAL, basisPoints(TEST_FEE_BPS), 'down'),
                  },
                },
                { correlationId: 'test', cancellation: NEVER_CANCELLED },
              );
          await sending.promise;
          await inTx((tx) => lapseTestPaymentCall(tx, next));
          if (word === 'earlier') await saidCharged(OLD);
          if (word === 'new') await saidCharged(NEW, NEW_TOTAL);
          // an open request is first asked about by its own id, where a charge leaves nothing to find
          fake.scripts.getPaymentStatus.script(succeed({ found: false } as never));
          await look(next, gone(NEW));
          if (word === 'earlier') await settledGone(await oldRequest(), OLD);
          answers = async (named = NEW) => {
            fake.scripts.capture.script(made(named));
            gate.resolve();
            return sent;
          };
        };
        const newCard = () =>
          inTx((tx) =>
            app.commands.createPayment(tx, {
              actor: person(job.payerUserId),
              workOrderId: job.workOrderId,
            }),
          );
        const words = [['earlier'], ['new'], [null]] as const;

        test.each([['earlier'], ['new']] as const)(
          'after the look (said to be charged: %s): a person is told, "gone" is refused, and the charge is recorded',
          async (word) => {
            await stall(word);
            await answers();
            expect(await openItems()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
            expect(await refusal(confirm(next))).toMatchObject({ reason: 'REPORT_DISAGREES' });
            expect((await staffView()).state).toBe('CAPTURE_PENDING');
            await look(next, charged(NEW, NEW_TOTAL));
            await confirm(next);
            expect(await staffView()).toMatchObject({
              state: 'CAPTURED',
              capture: { amount: { amount_minor: 20_000 } },
              reported_charge: null,
            });
            expect(fake.sentInputs('capture')).toHaveLength(1);
          },
        );

        test('after the look, and nothing was said: the request is still open, so the answer is recorded at once', async () => {
          await stall(null);
          await answers();
          expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
        });

        test.each(words)(
          'the answer is saved and nothing compared it yet (said to be charged: %s): "gone" is refused',
          async (word) => {
            await stall(word, false);
            await answers();
            expect(await refusal(confirm(next))).toHaveProperty('reason');
            expect((await staffView()).state).toBe('CAPTURE_PENDING');
          },
        );

        test.each(words)(
          'after "gone" was confirmed (said to be charged: %s): a person is told, and no new card is taken',
          async (word) => {
            await stall(word);
            await confirm(next);
            expect(await staffView()).toMatchObject({ state: 'AUTH_FAILED' });
            await answers();
            expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
            expect(await refusal(newCard())).toMatchObject({
              precondition: 'EARLIER_REQUEST_UNDECIDED',
            });
            expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
          },
        );

        test('after "gone" was confirmed, and nothing compared the answer yet: no new card is taken', async () => {
          await stall('new', false);
          await confirm(next);
          await answers();
          expect(await refusal(newCard())).toMatchObject({
            precondition: 'EARLIER_REQUEST_UNDECIDED',
          });
        });

        /** The charge answered before anybody looked, and nothing compared that yet. */
        const answeredBeforeTheLook = async (named: string) => {
          await stall(null, false);
          await answers(named);
          // an open request that was answered goes the ordinary way, so it is closed as at a look before that answer
          await inTx((tx) =>
            tx.query(
              `UPDATE commerce.provider_call_intents SET resolution = 'RECONCILIATION', resolved_at = greatest(now(), asked_at)
               WHERE operation_id = $1`,
              [next],
            ),
          );
          await look(next, gone(NEW));
        };
        const nobodyIsToldAgain = async () => {
          expect(await staffView()).toMatchObject({ state: 'AUTH_FAILED', reported_charge: null });
          expect(await openItems()).toEqual([]);
          await app.jobs.reconcilePayments({ now: new Date(Date.now() + 3_600_000) });
          expect(await openItems()).toEqual([]);
          expect(await inTx((tx) => readUncomparedAnswer(tx, next))).toBeUndefined();
          expect(await newCard()).toBeDefined();
        };

        test('the answer was saved before the look, and is compared after two people settled it: nobody is told again', async () => {
          await answeredBeforeTheLook(NEW);
          await confirm(next);
          await nobodyIsToldAgain();
        });

        test('the same, but the answer names the earlier hold: the look said nothing about that one, so it is looked at too', async () => {
          await answeredBeforeTheLook(OLD);
          await appRejection(confirm(next));
          expect((await staffView()).state).toBe('CAPTURE_PENDING');
          expect(await inDoubt(holdsSaidCharged)).toEqual([OLD]);
          await settledGone(await oldRequest(), OLD);
          await look(next, gone(NEW));
          await confirm(next);
          await nobodyIsToldAgain();
          expect(fake.scripts.capture.callCount).toBe(1);
        });

        test('the same, and it is compared before anybody looked at the earlier hold: a person is told', async () => {
          await answeredBeforeTheLook(OLD);
          await app.jobs.reconcilePayments({ now: new Date(Date.now() + 3_600_000) });
          expect(await openItems()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
          await appRejection(confirm(next));
          expect(await inDoubt(holdsSaidCharged)).toContain(OLD);
        });

        test('the answer comes after two people settled that hold, and names the earlier one: no new card until that is settled too', async () => {
          await stall('new');
          await confirm(next);
          expect((await staffView()).state).toBe('AUTH_FAILED');
          await answers(OLD);
          expect(await openItems()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
          expect(await inDoubt()).toContain(OLD);
          const refused = { precondition: 'EARLIER_REQUEST_UNDECIDED' };
          for (const reference of (await inDoubt()).map(String)) {
            expect(await refusal(newCard())).toMatchObject(refused);
            await settledGone(
              reference === OLD ? await oldRequest() : await newRequest(),
              reference,
            );
          }
          expect(await staffView()).toMatchObject({ reported_charge: null });
          expect(await openItems()).toEqual([]);
          expect(await newCard()).toBeDefined();
        });

        test('the answer names the earlier hold, and the new one turns out to be charged as asked: that is recorded, and a person keeps an item about the earlier one', async () => {
          await stall('new');
          await answers(OLD);
          expect(await inDoubt(holdsSaidCharged)).toEqual(expect.arrayContaining([OLD, NEW]));
          await look(next, charged(NEW, NEW_TOTAL));
          await confirm(next);
          expect((await staffView()).state).toBe('CAPTURED');
          expect(await inDoubt(holdsSaidCharged)).toEqual([OLD]);
          expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
          expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
          await settledGone(await oldRequest(), OLD);
          expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
          expect(await openItems()).toEqual([]);
          expect(fake.scripts.capture.callCount).toBe(1);
        });

        test('the earlier hold was recorded as charged by then: a person is told of the second charge', async () => {
          await stall('new');
          await saidCharged(OLD);
          const old = await oldRequest();
          await look(old, charged(OLD, job.price));
          await confirm(old);
          expect((await staffView()).state).toBe('CAPTURED');
          await answers();
          expect(await openItems()).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
          expect(await inDoubt(holdsSaidCharged)).toEqual([NEW]);
        });
      });

      test('the number of the charge had carried a charge of the earlier hold: only that hold is in doubt, until two people settle it', async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        const asked = followUpOf(await charge());
        fake.scripts.capture.script(answered('SUCCEEDED', OLD, usd(100n)));
        await callPaymentProvider(
          handle.db(),
          fake.providers,
          {
            operation: 'capture',
            input: {
              operationId: asked.operationId,
              authorizationReference: OLD,
              amount: usd(100n),
              platformFee: usd(0n),
            },
          },
          { correlationId: 'test', cancellation: NEVER_CANCELLED },
        );
        expect(await app.providerCalls.advance(asked)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_MISMATCH',
        });
        const old = await oldRequest();
        expect(await inDoubt()).toEqual([OLD]);
        expect(await inDoubt(holdsSaidCharged)).toEqual([OLD]);
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: old,
          shown: null,
        });
        expect(await look(old, gone(OLD))).toMatchObject([{ providerReference: OLD }]);
        expect(await inDoubt()).toEqual([OLD]);
        await confirm(old);
        expect(await inDoubt(holdsSaidCharged)).toEqual([]);
        expect((await staffView()).reported_charge).toBeNull();
        expect(fake.sentInputs('capture')).toHaveLength(1);
      });

      test('a newer report of the same hold is not set aside, and a dispute never is', async () => {
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, gone(OLD));
        await saidCharged(OLD);
        expect(await refusal(confirm(old))).toMatchObject({ reason: 'REPORT_DISAGREES' });
        await report({
          subject: 'DISPUTE',
          outcome: 'CONFIRMED',
          providerReference: `dp_${randomUUID()}`,
          dispute: { stage: 'OPENED', disputedReference: OLD },
          amount: job.price,
          operationId: null,
        } as never);
        await look(old, gone(OLD));
        // the page asks again instead of offering what is always refused
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: old,
          shown: null,
        });
        expect(await refusal(confirm(old))).toMatchObject({ reason: 'CHARGE_REPORTED' });
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      });

      test('G-COM-005-39: a report that comes after the clock was set back is not older than the read', async () => {
        const setBack = () => inTx((tx) => clockWasAhead(tx, id));
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, gone(OLD));
        await setBack();
        await saidCharged(OLD);
        expect(await refusal(confirm(old))).toMatchObject({ reason: 'REPORT_DISAGREES' });
        // a look made after that report sets it aside, although the first one has the later time
        await look(old, gone(OLD));
        await confirm(old);
        expect(await staffView()).toMatchObject({ charge_in_doubt: false });
        // and what is said after two people set it aside counts again
        await setBack();
        await saidCharged(OLD);
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      });

      test('a dispute of the new hold does not stop two people from settling the earlier one', async () => {
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, gone(OLD));
        await disputed(NEW, NEW_TOTAL);
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: old,
          shown: 'GONE',
        });
        await confirm(old);
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      });

      test('the new hold was charged by then: a false word about the earlier one still ends', async () => {
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
        await releaseSaysCharged();
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        const old = await oldRequest();
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: old });
        await look(old, gone(OLD));
        await confirm(old);
        expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
        expect(await openItems()).toEqual([]);
      });

      test('an item about the charge of a job that ended says nothing of the earlier hold: that one gets an item of its own, and settling it leaves the other open (G-COM-002-27)', async () => {
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
        await releaseSaysCharged();
        world.assignmentEnds.set(job.serviceRequestId, 'STAFF_TAKEOVER');
        await app.jobs.releaseHolds({ now: world.now });
        expect(await openItems()).toContain('CHARGED_JOB_ENDED:OPEN');
        // the items about the hold were closed before this rule, so in the table: staff can no longer close the last one
        await inTx((tx) =>
          tx.query(
            `UPDATE commerce.reconciliation_items
                SET status = 'RESOLVED', resolved_by_user_id = $1, resolved_at = detected_at
              WHERE status = 'OPEN' AND kind <> 'CHARGED_JOB_ENDED'`,
            [randomUUID()],
          ),
        );
        const old = await oldRequest();
        await look(old, gone(OLD));
        const both = ['CHARGED_JOB_ENDED:OPEN', 'CONFIRMATION_REQUIRED:OPEN'];
        expect((await openItems()).sort()).toEqual(both);
        await confirm(old);
        expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
        expect(await openItems()).toEqual(['CHARGED_JOB_ENDED:OPEN']);
      });

      const CONFLICT = 'PROVIDER_ANSWER_CONFLICT:OPEN';
      const THIRD_STAFF = randomUUID();
      /** Every open item closed by hand; for each one why that was refused, if it was. */
      const closeEach = async () => {
        const reasons: unknown[] = [];
        for (const item of (await staffView()).reconciliation_items) {
          if (item.status !== 'OPEN') continue;
          const act = inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(OTHER_STAFF),
              paymentId: id,
              reconciliationItemId: item.id,
              reason: 'looked at it',
              expectedVersion: item.version,
            }),
          );
          reasons.push(
            await act.then(
              () => 'closed',
              async () => (await refusal(act))?.reason,
            ),
          );
        }
        return reasons.sort();
      };
      /** The new hold is charged, and a refund made at the provider by hand is recorded. Nothing is open. */
      const recordedByHand = async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
        const byHand = `re_${randomUUID().slice(0, 12)}`;
        const amount = usd(2_000n);
        const reportRefund = (outcome: 'CONFIRMED' | 'DECLINED') =>
          report({
            subject: 'REFUND',
            outcome,
            providerReference: byHand,
            amount,
            operationId: null,
          });
        await reportRefund('CONFIRMED');
        const asked = (await staffView()).refund_list_operation_id;
        if (asked === undefined) throw new Error('the list cannot be asked for');
        const listOnce = async (actor: string, status: 'SUCCEEDED' | 'DECLINED') => {
          fake.scripts.listRefunds.script(
            succeed({
              complete: true,
              refunds: [{ providerReference: byHand, status, amount }],
            } as never),
          );
          await app.providerCalls.advance(followUpOf(await reconcile(asked, 'READ', actor)), {
            resolverUserId: actor,
          });
        };
        await listOnce(STAFF, 'SUCCEEDED');
        const [found] = (await staffView()).found_refunds ?? [];
        const { version } = await staffView();
        await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(OTHER_STAFF),
            paymentId: id,
            operationId: asked,
            action: 'RECORD_FOUND_REFUND',
            reason: 'made by hand at the provider',
            expectedVersion: version,
            providerReadId: found?.id,
          }),
        );
        await listOnce(OTHER_STAFF, 'SUCCEEDED');
        await close();
        expect(await openItems()).toEqual([]);
        return { reportRefund, listOnce, asked };
      };

      test('an item about pay that waits for a rule says nothing of the earlier hold either: that one gets an item of its own (FIX-COM-005 box 4)', async () => {
        // the charges of earlier tests have no payout yet: the run below sees only this one
        await inTx(settleOpenCaptures);
        await recordedByHand();
        // the work is done and its payout waits, so the refund leaves the company's pay to a rule that is missing
        await inTx((tx) =>
          consumedFactRepository.recordServiceFact(tx, {
            kind: 'WORK_COMPLETED',
            subjectId: randomUUID(),
            workOrderId: job.workOrderId,
            eventId: randomUUID(),
            occurredAt: new Date(world.now.getTime() - 3_600_000),
          }),
        );
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'CAPTURE',
            status: 'SUCCEEDED',
            providerReference: NEW,
            amount: NEW_TOTAL,
            occurredAt: new Date(),
            processingFee: usd(300n),
          }),
        );
        await app.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) });
        await app.jobs.tellOfUndecidedPay();
        const pay = 'PAY_WAITS_REFUND_PAID:OPEN';
        expect(await openItems()).toEqual([pay]);
        await saidCharged(OLD);
        // the item about the hold is closed in the table: staff can no longer close the last one
        await inTx((tx) =>
          tx.query(
            `UPDATE commerce.reconciliation_items
                SET status = 'RESOLVED', resolved_by_user_id = $1, resolved_at = detected_at
              WHERE status = 'OPEN' AND kind NOT LIKE 'PAY_WAITS_%'`,
            [randomUUID()],
          ),
        );
        const old = await oldRequest();
        await look(old, gone(OLD));
        expect((await openItems()).sort()).toEqual(['CONFIRMATION_REQUIRED:OPEN', pay]);
        await confirm(old);
        expect(await staffView()).toMatchObject({ reported_charge: null });
        expect(await openItems()).toEqual([pay]);
      });

      test.each(['the refund first', 'the word about the hold first'] as const)(
        'a refund whose record was taken back is called paid, and the hold is in doubt too, %s: one alert stays when the other question ends (G-COM-005-42)',
        async (order) => {
          const { reportRefund, listOnce, asked } = await recordedByHand();
          await reportRefund('DECLINED');
          await listOnce(STAFF, 'DECLINED');
          const [failed] = (await staffView()).failed_found_refunds ?? [];
          const { version } = await staffView();
          await inTx((tx) =>
            app.commands.reconcilePayment(tx, {
              actor: person(THIRD_STAFF),
              paymentId: id,
              operationId: asked,
              action: 'TAKE_BACK_FOUND_REFUND',
              reason: 'it failed at the provider',
              expectedVersion: version,
              providerReadId: failed?.id,
            }),
          );
          await listOnce(STAFF, 'DECLINED');
          await closeEach();
          expect(await openItems()).toEqual([]);

          if (order === 'the refund first') {
            await reportRefund('CONFIRMED');
            await saidCharged(OLD);
          } else {
            await saidCharged(OLD);
            await reportRefund('CONFIRMED');
          }
          expect(await openItems()).toEqual([CONFLICT, CONFLICT]);
          await closeEach();
          const old = await oldRequest();
          await look(old, gone(OLD));
          await confirm(old);
          expect(await staffView()).toMatchObject({ reported_charge: null });
          expect(await openItems()).toEqual([CONFLICT]);
          expect(await closeEach()).toEqual(['CONFIRMATION_WAITING']);
          // once the list shows it as failed again, nothing is left to say
          await listOnce(STAFF, 'DECLINED');
          expect(await closeEach()).toEqual(['closed']);
          expect(await openItems()).toEqual([]);
        },
      );

      test.each(['the refund fails first', 'the word about the hold comes first'] as const)(
        'a refund that Fixora never asked for was recorded, and both are in doubt, %s: its alert stays through every end of the other',
        async (order) => {
          const { reportRefund, listOnce } = await recordedByHand();
          if (order === 'the refund fails first') {
            await reportRefund('DECLINED');
            await saidCharged(OLD);
          } else {
            await saidCharged(OLD);
            await reportRefund('DECLINED');
          }
          expect(await openItems()).toEqual([CONFLICT, CONFLICT]);
          // neither alert speaks for the other, so nobody closes either while its question is open
          expect(await closeEach()).toEqual(['CONFIRMATION_WAITING', 'REQUEST_STUCK']);
          const old = await oldRequest();
          await look(old, gone(OLD));
          await confirm(old);
          expect(await staffView()).toMatchObject({ reported_charge: null });
          expect(await openItems()).toEqual([CONFLICT]);
          expect(await closeEach()).toEqual(['CONFIRMATION_WAITING']);
          // once the list shows it as paid again, nothing is left to say
          await listOnce(STAFF, 'SUCCEEDED');
          await close();
          expect(await openItems()).toEqual([]);
        },
      );

      test('the declined charge of the new hold was made after all, with a fee that no try asked for: an item of its own says so, two people record it, and the earlier hold keeps its item', async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        const asked = followUpOf(await charge());
        fake.scripts.capture.script(declined());
        await app.providerCalls.advance(asked);
        await saidCharged(OLD);
        const before = await openItems();
        expect(before.sort()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN', 'PROVIDER_DECLINED:OPEN']);
        const made = {
          found: true,
          subject: 'CAPTURE',
          status: 'SUCCEEDED',
          providerReference: NEW,
          amount: NEW_TOTAL,
          platformFee: usd(1n),
          occurredAt: new Date(),
        };
        await look(asked.operationId, succeed(made as never));
        expect(await openItems()).toContain('CONFIRMATION_REQUIRED:OPEN');
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: asked.operationId,
          shown: 'CHARGED',
        });
        expect(await refusal(confirm(asked.operationId, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(asked.operationId);
        expect(await staffView()).toMatchObject({
          state: 'CAPTURED',
          recorded_charge: true,
          reported_charge: { operation_id: await oldRequest() },
        });
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(fake.sentInputs('capture')).toHaveLength(1);
        expect(releases()).toEqual([OLD]);
      });

      describe('Fixora could not free the earlier hold, and two people settle the new one', () => {
        const NOT_FREED = 'PROVIDER_NOT_APPLIED:OPEN';
        const refusedRelease = async () => {
          fake.scripts.releaseAuthorization.script(
            scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
          );
          await sweep();
        };
        const setAsideStillHeld = async () => {
          await releaseSaysCharged();
          const old = await oldRequest();
          await look(old, stillHeld());
          await confirm(old);
        };

        test.each([
          ['the provider refused to free it', refusedRelease],
          ['two people found it still on the card', setAsideStillHeld],
        ] as const)(
          '%s, and the declined charge of the new one was made after all with a fee that fits no try: the item about the earlier hold stays',
          async (_name, notFreed) => {
            await notFreed();
            expect(await openItems()).toEqual([NOT_FREED]);
            const asked = followUpOf(await charge());
            fake.scripts.capture.script(declined());
            await app.providerCalls.advance(asked);
            const made = {
              found: true,
              subject: 'CAPTURE',
              status: 'SUCCEEDED',
              providerReference: NEW,
              amount: NEW_TOTAL,
              platformFee: usd(1n),
              occurredAt: new Date(),
            };
            await look(asked.operationId, succeed(made as never));
            const asks = releases();
            await confirm(asked.operationId);
            expect((await staffView()).state).toBe('CAPTURED');
            // nothing else would show that the earlier hold is still on the card
            expect(await openItems()).toEqual([NOT_FREED]);
            expect((await staffView()).replaced_hold_releases).toMatchObject([{ freed: false }]);
            expect(releases()).toEqual(asks);
          },
        );

        test.each([
          ['the items about the new one', [NOT_FREED]],
          ['every item', []],
        ] as const)(
          'staff closed %s before the new one is settled: the confirmation gets one of its own, and no other is closed or opened',
          async (_name, left) => {
            await refusedRelease();
            const [notFreed] = (await staffView()).reconciliation_items;
            await saidCharged(NEW, NEW_TOTAL);
            await look(await newRequest(), gone(NEW));
            for (const item of (await staffView()).reconciliation_items) {
              if (item.status !== 'OPEN' || (left.length > 0 && item.id === notFreed?.id)) continue;
              await inTx((tx) =>
                closeAlert(app, tx, {
                  actor: person(STAFF),
                  paymentId: id,
                  reconciliationItemId: item.id,
                  reason: 'looked at it',
                  expectedVersion: item.version,
                }),
              );
            }
            expect(await openItems()).toEqual(left);
            await confirm(await newRequest());
            expect((await staffView()).state).toBe('AUTH_FAILED');
            expect(await openItems()).toEqual(left);
          },
        );

        test('the new one is gone and the payment ends: the item about the earlier hold stays', async () => {
          await refusedRelease();
          await saidCharged(NEW, NEW_TOTAL);
          await settledGone(await newRequest(), NEW);
          expect((await staffView()).state).toBe('AUTH_FAILED');
          expect(await openItems()).toEqual([NOT_FREED]);
        });
      });

      test('both were charged: nothing more is recorded, and the item stays', async () => {
        await chargeNew();
        await releaseSaysCharged();
        const old = await oldRequest();
        await look(old, charged(OLD, job.price));
        expect((await staffView()).reported_charge).toMatchObject({
          shown: 'CHARGED',
          read_by_user_id: null,
        });
        expect(await refusal(confirm(old))).toMatchObject({
          precondition: 'CAPTURE_ALREADY_RECORDED',
        });
        expect((await staffView()).capture).toMatchObject({ amount: { amount_minor: 20_000 } });
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
      });

      test('the earlier hold was freed, the new one charged, and a late word tells of a charge of the earlier one', async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        await chargeNew();
        expect(await openItems()).toEqual([]);
        await saidCharged(OLD);
        // a person is told at once, and the word once more opens nothing further
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        await saidCharged(OLD);
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        const old = await oldRequest();
        await look(old, charged(OLD, job.price));
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        expect(await refusal(confirm(old))).toMatchObject({
          precondition: 'CAPTURE_ALREADY_RECORDED',
        });
        expect((await staffView()).capture).toMatchObject({ amount: { amount_minor: 20_000 } });
        // a later look that shows no charge ends it, with a second person
        await look(old, gone(OLD));
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        await confirm(old);
        expect(await openItems()).toEqual([]);
        expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
      });

      test('a second charge that a look shows gets an item of its own when none is open any more', async () => {
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        await chargeNew();
        await saidCharged(OLD);
        // as a payment whose item was closed before this rule was in force
        await inTx((tx) =>
          tx.query(
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_by_user_id = $2,
               resolved_at = detected_at WHERE payment_id = $1 AND status = 'OPEN'`,
            [id, STAFF],
          ),
        );
        expect(await openItems()).toEqual([]);
        const old = await oldRequest();
        await look(old, charged(OLD, job.price));
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        await look(old, charged(OLD, job.price));
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
      });

      test('a dispute of the earlier hold gets an item at once, and the new one is not charged', async () => {
        await disputed(OLD);
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
      });

      test('the new hold was charged: a dispute of the earlier one gets an item, one of the charged one does not', async () => {
        await chargeNew();
        await disputed(NEW);
        const before = await openItems();
        expect(before).not.toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        await disputed(OLD);
        expect([...(await openItems())].sort()).toEqual(
          [...before, 'PROVIDER_ANSWER_CONFLICT:OPEN'].sort(),
        );
      });

      test('a word about the hold that was charged opens nothing', async () => {
        await chargeNew();
        await saidCharged(NEW, NEW_TOTAL);
        expect(await openItems()).toEqual([]);
      });
    });

    describe('the new hold was made for another amount', () => {
      beforeEach(async () => {
        await askAndSend(made(NEW, OTHER_TOTAL));
      });

      test('it is gone: one person confirms it, the earlier hold stands, and the homeowner asks again', async () => {
        expect(await amounts()).toEqual([Number(job.price.amountMinor)]);
        expect(await status()).toMatchObject({ hold_replacement: { standing: 'CHECKING' } });
        expect(await refusal(charge())).toMatchObject({
          precondition: 'EARLIER_REQUEST_UNDECIDED',
        });
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        const made1 = await newRequest();
        // still on the card: nothing can be confirmed
        expect(await look(made1, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        expect(await refusal(confirm(made1))).toMatchObject({ reason: 'NOTHING_TO_CONFIRM' });
        await look(made1, gone(NEW));
        await confirm(made1, STAFF);
        expect(await openItems()).toEqual([]);
        expect(await status()).toMatchObject({
          state: 'AUTHORIZED',
          hold_replacement: { standing: 'NOT_RAISED' },
        });
        NEW = `pi_again_${randomUUID()}`;
        await askAndSend(made());
        expect(await amounts()).toEqual([Number(job.price.amountMinor), 20_000]);
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
      });

      test('a dispute of it that comes after it was confirmed as gone gets an item, and no charge is sent', async () => {
        const request = await newRequest();
        await look(request, gone(NEW));
        await confirm(request, STAFF);
        expect(await openItems()).toEqual([]);
        await disputed(NEW, OTHER_TOTAL);
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: request });
        await appRejection(charge());
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
      });

      test('a hold that names no request of Fixora is somebody else’s: it does not stop the one person', async () => {
        await report({
          subject: 'AUTHORIZATION',
          outcome: 'CONFIRMED',
          providerReference: `pi_stray_${randomUUID()}`,
          amount: job.price,
          operationId: null,
        });
        const request = await newRequest();
        await look(request, gone(NEW));
        await confirm(request, STAFF);
        expect(await openItems()).toEqual([]);
      });

      test('it is said to be charged and is gone: two people settle it', async () => {
        await saidCharged(NEW, OTHER_TOTAL);
        const request = await newRequest();
        await look(request, gone(NEW));
        expect(await refusal(confirm(request, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(request);
        expect(await staffView()).toMatchObject({ state: 'AUTHORIZED', charge_in_doubt: false });
        expect(await status()).toMatchObject({ hold_replacement: { standing: 'NOT_RAISED' } });
      });

      test('it is gone while the earlier hold is said to be charged: a person keeps an item until that is settled too', async () => {
        await saidCharged(OLD);
        const request = await newRequest();
        await look(request, gone(NEW));
        await confirm(request, STAFF);
        expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
        expect(await refusal(charge())).toMatchObject({ precondition: 'CHARGE_REPORTED' });
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        const old = await oldRequest();
        expect((await staffView()).reported_charge).toMatchObject({ operation_id: old });
        await look(old, stillHeld());
        expect(await refusal(confirm(old, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(old);
        expect(await openItems()).toEqual([]);
        expect(await staffView()).toMatchObject({ state: 'AUTHORIZED', charge_in_doubt: false });
        NEW = `pi_again_${randomUUID()}`;
        await askAndSend(made());
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
      });

      test('it was charged: two people record it, and the earlier hold is freed, never charged', async () => {
        const request = await newRequest();
        await look(request, charged(NEW, OTHER_TOTAL));
        expect(await refusal(confirm(request, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(request);
        const after = await staffView();
        expect(after).toMatchObject({ state: 'CAPTURED', recorded_charge: true });
        expect(after.capture).toMatchObject({ amount: { amount_minor: 15_000 } });
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        expect(releases()).toEqual([OLD]);
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
      });

      test('a colleague asked before and the answer comes late and unclear: a person looks again and settles it', async () => {
        const request = await newRequest();
        const early = followUpOf(await reconcile(request, 'READ', OTHER_STAFF));
        await look(request, gone(NEW));
        await confirm(request, STAFF);
        fake.scripts.getPaymentStatus.script(succeed({ found: false } as never));
        await app.providerCalls.advance(early, { resolverUserId: OTHER_STAFF });
        expect(await openItems()).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
        // the unclear answer is the newest one, so the hold is looked at once more
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        await look(request, gone(NEW));
        await confirm(request, STAFF);
        expect(await openItems()).toEqual([]);
        expect(await status()).toMatchObject({ hold_replacement: { standing: 'NOT_RAISED' } });
      });
    });

    describe('one request made two new holds (ADR-0023 RH-16)', () => {
      let TWIN: string;
      let request: string;
      const twinReported = (subject: 'AUTHORIZATION_REPLACEMENT' | 'CAPTURE') =>
        report({
          subject,
          outcome: 'CONFIRMED',
          providerReference: TWIN,
          amount: OTHER_TOTAL,
          operationId: subject === 'CAPTURE' ? null : request,
        });
      const settle = async (answer: unknown) => {
        const asked = await look(request, answer);
        await confirm(request);
        return asked;
      };

      beforeEach(async () => {
        TWIN = `pi_twin_${randomUUID()}`;
        await askAndSend(made(NEW, OTHER_TOTAL));
        request = await newRequest();
        await twinReported('AUTHORIZATION_REPLACEMENT');
      });

      test('both are gone: each is asked about by itself, two people settle each, and the homeowner asks again', async () => {
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: request,
          shown: null,
          holds_to_settle: 2,
        });
        expect(await look(request, gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        expect((await staffView()).reported_charge).toMatchObject({
          shown: 'GONE',
          read_by_user_id: STAFF,
          holds_to_settle: 2,
        });
        expect(await refusal(confirm(request, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        expect((await appRejection(confirm(request, job.payerUserId))).code).toBe(
          'COMMERCE_ACTOR_NOT_PERMITTED',
        );
        await confirm(request);
        // one that is gone says nothing about the other: nothing is charged, held or closed yet
        expect((await staffView()).reported_charge).toMatchObject({
          operation_id: request,
          shown: null,
          holds_to_settle: 1,
        });
        expect(await openItems()).not.toEqual([]);
        expect(await refusal(charge())).toMatchObject({
          precondition: expect.stringMatching(/^EARLIER_/) as unknown,
        });
        expect(await refusal(ask())).toMatchObject({
          precondition: expect.stringMatching(/^EARLIER_/) as unknown,
        });
        while ((await openItems()).length > 1) await close();
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });

        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await openItems()).toEqual([]);
        expect(await staffView()).toMatchObject({ state: 'AUTHORIZED', reported_charge: null });
        expect(await status()).toMatchObject({ hold_replacement: { standing: 'NOT_RAISED' } });
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
        NEW = `pi_again_${randomUUID()}`;
        await askAndSend(made());
        expect(await chargeNew()).toMatchObject({ kind: 'APPLIED' });
      });

      test('gone first, then charged: the charge is recorded, and only then the earlier hold is freed', async () => {
        await settle(gone(NEW));
        await sweep();
        expect(releases()).toEqual([]);
        await look(request, charged(TWIN, OTHER_TOTAL));
        // a person sees what was charged beside what was approved
        const page = await staffView();
        expect(page.reported_charge).toMatchObject({
          shown: 'CHARGED',
          charged_amount: { amount_minor: 15_000 },
        });
        expect(page.intents.find((i) => i.operation_id === request)?.amount).toMatchObject({
          amount_minor: 20_000,
        });
        await sweep();
        expect(releases()).toEqual([]);
        expect(await refusal(confirm(request, STAFF))).toMatchObject({
          reason: 'SECOND_PERSON_NEEDED',
        });
        await confirm(request);
        expect(await staffView()).toMatchObject({
          state: 'CAPTURED',
          recorded_charge: true,
          capture: { amount: { amount_minor: 15_000 } },
          reported_charge: null,
        });
        expect(releases()).toEqual([]);
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        expect(releases()).toEqual([OLD]);
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
        // the provider's own word about the recorded charge says nothing about the hold that is gone
        await twinReported('CAPTURE');
        expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
      });

      test('charged first, then gone: the item stays until the other one is settled', async () => {
        await settle(charged(NEW, OTHER_TOTAL));
        expect(await staffView()).toMatchObject({
          state: 'CAPTURED',
          reported_charge: { operation_id: request, shown: null, holds_to_settle: 1 },
        });
        expect(await openItems()).toHaveLength(1);
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        fake.scripts.releaseAuthorization.script(freed());
        await sweep();
        expect(releases()).toEqual([OLD]);
        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await staffView()).toMatchObject({ state: 'CAPTURED', reported_charge: null });
        expect(await openItems()).toEqual([]);
        expect(fake.scripts.capture.callCount).toBe(0);
      });

      test('both were charged: one charge is recorded, and a person keeps the item about the other', async () => {
        await settle(charged(NEW, OTHER_TOTAL));
        await look(request, charged(TWIN, OTHER_TOTAL));
        expect(await staffView()).toMatchObject({
          reported_charge: { shown: 'CHARGED', read_by_user_id: null, holds_to_settle: 1 },
        });
        await appRejection(confirm(request));
        expect(await openItems()).not.toEqual([]);
        while ((await openItems()).length > 1) await close();
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
        expect(await staffView()).toMatchObject({
          state: 'CAPTURED',
          capture: { amount: { amount_minor: 15_000 } },
        });
      });

      test.each([
        ['gone', () => gone(NEW)],
        ['charged', () => charged(NEW, OTHER_TOTAL)],
      ])(
        'two people confirm at the same moment that it is %s: one counts',
        async (_name, answer) => {
          await look(request, answer());
          const results = await Promise.allSettled([
            confirm(request),
            confirm(request, randomUUID()),
          ]);
          expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
          expect((await staffView()).reported_charge).toMatchObject({ holds_to_settle: 1 });
          expect(await openItems()).not.toEqual([]);
        },
      );

      test('something is reported about the other hold after the read: the read does not count, and that one comes first', async () => {
        await look(request, gone(NEW));
        await twinReported('CAPTURE');
        expect((await staffView()).reported_charge).toMatchObject({
          shown: null,
          read_by_user_id: null,
        });
        expect(await refusal(confirm(request))).toMatchObject({ reason: 'REPORT_DISAGREES' });
        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await settle(gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        expect(await openItems()).toEqual([]);
        expect(await staffView()).toMatchObject({ state: 'AUTHORIZED', charge_in_doubt: false });
      });

      test('G-COM-005-39: the same after the clock was set back, and a look settles its hold also when an earlier one has the later time', async () => {
        const setBack = () => inTx((tx) => clockWasAhead(tx, id));
        await settle(gone(NEW));
        await look(request, gone(TWIN));
        await setBack();
        await twinReported('CAPTURE');
        expect(await staffView()).toMatchObject({
          charge_in_doubt: true,
          reported_charge: { shown: null, holds_to_settle: 2 },
        });
        expect(await refusal(confirm(request))).toMatchObject({ reason: 'REPORT_DISAGREES' });
        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        await setBack();
        expect(await settle(gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        expect(await staffView()).toMatchObject({ charge_in_doubt: false, reported_charge: null });
        expect(await openItems()).toEqual([]);
      });

      test.each([
        ['cancelled', null, false],
        ['held', OTHER_TOTAL, false],
        ['held, after the clock was set back', OTHER_TOTAL, true],
      ] as const)(
        'G-COM-005-44: a report that names only the other hold says %s after the read: the read does not count',
        async (_what, amount, setBack) => {
          await look(request, gone(NEW));
          if (setBack) await inTx((tx) => clockWasAhead(tx, id));
          await report({
            subject: 'AUTHORIZATION',
            outcome: 'CONFIRMED',
            providerReference: TWIN,
            amount,
          });
          expect((await staffView()).reported_charge).toMatchObject({
            shown: null,
            holds_to_settle: 2,
          });
          expect(await refusal(confirm(request))).toMatchObject({ reason: 'REPORT_DISAGREES' });
          await settle(gone(NEW));
          await settle(gone(TWIN));
          expect(await staffView()).toMatchObject({
            charge_in_doubt: false,
            reported_charge: null,
          });
        },
      );

      test('G-COM-005-39: a look that the version before the counter makes during a deploy settles no hold', async () => {
        await look(request, gone(NEW));
        await inTx((tx) => keptByOldVersion(tx, { operationId: request }));
        await appRejection(confirm(request));
        expect((await staffView()).reported_charge).toMatchObject({
          shown: null,
          holds_to_settle: 2,
        });
        expect(await settle(gone(NEW))).toMatchObject([{ providerReference: NEW }]);
      });

      test('both are said to be charged and one is gone: what was said about the other still counts', async () => {
        await saidCharged(NEW, OTHER_TOTAL);
        await twinReported('CAPTURE');
        await settle(gone(NEW));
        expect(await staffView()).toMatchObject({
          charge_in_doubt: true,
          reported_charge: { holds_to_settle: 1 },
        });
        await settle(gone(TWIN));
        expect(await staffView()).toMatchObject({ charge_in_doubt: false, reported_charge: null });
      });

      test('a report after one was settled: that one is asked about again', async () => {
        await settle(gone(NEW));
        await twinReported('CAPTURE');
        expect((await staffView()).reported_charge).toMatchObject({ holds_to_settle: 2 });
        await settle(gone(TWIN));
        await settle(gone(NEW));
        expect(await openItems()).toEqual([]);
      });

      test.each([
        ['it was charged', true],
        ['it is gone', false],
      ] as const)(
        'a person has an open item about the earlier hold, and the two are settled (the last one: %s): the item about the earlier one stays open',
        async (_name, isCharged) => {
          const open = async () =>
            (await staffView()).reconciliation_items
              .filter((item) => item.status === 'OPEN')
              .map((item) => item.id);
          const old = await oldRequest();
          const aboutOld = await inTx(async (tx) => {
            const runtime = runtimeFor(handle.db(), world, fake.providers);
            const asked = await runtime.intents.lockIntent(tx, old);
            if (asked === undefined) throw new Error('no request');
            const by = personActor(person(STAFF));
            return openUnlinkedItem(runtime, tx, asked, 'PROVIDER_NOT_APPLIED', { actor: by });
          });
          await settle(gone(NEW));
          await settle(isCharged ? charged(TWIN, OTHER_TOTAL) : gone(TWIN));
          expect((await staffView()).state).toBe(isCharged ? 'CAPTURED' : 'AUTHORIZED');
          expect(await open()).toEqual([aboutOld]);
        },
      );

      test('one is disputed: that it is gone is never confirmed, and the item stays', async () => {
        await settle(gone(NEW));
        await disputed(TWIN, OTHER_TOTAL);
        await look(request, gone(TWIN));
        expect((await staffView()).reported_charge).toMatchObject({ shown: null });
        expect(await refusal(confirm(request))).toMatchObject({ reason: 'CHARGE_REPORTED' });
        await appRejection(charge());
        while ((await openItems()).length > 1) await close();
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
      });

      test('one is disputed and a look shows it gone: the other one is asked about next and can be settled, and the item stays', async () => {
        await disputed(TWIN, OTHER_TOTAL);
        expect(await look(request, gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await settle(gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        // the disputed one is all that is left: it is asked about again, and is still never confirmed as gone
        expect((await staffView()).reported_charge).toMatchObject({ holds_to_settle: 1 });
        expect(await look(request, gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await refusal(confirm(request))).toMatchObject({ reason: 'CHARGE_REPORTED' });
        while ((await openItems()).length > 1) await close();
        expect(await refusal(close())).toMatchObject({ reason: 'REQUEST_STUCK' });
      });

      test('the charge of one is still pending: it settles nothing, and the other one is asked about next', async () => {
        const pending = () => shown('PENDING', NEW, OTHER_TOTAL);
        expect(await look(request, pending())).toMatchObject([{ providerReference: NEW }]);
        await appRejection(confirm(request));
        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await look(request, pending())).toMatchObject([{ providerReference: NEW }]);
        expect(await openItems()).not.toEqual([]);
      });

      test('one is disputed and seen gone, and later its charge is seen pending: the other one still comes next', async () => {
        await disputed(TWIN, OTHER_TOTAL);
        expect(await look(request, gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        const pending = shown('PENDING', TWIN, OTHER_TOTAL);
        expect(await look(request, pending)).toMatchObject([{ providerReference: TWIN }]);
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: NEW }]);
      });

      test('one is gone and waits for the second person: a further look is about that one again, not about the other', async () => {
        expect(await look(request, gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        expect(await look(request, gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        await confirm(request);
        expect(await look(request, gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
      });

      test('one is still on the card: nothing can be confirmed, and the other one is asked about next', async () => {
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        await appRejection(confirm(request));
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: TWIN }]);
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        expect(await settle(gone(TWIN))).toMatchObject([{ providerReference: TWIN }]);
        expect(await settle(gone(NEW))).toMatchObject([{ providerReference: NEW }]);
        expect(await openItems()).toEqual([]);
      });

      test('one is still on the card, and then the same one is said to be charged: it comes first again', async () => {
        await look(request, stillHeld());
        await saidCharged(NEW, OTHER_TOTAL);
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: NEW }]);
        expect(await look(request, stillHeld())).toMatchObject([{ providerReference: TWIN }]);
      });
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
    const outOfDate = async (seen: unknown, card?: string, total = usd(25_000n)) => {
      const before = await staffView();
      expect((await appRejection(ask(card, app, seen))).code).toBe('VERSION_CONFLICT');
      expect(await staffView()).toEqual(before);
      expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
      expect((await askAndSend(made(NEW, total), card)).outcome).toMatchObject({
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

    test.each([
      ['the same card', undefined],
      ['another card', 'pm_other'],
    ])('a hold that ran out, other work for the same total, %s', async (_what, card) => {
      world.now = new Date(Date.now() + HOLD_VALIDITY_MS + 60_000);
      const seen = scopeNow();
      approveChange(world, job, job.price);
      expect(scopeNow()).not.toBe(seen);
      await outOfDate(seen, card, job.price);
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
