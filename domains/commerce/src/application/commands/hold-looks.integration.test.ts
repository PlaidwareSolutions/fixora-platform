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
import { readPaymentWebhook, registerPaymentProviders } from '@fixora/platform-payments';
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

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import { HOLD_VALIDITY_MS } from '../../domain/state-machines/payment-operations.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type TestApplication,
  type World,
  approveChange,
  closeAlert,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/repositories.js';
import { whileWaiting } from './waiting-request.test-support.js';
import { HOLD_ENDS_SOON_NOTICE_MS, WATCH_CARD_HOLDS_SETTINGS } from './hold-looks.js';

/**
 * G-COM-006-1: a card hold ends at the provider after some days. Staff are told once before, and once when it ended,
 * on a real PostgreSQL with the scripted provider.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NEW_TOTAL = usd(20_000n);

describe('G-COM-006-1: a card hold that ends before it is charged', () => {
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
  let hold: string;
  let madeAt: Date;
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  const compose = (raisesHolds = false) => {
    fake = createScriptedPaymentProvider({ raisesHolds });
    app = composeFor(handle.db(), world, fake.providers, { outbox });
  };
  const at = (ms: number) => new Date(madeAt.getTime() + ms);
  const reads = () => fake.scripts.getPaymentStatus;
  const answered = (reference: string, amount: Money) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: reference,
      amount,
      occurredAt: world.now,
    });
  const held = (endsAt?: Date) =>
    succeed({
      found: false as const,
      holdStands: true as const,
      ...(endsAt === undefined ? {} : { holdEndsAt: endsAt }),
    });
  const shown = (status: 'SUCCEEDED' | 'DECLINED') =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status,
      providerReference: hold,
      amount: status === 'SUCCEEDED' ? job.price : null,
      occurredAt: world.now,
    });
  const ended = () => shown('DECLINED');
  const silent = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus');
  /** One run of the check at that time after the hold was made; `answers` are what the provider shows in it. */
  const watch = async (ms: number, ...answers: readonly unknown[]) => {
    world.now = at(ms);
    for (const answer of answers) reads().script(answer as never);
    const { outcomes } = await app.jobs.watchCardHolds({ now: at(ms) });
    return outcomes;
  };
  const staffView = () => app.queries.getPaymentAsStaff(id);
  const items = async () =>
    (await staffView()).reconciliation_items.map((i) => `${i.kind}:${i.status}`);
  const page = async () => {
    const { payment } = await app.queries.getPaymentStatus(
      { kind: 'payer', userId: job.payerUserId },
      job.workOrderId,
    );
    if (payment === null) throw new Error('the job has a payment');
    return payment;
  };
  const seen = () => app.queries.getPayment({ kind: 'payer', userId: job.payerUserId }, id);
  const closeItem = async (kind: string) => {
    const item = (await staffView()).reconciliation_items.find((i) => i.kind === kind);
    return inTx((tx) =>
      closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId: id,
        reconciliationItemId: item?.id,
        reason: 'the homeowner knows',
        expectedVersion: item?.version,
      }),
    );
  };

  async function newPayment(): Promise<string> {
    const made = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return made.data.payment.id;
  }
  async function holdCard(paymentId: string): Promise<string> {
    const reference = `pi_${randomUUID()}`;
    const { version } = await app.queries.getPaymentAsStaff(paymentId);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    fake.scripts.authorize.script(answered(reference, job.price));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return reference;
  }
  async function askCharge(): Promise<FollowUp> {
    const { version } = await staffView();
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    );
  }
  async function charge(): Promise<void> {
    const ask = await askCharge();
    fake.scripts.capture.script(answered(hold, job.price));
    expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
  }
  /** The homeowner asks for a hold of what is approved now. */
  async function askNewHold(answer: { script: (value: never) => void }, reference: string) {
    const { version } = await page();
    const asked = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId: id,
        expectedVersion: version,
        scopeVersionId: world.scopes.get(job.workOrderId)?.current?.scopeVersionId,
      }),
    );
    const price = world.scopes.get(job.workOrderId)?.current?.total ?? job.price;
    answer.script(answered(reference, price) as never);
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  }

  /** A job whose approved price is held on the card, from now on the one that these helpers mean. */
  async function newHold(): Promise<void> {
    job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    id = await newPayment();
    hold = await holdCard(id);
  }

  beforeEach(async () => {
    // the holds of the tests before this one are not looked at any more
    await inTx((tx) =>
      tx.query(
        `UPDATE commerce.payments SET state = 'VOID_PENDING'
          WHERE state IN ('AUTHORIZED', 'CAPTURE_PENDING')`,
      ),
    );
    world = newWorld();
    world.now = new Date();
    madeAt = world.now;
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    appended = [];
    compose();
    await newHold();
    appended.length = 0;
  });

  test('looked at once a day: told 24 hours before the end that the provider names, and once more after it', async () => {
    const end = at(7 * DAY);
    expect(await watch(HOUR, held(end))).toEqual({ hold_held: 1 });
    expect(await watch(DAY)).toEqual({});
    expect(await watch(DAY + 2 * HOUR, held(end))).toEqual({ hold_held: 1 });
    expect(await watch(6 * DAY - 1, held(end))).toEqual({ hold_held: 1 });
    expect(await items()).toEqual([]);
    // the notice is due, although the last look was a moment ago
    expect(await watch(6 * DAY, held(end))).toEqual({ hold_ends_soon_told: 1 });
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN']);
    expect(await watch(6 * DAY + HOUR)).toEqual({});
    expect(await watch(7 * DAY - 1)).toEqual({});
    // and so is its end
    expect(await watch(7 * DAY, held(end))).toEqual({ hold_lapsed_told: 1 });
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN', 'HOLD_LAPSED:OPEN']);
    expect(await watch(30 * DAY)).toEqual({});
    const told = (kind: string): object => ({
      event_type: 'fixora.commerce.reconciliation_exception_created',
      event_version: 2,
      payload: { kind, payment_id: id },
    });
    expect(appended).toHaveLength(2);
    expect(appended).toMatchObject([told('HOLD_ENDS_SOON'), told('HOLD_LAPSED')]);
    expect(reads().callCount).toBe(5);
    expect((await staffView()).state).toBe('AUTHORIZED');
  });

  test('the numbers: a day before, a look a day, again after an hour, four days and 18 hours', () => {
    expect(HOLD_ENDS_SOON_NOTICE_MS).toBe(DAY);
    expect(WATCH_CARD_HOLDS_SETTINGS).toEqual({
      everyMs: DAY,
      retryMs: HOUR,
      shortestMs: 4 * DAY + 18 * HOUR,
      tellAfterMs: 2 * DAY,
      batch: 50,
    });
  });

  test('closed by one person, neither alert comes back', async () => {
    const end = at(7 * DAY);
    await watch(6 * DAY, held(end));
    await closeItem('HOLD_ENDS_SOON');
    expect(await watch(6 * DAY + 23 * HOUR)).toEqual({});
    await watch(7 * DAY, held(end));
    await closeItem('HOLD_LAPSED');
    expect(await watch(9 * DAY)).toEqual({});
    expect(await items()).toEqual(['HOLD_ENDS_SOON:RESOLVED', 'HOLD_LAPSED:RESOLVED']);
  });

  test('first learned when the end is near, or past: told at once, and only what is true', async () => {
    expect(await watch(HOUR, held(at(20 * HOUR)))).toEqual({ hold_ends_soon_told: 1 });
    expect(await watch(21 * HOUR, ended())).toEqual({ hold_lapsed_told: 1 });
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN', 'HOLD_LAPSED:OPEN']);
  });

  test('cancelled at the provider before its time: found by the next look of the day', async () => {
    await watch(HOUR, held(at(7 * DAY)));
    expect(await watch(DAY + HOUR + 1, ended())).toEqual({ hold_lapsed_told: 1 });
    expect(await items()).toEqual(['HOLD_LAPSED:OPEN']);
  });

  test('two runs at once: each alert once', async () => {
    const both = async (ms: number, answer: () => unknown) => {
      world.now = at(ms);
      reads().script(answer() as never, answer() as never);
      const runs = await Promise.all([
        app.jobs.watchCardHolds({ now: at(ms) }),
        app.jobs.watchCardHolds({ now: at(ms) }),
      ]);
      return runs.map((run) => run.outcomes);
    };
    const end = at(7 * DAY);
    await both(6 * DAY, () => held(end));
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN']);
    reads().reset();
    await both(7 * DAY, () => held(end));
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN', 'HOLD_LAPSED:OPEN']);
  });

  describe('the provider names no end', () => {
    const shortest = WATCH_CARD_HOLDS_SETTINGS.shortestMs;

    test('staff are told by the shortest time it documents, and never that the hold ended', async () => {
      await watch(3 * DAY + 17 * HOUR, held());
      expect(await watch(shortest - DAY - 1)).toEqual({});
      expect(await watch(shortest - DAY, held())).toEqual({ hold_ends_soon_told: 1 });
      expect(await watch(shortest + DAY, held())).toEqual({ hold_held: 1 });
      expect(await watch(9 * DAY, held())).toEqual({ hold_held: 1 });
      expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN']);
      expect(await watch(11 * DAY, ended())).toEqual({ hold_lapsed_told: 1 });
    });

    test('a time it named before still counts', async () => {
      await watch(HOUR, held(at(7 * DAY)));
      expect(await watch(shortest, held())).toEqual({ hold_held: 1 });
      expect(await watch(6 * DAY, held())).toEqual({ hold_ends_soon_told: 1 });
    });
  });

  describe('the provider does not show it', () => {
    test.each([
      ['no answer', silent],
      ['a refusal', () => scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus')],
      ['nothing found', () => succeed({ found: false as const })],
    ])(
      '%s: nothing is said of the hold, and it is asked again an hour later',
      async (_n, answer) => {
        await watch(6 * DAY, held(at(7 * DAY)));
        expect(await watch(7 * DAY + HOUR, answer())).toEqual({ hold_not_shown: 1 });
        expect(await watch(7 * DAY + HOUR + 59 * 60_000)).toEqual({});
        expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN']);
        expect(await watch(7 * DAY + 2 * HOUR + 1, held(at(7 * DAY)))).toEqual({
          hold_lapsed_told: 1,
        });
      },
    );

    test('near its end, silence does not hold back the notice of an end that was named', async () => {
      await watch(HOUR, held(at(7 * DAY)));
      expect(await watch(6 * DAY + HOUR, silent())).toMatchObject({ hold_ends_soon_told: 1 });
    });

    test('counted for the alert about the check after two days, until it is shown', async () => {
      expect(await watch(HOUR, silent())).toEqual({ hold_not_shown: 1 });
      expect(await watch(2 * DAY, silent())).toEqual({ hold_not_shown: 1 });
      expect(await watch(2 * DAY + 2 * HOUR, silent())).toEqual({
        hold_not_shown: 1,
        holds_not_shown: 1,
      });
      expect(await watch(2 * DAY + 4 * HOUR, held(at(7 * DAY)))).toEqual({ hold_held: 1 });
    });
  });

  describe('no alert when nothing is lost', () => {
    test('charged, also when a look saw the charge before Fixora had its answer', async () => {
      const ask = await askCharge();
      const { gateway, payouts } = fake.providers;
      const meanwhile = composeFor(
        handle.db(),
        world,
        registerPaymentProviders({
          gateway: Object.freeze({
            ...gateway,
            capture: async (...args: Parameters<typeof gateway.capture>) => {
              expect(await watch(6 * DAY, shown('SUCCEEDED'))).toEqual({ hold_charged: 1 });
              return gateway.capture(...args);
            },
          }),
          payouts,
        }),
        { outbox },
      );
      fake.scripts.capture.script(answered(hold, job.price));
      expect(await meanwhile.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      expect((await staffView()).state).toBe('CAPTURED');
      expect(await watch(8 * DAY)).toEqual({});
      expect(await items()).toEqual([]);
    });

    test('charged, or replaced, while the provider answered: what it said before is not used', async () => {
      const { gateway, payouts } = fake.providers;
      const during = (act: () => Promise<unknown>) =>
        composeFor(
          handle.db(),
          world,
          registerPaymentProviders({
            gateway: Object.freeze({
              ...gateway,
              getPaymentStatus: async (...args: Parameters<typeof gateway.getPaymentStatus>) => {
                const answer = await gateway.getPaymentStatus(...args);
                await act();
                return answer;
              },
            }),
            payouts,
          }),
          { outbox },
        );
      world.now = at(6 * DAY);
      reads().script(held(at(7 * DAY)));
      const { outcomes } = await during(charge).jobs.watchCardHolds({ now: at(6 * DAY) });
      expect(outcomes).toEqual({ hold_moved: 1 });
      expect(await items()).toEqual([]);

      await newHold();
      approveChange(world, job, NEW_TOTAL);
      reads().script(held(at(7 * DAY)));
      const replaced = during(() =>
        askNewHold(fake.scripts.replaceAuthorization, `pi_${randomUUID()}`),
      );
      expect((await replaced.jobs.watchCardHolds({ now: at(6 * DAY) })).outcomes).toEqual({
        hold_moved: 1,
      });
      expect(await items()).toEqual([]);
    });

    test('freed at the same moment: the look waits for the payment, and tells nobody', async () => {
      world.now = at(6 * DAY);
      reads().script(held(at(7 * DAY)));
      const { late } = await whileWaiting(inTx, {
        lock: (tx) => paymentRepository.lockPayment(tx, id),
        late: () => app.jobs.watchCardHolds({ now: at(6 * DAY) }),
        waitsIn: "query LIKE '%commerce.payments%'",
        write: (tx) =>
          tx.query("UPDATE commerce.payments SET state = 'VOID_PENDING' WHERE id = $1", [id]),
      });
      expect((await late).outcomes).toEqual({ hold_moved: 1 });
      expect(await items()).toEqual([]);
    });

    test('being freed: it is not looked at', async () => {
      await inTx((tx) =>
        tx.query("UPDATE commerce.payments SET state = 'VOID_PENDING' WHERE id = $1", [id]),
      );
      expect(await watch(8 * DAY)).toEqual({});
    });

    test('said to be charged by a report: two people settle that, and its own item tells them', async () => {
      const eventId = `evt_${randomUUID()}`;
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: hold,
          amount: job.price,
          occurredAt: madeAt,
        }),
      );
      await inTx(async (tx) => {
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
        await app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        );
      });
      await watch(8 * DAY, ended());
      expect((await items()).filter((i) => i.startsWith('HOLD_'))).toEqual([]);
    });

    test('replaced: the hold in its place counts, with a time of its own', async () => {
      await watch(HOUR, held(at(7 * DAY)));
      approveChange(world, job, NEW_TOTAL);
      world.now = at(5 * DAY);
      const next = `pi_${randomUUID()}`;
      await askNewHold(fake.scripts.replaceAuthorization, next);
      expect(await watch(6 * DAY, held(at(12 * DAY)))).toEqual({ hold_held: 1 });
      expect(fake.sentInputs('getPaymentStatus').at(-1)).toMatchObject({ providerReference: next });
      expect(await items()).toEqual([]);
      expect(await watch(11 * DAY, held(at(12 * DAY)))).toEqual({ hold_ends_soon_told: 1 });
    });
  });

  describe('the provider shows a charge that Fixora never asked for', () => {
    const CONFLICT = 'PROVIDER_ANSWER_CONFLICT:OPEN';
    /** Two people look at the provider: one asks, another one confirms what it showed. */
    const readByTwo = async (answer: unknown, of = 'AuthorizePayment') => {
      const { version, intents } = await staffView();
      const operationId = intents.find(
        (i) => i.command === of && i.provider_answer.status !== 'NOT_ASKED',
      )?.operation_id;
      const asked = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          operationId,
          action: 'READ',
          reason: 'was the card charged',
          expectedVersion: version,
        }),
      );
      reads().script(answer as never);
      await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
      const after = await staffView();
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: id,
          operationId,
          action: 'CONFIRM',
          providerReadId: after.intents.find((i) => i.operation_id === operationId)?.provider_read
            ?.id,
          reason: 'the provider shows it so',
          expectedVersion: after.version,
        }),
      );
    };

    test.each([
      ['no end was named', undefined, 8],
      ['its named end passed', 4, 5],
    ])(
      '%s: one item for staff, and neither "nothing was charged" nor a second hold or charge',
      async (_n, endsOn, day) => {
        await watch(HOUR, held(endsOn === undefined ? undefined : at(endsOn * DAY)));
        expect(await watch(day * DAY, shown('SUCCEEDED'))).toEqual({ hold_charged_told: 1 });
        expect(await items()).toEqual([CONFLICT]);
        expect(appended).toHaveLength(1);
        for (const view of [await staffView(), await seen()]) {
          expect(view).toMatchObject({ state: 'AUTHORIZED', charge_in_doubt: true });
          expect(view).not.toHaveProperty('hold_ended');
        }
        expect(await page()).toMatchObject({ hold_replacement: null });
        // one after the other: a request started early can be refused before anybody waits for it
        for (const again of [
          () => askNewHold(fake.scripts.replaceAuthorization, 'pi_no'),
          () => askCharge(),
        ]) {
          expect((await appRejection(again())).details).toMatchObject({
            precondition: 'CHARGE_REPORTED',
          });
        }
        // looked at once more the next day: the item that is open says it already
        await watch((day + 1) * DAY + 1, shown('SUCCEEDED'));
        expect(await items()).toEqual([CONFLICT]);
        expect(appended).toHaveLength(1);
      },
    );

    test('the answer to a charge was lost: its own item is the only one, and its check records the charge', async () => {
      const ask = await askCharge();
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(ask);
      expect(await items()).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
      expect(await watch(DAY, shown('SUCCEEDED'))).toEqual({ hold_charged: 1 });
      expect(await items()).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
      await readByTwo(shown('SUCCEEDED'), 'CapturePayment');
      expect((await staffView()).state).toBe('CAPTURED');
      expect(await items()).toEqual(['PROVIDER_OUTCOME_UNKNOWN:RESOLVED']);
    });

    describe('after a declined charge', () => {
      const decline = async () => {
        const ask = await askCharge();
        fake.scripts.capture.script(
          succeed({
            status: 'DECLINED' as const,
            providerReference: hold,
            amount: null,
            occurredAt: world.now,
          }),
        );
        await app.providerCalls.advance(ask);
        expect(await items()).toEqual(['PROVIDER_DECLINED:OPEN']);
      };
      const askAgain = async () => {
        const { version } = await staffView();
        return inTx((tx) =>
          app.commands.retryDeclinedCapture(tx, {
            actor: person(STAFF),
            paymentId: id,
            expectedVersion: version,
            reason: 'the bank says it is fine now',
          }),
        );
      };

      test('it is not tried again; the item of the decline stays, alone, until two people recorded the charge', async () => {
        await decline();
        expect(await watch(DAY, shown('SUCCEEDED'))).toEqual({ hold_charged: 1 });
        expect((await appRejection(askAgain())).details).toMatchObject({
          precondition: 'CHARGE_REPORTED',
        });
        expect(fake.scripts.capture.callCount).toBe(1);
        // nobody can click away the only thing that shows it
        expect((await appRejection(closeItem('PROVIDER_DECLINED'))).details).toEqual({
          reason: 'REQUEST_STUCK',
        });
        expect(await items()).toEqual(['PROVIDER_DECLINED:OPEN']);
        await readByTwo(shown('SUCCEEDED'), 'CapturePayment');
        expect((await staffView()).state).toBe('CAPTURED');
        // the second is the step itself: it asked for the other person, and that person's word closed it
        expect((await items()).sort()).toEqual([
          'CONFIRMATION_REQUIRED:RESOLVED',
          'PROVIDER_DECLINED:RESOLVED',
        ]);
      });

      test('seen between the second try and its call: nothing is sent, and one item is open for staff', async () => {
        await decline();
        const again = followUpOf(await askAgain());
        expect(await items()).toEqual(['PROVIDER_DECLINED:RESOLVED']);
        await watch(DAY, shown('SUCCEEDED'));
        await app.providerCalls.advance(again);
        expect(fake.scripts.capture.callCount).toBe(1);
        const open = (await staffView()).reconciliation_items.filter((i) => i.status === 'OPEN');
        expect(open.map((item) => item.kind)).toEqual(['PROVIDER_CALL_NOT_SENT']);
        expect((await appRejection(closeItem(open[0]?.kind ?? ''))).details).toEqual({
          reason: 'REQUEST_STUCK',
        });
        // from there two people record the charge, by a look at the request that was sent
        await readByTwo(shown('SUCCEEDED'), 'CapturePayment');
        expect((await staffView()).state).toBe('CAPTURED');
        expect((await items()).filter((i) => i.endsWith(':OPEN'))).toEqual([]);
      });
    });

    test('two people found that false: it counts no more, and the end is told although a look saw it before', async () => {
      await watch(DAY, shown('SUCCEEDED'));
      expect(await watch(2 * DAY + 1, ended())).toEqual({ hold_ended: 1 });
      expect(await items()).toEqual([CONFLICT]);
      await readByTwo(succeed({ found: false as const, holdStands: true as const }));
      expect(await staffView()).toMatchObject({ state: 'AUTHORIZED', charge_in_doubt: false });
      expect(await items()).toEqual(['PROVIDER_ANSWER_CONFLICT:RESOLVED']);
      // a silent look proves nothing, also when the notice of an end would be due
      expect(await watch(4 * DAY, silent())).toEqual({ hold_not_shown: 1 });
      expect((await items()).filter((i) => i.startsWith('HOLD_'))).toEqual([]);
      expect(await watch(4 * DAY + HOUR + 1, ended())).toEqual({ hold_lapsed_told: 1 });
      expect(await watch(9 * DAY)).toEqual({});
    });

    test('shown again after they found it false: staff are told anew', async () => {
      await watch(DAY, shown('SUCCEEDED'));
      await readByTwo(succeed({ found: false as const, holdStands: true as const }));
      expect(await watch(2 * DAY + 1, shown('SUCCEEDED'))).toEqual({ hold_charged_told: 1 });
      expect(await staffView()).toMatchObject({ charge_in_doubt: true });
      expect((await items()).sort()).toEqual([CONFLICT, 'PROVIDER_ANSWER_CONFLICT:RESOLVED']);
    });
  });

  test('a raise does not make a hold last longer: the end and the notice stay those of the hold', async () => {
    compose(true);
    await watch(HOUR, held(at(7 * DAY)));
    await watch(6 * DAY, held(at(7 * DAY)));
    approveChange(world, job, NEW_TOTAL);
    await askNewHold(fake.scripts.adjustAuthorization, hold);
    expect((await staffView()).authorizations).toHaveLength(2);
    expect(await watch(6 * DAY + HOUR)).toEqual({});
    expect(await watch(7 * DAY, held(at(7 * DAY)))).toEqual({ hold_lapsed_told: 1 });
    expect(await items()).toEqual(['HOLD_ENDS_SOON:OPEN', 'HOLD_LAPSED:OPEN']);
  });

  test('an open notice stops nothing: the card is charged', async () => {
    await watch(6 * DAY, held(at(7 * DAY)));
    await charge();
    expect((await staffView()).state).toBe('CAPTURED');
  });

  test('an open notice stops no second try after a decline', async () => {
    await watch(6 * DAY, held(at(7 * DAY)));
    const ask = await askCharge();
    fake.scripts.capture.script(
      succeed({
        status: 'DECLINED' as const,
        providerReference: hold,
        amount: null,
        occurredAt: world.now,
      }),
    );
    await app.providerCalls.advance(ask);
    expect((await items()).sort()).toEqual(['HOLD_ENDS_SOON:OPEN', 'PROVIDER_DECLINED:OPEN']);
    const { version } = await staffView();
    const again = await inTx((tx) =>
      app.commands.retryDeclinedCapture(tx, {
        actor: person(STAFF),
        paymentId: id,
        expectedVersion: version,
        reason: 'the bank says it is fine now',
      }),
    );
    fake.scripts.capture.script(answered(hold, job.price));
    expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({ kind: 'APPLIED' });
    expect((await staffView()).state).toBe('CAPTURED');
  });

  describe('what follows from the end', () => {
    test('the homeowner reads that it ended, and may ask for a new hold sooner than after seven days', async () => {
      await watch(HOUR, held(at(5 * DAY)));
      expect(await seen()).not.toHaveProperty('hold_ended');
      world.now = at(5 * DAY);
      expect(await page()).toMatchObject({
        state: 'AUTHORIZED',
        hold_replacement: { reason: 'HOLD_RAN_OUT', both_holds_may_show: false },
      });
      expect(await seen()).toMatchObject({ state: 'AUTHORIZED', hold_ended: true });
      expect(await staffView()).toMatchObject({ hold_ended: true });
      const next = `pi_${randomUUID()}`;
      await askNewHold(fake.scripts.replaceAuthorization, next);
      expect(await page()).toMatchObject({ hold_replacement: null });
      expect(await seen()).not.toHaveProperty('hold_ended');
    });

    test.each([
      ['shown without an end', held],
      ['never shown', silent],
    ])(
      '%s, after seven days: a new hold may be asked for, and nobody is told that the old one is gone',
      async (_n, answer) => {
        await watch(HOUR, answer());
        world.now = at(HOLD_VALIDITY_MS);
        expect(await page()).toMatchObject({
          hold_replacement: {
            reason: 'HOLD_RAN_OUT',
            standing: 'NEEDED',
            both_holds_may_show: true,
          },
        });
        expect(await seen()).not.toHaveProperty('hold_ended');
        expect(await staffView()).not.toHaveProperty('hold_ended');
      },
    );

    test('kept longer than seven days: it still stands, and no second one is made', async () => {
      await watch(HOUR, held(at(9 * DAY)));
      world.now = at(8 * DAY);
      expect(await page()).toMatchObject({ hold_replacement: null });
      expect(await seen()).not.toHaveProperty('hold_ended');
      const again = askNewHold(fake.scripts.replaceAuthorization, 'pi_never');
      expect((await appRejection(again)).code).toMatch(/^COMMERCE_/);
      expect(fake.scripts.replaceAuthorization.callCount).toBe(0);
      expect((await staffView()).authorizations).toHaveLength(1);
    });

    /** The charge was asked for and never sent; its last alert may end the payment once the hold is over. */
    const neverSent = async () => {
      const ask = await askCharge();
      const view = world.scopes.get(job.workOrderId);
      if (view === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, { ...view, workOrderState: 'CANCELLED' });
      await app.providerCalls.advance(ask);
      world.scopes.set(job.workOrderId, view);
      expect(fake.scripts.capture.callCount).toBe(0);
      const open = (await staffView()).reconciliation_items.filter((i) => i.status === 'OPEN');
      expect(open).toHaveLength(1);
      return open[0]?.kind ?? '';
    };
    const stays = async (kind: string) => {
      expect((await appRejection(closeItem(kind))).details).toEqual({ reason: 'REQUEST_STUCK' });
      expect((await staffView()).state).toBe('CAPTURE_PENDING');
    };

    test('a charge never sent: a hold kept longer than seven days cannot be joined by a second one', async () => {
      await watch(HOUR, held(at(9 * DAY)));
      const kind = await neverSent();
      world.now = at(HOLD_VALIDITY_MS + HOUR);
      await stays(kind);
      world.now = at(9 * DAY);
      await closeItem(kind);
      expect((await staffView()).state).toBe('AUTH_FAILED');
      expect(await holdCard(await newPayment())).not.toBe(hold);
    });

    test('a charge never sent: shown as charged, the payment does not end, and one more item says so', async () => {
      const kind = await neverSent();
      expect(await watch(HOLD_VALIDITY_MS + HOUR, shown('SUCCEEDED'))).toEqual({
        hold_charged_told: 1,
      });
      expect((await items()).sort()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN', `${kind}:OPEN`]);
      await stays(kind);
    });

    test('a charge never sent: a hold said to end sooner still waits for the seven days', async () => {
      await watch(HOUR, held(at(5 * DAY)));
      const kind = await neverSent();
      world.now = at(6 * DAY);
      await stays(kind);
      await watch(HOLD_VALIDITY_MS, ended());
      // the open alert about the end of the hold does not count as one about the charge
      expect(await items()).toContain('HOLD_LAPSED:OPEN');
      await closeItem(kind);
      expect((await staffView()).state).toBe('AUTH_FAILED');
    });
  });
});
