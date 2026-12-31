import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { type HoldListItem, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  keepLateTestAnswer,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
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
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  clockWasAhead,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * G-COM-005-15 (FIX-COM-005 box 4): no single hold can be asked about. Two different ones were named for one
 * request, one was reported without a reference, or the provider reported another one that names no request. One
 * person reads every hold of the homeowner since the request, another one confirms that all of them are gone, and
 * only then does the payment end. Real PostgreSQL, scripted provider, test amounts and references only.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
const WINDOW = 23 * 3_600;
const NOT_FOUND = succeed({ found: false as const, nothingTaken: true });

interface Asked {
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  readonly second: string;
  readonly ask: FollowUp;
}

describe('G-COM-005-15: every hold of a request is gone', () => {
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
  const openItems = async (of: Asked) =>
    (await paymentOf(of.id)).reconciliation_items.filter((i) => i.status === 'OPEN');
  const newHold = () => `pi_${randomUUID().slice(0, 12)}`;
  const wrong = (of: Asked) => usd(of.job.price.amountMinor - 1n);
  const answer = (reference: string, amount: Money) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: reference,
      amount,
      occurredAt: AT,
    });

  async function askHold(job: Job): Promise<Asked> {
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
        scopeVersionId: job.scopeVersionId,
      }),
    );
    return { job, id: payment.id, hold: newHold(), second: newHold(), ask: followUpOf(asked) };
  }
  async function asked(): Promise<Asked> {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    return askHold(job);
  }

  async function report(
    of: Asked,
    over: {
      readonly subject?: 'AUTHORIZATION' | 'CAPTURE' | 'DISPUTE';
      readonly reference?: string | null;
      readonly amount?: Money | null;
      /** The report names no request of Fixora. */
      readonly stray?: true;
    } = {},
    first: (tx: Transaction) => Promise<unknown> = () => Promise.resolve(),
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const reference = over.reference === undefined ? of.hold : over.reference;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: over.subject ?? 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference:
          over.subject === 'DISPUTE' ? `dp_${randomUUID().slice(0, 12)}` : reference,
        ...(over.subject === 'DISPUTE'
          ? { dispute: { stage: 'OPENED' as const, disputedReference: reference } }
          : {}),
        amount: over.amount === undefined ? wrong(of) : over.amount,
        occurredAt: AT,
        ...(over.stray === true || (over.subject ?? 'AUTHORIZATION') !== 'AUTHORIZATION'
          ? {}
          : { operationId: of.ask.operationId }),
      }),
    );
    await inTx(async (tx) => {
      await first(tx);
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      await app.providerWebhooks.record(tx, delivery);
    });
  }

  /** The provider answered with a hold of another amount. */
  async function wronglyHeld(): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(answer(of.hold, wrong(of)));
    await app.providerCalls.advance(of.ask);
    return of;
  }
  async function lostAnswer(): Promise<Asked> {
    const of = await asked();
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await app.providerCalls.advance(of.ask);
    return of;
  }
  /** One hold in the answer, another one in the report. */
  async function twoHolds(): Promise<Asked> {
    const of = await wronglyHeld();
    await report(of, { reference: of.second });
    return of;
  }
  async function twoReports(): Promise<Asked> {
    const of = await lostAnswer();
    await report(of);
    await report(of, { reference: of.second });
    return of;
  }
  async function withoutReference(): Promise<Asked> {
    const of = await lostAnswer();
    await report(of, { reference: null });
    return of;
  }
  async function strayBeside(): Promise<Asked> {
    const of = await wronglyHeld();
    await report(of, { reference: of.second, stray: true });
    return of;
  }

  const shown = (of: Asked, reference: string, over: Partial<HoldListItem> = {}): HoldListItem => ({
    providerReference: reference,
    operationId: of.ask.operationId,
    gone: true,
    ...over,
  });
  const bothGone = (of: Asked) => [shown(of, of.hold), shown(of, of.second)];
  const age = (of: Asked, seconds = WINDOW + 1) =>
    inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));

  async function reconcile(
    of: Asked,
    action: 'READ' | 'CONFIRM' | 'CONFIRM_NOT_TAKEN',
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
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  }
  /** One person's question about every hold; `null`: the list is not to be asked for. */
  async function look(of: Asked, holds: readonly HoldListItem[] | object | null, actor = STAFF) {
    const sent = fake.scripts.authorize.callCount;
    const before = fake.scripts.listHolds.callCount;
    // an open request, or its one known hold, is asked about first
    fake.scripts.getPaymentStatus.script(NOT_FOUND);
    if (holds !== null) {
      fake.scripts.listHolds.script(
        (Array.isArray(holds) ? succeed({ complete: true as const, holds }) : holds) as never,
      );
    }
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', actor)), {
      resolverUserId: actor,
    });
    expect(fake.scripts.listHolds.callCount).toBe(before + (holds === null ? 0 : 1));
    expect(fake.scripts.authorize.callCount).toBe(sent);
    return (await requestOf(of)).not_taken?.read ?? null;
  }
  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(
      of,
      'CONFIRM_NOT_TAKEN',
      actor,
      (await requestOf(of)).not_taken?.read?.id ?? randomUUID(),
    );
  /** A refusal writes nothing. */
  async function refusal(of: Asked, act: () => Promise<unknown>) {
    const before = await paymentOf(of.id);
    const error = await appRejection(act());
    expect(await paymentOf(of.id)).toEqual(before);
    expect(before.state).toBe('AUTHORIZATION_PENDING');
    return (error.details as { reason?: string } | undefined)?.reason ?? error.code;
  }

  test.each<readonly [string, () => Promise<Asked>, (of: Asked) => readonly HoldListItem[]]>([
    ['two holds, in the answer and in a report', twoHolds, bothGone],
    ['two holds, both in reports after a lost answer', twoReports, bothGone],
    ['a hold reported without a reference', withoutReference, (of) => [shown(of, of.hold)]],
    [
      'a hold reported without a reference and an amount',
      async () => {
        const of = await wronglyHeld();
        await report(of, { reference: null, amount: null });
        return of;
      },
      (of) => [shown(of, of.hold)],
    ],
  ])(
    '%s: one person reads, another confirms, and a new card works',
    async (_name, arrange, holds) => {
      const of = await arrange();
      // it may still arrive
      expect(await look(of, null)).toBeNull();
      expect((await requestOf(of)).not_taken).toMatchObject({ every_hold: true });
      await age(of);
      expect(await look(of, holds(of))).toMatchObject({
        nothing_taken: true,
        hold_gone: true,
        read_by_user_id: STAFF,
      });
      expect(fake.sentInputs('listHolds')).toEqual([
        {
          customerReference: expect.any(String) as unknown,
          notBefore: expect.any(Date) as unknown,
        },
      ]);
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
      expect(await refusal(of, () => confirm(of, STAFF))).toBe('SECOND_PERSON_NEEDED');
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });

      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect((await requestOf(of)).not_taken_at).not.toBeNull();
      expect(await openItems(of)).toEqual([]);
      const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm-not-taken',
      );
      expect(audited).toMatchObject([
        { after_summary: { read_by_user_id: STAFF, hold_gone: true } },
      ]);
      const next = await askHold(of.job);
      fake.scripts.authorize.script(answer(next.hold, next.job.price));
      expect(await app.providerCalls.advance(next.ask)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(next.id)).state).toBe('AUTHORIZED');
    },
  );

  test.each<readonly [string, (of: Asked) => readonly HoldListItem[] | object]>([
    [
      'one of the two still stands',
      (of) => [shown(of, of.hold), shown(of, of.second, { gone: false })],
    ],
    ['one of the two is not in the list', (of) => [shown(of, of.hold)]],
    ['the list is empty', () => []],
    [
      'a third one carries the number and still stands',
      (of) => [...bothGone(of), shown(of, 'pi_third', { gone: false })],
    ],
    [
      'one names no request, although it is gone',
      (of) => [...bothGone(of), shown(of, 'pi_third', { operationId: null })],
    ],
    [
      'one names a request that Fixora does not know',
      (of) => [...bothGone(of), shown(of, 'pi_third', { operationId: randomUUID() })],
    ],
    [
      'one names something that is no number of Fixora',
      (of) => [...bothGone(of), shown(of, 'pi_third', { operationId: 'x' })],
    ],
    ['the list was not read to its end', () => succeed({ complete: false as const })],
    ['the provider does not answer', () => scriptedFailure(PROVIDER_UNAVAILABLE, 'listHolds')],
    [
      'the answer cannot be read',
      (of) => succeed({ complete: true, holds: [shown(of, of.hold), shown(of, of.hold)] }),
    ],
  ])('%s: that proves nothing', async (_name, holds) => {
    const of = await twoHolds();
    await age(of);
    expect(await look(of, holds(of))).toMatchObject({ nothing_taken: false, hold_gone: false });
    expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
  });

  test('a hold without a reference that the list does not show either proves nothing', async () => {
    const of = await withoutReference();
    await age(of);
    expect(await look(of, [])).toMatchObject({ nothing_taken: false });
    expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
  });

  test('a hold of another job of the same homeowner does not count, whatever it shows', async () => {
    const of = await twoHolds();
    const other = await asked();
    await age(of);
    const theirs = shown(other, other.hold, { gone: false });
    expect(await look(of, [...bothGone(of), theirs])).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
  });

  test('a read from the time in which the request may still arrive does not count', async () => {
    const of = await twoHolds();
    await age(of);
    await look(of, bothGone(of));
    await age(of, -(WINDOW + 1));
    expect(await refusal(of, () => confirm(of))).toBe('TOO_EARLY');
  });

  test.each<readonly [string, (of: Asked) => Promise<unknown>, string]>([
    ['a hold of the request', (of) => report(of, { reference: of.second }), 'REPORT_DISAGREES'],
    ['a third hold', (of) => report(of, { reference: 'pi_third' }), 'REPORT_DISAGREES'],
    [
      'a hold that names no request',
      (of) => report(of, { reference: `pi_${randomUUID().slice(0, 8)}`, stray: true }),
      'REPORT_DISAGREES',
    ],
    [
      'a charge of one of the two',
      (of) => report(of, { reference: of.second, subject: 'CAPTURE' }),
      // each is asked about by itself then
      'NOTHING_TO_CONFIRM',
    ],
    [
      'another answer of the request itself',
      (of) =>
        inTx((tx) =>
          keepLateTestAnswer(tx, of.ask.operationId, of.second, {
            amount: wrong(of),
            conflict: true,
          }),
        ),
      'REPORT_DISAGREES',
    ],
  ])('told of after the read, %s: refused', async (_name, news, reason) => {
    const of = await twoHolds();
    await age(of);
    expect(await look(of, bothGone(of))).toMatchObject({ nothing_taken: true });
    await news(of);
    expect(await refusal(of, () => confirm(of))).toBe(reason);
  });

  describe('one of the two was reported as charged: each is asked about by itself (ADR-0023 RH-16)', () => {
    const one = (status: 'SUCCEEDED' | 'DECLINED', reference: string, amount: Money | null) =>
      succeed({
        found: true,
        subject: 'CAPTURE',
        status,
        providerReference: reference,
        amount,
        occurredAt: AT,
      } as never);
    const gone = (reference: string) => one('DECLINED', reference, null);
    /** One person asks about the next hold; answers which one the provider was asked about. */
    const ask = async (of: Asked, answered: unknown, actor = STAFF) => {
      fake.scripts.getPaymentStatus.script(answered as never);
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', actor)), {
        resolverUserId: actor,
      });
      return (fake.sentInputs('getPaymentStatus').at(-1) as { readonly providerReference?: string })
        .providerReference;
    };
    const settle = async (of: Asked, answered: unknown) => {
      const about = await ask(of, answered);
      const read = (await requestOf(of)).provider_read?.id;
      expect(await refusal(of, () => reconcile(of, 'CONFIRM', STAFF, read))).toBe(
        'SECOND_PERSON_NEEDED',
      );
      await reconcile(of, 'CONFIRM', OTHER_STAFF, read);
      return about;
    };
    const chargeReported = async () => {
      const of = await twoHolds();
      await report(of, { reference: of.second, subject: 'CAPTURE' });
      await age(of);
      return of;
    };

    test('the charged one first; both are gone: the payment ends and a new card works', async () => {
      const of = await chargeReported();
      expect((await requestOf(of)).not_taken).toBeNull();
      expect((await paymentOf(of.id)).reported_charge).toMatchObject({
        operation_id: of.ask.operationId,
        holds_to_settle: 2,
      });
      expect(await settle(of, gone(of.second))).toBe(of.second);
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
      expect(await openItems(of)).not.toEqual([]);
      expect(await settle(of, gone(of.hold))).toBe(of.hold);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect(await openItems(of)).toEqual([]);
      const next = await askHold(of.job);
      fake.scripts.authorize.script(answer(next.hold, next.job.price));
      expect(await app.providerCalls.advance(next.ask)).toMatchObject({ kind: 'APPLIED' });
    });

    test('it was charged: that is recorded, and the other one is settled after it', async () => {
      const of = await chargeReported();
      await settle(of, one('SUCCEEDED', of.second, wrong(of)));
      expect(await paymentOf(of.id)).toMatchObject({
        state: 'CAPTURED',
        reported_charge: { holds_to_settle: 1 },
      });
      expect(await openItems(of)).toHaveLength(1);
      await ask(of, gone(of.hold));
      await reconcile(of, 'CONFIRM', OTHER_STAFF, (await requestOf(of)).provider_read?.id);
      expect(await openItems(of)).toEqual([]);
      expect(await paymentOf(of.id)).toMatchObject({ state: 'CAPTURED', reported_charge: null });
    });

    test('the other one was charged: gone first, then the charge', async () => {
      const of = await chargeReported();
      await settle(of, gone(of.second));
      await settle(of, one('SUCCEEDED', of.hold, wrong(of)));
      expect((await paymentOf(of.id)).state).toBe('CAPTURED');
      expect(await openItems(of)).toEqual([]);
    });

    test('a hold without a name was reported too: the homeowner’s whole list comes after both', async () => {
      const of = await twoHolds();
      await report(of, { reference: null });
      await report(of, { reference: of.second, subject: 'CAPTURE' });
      await age(of);
      await settle(of, gone(of.second));
      await settle(of, gone(of.hold));
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
      expect(await openItems(of)).not.toEqual([]);
      expect(await look(of, bothGone(of))).toMatchObject({ nothing_taken: true });
      await confirm(of);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect(await openItems(of)).toEqual([]);
    });
  });

  test('a newer read replaces the one a colleague looks at', async () => {
    const of = await twoHolds();
    await age(of);
    const first = await look(of, bothGone(of));
    await look(of, [shown(of, of.hold), shown(of, of.second, { gone: false })], OTHER_STAFF);
    expect(
      await refusal(of, () => reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, first?.id)),
    ).toBe('READ_REPLACED');
    expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
  });

  describe('another hold is reported that names no request', () => {
    test('one person’s look at the known hold no longer ends the payment', async () => {
      const of = await strayBeside();
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'DECLINED' as const,
          providerReference: of.hold,
          amount: null,
          occurredAt: AT,
        }),
      );
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      const read = (await requestOf(of)).provider_read;
      expect(read).toMatchObject({ found: 'DECLINED' });
      expect(await refusal(of, () => reconcile(of, 'CONFIRM', OTHER_STAFF, read?.id))).toBe(
        'REPORT_DISAGREES',
      );
    });

    test('it was somebody else’s: the list of this homeowner does not show it, and two people end the payment', async () => {
      const of = await strayBeside();
      await age(of);
      expect(await look(of, [shown(of, of.hold)])).toMatchObject({ nothing_taken: true });
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    });

    test('it is this homeowner’s: the payment does not end beside it', async () => {
      const of = await strayBeside();
      await age(of);
      const stray = shown(of, of.second, { operationId: null, gone: false });
      expect(await look(of, [shown(of, of.hold), stray])).toMatchObject({ nothing_taken: false });
      expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
    });

    test('a report that names only the known hold is no other hold', async () => {
      const of = await wronglyHeld();
      await report(of, { stray: true });
      expect((await requestOf(of)).not_taken).toBeNull();
    });
  });

  test('one hold that can be asked about is not served here', async () => {
    const of = await wronglyHeld();
    await age(of);
    expect((await requestOf(of)).not_taken).toBeNull();
  });

  /** The next card of the homeowner: asked for, and sent. */
  async function sendCard(job: Job) {
    const next = await askHold(job);
    fake.scripts.authorize.script(answer(next.hold, next.job.price));
    const outcome = await app.providerCalls.advance(next.ask);
    return { next, outcome };
  }
  async function cardWorks(of: Asked) {
    const { next, outcome } = await sendCard(of.job);
    expect(outcome).toMatchObject({ kind: 'APPLIED' });
    expect((await paymentOf(next.id)).state).toBe('AUTHORIZED');
  }
  const cardRefused = async (of: Asked) => {
    const sent = fake.scripts.authorize.callCount;
    expect(await appRejection(askHold(of.job))).toMatchObject({
      details: { precondition: expect.stringMatching(/^EARLIER_/) as unknown },
    });
    expect(fake.scripts.authorize.callCount).toBe(sent);
  };
  async function closeItems(of: Asked) {
    for (const item of await openItems(of)) {
      const { version } = item;
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(STAFF),
          paymentId: of.id,
          reconciliationItemId: item.id,
          reason: 'looked at the provider',
          expectedVersion: version,
        }),
      );
    }
  }
  const lookAtOne = async (of: Asked) => {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true as const,
        subject: 'CAPTURE' as const,
        status: 'DECLINED' as const,
        providerReference: of.hold,
        amount: null,
        occurredAt: AT,
      }),
    );
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    return (await requestOf(of)).provider_read?.id;
  };
  /** Two people saw that every hold in the list is gone, and the payment ended. */
  async function ended(of: Asked, holds: readonly HoldListItem[]): Promise<Asked> {
    await age(of);
    expect(await look(of, holds)).toMatchObject({ nothing_taken: true });
    await confirm(of);
    expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
    return of;
  }

  describe('something is told of a hold after the payment ended', () => {
    const ENDS: readonly (readonly [string, () => Promise<Asked>])[] = [
      [
        'two holds, in the answer and in a report',
        async () => {
          const of = await twoHolds();
          return ended(of, bothGone(of));
        },
      ],
      [
        'two holds, both in reports',
        async () => {
          const of = await twoReports();
          return ended(of, bothGone(of));
        },
      ],
      [
        'a hold without a reference',
        async () => {
          const of = await withoutReference();
          return ended(of, [shown(of, of.hold)]);
        },
      ],
      [
        'one hold, seen by one person',
        async () => {
          const of = await wronglyHeld();
          await reconcile(of, 'CONFIRM', STAFF, await lookAtOne(of));
          expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
          return of;
        },
      ],
    ];

    test.each(ENDS)(
      '%s: another hold stops the next card until a person closed the item about it',
      async (_name, end) => {
        const of = await end();
        await report(of, { reference: 'pi_third' });
        expect(await openItems(of)).toMatchObject([{ kind: 'PROVIDER_ANSWER_CONFLICT' }]);
        await cardRefused(of);
        // the same news once more is the same item
        await report(of, { reference: 'pi_third' });
        expect(await openItems(of)).toHaveLength(1);
        await closeItems(of);
        await cardWorks(of);
      },
    );

    test.each(ENDS)(
      '%s: a card that was asked for before the report is not sent',
      async (_name, end) => {
        const of = await end();
        const next = await askHold(of.job);
        const sent = fake.scripts.authorize.callCount;
        await report(of, { reference: 'pi_third' });
        await app.providerCalls.advance(next.ask);
        expect(fake.scripts.authorize.callCount).toBe(sent);
        expect((await paymentOf(next.id)).state).not.toBe('AUTHORIZED');
      },
    );

    test.each(ENDS)('%s: a hold without a reference stops it as well', async (_name, end) => {
      const of = await end();
      await report(of, { reference: null });
      expect(await openItems(of)).toHaveLength(1);
      await cardRefused(of);
      await closeItems(of);
      await cardWorks(of);
    });

    test.each(ENDS)(
      '%s: a late report of a hold that was seen gone stops nothing for good',
      async (_name, end) => {
        const of = await end();
        await report(of);
        expect(await openItems(of)).toHaveLength(1);
        await closeItems(of);
        await cardWorks(of);
      },
    );

    test('a late report of the second one stops nothing for good either', async () => {
      const of = await twoHolds();
      await ended(of, bothGone(of));
      await report(of, { reference: of.second });
      expect(await openItems(of)).toHaveLength(1);
      await closeItems(of);
      await cardWorks(of);
    });
  });

  test('a second report while a person closes the item about the first: that closing is refused, and the next one works', async () => {
    const of = await twoHolds();
    await ended(of, bothGone(of));
    await report(of, { reference: 'pi_third' });
    const [item] = await openItems(of);
    let close = (): void => undefined;
    let begun = (): void => undefined;
    const gate = new Promise<void>((resolve) => (close = resolve));
    const started = new Promise<void>((resolve) => (begun = resolve));
    const closing = inTx(async (tx) => {
      await tx.query('SELECT now()');
      begun();
      await gate;
      await closeAlert(app, tx, {
        actor: person(STAFF),
        paymentId: of.id,
        reconciliationItemId: item?.id,
        reason: 'looked at the provider',
        expectedVersion: item?.version,
      });
    });
    await started;
    await report(of, { reference: 'pi_fourth' });
    close();
    // nobody has looked at the second one: the item stays, and the person closes it once they have
    expect(await appRejection(closing)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await openItems(of)).toEqual([{ ...item, version: (item?.version ?? 0) + 1 }]);
    await cardRefused(of);
    await closeItems(of);
    await cardWorks(of);
  });

  test.each([
    ['another hold', 'pi_fourth', undefined],
    ['a hold without its name', null, undefined],
    ['the hold that was seen gone', undefined, undefined],
    ['a charge of that hold', undefined, 'CAPTURE'],
  ] as const)(
    '%s is reported after the person loaded the page: the old page closes nothing',
    async (_name, reference, subject) => {
      const of = await twoHolds();
      await ended(of, bothGone(of));
      await report(of, { reference: 'pi_third' });
      const [seen] = await openItems(of);
      await report(of, {
        ...(reference === undefined ? {} : { reference }),
        ...(subject === undefined ? {} : { subject }),
      });
      const close = () =>
        inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId: of.id,
            reconciliationItemId: seen?.id,
            reason: 'looked at the provider',
            expectedVersion: seen?.version,
          }),
        );
      expect(await appRejection(close())).toMatchObject({ code: 'VERSION_CONFLICT' });
      const now = await openItems(of);
      expect(now).toHaveLength(1);
      expect(now[0]).toMatchObject({ id: seen?.id, status: 'OPEN' });
      await cardRefused(of);
    },
  );

  test('the regular check looks at the same reports once more: that is no news, and the page still closes the item', async () => {
    const of = await twoHolds();
    await ended(of, bothGone(of));
    await report(of);
    await report(of);
    await report(of, { reference: 'pi_third' });
    await report(of, { subject: 'CAPTURE' });
    const before = await openItems(of);
    expect(before).toHaveLength(1);
    expect(before[0]?.version).toBe(4);
    const { facts } = await app.jobs.reconcileProviderFacts({
      now: new Date(world.now.getTime() + 60 * 60_000),
    });
    expect(JSON.stringify(facts)).toMatch(/[1-9]/);
    expect(await openItems(of)).toEqual(before);
  });

  describe('a hold that only the list showed', () => {
    const third = (of: Asked) => [...bothGone(of), shown(of, `${of.hold}_3`)];
    const NEWS = [
      ['a charge', 'CAPTURE'],
      ['a dispute', 'DISPUTE'],
    ] as const;

    test.each(NEWS)(
      '%s of it between the read and the confirmation: refused',
      async (_name, subject) => {
        const of = await twoHolds();
        await age(of);
        expect(await look(of, third(of))).toMatchObject({ nothing_taken: true });
        await report(of, { reference: `${of.hold}_3`, subject });
        expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
        // each of the three is asked about by itself now
        expect((await paymentOf(of.id)).reported_charge).toMatchObject({
          operation_id: of.ask.operationId,
          holds_to_settle: 3,
        });
      },
    );

    test.each(NEWS)(
      '%s of it after the payment ended stops the next card',
      async (_name, subject) => {
        const of = await twoHolds();
        await ended(of, third(of));
        await report(of, { reference: `${of.hold}_3`, subject });
        expect(await openItems(of)).toMatchObject([{ kind: 'PROVIDER_ANSWER_CONFLICT' }]);
        await cardRefused(of);
      },
    );

    test('a list that no longer shows it proves nothing', async () => {
      const of = await twoHolds();
      await age(of);
      await look(of, third(of));
      expect(await look(of, bothGone(of))).toMatchObject({ nothing_taken: false });
    });
  });

  test('a report whose transaction began before the read and is saved after it counts', async () => {
    const of = await twoHolds();
    await age(of);
    let save = (): void => undefined;
    let begun = (): void => undefined;
    const gate = new Promise<void>((resolve) => (save = resolve));
    const started = new Promise<void>((resolve) => (begun = resolve));
    const late = report(of, { reference: 'pi_third' }, async (tx) => {
      await tx.query('SELECT now()');
      begun();
      await gate;
    });
    await started;
    expect(await look(of, bothGone(of))).toMatchObject({ nothing_taken: true });
    save();
    await late;
    expect(await refusal(of, () => confirm(of))).toBe('REPORT_DISAGREES');
  });

  test.each([
    ['without a reference', { reference: null }],
    ['that names no request', { reference: 'pi_third', stray: true }],
  ] as const)(
    'G-COM-005-39: the clock is set back after the read, and then a hold %s is reported: it refuses the confirmation until a newer read',
    async (_name, told) => {
      const of = await twoHolds();
      await age(of);
      const old = await look(of, bothGone(of));
      expect(old).toMatchObject({ nothing_taken: true });
      await inTx((tx) => clockWasAhead(tx, of.id));
      await report(of, told);
      expect(await refusal(of, () => confirm(of))).toBe('REPORT_DISAGREES');
      const next = await look(of, bothGone(of));
      expect(next?.id).not.toBe(old?.id);
    },
  );

  describe('the answer is lost, and only a hold that names no request was reported', () => {
    const strayAfterLoss = async () => {
      const of = await lostAnswer();
      await report(of, { reference: of.second, stray: true });
      await age(of);
      // the question whether it ever arrived reads the provider's record once more
      fake.scripts.getPaymentStatus.script(NOT_FOUND);
      return of;
    };

    test('the list of the homeowner does not show it: the request never arrived', async () => {
      const of = await strayAfterLoss();
      expect(await look(of, [])).toMatchObject({ nothing_taken: true, hold_gone: false });
      expect((await requestOf(of)).not_taken).toMatchObject({ every_hold: false });
      await confirm(of);
      await cardWorks(of);
    });

    test.each<readonly [string, (of: Asked) => readonly HoldListItem[] | object]>([
      ['it is in the list', (of) => [shown(of, of.second, { operationId: null, gone: false })]],
      ['the list shows a hold of the request', (of) => [shown(of, of.second)]],
      ['the list was not read to its end', () => succeed({ complete: false as const })],
      ['the provider does not answer', () => scriptedFailure(PROVIDER_UNAVAILABLE, 'listHolds')],
    ])('%s: that proves nothing', async (_name, holds) => {
      const of = await strayAfterLoss();
      expect(await look(of, holds(of))).toMatchObject({ nothing_taken: false });
      expect(await refusal(of, () => confirm(of))).toBe('NOTHING_TO_CONFIRM');
    });
  });
});
