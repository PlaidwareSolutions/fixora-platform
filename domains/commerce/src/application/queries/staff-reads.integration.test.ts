import { randomUUID } from 'node:crypto';

import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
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
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  STAFF,
  type World,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from '../commands/application.test-support.js';
import { providerAnswerOf } from './provider-answer.js';

/**
 * FIX-OPSW-008, the server reads: what the provider answered to each request of a payment, and the
 * open reconciliation items, on a real PostgreSQL with the scripted provider. Every amount is a test
 * value. The payout half is in `payouts.integration.test.ts`.
 */
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const PRICE = 12_550n;

describe('FIX-OPSW-008: the staff payment reads', () => {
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
    fake = createScriptedPaymentProvider();
    app = composeFor(handle.db(), world, fake.providers);
  });

  /** A payment whose authorization is recorded and not yet sent. */
  async function asked(): Promise<{ paymentId: string; followUp: FollowUp }> {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    const created = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const { payment } = created.data;
    const result = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return { paymentId: payment.id, followUp: followUpOf(result) };
  }
  const answerOf = async (paymentId: string) =>
    (await app.queries.getPaymentAsStaff(paymentId)).intents.map((i) => i.provider_answer);
  const plain = (status: string) => ({ status, amount: null, needs_confirmation: false });

  describe('provider_answer', () => {
    test('a request nobody sent yet is NOT_ASKED, and one being sent is IN_PROGRESS', async () => {
      const { paymentId, followUp } = await asked();
      expect(await answerOf(paymentId)).toEqual([plain('NOT_ASKED')]);
      // the view is read from inside the provider call, so the call is really running
      const during: unknown[] = [];
      const watched = registerPaymentProviders({
        payouts: fake.payouts,
        gateway: {
          ...fake.gateway,
          authorize: async (input, context) => {
            during.push(...(await answerOf(paymentId)));
            return fake.gateway.authorize(input, context);
          },
        },
      });
      fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
      await composeFor(handle.db(), world, watched).providerCalls.advance(followUp);
      expect(during).toEqual([plain('IN_PROGRESS')]);
      expect(await answerOf(paymentId)).toEqual([plain('UNKNOWN')]);
    });

    test.each([
      ['DECLINED', 'DECLINED', null],
      ['SUCCEEDED', 'CONFIRMED', { amount_minor: 12_550, currency: 'USD' }],
    ] as const)(
      'G-COM-002-15: an early report (%s) is no answer while the call itself still runs; it is one when the call says so, or when its time is over',
      async (status, outcome, amount) => {
        const { paymentId, followUp } = await asked();
        const reference = `pi_needle_${randomUUID().slice(0, 8)}`;
        const during: unknown[] = [];
        const watched = registerPaymentProviders({
          payouts: fake.payouts,
          gateway: {
            ...fake.gateway,
            authorize: async (input, context) => {
              const verified = await verifiedPaymentWebhook(
                `evt_${randomUUID()}`,
                paymentWebhookData({
                  subject: 'AUTHORIZATION',
                  outcome,
                  providerReference: reference,
                  amount: usd(PRICE),
                  operationId: followUp.operationId,
                  occurredAt: PROVIDER_TIME,
                }),
              );
              const delivery = await inTx(async (tx) => {
                const read = await readPaymentWebhook(tx, verified, fake.providers.provider);
                await app.providerWebhooks.record(tx, read);
                return read;
              });
              expect(await settleCallFromWebhook(handle.db(), delivery)).toBe('SETTLED');
              during.push(...(await answerOf(paymentId)));
              // the time in which the call may still answer is over
              await inTx((tx) => lapseTestPaymentCall(tx, followUp.operationId));
              during.push(...(await answerOf(paymentId)));
              return fake.gateway.authorize(input, context);
            },
          },
        });
        fake.scripts.authorize.script(
          succeed({
            status,
            providerReference: reference,
            amount: usd(PRICE),
            occurredAt: PROVIDER_TIME,
          }),
        );
        await composeFor(handle.db(), world, watched).providerCalls.advance(followUp);
        const said = { status: outcome, amount, needs_confirmation: false };
        expect(during).toEqual([plain('IN_PROGRESS'), said]);
        expect(await answerOf(paymentId)).toEqual([said]);
      },
    );

    test.each([
      ['UNKNOWN', scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize')],
      ['NOT_APPLIED', scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize')],
      ['NOT_APPLIED', scriptedFailure(PROVIDER_REJECTED, 'authorize')],
      [
        'PENDING',
        succeed({
          status: 'PENDING' as const,
          providerReference: 'pi_needle_pending',
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      ],
      [
        'DECLINED',
        succeed({
          status: 'DECLINED' as const,
          providerReference: 'pi_needle_declined',
          amount: usd(PRICE),
          occurredAt: PROVIDER_TIME,
        }),
      ],
    ] as const)('%s is said as itself, with no amount and no reference', async (status, script) => {
      const { paymentId, followUp } = await asked();
      fake.scripts.authorize.script(script);
      await app.providerCalls.advance({ ...followUp, paymentMethodReference: 'pm_test_1' });
      expect(await answerOf(paymentId)).toEqual([plain(status)]);
      expect(JSON.stringify(await app.queries.getPaymentAsStaff(paymentId))).not.toMatch(
        /needle|pm_test|acct_|PROVIDER_REJECTED/,
      );
    });

    test('the ordinary answer is CONFIRMED with its amount and needs nobody', async () => {
      const { paymentId, followUp } = await asked();
      fake.scripts.authorize.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: 'pi_needle_1',
          amount: usd(PRICE),
          occurredAt: PROVIDER_TIME,
        }),
      );
      await app.providerCalls.advance(followUp);
      const view = await app.queries.getPaymentAsStaff(paymentId);
      expect(view.intents[0]?.provider_answer).toEqual({
        status: 'CONFIRMED',
        amount: { amount_minor: 12_550, currency: 'USD' },
        needs_confirmation: false,
      });
      expect(view.payouts).toEqual([]);
      expect(view.payouts_truncated).toBe(false);
      expect(JSON.stringify(view)).not.toMatch(/needle/);
    });

    test('a lost answer found by a read is CONFIRMED and says that a person must confirm it, while the item keeps its first kind', async () => {
      const { paymentId, followUp } = await asked();
      fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
      await app.providerCalls.advance(followUp);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'AUTHORIZATION',
          status: 'SUCCEEDED',
          providerReference: 'pi_needle_2',
          amount: usd(PRICE),
          occurredAt: PROVIDER_TIME,
        }),
      );
      const { version } = await app.queries.getPaymentAsStaff(paymentId);
      const read = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId,
          operationId: followUp.operationId,
          action: 'READ',
          reason: 'the authorization answer was lost',
          expectedVersion: version,
        }),
      );
      await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      const view = await app.queries.getPaymentAsStaff(paymentId);
      expect(view.state).toBe('AUTHORIZATION_PENDING');
      expect(view.reconciliation_items[0]?.kind).toBe('PROVIDER_OUTCOME_UNKNOWN');
      // the same kind as a lost customer record, and not about one (G-OPSW-008-8)
      expect(view.reconciliation_items[0]?.about).toBe('PAYMENT');
      expect(view.intents[0]?.provider_answer).toEqual({
        status: 'CONFIRMED',
        amount: { amount_minor: 12_550, currency: 'USD' },
        needs_confirmation: true,
      });

      // the person confirms it: nobody has to confirm it any more
      const confirmed = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId,
          operationId: followUp.operationId,
          action: 'CONFIRM',
          reason: 'the provider record shows the hold',
          expectedVersion: view.version,
        }),
      );
      expect(confirmed.data.result).toBe('APPLIED');
      const after = (await app.queries.getPaymentAsStaff(paymentId)).intents[0];
      expect(after?.resolution).toBe('APPLIED');
      expect(after?.provider_answer).toEqual({
        status: 'CONFIRMED',
        amount: { amount_minor: 12_550, currency: 'USD' },
        needs_confirmation: false,
      });
    });

    test.each([
      ['lower', 7_550n],
      ['higher', 17_550n],
    ])(
      'a success the provider reports with a %s amount is UNKNOWN, never CONFIRMED',
      async (_, reported) => {
        const { paymentId, followUp } = await asked();
        fake.scripts.authorize.script(
          succeed({
            status: 'SUCCEEDED',
            providerReference: 'pi_needle_other_amount',
            amount: usd(reported),
            occurredAt: PROVIDER_TIME,
          }),
        );
        await app.providerCalls.advance(followUp);
        const view = await app.queries.getPaymentAsStaff(paymentId);
        // Commerce refused it, and the view must not say otherwise
        expect(view.state).toBe('AUTHORIZATION_PENDING');
        expect(view.reconciliation_items.map((i) => i.kind)).toEqual(['PROVIDER_FACT_REFUSED']);
        expect(view.intents[0]?.provider_answer).toEqual(plain('UNKNOWN'));
      },
    );

    test('a recorded call of another request is never shown as this request’s answer', async () => {
      const { followUp } = await asked();
      fake.scripts.authorize.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: 'pi_needle_3',
          amount: usd(PRICE),
          occurredAt: PROVIDER_TIME,
        }),
      );
      await app.providerCalls.advance(followUp);
      const ask = { operationId: followUp.operationId, operation: 'authorize' as const };
      const of = (change: object) =>
        inTx((tx) =>
          providerAnswerOf(tx, { ...ask, amount: usd(PRICE), resolved: true, ...change }),
        );
      expect((await of({})).status).toBe('CONFIRMED');
      expect(await of({ amount: usd(PRICE + 1n) })).toEqual(plain('UNKNOWN'));
      expect(await of({ operation: 'capture' })).toEqual(plain('UNKNOWN'));
    });
  });

  describe('the open reconciliation items', () => {
    const item = (minute: number, about: { paymentId?: string } = {}) =>
      inTx((tx) =>
        reconciliationRepository.createReconciliationItem(tx, {
          kind: 'TEST_ITEM',
          difference: usd(-5n),
          // before every other suite's items, so that these come first
          detectedAt: new Date(Date.UTC(2020, 0, 1, 0, minute)),
          ...about,
        }),
      );
    const resolve = (id: string, version: number) =>
      inTx((tx) =>
        reconciliationRepository.resolveReconciliationItem(tx, {
          id,
          version,
          resolvedByUserId: STAFF,
          resolvedAt: new Date(),
        }),
      );

    test('oldest first, with the payment or with neither id, and no resolved item', async () => {
      const { paymentId } = await asked();
      const second = await item(2, { paymentId });
      const first = await item(1);
      const closed = await item(0);
      await resolve(closed.id, closed.version);
      const { items } = await app.queries.listReconciliationItems('OPEN');
      expect(items.map((i) => i.id).slice(0, 2)).toEqual([first.id, second.id]);
      expect(items[0]).toEqual({
        id: first.id,
        kind: 'TEST_ITEM',
        status: 'OPEN',
        difference: { amount_minor: -5, currency: 'USD' },
        detected_at: '2020-01-01T00:01:00.000Z',
        version: 1,
        payment_id: null,
        payout_id: null,
        payee_organization_id: null,
        unreadable_events: [],
        unreadable_events_total: 0,
        provider_record: null,
        record_held: false,
      });
      expect(items[1]?.payment_id).toBe(paymentId);
      expect(items.some((i) => i.id === closed.id)).toBe(false);
      await resolve(first.id, first.version);
      await resolve(second.id, second.version);
    });

    test('at most 50, and it says when more exist', async () => {
      // this suite's own open items are all counted, whatever the tests before left open
      const open = async () => {
        const { rows } = await inTx((tx) =>
          tx.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM commerce.reconciliation_items WHERE status = 'OPEN'",
          ),
        );
        return rows[0]?.n ?? 0;
      };
      const made = [];
      while ((await open()) < 50) made.push(await item(10 + made.length));
      const full = await app.queries.listReconciliationItems('OPEN');
      expect([full.items.length, full.truncated]).toEqual([50, false]);
      made.push(await item(9));
      const over = await app.queries.listReconciliationItems('OPEN');
      expect([over.items.length, over.truncated]).toEqual([50, true]);
      for (const one of made) await resolve(one.id, one.version);
    });

    type Page = Awaited<ReturnType<typeof app.queries.listReconciliationItems>>;
    /** Every page from the first one; `between` runs after each page that is not the last. */
    const pages = async (between: (page: Page) => Promise<void> = () => Promise.resolve()) => {
      const read: Page[] = [await app.queries.listReconciliationItems('OPEN')];
      for (let last = read[0]; last !== undefined && last.next_after !== null;) {
        await between(last);
        last = await app.queries.listReconciliationItems('OPEN', last.next_after);
        read.push(last);
      }
      return read;
    };
    const idsOf = (read: readonly Page[]) => read.flatMap((page) => page.items.map((i) => i.id));
    const openIds = async () =>
      (
        await inTx((tx) =>
          tx.query<{ id: string }>(
            "SELECT id FROM commerce.reconciliation_items WHERE status = 'OPEN' ORDER BY detected_at, id",
          ),
        )
      ).rows.map(({ id }) => id);
    /** Makes items until `count` are open. */
    const fillTo = async (count: number, minute: (n: number) => number) => {
      const made = [];
      for (let n = (await openIds()).length; n < count; n += 1) made.push(await item(minute(n)));
      return made;
    };

    test.each([
      [50, [50]],
      [51, [50, 1]],
      [100, [50, 50]],
      [123, [50, 50, 23]],
    ])('%i open items: every one on exactly one page, oldest first', async (count, sizes) => {
      const made = await fillTo(count, (n) => 10 + n);
      const read = await pages();
      expect(read.map((page) => page.items.length)).toEqual(sizes);
      expect(read.map((page) => page.truncated)).toEqual(sizes.map((_, n) => n < sizes.length - 1));
      expect(idsOf(read)).toEqual(await openIds());
      for (const one of made) await resolve(one.id, one.version);
    });

    test('items of the same moment keep one order, also across the end of a page', async () => {
      const made = await fillTo(120, () => 5);
      expect(made.length).toBeGreaterThan(100);
      const read = await pages();
      expect(idsOf(read)).toEqual(await openIds());
      expect(new Set(idsOf(read)).size).toBe(120);
      for (const one of made) await resolve(one.id, one.version);
    });

    test('items that close between two pages, the last one shown too, make no other one skipped or shown twice', async () => {
      const made = new Map((await fillTo(130, () => 5)).map((one) => [one.id, one]));
      const all = await openIds();
      const closed: string[] = [];
      const read = await pages(async (page) => {
        // the first and the last that were shown, and the next one, which nobody has seen yet
        const end = all.indexOf(page.next_after ?? '');
        for (const id of [page.items[0]?.id, page.next_after, all[end + 1]]) {
          const one = made.get(id ?? '');
          if (one === undefined) continue;
          closed.push(one.id);
          await resolve(one.id, one.version);
          made.delete(one.id);
        }
      });
      expect(closed.length).toBeGreaterThanOrEqual(4);
      const shown = idsOf(read);
      expect(new Set(shown).size).toBe(shown.length);
      // all that is still open was shown, in its order
      const still = new Set(await openIds());
      expect(shown.filter((id) => still.has(id))).toEqual([...still]);
      for (const one of made.values()) await resolve(one.id, one.version);
    });

    test.each([null, '', 'x', randomUUID().toUpperCase(), randomUUID(), ['x']])(
      'a page that starts nowhere is refused, never answered as the end: %s',
      async (after) => {
        const refused = await appRejection(app.queries.listReconciliationItems('OPEN', after));
        expect(refused.code).toBe('COMMERCE_REQUEST_INVALID');
        expect(refused.details).toEqual({ fields: ['after'] });
      },
    );

    test.each([undefined, null, '', 'open', 'RESOLVED', ['OPEN']])(
      'any other status is refused: %s',
      async (status) => {
        const refused = await appRejection(app.queries.listReconciliationItems(status));
        expect(refused.code).toBe('COMMERCE_REQUEST_INVALID');
        expect(refused.details).toEqual({ fields: ['status'] });
      },
    );
  });
});
