import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { Dispute, DisputeCheck, DisputeReport, Payment } from '../aggregates/model.js';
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
import { disputeCheckFinding } from './dispute-result.js';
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
  disputeReports: [],
  disputeCheck: null,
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
      { paymentRecords: records({ disputeReports: undefined as never }) },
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

/** The ended-dispute amendment of 2026-12-24, for test money (G-COM-005-2). */
describe('a dispute that ended: only one the homeowner lost, with nothing against it, refuses nothing', () => {
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  const won: Dispute = { ...dispute('RESOLVED'), outcome: 'WON' };
  const report = (
    stage: DisputeReport['stage'],
    minutes: number,
    overrides: Partial<DisputeReport> = {},
  ): DisputeReport => ({
    id: 'a report',
    stage,
    providerReference: won.providerReference,
    occurredAt: at(minutes),
    recorded: true,
    confirmed: true,
    itemOpen: false,
    amount: null,
    receivedAt: at(minutes),
    ...overrides,
  });
  const HELD = [report('OPENED', 0), report('CLOSED_WON', 10)];
  const facts = (
    overrides: Partial<NonNullable<PayoutEligibilityFacts['paymentRecords']>> = {},
  ): PayoutEligibilityFacts =>
    with_({
      paymentRecords: records({
        payment: payment('DISPUTED'),
        disputes: [won],
        disputeReports: HELD,
        ...overrides,
      }),
    });
  const BOTH = ['PAYMENT_NOT_CAPTURED', 'DISPUTE_RECORDED'];

  test('eligible: neither reason is given, also when a later report was kept with the dispute', () => {
    expect(evaluate(facts())).toMatchObject({ eligible: true, reasons: [] });
    expect(evaluate(facts({ disputeReported: true })).reasons).toEqual([]);
  });

  test.each([
    ['money returned after the closing', report('FUNDS_REINSTATED', 20)],
    ['the same closing again', report('CLOSED_WON', 20)],
    ['an update just before the closing', report('UPDATED', 9)],
    ['money taken before the closing', report('FUNDS_WITHDRAWN', 1)],
  ])('%s agrees with the result', (_name, extra) => {
    expect(evaluate(facts({ disputeReports: [...HELD, extra] })).reasons).toEqual([]);
  });

  test.each<readonly [string, Partial<NonNullable<PayoutEligibilityFacts['paymentRecords']>>]>([
    ['still open', { disputes: [dispute()] }],
    ['still open, whatever outcome it names', { disputes: [{ ...won, status: 'OPENED' }] }],
    ['the homeowner won', { disputes: [{ ...won, outcome: 'LOST' }] }],
    ['closed another way', { disputes: [{ ...won, outcome: 'OTHER' }] }],
    ['resolved with no outcome', { disputes: [{ ...won, outcome: null }] }],
    [
      'a second recorded dispute, with no report of its own',
      { disputes: [won, { ...won, id: OTHER_PAYMENT_ID, providerReference: 'dp_TEST_2' }] },
    ],
    ['no report at all', { disputeReports: [] }],
    ['no closing report', { disputeReports: [report('OPENED', 0)] }],
    [
      'one report refused',
      { disputeReports: [...HELD, report('UPDATED', 1, { recorded: false })] },
    ],
    ['an item still open', { disputeReports: [...HELD, report('UPDATED', 1, { itemOpen: true })] }],
    [
      'a report of another dispute',
      { disputeReports: [...HELD, report('UPDATED', 1, { providerReference: 'dp_TEST_2' })] },
    ],
    ['another closing', { disputeReports: [...HELD, report('CLOSED_LOST', 5)] }],
    ['closed another way as well', { disputeReports: [...HELD, report('CLOSED_OTHER', 5)] }],
    ['opened at the time of the closing', { disputeReports: [...HELD, report('OPENED', 10)] }],
    [
      'updated after the first closing',
      {
        disputeReports: [...HELD, report('UPDATED', 15), report('CLOSED_WON', 20)],
      },
    ],
    ['money taken after the closing', { disputeReports: [...HELD, report('FUNDS_WITHDRAWN', 11)] }],
    ['a report whose stage was not kept', { disputeReports: [...HELD, report(null, 1)] }],
  ])('%s: refused, with both reasons', (_name, overrides) => {
    expect(evaluate(facts(overrides)).reasons).toEqual(BOTH);
  });

  /** G-COM-005-5: each dispute is judged by its own reports; all of them must have ended `WON`. */
  describe('two disputes of one payment', () => {
    const SECOND = 'dp_TEST_2';
    const alsoWon: Dispute = { ...won, id: OTHER_PAYMENT_ID, providerReference: SECOND };
    const second = (stage: DisputeReport['stage'], minutes: number) =>
      report(stage, minutes, { providerReference: SECOND });
    const two = (second_: Dispute, ...reports: DisputeReport[]) =>
      facts({ disputes: [won, second_], disputeReports: [...HELD, ...reports] });

    test('both won: refuses nothing, also when the second was opened after the first was won', () => {
      const reports = [second('OPENED', 15), second('CLOSED_WON', 30)];
      expect(evaluate(two(alsoWon, ...reports)).reasons).toEqual([]);
    });

    test.each<readonly [string, Dispute, readonly DisputeReport[]]>([
      [
        'the second is open',
        { ...alsoWon, status: 'OPENED', outcome: null },
        [second('OPENED', 5)],
      ],
      ['the second is lost', { ...alsoWon, outcome: 'LOST' }, [second('CLOSED_LOST', 5)]],
      ['the second has no closing report of its own', alsoWon, [second('OPENED', 5)]],
      [
        "the second is shown open after its own win, though before the first one's",
        alsoWon,
        [second('CLOSED_WON', 5), second('UPDATED', 7)],
      ],
    ])('%s: refused', (_name, dispute_, reports) => {
      expect(evaluate(two(dispute_, ...reports)).reasons).toEqual(BOTH);
    });
  });

  /** G-COM-005-5, G-COM-005-8: what a staff check of the provider's own list changes. */
  describe('after a staff check', () => {
    /** A changed outcome, an update at the second of the win, a report never recorded. */
    const DOUBT = [
      ...HELD,
      report('CLOSED_LOST', 5),
      report('UPDATED', 10),
      report('UPDATED', 1, { recorded: false, providerReference: null }),
    ];
    const checkOf = (seen: readonly DisputeReport[]) =>
      ({
        finding: 'ALL_WON',
        startedAt: at(100),
        knownReports: seen.length,
        returned: null,
        most: null,
      }) as const;
    const check = checkOf(DOUBT);
    const heldCheck = checkOf(HELD);

    test('all won: what came before it no longer refuses, whatever outcome was recorded', () => {
      expect(evaluate(facts({ disputeReports: DOUBT })).reasons).toEqual(BOTH);
      expect(evaluate(facts({ disputeReports: DOUBT, disputeCheck: check })).reasons).toEqual([]);
      const lost: Dispute = { ...won, outcome: 'LOST' };
      expect(
        evaluate(facts({ disputes: [lost], disputeReports: DOUBT, disputeCheck: check })).reasons,
      ).toEqual([]);
    });

    test.each(['OPEN', 'LOST', 'OTHER', 'UNKNOWN_DISPUTE', 'MISSING_DISPUTE', 'NOT_READ'] as const)(
      '%s: refused, also when the reports alone would allow it',
      (finding) => {
        expect(evaluate(facts()).reasons).toEqual([]);
        expect(evaluate(facts({ disputeCheck: { ...heldCheck, finding } })).reasons).toEqual(BOTH);
      },
    );

    test.each([
      ['the money returned', report('FUNDS_REINSTATED', 120)],
      ['the win again', report('CLOSED_WON', 120)],
    ])('a later report that agrees (%s) refuses nothing', (_name, later) => {
      const reports = [...DOUBT, later];
      expect(evaluate(facts({ disputeReports: reports, disputeCheck: check })).reasons).toEqual([]);
    });

    test.each<readonly [string, DisputeReport]>([
      ['open again', report('UPDATED', 120)],
      // dated by the provider long before the win: it was received after the check
      ['an old update that came late', report('UPDATED', 1, { receivedAt: at(120) })],
      ['received at the moment the check started', report('UPDATED', 1, { receivedAt: at(100) })],
      ['lost', report('CLOSED_LOST', 120)],
      ['closed another way', report('CLOSED_OTHER', 120)],
      ['a stage that was not kept', report(null, 120)],
      [
        'a win of a dispute the check did not know',
        report('CLOSED_WON', 120, { providerReference: 'dp_TEST_2' }),
      ],
      ['a win that names no dispute', report('CLOSED_WON', 120, { providerReference: null })],
      ['a win that was not recorded', report('CLOSED_WON', 120, { recorded: false })],
    ])('a later report (%s) refuses it again', (_name, later) => {
      const reports = [...DOUBT, later];
      expect(evaluate(facts({ disputeReports: reports, disputeCheck: check })).reasons).toEqual(
        BOTH,
      );
    });

    test('a report received before the check that it did not see refuses it, whatever the report says', () => {
      for (const missed of [
        report('CLOSED_WON', 20),
        report('OPENED', 20, { providerReference: 'dp_TEST_2' }),
      ]) {
        const reports = [...DOUBT, missed];
        expect(evaluate(facts({ disputeReports: reports, disputeCheck: check })).reasons).toEqual(
          BOTH,
        );
      }
    });

    test('an item still open refuses it, also one about a report from before the check', () => {
      const reports = [...HELD, report('UPDATED', 1, { itemOpen: true })];
      expect(
        evaluate(facts({ disputeReports: reports, disputeCheck: checkOf(reports) })).reasons,
      ).toEqual(BOTH);
    });

    test('G-COM-005-34: a captured payment is refused unless the check says that nothing was given back', () => {
      const reports = [report('OPENED', 0, { recorded: false })];
      const none = { ...checkOf(reports), finding: 'MISSING_DISPUTE' as const };
      const of = (disputeCheck: DisputeCheck | null, disputeReports = reports) =>
        evaluate(
          facts({ payment: payment('CAPTURED'), disputes: [], disputeReports, disputeCheck }),
        ).reasons;
      const ONLY = ['DISPUTE_RECORDED'];
      expect(of(null)).toEqual([]);
      expect(of({ ...none, returned: usd(0n) })).toEqual([]);
      expect(of(none)).toEqual(ONLY);
      expect(of({ ...none, finding: 'LOST', returned: usd(1n) })).toEqual(ONLY);
      for (const finding of ['OPEN', 'UNKNOWN_DISPUTE', 'NOT_READ', 'LOST'] as const) {
        expect(of({ ...none, finding })).toEqual(ONLY);
      }
      // a report after it
      expect(of({ ...none, returned: usd(0n) }, [...reports, report('OPENED', 120)])).toEqual(ONLY);
    });

    test('a payment with no recorded dispute, or in another state, is not helped by it', () => {
      expect(evaluate(facts({ disputes: [], disputeCheck: heldCheck })).reasons).toContain(
        'PAYMENT_NOT_CAPTURED',
      );
      expect(
        evaluate(facts({ payment: payment('REFUNDED'), disputeCheck: heldCheck })).reasons,
      ).toEqual(BOTH);
    });
  });

  describe('disputeCheckFinding: what the provider list proves', () => {
    const known = new Set(['dp_1', 'dp_2']);
    const of = (...standings: ('OPEN' | 'WON' | 'LOST' | 'OTHER')[]) =>
      standings.map((standing, i) => ({ providerReference: `dp_${String(i + 1)}`, standing }));
    test.each([
      ['every known dispute, all won', of('WON', 'WON'), 'ALL_WON'],
      ['a list not read to its end', null, 'NOT_READ'],
      [
        'one the provider shows and Fixora does not know',
        of('WON', 'WON', 'WON'),
        'UNKNOWN_DISPUTE',
      ],
      ['one Fixora knows and the provider does not show', of('WON'), 'MISSING_DISPUTE'],
      ['no dispute at all', of(), 'MISSING_DISPUTE'],
      ['one open', of('WON', 'OPEN'), 'OPEN'],
      ['one lost', of('LOST', 'WON'), 'LOST'],
      ['one closed another way', of('WON', 'OTHER'), 'OTHER'],
      ['one lost and one open', of('LOST', 'OPEN'), 'OPEN'],
    ] as const)('%s', (_name, listed, finding) => {
      expect(disputeCheckFinding(listed, known)).toBe(finding);
    });
    test('an empty list proves nothing, also when Fixora knows of none', () => {
      expect(disputeCheckFinding([], new Set())).toBe('MISSING_DISPUTE');
    });
  });

  test('any other payment state is not captured, whatever its dispute says', () => {
    const others: readonly Payment['state'][] = ['AUTHORIZED', 'PARTIALLY_REFUNDED', 'REFUNDED'];
    for (const state of others) {
      expect(evaluate(facts({ payment: payment(state) })).reasons, state).toEqual(BOTH);
    }
  });

  test('every other input still refuses', () => {
    expect(evaluate(facts({ refunds: [refund(usd(1n))] })).reasons).toEqual(['REFUND_RECORDED']);
    expect(evaluate({ ...facts(), claimOpen: true }).reasons).toEqual(['CLAIM_OPEN']);
    expect(evaluate({ ...facts(), riskHold: true }).reasons).toEqual(['RISK_HOLD_ACTIVE']);
    expect(evaluate({ ...facts(), payeeActive: false }).reasons).toEqual(['PAYEE_NOT_ACTIVE']);
    expect(evaluate({ ...facts(), workCompletion: 'NOT_COMPLETED' }).reasons).toEqual([
      'WORK_NOT_COMPLETED',
    ]);
  });
});
