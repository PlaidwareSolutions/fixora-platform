import { randomUUID } from 'node:crypto';

import { PROVIDER_OUTCOME_UNKNOWN } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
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
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  type TestApplication,
  type World,
  composeFor,
  followUpOf,
  newWorld,
  person,
  racedDatabase,
  seedJob,
  seedProfile,
  usd,
} from '../commands/application.test-support.js';

const PART = usd(5_000n);

/**
 * A query shows a payment as of one moment (`one-moment.ts`): the provider's answer is committed between two
 * statements of one read. PostgreSQL, scripted provider; every amount is a test value.
 */
describe('a payment is read as of one moment', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: TestApplication;
  let job: Job;
  let id: string;
  /** The provider's reference of the hold and of its charge. */
  let charge: string;

  const HOLDS = /FROM commerce\.payment_authorizations/;
  const viewer = () => ({ kind: 'payer', userId: job.payerUserId }) as const;
  const over = (database: Database) => composeFor(database, world, fake.providers).queries;

  /** Runs `work` once, just before the first statement that matches, outside the reader's transaction; `after` before each later one. */
  function between(
    statement: RegExp,
    work: () => Promise<unknown>,
    after: () => Promise<unknown> = () => Promise.resolve(),
    database: Database = handle.db(),
  ) {
    let begin: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const done = begun.then(work);
    let reads = 0;
    return {
      queries: over(
        racedDatabase(database, statement, async () => {
          reads += 1;
          if (reads > 1) return after();
          begin();
          return done;
        }),
      ),
      reads: () => reads,
    };
  }

  /** The payer asked for a hold, and the provider has not been asked yet. */
  async function asked(status: 'SUCCEEDED' | 'DECLINED' | 'UNCLEAR' | 'LOST'): Promise<FollowUp> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const created = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    id = created.data.payment.id;
    const hold = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: created.data.payment.version,
        paymentMethodReference: 'pm_first',
      }),
    );
    fake.scripts.authorize.script(
      status === 'LOST'
        ? scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize')
        : status === 'UNCLEAR'
          ? answer('SUCCEEDED', charge, PART) // a hold of another amount than asked
          : answer(status),
    );
    return followUpOf(hold);
  }
  const answer = (status: 'SUCCEEDED' | 'DECLINED', reference = charge, amount = job.price) =>
    succeed({
      status,
      providerReference: reference,
      amount: status === 'SUCCEEDED' ? amount : null,
      occurredAt: new Date(),
    } as never);
  /** The hold is charged, and a refund of a part of it is asked for. */
  async function refundAsked(): Promise<{
    readonly refundId: string;
    /** The provider's reference of the refund. */
    readonly reference: string;
    readonly followUp: FollowUp;
  }> {
    await app.providerCalls.advance(await asked('SUCCEEDED'));
    const version = async () => (await app.queries.getPayment(viewer(), id)).version;
    const staff = { actor: person(STAFF), paymentId: id, reason: 'for the test' };
    let expectedVersion = await version();
    const charged = await inTx((tx) =>
      app.commands.capturePayment(tx, { ...staff, expectedVersion }),
    );
    fake.scripts.capture.script(answer('SUCCEEDED'));
    await app.providerCalls.advance(followUpOf(charged));
    expectedVersion = await version();
    const refund = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        ...staff,
        amount: { amount_minor: Number(PART.amountMinor), currency: 'USD' },
        expectedVersion,
      }),
    );
    const reference = `re_${randomUUID()}`;
    fake.scripts.refund.script(answer('SUCCEEDED', reference, PART));
    const refundId = (await app.queries.getPayment(viewer(), id)).refunds[0]?.id ?? '';
    return { refundId, reference, followUp: followUpOf(refund) };
  }

  beforeEach(() => {
    world = newWorld();
    world.now = new Date();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider({ raisesHolds: false });
    app = composeFor(handle.db(), world, fake.providers);
    job = seedJob(world);
    charge = `pi_${randomUUID()}`;
  });

  test('the payer: the hold is recorded during the read, and the answer is all from after it', async () => {
    const followUp = await asked('SUCCEEDED');
    const raced = between(HOLDS, () => app.providerCalls.advance(followUp));
    const seen = await raced.queries.getPayment(viewer(), id);
    expect(seen).toMatchObject({ state: 'AUTHORIZED', requests: [{ status: 'RESOLVED' }] });
    expect(seen.authorizations).toHaveLength(1);
    expect(seen).toEqual(await app.queries.getPayment(viewer(), id));
  });

  test('a decline during the read is a decline, not a payment that a person checks', async () => {
    const followUp = await asked('DECLINED');
    const raced = between(HOLDS, () => app.providerCalls.advance(followUp));
    expect(await raced.queries.getPayment(viewer(), id)).toMatchObject({
      state: 'AUTH_FAILED',
      authorizations: [],
      requests: [{ status: 'RESOLVED' }],
    });
  });

  test('staff: the same, with what the provider answered', async () => {
    const followUp = await asked('SUCCEEDED');
    const raced = between(HOLDS, () => app.providerCalls.advance(followUp));
    const seen = await raced.queries.getPaymentAsStaff(id);
    expect(seen).toMatchObject({ state: 'AUTHORIZED', intents: [{ resolution: 'APPLIED' }] });
    expect(seen).toEqual(await app.queries.getPaymentAsStaff(id));
  });

  // the page says "a person is checking" for a payment that waits while none of its requests does (`status.ts`)
  test.each([
    ['is unclear: a person is checking', 'UNCLEAR', 'RESOLVED'],
    ['is lost: the request still waits', 'LOST', 'WAITING'],
  ] as const)('the payer: the answer comes during the read and %s', async (_name, how, status) => {
    const followUp = await asked(how);
    // the requests were read before it, and the payment itself does not move
    const raced = between(/FROM commerce\.kept_hold_decisions/, () =>
      app.providerCalls.advance(followUp),
    );
    const seen = await raced.queries.getPayment(viewer(), id);
    expect(seen).toMatchObject({
      state: 'AUTHORIZATION_PENDING',
      version: 2,
      requests: [{ status }],
    });
    expect(seen).toEqual(await app.queries.getPayment(viewer(), id));
  });

  test('staff: the answer is lost during the read: the request and its item tell the same', async () => {
    const followUp = await asked('LOST');
    // the payment does not move then: only its request and an item do
    const raced = between(/FROM commerce\.reconciliation_items/, () =>
      app.providerCalls.advance(followUp),
    );
    const seen = await raced.queries.getPaymentAsStaff(id);
    expect(seen).toMatchObject({ state: 'AUTHORIZATION_PENDING', version: 2 });
    expect(seen).toEqual(await app.queries.getPaymentAsStaff(id));
  });

  test('staff: an item that moves neither the payment nor a request is shown too', async () => {
    await app.providerCalls.advance(await asked('SUCCEEDED'));
    const itemId = randomUUID();
    const open = () =>
      handle.inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.reconciliation_items (id, kind, payment_id, currency, difference_minor, detected_at)
           VALUES ($1, 'PROVIDER_ANSWER_CONFLICT', $2, 'USD', 0, now())`,
          [itemId, id],
        ),
      );
    // opened after the items were listed, before the subjects of the items are read
    const raced = between(/FROM commerce\.disputes/, open);
    const seen = await raced.queries.getPaymentAsStaff(id);
    expect(seen.reconciliation_items.map((item) => item.id)).toEqual([itemId]);
  });

  test('the status: a new hold is made during the read, and version and offer are of one moment', async () => {
    await app.providerCalls.advance(await asked('SUCCEEDED'));
    world.now = new Date(world.now.getTime() + 1_000);
    const more = usd(20_000n);
    approveChange(world, job, more);
    const { payment } = await app.queries.getPaymentStatus(viewer(), job.workOrderId);
    const raise = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: payment?.version,
        scopeVersionId: world.scopes.get(job.workOrderId)?.current?.scopeVersionId,
      }),
    );
    fake.scripts.replaceAuthorization.script(answer('SUCCEEDED', `pi_${randomUUID()}`, more));
    const order: string[] = [];
    const raced = between(
      /FROM commerce\.provider_call_intents/,
      () => app.providerCalls.advance(followUpOf(raise)),
      () => Promise.resolve(order.push('read')),
    );
    const scopeOf = world.scopes.get.bind(world.scopes);
    world.scopes.get = (key) => {
      order.push('price');
      return scopeOf(key);
    };
    const seen = await raced.queries.getPaymentStatus(viewer(), job.workOrderId);
    world.scopes.get = scopeOf;
    // another domain is never asked under the payment's lock: only before the first read
    expect(order).toContain('read');
    expect(order.lastIndexOf('price')).toBeLessThan(order.indexOf('read'));
    expect(seen.payment).toMatchObject({ hold_raise: null, hold_replacement: null });
    expect(seen).toEqual(await app.queries.getPaymentStatus(viewer(), job.workOrderId));
  });

  test('one refund: paid during the read, and shown as paid', async () => {
    const { refundId, followUp } = await refundAsked();
    const raced = between(/FROM commerce\.provider_call_intents/, () =>
      app.providerCalls.advance(followUp),
    );
    const seen = await raced.queries.getRefund(viewer(), id, refundId);
    expect(seen).toEqual(await app.queries.getRefund(viewer(), id, refundId));
    expect(seen).toMatchObject({ status: 'COMPLETED' });
  });

  test('it moves again during the second read: that one waits, so the second read is the last', async () => {
    const followUp = await asked('SUCCEEDED');
    const order: string[] = [];
    let next: Promise<unknown> | undefined;
    /** Until the other write waits for the lock of a payment, or went through because nothing held it. */
    const waitsOrMoved = async (): Promise<void> => {
      for (;;) {
        if (order.includes('moved')) return;
        const { rows } = await inTx((tx) =>
          tx.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                AND wait_event_type = 'Lock' AND query LIKE 'UPDATE commerce.payments SET version%'`,
          ),
        );
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    // Read to its end is where the transaction is about to commit. Its commit frees the lock, and from there on the
    // two answers of the database reach this process in any order
    const db = handle.db();
    const ending: Database = {
      ...db,
      transaction: (work) =>
        db.transaction(async (tx) => {
          const result = await work(tx);
          order.push('read');
          return result;
        }),
    };
    const raced = between(
      /FROM commerce\.kept_hold_decisions/,
      () => app.providerCalls.advance(followUp),
      async () => {
        next ??= handle
          .inTx((tx) =>
            tx.query('UPDATE commerce.payments SET version = version + 1 WHERE id = $1', [id]),
          )
          .then(() => order.push('moved'));
        await waitsOrMoved();
      },
      ending,
    );
    const seen = await raced.queries.getPayment(viewer(), id);
    await next;
    expect(order).toEqual(['read', 'moved']);
    expect(seen).toMatchObject({ state: 'AUTHORIZED', requests: [{ status: 'RESOLVED' }] });
    expect((await app.queries.getPayment(viewer(), id)).version).toBe(seen.version + 1);
  });

  /** A refund is recorded as paid; `reported` is the provider's report that this very refund failed. */
  async function refundPaid() {
    const { refundId, reference, followUp } = await refundAsked();
    await app.providerCalls.advance(followUp);
    const reported = async () => {
      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: 'REFUND',
          outcome: 'DECLINED',
          providerReference: reference,
          amount: null,
          operationId: null,
          occurredAt: new Date(),
        }),
      );
      await inTx(async (tx) => {
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
        await app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        );
      });
    };
    return { refundId, reported };
  }

  test('staff: a report that a paid refund failed comes during the read: its alert and the refund tell the same', async () => {
    const { refundId, reported } = await refundPaid();
    // after the refunds were judged, before the rest of the page is read
    const raced = between(/FROM commerce\.disputes/, reported);
    const seen = await raced.queries.getPaymentAsStaff(id);
    expect(seen.reconciliation_items).toMatchObject([{ status: 'OPEN' }]);
    expect(seen.refunds).toMatchObject([{ id: refundId, in_question: true }]);
    expect(seen).toEqual(await app.queries.getPaymentAsStaff(id));
  });

  /** The database, with every statement that a query sends to it. */
  function counted() {
    const sent: { readonly sql: string; readonly params: string }[] = [];
    const database = handle.db();
    const counting: Database = {
      ...database,
      transaction: (work) =>
        database.transaction((tx) =>
          work({
            ...tx,
            query: (sql: string, params?: readonly unknown[]) => {
              sent.push({ sql: sql.trimStart(), params: JSON.stringify(params ?? []) });
              return tx.query(sql, params as never);
            },
          }),
        ),
    };
    return { counting, sent };
  }

  test('staff: the page asks the database for nothing twice, but for the look at its end whether something moved', async () => {
    await app.providerCalls.advance((await refundAsked()).followUp);
    const { counting, sent } = counted();
    const seen = await over(counting).getPaymentAsStaff(id);
    expect(seen.refunds).toHaveLength(1);
    const again = sent.filter(
      ({ sql, params }, at) =>
        sent.findIndex((one) => one.sql === sql && one.params === params) !== at,
    );
    const looks = ['payments', 'provider_call_intents', 'reconciliation_items'];
    expect(again).toHaveLength(looks.length);
    looks.forEach((table, at) => {
      expect(again[at]?.sql).toContain(`FROM commerce.${table}`);
    });
    // and that look is the very last thing it does
    expect(sent.slice(-3)).toEqual(again);
  });

  test('nothing moves: one read, and no lock', async () => {
    await app.providerCalls.advance(await asked('SUCCEEDED'));
    const { counting, sent } = counted();
    await over(counting).getPayment(viewer(), id);
    const statements = sent.map(({ sql }) => sql);
    expect(
      statements.filter((sql) => sql.includes('FROM commerce.kept_hold_decisions')),
    ).toHaveLength(1);
    expect(statements.filter((sql) => sql.includes('FOR UPDATE'))).toEqual([]);
  });

  test('somebody else learns nothing, also while the payment moves', async () => {
    const followUp = await asked('SUCCEEDED');
    const raced = between(HOLDS, () => app.providerCalls.advance(followUp));
    const stranger = { kind: 'payer', userId: randomUUID() } as const;
    expect((await appRejection(raced.queries.getPayment(stranger, id))).code).toBe(
      (await appRejection(app.queries.getPayment(viewer(), randomUUID()))).code,
    );
    expect(raced.reads()).toBe(1);
  });
});
