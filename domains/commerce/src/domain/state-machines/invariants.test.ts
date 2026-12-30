import { isAppError } from '@fixora/platform-errors';
import type { PaymentFactSubject } from '@fixora/platform-payments';
import { testPaymentFact } from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import { PAYMENT_STATES, PAYOUT_STATES } from '../value-objects/vocabulary.js';
import {
  APPLIED_AT,
  applied,
  EVENT_ID,
  EVENT_SOURCE,
  ITEM_ID,
  OPERATION_ID,
  NOW,
  PRICE_1,
  REFUND_2,
  RULE,
  STAFF,
  STAFF_ID,
  T1,
  UNKNOWN,
  V2,
  authorization,
  capture,
  confirmed,
  declined,
  dispute,
  favourable,
  payment,
  payout,
  refund,
  usd,
} from './fixtures.test-support.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmAuthorizationReplacement,
  confirmCapture,
  failAuthorization,
  openDispute,
  prepareRefund,
  requestCapture,
  resolveDispute,
} from './payment-operations.js';
import {
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPayoutRelease,
  markPayoutEligible,
} from './payout-operations.js';
import { PAYMENT_MACHINE, PAYOUT_MACHINE } from './transitions.js';

/**
 * Invariants 1 to 6 of Commerce specification section 6 and acceptance criteria 2 and 3 (FIX-COM-003
 * plan sections 5 and 6), one block each. Invariant 5 has its own file (`payout-eligibility.test.ts`);
 * invariant 4 is the source scan (`sources.test.ts`).
 */

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (isAppError(error)) return error.code;
    if (error instanceof TypeError) return 'TypeError';
    throw error;
  }
  return 'MOVED';
}

function detailsOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (isAppError(error)) return error.details;
  }
  return undefined;
}

/** Every operation a provider fact drives, in the state it is legal in, with its fact slot open. */
/**
 * Review M1: a confirmation that writes a money row must report the provider's amount. Since
 * FIX-COM-006 (plan D-8) a fact is minted evidence beside its Commerce source: a plain spec
 * `{ outcome, source, occurredAt?, amount? }` is minted here as the payments port would mint it, about
 * the move's own subject, with the amount the move records added to a confirmation that names none
 * (a spec with an `amount` key, even `null`, is passed as given). Anything else (UNKNOWN, a fixture's
 * `{ evidence, source }`, a malformed value, a `raw(...)` value) reaches the operation unchanged.
 */
const RAW = Symbol('raw');
const raw = (value: object): object => Object.freeze({ [RAW]: value });
const unwrap = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && RAW in value
    ? (value as Record<symbol, unknown>)[RAW]
    : value;

const withAmount =
  (
    subject: PaymentFactSubject,
    amount: ReturnType<typeof usd> | null,
    run: (f: unknown) => unknown,
    asked: ReturnType<typeof usd> | null = amount,
  ) =>
  (fact: unknown): unknown => {
    const given = unwrap(fact);
    if (
      given !== fact ||
      typeof fact !== 'object' ||
      fact === null ||
      !('source' in fact) ||
      'evidence' in fact
    ) {
      return run(given);
    }
    const spec = fact as Record<string, unknown>;
    const outcome = spec.outcome;
    if (outcome !== 'CONFIRMED' && outcome !== 'DECLINED') return run(fact);
    return run(
      confirmed({
        ...spec,
        subject,
        outcome,
        // a new hold is known only by its own reference (ADR-0023 RH-11)
        ...(subject === 'AUTHORIZATION_REPLACEMENT' && !('providerReference' in spec)
          ? { providerReference: 'pi_TEST_2' }
          : {}),
        ...(outcome === 'CONFIRMED' && amount !== null && !('amount' in spec) ? { amount } : {}),
        // review A1: the recorded ask is the amount the move records
        ...(asked !== null && !('askedAmount' in spec) ? { askedAmount: asked } : {}),
      }),
    );
  };

const PROVIDER_MOVES: readonly (readonly [
  string,
  'CONFIRMED' | 'DECLINED',
  (f: unknown) => unknown,
])[] = [
  [
    'confirmAuthorization -> AUTHORIZED',
    'CONFIRMED',
    withAmount('AUTHORIZATION', usd(10_000n), (fact) =>
      confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [],
        approvedPrice: PRICE_1,
        fact,
      }),
    ),
  ],
  [
    'failAuthorization -> AUTH_FAILED',
    'DECLINED',
    withAmount('AUTHORIZATION', null, (fact) =>
      failAuthorization(payment('AUTHORIZATION_PENDING'), { askedUnder: OPERATION_ID, fact }),
    ),
  ],
  [
    'confirmAuthorizationAdjustment (raised hold)',
    'CONFIRMED',
    withAmount('AUTHORIZATION_ADJUSTMENT', usd(12_000n), (fact) =>
      confirmAuthorizationAdjustment(payment('AUTHORIZED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: { scopeVersionId: V2, amount: usd(12_000n) },
        fact,
      }),
    ),
  ],
  [
    'confirmAuthorizationReplacement (a new hold)',
    'CONFIRMED',
    withAmount('AUTHORIZATION_REPLACEMENT', usd(12_000n), (fact) =>
      confirmAuthorizationReplacement(payment('AUTHORIZED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: { scopeVersionId: V2, amount: usd(12_000n) },
        replacedAuthorizationId: authorization(1).id,
        fact,
      }),
    ),
  ],
  [
    'confirmCapture -> CAPTURED',
    'CONFIRMED',
    withAmount('CAPTURE', usd(10_000n), (fact) =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact,
      }),
    ),
  ],
  [
    'completeRefund -> PARTIALLY_REFUNDED',
    'CONFIRMED',
    withAmount('REFUND', usd(4_000n), (fact) =>
      completeRefund(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(4_000n))],
        refundId: refund(usd(4_000n)).id,
        fact,
      }),
    ),
  ],
  [
    'completeRefund -> REFUNDED',
    'CONFIRMED',
    withAmount('REFUND', usd(4_000n), (fact) =>
      completeRefund(payment('PARTIALLY_REFUNDED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(6_000n), 'COMPLETED', REFUND_2), refund(usd(4_000n))],
        refundId: refund(usd(4_000n)).id,
        fact,
      }),
    ),
  ],
  [
    'openDispute -> DISPUTED',
    'CONFIRMED',
    withAmount('DISPUTE', usd(5_000n), (fact) =>
      openDispute(payment('CAPTURED'), {
        appliedAt: APPLIED_AT,
        disputes: [],
        captures: [capture()],
        amount: usd(5_000n),
        providerReference: 'dp_TEST_1',
        fact,
      }),
    ),
  ],
  [
    'resolveDispute (resolution)',
    'CONFIRMED',
    withAmount('DISPUTE', null, (fact) =>
      resolveDispute(payment('DISPUTED'), {
        appliedAt: APPLIED_AT,
        disputes: [dispute()],
        disputeId: dispute().id,
        fact,
      }),
    ),
  ],
  [
    'confirmPayoutRelease -> RELEASED',
    'CONFIRMED',
    withAmount('PAYOUT_RELEASE', usd(8_700n), (fact) =>
      confirmPayoutRelease(payout('RELEASE_PENDING'), { askedUnder: OPERATION_ID, fact }),
    ),
  ],
  [
    'failPayoutRelease -> FAILED',
    'DECLINED',
    withAmount(
      'PAYOUT_RELEASE',
      null,
      (fact) => failPayoutRelease(payout('RELEASE_PENDING'), { askedUnder: OPERATION_ID, fact }),
      usd(8_700n),
    ),
  ],
  [
    'confirmPayoutPaid -> PAID',
    'CONFIRMED',
    withAmount('PAYOUT_PAID', usd(8_700n), (fact) =>
      confirmPayoutPaid(payout('RELEASED'), { askedUnder: OPERATION_ID, fact }),
    ),
  ],
];

describe('invariant 6 and AC-3: provider-backed states only from a provider fact (decision D-5)', () => {
  test.each(PROVIDER_MOVES)(
    '%s: an UNKNOWN outcome never moves; the record stays pending',
    (_name, _required, run) => {
      expect(codeOf(() => run(UNKNOWN))).toBe('COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED');
      expect(detailsOf(() => run(UNKNOWN))).toMatchObject({
        outcome: 'UNKNOWN',
        reconciliation_required: true,
      });
    },
  );

  test.each(PROVIDER_MOVES)(
    '%s: the opposite outcome does not establish the move',
    (_name, required, run) => {
      const opposite = required === 'CONFIRMED' ? 'DECLINED' : 'CONFIRMED';
      expect(codeOf(() => run({ outcome: opposite, source: EVENT_SOURCE }))).toBe(
        'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
      );
    },
  );

  test.each(PROVIDER_MOVES)(
    '%s: a source that is not the provider is refused (a person or client say-so)',
    (_name, required, run) => {
      for (const source of [
        { kind: 'PERSON', userId: STAFF_ID },
        { kind: 'MANUAL' },
        null,
        undefined,
      ]) {
        const fact = { outcome: required, source, occurredAt: T1 };
        expect(
          codeOf(() => run(fact)),
          JSON.stringify(source),
        ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
      }
    },
  );

  test.each(PROVIDER_MOVES)(
    '%s: each provider-backed source establishes it',
    (_name, required, run) => {
      const sources = [EVENT_SOURCE, { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID }];
      for (const source of sources) {
        expect(
          codeOf(() => run({ outcome: required, source, occurredAt: T1 })),
          source.kind,
        ).toBe('MOVED');
      }
      // ADR-0019 PC-5a option B: a read-settled fact needs an operator, passed as the
      // operation's confirmer (its tests are in provider-path.test.ts); without one it is not applied
      const read = { kind: 'RECONCILIATION', reconciliationItemId: ITEM_ID };
      expect(codeOf(() => run({ outcome: required, source: read, occurredAt: T1 }))).toBe(
        'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
      );
    },
  );

  test.each(PROVIDER_MOVES)(
    '%s: a malformed argument or a malformed Commerce source is the caller error, never a move',
    (_name, required, run) => {
      for (const fact of [
        null,
        'CONFIRMED',
        {
          outcome: required,
          source: { kind: 'PROVIDER_EVENT', providerEventId: 'x', eventId: 'e' },
        },
        { outcome: required, source: { kind: 'PROVIDER_EVENT', providerEventId: EVENT_ID } },
        { outcome: required, source: { kind: 'PROVIDER_RESPONSE', operationId: 'x' } },
        { outcome: required, source: { kind: 'RECONCILIATION', reconciliationItemId: 'x' } },
      ]) {
        expect(
          codeOf(() => run(fact)),
          JSON.stringify(fact),
        ).toBe('TypeError');
      }
    },
  );

  // FIX-COM-006 plan D-8 (ADR-0019 PC-7): only evidence the payments port minted is a provider fact
  test.each(PROVIDER_MOVES)(
    '%s: a hand-built, copied, foreign-subject or mismatched-origin fact is refused',
    (_name, required, run) => {
      const source = EVENT_SOURCE;
      const genuine = confirmed({
        subject: 'CAPTURE',
        outcome: required,
        source,
        amount: usd(1n),
      }) as {
        readonly evidence: object;
      };
      for (const fact of [
        // the FIX-COM-003 shape, which anything can satisfy
        { outcome: required, source, occurredAt: T1, amount: usd(10_000n) },
        { outcome: 'SUCCEEDED' },
        // a copy of minted evidence is not minted evidence
        { evidence: { ...genuine.evidence }, source },
      ]) {
        expect(
          codeOf(() => run(raw(fact))),
          JSON.stringify(fact),
        ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
      }
      // minted evidence of a webhook named as the answer to Fixora's own call
      expect(
        codeOf(() =>
          run(
            raw({
              evidence: testPaymentFact({
                outcome: required,
                amount: usd(1n),
                origin: { kind: 'PROVIDER_EVENT', source: 'payments.test', eventId: 'e1' },
              }),
              source: { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID },
            }),
          ),
        ),
      ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
      // minted evidence about another subject (a refund is not a payout, a capture not a refund)
      const other: PaymentFactSubject = _name.startsWith('confirmPayoutPaid')
        ? 'CAPTURE'
        : 'PAYOUT_PAID';
      expect(
        codeOf(() =>
          run(
            raw({
              evidence: testPaymentFact({ subject: other, outcome: required, amount: usd(1n) }),
              source,
            }),
          ),
        ),
      ).toBe('COMMERCE_PROVIDER_FACT_REQUIRED');
      // minted UNKNOWN evidence never moves anything
      expect(
        codeOf(() => run(raw({ evidence: testPaymentFact({ outcome: 'UNKNOWN' }), source }))),
      ).toBe('COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED');
    },
  );

  test('no move into CAPTURED, REFUNDED, RELEASED or PAID exists without a fact argument (the table and the operations)', () => {
    const factOperations = new Set([
      'confirmCapture',
      // FIX-COM-005 box 4: a charge that the provider's own record shows
      'confirmReportedCharge',
      'completeRefund',
      'confirmPayoutRelease',
      'confirmPayoutPaid',
      // FIX-COM-005 box 4: two people on the provider's own record
      'confirmFailedPayoutPaid',
    ]);
    for (const target of ['CAPTURED', 'REFUNDED']) {
      for (const t of PAYMENT_MACHINE.transitions.filter((r) => r.to === target)) {
        // G-COM-005-37: back to CAPTURED, which a fact had already proven, when its only refund failed
        if (t.operation === 'takeBackRefund') {
          expect(`${t.from}>${t.to}`).toBe('PARTIALLY_REFUNDED>CAPTURED');
          continue;
        }
        // FIX-COM-005 box 4: no request of Fixora has a fact for it; two people take it from the provider's whole list
        if (t.operation === 'recordFoundRefund') {
          expect(`${t.from}>${t.to}`).toBe('PARTIALLY_REFUNDED>REFUNDED');
          continue;
        }
        expect(factOperations.has(t.operation), t.operation).toBe(true);
      }
    }
    for (const target of ['RELEASED', 'PAID']) {
      for (const t of PAYOUT_MACHINE.transitions.filter((r) => r.to === target)) {
        expect(factOperations.has(t.operation), t.operation).toBe(true);
      }
    }
  });

  test('a person pressing charge reaches CAPTURE_PENDING only, never CAPTURED', () => {
    const result = requestCapture(payment('AUTHORIZED'), {
      actor: STAFF,
      authorizations: [authorization(1)],
      currentApprovedPrice: PRICE_1,
      amount: PRICE_1.amount,
    });
    expect(result.change.state).toBe('CAPTURE_PENDING');
  });

  test('the transition record names the fact source and its id, never a provider reference', () => {
    const viaEvent = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({
          subject: 'CAPTURE',
          providerReference: 'ch_SECRET_1',
          amount: usd(10_000n),
        }),
      }),
    );
    expect(viaEvent.transitions[0]?.fact).toEqual({
      source: 'PROVIDER_EVENT',
      providerEventId: EVENT_ID,
      occurredAt: T1,
    });
    expect(JSON.stringify(viaEvent.transitions)).not.toContain('ch_SECRET_1');
    const viaResponse = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({
          subject: 'CAPTURE',
          source: { kind: 'PROVIDER_RESPONSE', operationId: OPERATION_ID },
          amount: usd(10_000n),
        }),
      }),
    );
    expect(viaResponse.transitions[0]?.fact).toEqual({
      source: 'PROVIDER_RESPONSE',
      occurredAt: T1,
      operationId: OPERATION_ID,
    });
    expect(JSON.stringify(viaResponse.transitions)).not.toContain('ch_SECRET_2');
  });
});

describe('invariant 1: the provider is authoritative for its facts', () => {
  test('a fact that reports another amount than the one recorded is refused (ambiguity fails closed)', () => {
    const cases: readonly (() => unknown)[] = [
      () =>
        confirmAuthorization(payment('AUTHORIZATION_PENDING'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [],
          approvedPrice: PRICE_1,
          fact: confirmed({
            subject: 'AUTHORIZATION',
            amount: usd(9_999n),
            askedAmount: usd(10_000n),
          }),
        }),
      () =>
        confirmCapture(payment('CAPTURE_PENDING'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [],
          fact: confirmed({ subject: 'CAPTURE', amount: usd(10_001n), askedAmount: usd(10_000n) }),
        }),
      () =>
        completeRefund(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds: [refund(usd(4_000n))],
          refundId: refund(usd(4_000n)).id,
          fact: confirmed({ subject: 'REFUND', amount: usd(4_001n), askedAmount: usd(4_000n) }),
        }),
      () =>
        confirmPayoutPaid(payout('RELEASED'), {
          askedUnder: OPERATION_ID,
          fact: confirmed({
            subject: 'PAYOUT_PAID',
            amount: usd(8_701n),
            askedAmount: usd(8_700n),
          }),
        }),
    ];
    for (const run of cases) {
      expect(codeOf(run)).toBe('COMMERCE_AMOUNT_NOT_ALLOWED');
      expect(detailsOf(run)).toEqual({
        rule: 'PROVIDER_AMOUNT_MISMATCH',
        reconciliation_required: true,
      });
    }
  });

  test('a fact that reports the recorded amount establishes the move', () => {
    const result = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      }),
    );
    expect(result.change.state).toBe('CAPTURED');
    // D-26: the row time is Fixora's applied time, never the provider's
    expect(result.capture.capturedAt).toBe(APPLIED_AT);
  });
});

describe('invariant 2: a replayed confirmation never moves twice', () => {
  test('a capture confirmation replayed after the move is refused by the table and by the recorded capture', () => {
    expect(
      codeOf(() =>
        confirmCapture(payment('CAPTURED'), {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          authorizations: [authorization(1)],
          captures: [],
          fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
        }),
      ),
    ).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    expect(
      codeOf(() =>
        confirmCapture(payment('CAPTURE_PENDING'), {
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
      ),
    ).toBe('COMMERCE_PRECONDITION_NOT_MET');
    // the same capture confirmed again (same reference and amount) is already applied (m-2)
    expect(
      confirmCapture(payment('CAPTURED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [capture()],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      }),
    ).toEqual({ outcome: 'ALREADY_APPLIED' });
  });

  test('the same inputs give the same change: the operations are pure', () => {
    const run = () =>
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      });
    expect(run()).toEqual(run());
    expect(applied(run()).change.version).toBe(payment('CAPTURE_PENDING').version);
  });
});

describe('invariant 3: a provider event source names the one recorded event row', () => {
  test('the event id is carried into the record, so a redelivered event (refused by the database) cannot move twice', () => {
    const result = applied(
      failAuthorization(payment('AUTHORIZATION_PENDING'), {
        askedUnder: OPERATION_ID,
        fact: declined({ subject: 'AUTHORIZATION' }),
      }),
    );
    expect(result.transitions[0]?.fact).toEqual({
      source: 'PROVIDER_EVENT',
      providerEventId: EVENT_ID,
      occurredAt: T1,
    });
  });
});

describe('AC-2: capture before authorization, a second capture and a refund above the captured amount are refused', () => {
  test('a capture before authorization is refused in every state before AUTHORIZED', () => {
    for (const state of ['CREATED', 'AUTHORIZATION_PENDING', 'AUTH_FAILED'] as const) {
      expect(
        codeOf(() =>
          requestCapture(payment(state), {
            actor: STAFF,
            authorizations: [authorization(1)],
            currentApprovedPrice: PRICE_1,
            amount: PRICE_1.amount,
          }),
        ),
        state,
      ).toBe('COMMERCE_INVALID_STATE_TRANSITION');
      expect(
        codeOf(() =>
          confirmCapture(payment(state), {
            askedUnder: OPERATION_ID,
            appliedAt: APPLIED_AT,
            authorizations: [authorization(1)],
            captures: [],
            fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
          }),
        ),
        state,
      ).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    }
  });

  test('an authorized payment with no hold recorded cannot be captured', () => {
    expect(
      detailsOf(() =>
        requestCapture(payment('AUTHORIZED'), {
          actor: STAFF,
          authorizations: [],
          currentApprovedPrice: PRICE_1,
          amount: PRICE_1.amount,
        }),
      ),
    ).toEqual({ precondition: 'NO_AUTHORIZATION' });
  });

  test('a second capture is refused from every state after the first', () => {
    for (const state of [
      'CAPTURE_PENDING',
      'CAPTURED',
      'PARTIALLY_REFUNDED',
      'REFUNDED',
      'DISPUTED',
    ] as const) {
      expect(
        codeOf(() =>
          requestCapture(payment(state), {
            actor: STAFF,
            authorizations: [authorization(1)],
            currentApprovedPrice: PRICE_1,
            amount: PRICE_1.amount,
          }),
        ),
        state,
      ).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    }
    expect(
      detailsOf(() =>
        confirmCapture(payment('CAPTURE_PENDING'), {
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
      ),
    ).toEqual({ precondition: 'CAPTURE_ALREADY_RECORDED', reconciliation_required: true });
  });

  test('a capture of anything but the held approved price is refused (OD-COM-001-01 placeholder)', () => {
    for (const amount of [usd(9_999n), usd(10_001n), usd(5_000n)]) {
      expect(
        detailsOf(() =>
          requestCapture(payment('AUTHORIZED'), {
            actor: STAFF,
            authorizations: [authorization(1)],
            currentApprovedPrice: PRICE_1,
            amount,
          }),
        ),
      ).toEqual({ rule: 'CAPTURE_NOT_HELD_PRICE' });
    }
  });

  test('a refund above the captured amount is refused, counting requested and completed refunds', () => {
    const run = (
      state: 'CAPTURED' | 'PARTIALLY_REFUNDED',
      refunds: ReturnType<typeof refund>[],
      minor: bigint,
    ) =>
      detailsOf(() =>
        prepareRefund(payment(state), {
          actor: STAFF,
          captures: [capture()],
          refunds,
          amount: usd(minor),
          requestedAt: NOW,
        }),
      );
    expect(run('CAPTURED', [], 10_001n)).toEqual({ rule: 'REFUND_EXCEEDS_REFUNDABLE' });
    expect(run('CAPTURED', [refund(usd(6_000n))], 4_001n)).toEqual({
      rule: 'REFUND_EXCEEDS_REFUNDABLE',
    });
    expect(run('PARTIALLY_REFUNDED', [refund(usd(6_000n), 'COMPLETED')], 4_001n)).toEqual({
      rule: 'REFUND_EXCEEDS_REFUNDABLE',
    });
    expect(run('PARTIALLY_REFUNDED', [refund(usd(6_000n), 'COMPLETED')], 4_000n)).toBeUndefined();
    expect(run('CAPTURED', [refund(usd(6_000n))], 4_000n)).toBeUndefined();
  });

  test('no refund before a capture: refused in every state before CAPTURED', () => {
    for (const state of PAYMENT_STATES.filter(
      (s) => !['CAPTURED', 'PARTIALLY_REFUNDED'].includes(s),
    )) {
      expect(
        codeOf(() =>
          prepareRefund(payment(state), {
            actor: STAFF,
            captures: [capture()],
            refunds: [],
            amount: usd(1n),
            requestedAt: NOW,
          }),
        ),
        state,
      ).toBe('COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE');
    }
  });
});

describe('every state of both machines is covered by the fixtures', () => {
  test('the fixtures build every state', () => {
    for (const state of PAYMENT_STATES) expect(payment(state).state).toBe(state);
    for (const state of PAYOUT_STATES) expect(payout(state).state).toBe(state);
    expect(
      markPayoutEligible(payout('NOT_ELIGIBLE'), { facts: favourable(), rule: RULE, now: NOW })
        .change.state,
    ).toBe('ELIGIBLE');
  });
});
