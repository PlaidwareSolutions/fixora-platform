import { randomUUID } from 'node:crypto';

import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  latestClosedCallRead,
  readPaymentWebhook,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  paymentWebhookData,
  recordTestWebhookReceipt,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  closeAlert,
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
  seenUnpaid,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { requestInTheWay } from './earlier-requests.js';

/**
 * G-COM-002-23: a refund gives money back, so it is sent whatever became of the work order. Before,
 * the check just before the send held it back once the work order was cancelled or closed: the refund
 * was recorded and never sent, and it went on counting against what may still be refunded.
 */
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, minor: bigint) =>
  succeed({
    status,
    providerReference: reference,
    amount: usd(minor),
    occurredAt: new Date('2026-12-25T10:00:00.000Z'),
  });

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('G-COM-002-23: a refund is always sent', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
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
    app = composeFor(handle.db(), world, fake.providers);
  });

  const rows = async <R>(sql: string, params: readonly unknown[]): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const itemsOf = (paymentId: string) =>
    rows<{ kind: string; status: string }>(
      'SELECT kind, status FROM commerce.reconciliation_items WHERE payment_id = $1',
      [paymentId],
    );

  /** A payment of 125.50, charged. */
  async function captured(): Promise<{ job: Job; id: string }> {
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
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    await app.providerCalls.advance(
      followUpOf(
        await inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(job.payerUserId),
            paymentId: payment.id,
            expectedVersion: payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      ),
    );
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    const held = await paymentOf(payment.id);
    await app.providerCalls.advance(
      followUpOf(
        await inTx((tx) =>
          app.commands.capturePayment(tx, {
            actor: person(STAFF),
            paymentId: payment.id,
            expectedVersion: held.version,
            reason: 'the work is done',
          }),
        ),
      ),
    );
    expect((await paymentOf(payment.id)).state).toBe('CAPTURED');
    return { job, id: payment.id };
  }

  const refund = async (id: string, minor: number) => {
    const { version } = await paymentOf(id);
    await inTx((tx) => seenUnpaid(tx, id));
    return inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId: id,
        expectedVersion: version,
        amount: { amount_minor: minor, currency: 'USD' },
        reason: 'the customer gets it back',
      }),
    );
  };
  const workOrderIs = (job: Job, workOrderState: string): void => {
    const view = world.scopes.get(job.workOrderId);
    if (view === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...view, workOrderState });
  };

  test.each(['COMPLETED', 'CLOSED', 'CANCELLED', 'A_STATE_NOT_KNOWN'])(
    'the work order is %s: the refund is sent and completed, with no item',
    async (state) => {
      const { job, id } = await captured();
      workOrderIs(job, state);
      const asked = await refund(id, 10_000);
      fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await paymentOf(id)).toMatchObject({
        state: 'PARTIALLY_REFUNDED',
        refunds: [{ status: 'COMPLETED' }],
      });
      expect(await itemsOf(id)).toEqual([]);
    },
  );

  test('the work order cannot be read at all: the refund is sent', async () => {
    const { id } = await captured();
    const asked = await refund(id, 10_000);
    world.failScope = true;
    fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  });

  test('nothing is found for the job, as after it was taken back: the refund is sent', async () => {
    const { job, id } = await captured();
    const asked = await refund(id, 10_000);
    world.scopes.delete(job.workOrderId);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  });

  /** As `main` left a refund of a cancelled or closed job: ended, with an item, and never sent. */
  async function heldBack(id: string, operationId: string): Promise<void> {
    const itemId = randomUUID();
    await rows(
      `INSERT INTO commerce.reconciliation_items
         (id, kind, payment_id, currency, difference_minor, detected_at)
       VALUES ($1, 'WORK_ORDER_NOT_CHARGEABLE', $2, 'USD', 0, $3)`,
      // the commands' clock, as everywhere: an item cannot be closed before it was detected
      [itemId, id, world.now],
    );
    await rows(
      `UPDATE commerce.provider_call_intents
          SET resolution = 'RECONCILIATION', resolved_at = $3,
              reconciliation_item_id = $2
        WHERE operation_id = $1`,
      [operationId, itemId, world.now],
    );
  }
  const send = async (id: string, minor: number, reference: string) => {
    const asked = await refund(id, minor);
    fake.scripts.refund.script(answer('SUCCEEDED', reference, BigInt(minor)));
    return app.providerCalls.advance(followUpOf(asked));
  };
  /**
   * Twelve payments whose first refund the provider refused and that staff asked for again, for a race that is run
   * once on each. They are made at the same time: one after the other took most of the time of such a test.
   */
  async function forTwelveRaces() {
    const made = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const { id } = await captured();
        const first = followUpOf(await refund(id, 12_000));
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        await app.providerCalls.advance(first);
        return { id, first, second: followUpOf(await refund(id, 12_000)) };
      }),
    );
    expect(fake.scripts.refund.callCount).toBe(made.length);
    return made;
  }
  /** The provider reports the refund of this request; `beforeCommit` runs while the report is held. */
  async function report(
    operationId: string | null,
    minor: number | null,
    outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED',
    beforeCommit: () => Promise<void> = () => Promise.resolve(),
    providerReference = `re_${randomUUID().slice(0, 12)}`,
  ): Promise<void> {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'REFUND',
        outcome,
        providerReference,
        amount: minor === null ? null : usd(BigInt(minor)),
        operationId,
        occurredAt: new Date('2026-12-25T10:00:00.000Z'),
      }),
    );
    await inTx(async (tx) => {
      // the sweep joins a report only through its receipt
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
      await beforeCommit();
    });
  }
  const exceeds = { details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' } };

  test('a refund held back before the fix: staff ask for the same amount again and it is sent', async () => {
    const { job, id } = await captured();
    workOrderIs(job, 'CLOSED');
    const old = followUpOf(await refund(id, 12_000));
    await heldBack(id, old.operationId);
    // the old request itself can no longer be sent
    expect(await app.providerCalls.advance(old)).toMatchObject({ kind: 'RESOLVED' });
    expect(fake.scripts.refund.callCount).toBe(0);

    expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
    expect(fake.scripts.refund.callCount).toBe(1);
    // the one that was sent counts: 125.50 was charged and 120.00 is back
    expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
    expect(await send(id, 550, 're_3')).toMatchObject({ kind: 'APPLIED' });
    expect((await paymentOf(id)).state).toBe('REFUNDED');
  });

  test.each(['before', 'after'] as const)(
    'a held-back refund withdrawn %s the same amount is sent again: the amount is free once, not twice',
    async (when) => {
      const { id } = await captured();
      const old = await refund(id, 12_000);
      await heldBack(id, followUpOf(old).operationId);
      const withdraw = async () => {
        const { version } = await paymentOf(id);
        return inTx((tx) =>
          app.commands.withdrawUnsentRefund(tx, {
            actor: person(STAFF),
            paymentId: id,
            refundId: String(old.data.refund_id),
            expectedVersion: version,
            reason: 'it was never sent',
          }),
        );
      };
      if (when === 'before') await withdraw();
      expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
      if (when === 'after') await withdraw();
      expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
      expect(await send(id, 550, 're_3')).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(id)).state).toBe('REFUNDED');
      expect((await itemsOf(id)).filter((item) => item.status === 'OPEN')).toEqual([]);
    },
  );

  test('beside a refund that was held back, a declined one can be sent again; the held-back one is not "declined"', async () => {
    const { id } = await captured();
    const old = await refund(id, 12_000);
    await heldBack(id, followUpOf(old).operationId);
    const retry = async (asked: typeof old) => {
      const { version } = await paymentOf(id);
      await inTx((tx) => seenUnpaid(tx, id));
      return inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(STAFF),
          paymentId: id,
          refundId: String(asked.data.refund_id),
          expectedVersion: version,
          reason: 'the bank said try again',
        }),
      );
    };
    expect(await appRejection(retry(old))).toMatchObject({
      details: { precondition: 'DECLINE_NOT_PROVEN' },
    });
    const second = await refund(id, 12_000);
    fake.scripts.refund.script(answer('DECLINED', 're_d', 12_000n));
    await app.providerCalls.advance(followUpOf(second));
    // the second one was asked for in its place
    expect(await appRejection(retry(old))).toMatchObject({
      details: { precondition: 'REFUND_COVERED' },
    });
    // the item of the held-back refund is closed first, as staff are told
    const held = await paymentOf(id);
    const item = held.reconciliation_items.find((i) => i.kind === 'WORK_ORDER_NOT_CHARGEABLE');
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId: id,
        reconciliationItemId: item?.id,
        expectedVersion: item?.version,
        reason: 'asked for again',
      }),
    );
    const again = await retry(second);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_ok', 12_000n));
    expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({ kind: 'APPLIED' });
  });

  test('the provider refused the only attempt: the amount may be asked for again', async () => {
    const { id } = await captured();
    const first = await refund(id, 12_000);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
    await app.providerCalls.advance(followUpOf(first));
    expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
  });

  test('an open, a declined and an unclear refund still count', async () => {
    const open = await captured();
    await refund(open.id, 12_000);
    expect(await appRejection(refund(open.id, 12_000))).toMatchObject(exceeds);

    const declined = await captured();
    const asked = await refund(declined.id, 12_000);
    fake.scripts.refund.script(answer('DECLINED', 're_d', 12_000n));
    await app.providerCalls.advance(followUpOf(asked));
    expect(await appRejection(refund(declined.id, 12_000))).toMatchObject(exceeds);

    const unclear = await captured();
    const lost = await refund(unclear.id, 12_000);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
    await app.providerCalls.advance(followUpOf(lost));
    expect(await appRejection(refund(unclear.id, 12_000))).toMatchObject(exceeds);
  });

  test('a refund that was tried twice still counts: the second answer says nothing about the first', async () => {
    const { id } = await captured();
    const asked = followUpOf(await refund(id, 12_000));
    fake.scripts.refund.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
      scriptedFailure(PROVIDER_REJECTED, 'refund'),
    );
    await app.providerCalls.advance(asked);
    expect(await app.providerCalls.advance(asked)).toMatchObject({ resolved: true });
    expect(fake.scripts.refund.callCount).toBe(2);
    expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
  });

  test('a refund the provider reported still counts, although Fixora has no record of sending it', async () => {
    const { id } = await captured();
    const asked = followUpOf(await refund(id, 12_000));
    await heldBack(id, asked.operationId);
    await report(asked.operationId, 12_000);
    expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
  });

  describe('a report that the first refund was paid, after staff asked again', () => {
    const closeItems = async (id: string): Promise<void> => {
      for (const item of (await paymentOf(id)).reconciliation_items) {
        if (item.status !== 'OPEN') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: id,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'looked at it',
          }),
        );
      }
    };
    /** The provider refused the first refund, or it was never sent; staff asked again. */
    async function askedAgain(how: 'REFUSED' | 'NEVER_SENT', minor = 12_000) {
      const { id } = await captured();
      const first = followUpOf(await refund(id, minor));
      if (how === 'NEVER_SENT') await heldBack(id, first.operationId);
      else {
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        await app.providerCalls.advance(first);
      }
      const second = followUpOf(await refund(id, minor));
      fake.scripts.refund.script(answer('SUCCEEDED', 're_2', BigInt(minor)));
      return { id, first, second, before: fake.scripts.refund.callCount };
    }

    test.each(['REFUSED', 'NEVER_SENT'] as const)(
      '%s: the second one is not sent, now or later, and a person is told',
      async (how) => {
        const { id, first, second, before } = await askedAgain(how);
        await report(first.operationId, 12_000);
        expect(await app.providerCalls.advance(second)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
          resolved: true,
        });
        await closeItems(id);
        expect(await app.providerCalls.advance(second)).toMatchObject({
          kind: 'RESOLVED',
        });
        expect(fake.scripts.refund.callCount).toBe(before);
        fake.scripts.refund.reset(); // the answer the second one never asked for
        // a report that joined no call waits for the sweep, which tells a person: until then, nothing
        await app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime() + 7_200_000),
          factBatch: 1000,
        });
        for (const { id: itemId, version } of await rows<{ id: string; version: number }>(
          `SELECT id, version FROM commerce.reconciliation_items
            WHERE payment_id IS NULL AND status = 'OPEN'`,
          [],
        )) {
          await inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(STAFF),
              reconciliationItemId: itemId,
              reason: 'looked at it',
              expectedVersion: version,
            }),
          );
        }
        // the reported one counts, the one that was not sent does not
        expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
        expect(await send(id, 550, 're_3')).toMatchObject({ kind: 'APPLIED' });
      },
    );

    test.each(['REFUSED', 'NEVER_SENT'] as const)(
      '%s: the report is being recorded while the second one is about to be sent',
      async (how) => {
        const { first, second, before } = await askedAgain(how);
        const recorded = deferred();
        const gate = deferred();
        const reporting = report(first.operationId, 12_000, 'CONFIRMED', async () => {
          recorded.resolve();
          await gate.promise;
        });
        await recorded.promise;
        // the send has to wait for the report to commit
        const sending = app.providerCalls.advance(second);
        await new Promise((done) => setTimeout(done, 200));
        expect(fake.scripts.refund.callCount).toBe(before);
        gate.resolve();
        await reporting;
        expect(await sending).toMatchObject({ reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
        expect(fake.scripts.refund.callCount).toBe(before);
      },
    );

    test('at the same moment, many times: sent only when the send came first, and then a person is told', async () => {
      for (const [round, { id, first, second }] of (await forTwelveRaces()).entries()) {
        fake.scripts.refund.reset();
        fake.scripts.refund.script(answer('SUCCEEDED', 're_2', 12_000n));
        // the report is recorded faster than the refund is sent: in half of the rounds it starts later
        const later = round % 2 === 0 ? 0 : round * 3;
        const [sent] = await Promise.all([
          app.providerCalls.advance(second),
          new Promise((done) => setTimeout(done, later)).then(() =>
            report(first.operationId, 12_000),
          ),
        ]);
        expect(fake.scripts.refund.callCount).toBe(sent.kind === 'APPLIED' ? 1 : 0);
        expect((await itemsOf(id)).map((i) => i.kind)).toContain('PROVIDER_ANSWER_CONFLICT');
      }
    });

    test('the second one was sent already: the report opens an item of its own', async () => {
      const { id, first, second } = await askedAgain('REFUSED');
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
      await report(first.operationId, 12_000);
      expect(await itemsOf(id)).toEqual(
        expect.arrayContaining([
          { kind: 'PROVIDER_NOT_APPLIED', status: 'OPEN' },
          { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
        ]),
      );
    });

    test('a report without an amount says nothing clear: the second one waits until a person looked', async () => {
      const { id, first, second, before } = await askedAgain('REFUSED', 5_000);
      await report(first.operationId, null);
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'WAITING' });
      expect(fake.scripts.refund.callCount).toBe(before);
      expect((await itemsOf(id)).map((i) => i.kind)).toContain('PROVIDER_OUTCOME_UNKNOWN');
    });

    test('both would fit in the charge: the second one waits until a person looked', async () => {
      const { id, first, second, before } = await askedAgain('REFUSED', 5_000);
      await report(first.operationId, 5_000);
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'WAITING' });
      expect(fake.scripts.refund.callCount).toBe(before);
      expect((await itemsOf(id)).map((i) => i.kind)).toContain('PROVIDER_ANSWER_CONFLICT');
    });
  });

  describe('G-COM-002-25: a refund that took nothing, and a report that says "declined" about it', () => {
    const closeItems = async (id: string): Promise<void> => {
      for (const item of (await paymentOf(id)).reconciliation_items) {
        if (item.status !== 'OPEN') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: id,
            reconciliationItemId: item.id,
            expectedVersion: item.version,
            reason: 'looked at it',
          }),
        );
      }
    };
    /** A first refund that ended and took nothing. */
    async function ended(how: 'REFUSED' | 'NEVER_SENT', minor = 12_000) {
      const { id } = await captured();
      const first = followUpOf(await refund(id, minor));
      if (how === 'NEVER_SENT') await heldBack(id, first.operationId);
      else {
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        await app.providerCalls.advance(first);
      }
      return { id, first };
    }
    const BOTH = ['REFUSED', 'NEVER_SENT'] as const;

    test.each(BOTH)('%s, then the report: the amount can be asked for again, once', async (how) => {
      const { id, first } = await ended(how);
      await report(first.operationId, 12_000, 'DECLINED');
      expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
      expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
      expect(await send(id, 550, 're_3')).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(id)).state).toBe('REFUNDED');
    });

    test.each(BOTH)('%s, asked again, then the report: the second one is sent', async (how) => {
      const { id, first } = await ended(how);
      const second = followUpOf(await refund(id, 12_000));
      await report(first.operationId, 12_000, 'DECLINED');
      fake.scripts.refund.script(answer('SUCCEEDED', 're_2', 12_000n));
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
    });

    test.each(BOTH)('%s: its item was closed before the report came', async (how) => {
      const { id, first } = await ended(how);
      await closeItems(id);
      await report(first.operationId, 12_000, 'DECLINED');
      await closeItems(id);
      expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
    });

    test.each(BOTH)('%s, "declined", asked again, then "paid": nothing is sent', async (how) => {
      const { id, first } = await ended(how);
      await report(first.operationId, 12_000, 'DECLINED');
      const second = followUpOf(await refund(id, 12_000));
      const before = fake.scripts.refund.callCount;
      await report(first.operationId, 12_000);
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(before);
      expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
    });

    test.each([
      ['paid, then declined', ['CONFIRMED', 'DECLINED'], 12_000],
      ['declined, then paid', ['DECLINED', 'CONFIRMED'], 12_000],
      ['declined, then paid without an amount', ['DECLINED', 'CONFIRMED'], null],
    ] as const)('two reports, %s: it counts', async (_name, outcomes, minor) => {
      for (const how of BOTH) {
        const { id, first } = await ended(how);
        for (const outcome of outcomes) {
          await report(first.operationId, outcome === 'DECLINED' ? 12_000 : minor, outcome);
        }
        await closeItems(id);
        expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
      }
    });

    test.each(BOTH)(
      '%s, "declined" under a reference, then "paid" that names only that reference: it counts',
      async (how) => {
        const { id, first } = await ended(how);
        const reference = `re_${randomUUID().slice(0, 12)}`;
        const now = () => Promise.resolve();
        await report(first.operationId, 12_000, 'DECLINED', now, reference);
        const second = followUpOf(await refund(id, 12_000));
        const before = fake.scripts.refund.callCount;
        await report(null, 12_000, 'CONFIRMED', now, reference);
        await app.providerCalls.advance(second);
        expect(fake.scripts.refund.callCount).toBe(before);
        expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
      },
    );

    test('tried twice, then the report: it still counts, the first try is unclear', async () => {
      const { id } = await captured();
      const asked = followUpOf(await refund(id, 12_000));
      fake.scripts.refund.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
        scriptedFailure(PROVIDER_REJECTED, 'refund'),
      );
      await app.providerCalls.advance(asked);
      await app.providerCalls.advance(asked);
      await report(asked.operationId, 12_000, 'DECLINED');
      await closeItems(id);
      expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
    });

    test('could not be reached, and closed: it still counts, with and without the report', async () => {
      for (const reported of [false, true]) {
        const { id } = await captured();
        const asked = followUpOf(await refund(id, 12_000));
        fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
        await app.providerCalls.advance(asked);
        await rows(
          `UPDATE commerce.provider_call_intents SET resolution = 'RECONCILIATION', resolved_at = $2
            WHERE operation_id = $1`,
          [asked.operationId, world.now],
        );
        if (reported) await report(asked.operationId, 12_000, 'DECLINED');
        await closeItems(id);
        expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
      }
    });

    /**
     * G-COM-002-29: closing the items proves nothing, so the amount goes on counting. Two people end it with
     * the provider's record (`CONFIRM_NOT_TAKEN`): `refund-shown.integration`, "tried twice and never taken".
     */
    test('tried twice, and every item closed: closing alone does not free the amount', async () => {
      const { id } = await captured();
      const first = await refund(id, 12_000);
      fake.scripts.refund.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
        scriptedFailure(PROVIDER_REJECTED, 'refund'),
      );
      await app.providerCalls.advance(followUpOf(first));
      await app.providerCalls.advance(followUpOf(first));
      await closeItems(id);
      expect((await itemsOf(id)).filter((item) => item.status === 'OPEN')).toEqual([]);

      expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
      const { version } = await paymentOf(id);
      const about = {
        actor: person(STAFF),
        paymentId: id,
        refundId: String(first.data.refund_id),
        expectedVersion: version,
        reason: 'the customer still waits',
      };
      expect(
        (await appRejection(inTx((tx) => app.commands.withdrawUnsentRefund(tx, about)))).details,
      ).toEqual({ precondition: 'REFUND_SENT' });
      expect(
        (await appRejection(inTx((tx) => app.commands.retryDeclinedRefund(tx, about)))).details,
      ).toEqual({ precondition: 'DECLINE_NOT_PROVEN' });
      fake.scripts.getPaymentStatus.script(succeed({ found: false }));
      const reads = fake.scripts.getPaymentStatus.callCount;
      await app.providerCalls.advance(
        { ...followUpOf(first), read: true },
        { resolverUserId: STAFF },
      );
      expect(fake.scripts.getPaymentStatus.callCount).toBe(reads + 1);
      expect(fake.scripts.refund.callCount).toBe(2);
      expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
    });

    test('a read that shows a refund not paid is no proof, as it is for a hold that is gone (G-COM-005-15)', async () => {
      const { id } = await captured();
      const first = followUpOf(await refund(id, 12_000));
      fake.scripts.refund.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
        scriptedFailure(PROVIDER_REJECTED, 'refund'),
      );
      await app.providerCalls.advance(first);
      await app.providerCalls.advance(first);
      await closeItems(id);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'REFUND',
          status: 'DECLINED',
          providerReference: 're_read',
          amount: usd(12_000n),
          occurredAt: world.now,
        }),
      );
      await app.providerCalls.advance({ ...first, read: true }, { resolverUserId: STAFF });
      const runtime = runtimeFor(handle.db(), world, fake.providers);
      const [finding, inTheWay] = await inTx(async (tx) => {
        const intent = await runtime.intents.loadIntent(tx, first.operationId);
        if (intent === undefined) throw new Error('no request');
        return [
          (await latestClosedCallRead(tx, first.operationId))?.finding,
          // as if the request had ended after its item was closed: nobody checked it since
          await requestInTheWay(runtime, tx, { ...intent, updatedAt: new Date('2100-01-01') }),
        ];
      });
      expect(finding).toBe('DECLINED');
      expect(inTheWay).toBe('EARLIER_REQUEST_UNDECIDED');
      // the provider may show the second try only: the amount still counts
      expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
    });

    test('unclear, then the report: it still counts', async () => {
      const { id } = await captured();
      const asked = followUpOf(await refund(id, 12_000));
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      await app.providerCalls.advance(asked);
      await report(asked.operationId, 12_000, 'DECLINED');
      expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
    });

    test('the report comes first, while the provider is still refusing the refund: it can be asked for again', async () => {
      const { id } = await captured();
      const asked = followUpOf(await refund(id, 12_000));
      fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
      const { gateway, payouts } = fake.providers;
      const providers = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            await report(asked.operationId, 12_000, 'DECLINED');
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      await composeFor(handle.db(), world, providers).providerCalls.advance(asked);
      expect(await itemsOf(id)).toEqual([{ kind: 'PROVIDER_DECLINED', status: 'OPEN' }]);
      expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
    });

    test('the report and the second send at the same moment, many times: sent exactly once', async () => {
      for (const { id, first, second } of await forTwelveRaces()) {
        fake.scripts.refund.reset();
        fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID()}`, 12_000n));
        await Promise.all([
          app.providerCalls.advance(second),
          report(first.operationId, 12_000, 'DECLINED'),
        ]);
        expect(fake.scripts.refund.callCount).toBe(1);
        expect((await paymentOf(id)).state).toBe('PARTIALLY_REFUNDED');
      }
    });
  });

  test('the audit row of a new refund names the earlier ones that were left out, and only those', async () => {
    /** What the audit row of this refund says was left out; `undefined` when it says nothing. */
    const leftOut = async (asked: Awaited<ReturnType<typeof refund>>) => {
      const found = (await readAuditEvents(handle.db(), { actorId: STAFF }))
        .filter((row) => row.action === 'payment.refund')
        .map((row) => row.after_summary as Record<string, unknown>)
        .filter((after) => after.refund_id === asked.data.refund_id);
      expect(found).toHaveLength(1);
      return found[0]?.refunds_that_took_nothing;
    };
    const { id } = await captured();
    const neverSent = await refund(id, 3_000);
    expect(await leftOut(neverSent)).toBeUndefined();
    await heldBack(id, followUpOf(neverSent).operationId);

    const refused = await refund(id, 4_000);
    expect(await leftOut(refused)).toBe(neverSent.data.refund_id);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
    await app.providerCalls.advance(followUpOf(refused));

    // a refund that was paid is not named
    const paid = await refund(id, 500);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_paid', 500n));
    expect(await app.providerCalls.advance(followUpOf(paid))).toMatchObject({ kind: 'APPLIED' });
    const last = await refund(id, 5_000);
    expect(
      String(await leftOut(last))
        .split(',')
        .sort(),
    ).toEqual([neverSent, refused].map((asked) => String(asked.data.refund_id)).sort());
  });

  test('the item of a held-back refund can be closed after the new one was sent, and stays closed', async () => {
    const { id } = await captured();
    const old = followUpOf(await refund(id, 12_000));
    await heldBack(id, old.operationId);
    expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
    // sending the new one closes nothing by itself: a person does
    expect(await itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE', status: 'OPEN' }]);
    const [item] = (await paymentOf(id)).reconciliation_items;
    await inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId: id,
        reconciliationItemId: item?.id,
        expectedVersion: item?.version,
        reason: 'asked for again and sent',
      }),
    );
    expect(await itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE', status: 'RESOLVED' }]);
  });
});
