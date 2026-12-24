import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  JOB,
  NOW,
  OTHER_PAYMENT_ID,
  RULE,
  STAFF,
  T0,
  dispute,
  favourable,
  payment,
  payout,
  refund,
  usd,
} from './fixtures.test-support.js';
import {
  ELIGIBILITY_REASONS,
  type EligibilityReason,
  type PayoutEligibilityFacts,
  evaluatePayoutEligibility,
  markPayoutEligible,
  requestPayoutRelease,
  usableReleaseRule,
} from './payout-operations.js';

/**
 * Invariant 5 and AC-4 (FIX-COM-003 decisions D-11 and D-12): a payout with any eligibility input
 * missing or adverse is not eligible; with no release rule nothing is eligible (OD-W6-07).
 */

const evaluate = (facts: PayoutEligibilityFacts, rule: unknown = RULE, now: Date = NOW) =>
  evaluatePayoutEligibility(payout('NOT_ELIGIBLE'), facts, rule, now);

const with_ = (overrides: Partial<PayoutEligibilityFacts>): PayoutEligibilityFacts => ({
  ...favourable(),
  ...overrides,
});

const records = (overrides: Partial<NonNullable<PayoutEligibilityFacts['paymentRecords']>>) => ({
  payment: payment('CAPTURED'),
  refunds: [],
  disputes: [],
  disputeReported: false,
  ...overrides,
});

/** Each input set to each unknown or adverse value, with the one reason it must give. */
const SINGLE_FAILURES: readonly (readonly [string, PayoutEligibilityFacts, EligibilityReason])[] = [
  ['payment records unknown', with_({ paymentRecords: null }), 'PAYMENT_RECORDS_UNKNOWN'],
  ...(
    [
      'CREATED',
      'AUTHORIZED',
      'CAPTURE_PENDING',
      'PARTIALLY_REFUNDED',
      'REFUNDED',
      'DISPUTED',
      'AUTH_FAILED',
    ] as const
  ).map(
    (state) =>
      [
        `payment ${state}`,
        with_({ paymentRecords: records({ payment: payment(state) }) }),
        'PAYMENT_NOT_CAPTURED',
      ] as const,
  ),
  [
    'a refund requested',
    with_({ paymentRecords: records({ refunds: [refund(usd(1n))] }) }),
    'REFUND_RECORDED',
  ],
  [
    'a refund completed',
    with_({ paymentRecords: records({ refunds: [refund(usd(1n), 'COMPLETED')] }) }),
    'REFUND_RECORDED',
  ],
  [
    'a dispute open',
    with_({ paymentRecords: records({ disputes: [dispute()] }) }),
    'DISPUTE_RECORDED',
  ],
  [
    'a dispute resolved',
    with_({ paymentRecords: records({ disputes: [dispute('RESOLVED')] }) }),
    'DISPUTE_RECORDED',
  ],
  [
    'G-COM-005-2: a dispute reported and not recorded',
    with_({ paymentRecords: records({ disputeReported: true }) }),
    'DISPUTE_RECORDED',
  ],
  ['completion unknown', with_({ workCompletion: null }), 'WORK_COMPLETION_UNKNOWN'],
  ['not completed', with_({ workCompletion: 'NOT_COMPLETED' }), 'WORK_NOT_COMPLETED'],
  ['sign-off unknown', with_({ customerSignoff: null }), 'SIGNOFF_UNKNOWN'],
  ['not signed off', with_({ customerSignoff: 'NOT_SIGNED_OFF' }), 'SIGNOFF_MISSING'],
  ['claim status unknown', with_({ claimOpen: null }), 'CLAIM_STATUS_UNKNOWN'],
  ['a claim open', with_({ claimOpen: true }), 'CLAIM_OPEN'],
  ['risk hold unknown', with_({ riskHold: null }), 'RISK_HOLD_UNKNOWN'],
  ['a risk hold', with_({ riskHold: true }), 'RISK_HOLD_ACTIVE'],
  ['payee status unknown', with_({ payeeActive: null }), 'PAYEE_STATUS_UNKNOWN'],
  ['payee not active', with_({ payeeActive: false }), 'PAYEE_NOT_ACTIVE'],
];

describe('AC-4: any eligibility input missing or adverse is not eligible', () => {
  test('every input known and favourable under a configured rule is eligible', () => {
    expect(evaluate(favourable())).toEqual({
      eligible: true,
      reasons: [],
      rule: { policyName: RULE.policyName, policyVersion: RULE.policyVersion },
    });
  });

  test.each(SINGLE_FAILURES)(
    '%s: not eligible, with exactly its reason',
    (_name, facts, reason) => {
      const result = evaluate(facts);
      expect(result.eligible).toBe(false);
      expect(result.reasons).toEqual([reason]);
    },
  );

  test('every combination of favourable and adverse inputs is eligible only when all are favourable', () => {
    const adverse: readonly Partial<PayoutEligibilityFacts>[] = [
      { paymentRecords: null },
      { workCompletion: null },
      { customerSignoff: 'NOT_SIGNED_OFF' },
      { claimOpen: true },
      { riskHold: null },
      { payeeActive: false },
    ];
    for (let mask = 0; mask < 1 << adverse.length; mask += 1) {
      let facts = favourable();
      for (let bit = 0; bit < adverse.length; bit += 1) {
        if ((mask & (1 << bit)) !== 0) facts = { ...facts, ...adverse[bit] };
      }
      const result = evaluate(facts);
      expect(result.eligible, String(mask)).toBe(mask === 0);
      expect(result.reasons.length > 0, String(mask)).toBe(mask !== 0);
    }
  });

  test('no release rule, or a malformed one, is never eligible (OD-W6-07: no window or default assumed)', () => {
    const malformed: readonly unknown[] = [
      null,
      undefined,
      {},
      { ...RULE, policyVersion: 0 },
      { ...RULE, policyName: 'NoDots' },
      { ...RULE, requireCustomerSignoff: 'yes' },
      { ...RULE, reviewPeriodSeconds: -1 },
      { ...RULE, reviewPeriodSeconds: 1.5 },
      { ...RULE, reviewPeriodSeconds: undefined },
    ];
    for (const rule of malformed) {
      expect(usableReleaseRule(rule), JSON.stringify(rule)).toBeNull();
      const result = evaluatePayoutEligibility(payout('NOT_ELIGIBLE'), favourable(), rule, NOW);
      expect(result.eligible).toBe(false);
      expect(result.reasons).toEqual(['RELEASE_RULE_UNCONFIGURED']);
      expect(result.rule).toBeNull();
    }
  });

  test('the review period runs from completion: before it ends not eligible, at its end eligible', () => {
    const end = new Date(T0.getTime() + RULE.reviewPeriodSeconds * 1000);
    expect(evaluate(favourable(), RULE, new Date(end.getTime() - 1)).reasons).toEqual([
      'REVIEW_PERIOD_NOT_ELAPSED',
    ]);
    expect(evaluate(favourable(), RULE, end).eligible).toBe(true);
    expect(evaluate(favourable(), { ...RULE, reviewPeriodSeconds: 0 }, T0).eligible).toBe(true);
  });

  test('sign-off counts only where the rule requires it', () => {
    const noSignoff = { ...RULE, requireCustomerSignoff: false };
    expect(evaluate(with_({ customerSignoff: null }), noSignoff).eligible).toBe(true);
    expect(evaluate(with_({ customerSignoff: 'NOT_SIGNED_OFF' }), noSignoff).eligible).toBe(true);
  });

  test('the reasons are reported in the fixed order, all of them', () => {
    const result = evaluate(
      {
        paymentRecords: null,
        workCompletion: null,
        customerSignoff: null,
        claimOpen: null,
        riskHold: null,
        payeeActive: null,
      },
      null,
    );
    expect(result.reasons).toEqual([
      'RELEASE_RULE_UNCONFIGURED',
      'PAYMENT_RECORDS_UNKNOWN',
      'WORK_COMPLETION_UNKNOWN',
      'CLAIM_STATUS_UNKNOWN',
      'RISK_HOLD_UNKNOWN',
      'PAYEE_STATUS_UNKNOWN',
    ]);
    for (const reason of result.reasons) expect(ELIGIBILITY_REASONS).toContain(reason);
  });

  test('malformed facts are the caller error, never eligible', () => {
    const cases: readonly Partial<PayoutEligibilityFacts>[] = [
      { claimOpen: 'no' as never },
      { workCompletion: { completedAt: 'yesterday' } as never },
      { customerSignoff: {} as never },
      { paymentRecords: records({ disputeReported: undefined as never }) },
      { paymentRecords: records({ payment: payment('CAPTURED', { id: OTHER_PAYMENT_ID }) }) },
    ];
    for (const overrides of cases) {
      expect(() => evaluate(with_(overrides)), JSON.stringify(Object.keys(overrides))).toThrow(
        TypeError,
      );
    }
  });
});

describe('D-11, D-12: the payout moves on eligibility', () => {
  test('markPayoutEligible refuses with the reasons and writes nothing', () => {
    try {
      markPayoutEligible(payout('NOT_ELIGIBLE'), {
        facts: with_({ claimOpen: true }),
        rule: RULE,
        now: NOW,
      });
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      expect(isAppError(error) && error.details).toEqual({ reasons: ['CLAIM_OPEN'] });
    }
    expect(() =>
      markPayoutEligible(payout('NOT_ELIGIBLE'), { facts: favourable(), rule: null, now: NOW }),
    ).toThrow('not eligible');
  });

  test('release re-evaluates with fresh facts: a claim that arrived while held keeps the payout in HOLD', () => {
    expect(() =>
      requestPayoutRelease(payout('HOLD'), {
        actor: STAFF,
        facts: with_({ claimOpen: true }),
        rule: RULE,
        now: NOW,
      }),
    ).toThrow('not eligible');
    expect(
      requestPayoutRelease(payout('HOLD'), {
        actor: STAFF,
        facts: favourable(),
        rule: RULE,
        now: NOW,
      }).change.state,
    ).toBe('RELEASE_PENDING');
  });

  test('a job never releases (nothing releases automatically, OD-W6-07)', () => {
    expect(() =>
      requestPayoutRelease(payout('HOLD'), {
        actor: JOB,
        facts: favourable(),
        rule: RULE,
        now: NOW,
      }),
    ).toThrow('This actor may not perform the operation.');
  });
});
