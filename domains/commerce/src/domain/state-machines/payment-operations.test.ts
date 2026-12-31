import { money } from '@fixora/money';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  APPLIED_AT,
  applied,
  AUTH_1,
  AUTH_2,
  JOB,
  NOW,
  OTHER_PAYMENT_ID,
  PAYER,
  PAYER_ID,
  PRICE_1,
  PRICE_2,
  REFUND_1,
  REFUND_2,
  STAFF,
  V3,
  WORK_ORDER_ID,
  authorization,
  capture,
  confirmed,
  dispute,
  payment,
  refund,
  usd,
  OPERATION_ID,
} from './fixtures.test-support.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmAuthorizationReplacement,
  confirmCapture,
  confirmReplacedHoldRelease,
  isHoldKnownOver,
  isHoldLapsed,
  isHoldLongOver,
  isHoldReplaced,
  latestHold,
  openDispute,
  prepareAuthorizationAdjustment,
  prepareAuthorizationReplacement,
  preparePayment,
  prepareRefund,
  requestAuthorization,
  requestCapture,
  HOLD_VALIDITY_MS,
  retryDeclinedCapture,
  resolveDispute,
} from './payment-operations.js';

/** The payment rules of FIX-COM-003 decisions D-6 to D-10, D-13 and D-14, one block each. */

function refusal(run: () => unknown): { readonly code: string; readonly details?: unknown } {
  try {
    run();
  } catch (error) {
    if (isAppError(error))
      return error.details === undefined
        ? { code: error.code }
        : { code: error.code, details: error.details };
    if (error instanceof TypeError) return { code: 'TypeError' };
    throw error;
  }
  throw new Error('expected a refusal');
}

const newPayment = {
  workOrderId: WORK_ORDER_ID,
  payerUserId: PAYER_ID,
  payeeOrganizationId: payment('CREATED').payeeOrganizationId,
  provider: 'test-provider',
  currency: 'USD',
};

describe('D-13: one live payment per work order', () => {
  test('a first payment, or one after declined authorizations only, may be created', () => {
    expect(preparePayment(newPayment, [])).toBe(newPayment);
    expect(
      preparePayment(newPayment, [
        payment('AUTH_FAILED'),
        payment('AUTH_FAILED', { id: OTHER_PAYMENT_ID }),
      ]),
    ).toBe(newPayment);
  });

  test('any payment that did not fail authorization keeps the work order, terminal or not', () => {
    for (const state of ['CREATED', 'AUTHORIZED', 'CAPTURED', 'REFUNDED', 'DISPUTED'] as const) {
      expect(
        refusal(() => preparePayment(newPayment, [payment(state)])),
        state,
      ).toEqual({
        code: 'COMMERCE_LIVE_PAYMENT_EXISTS',
      });
    }
  });

  test('a payment of another work order is the caller error', () => {
    expect(
      refusal(() =>
        preparePayment(newPayment, [payment('AUTH_FAILED', { workOrderId: OTHER_PAYMENT_ID })]),
      ),
    ).toEqual({ code: 'TypeError' });
  });
});

describe('D-6: the payer asks for the hold of the approved price', () => {
  test('the hold is the approved price of the scope version', () => {
    const result = requestAuthorization(payment('CREATED'), {
      actor: PAYER,
      approvedPrice: PRICE_1,
    });
    expect(result.hold).toEqual(PRICE_1);
    expect(result.change).toEqual({
      id: payment('CREATED').id,
      version: 4,
      from: 'CREATED',
      state: 'AUTHORIZATION_PENDING',
    });
  });

  test('only the payer: another person or a job is refused, in every state (the actor first)', () => {
    for (const actor of [STAFF, JOB]) {
      for (const state of ['CREATED', 'CAPTURED'] as const) {
        expect(
          refusal(() => requestAuthorization(payment(state), { actor, approvedPrice: PRICE_1 })),
        ).toEqual({
          code: 'COMMERCE_ACTOR_NOT_PERMITTED',
        });
      }
    }
  });

  test('a zero price or another currency is refused; a non-Money is the caller error', () => {
    expect(
      refusal(() =>
        requestAuthorization(payment('CREATED'), {
          actor: PAYER,
          approvedPrice: { ...PRICE_1, amount: usd(0n) },
        }),
      ),
    ).toEqual({ code: 'COMMERCE_AMOUNT_NOT_ALLOWED', details: { rule: 'NOT_POSITIVE' } });
    expect(
      refusal(() =>
        requestAuthorization(payment('CREATED', { currency: 'EUR' as never }), {
          actor: PAYER,
          approvedPrice: PRICE_1,
        }),
      ),
    ).toEqual({ code: 'COMMERCE_AMOUNT_NOT_ALLOWED', details: { rule: 'CURRENCY_MISMATCH' } });
    expect(
      refusal(() =>
        requestAuthorization(payment('CREATED'), {
          actor: PAYER,
          approvedPrice: {
            scopeVersionId: PRICE_1.scopeVersionId,
            amount: { amountMinor: 1n, currency: 'USD' },
          } as never,
        }),
      ),
    ).toEqual({ code: 'TypeError' });
  });

  test('the confirmed hold is the first authorization row, from the fact', () => {
    const result = applied(
      confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [],
        approvedPrice: PRICE_1,
        fact: confirmed({
          subject: 'AUTHORIZATION',
          providerReference: 'au_TEST_1',
          amount: PRICE_1.amount,
        }),
      }),
    );
    expect(result.authorization).toEqual({
      scopeVersionId: PRICE_1.scopeVersionId,
      amount: PRICE_1.amount,
      providerReference: 'au_TEST_1',
      authorizedAt: APPLIED_AT,
    });
  });
});

describe('D-7: the hold rises when extra work is approved (OD-W6-03)', () => {
  const adjust = (approvedPrice: typeof PRICE_1, authorizations = [authorization(1)]) => ({
    actor: PAYER,
    authorizations,
    approvedPrice,
  });

  test('a newer scope version at a higher price is the raised hold; the payment does not move', () => {
    expect(prepareAuthorizationAdjustment(payment('AUTHORIZED'), adjust(PRICE_2)).hold).toEqual(
      PRICE_2,
    );
    const confirmedRaise = applied(
      confirmAuthorizationAdjustment(payment('AUTHORIZED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: PRICE_2,
        fact: confirmed({ subject: 'AUTHORIZATION_ADJUSTMENT', amount: PRICE_2.amount }),
      }),
    );
    expect(confirmedRaise.change).toMatchObject({ from: 'AUTHORIZED', state: 'AUTHORIZED' });
    expect(confirmedRaise.transitions).toEqual([]);
    expect(confirmedRaise.authorization).toMatchObject({
      scopeVersionId: PRICE_2.scopeVersionId,
      amount: PRICE_2.amount,
    });
  });

  test('an equal or lower price is refused (OD-COM-003-02)', () => {
    for (const minor of [10_000n, 9_999n, 1n]) {
      expect(
        refusal(() =>
          prepareAuthorizationAdjustment(
            payment('AUTHORIZED'),
            adjust({ scopeVersionId: V3, amount: usd(minor) }),
          ),
        ),
      ).toEqual({ code: 'COMMERCE_AMOUNT_NOT_ALLOWED', details: { rule: 'HOLD_NOT_RAISED' } });
    }
  });

  test('a scope version already held is refused; the comparison is with the latest hold', () => {
    expect(
      refusal(() =>
        prepareAuthorizationAdjustment(
          payment('AUTHORIZED'),
          adjust({ ...PRICE_1, amount: usd(20_000n) }),
        ),
      ),
    ).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'SCOPE_VERSION_ALREADY_HELD' },
    });
    const two = [authorization(1), authorization(2, PRICE_2)];
    expect(
      refusal(() =>
        prepareAuthorizationAdjustment(
          payment('AUTHORIZED'),
          adjust({ scopeVersionId: V3, amount: usd(11_000n) }, two),
        ),
      ),
    ).toEqual({ code: 'COMMERCE_AMOUNT_NOT_ALLOWED', details: { rule: 'HOLD_NOT_RAISED' } });
    expect(latestHold([authorization(2, PRICE_2), authorization(1)])?.id).toBe(AUTH_2);
  });

  test('only the payer raises the hold', () => {
    expect(
      refusal(() =>
        prepareAuthorizationAdjustment(payment('AUTHORIZED'), { ...adjust(PRICE_2), actor: STAFF }),
      ),
    ).toEqual({
      code: 'COMMERCE_ACTOR_NOT_PERMITTED',
    });
  });

  test('rows of another payment are the caller error', () => {
    expect(
      refusal(() =>
        prepareAuthorizationAdjustment(
          payment('AUTHORIZED'),
          adjust(PRICE_2, [{ ...authorization(1), paymentId: OTHER_PAYMENT_ID }]),
        ),
      ),
    ).toEqual({ code: 'TypeError' });
  });
});

describe('ADR-0023 RH-11, RH-12: a new hold takes the place of the one that is held', () => {
  const HELD_1 = { ...authorization(1), providerReference: 'pi_TEST_1' };
  const HELD_2 = { ...authorization(2, PRICE_2), providerReference: 'pi_TEST_2' };
  const soon = new Date(HELD_1.authorizedAt.getTime() + 60_000);
  const lapsed = new Date(HELD_1.authorizedAt.getTime() + HOLD_VALIDITY_MS);
  const ask = (overrides: Record<string, unknown> = {}) =>
    prepareAuthorizationReplacement(payment('AUTHORIZED'), {
      actor: PAYER,
      authorizations: [HELD_1],
      approvedPrice: PRICE_2,
      now: soon,
      ...overrides,
    });
  const confirm = (fact: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) =>
    confirmAuthorizationReplacement(payment('AUTHORIZED'), {
      askedUnder: OPERATION_ID,
      appliedAt: APPLIED_AT,
      authorizations: [HELD_1],
      approvedPrice: PRICE_2,
      replacedAuthorizationId: AUTH_1,
      fact: confirmed({
        subject: 'AUTHORIZATION_REPLACEMENT',
        amount: PRICE_2.amount,
        providerReference: 'pi_TEST_2',
        ...fact,
      }),
      ...overrides,
    });
  const free = (fact: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) => {
    confirmReplacedHoldRelease(payment('AUTHORIZED'), {
      askedUnder: OPERATION_ID,
      authorizations: [HELD_1, HELD_2],
      replacedAuthorizationId: AUTH_1,
      chargedReference: null,
      fact: confirmed({
        subject: 'AUTHORIZATION_RELEASE',
        amount: PRICE_1.amount,
        providerReference: 'pi_TEST_1',
        ...fact,
      }),
      ...overrides,
    });
  };

  test('the higher approved price is asked for; the payment stays on the hold it has', () => {
    const asked = ask();
    expect(asked).toMatchObject({ hold: PRICE_2, replaced: { id: AUTH_1 }, transitions: [] });
    expect(asked.change).toMatchObject({ from: 'AUTHORIZED', state: 'AUTHORIZED' });
  });

  test('the same price only once the provider keeps the earlier hold no longer', () => {
    const same = { approvedPrice: PRICE_1 };
    const held = { precondition: 'SCOPE_VERSION_ALREADY_HELD' };
    expect(refusal(() => ask(same))).toMatchObject({ details: held });
    expect(refusal(() => ask({ ...same, now: new Date(lapsed.getTime() - 1) }))).toMatchObject({
      details: held,
    });
    expect(ask({ ...same, now: lapsed }).hold).toEqual(PRICE_1);
  });

  test('a lower price is never asked for, also when the hold ran out (OD-COM-003-02)', () => {
    for (const now of [soon, lapsed]) {
      expect(
        refusal(() => ask({ now, approvedPrice: { scopeVersionId: V3, amount: usd(9_999n) } })),
      ).toMatchObject({ details: { rule: 'HOLD_NOT_RAISED' } });
    }
  });

  test('only the payer asks', () => {
    expect(refusal(() => ask({ actor: STAFF }))).toEqual({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
  });

  test('confirmed: the next hold row, and the hold that is freed for it', () => {
    expect(applied(confirm())).toMatchObject({
      authorization: { ...PRICE_2, providerReference: 'pi_TEST_2' },
      replaced: { id: AUTH_1 },
      transitions: [],
      change: { state: 'AUTHORIZED' },
    });
    expect(confirm({}, { authorizations: [HELD_1, HELD_2] })).toEqual({
      outcome: 'ALREADY_APPLIED',
    });
  });

  test('the new hold is another object at the provider, or nothing is recorded', () => {
    expect(refusal(() => confirm({ providerReference: 'pi_TEST_1' }))).toMatchObject({
      details: { precondition: 'PROVIDER_REFERENCE_MISMATCH' },
    });
  });

  test('a fact about a raise, or of another amount, does not confirm it', () => {
    expect(refusal(() => confirm({ subject: 'AUTHORIZATION_ADJUSTMENT' }))).toMatchObject({
      code: 'COMMERCE_PROVIDER_FACT_REQUIRED',
    });
    expect(refusal(() => confirm({ amount: PRICE_1.amount }))).not.toBeUndefined();
  });

  test('the hold that was to be replaced must still be the latest one', () => {
    expect(refusal(() => confirm({}, { replacedAuthorizationId: AUTH_2 }))).toMatchObject({
      details: { precondition: 'HOLD_NOT_CURRENT' },
    });
  });

  test.each([
    ['nothing was charged: the newest one counts', null, [true, false]],
    ['the earlier one was charged: the newest one is freed', 'pi_TEST_1', [false, true]],
    ['the newest one was charged: the earlier one is freed', 'pi_TEST_2', [true, false]],
  ] as const)('RH-14: which of two holds is freed: %s', (_name, charged, freed) => {
    const both = [HELD_1, HELD_2];
    expect([AUTH_1, AUTH_2].map((id) => isHoldReplaced(both, id, charged))).toEqual(freed);
    // a hold that Fixora does not know is never freed
    expect(isHoldReplaced([HELD_1], AUTH_2, charged)).toBe(false);
  });

  test('freed: the replaced hold, whole, and never the one that counts', () => {
    expect(() => {
      free();
    }).not.toThrow();
    expect(
      refusal(() => {
        free({ amount: usd(1n) });
      }),
    ).not.toBeUndefined();
    expect(
      refusal(() => {
        free({ providerReference: 'pi_TEST_2' });
      }),
    ).toMatchObject({
      details: { precondition: 'PROVIDER_REFERENCE_MISMATCH' },
    });
    expect(
      refusal(() => {
        free(
          { amount: PRICE_2.amount, providerReference: 'pi_TEST_2' },
          { replacedAuthorizationId: AUTH_2 },
        );
      }),
    ).toMatchObject({ details: { precondition: 'HOLD_NOT_CURRENT' } });
  });

  test('the new hold starts its own time; a raise does not', () => {
    const later = new Date(lapsed.getTime() - 60_000);
    const second = { ...HELD_2, authorizedAt: later };
    expect(isHoldLapsed([HELD_1, second], lapsed)).toBe(false);
    expect(isHoldLapsed([HELD_1, { ...second, providerReference: 'pi_TEST_1' }], lapsed)).toBe(
      true,
    );
  });

  test('G-COM-006-1: the time the provider named takes the place of the seven days, sooner or later', () => {
    const at = (ms: number) => new Date(lapsed.getTime() + ms);
    const until = (ms: number) => [{ ...HELD_1, holdEndsAt: at(ms) }];
    const DAY = 24 * 60 * 60 * 1000;
    expect(isHoldLapsed(until(-DAY), at(-DAY))).toBe(true);
    expect(isHoldLapsed(until(-DAY), at(-DAY - 1))).toBe(false);
    expect(isHoldLapsed(until(DAY), at(DAY - 1))).toBe(false);
    expect(isHoldLapsed(until(DAY), at(DAY))).toBe(true);
    // a clock that gives no time never says that a hold stands
    expect(isHoldLapsed(until(DAY), new Date(Number.NaN))).toBe(true);
    // the provider showed it as ended: before any time
    expect(isHoldLapsed([{ ...HELD_1, holdEnded: true, holdEndsAt: at(DAY) }], soon)).toBe(true);
    // what was said of the earlier hold is not said of the one in its place
    const ended = { ...HELD_1, holdEnded: true, holdEndsAt: at(-DAY) };
    expect(isHoldLapsed([ended, HELD_2], soon)).toBe(false);
  });

  test('G-COM-006-1: that a hold is gone is said only by the provider: its record, or the end that it named', () => {
    const at = (ms: number) => new Date(lapsed.getTime() + ms);
    const until = (ms: number) => [{ ...HELD_1, holdEndsAt: at(ms) }];
    // the seven days are over, and nothing is known
    expect([isHoldLapsed([HELD_1], at(0)), isHoldKnownOver([HELD_1], at(0))]).toEqual([
      true,
      false,
    ]);
    expect(isHoldKnownOver([{ ...HELD_1, holdEnded: true }], soon)).toBe(true);
    expect(isHoldKnownOver(until(-60_000), at(-60_001))).toBe(false);
    expect(isHoldKnownOver(until(-60_000), at(-60_000))).toBe(true);
    expect(isHoldKnownOver([{ ...HELD_1, holdEnded: true }, HELD_2], at(0))).toBe(false);
  });

  test('G-COM-006-1: without a question to the provider, a hold is over only at the later of the two times', () => {
    const at = (ms: number) => new Date(lapsed.getTime() + ms);
    const until = (ms: number) => [{ ...HELD_1, holdEndsAt: at(ms) }];
    expect(isHoldLongOver([HELD_1], at(0))).toBe(true);
    expect(isHoldLongOver([HELD_1], at(-1))).toBe(false);
    // sooner than seven days: the seven days count
    expect(isHoldLongOver(until(-60_000), at(-1))).toBe(false);
    expect(isHoldLongOver(until(-60_000), at(0))).toBe(true);
    expect(isHoldLongOver([{ ...HELD_1, holdEnded: true }], at(-1))).toBe(false);
    // later than seven days: the provider's time counts
    expect(isHoldLongOver(until(60_000), at(59_999))).toBe(false);
    expect(isHoldLongOver(until(60_000), at(60_000))).toBe(true);
  });
});

describe('D-8: a person charges exactly the current held approved price (OD-W6-03 option D)', () => {
  const charge = (overrides: Record<string, unknown> = {}) => ({
    actor: STAFF,
    authorizations: [authorization(1)],
    currentApprovedPrice: PRICE_1,
    amount: PRICE_1.amount,
    ...overrides,
  });

  test('the capture names the latest hold, its scope version and price', () => {
    expect(requestCapture(payment('AUTHORIZED'), charge()).capture).toEqual({
      paymentAuthorizationId: AUTH_1,
      scopeVersionId: PRICE_1.scopeVersionId,
      amount: PRICE_1.amount,
    });
  });

  test('a job never charges: no automatic capture', () => {
    expect(refusal(() => requestCapture(payment('AUTHORIZED'), charge({ actor: JOB })))).toEqual({
      code: 'COMMERCE_ACTOR_NOT_PERMITTED',
    });
  });

  test('a newer approved scope not yet held (a raise pending or declined) refuses the capture', () => {
    expect(
      refusal(() =>
        requestCapture(
          payment('AUTHORIZED'),
          charge({ currentApprovedPrice: PRICE_2, amount: PRICE_2.amount }),
        ),
      ),
    ).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'HOLD_NOT_CURRENT' },
    });
  });

  test('after a confirmed raise the capture takes the raised hold, and the confirmation captures it', () => {
    const two = [authorization(1), authorization(2, PRICE_2)];
    const request = requestCapture(
      payment('AUTHORIZED'),
      charge({ authorizations: two, currentApprovedPrice: PRICE_2, amount: PRICE_2.amount }),
    );
    expect(request.capture.paymentAuthorizationId).toBe(AUTH_2);
    const done = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: two,
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: PRICE_2.amount }),
      }),
    );
    expect(done.capture.amount).toEqual(PRICE_2.amount);
    expect(done.hold).toEqual({
      paymentAuthorizationId: AUTH_2,
      scopeVersionId: PRICE_2.scopeVersionId,
      amount: PRICE_2.amount,
    });
  });

  test('an approved price that differs from the latest hold for the same scope version refuses', () => {
    expect(
      refusal(() =>
        requestCapture(
          payment('AUTHORIZED'),
          charge({
            currentApprovedPrice: { ...PRICE_1, amount: usd(10_500n) },
            amount: usd(10_500n),
          }),
        ),
      ),
    ).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'HOLD_NOT_CURRENT' },
    });
  });
});

describe('FIX-COM-005: a person tries a declined charge again (OD-COM-003-03)', () => {
  const PROVEN = {
    everyDeclineProven: true,
    chargeReported: false,
    otherItemOpen: false,
    doubtClosedByActor: false,
  };
  const again = (overrides: Record<string, unknown> = {}) => ({
    actor: STAFF as unknown,
    authorizations: [authorization(1)],
    currentApprovedPrice: PRICE_1,
    amount: PRICE_1.amount,
    standing: PROVEN,
    now: authorization(1).authorizedAt,
    ...overrides,
  });
  const run = (overrides: Record<string, unknown> = {}) =>
    retryDeclinedCapture(payment('CAPTURE_PENDING'), again(overrides));
  const unmet = (name: string) => ({
    code: 'COMMERCE_PRECONDITION_NOT_MET',
    details: { precondition: name },
  });

  test('the same hold and amount; the payment keeps its state', () => {
    const result = run();
    expect(result.capture).toEqual({
      paymentAuthorizationId: AUTH_1,
      scopeVersionId: PRICE_1.scopeVersionId,
      amount: PRICE_1.amount,
    });
    expect(result.change).toMatchObject({ from: 'CAPTURE_PENDING', state: 'CAPTURE_PENDING' });
    expect(result.transitions).toEqual([]);
  });

  test('never a job, never the payer', () => {
    for (const actor of [JOB, PAYER]) {
      expect(refusal(() => run({ actor }))).toEqual({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
    }
  });

  test('a reported charge is named first, then an unproven decline, another open alert, and who closed one', () => {
    const worst = {
      everyDeclineProven: false,
      chargeReported: true,
      otherItemOpen: true,
      doubtClosedByActor: true,
    };
    expect(refusal(() => run({ standing: worst }))).toEqual(unmet('CHARGE_REPORTED'));
    expect(refusal(() => run({ standing: { ...worst, chargeReported: false } }))).toEqual(
      unmet('DECLINE_NOT_PROVEN'),
    );
    expect(refusal(() => run({ standing: { ...worst, ...PROVEN, otherItemOpen: true } }))).toEqual(
      unmet('RECONCILIATION_ITEM_OPEN'),
    );
    expect(refusal(() => run({ standing: { ...PROVEN, doubtClosedByActor: true } }))).toEqual(
      unmet('SECOND_PERSON_NEEDED'),
    );
  });

  test('exactly the held price, and the age counts from the first hold: a raise does not extend it', () => {
    expect(refusal(() => run({ amount: usd(9_999n) }))).toEqual({
      code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
      details: { rule: 'CAPTURE_NOT_HELD_PRICE' },
    });
    const first = authorization(1);
    const lapsed = new Date(first.authorizedAt.getTime() + HOLD_VALIDITY_MS);
    const raised = { ...authorization(2, PRICE_2), authorizedAt: lapsed };
    const input = {
      authorizations: [first, raised],
      currentApprovedPrice: PRICE_2,
      amount: PRICE_2.amount,
    };
    expect(refusal(() => run({ ...input, now: lapsed }))).toEqual(unmet('HOLD_LAPSED'));
    expect(run({ ...input, now: new Date(lapsed.getTime() - 1) }).capture.amount).toEqual(
      PRICE_2.amount,
    );
    expect(refusal(() => run({ now: new Date(Number.NaN) }))).toEqual(unmet('HOLD_LAPSED'));
  });
});

describe('D-9: refunds by a person, never above the capture, never a full refund from CAPTURED', () => {
  const ask = (
    state: 'CAPTURED' | 'PARTIALLY_REFUNDED',
    minor: bigint,
    refunds: ReturnType<typeof refund>[] = [],
    actor: unknown = STAFF,
  ) =>
    prepareRefund(payment(state), {
      actor,
      captures: [capture()],
      refunds,
      amount: usd(minor),
      requestedAt: NOW,
    });

  test('a partial refund request is the refund to record', () => {
    expect(ask('CAPTURED', 4_000n).refund).toEqual({ amount: usd(4_000n), requestedAt: NOW });
  });

  test('a job never refunds (nothing automatic, OD-W6-06 placeholder)', () => {
    expect(refusal(() => ask('CAPTURED', 4_000n, [], JOB))).toEqual({
      code: 'COMMERCE_ACTOR_NOT_PERMITTED',
    });
  });

  test('a single refund of the whole capture from CAPTURED is refused (no CAPTURED -> REFUNDED arrow, OD-COM-003-01)', () => {
    expect(refusal(() => ask('CAPTURED', 10_000n))).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'FULL_REFUND_FROM_CAPTURED' },
    });
  });

  test('the rest of a partially refunded capture may be refunded and completes the refunds', () => {
    expect(
      ask('PARTIALLY_REFUNDED', 6_000n, [refund(usd(4_000n), 'COMPLETED')]).refund.amount,
    ).toEqual(usd(6_000n));
    const done = applied(
      completeRefund(payment('PARTIALLY_REFUNDED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(4_000n), 'COMPLETED', REFUND_2), refund(usd(6_000n))],
        refundId: REFUND_1,
        fact: confirmed({ subject: 'REFUND', providerReference: 're_TEST_1', amount: usd(6_000n) }),
      }),
    );
    expect(done.change.state).toBe('REFUNDED');
    expect(done.completion).toEqual({
      refundId: REFUND_1,
      completedAt: APPLIED_AT,
      providerReference: 're_TEST_1',
    });
  });

  test('two partial requests from CAPTURED that together refund everything finish through PARTIALLY_REFUNDED', () => {
    expect(
      ask('CAPTURED', 5_000n, [refund(usd(5_000n), 'REQUESTED', REFUND_2)]).refund.amount,
    ).toEqual(usd(5_000n));
    const first = applied(
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(5_000n), 'REQUESTED', REFUND_2), refund(usd(5_000n))],
        refundId: REFUND_2,
        fact: confirmed({ subject: 'REFUND', amount: usd(5_000n) }),
      }),
    );
    expect(first.change.state).toBe('PARTIALLY_REFUNDED');
  });

  test('a completion of an unknown or already completed refund is refused', () => {
    const run = (refunds: ReturnType<typeof refund>[], refundId: string) =>
      refusal(() =>
        completeRefund(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds,
          refundId,
          fact: confirmed({ subject: 'REFUND', amount: usd(2_000n), askedAmount: usd(1_000n) }),
        }),
      );
    expect(run([], REFUND_1)).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'REFUND_UNKNOWN', reconciliation_required: true },
    });
    expect(run([refund(usd(1_000n), 'COMPLETED')], REFUND_1)).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'REFUND_NOT_REQUESTED', reconciliation_required: true },
    });
  });

  test('a refund request needs a capture', () => {
    expect(
      refusal(() =>
        prepareRefund(payment('CAPTURED'), {
          actor: STAFF,
          captures: [],
          refunds: [],
          amount: usd(1n),
          requestedAt: NOW,
        }),
      ),
    ).toEqual({ code: 'COMMERCE_PRECONDITION_NOT_MET', details: { precondition: 'NO_CAPTURE' } });
  });
});

describe('D-10: disputes from the provider, only on a captured payment', () => {
  test('a dispute above the captured amount is refused', () => {
    expect(
      refusal(() =>
        openDispute(payment('CAPTURED'), {
          appliedAt: APPLIED_AT,
          disputes: [],
          captures: [capture()],
          amount: usd(10_001n),
          providerReference: 'dp_TEST_1',
          fact: confirmed({ subject: 'DISPUTE', amount: usd(10_001n) }),
        }),
      ),
    ).toEqual({
      code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
      details: { rule: 'DISPUTE_EXCEEDS_CAPTURED', reconciliation_required: true },
    });
  });

  test('a dispute on a partially refunded payment: only for a charge that two people took into the record', () => {
    const open = (recordedCharge?: boolean) =>
      openDispute(payment('PARTIALLY_REFUNDED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        captures: [capture()],
        amount: usd(1_000n),
        providerReference: 'dp_TEST_1',
        fact: confirmed({ subject: 'DISPUTE', amount: usd(1_000n) }),
        ...(recordedCharge === undefined ? {} : { recordedCharge }),
      });
    for (const ordinary of [undefined, false]) {
      expect(refusal(() => open(ordinary)).code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    }
    expect(applied(open(true)).change).toMatchObject({
      from: 'PARTIALLY_REFUNDED',
      state: 'DISPUTED',
    });
  });

  test('G-COM-005-16: a refund leaves a disputed payment only with what its ended disputes gave back, and never more than is left', () => {
    const ask = (
      amount: bigint,
      returned?: bigint,
      asked: readonly ReturnType<typeof refund>[] = [],
    ) =>
      prepareRefund(payment('DISPUTED'), {
        actor: STAFF,
        captures: [capture()],
        refunds: asked,
        amount: usd(amount),
        requestedAt: NOW,
        ...(returned === undefined ? {} : { returned: usd(returned) }),
      });
    expect(refusal(() => ask(1n)).code).toBe('COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE');
    expect(ask(10_000n, 0n).refund.amount).toEqual(usd(10_000n));
    expect(ask(4_000n, 6_000n).refund.amount).toEqual(usd(4_000n));
    const tooMuch = {
      code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
      details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' },
    };
    expect(refusal(() => ask(4_001n, 6_000n))).toEqual(tooMuch);
    expect(refusal(() => ask(1_001n, 6_000n, [refund(usd(3_000n))]))).toEqual(tooMuch);
  });

  test('G-COM-005-16: the refund of a recorded charge leaves the payment DISPUTED; of another one it does not go through', () => {
    const asked = refund(usd(10_000n));
    const complete = (recordedCharge: boolean) =>
      completeRefund(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        askedUnder: OPERATION_ID,
        captures: [capture()],
        refunds: [asked],
        refundId: asked.id,
        fact: confirmed({ subject: 'REFUND', amount: usd(10_000n) }),
        recordedCharge,
      });
    expect(refusal(() => complete(false)).code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    expect(applied(complete(true)).change).toMatchObject({ state: 'DISPUTED' });
  });

  test('G-COM-002-26: two people record a refund beside a dispute; the payment stays DISPUTED, and the whole charge in one step stays blocked', () => {
    const asked = refund(usd(4_000n));
    const complete = (
      amount: bigint,
      confirmedByTwo: boolean,
      others: readonly ReturnType<typeof refund>[] = [],
    ) =>
      completeRefund(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        askedUnder: OPERATION_ID,
        captures: [capture()],
        refunds: [asked, ...others],
        refundId: asked.id,
        fact: confirmed({
          subject: 'REFUND',
          amount: usd(amount),
          askedAmount: usd(4_000n),
        }),
        confirmer: STAFF,
        confirmedByTwo,
      });
    expect(refusal(() => complete(4_000n, false)).code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    expect(applied(complete(4_000n, true))).toMatchObject({
      change: { state: 'DISPUTED' },
      transitions: [],
    });
    expect(refusal(() => complete(10_000n, true)).details).toMatchObject({
      precondition: 'FULL_REFUND_FROM_CAPTURED',
    });
    // beside one that was recorded before, the rest may follow, as on a partially refunded payment
    const before = refund(usd(1_000n), 'COMPLETED', REFUND_2);
    expect(applied(complete(9_000n, true, [before])).change).toMatchObject({ state: 'DISPUTED' });
    expect(refusal(() => complete(10_001n, true)).details).toMatchObject({
      rule: 'REFUND_EXCEEDS_REFUNDABLE',
    });
  });

  test('the resolution of an open dispute leaves the payment DISPUTED; a repeated resolution is already applied', () => {
    const done = applied(
      resolveDispute(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        disputes: [dispute()],
        disputeId: dispute().id,
        fact: confirmed({ subject: 'DISPUTE' }),
      }),
    );
    expect(done.change).toMatchObject({ from: 'DISPUTED', state: 'DISPUTED' });
    expect(done.resolution).toEqual({ disputeId: dispute().id, resolvedAt: APPLIED_AT });
    // a resolution repeated is already applied (second review m-2)
    expect(
      resolveDispute(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        disputes: [dispute('RESOLVED')],
        disputeId: dispute().id,
        fact: confirmed({ subject: 'DISPUTE' }),
      }),
    ).toEqual({ outcome: 'ALREADY_APPLIED' });
    expect(
      refusal(() =>
        resolveDispute(payment('DISPUTED'), {
          appliedAt: APPLIED_AT,
          disputes: [],
          disputeId: dispute().id,
          fact: confirmed({ subject: 'DISPUTE' }),
        }),
      ),
    ).toEqual({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'DISPUTE_UNKNOWN', reconciliation_required: true },
    });
  });
});

describe('every amount goes through @fixora/money (ADR-0018)', () => {
  test('the maximum representable amount is held exactly', () => {
    const max = money(9_007_199_254_740_991n, 'USD');
    const result = requestAuthorization(payment('CREATED'), {
      actor: PAYER,
      approvedPrice: { scopeVersionId: PRICE_1.scopeVersionId, amount: max },
    });
    expect(result.hold.amount.amountMinor).toBe(9_007_199_254_740_991n);
  });
});

describe('review m4: the payer never charges or refunds their own payment', () => {
  test('the payer is refused by requestCapture and prepareRefund', () => {
    expect(
      refusal(() =>
        requestCapture(payment('AUTHORIZED'), {
          actor: PAYER,
          authorizations: [authorization(1)],
          currentApprovedPrice: PRICE_1,
          amount: PRICE_1.amount,
        }),
      ),
    ).toEqual({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
    expect(
      refusal(() =>
        prepareRefund(payment('CAPTURED'), {
          actor: PAYER,
          captures: [capture()],
          refunds: [],
          amount: usd(1_000n),
          requestedAt: NOW,
        }),
      ),
    ).toEqual({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
  });
});

describe('review M4: every operation saves the root under the version it read', () => {
  test('operations that move no state return a minted same-state change at the version read', () => {
    const p = payment('CAPTURED');
    const asked = prepareRefund(p, {
      actor: STAFF,
      captures: [capture()],
      refunds: [],
      amount: usd(1_000n),
      requestedAt: NOW,
    });
    expect(asked.change).toEqual({
      id: p.id,
      version: p.version,
      from: 'CAPTURED',
      state: 'CAPTURED',
    });
    expect(Object.isFrozen(asked.change)).toBe(true);
    const raise = prepareAuthorizationAdjustment(payment('AUTHORIZED'), {
      actor: PAYER,
      authorizations: [authorization(1)],
      approvedPrice: PRICE_2,
    });
    expect(raise.change.version).toBe(4);
    expect(raise.change.state).toBe('AUTHORIZED');
  });
});
