import type { KeptHoldOptionsResponse, StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { PERSON_ID, item, payment, refund, usd } from '../../lib/payments/fixtures';
import {
  type KeptHoldDecision,
  decisionInWords,
  evidenceInWords,
  isHoldKept,
  recordInWords,
} from '../../lib/payments/kept-hold';
import type { PaymentDeps } from '../../lib/payments/payment-api';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { KeptHoldForms } from './kept-hold';
import type { PaymentContext } from './payment-forms';
import { PaymentBody } from './payment-workbench';
import { reportedWords } from './read-actions';

/**
 * The decision about a kept hold on the payment's page (FIX-COM-005). What is sent is proved in the browser
 * suite (`e2e/specs/kept-hold.spec.ts`).
 */
const noop = (): void => undefined;
const CHARGE = {
  id: 'capture',
  amount: usd(30000),
  captured_at: '2026-12-20T11:00:00.000Z',
};
const RECORD = { kind: 'MATERIAL', id: 'part', recorded_at: '2026-12-20T10:00:00.000Z' } as const;
const PART = { ...RECORD, label: 'P trap' };
const DECISION: KeptHoldDecision = {
  id: 'decision',
  outcome: 'CHARGE',
  status: 'PROPOSED',
  charge: {
    amount: usd(4500),
    held: usd(30000),
    limit: usd(25000),
    charged_for: 'WORK_AND_MATERIALS',
    evidence: { kind: 'MATERIAL', id: 'part' },
  },
  proposed_by_user_id: 'somebody-else',
  proposed_at: '2026-12-21T10:00:00.000Z',
  decided_by_user_id: null,
  decided_at: null,
  ended_at: null,
};
const KEPT = payment({ reconciliation_items: [item({ kind: 'HOLD_NOT_RELEASED' })] });
const options = (overrides: Partial<KeptHoldOptionsResponse> = {}): KeptHoldOptionsResponse => ({
  payment_id: KEPT.id,
  payment_version: 3,
  held: usd(30000),
  limit: usd(25000),
  release_refusal: null,
  charge_refusal: null,
  records: [PART],
  proposal: null,
  ...overrides,
});
const proposal = (confirm_refusal: string | null, mine = confirm_refusal !== null) => ({
  decision: DECISION,
  reason: 'The old trap was removed',
  proposed_by_you: mine,
  confirm_refusal,
});

function show(node: (context: PaymentContext) => React.ReactNode, permissions: readonly string[]) {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const context: PaymentContext = {
    deps: { drafts: services.drafts } as unknown as PaymentDeps,
    onDone: noop,
    onRefetch: noop,
    onBlock: noop,
    onNotice: noop,
  };
  return render(
    services,
    <ShellContext.Provider value={{ userId: PERSON_ID, staleLists: undefined, permissions }}>
      {node(context)}
    </ShellContext.Provider>,
  );
}
const forms = (answer: KeptHoldOptionsResponse, of: StaffPaymentResponse = KEPT): string =>
  show((context) => <KeptHoldForms context={context} payment={of} options={answer} />, []);
const page = (of: StaffPaymentResponse, permissions = ['payment.capture']): string =>
  show((context) => <PaymentBody payment={of} context={context} notice={null} />, permissions);
const actions = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('the decision about a kept hold', () => {
  it('is asked for while its item is open, and only of a person who may charge', () => {
    expect(isHoldKept(KEPT)).toBe(true);
    expect(page(KEPT)).toContain('data-testid="kept-hold"');
    const reader = page(KEPT, []);
    expect(reader).not.toContain('data-testid="kept-hold"');
    expect(reader).toContain('not-your-action');
    const closed = payment({
      reconciliation_items: [item({ kind: 'HOLD_NOT_RELEASED', status: 'RESOLVED' })],
    });
    expect(isHoldKept(closed)).toBe(false);
    expect(page(closed)).not.toContain('data-testid="kept-hold"');
    expect(isHoldKept(payment({ reconciliation_items: [item()] }))).toBe(false);
  });

  it('both ways are offered; the limit is the server’s, and no amount is suggested', () => {
    const markup = forms(options());
    expect(actions(markup)).toEqual(['kept-hold-free', 'kept-hold-propose']);
    expect(markup).toContain('At most $250.00.');
    expect(markup).toContain('P trap');
    expect(/id="kept-hold-propose-amount"[^>]*value="([^"]*)"/.exec(markup)?.[1]).toBe('');
  });

  it('a way that is refused is not offered, and the page says why', () => {
    const noCharge = forms(options({ charge_refusal: 'PROBLEM_REPORT_OPEN', limit: null }));
    expect(actions(noCharge)).toEqual(['kept-hold-free']);
    expect(noCharge).toContain('A problem report or dispute about this job is open');
    const neither = forms(
      options({ release_refusal: 'WORK_COMPLETED', charge_refusal: 'A_NEW_REASON' }),
    );
    expect(actions(neither)).toEqual([]);
    expect(neither).toContain('The work was completed');
    expect(neither).toContain('A_NEW_REASON');
    expect(forms(options({ records: [] }))).toContain('nothing can be charged for it');
  });

  it('the second person sees amount, limit, record and reason before confirming', () => {
    const markup = forms(options({ proposal: proposal(null) }));
    expect(actions(markup)).toEqual(['kept-hold-confirm', 'kept-hold-withdraw']);
    for (const said of [
      '$45.00',
      '$300.00',
      '$250.00',
      'work done and materials used',
      'Material: P trap',
      'The old trap was removed',
      'staff member',
    ]) {
      expect(markup).toContain(said);
    }
  });

  it('D-9: the person who proposed it sees the same button; any other refusal is said in its place', () => {
    const mine = forms(options({ proposal: proposal('SECOND_PERSON_NEEDED') }));
    expect(actions(mine)).toEqual(['kept-hold-confirm', 'kept-hold-withdraw']);
    expect(mine).toContain('Whoever proposed this charge cannot confirm it');
    const another = forms(options({ proposal: proposal(null) }));
    expect(another).not.toContain('cannot confirm it');
    const completed = forms(options({ proposal: proposal('WORK_COMPLETED') }));
    expect(actions(completed)).toEqual(['kept-hold-withdraw']);
    expect(completed).toContain('The work was completed');
  });

  it('outside Production one person may do both: the proposer has the button, and no sentence says otherwise', () => {
    const markup = forms(options({ proposal: proposal(null, true) }));
    expect(actions(markup)).toEqual(['kept-hold-confirm', 'kept-hold-withdraw']);
    expect(markup).toContain('you,');
    expect(markup).not.toContain('needs-another-person');
    expect(markup).not.toContain('cannot confirm it');
  });

  it('a hold that has ended is decided without a word about freeing it', () => {
    const markup = forms(
      options({ charge_refusal: 'HOLD_NOT_KEPT' }),
      payment({ ...KEPT, state: 'AUTH_FAILED' }),
    );
    expect(markup).toContain('Decide that nothing is charged');
  });
});

describe('the words of a decision', () => {
  const at = (): string => 'then';
  it('every outcome and status has its own, and none says that money was taken', () => {
    const said = (['PROPOSED', 'DECIDED', 'WITHDRAWN', 'OVERTAKEN', 'NOT_CHARGED'] as const).map(
      (status) => decisionInWords({ ...DECISION, status }),
    );
    expect(new Set(said).size).toBe(5);
    expect(said.join(' ')).not.toMatch(/was charged/);
    expect(decisionInWords({ ...DECISION, outcome: 'RELEASE', charge: null })).toContain(
      'without a charge',
    );
  });

  it('a record that is gone is said to be gone', () => {
    expect(evidenceInWords([PART], { kind: 'PHOTO', id: 'part' }, at)).toContain('cannot be shown');
    expect(evidenceInWords([PART], { kind: 'MATERIAL', id: 'part' }, at)).toBe(
      'Material: P trap, then',
    );
    expect(recordInWords({ ...RECORD, kind: 'PHOTO', label: 'BEFORE' }, at)).toBe(
      'Photo before the work, then',
    );
    expect(recordInWords({ ...RECORD, kind: 'PHOTO', label: 'NEW' }, at)).toBe('Photo, then');
    expect(recordInWords({ ...RECORD, kind: 'VISIT', label: null }, at)).toContain('arrived');
  });
});

describe('a charge that only a report tells of', () => {
  const OPERATION = '0c1d2e3f-4a5b-4c6d-8e7f-000000800301';
  const reported = (
    reader: string,
    overrides: Partial<StaffPaymentResponse> = {},
    shown: Partial<NonNullable<StaffPaymentResponse['reported_charge']>> = {},
  ) =>
    payment({
      state: 'AUTH_FAILED',
      reported_charge: {
        operation_id: OPERATION,
        read_by_user_id: reader,
        shown: 'GONE',
        charged_amount: null,
        ...shown,
      },
      intents: [
        {
          operation_id: OPERATION,
          command: 'AuthorizePayment',
          amount: usd(30000),
          asked_by_user_id: PERSON_ID,
          asked_at: '2026-12-20T11:00:00.000Z',
          resolution: 'APPLIED',
          resolved_at: '2026-12-20T11:00:01.000Z',
          reconciliation_item_id: null,
          not_taken: null,
          not_taken_at: null,
          refund_shown: null,
          refund_id: null,
          provider_answer: { status: 'CONFIRMED', amount: usd(30000), needs_confirmation: false },
          provider_read: { id: 'read', found: 'DECLINED', read_at: '2026-12-22T11:00:00.000Z' },
        },
      ],
      ...overrides,
    });

  it('D-9: whoever asked the provider sees the same page as everybody else, and who may confirm is said', () => {
    const mine = page(reported(PERSON_ID), ['payment.reconcile']);
    expect(actions(mine)).toEqual([`reported-confirm-${OPERATION}`, `reported-check-${OPERATION}`]);
    expect(mine).toContain('Whoever asked the provider cannot confirm it');
    expect(mine).toBe(page(reported('somebody-else'), ['payment.reconcile']));
  });

  it('disputed after the read had shown no charge: nothing to confirm, and the provider can be asked again', () => {
    const disputed = reported(
      PERSON_ID,
      { state: 'AUTHORIZED', reconciliation_items: KEPT.reconciliation_items },
      { read_by_user_id: null, shown: null },
    );
    const html = page(disputed, ['payment.reconcile']);
    expect(actions(html)).toContain(`reported-check-${OPERATION}`);
    expect(actions(html)).not.toContain(`reported-confirm-${OPERATION}`);
    expect(html).not.toContain('beyond-reading');
  });

  it('of a hold whose answers did not fit together: the words speak of no reported charge (G-COM-005-29)', () => {
    const html = page(
      reported('somebody-else', {
        state: 'AUTHORIZATION_PENDING',
        reconciliation_items: [item({ kind: 'PROVIDER_ANSWER_CONFLICT' })],
      }),
      ['payment.reconcile'],
    );
    expect(html).toContain('Confirm that the hold is gone: asked for as $300.00');
    expect(html).not.toContain('a charge of it had been reported');
  });

  it('of a kept hold: the words fit what the provider showed, and never say that the payment ended', () => {
    const kept = { state: 'AUTHORIZED', reconciliation_items: KEPT.reconciliation_items } as const;
    const charged = page(
      reported('somebody-else', kept, { shown: 'CHARGED', charged_amount: usd(700) }),
      ['payment.reconcile'],
    );
    expect(charged).toContain('Confirm that the hold was charged: $7.00');
    expect(charged).toContain('although nobody at Fixora charged it');
    const held = page(reported('somebody-else', kept, { shown: 'HELD' }), ['payment.reconcile']);
    expect(held).toContain('is still on the card and was not charged');
    for (const html of [charged, held]) {
      expect(html).not.toContain('The payment stays ended');
      expect(html).not.toContain('enter a card again');
    }
  });

  it('of a job that goes on: a charge that was asked for stays owed, and a hold that is gone ends the payment', () => {
    const says = (state: 'AUTHORIZED' | 'CAPTURE_PENDING', shown: 'HELD' | 'GONE') => {
      const of = reported('somebody-else', { state }, { shown });
      const [request] = of.intents;
      if (request === undefined) throw new Error('no request');
      const { effect, applied } = reportedWords(of, request, '$300.00');
      expect(effect).toContain(applied.replace('The report is set aside. ', ''));
      return applied;
    };
    const later = 'the card can be charged when the work is completed';
    const owed = 'The charge that was asked for is still owed';
    expect(says('AUTHORIZED', 'HELD')).toContain(later);
    expect(says('AUTHORIZED', 'HELD')).not.toContain(owed);
    expect(says('CAPTURE_PENDING', 'HELD')).toContain(owed);
    expect(says('CAPTURE_PENDING', 'HELD')).not.toContain(later);
    for (const state of ['AUTHORIZED', 'CAPTURE_PENDING'] as const) {
      expect(says(state, 'GONE')).toContain('so the payment ends without a charge');
      expect(says(state, 'GONE')).toContain('enter a card again');
    }
  });

  it('G-COM-005-21: before the second person confirms, it says that a charge without a known fee pays the company nothing yet', () => {
    const of = reported('somebody-else', {}, { shown: 'CHARGED', charged_amount: usd(30000) });
    const [request] = of.intents;
    if (request === undefined) throw new Error('no request');
    const asked = { ...request, command: 'CapturePayment' as const };
    expect(reportedWords(of, asked, '$300.00').effect).toContain(
      'the charge is recorded without one: no payout to the company follows from it',
    );
  });

  it('of a charge that Fixora asked for: a contradiction, or another amount that is partly owed back', () => {
    const { intents } = reported('somebody-else');
    const shows = (minor: number) =>
      page(
        reported(
          'somebody-else',
          {
            state: 'CAPTURE_PENDING',
            intents: intents.map((intent) => ({
              ...intent,
              command: 'CapturePayment' as const,
              resolution: 'RECONCILIATION' as const,
            })),
          },
          { shown: 'CHARGED', charged_amount: usd(minor) },
        ),
        ['payment.reconcile'],
      );
    const html = shows(30000);
    expect(html).toContain('Confirm that the card was charged: $300.00');
    expect(html).toContain('does not fit what Fixora had asked for');
    expect(html).toContain('or it does not show a Fixora fee that fits a request');
    expect(html).not.toContain('nobody at Fixora charged it');
    expect(html).not.toContain('refund the customer');
    expect(html).not.toContain('No payout to the company follows');
    const more = shows(30700);
    expect(more).toContain(
      'showed that $307.00 was charged, although Fixora had asked for $300.00',
    );
    expect(more).not.toContain('nobody at Fixora charged it');
  });

  it('of a charge whose number had carried another request: never sent, and no payout follows (G-COM-005-29)', () => {
    const { intents } = reported('somebody-else');
    const mismatch = item({ kind: 'PROVIDER_CALL_MISMATCH' });
    const html = page(
      reported(
        'somebody-else',
        {
          state: 'CAPTURE_PENDING',
          reconciliation_items: [mismatch],
          intents: intents.map((intent) => ({
            ...intent,
            command: 'CapturePayment' as const,
            resolution: 'RECONCILIATION' as const,
            reconciliation_item_id: mismatch.id,
          })),
        },
        { shown: 'CHARGED', charged_amount: usd(30000) },
      ),
      ['payment.reconcile'],
    );
    expect(html).toContain('was never sent');
    expect(html).toContain('It was never sent: its number had already carried another request.');
    expect(html).not.toContain('The provider confirmed it');
    expect(html).toContain('No payout to the company follows');
  });

  it('what no read settles is not offered: the page sends staff to the commerce lead (G-COM-005-29)', () => {
    const { intents } = reported('somebody-else');
    const data = (operation_id: string | null) =>
      reported(
        'somebody-else',
        { state: 'AUTHORIZATION_PENDING', intents },
        { operation_id, read_by_user_id: null, shown: null },
      );
    const html = page(data(null), ['payment.reconcile']);
    expect(actions(html)).toEqual([]);
    expect(html).toContain('Tell the commerce lead.');
    expect(html).not.toContain('There is nothing to do on this payment now');
    expect(page(data(OPERATION), ['payment.reconcile'])).not.toContain('beyond-reading');
  });

  it('of an ended payment: the charge can be recorded, and what is owed back is said', () => {
    const html = page(
      reported('somebody-else', {}, { shown: 'CHARGED', charged_amount: usd(30000) }),
      ['payment.reconcile'],
    );
    expect(actions(html)).toContain(`reported-confirm-${OPERATION}`);
    expect(html).toContain('Confirm that the hold was charged: $300.00');
  });

  it('once it is recorded: what was authorized, what is still owed back, and that the pay waits', () => {
    const recorded = (
      reason: 'APPROVED_PRICE' | 'OTHER_PAYMENT',
      owed: number,
      state: StaffPaymentResponse['state'] = 'CAPTURED',
      more: { dispute_undecided?: boolean; other_payment_charged?: boolean } = {},
      held: Parameters<typeof page>[1] = [],
    ) =>
      page(
        payment({
          state,
          charge_difference: {
            reason,
            authorized: usd(30000),
            owed_back: { amount_minor: owed, currency: 'USD' },
            dispute_undecided: false,
            other_payment_charged: false,
            ...more,
          },
          capture: CHARGE,
          dispute_return: { undecided: more.dispute_undecided ?? false, amount: usd(0) },
          recorded_charge: true,
        }),
        held,
      );
    const above = recorded('APPROVED_PRICE', 700);
    expect(above).toContain('data-testid="authorized">$300.00');
    expect(above).toContain('data-testid="owed-back">$7.00');
    expect(above).toContain('pay for this job waits for a decision of the commerce lead');
    expect(recorded('APPROVED_PRICE', 0)).toContain('data-testid="owed-back">Nothing');
    expect(recorded('OTHER_PAYMENT', 30000)).toContain(
      'that one is not charged before all of this charge was given back',
    );
    expect(recorded('OTHER_PAYMENT', 0, 'REFUNDED')).toContain(
      'the other payment of this job can be charged',
    );
    // the other payment was charged before: its payout does not wait, and nothing says that it does
    const both = recorded('OTHER_PAYMENT', 30000, 'CAPTURED', { other_payment_charged: true });
    // it may have been disputed itself since, so nothing is said of the company's pay for it
    expect(both).toContain('its own page shows what happens with the company’s pay for it');
    expect(both).not.toContain('is paid');
    expect(both).not.toContain('is not charged before');
    expect(page(payment({}))).not.toContain('data-testid="pay-waits"');
    // disputed: a refund is offered only once the outcome is clear and something is still owed
    const offers = (owed: number, dispute_undecided: boolean) =>
      actions(
        recorded('OTHER_PAYMENT', owed, 'DISPUTED', { dispute_undecided }, ['payment.refund']),
      );
    expect(offers(30000, false)).toContain('payment-refund');
    expect(offers(30000, true)).not.toContain('payment-refund');
    expect(offers(0, false)).not.toContain('payment-refund');
    expect(recorded('OTHER_PAYMENT', 30000, 'DISPUTED', { dispute_undecided: true })).toContain(
      'No refund can be sent until it is',
    );
    expect(recorded('OTHER_PAYMENT', 0, 'DISPUTED')).toContain(
      'the other payment of this job can be charged',
    );
  });

  describe('the charge of an ended job, and a dispute of it (G-COM-005-16)', () => {
    type Overrides = Parameters<typeof payment>[0];
    const ended = (undecided: boolean, back: number, more: Overrides = {}) =>
      payment({
        state: 'CAPTURED',
        capture: CHARGE,
        unfinished_work_charge: {
          amount: usd(30000),
          charged_for: null,
          decided_at: '2026-12-20T11:00:00.000Z',
        },
        dispute_return: { undecided, amount: usd(back) },
        recorded_charge: true,
        ...more,
      });
    const offered = (of: StaffPaymentResponse) =>
      actions(page(of, ['payment.refund', 'payment.reconcile']));
    const REFUND = 'payment-refund';
    const CHECK = 'payment-check-disputes';

    it.each(['CAPTURED', 'PARTIALLY_REFUNDED', 'DISPUTED'] as const)(
      '%s: a refund only while something is left, and a check of the disputes while nobody can tell',
      (state) => {
        const of = (undecided: boolean, back: number, more: Overrides = {}) =>
          offered(ended(undecided, back, { state, ...more }));
        expect(of(false, 0)).toContain(REFUND);
        expect(of(false, 700)).toContain(REFUND);
        expect(of(false, 30000)).not.toContain(REFUND);
        expect(of(true, 0)).not.toContain(REFUND);
        expect(of(true, 0)).toContain(CHECK);
        // what was asked for counts as the server counts it; what was given up does not
        const rest = refund({ amount: usd(29300) });
        expect(of(false, 700, { refunds: [rest] })).not.toContain(REFUND);
        expect(
          of(false, 700, { refunds: [{ ...rest, failed_at: '2026-12-21T11:00:00.000Z' }] }),
        ).toContain(REFUND);
        expect(of(false, 700, { refunds: [{ ...rest, not_paid: 'OWED' }] })).toContain(REFUND);
      },
    );

    it('a refund that did not go through is not called owed once the bank gave money back, or may have', () => {
      const of = (undecided: boolean, back: number) =>
        page(
          ended(undecided, back, {
            refunds: [refund({ not_paid: 'OWED' })],
            reconciliation_items: [item({ kind: 'PROVIDER_NOT_APPLIED', about_dispute: false })],
          }),
        );
      const owed = 'the customer still has to get it';
      const title = 'still owed to the customer';
      expect(of(false, 0)).toContain(owed);
      expect(of(false, 0)).toContain(title);
      for (const html of [of(true, 0), of(false, 700)]) {
        expect(html).not.toContain(owed);
        expect(html).not.toContain(title);
      }
    });

    it.each([
      ['UNKNOWN_DISPUTE', 'The provider showed a dispute that was never reported'],
      ['OPEN', 'At least one dispute is still open'],
      ['MISSING_DISPUTE', 'is not on the provider’s list'],
      ['NOT_READ', 'could not be read'],
    ] as const)(
      'the latest check found %s: the page says that nobody knows, and offers the check, not the refund',
      (finding, words) => {
        const of = ended(true, 0, {
          state: 'DISPUTED',
          dispute_check: { finding, allows_payout: false, checked_at: '2026-12-22T11:00:00.000Z' },
        });
        const html = page(of);
        expect(html).toContain('data-testid="bank-return">Not known yet');
        expect(html).toContain(words);
        expect(offered(of)).not.toContain(REFUND);
        expect(offered(of)).toContain(CHECK);
      },
    );

    it('says what the bank gave back, or that nobody knows it yet', () => {
      expect(page(ended(false, 0))).toContain('data-testid="bank-return">Nothing');
      expect(page(ended(false, 700))).toContain('data-testid="bank-return">$7.00');
      expect(page(ended(true, 0))).toContain('data-testid="bank-return">Not known yet');
      expect(page(payment({}))).not.toContain('bank-return');
    });

    it('an ordinary charge with a refused report: the check comes first, then a refund of what is left (G-COM-005-34)', () => {
      const of = (undecided: boolean, back: number) =>
        page(
          payment({
            state: 'PARTIALLY_REFUNDED',
            capture: CHARGE,
            refunds: [refund({ amount: usd(500) })],
            dispute_return: { undecided, amount: usd(back) },
            reconciliation_items: [item({ kind: 'PROVIDER_FACT_REFUSED' })],
          }),
          ['payment.refund', 'payment.reconcile'],
        );
      const waits = of(true, 0);
      expect(actions(waits)).not.toContain(REFUND);
      expect(actions(waits)).toContain(CHECK);
      expect(waits).toContain('First use “Check the disputes at the provider”');
      expect(actions(of(false, 700))).toContain(REFUND);
      expect(actions(of(false, 29500))).not.toContain(REFUND);
    });

    it('a refused report of a dispute is as strict as one that was never recorded; here the check comes first', () => {
      const refused = item({ kind: 'PROVIDER_FACT_REFUSED' });
      const strict = 'Close it ONLY when you have looked at the provider';
      const close = (of: StaffPaymentResponse) => page(of, ['payment.reconcile']);
      const ordinary = close(payment({ state: 'CAPTURED', reconciliation_items: [refused] }));
      expect(ordinary).toContain('A dispute was reported that did not fit the payment');
      expect(ordinary).toContain(strict);
      const other = close(
        payment({
          state: 'CAPTURED',
          reconciliation_items: [{ ...refused, about_dispute: false }],
        }),
      );
      expect(other).toContain('A provider report did not fit the payment');
      expect(other).not.toContain(strict);
      for (const kind of ['PROVIDER_FACT_REFUSED', 'DISPUTE_NOT_RECORDED']) {
        const here = close(ended(true, 0, { reconciliation_items: [item({ kind })] }));
        expect(here).toContain('First use “Check the disputes at the provider”');
        expect(here).not.toContain(strict);
        expect(here).not.toContain('can let the payout be sent');
      }
    });
  });
});
