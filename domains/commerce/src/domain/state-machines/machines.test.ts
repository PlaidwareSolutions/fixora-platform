import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { Payment, Payout } from '../aggregates/model.js';
import {
  PAYMENT_STATES,
  PAYOUT_STATES,
  type PaymentState,
  type PayoutState,
} from '../value-objects/vocabulary.js';
import type { TransitionRecord } from './common.js';
import {
  APPLIED_AT,
  applied,
  JOB,
  NOW,
  PAYER,
  PRICE_1,
  PRICE_2,
  REFUND_2,
  RULE,
  STAFF,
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
  ITEM_ID,
  OPERATION_ID,
} from './fixtures.test-support.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmAuthorizationRelease,
  confirmAuthorizationReplacement,
  endRefusedRelease,
  confirmCapture,
  endUntakenAuthorization,
  endUnchargedPayment,
  failAuthorization,
  openDispute,
  recordFoundRefund,
  takeBackRefund,
  prepareAuthorizationAdjustment,
  prepareAuthorizationReplacement,
  prepareRefund,
  requestAuthorization,
  requestAuthorizationRelease,
  withdrawUnsentRelease,
  confirmReportedCharge,
  requestCapture,
  requestKeptHoldCharge,
  withdrawKeptHoldCharge,
  retryDeclinedCapture,
  resolveDispute,
  retryDeclinedRefund,
  giveBackOutside,
  withdrawUnsentRefund,
} from './payment-operations.js';
import {
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPayoutRelease,
  markPayoutEligible,
  placePayoutHold,
  requestPayoutRelease,
  retryPayoutRelease,
  failReleasedPayout,
  failPaidPayout,
  confirmFailedPayoutPaid,
  startPayoutAgain,
} from './payout-operations.js';
import { amendmentEdges, edgesOf, specificationEdges } from './spec-states.test-support.js';
import {
  MACHINES,
  type MachineDefinition,
  type PAYMENT_CHILD_OPERATION_STATES,
  PAYMENT_MACHINE,
  PAYMENT_OPERATIONS,
  PAYMENT_STATES_ALLOWING_ANOTHER,
  PAYOUT_MACHINE,
  PAYOUT_OPERATIONS,
  type PaymentOperation,
  type PayoutOperation,
  isLegalMove,
  targetOf,
} from './transitions.js';

/**
 * The mechanical guards of FIX-COM-003 (plan section 6, AC-1). Derived from Commerce specification
 * section 5, not from a list in this file:
 *  - each table's (from, to) pairs EQUAL the arrows of section 5 as drawn: nothing added or missing;
 *  - every (state, operation) pair is driven through the REAL operation, with context that satisfies
 *    every other rule, so a refusal can only be the table's: it must succeed exactly where the table
 *    has a row and refuse with `COMMERCE_INVALID_STATE_TRANSITION` everywhere else;
 *  - every (from, to) state pair is asserted legal or refused.
 */

/**
 * The arrows the amendments of 2026-12-28 and 2026-12-29 add: a payment whose hold ended before the charge
 * (G-COM-005-14), also before one was asked for (G-COM-002-16).
 */
const HOLD_ENDED = ['AUTHORIZED>AUTH_FAILED', 'CAPTURE_PENDING>AUTH_FAILED'];
/** And a refund that was recorded as paid and failed at the provider afterwards (G-COM-005-37). */
const REFUND_TAKEN_BACK = ['PARTIALLY_REFUNDED>CAPTURED', 'REFUNDED>PARTIALLY_REFUNDED'];
const isOfPayment = (edge: string): boolean => [...HOLD_ENDED, ...REFUND_TAKEN_BACK].includes(edge);
const PAYMENT_EDGES = [...specificationEdges('Payment'), ...amendmentEdges().filter(isOfPayment)];
// section 5 as drawn, with the arrows of the dated amendment of 2026-12-02 (the failed payout)
const PAYOUT_EDGES = [
  ...specificationEdges('Payout'),
  ...amendmentEdges().filter((edge) => !isOfPayment(edge)),
];

function outcome(run: () => unknown): { readonly code: string } | { readonly value: unknown } {
  try {
    return { value: run() };
  } catch (error) {
    if (isAppError(error)) return { code: error.code };
    throw error;
  }
}

describe('the machines are exactly specification section 5 (decision D-3)', () => {
  test('the Payment arrows are parsed as drawn: 19 edges, AUTH_FAILED under AUTHORIZATION_PENDING, DISPUTED under CAPTURED', () => {
    expect(specificationEdges('Payment').sort()).toEqual(
      [
        'CREATED>AUTHORIZATION_PENDING',
        'AUTHORIZATION_PENDING>AUTHORIZED',
        'AUTHORIZED>CAPTURE_PENDING',
        'CAPTURE_PENDING>CAPTURED',
        'AUTHORIZATION_PENDING>AUTH_FAILED',
        'CAPTURED>PARTIALLY_REFUNDED',
        'PARTIALLY_REFUNDED>REFUNDED',
        'CAPTURED>DISPUTED',
        // G-COM-005-16: a dispute of a recorded charge of which a part was given back
        'PARTIALLY_REFUNDED>DISPUTED',
        // G-COM-004-1 step 3: the hold of an ended job is freed (ADR-0023)
        'AUTHORIZED>VOID_PENDING',
        'CAPTURE_PENDING>VOID_PENDING',
        'VOID_PENDING>VOIDED',
        'VOID_PENDING>AUTHORIZED',
        'VOID_PENDING>CAPTURE_PENDING',
        // FIX-COM-005 box 4: a charge the provider reported, and a decided charge taken back
        'VOID_PENDING>CAPTURED',
        'AUTHORIZED>CAPTURED',
        // G-COM-005-16: a charge of a hold that Fixora never recorded, or on a payment that had ended
        'AUTHORIZATION_PENDING>CAPTURED',
        'AUTH_FAILED>CAPTURED',
        'CAPTURE_PENDING>AUTHORIZED',
      ].sort(),
    );
    expect(PAYMENT_EDGES).not.toContain('REFUNDED>DISPUTED');
    expect(PAYMENT_EDGES).not.toContain('CAPTURED>REFUNDED');
  });

  test('the Payout arrows are parsed as drawn: 6 edges, FAILED under RELEASE_PENDING', () => {
    expect([...specificationEdges('Payout')].sort()).toEqual(
      [
        'NOT_ELIGIBLE>ELIGIBLE',
        'ELIGIBLE>HOLD',
        'HOLD>RELEASE_PENDING',
        'RELEASE_PENDING>RELEASED',
        'RELEASED>PAID',
        'RELEASE_PENDING>FAILED',
      ].sort(),
    );
  });

  test('the parser reads each drawing rule (plants)', () => {
    expect([...edgesOf('A_A -> B_B -> C_C\n       \\-> D_D')].sort()).toEqual(
      ['A_A>B_B', 'B_B>C_C', 'B_B>D_D'].sort(),
    );
    expect([...edgesOf('A_A -> B_B -> C_C\n           -> D_D')].sort()).toEqual(
      ['A_A>B_B', 'B_B>C_C', 'B_B>D_D'].sort(),
    );
    expect([...edgesOf('A_A -> B_B\n-> C_C')].sort()).toEqual(['A_A>B_B', 'B_B>C_C'].sort());
    expect(() => edgesOf('A_A -> B_B\n  -> C_C')).toThrow();
  });

  test('the dated amendments add exactly the two arrows of the failed payout (owner decision 2026-12-02), the two of a payout corrected by two people (2026-12-29), the two of a hold that ended (G-COM-005-14, G-COM-002-16) and the two of a refund taken back (G-COM-005-37)', () => {
    expect(amendmentEdges().sort()).toEqual([
      ...HOLD_ENDED,
      'FAILED>PAID',
      'FAILED>RELEASE_PENDING',
      'PAID>FAILED',
      ...REFUND_TAKEN_BACK,
      'RELEASED>FAILED',
    ]);
  });

  test.each([
    ['Payment', PAYMENT_MACHINE, PAYMENT_EDGES],
    ['Payout', PAYOUT_MACHINE, PAYOUT_EDGES],
  ] as const)(
    '%s: the table moves along exactly the specification arrows, each once',
    (_name, machine, edges) => {
      const table = (machine as MachineDefinition<string, string>).transitions.map(
        (t) => `${t.from}>${t.to}`,
      );
      // two operations use each of these arrows, each for its own reason (G-COM-002-2, G-COM-004-1); no
      // other arrow repeats
      const shared =
        machine === (PAYMENT_MACHINE as unknown)
          ? [
              'AUTHORIZATION_PENDING>AUTH_FAILED',
              'VOID_PENDING>VOIDED',
              // FIX-COM-005 box 4: a charge that Fixora asked for, and one that only the provider told of
              'CAPTURE_PENDING>CAPTURED',
              // a refund that Fixora asked for, and one that only the provider's list tells of
              'CAPTURED>PARTIALLY_REFUNDED',
              'PARTIALLY_REFUNDED>REFUNDED',
            ]
          : [];
      expect([...table].sort()).toEqual([...edges, ...shared].sort());
      const states = new Set(edges.flatMap((e) => e.split('>')));
      expect([...machine.states].sort()).toEqual([...states].sort());
    },
  );

  test('every (from, to) state pair is legal exactly when it is an arrow', () => {
    for (const from of PAYMENT_STATES) {
      for (const to of PAYMENT_STATES) {
        expect(isLegalMove(PAYMENT_MACHINE, from, to), `${from}>${to}`).toBe(
          PAYMENT_EDGES.includes(`${from}>${to}`),
        );
      }
    }
    for (const from of PAYOUT_STATES) {
      for (const to of PAYOUT_STATES) {
        expect(isLegalMove(PAYOUT_MACHINE, from, to), `${from}>${to}`).toBe(
          PAYOUT_EDGES.includes(`${from}>${to}`),
        );
      }
    }
  });
});

describe('every machine is well formed', () => {
  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is initial or entered; the initial state is entered by none',
    (_name, machine) => {
      for (const state of machine.states) {
        const entered = machine.transitions.some((t) => t.to === state);
        expect(entered || state === machine.initial, state).toBe(true);
      }
      expect(machine.transitions.filter((t) => t.to === machine.initial)).toEqual([]);
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is exactly one of left-by-a-row and terminal',
    (_name, machine) => {
      for (const state of machine.states) {
        const left = machine.transitions.some((t) => t.from === state);
        expect(left !== machine.terminal.includes(state), state).toBe(true);
      }
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: no row repeats a (state, operation) pair, none loops, every state is known',
    (_name, machine) => {
      const pairs = machine.transitions.map((t) => `${t.from}|${t.operation}`);
      expect(new Set(pairs).size).toBe(pairs.length);
      for (const t of machine.transitions) {
        expect(machine.states).toContain(t.from);
        expect(machine.states).toContain(t.to);
        expect(t.from).not.toBe(t.to);
      }
    },
  );

  test('the machines hold the FIX-COM-001 vocabularies; initial and terminal sets are as planned', () => {
    expect(PAYMENT_MACHINE.states).toBe(PAYMENT_STATES);
    expect(PAYOUT_MACHINE.states).toBe(PAYOUT_STATES);
    expect(PAYMENT_MACHINE.initial).toBe('CREATED');
    expect(PAYOUT_MACHINE.initial).toBe('NOT_ELIGIBLE');
    expect([...PAYMENT_MACHINE.terminal]).toEqual(['DISPUTED', 'VOIDED']);
    // a payout recorded as paid can turn out failed (FIX-COM-005 box 4)
    expect([...PAYOUT_MACHINE.terminal]).toEqual([]);
  });

  test('every operation names at least one row', () => {
    for (const op of PAYMENT_OPERATIONS) {
      expect(
        PAYMENT_MACHINE.transitions.some((t) => t.operation === op),
        op,
      ).toBe(true);
    }
    for (const op of PAYOUT_OPERATIONS) {
      expect(
        PAYOUT_MACHINE.transitions.some((t) => t.operation === op),
        op,
      ).toBe(true);
    }
  });
});

/** Each payment operation with context that satisfies every rule but the table. */
const PAYMENT_RUNS: Record<PaymentOperation, (p: Payment) => unknown> = {
  requestAuthorization: (p) => requestAuthorization(p, { actor: PAYER, approvedPrice: PRICE_1 }),
  confirmAuthorization: (p) =>
    confirmAuthorization(p, {
      askedUnder: OPERATION_ID,
      appliedAt: APPLIED_AT,
      authorizations: [],
      approvedPrice: PRICE_1,
      fact: confirmed({ subject: 'AUTHORIZATION', amount: PRICE_1.amount }),
    }),
  failAuthorization: (p) =>
    failAuthorization(p, {
      askedUnder: OPERATION_ID,
      fact: declined({ subject: 'AUTHORIZATION' }),
    }),
  endUntakenAuthorization: (p) => endUntakenAuthorization(p, { basis: 'NOT_TAKEN' }),
  endUnchargedPayment: (p) => endUnchargedPayment(p, { basis: 'HOLD_GONE', captures: [] }),
  requestCapture: (p) =>
    requestCapture(p, {
      actor: STAFF,
      authorizations: [authorization(1)],
      currentApprovedPrice: PRICE_1,
      amount: PRICE_1.amount,
    }),
  confirmCapture: (p) =>
    confirmCapture(p, {
      askedUnder: OPERATION_ID,
      appliedAt: APPLIED_AT,
      authorizations: [authorization(1)],
      captures: [],
      fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
    }),
  confirmReportedCharge: (p) =>
    confirmReportedCharge(p, {
      askedUnder: OPERATION_ID,
      appliedAt: APPLIED_AT,
      authorizations: [authorization(1)],
      captures: [],
      fact: confirmed({ subject: 'CAPTURE', amount: usd(10_000n) }),
      confirmer: STAFF,
      ...(p.state === 'VOID_PENDING' ? {} : { heldAsk: usd(10_000n) }),
    }),
  withdrawKeptHoldCharge: (p) => withdrawKeptHoldCharge(p, { chargeAskedBefore: false }),
  requestAuthorizationRelease: (p) =>
    requestAuthorizationRelease(p, {
      authorizations: [authorization(1)],
      standing: { chargeRuledOut: true, earlierRequestUndecided: false },
    }),
  confirmAuthorizationRelease: (p) =>
    confirmAuthorizationRelease(p, {
      askedUnder: OPERATION_ID,
      authorizations: [authorization(1)],
      fact: confirmed({
        subject: 'AUTHORIZATION_RELEASE',
        amount: PRICE_1.amount,
        providerReference: authorization(1).providerReference,
      }),
    }),
  endRefusedRelease: (p) => endRefusedRelease(p, { standing: { chargeRuledOut: true } }),
  withdrawReleaseToHold: (p) => withdrawUnsentRelease(p, { chargeAsked: false }),
  withdrawReleaseToCharge: (p) => withdrawUnsentRelease(p, { chargeAsked: true }),
  completeRefund: (p) =>
    p.state === 'PARTIALLY_REFUNDED'
      ? // the refund that brings the completed total to the captured amount
        completeRefund(p, {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds: [refund(usd(6_000n), 'COMPLETED', REFUND_2), refund(usd(4_000n))],
          refundId: refund(usd(4_000n)).id,
          fact: confirmed({ subject: 'REFUND', amount: usd(4_000n) }),
        })
      : completeRefund(p, {
          askedUnder: OPERATION_ID,
          appliedAt: APPLIED_AT,
          captures: [capture()],
          refunds: [refund(usd(4_000n))],
          refundId: refund(usd(4_000n)).id,
          fact: confirmed({ subject: 'REFUND', amount: usd(4_000n) }),
        }),
  takeBackRefund: (p) =>
    takeBackRefund(p, {
      refunds: [refund(usd(4_000n), 'COMPLETED')],
      refundId: refund(usd(4_000n)).id,
      readByUserId: 'staff-who-asked',
      confirmedByUserId: 'staff-who-confirms',
    }),
  recordFoundRefund: (p) =>
    recordFoundRefund(p, {
      captures: [capture()],
      refunds: p.state === 'PARTIALLY_REFUNDED' ? [refund(usd(4_000n), 'COMPLETED')] : [],
      amount: p.state === 'PARTIALLY_REFUNDED' ? usd(6_000n) : usd(4_000n),
      providerReference: 're_FOUND_1',
      readByUserId: 'staff-who-asked',
      confirmedByUserId: 'staff-who-confirms',
      outside: usd(0n),
    }),
  openDispute: (p) =>
    openDispute(p, {
      appliedAt: APPLIED_AT,
      disputes: [],
      captures: [capture()],
      amount: usd(5_000n),
      providerReference: 'dp_TEST_1',
      fact: confirmed({ subject: 'DISPUTE', amount: usd(5_000n) }),
      // after a part refund only a charge that two people took into the record has this arrow (G-COM-005-16)
      recordedCharge: p.state === 'PARTIALLY_REFUNDED',
    }),
};

/** The provider's own record, read by a person. */
const READ_SOURCE = Object.freeze({
  kind: 'RECONCILIATION' as const,
  reconciliationItemId: ITEM_ID,
});

const PAYOUT_RUNS: Record<PayoutOperation, (p: Payout) => unknown> = {
  markPayoutEligible: (p) => markPayoutEligible(p, { facts: favourable(), rule: RULE, now: NOW }),
  placePayoutHold: (p) => placePayoutHold(p),
  requestPayoutRelease: (p) =>
    requestPayoutRelease(p, { actor: STAFF, facts: favourable(), rule: RULE, now: NOW }),
  confirmPayoutRelease: (p) =>
    confirmPayoutRelease(p, {
      askedUnder: OPERATION_ID,
      fact: confirmed({ subject: 'PAYOUT_RELEASE', amount: usd(8_700n) }),
    }),
  failPayoutRelease: (p) =>
    failPayoutRelease(p, {
      askedUnder: OPERATION_ID,
      fact: declined({ subject: 'PAYOUT_RELEASE' }),
    }),
  confirmPayoutPaid: (p) =>
    confirmPayoutPaid(p, {
      askedUnder: OPERATION_ID,
      fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_700n) }),
    }),
  retryPayoutRelease: (p) =>
    retryPayoutRelease(p, { actor: STAFF, facts: favourable(), rule: RULE, now: NOW }),
  failReleasedPayout: (p) =>
    failReleasedPayout(p, {
      askedUnder: OPERATION_ID,
      fact: declined({ subject: 'PAYOUT_PAID' }),
    }),
  failPaidPayout: (p) =>
    failPaidPayout(p, {
      askedUnder: OPERATION_ID,
      fact: declined({ subject: 'PAYOUT_PAID', source: READ_SOURCE }),
      confirmer: STAFF,
    }),
  confirmFailedPayoutPaid: (p) =>
    confirmFailedPayoutPaid(p, {
      askedUnder: OPERATION_ID,
      fact: confirmed({ subject: 'PAYOUT_PAID', amount: usd(8_700n), source: READ_SOURCE }),
      confirmer: STAFF,
    }),
};

function expectMove(
  result: unknown,
  machine: MachineDefinition<string, string>,
  from: string,
  operation: string,
  to: string,
): void {
  const r = result as {
    readonly change: { readonly state: string; readonly version: number };
    readonly transitions: readonly TransitionRecord[];
  };
  expect(r.change.state).toBe(to);
  expect(r.transitions).toHaveLength(1);
  expect(r.transitions[0]).toMatchObject({ aggregate: machine.aggregate, operation, from, to });
}

/**
 * Second review m-2, written out: the pairs where the run's fact is one the record already shows
 * (a decline of a failed payment or payout, a release or payment of a payout already there, with
 * the payout's own reference and amount), which are already applied, not refused.
 */
const ALREADY_APPLIED_PAIRS = new Set([
  'VOIDED|confirmAuthorizationRelease',
  'AUTH_FAILED|failAuthorization',
  'FAILED|failPayoutRelease',
  'FAILED|failReleasedPayout',
  'FAILED|failPaidPayout',
  'PAID|confirmFailedPayoutPaid',
  'RELEASED|confirmPayoutRelease',
  'PAID|confirmPayoutRelease',
  'PAID|confirmPayoutPaid',
]);

describe('every (state, operation) pair through the real operation (AC-1)', () => {
  test.each(
    PAYMENT_STATES.flatMap((s) => PAYMENT_OPERATIONS.map((o) => [s, o] as const))
      // G-COM-005-5: a further dispute, which moves no state (`openFurtherDispute` below)
      // and a record taken back beside a dispute (G-COM-002-26): the payment stays DISPUTED
      .filter(([s, o]) => !(s === 'DISPUTED' && (o === 'openDispute' || o === 'takeBackRefund'))),
  )('Payment %s x %s', (state: PaymentState, operation: PaymentOperation) => {
    const to = targetOf(PAYMENT_MACHINE, state, operation);
    const result = outcome(() => PAYMENT_RUNS[operation](payment(state)));
    if (ALREADY_APPLIED_PAIRS.has(`${state}|${operation}`)) {
      expect(result).toEqual({ value: { outcome: 'ALREADY_APPLIED' } });
    } else if (to === undefined) {
      expect(result).toEqual({ code: 'COMMERCE_INVALID_STATE_TRANSITION' });
    } else {
      expect('value' in result, JSON.stringify(result)).toBe(true);
      if ('value' in result) expectMove(result.value, PAYMENT_MACHINE, state, operation, to);
    }
  });

  test.each(PAYOUT_STATES.flatMap((s) => PAYOUT_OPERATIONS.map((o) => [s, o] as const)))(
    'Payout %s x %s',
    (state: PayoutState, operation: PayoutOperation) => {
      const to = targetOf(PAYOUT_MACHINE, state, operation);
      const result = outcome(() => PAYOUT_RUNS[operation](payout(state)));
      if (ALREADY_APPLIED_PAIRS.has(`${state}|${operation}`)) {
        expect(result).toEqual({ value: { outcome: 'ALREADY_APPLIED' } });
      } else if (to === undefined) {
        expect(result).toEqual({ code: 'COMMERCE_INVALID_STATE_TRANSITION' });
      } else {
        expect('value' in result, JSON.stringify(result)).toBe(true);
        if ('value' in result) expectMove(result.value, PAYOUT_MACHINE, state, operation, to);
      }
    },
  );

  test('G-COM-002-26: a refund that failed afterwards is taken back beside a dispute without a move', () => {
    expect(PAYMENT_RUNS.takeBackRefund(payment('DISPUTED'))).toMatchObject({
      change: { state: 'DISPUTED' },
      transitions: [],
    });
  });

  test('the refusal names the machine, the state and the operation; on a provider path it asks for reconciliation (review M2)', () => {
    try {
      PAYMENT_RUNS.confirmCapture(payment('AUTHORIZED'));
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.details).toEqual({
        aggregate: 'Payment',
        from: 'AUTHORIZED',
        operation: 'confirmCapture',
        reconciliation_required: true,
      });
    }
  });
});

/**
 * Plan section 3, written out here rather than read from `PAYMENT_CHILD_OPERATION_STATES`, so the
 * test does not compare the table with itself (the FIX-SVC-003 review m7 lesson).
 */
const PLANNED_CHILD_STATES = {
  prepareAuthorizationAdjustment: ['AUTHORIZED'],
  confirmAuthorizationAdjustment: ['AUTHORIZED'],
  // ADR-0023 RH-11: a new hold in place of the one that is held
  prepareAuthorizationReplacement: ['AUTHORIZED'],
  confirmAuthorizationReplacement: ['AUTHORIZED'],
  prepareRefund: ['CAPTURED', 'PARTIALLY_REFUNDED'],
  // G-COM-005-5: one more dispute of a payment already disputed
  openFurtherDispute: ['DISPUTED'],
  resolveDispute: ['DISPUTED'],
  retryDeclinedCapture: ['CAPTURE_PENDING'],
  // FIX-COM-005 box 4: after an earlier charge that took nothing
  requestKeptHoldCharge: ['CAPTURE_PENDING'],
  retryDeclinedRefund: ['CAPTURED', 'PARTIALLY_REFUNDED'],
  // G-COM-005-40
  giveBackOutside: ['CAPTURED', 'PARTIALLY_REFUNDED'],
  withdrawUnsentRefund: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
} as const satisfies Record<keyof typeof PAYMENT_CHILD_OPERATION_STATES, readonly PaymentState[]>;

describe('operations that move no state run only in their states', () => {
  const RUNS: Record<keyof typeof PAYMENT_CHILD_OPERATION_STATES, (p: Payment) => unknown> = {
    prepareAuthorizationAdjustment: (p) =>
      prepareAuthorizationAdjustment(p, {
        actor: PAYER,
        authorizations: [authorization(1)],
        approvedPrice: PRICE_2,
      }),
    confirmAuthorizationAdjustment: (p) =>
      confirmAuthorizationAdjustment(p, {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: PRICE_2,
        fact: confirmed({ subject: 'AUTHORIZATION_ADJUSTMENT', amount: PRICE_2.amount }),
      }),
    prepareAuthorizationReplacement: (p) =>
      prepareAuthorizationReplacement(p, {
        actor: PAYER,
        authorizations: [authorization(1)],
        approvedPrice: PRICE_2,
        now: authorization(1).authorizedAt,
      }),
    confirmAuthorizationReplacement: (p) =>
      confirmAuthorizationReplacement(p, {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        approvedPrice: PRICE_2,
        replacedAuthorizationId: authorization(1).id,
        fact: confirmed({
          subject: 'AUTHORIZATION_REPLACEMENT',
          amount: PRICE_2.amount,
          providerReference: 'pi_TEST_2',
        }),
      }),
    prepareRefund: (p) =>
      prepareRefund(p, {
        actor: STAFF,
        captures: [capture()],
        refunds: [],
        amount: usd(1_000n),
        requestedAt: NOW,
      }),
    // `CAPTURED` has the arrow of the first dispute, so this one names it for the other states only
    openFurtherDispute: (p) =>
      openDispute(p, {
        appliedAt: APPLIED_AT,
        captures: [capture()],
        disputes: [dispute()],
        amount: usd(1_000n),
        providerReference: 'dp_TEST_2',
        fact: confirmed({ subject: 'DISPUTE', amount: usd(1_000n) }),
      }),
    resolveDispute: (p) =>
      resolveDispute(p, {
        appliedAt: APPLIED_AT,
        disputes: [dispute()],
        disputeId: dispute().id,
        fact: confirmed({ subject: 'DISPUTE' }),
      }),
    retryDeclinedCapture: (p) =>
      retryDeclinedCapture(p, {
        actor: STAFF,
        authorizations: [authorization(1)],
        currentApprovedPrice: PRICE_1,
        amount: PRICE_1.amount,
        standing: {
          everyDeclineProven: true,
          chargeReported: false,
          otherItemOpen: false,
          doubtClosedByActor: false,
        },
        now: authorization(1).authorizedAt,
      }),
    requestKeptHoldCharge: (p) =>
      requestKeptHoldCharge(p, {
        actor: STAFF,
        authorizations: [authorization(1)],
        limit: PRICE_1.amount,
        amount: usd(1n),
        standing: null,
        now: authorization(1).authorizedAt,
      }),
    retryDeclinedRefund: (p) =>
      retryDeclinedRefund(p, {
        actor: STAFF,
        captures: [capture()],
        refunds: [refund(usd(1_000n))],
        refundId: refund(usd(1_000n)).id,
        standing: {
          declineProven: true,
          paidReported: false,
          otherItemOpen: false,
          conflictClosedByActor: false,
        },
        stillOwed: null,
        requestedAt: NOW,
      }),
    giveBackOutside: (p) =>
      giveBackOutside(p, {
        actor: STAFF,
        captures: [capture()],
        counted: [],
        refund: refund(usd(1_000n)),
        amount: usd(1_000n),
        stillOwed: usd(1_000n),
        outside: usd(0n),
      }),
    withdrawUnsentRefund: (p) =>
      withdrawUnsentRefund(p, {
        actor: STAFF,
        refunds: [refund(usd(1_000n))],
        refundId: refund(usd(1_000n)).id,
        standing: { requestOpen: false, sent: false, paidReported: false },
        withdrawnAt: NOW,
      }),
  };

  const CASES = Object.keys(RUNS)
    .flatMap((o) => PAYMENT_STATES.map((s) => [o, s] as const))
    // a captured payment has the first dispute's own arrow
    .filter(([o, s]) => !(o === 'openFurtherDispute' && s === 'CAPTURED'))
    // and the first charge of a held payment is the arrow `requestCapture`
    .filter(([o, s]) => !(o === 'requestKeptHoldCharge' && s === 'AUTHORIZED'));

  test.each(CASES)('%s in %s', (operation, state) => {
    const allowed: readonly string[] = PLANNED_CHILD_STATES[operation as keyof typeof RUNS];
    const result = outcome(() => RUNS[operation as keyof typeof RUNS](payment(state)));
    if (allowed.includes(state)) {
      expect('value' in result, JSON.stringify(result)).toBe(true);
      if ('value' in result) {
        const value = result.value as {
          readonly change?: unknown;
          readonly transitions?: unknown;
        };
        expect(value.change).toMatchObject({ from: state, state });
        expect(value.transitions).toEqual([]);
      }
    } else {
      expect(result).toEqual({
        code:
          operation === 'openFurtherDispute'
            ? 'COMMERCE_INVALID_STATE_TRANSITION'
            : 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
      });
    }
  });

  test('a refund completion that does not finish the refunds moves nothing from PARTIALLY_REFUNDED', () => {
    const result = applied(
      completeRefund(payment('PARTIALLY_REFUNDED'), {
        askedUnder: OPERATION_ID,
        appliedAt: APPLIED_AT,
        captures: [capture()],
        refunds: [refund(usd(2_000n), 'COMPLETED', REFUND_2), refund(usd(3_000n))],
        refundId: refund(usd(3_000n)).id,
        fact: confirmed({ subject: 'REFUND', amount: usd(3_000n) }),
      }),
    );
    expect(result.change).toMatchObject({
      from: 'PARTIALLY_REFUNDED',
      state: 'PARTIALLY_REFUNDED',
    });
    expect(result.transitions).toEqual([]);
    expect(result.completion.refundId).toBe(refund(usd(3_000n)).id);
  });

  test('a job is never the actor of a person-only operation, in any state', () => {
    for (const state of PAYMENT_STATES) {
      expect(
        outcome(() =>
          requestCapture(payment(state), {
            actor: JOB,
            authorizations: [authorization(1)],
            currentApprovedPrice: PRICE_1,
            amount: PRICE_1.amount,
          }),
        ),
      ).toEqual({ code: 'COMMERCE_ACTOR_NOT_PERMITTED' });
    }
  });
});

describe('G-COM-005-9 (C, D): a payout is started again', () => {
  const input = { actor: STAFF, facts: favourable(), rule: RULE, now: NOW };

  test('it stays RELEASE_PENDING, moves its version and records no transition', () => {
    const result = startPayoutAgain(payout('RELEASE_PENDING'), input);
    expect(result.transitions).toEqual([]);
    expect(result.change).toMatchObject({ from: 'RELEASE_PENDING', state: 'RELEASE_PENDING' });
  });

  test('refused when the provider gave it a reference: it made a payout', () => {
    expect(() =>
      startPayoutAgain(payout('RELEASE_PENDING', { providerPayoutReference: 'po_1' }), input),
    ).toThrow(expect.objectContaining({ details: { precondition: 'EARLIER_REQUEST_UNDECIDED' } }));
  });
});

describe('G-COM-004-1 step 3: the hold of an ended job is freed in full (ADR-0023)', () => {
  const standing = { chargeRuledOut: true, earlierRequestUndecided: false };
  const holds = [
    authorization(1),
    { ...authorization(1), sequenceNumber: 2, amount: PRICE_2.amount },
  ];
  const fact = (overrides: Record<string, unknown> = {}) =>
    confirmed({
      subject: 'AUTHORIZATION_RELEASE',
      amount: PRICE_2.amount,
      providerReference: authorization(1).providerReference,
      ...overrides,
    });
  const details = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      if (isAppError(error)) return error.details;
      throw error;
    }
    return undefined;
  };

  test('the whole hold is asked for, raises included', () => {
    const { hold } = requestAuthorizationRelease(payment('AUTHORIZED'), {
      authorizations: holds,
      standing,
    });
    expect(hold.amount).toEqual(PRICE_2.amount);
    expect(hold.sequenceNumber).toBe(2);
  });

  test('refused while a charge may exist, while a hold or raise is undecided, and with no hold', () => {
    const run = (input: Partial<Parameters<typeof requestAuthorizationRelease>[1]>) =>
      details(() =>
        requestAuthorizationRelease(payment('CAPTURE_PENDING'), {
          authorizations: holds,
          standing,
          ...input,
        }),
      );
    expect(run({})).toBeUndefined();
    expect(run({ standing: { ...standing, chargeRuledOut: false } })).toEqual({
      precondition: 'EARLIER_REQUEST_UNDECIDED',
    });
    expect(run({ standing: { ...standing, earlierRequestUndecided: true } })).toEqual({
      precondition: 'EARLIER_REQUEST_UNDECIDED',
    });
    expect(run({ authorizations: [] })).toEqual({ precondition: 'NO_AUTHORIZATION' });
  });

  test('confirmed only by news of the same hold, in full, and once', () => {
    const run = (f: unknown, state: PaymentState = 'VOID_PENDING') =>
      confirmAuthorizationRelease(payment(state), {
        askedUnder: OPERATION_ID,
        authorizations: holds,
        fact: f,
      });
    expect(applied(run(fact())).change).toMatchObject({ from: 'VOID_PENDING', state: 'VOIDED' });
    expect(run(fact(), 'VOIDED')).toEqual({ outcome: 'ALREADY_APPLIED' });
    expect(details(() => run(fact({ providerReference: 'pi_TEST_other' })))).toMatchObject({
      precondition: 'PROVIDER_REFERENCE_MISMATCH',
      reconciliation_required: true,
    });
    expect(
      details(() => run(fact({ amount: usd(1n), askedAmount: PRICE_2.amount }))),
    ).toMatchObject({ rule: 'PROVIDER_AMOUNT_MISMATCH', reconciliation_required: true });
    expect(
      outcome(() =>
        run(declined({ subject: 'AUTHORIZATION_RELEASE', askedAmount: PRICE_2.amount })),
      ),
    ).toEqual({ code: 'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED' });
  });

  test('a released payment ends there and keeps the work order: no charge, raise or new payment', () => {
    expect(PAYMENT_MACHINE.terminal).toContain('VOIDED');
    expect(PAYMENT_STATES_ALLOWING_ANOTHER).toEqual(['AUTH_FAILED']);
  });
});
