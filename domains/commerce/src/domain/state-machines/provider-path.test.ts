import { isAppError } from '@fixora/platform-errors';
import { testPaymentFact } from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import {
  APPLIED_AT,
  PAYER,
  STAFF,
  STAFF_ID,
  EVENT_SOURCE,
  ITEM_ID,
  OPERATION_ID,
  PRICE_1 as FIRST_PRICE,
  applied,
  PRICE_1,
  REFUND_2,
  T0,
  V2,
  authorization,
  capture,
  confirmed,
  declined,
  dispute,
  payment,
  payout,
  refund,
  usd,
} from './fixtures.test-support.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmCapture,
  failAuthorization,
  openDispute,
  resolveDispute,
} from './payment-operations.js';
import {
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPayoutRelease,
  releasePaidPayout,
} from './payout-operations.js';

/**
 * The provider path after review (FIX-COM-003 review M1, M2, m1, m3): a confirmation that writes a
 * money row must report the provider's amount, and every refusal of an operation that applies a
 * provider fact asks for reconciliation, because the provider has acted and Fixora has not followed.
 */

function refusal(run: () => unknown): { readonly code: string; readonly details: unknown } {
  try {
    run();
  } catch (error) {
    if (isAppError(error)) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

/** Every confirmation that writes or settles a money row, with the amount the provider must report. */
const MONEY_CONFIRMATIONS: readonly (readonly [
  string,
  (amount: unknown, askedAmount?: unknown, outcome?: 'UNKNOWN') => unknown,
  ReturnType<typeof usd>,
])[] = [
  [
    'confirmAuthorization',
    (amount, askedAmount, outcome) =>
      confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [],
        approvedPrice: PRICE_1,
        fact: confirmed({
          subject: 'AUTHORIZATION',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(10_000n),
  ],
  [
    'confirmAuthorizationAdjustment',
    (amount, askedAmount, outcome) =>
      confirmAuthorizationAdjustment(payment('AUTHORIZED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: { scopeVersionId: V2, amount: usd(12_000n) },
        fact: confirmed({
          subject: 'AUTHORIZATION_ADJUSTMENT',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(12_000n),
  ],
  [
    'confirmCapture',
    (amount, askedAmount, outcome) =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({
          subject: 'CAPTURE',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(10_000n),
  ],
  [
    'completeRefund',
    (amount, askedAmount, outcome) =>
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(4_000n))],
        refundId: refund(usd(4_000n)).id,
        fact: confirmed({
          subject: 'REFUND',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(4_000n),
  ],
  [
    'openDispute',
    (amount, askedAmount, outcome) =>
      openDispute(payment('CAPTURED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        captures: [capture()],
        amount: usd(5_000n),
        providerReference: 'dp_TEST_1',
        fact: confirmed({
          subject: 'DISPUTE',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(5_000n),
  ],
  [
    'confirmPayoutRelease',
    (amount, askedAmount, outcome) =>
      confirmPayoutRelease(payout('RELEASE_PENDING'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({
          subject: 'PAYOUT_RELEASE',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(8_700n),
  ],
  [
    // G-COM-002-10: a paid result before its release was applied
    'releasePaidPayout',
    (amount, askedAmount, outcome) =>
      releasePaidPayout(payout('RELEASE_PENDING'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({
          subject: 'PAYOUT_PAID',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(8_700n),
  ],
  [
    'confirmPayoutPaid',
    (amount, askedAmount, outcome) =>
      confirmPayoutPaid(payout('RELEASED'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({
          subject: 'PAYOUT_PAID',
          amount,
          askedAmount,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      }),
    usd(8_700n),
  ],
];

describe('review M1: a confirmation that writes a money row must report the provider amount', () => {
  // FIX-COM-006 (ADR-0019 PC-7): the payments port cannot mint a confirmation without the provider's
  // amount; what it delivers in place of an ambiguous answer is an UNKNOWN fact, never established
  test.each(MONEY_CONFIRMATIONS)(
    '%s: no confirmation without an amount can be built; the UNKNOWN fact in its place asks for reconciliation',
    (_name, run) => {
      for (const amount of [undefined, null]) expect(() => run(amount)).toThrow(TypeError);
      expect(refusal(() => run(null, undefined, 'UNKNOWN'))).toEqual({
        code: 'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
        details: { required: 'CONFIRMED', outcome: 'UNKNOWN', reconciliation_required: true },
      });
    },
  );

  // FIX-COM-006 (FIX-COM-003 D-23 hand-off): the confirmation is checked against the recorded ask
  // a dispute is the provider's own initiative: it has no ask (review A1)
  test.each(MONEY_CONFIRMATIONS.filter(([name]) => name !== 'openDispute'))(
    '%s: a recorded ask other than the amount the move expects is RECORDED_ASK_MISMATCH',
    (_name, run, expected) => {
      expect(refusal(() => run(expected, usd(2n)))).toEqual({
        code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
        details: { rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true },
      });
      expect(() => run(expected, expected)).not.toThrow();
    },
  );

  test.each(MONEY_CONFIRMATIONS)(
    '%s: another amount is PROVIDER_AMOUNT_MISMATCH',
    (_name, run, expected) => {
      expect(refusal(() => run(usd(1n), expected))).toEqual({
        code: 'COMMERCE_AMOUNT_NOT_ALLOWED',
        details: { rule: 'PROVIDER_AMOUNT_MISMATCH', reconciliation_required: true },
      });
    },
  );

  test('the rows record the amount the provider reported', () => {
    const held = applied(
      confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [],
        approvedPrice: PRICE_1,
        fact: confirmed({ subject: 'AUTHORIZATION', amount: usd(10_000n) }),
      }),
    );
    expect(held.authorization.amount).toEqual(usd(10_000n));
    const captured = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      }),
    );
    expect(captured.capture.amount).toEqual(usd(10_000n));
  });

  test('a declined fact needs no amount (nothing is written but the state)', () => {
    expect(
      applied(
        failAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OPERATION_ID,
          fact: declined({ subject: 'AUTHORIZATION' }),
        }),
      ).change.state,
    ).toBe('AUTH_FAILED');
    expect(
      applied(
        failPayoutRelease(payout('RELEASE_PENDING'), {
          askedUnder: OPERATION_ID,
          fact: declined({ subject: 'PAYOUT_RELEASE' }),
        }),
      ).change.state,
    ).toBe('FAILED');
  });
});

/**
 * Refusals on provider paths (review M2; second review m-1): at least one per provider-path
 * operation that is not about the fact's outcome, so removing `onProviderPath` from any of them
 * fails here. Each with the stable code it keeps.
 */
const PROVIDER_PATH_REFUSALS: readonly (readonly [string, string, () => unknown])[] = [
  [
    'openDispute: a dispute above the captured amount',
    'COMMERCE_AMOUNT_NOT_ALLOWED',
    () =>
      openDispute(payment('CAPTURED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        captures: [capture()],
        amount: usd(10_001n),
        providerReference: 'dp_TEST_1',
        fact: confirmed({ subject: 'DISPUTE', amount: usd(10_001n) }),
      }),
  ],
  [
    'openDispute: a dispute on a partially refunded payment',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      openDispute(payment('PARTIALLY_REFUNDED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        captures: [capture()],
        amount: usd(1_000n),
        providerReference: 'dp_TEST_1',
        fact: confirmed({ subject: 'DISPUTE', amount: usd(1_000n) }),
      }),
  ],
  [
    'completeRefund: a refund completing on a disputed payment (OD-COM-003-03)',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      completeRefund(payment('DISPUTED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(4_000n))],
        refundId: refund(usd(4_000n)).id,
        fact: confirmed({ subject: 'REFUND', amount: usd(4_000n) }),
      }),
  ],
  [
    'completeRefund: an unknown refund',
    'COMMERCE_PRECONDITION_NOT_MET',
    () =>
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [],
        refundId: REFUND_2,
        fact: confirmed({ subject: 'REFUND', amount: usd(4_000n) }),
      }),
  ],
  [
    'confirmCapture: a capture of another provider object confirmed after the capture',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      confirmCapture(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [capture()],
        fact: confirmed({
          subject: 'CAPTURE',
          amount: usd(10_000n),
          providerReference: 'ch_OTHER',
        }),
      }),
  ],
  [
    'confirmCapture: a second capture of another amount',
    'COMMERCE_PRECONDITION_NOT_MET',
    () =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [capture()],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(9_000n), askedAmount: usd(10_000n) }),
      }),
  ],
  [
    'confirmAuthorizationAdjustment: a raised hold that does not rise',
    'COMMERCE_AMOUNT_NOT_ALLOWED',
    () =>
      confirmAuthorizationAdjustment(payment('AUTHORIZED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: { scopeVersionId: V2, amount: usd(10_000n) },
        fact: confirmed({ subject: 'AUTHORIZATION_ADJUSTMENT', amount: usd(10_000n) }),
      }),
  ],
  [
    'confirmAuthorization: an authorization confirmed after it failed',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      confirmAuthorization(payment('AUTH_FAILED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [],
        approvedPrice: PRICE_1,
        fact: confirmed({ subject: 'AUTHORIZATION', amount: usd(10_000n) }),
      }),
  ],
  [
    'failAuthorization: a decline before any authorization was asked',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      failAuthorization(payment('CREATED'), {
        askedUnder: OPERATION_ID,
        fact: declined({ subject: 'AUTHORIZATION' }),
      }),
  ],
  [
    'failAuthorization: a decline from no provider source',
    'COMMERCE_PROVIDER_FACT_REQUIRED',
    () =>
      failAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        fact: { outcome: 'DECLINED', source: { kind: 'MANUAL' }, occurredAt: T0 },
      }),
  ],
  [
    'resolveDispute: an unknown dispute',
    'COMMERCE_PRECONDITION_NOT_MET',
    () =>
      resolveDispute(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        disputeId: dispute().id,
        fact: confirmed({ subject: 'DISPUTE' }),
      }),
  ],
  [
    'confirmPayoutPaid: a paid fact naming another payout object (m3)',
    'COMMERCE_PRECONDITION_NOT_MET',
    () =>
      confirmPayoutPaid(payout('RELEASED', { providerPayoutReference: 'po_RECORDED' }), {
        askedUnder: OPERATION_ID,
        fact: confirmed({
          subject: 'PAYOUT_PAID',
          amount: usd(8_700n),
          providerReference: 'po_OTHER',
        }),
      }),
  ],
  [
    'confirmPayoutPaid: a payout paid before it was released',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      confirmPayoutPaid(payout('RELEASE_PENDING'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_700n) }),
      }),
  ],
  [
    'releasePaidPayout: a payout shown paid while it is held',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      releasePaidPayout(payout('HOLD'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_700n) }),
      }),
  ],
  [
    'confirmPayoutRelease: a release confirmed while the payout is held',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      confirmPayoutRelease(payout('HOLD'), {
        askedUnder: OPERATION_ID,
        fact: confirmed({ subject: 'PAYOUT_RELEASE', amount: usd(8_700n) }),
      }),
  ],
  [
    'failPayoutRelease: a declined release on a paid payout',
    'COMMERCE_INVALID_STATE_TRANSITION',
    () =>
      failPayoutRelease(payout('PAID'), {
        askedUnder: OPERATION_ID,
        fact: declined({ subject: 'PAYOUT_RELEASE' }),
      }),
  ],
];

describe('review M2: every refusal on a provider path asks for reconciliation', () => {
  test.each(PROVIDER_PATH_REFUSALS)('%s', (_name, code, run) => {
    const result = refusal(run);
    expect(result.code).toBe(code);
    expect(result.details).toMatchObject({ reconciliation_required: true });
  });

  test('every provider-path operation has a row', () => {
    const named = new Set(PROVIDER_PATH_REFUSALS.map(([name]) => name.split(':')[0]));
    expect([...named].sort()).toEqual(
      [
        'completeRefund',
        'confirmAuthorization',
        'confirmAuthorizationAdjustment',
        'confirmCapture',
        'confirmPayoutPaid',
        'confirmPayoutRelease',
        'failAuthorization',
        'failPayoutRelease',
        'openDispute',
        'releasePaidPayout',
        'resolveDispute',
      ].sort(),
    );
  });

  test('a paid fact naming the recorded payout object, or none, is applied (m3)', () => {
    const recorded = payout('RELEASED', { providerPayoutReference: 'po_RECORDED' });
    for (const providerReference of ['po_RECORDED', null]) {
      expect(
        applied(
          confirmPayoutPaid(recorded, {
            askedUnder: OPERATION_ID,
            fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_700n), providerReference }),
          }),
        ).change.state,
      ).toBe('PAID');
    }
  });
});

/** The same fact applied twice: the synchronous answer, then the webhook with another event id. */
const OTHER_EVENT = {
  kind: 'PROVIDER_EVENT',
  providerEventId: '00000000-0000-4000-8000-000000000799',
  eventId: 'evt_TEST_other',
};

describe('second review m-2: a fact already applied is not a mismatch', () => {
  const DUPLICATES: readonly (readonly [string, () => unknown])[] = [
    [
      'confirmAuthorization',
      () =>
        confirmAuthorization(payment('AUTHORIZED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          approvedPrice: PRICE_1,
          fact: confirmed({ subject: 'AUTHORIZATION', source: OTHER_EVENT, amount: usd(10_000n) }),
        }),
    ],
    [
      'confirmAuthorizationAdjustment',
      () =>
        confirmAuthorizationAdjustment(payment('AUTHORIZED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [
            authorization(1),
            authorization(2, { scopeVersionId: V2, amount: usd(12_000n) }),
          ],
          approvedPrice: { scopeVersionId: V2, amount: usd(12_000n) },
          fact: confirmed({
            subject: 'AUTHORIZATION_ADJUSTMENT',
            source: OTHER_EVENT,
            amount: usd(12_000n),
          }),
        }),
    ],
    [
      'confirmCapture',
      () =>
        confirmCapture(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [capture()],
          fact: confirmed({ subject: 'CAPTURE', source: OTHER_EVENT, amount: usd(10_000n) }),
        }),
    ],
    [
      'completeRefund',
      () =>
        completeRefund(payment('PARTIALLY_REFUNDED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds: [refund(usd(4_000n), 'COMPLETED')],
          refundId: refund(usd(4_000n)).id,
          fact: confirmed({ subject: 'REFUND', source: OTHER_EVENT, amount: usd(4_000n) }),
        }),
    ],
    [
      'openDispute',
      () =>
        openDispute(payment('DISPUTED'), {
          appliedAt: APPLIED_AT,
          captures: [capture()],
          disputes: [dispute()],
          amount: usd(5_000n),
          providerReference: 'dp_TEST_1',
          fact: confirmed({ subject: 'DISPUTE', source: OTHER_EVENT, amount: usd(5_000n) }),
        }),
    ],
    [
      'resolveDispute',
      () =>
        resolveDispute(payment('DISPUTED'), {
          appliedAt: APPLIED_AT,
          disputes: [dispute('RESOLVED')],
          disputeId: dispute().id,
          fact: confirmed({ subject: 'DISPUTE', source: OTHER_EVENT }),
        }),
    ],
    [
      'failAuthorization',
      () =>
        failAuthorization(payment('AUTH_FAILED'), {
          askedUnder: OPERATION_ID,
          fact: declined({ subject: 'AUTHORIZATION' }),
        }),
    ],
    [
      'confirmPayoutRelease (released)',
      () =>
        confirmPayoutRelease(payout('RELEASED'), {
          askedUnder: OPERATION_ID,
          fact: confirmed({ subject: 'PAYOUT_RELEASE', source: OTHER_EVENT, amount: usd(8_700n) }),
        }),
    ],
    [
      'confirmPayoutRelease (already paid)',
      () =>
        confirmPayoutRelease(payout('PAID'), {
          askedUnder: OPERATION_ID,
          fact: confirmed({ subject: 'PAYOUT_RELEASE', source: OTHER_EVENT, amount: usd(8_700n) }),
        }),
    ],
    [
      'confirmPayoutPaid',
      () =>
        confirmPayoutPaid(payout('PAID'), {
          askedUnder: OPERATION_ID,
          fact: confirmed({ subject: 'PAYOUT_PAID', source: OTHER_EVENT, amount: usd(8_700n) }),
        }),
    ],
    [
      'failPayoutRelease',
      () =>
        failPayoutRelease(payout('FAILED'), {
          askedUnder: OPERATION_ID,
          fact: declined({ subject: 'PAYOUT_RELEASE' }),
        }),
    ],
  ];

  test.each(DUPLICATES)(
    '%s: ALREADY_APPLIED, no change minted, no reconciliation',
    (_name, run) => {
      expect(run()).toEqual({ outcome: 'ALREADY_APPLIED' });
    },
  );

  test('a different reference or amount in that state still refuses, with reconciliation', () => {
    for (const run of [
      () =>
        confirmCapture(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [capture()],
          fact: confirmed({
            subject: 'CAPTURE',
            amount: usd(10_000n),
            providerReference: 'ch_OTHER',
          }),
        }),
      () =>
        completeRefund(payment('PARTIALLY_REFUNDED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds: [refund(usd(4_000n), 'COMPLETED')],
          refundId: refund(usd(4_000n)).id,
          fact: confirmed({ subject: 'REFUND', amount: usd(3_000n) }),
        }),
      () =>
        confirmPayoutPaid(payout('PAID', { providerPayoutReference: 'po_RECORDED' }), {
          askedUnder: OPERATION_ID,
          fact: confirmed({
            subject: 'PAYOUT_PAID',
            amount: usd(8_700n),
            providerReference: 'po_OTHER',
          }),
        }),
      () =>
        confirmPayoutPaid(payout('PAID'), {
          askedUnder: OPERATION_ID,
          fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_000n) }),
        }),
    ]) {
      expect(refusal(run).details).toMatchObject({ reconciliation_required: true });
    }
  });
});

describe('second review MJ-1: Fixora and the provider clocks are never compared', () => {
  test("a refund the provider dates one second BEFORE the request is applied, at Fixora's time", () => {
    const requested = refund(usd(4_000n));
    const done = applied(
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [requested],
        refundId: requested.id,
        fact: confirmed({
          subject: 'REFUND',
          amount: usd(4_000n),
          occurredAt: new Date(requested.requestedAt.getTime() - 1000),
        }),
      }),
    );
    expect(done.change.state).toBe('PARTIALLY_REFUNDED');
    expect(done.completion.completedAt).toBe(APPLIED_AT);
    // the provider's time travels on the transition record as its statement only
    expect(done.transitions[0]?.fact?.occurredAt).toEqual(
      new Date(requested.requestedAt.getTime() - 1000),
    );
  });

  test('every row time a confirmation writes is appliedAt', () => {
    const at = APPLIED_AT;
    expect(
      applied(
        confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OPERATION_ID,
          appliedAt: at,
          authorizations: [],
          approvedPrice: PRICE_1,
          fact: confirmed({ subject: 'AUTHORIZATION', amount: usd(10_000n), occurredAt: T0 }),
        }),
      ).authorization.authorizedAt,
    ).toBe(at);
    expect(
      applied(
        openDispute(payment('CAPTURED'), {
          appliedAt: at,
          captures: [capture()],
          disputes: [],
          amount: usd(5_000n),
          providerReference: 'dp_TEST_1',
          fact: confirmed({ subject: 'DISPUTE', amount: usd(5_000n), occurredAt: T0 }),
        }),
      ).dispute.openedAt,
    ).toBe(at);
  });

  test("G-COM-005-49: a refund is applied also when Fixora's clock was set back since it was asked for", () => {
    const requested = refund(usd(4_000n));
    const appliedAt = new Date(requested.requestedAt.getTime() - 1);
    expect(
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt,
        captures: [capture()],
        refunds: [requested],
        refundId: requested.id,
        fact: confirmed({ subject: 'REFUND', amount: usd(4_000n) }),
      }),
    ).toMatchObject({ completion: { refundId: requested.id, completedAt: appliedAt } });
  });

  test("an applied time before a dispute was opened (both Fixora's clock) is a programming error", () => {
    expect(() =>
      resolveDispute(payment('DISPUTED'), {
        appliedAt: new Date(dispute().openedAt.getTime() - 1),
        disputes: [dispute()],
        disputeId: dispute().id,
        fact: confirmed({ subject: 'DISPUTE' }),
      }),
    ).toThrow(TypeError);
  });
});

/**
 * FIX-COM-006 review round one: the ask join (A1), the person's confirmation of a read-resolved fact
 * (ADR-0019 PC-5a option B), the source bound to its evidence (C6), the adjustment's own subject (C3)
 * and the recorded ask checked before an already-applied answer.
 */
describe('FIX-COM-006 review: what a provider fact must carry before it is applied', () => {
  const capturePending = (fact: unknown) =>
    confirmCapture(payment('CAPTURE_PENDING'), {
      askedUnder: OPERATION_ID,
      appliedAt: APPLIED_AT,
      authorizations: [authorization(1)],
      captures: [],
      fact,
    });

  test('A1: a fact about an object Fixora asked for that joined no record is not applicable', () => {
    for (const ask of [{ kind: 'HELD' }] as const) {
      expect(
        refusal(() => capturePending(confirmed({ subject: 'CAPTURE', amount: usd(10_000n), ask }))),
      ).toEqual({
        code: 'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
        details: {
          required: 'CONFIRMED',
          outcome: 'CONFIRMED',
          missing: 'RECORDED_ASK',
          reconciliation_required: true,
        },
      });
    }
  });

  test('PC-5a option B (second review Maj1): a fact settling a lost answer needs an operator argument', () => {
    const settlesLostAnswer = (origin: 'READ' | 'EVENT') =>
      Object.freeze({
        evidence: testPaymentFact({
          subject: 'CAPTURE',
          amount: usd(10_000n),
          ask: { kind: 'RECORDED', operationId: OPERATION_ID, amount: usd(10_000n) },
          needsConfirmation: true,
          origin:
            origin === 'READ'
              ? { kind: 'PROVIDER_READ', operationId: OPERATION_ID }
              : { kind: 'PROVIDER_EVENT', source: 'payments.test-provider', eventId: 'evt_TEST_1' },
        }),
        source:
          origin === 'READ'
            ? { kind: 'RECONCILIATION', reconciliationItemId: ITEM_ID }
            : EVENT_SOURCE,
      });
    const capture = (fact: unknown, confirmer?: unknown) =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact,
        ...(confirmer === undefined ? {} : { confirmer }),
      });
    for (const origin of ['READ', 'EVENT'] as const) {
      // no confirmer: not applied
      expect(refusal(() => capture(settlesLostAnswer(origin))).details).toMatchObject({
        missing: 'PERSON_CONFIRMATION',
        reconciliation_required: true,
      });
      // a job, or the payer, may not confirm
      expect(
        refusal(() => capture(settlesLostAnswer(origin), { kind: 'JOB', job: 'ReconcilePayments' }))
          .code,
      ).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
      expect(refusal(() => capture(settlesLostAnswer(origin), PAYER)).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      // a source can no longer name its own confirmer
      expect(
        refusal(() =>
          capture({
            ...settlesLostAnswer(origin),
            source: { ...settlesLostAnswer(origin).source, confirmedByUserId: STAFF_ID },
          }),
        ).details,
      ).toMatchObject({ missing: 'PERSON_CONFIRMATION' });
      // an operator confirms; the transition record carries the operator, from the argument
      const done = applied(capture(settlesLostAnswer(origin), STAFF));
      expect(done.transitions[0]?.fact).toMatchObject({ confirmedByUserId: STAFF_ID });
    }
  });

  test('second review Maj2: the ask must be the one Commerce asked under, not only the same amount', () => {
    expect(
      refusal(() =>
        confirmCapture(payment('CAPTURE_PENDING'), {
          askedUnder: '00000000-0000-4000-8000-000000000998',
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [],
          fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
    expect(() =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      } as never),
    ).toThrow(TypeError);
  });

  test('C6: the source names the evidence it came with: the operation id, the provider event id', () => {
    const answer = testPaymentFact({
      subject: 'CAPTURE',
      amount: usd(10_000n),
      origin: { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID },
    });
    expect(
      refusal(() =>
        capturePending({
          evidence: answer,
          source: {
            kind: 'PROVIDER_RESPONSE',
            operationId: '00000000-0000-4000-8000-000000000999',
          },
        }),
      ).code,
    ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
    expect(
      refusal(() =>
        capturePending(
          Object.freeze({
            evidence: testPaymentFact({ subject: 'CAPTURE', amount: usd(10_000n) }),
            source: { ...EVENT_SOURCE, eventId: 'evt_TEST_someone_else' },
          }),
        ),
      ).code,
    ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
    // a decline answer needs no invented provider reference
    expect(
      applied(
        failAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OPERATION_ID,
          fact: Object.freeze({
            evidence: testPaymentFact({
              subject: 'AUTHORIZATION',
              outcome: 'DECLINED',
              providerReference: null,
              ask: { kind: 'RECORDED', operationId: OPERATION_ID, amount: FIRST_PRICE.amount },
              origin: { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID },
            }),
            source: { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID },
          }),
        }),
      ).change.state,
    ).toBe('AUTH_FAILED');
  });

  test("C3: a raised hold's fact can never be offered as a first hold", () => {
    expect(
      refusal(() =>
        confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [],
          approvedPrice: FIRST_PRICE,
          fact: confirmed({ subject: 'AUTHORIZATION_ADJUSTMENT', amount: FIRST_PRICE.amount }),
        }),
      ).code,
    ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
  });

  test('the recorded ask is checked before an already-applied answer', () => {
    const recorded = { ...capture(usd(10_000n)), providerReference: 'ch_TEST_dup' };
    expect(
      refusal(() =>
        confirmCapture(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [recorded],
          fact: confirmed({
            subject: 'CAPTURE',
            amount: usd(10_000n),
            providerReference: 'ch_TEST_dup',
            askedAmount: usd(9_000n),
          }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
  });

  test('third review Maj2: the asked operation is compared on every fact, whatever child rows are passed', () => {
    const OTHER = '00000000-0000-4000-8000-000000000997';
    // a capture with no holds passed: no amount to compare, the operation id still is
    expect(
      refusal(() =>
        confirmCapture(payment('CAPTURE_PENDING'), {
          askedUnder: OTHER,
          appliedAt: APPLIED_AT,
          authorizations: [],
          captures: [],
          fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
    // declines compare it too
    expect(
      refusal(() =>
        failAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OTHER,
          fact: declined({ subject: 'AUTHORIZATION' }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
    expect(
      refusal(() =>
        failPayoutRelease(payout('RELEASE_PENDING'), {
          askedUnder: OTHER,
          fact: declined({ subject: 'PAYOUT_RELEASE' }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
    // and an already-applied payout answer is never reached with another operation's fact
    expect(
      refusal(() =>
        failPayoutRelease(payout('FAILED'), {
          askedUnder: OTHER,
          fact: declined({ subject: 'PAYOUT_RELEASE' }),
        }),
      ).details,
    ).toEqual({ rule: 'RECORDED_ASK_MISMATCH', reconciliation_required: true });
    // caller-supplied holds must be the payment's own
    expect(() =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        // a foreign hold of another amount: without the check it would answer an amount refusal
        authorizations: [{ ...authorization(1), paymentId: OTHER, amount: usd(9_000n) }],
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      }),
    ).toThrow(TypeError);
  });
});
