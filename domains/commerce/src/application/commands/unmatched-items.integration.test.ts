import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentFactSubject,
  callPaymentProvider,
  readPaymentWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
  CommerceOutbox,
  CommerceOutboxEventInput,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/records-repositories.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import {
  type World,
  STAFF,
  composeFor,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';
import { reconcileProviderFactsSweep } from './provider-sweep.js';
import { tellPersonOfUnmatched } from './unmatched-items.js';

/**
 * G-COM-004-9 and G-COM-005-7 (`docs/implementation/G-COM-004-9-plan.md` sections 2, 3 and 5) on a
 * real PostgreSQL with the scripted provider: every report that matches no payment opens one item that
 * names none, and a staff member closes it. Rows 5 and 6 (disputes) and the payout rule are in
 * `dispute-facts.integration.test.ts`. Test amounts and test references only.
 */
const MINUTE = 60_000;
const AT = new Date('2026-12-24T09:59:58.000Z');

describe('G-COM-004-9: a provider report that matches no payment reaches a person', () => {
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

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const later = (minutes: number) => new Date(world.now.getTime() + minutes * MINUTE);
  const sweepAfter = (minutes: number) =>
    app.jobs.reconcileProviderFacts({ now: later(minutes), factBatch: 1000 });
  const reference = (prefix: string) => `${prefix}_${randomUUID().slice(0, 12)}`;

  async function deliver(
    data: {
      readonly subject: PaymentFactSubject;
      readonly providerReference: string | null;
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      readonly amount?: Money | null;
      readonly operationId?: string;
    },
    options: { readonly receipt?: boolean; readonly eventId?: string } = {},
  ): Promise<string> {
    const eventId = options.eventId ?? `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({ outcome: 'CONFIRMED', amount: usd(5_000n), ...data, occurredAt: AT }),
    );
    await inTx(async (tx) => {
      if (options.receipt !== false) {
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      }
      return app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
    });
    return eventId;
  }

  interface Item {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly payment_id: string | null;
    readonly payout_id: string | null;
    readonly difference_minor: string;
    readonly version: number;
  }
  /** The items the provider's events with these ids opened. */
  const itemsOf = (...eventIds: string[]) =>
    rows<Item>(
      `SELECT i.id, i.kind, i.status, i.payment_id, i.payout_id, i.version,
              i.difference_minor::text AS difference_minor
         FROM commerce.reconciliation_items i
         JOIN commerce.provider_events e ON e.id = i.provider_event_id
        WHERE e.provider_event_id = ANY($1) ORDER BY i.detected_at, i.id`,
      [eventIds],
    );
  const sweptOf = async (eventId: string) =>
    (
      await rows<{
        outcome: string;
        awaiting_code: string | null;
        reconciliation_item_id: string | null;
      }>(
        `SELECT s.outcome, s.awaiting_code, s.reconciliation_item_id
           FROM commerce.provider_event_fact_sweeps s
           JOIN commerce.provider_events e ON e.id = s.provider_event_id
          WHERE e.provider_event_id = $1`,
        [eventId],
      )
    )[0];
  /** Everything a payment or a payout is made of: nothing here may move. */
  const money = () =>
    rows(
      `SELECT 'payment' AS what, id, state, version FROM commerce.payments
       UNION ALL SELECT 'payout', id, state, version FROM commerce.payouts ORDER BY 1, 2`,
    );
  const close = (
    item: Pick<Item, 'id' | 'version'> | undefined,
    over: Record<string, unknown> = {},
  ) =>
    inTx((tx) =>
      app.commands.resolveUnmatchedReconciliationItem(tx, {
        actor: person(STAFF),
        reconciliationItemId: item?.id,
        reason: 'a refund made by hand at the provider',
        expectedVersion: item?.version,
        ...over,
      }),
    );

  test.each([
    ['row 1', 'REFUND', 'UNMATCHED_REFUND'],
    ['row 2', 'CAPTURE', 'UNMATCHED_CAPTURE'],
    ['row 2', 'AUTHORIZATION', 'UNMATCHED_AUTHORIZATION'],
    ['row 2', 'AUTHORIZATION_ADJUSTMENT', 'UNMATCHED_AUTHORIZATION'],
    ['G-COM-004-1', 'AUTHORIZATION_RELEASE', 'UNMATCHED_AUTHORIZATION'],
    ['row 3', 'PAYOUT_RELEASE', 'UNMATCHED_PAYOUT'],
    ['row 3', 'PAYOUT_PAID', 'UNMATCHED_PAYOUT'],
  ] as const)(
    '%s: a %s report that joins nothing opens one %s item after the margin, with one version 2 event, and moves no money',
    async (_row, subject, kind) => {
      const before = await money();
      const eventId = await deliver({ subject, providerReference: reference('obj') });
      await sweepAfter(5);
      expect(await itemsOf(eventId)).toEqual([]);
      expect((await sweepAfter(11)).outcomes).toMatchObject({ fact_awaiting_still_held: 1 });
      const [item, ...more] = await itemsOf(eventId);
      expect(more).toEqual([]);
      expect(item).toMatchObject({
        kind,
        status: 'OPEN',
        payment_id: null,
        payout_id: null,
        difference_minor: '0',
      });
      expect(await sweptOf(eventId)).toEqual({
        outcome: 'AWAITING_PERSON',
        awaiting_code: 'STILL_HELD',
        reconciliation_item_id: item?.id,
      });
      expect(appended).toEqual([
        expect.objectContaining({
          event_type: 'fixora.commerce.reconciliation_exception_created',
          event_version: 2,
          aggregate_id: item?.id,
          actor_type: 'system',
          actor_id: RECONCILE_PROVIDER_FACTS_ACTOR.id,
          payload: {
            reconciliation_item_id: item?.id,
            payment_id: null,
            kind,
            difference: { amount_minor: 0, currency: 'USD' },
          },
        }),
      ]);
      // later runs, runs at once and the provider's redelivery open nothing more
      await Promise.all([sweepAfter(30), sweepAfter(30)]);
      await deliver({ subject, providerReference: reference('obj') }, { eventId, receipt: false });
      await sweepAfter(60);
      expect(await itemsOf(eventId)).toHaveLength(1);
      expect(appended).toHaveLength(1);
      expect(await money()).toEqual(before);
    },
  );

  test('box 11: a payout taken back on the dashboard, its creation and then its end, is one item for a person; nothing moves', async () => {
    const before = await money();
    // what the Stripe verifier makes of the reversal: a payout of its own, with no amount
    const providerReference = reference('po_reversal');
    const created = await deliver({ subject: 'PAYOUT_RELEASE', providerReference, amount: null });
    await sweepAfter(11);
    expect(await itemsOf(created)).toEqual([
      expect.objectContaining({ kind: 'UNMATCHED_PAYOUT', status: 'OPEN', payout_id: null }),
    ]);
    const ended = [
      await deliver({ subject: 'PAYOUT_PAID', providerReference, amount: null }),
      await deliver({
        subject: 'PAYOUT_PAID',
        providerReference,
        outcome: 'DECLINED',
        amount: null,
      }),
    ];
    await sweepAfter(11);
    expect(await itemsOf(created, ...ended)).toHaveLength(1);
    expect(await money()).toEqual(before);
  });

  test('row 4: a report about a call Commerce never asked for opens one item of its subject', async () => {
    const job = seedJob(world);
    const operationId = randomUUID();
    const ref = reference('pi');
    fake.scripts.authorize.script(
      succeed({ status: 'SUCCEEDED', providerReference: ref, amount: job.price, occurredAt: AT }),
    );
    await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: 'cus_1',
          paymentMethodReference: 'pm_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    const eventId = await deliver({
      subject: 'AUTHORIZATION',
      providerReference: ref,
      operationId,
      amount: job.price,
    });
    await sweepAfter(11);
    await sweepAfter(30);
    const [item, ...more] = await itemsOf(eventId);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: 'UNMATCHED_AUTHORIZATION', payment_id: null });
    expect(await sweptOf(eventId)).toMatchObject({
      awaiting_code: 'NO_INTENT',
      reconciliation_item_id: item?.id,
    });
  });

  test('row 7: a report whose receipt is gone opens one item', async () => {
    const eventId = await deliver(
      { subject: 'REFUND', providerReference: null },
      { receipt: false },
    );
    await sweepAfter(1);
    await sweepAfter(30);
    const [item, ...more] = await itemsOf(eventId);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: 'UNMATCHED_REFUND', payment_id: null });
    expect(await sweptOf(eventId)).toMatchObject({
      awaiting_code: 'NO_RECEIPT',
      reconciliation_item_id: item?.id,
    });
  });

  test('row 8: a report the sweep fails on opens one item, and the failed attempt leaves none behind', async () => {
    const eventId = await deliver({ subject: 'REFUND', providerReference: reference('re') });
    const failing = {
      ...runtimeFor(db(), world, fake.providers),
      providerEvents: {
        ...providerEventRepository,
        recordFactSweep: (
          tx: Transaction,
          record: Parameters<typeof providerEventRepository.recordFactSweep>[1],
        ) =>
          record.reason === 'SWEEP_FAILED'
            ? providerEventRepository.recordFactSweep(tx, record)
            : Promise.reject(new Error('connection terminated')),
      },
    };
    const summary = await reconcileProviderFactsSweep(failing, { now: later(11), factBatch: 1000 });
    expect(summary.outcomes).toMatchObject({ fact_failed: 1, fact_awaiting_sweep_failed: 1 });
    await sweepAfter(30);
    const [item, ...more] = await itemsOf(eventId);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: 'UNMATCHED_REFUND', payment_id: null });
    expect(await sweptOf(eventId)).toMatchObject({
      awaiting_code: 'SWEEP_FAILED',
      reconciliation_item_id: item?.id,
    });
  });

  test('several reports of one provider object join its open item, also in runs at once; one after the close opens a new item', async () => {
    const ref = reference('re');
    const first = await Promise.all(
      [1, 2, 3, 4].map(() => deliver({ subject: 'REFUND', providerReference: ref })),
    );
    // four runs at once: each report is locked by one of them, and the object's lock orders them
    await Promise.all([1, 2, 3, 4].map(() => sweepAfter(11)));
    const [item, ...more] = await itemsOf(...first);
    expect(more).toEqual([]);
    // each report that joined raised the version once, and a later run adds nothing (G-COM-005-15)
    expect(item?.version).toBe(first.length);
    await sweepAfter(30);
    expect((await itemsOf(...first))[0]?.version).toBe(first.length);
    for (const eventId of first) {
      expect((await sweptOf(eventId))?.reconciliation_item_id).toBe(item?.id);
    }
    // the same reference about another subject, or another object, is another matter
    const other = await deliver({ subject: 'CAPTURE', providerReference: ref });
    const elsewhere = await deliver({ subject: 'REFUND', providerReference: reference('re') });
    await sweepAfter(11);
    expect(await itemsOf(other)).toHaveLength(1);
    expect(await itemsOf(elsewhere)).toHaveLength(1);

    await close(item);
    world.now = later(60);
    const news = await deliver({ subject: 'REFUND', providerReference: ref });
    await sweepAfter(11);
    await sweepAfter(30);
    expect((await itemsOf(...first, news)).map((i) => i.status)).toEqual(['RESOLVED', 'OPEN']);
  });

  test('two transactions with two reports of one provider object: the second waits for the first and joins its item', async () => {
    const ref = reference('re');
    const reports = [
      await deliver({ subject: 'REFUND', providerReference: ref }),
      await deliver({ subject: 'REFUND', providerReference: ref }),
    ];
    const ids = await rows<{ id: string }>(
      'SELECT id FROM commerce.provider_events WHERE provider_event_id = ANY($1)',
      [reports],
    );
    const runtime = runtimeFor(db(), world, fake.providers);
    const tell = async (tx: Transaction, id: string | undefined) => {
      const kept = await runtime.providerEvents.loadSweepFact(tx, id ?? '', { lock: true });
      if (kept === undefined) throw new Error('no report');
      return tellPersonOfUnmatched(runtime, tx, kept, RECONCILE_PROVIDER_FACTS_ACTOR);
    };
    let second: ReturnType<typeof tell> | undefined;
    const first = await inTx(async (tx) => {
      const told = await tell(tx, ids[0]?.id);
      let finished = false;
      second = inTx((other) => tell(other, ids[1]?.id));
      const end = () => {
        finished = true;
      };
      second.then(end, end);
      // the first has not committed: without the object's lock the second would finish here
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(finished).toBe(false);
      return told;
    });
    expect(first.opened).toBe(true);
    expect(await second).toEqual({ itemId: first.itemId, opened: false });
    expect(await itemsOf(...reports)).toHaveLength(1);
  });

  test('a report that joins after the person loaded the list: the old list closes nothing', async () => {
    const ref = reference('re');
    const first = await deliver({ subject: 'REFUND', providerReference: ref });
    await sweepAfter(11);
    const [seen] = await itemsOf(first);
    // the same event delivered once more is no news
    await deliver({ subject: 'REFUND', providerReference: ref }, { eventId: first });
    await sweepAfter(12);
    expect(await itemsOf(first)).toEqual([seen]);
    const second = await deliver({ subject: 'REFUND', providerReference: ref });
    await sweepAfter(13);
    expect(await appRejection(close(seen))).toMatchObject({ code: 'VERSION_CONFLICT' });
    const [now, ...more] = await itemsOf(first, second);
    expect(more).toEqual([]);
    expect(now).toMatchObject({ id: seen?.id, status: 'OPEN', version: 2 });
    await close(now);
  });

  test('a report that is about to join while a person closes the item gets an item of its own', async () => {
    const ref = reference('re');
    const first = await deliver({ subject: 'REFUND', providerReference: ref });
    await sweepAfter(11);
    const [seen] = await itemsOf(first);
    world.now = later(60);
    const second = await deliver({ subject: 'REFUND', providerReference: ref });
    const closed = Promise.withResolvers<undefined>();
    const commit = Promise.withResolvers<undefined>();
    const closing = inTx(async (tx) => {
      await app.commands.resolveUnmatchedReconciliationItem(tx, {
        actor: person(STAFF),
        reconciliationItemId: seen?.id,
        reason: 'looked at the provider',
        expectedVersion: seen?.version,
      });
      closed.resolve(undefined);
      await commit.promise;
    });
    closing.catch(closed.reject);
    await closed.promise;
    // the sweep finds the item open, and waits for this closing
    const sweeping = sweepAfter(11);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await sweptOf(second)).toBeUndefined();
    commit.resolve(undefined);
    await closing;
    await sweeping;
    expect((await itemsOf(first, second)).map((i) => i.status)).toEqual(['RESOLVED', 'OPEN']);
  });

  test('two reports without a reference are two items: nothing says that they are the same', async () => {
    const both = [
      await deliver({ subject: 'REFUND', providerReference: null }),
      await deliver({ subject: 'REFUND', providerReference: null }),
    ];
    await sweepAfter(11);
    expect(await itemsOf(...both)).toHaveLength(2);
  });

  test('the staff list names the record at the provider and the reported amount; the audit of the close does not', async () => {
    const ref = `acct_needle/${reference('re')}`;
    const full = await deliver({
      subject: 'REFUND',
      providerReference: ref,
      amount: usd(8_700n),
    });
    const bare = await deliver({ subject: 'REFUND', providerReference: null, amount: null });
    await sweepAfter(11);
    const { items } = await app.queries.listReconciliationItems('OPEN');
    const recordOf = async (eventId: string) => {
      const [item] = await itemsOf(eventId);
      return items.find((i) => i.id === item?.id)?.provider_record;
    };
    expect(await recordOf(full)).toEqual({
      reference: ref,
      amount: { amount_minor: 8_700, currency: 'USD' },
      occurred_at: AT.toISOString(),
    });
    expect(await recordOf(bare)).toEqual({
      reference: null,
      amount: null,
      occurred_at: AT.toISOString(),
    });
    const [item] = await itemsOf(full);
    await close(item);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === item?.id,
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('needle');
    expect(JSON.stringify(appended)).not.toContain('needle');
  });

  describe('the staff close', () => {
    const opened = async () => {
      const eventId = await deliver({ subject: 'REFUND', providerReference: reference('re') });
      await sweepAfter(11);
      const [item] = await itemsOf(eventId);
      if (item === undefined) throw new Error('no item');
      return { eventId, item };
    };

    test('lists the item with neither a payment nor a payout, closes it once with an audit row, and moves nothing else', async () => {
      const { eventId, item } = await opened();
      const listed = async () =>
        (await app.queries.listReconciliationItems('OPEN')).items.find((i) => i.id === item.id);
      expect(await listed()).toMatchObject({
        kind: 'UNMATCHED_REFUND',
        payment_id: null,
        payout_id: null,
        version: 1,
      });
      const before = await money();
      const count = appended.length;
      const closed = await close(item);
      expect(closed.data).toEqual({
        reconciliation_item: {
          id: item.id,
          kind: 'UNMATCHED_REFUND',
          status: 'RESOLVED',
          resolved_by_user_id: STAFF,
          resolved_at: world.now.toISOString(),
          version: 2,
        },
      });
      expect(await listed()).toBeUndefined();
      expect(await money()).toEqual(before);
      expect(appended).toHaveLength(count);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === item.id,
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'payment.reconciliation-item.resolve',
        resource_type: 'reconciliation_item',
        reason: 'a refund made by hand at the provider',
        before_summary: { status: 'OPEN', version: 1 },
        after_summary: {
          status: 'RESOLVED',
          version: 2,
          reconciliation_kind: 'UNMATCHED_REFUND',
        },
      });
      // the provider's own identifiers are never in it
      expect(JSON.stringify(audit[0])).not.toContain(eventId);
      await sweepAfter(60);
      expect(await itemsOf(eventId)).toHaveLength(1);
    });

    test('refuses no reason, another version, an unknown item and a second close; two at once close it once', async () => {
      const { item } = await opened();
      for (const reason of [undefined, '', '   ']) {
        expect((await appRejection(close(item, { reason }))).code).toBe('COMMERCE_REQUEST_INVALID');
      }
      // (the route refuses a request with no version: `commerce-routes.integration.test.ts`)
      expect((await appRejection(close({ ...item, version: 2 }))).code).toBe('VERSION_CONFLICT');
      expect((await appRejection(close({ id: randomUUID(), version: 1 }))).code).toBe(
        'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
      );
      const both = await Promise.allSettled([close(item), close(item)]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await appRejection(close({ ...item, version: 2 }))).toMatchObject({
        code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        details: { reason: 'RESOLVED' },
      });
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === item.id,
      );
      expect(audit).toHaveLength(1);
    });

    test('refuses an item of a payment, and an item with no payment of any other kind', async () => {
      const job = seedJob(world);
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const payment = (
        await inTx((tx) =>
          app.commands.createPayment(tx, {
            actor: person(job.payerUserId),
            workOrderId: job.workOrderId,
          }),
        )
      ).data.payment;
      for (const input of [
        { kind: 'PROVIDER_OUTCOME_UNKNOWN', paymentId: payment.id },
        { kind: 'UNMATCHED_REFUND', paymentId: payment.id },
        { kind: 'PROVIDER_OUTCOME_UNKNOWN' },
      ]) {
        const item = await inTx((tx) =>
          reconciliationRepository.createReconciliationItem(tx, {
            ...input,
            difference: usd(0n),
            detectedAt: world.now,
          }),
        );
        expect(await appRejection(close(item))).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
          details: { reason: 'NOT_UNMATCHED' },
        });
      }
    });
  });
});
