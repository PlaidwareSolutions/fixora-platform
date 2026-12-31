import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OPERATION_ID,
  PAYMENT_ID,
  PERSON_ID,
  READ_ID,
  REFUND_ID,
  intent,
  item,
  payment,
  refund,
  usd,
} from '../../lib/payments/fixtures';
import type { PaymentIntent } from '../../lib/payments/offer';
import { type PaymentDeps, paymentScope } from '../../lib/payments/payment-api';
import { createReleaseKeys } from '../../lib/payments/release-keys';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import type { PaymentContext } from './payment-forms';
import { PaymentBody } from './payment-workbench';

/**
 * The buttons of a refund that did not go through, on the payment's page (FIX-OPSW-008). Which case
 * offers which button is the table of `refund-offer.test.ts`; what is sent is proved in the browser
 * suite (`e2e/specs/refunds.spec.ts`).
 */
const noop = (): void => undefined;
const OTHER_REFUND = '0f0e0d0c-0b0a-4908-8706-050403020100';
const BOTH = ['payment.refund', 'payment.reconcile'];

function page(
  data: StaffPaymentResponse,
  permissions: readonly string[] = BOTH,
  heldRefund = false,
  /** The read that was shown when this person asked for a new one; `none` when there was none. */
  asked?: string,
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  if (asked !== undefined) {
    services.drafts.set(`${paymentScope(data.id)}:read-asked:${OPERATION_ID}`, asked);
  }
  const items = new Map<string, string>();
  const keys = createReleaseKeys(() => ({
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => void items.set(name, value),
    removeItem: (name) => void items.delete(name),
  }));
  if (heldRefund) {
    keys.keep(PERSON_ID, PAYMENT_ID, {
      kind: 'refund',
      version: 3,
      amount: usd(2000),
      reason: 'Late',
      key: READ_ID,
    });
  }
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
      <PaymentBody payment={data} context={context} notice={null} keys={keys} />
    </ShellContext.Provider>,
  );
}

const closed = (
  status: PaymentIntent['provider_answer']['status'],
  overrides: Partial<PaymentIntent> = {},
): StaffPaymentResponse =>
  payment({
    // a state in which the page offers nothing else about money
    state: 'REFUNDED',
    refunds: [refund()],
    intents: [
      intent({
        command: 'RefundPayment',
        amount: usd(5000),
        refund_id: REFUND_ID,
        resolution: 'RECONCILIATION',
        resolved_at: '2026-12-20T11:05:00.000Z',
        provider_answer: { status, amount: null, needs_confirmation: false },
        ...overrides,
      }),
    ],
  });
const PAID = {
  provider_read: {
    id: READ_ID,
    found: 'SUCCEEDED' as const,
    read_at: '2026-12-21T09:30:00.000Z',
  },
  refund_shown: { amount: usd(5000), needs_second_person: false, read_by_user_id: PERSON_ID },
};
const actions = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('the buttons on the page', () => {
  it('a declined refund is checked or sent again; one never sent is withdrawn', () => {
    expect(actions(page(closed('DECLINED')))).toEqual([
      `refund-check-${REFUND_ID}`,
      `refund-send-again-${REFUND_ID}`,
    ]);
    expect(actions(page(closed('NOT_ASKED')))).toEqual([`refund-withdraw-${REFUND_ID}`]);
  });

  it('one the provider refused to take is sent again too, and is never called declined', () => {
    const markup = page(closed('NOT_APPLIED'));
    expect(actions(markup)).toEqual([
      `refund-check-${REFUND_ID}`,
      `refund-send-again-${REFUND_ID}`,
    ]);
    expect(markup).toContain('Send the refund that the provider did not take again: $50.00');
    expect(markup).not.toContain('Send the declined refund again');
    expect(page(closed('DECLINED'))).toContain('Send the declined refund again: $50.00');
  });

  it('one the provider shows as paid is confirmed, with the time and the amount of the read', () => {
    const markup = page(closed('DECLINED', PAID));
    expect(actions(markup)).toEqual([`refund-confirm-${REFUND_ID}`, `refund-check-${REFUND_ID}`]);
    expect(markup).toMatch(
      /data-testid="refund-found-[^"]+">Asked [^<]*2026[^<]* with exactly \$50\.00\./,
    );
  });

  it('D-9: another amount than asked: everybody sees the button, and who cannot confirm that amount is said', () => {
    const other = (reader: string) =>
      page(
        closed('DECLINED', {
          ...PAID,
          refund_shown: {
            amount: usd(3000),
            needs_second_person: true,
            read_by_user_id: reader,
          },
        }),
      );
    const check = `refund-check-${REFUND_ID}`;
    const mine = other(PERSON_ID);
    expect(actions(mine)).toEqual([`refund-confirm-${REFUND_ID}`, check]);
    expect(mine).toContain('Confirm that the refund was paid: $30.00');
    expect(mine).toContain('Whoever asked the provider cannot confirm it');
    expect(mine).toBe(other(READ_ID));
    // paid as asked: one person is enough, and nothing else is said
    expect(page(closed('DECLINED', PAID))).not.toContain('needs-another-person');
  });

  it('G-COM-002-26: paid beside a dispute: a colleague records it, and reads that the payment stays disputed', () => {
    const beside = (reader: string) =>
      page({
        ...closed('CONFIRMED', {
          ...PAID,
          refund_shown: { amount: usd(5000), needs_second_person: true, read_by_user_id: reader },
        }),
        state: 'DISPUTED',
      });
    // D-9: the page is the same for everybody and says who cannot record it
    const markup = beside(PERSON_ID);
    expect(actions(markup)).toContain(`refund-confirm-${REFUND_ID}`);
    expect(markup).toContain('Whoever asked the provider cannot confirm it');
    expect(markup).toBe(beside(READ_ID));
    expect(markup).toContain('the payment stays disputed');
    expect(page(closed('DECLINED', PAID))).not.toContain('stays disputed');
  });

  it('once asked again, the older read is named as older and is not confirmed', () => {
    const check = `refund-check-${REFUND_ID}`;
    const line = (markup: string): string =>
      /data-testid="refund-read-[^"]+">([^<]*)</.exec(markup)?.[1] ?? '';
    const held = page(closed('DECLINED', PAID), BOTH, false, READ_ID);
    expect(actions(held)).toEqual([check]);
    expect(line(held)).toMatch(/not here yet.*older answer, from .*2026/);
    // the first question: there is no older one to name
    const first = line(page(closed('UNKNOWN'), BOTH, false, 'none'));
    expect(first).toContain('not here yet');
    expect(first).not.toContain('older');
    // another read than the one shown then: it is the answer
    const newer = page(closed('DECLINED', PAID), BOTH, false, 'none');
    expect(actions(newer)).toEqual([`refund-confirm-${REFUND_ID}`, check]);
    expect(line(newer)).toMatch(/^Asked /);
  });

  it('the item of a refund that is still owed: closing it is only for money that is not owed any more', () => {
    const owed = (notPaid: 'OWED' | 'CLOSED', kind = 'PROVIDER_NOT_APPLIED') =>
      page({
        ...closed('UNKNOWN'),
        refunds: [refund({ not_paid: notPaid })],
        reconciliation_items: [item({ kind, about: 'PAYMENT' })],
      });
    const said = 'Close it only if the customer is not owed this money any more';
    expect(owed('OWED')).toContain(said);
    expect(owed('OWED')).toContain('is still owed to the customer');
    expect(owed('OWED')).not.toContain('Close it only when you have looked at the payment');
    // another item beside it, and an item once nothing is owed, keep their own words
    expect(owed('OWED', 'PROVIDER_ANSWER_CONFLICT')).not.toContain(said);
    expect(owed('CLOSED')).not.toContain(said);
    // a declined refund is owed as well
    expect(owed('OWED', 'PROVIDER_DECLINED')).toContain(said);
  });

  it('G-COM-005-49: the customer has more than was owed for another refund: said at the refund, the item and before a new one', () => {
    const owed = (more: object) =>
      page({
        ...closed('DECLINED'),
        refunds: [refund({ not_paid: 'OWED', ...more })],
        reconciliation_items: [
          item({ kind: 'PROVIDER_DECLINED', about: 'PAYMENT', refund_id: REFUND_ID }),
        ],
      });
    const said =
      'The customer already got $20.00 on this payment beyond what was owed for other refunds. Check that before you give more money back.';
    const markup = owed({ overpaid_amount: usd(2000) });
    expect(markup).toContain(`and the customer still has to get it. ${said.slice(0, -1)}`);
    expect(markup).toContain(`${said} Close it only if the customer is not owed this money`);
    expect(owed({})).not.toContain('beyond what was owed');
  });

  it('another refund gave the money back: nothing is owed, nothing to send again, and the item says to close it', () => {
    const covered = (more: object) =>
      page({
        ...closed('DECLINED'),
        refunds: [refund({ not_paid: 'CLOSED', ...more })],
        reconciliation_items: [
          item({ kind: 'PROVIDER_DECLINED', about: 'PAYMENT', refund_id: REFUND_ID }),
        ],
      });
    const markup = covered({ covered: true, given_back: true });
    expect(markup).toContain('another refund gave this money back');
    expect(markup).toContain('Nothing is owed for this refund any more. Close the item.');
    expect(markup).not.toContain('is still owed to the customer');
    expect(actions(markup)).toContain(`refund-check-${REFUND_ID}`);
    expect(actions(markup)).not.toContain(`refund-send-again-${REFUND_ID}`);
    expect(actions(markup)).not.toContain(`refund-withdraw-${REFUND_ID}`);
    const replaced = covered({ covered: true });
    expect(replaced).toContain('a newer refund counts in its place: see that one');
    expect(replaced).toContain('See the newer refund on this page');
    expect(replaced).not.toContain('Nothing is owed for this refund');
    expect(actions(replaced)).not.toContain(`refund-withdraw-${REFUND_ID}`);
    expect(actions(replaced)).not.toContain(`refund-send-again-${REFUND_ID}`);
    // an item that a person closed is no reason not to send it again
    expect(actions(covered({}))).toContain(`refund-send-again-${REFUND_ID}`);
  });

  it('a refund recorded as paid that may have failed: checked first, and the step to confirm is shown to everybody (G-COM-005-37, D-9)', () => {
    const at = '2026-12-21T10:00:00.000Z';
    const said = (overrides: Partial<PaymentIntent> = {}, asked?: string) =>
      page(
        {
          ...closed('CONFIRMED', { resolution: 'APPLIED', ...overrides }),
          refunds: [refund({ status: 'COMPLETED', completed_at: at, in_question: true })],
          reconciliation_items: [
            item({ kind: 'PROVIDER_ANSWER_CONFLICT', about: 'PAYMENT', refund_id: REFUND_ID }),
          ],
        },
        BOTH,
        false,
        asked,
      );
    const check = `refund-check-${REFUND_ID}`;
    const reported = said();
    expect(actions(reported)).toContain(check);
    expect(actions(reported)).not.toContain(`refund-failed-${REFUND_ID}`);
    expect(reported).toContain('the customer reads that Fixora is checking it');
    expect(reported).toContain('A refund that was recorded as paid may have failed');

    const failed = (reader: string) => ({
      provider_read: {
        id: READ_ID,
        found: 'DECLINED' as const,
        read_at: '2026-12-21T09:30:00.000Z',
      },
      refund_failed: { read_by_user_id: reader },
    });
    const mine = said(failed(PERSON_ID));
    expect(mine).toContain('Whoever asked the provider cannot confirm it');
    const theirs = said(failed(READ_ID));
    expect(actions(theirs)).toContain(`refund-failed-${REFUND_ID}`);
    expect(mine).toBe(theirs);
    expect(theirs).toContain('Confirm that the refund failed: $50.00');
    expect(theirs).toContain('this refund failed after it was recorded as paid');
    // a newer answer was asked for
    expect(actions(said(failed(READ_ID), READ_ID))).not.toContain(`refund-failed-${REFUND_ID}`);
    // nothing sends it again before the record is taken back
    for (const markup of [reported, mine, theirs]) {
      expect(actions(markup)).not.toContain(`refund-send-again-${REFUND_ID}`);
    }
  });

  it('another refund gave back a part: the page says how much is left, and does not send all of it again', () => {
    const markup = page({
      ...closed('DECLINED'),
      refunds: [
        refund({ not_paid: 'OWED', still_owed_amount: { amount_minor: 3000, currency: 'USD' } }),
      ],
    });
    expect(actions(markup)).not.toContain(`refund-send-again-${REFUND_ID}`);
    expect(markup).toContain('the customer still has to get $30.00: ask for a new refund');
  });

  it('money given back another way: whoever wrote it down is told that a colleague confirms it', () => {
    const FORM = `refund-given-back-${REFUND_ID}`;
    const CONFIRM = `refund-given-back-confirm-${REFUND_ID}`;
    const WITHDRAW = `refund-given-back-withdraw-${REFUND_ID}`;
    const owed = (by?: string, permissions?: readonly string[], held = false) =>
      page(
        {
          ...closed('UNKNOWN'),
          refunds: [
            refund({
              not_paid: 'OWED',
              ...(by === undefined
                ? {}
                : {
                    outside_records: [
                      {
                        id: READ_ID,
                        standing: 'WAITING',
                        amount: usd(2000),
                        given_back_on: '2026-12-22',
                        reference: 'BOOK-17',
                        proposed_by_user_id: by,
                        proposed_at: '2026-12-22T09:30:00.000Z',
                        confirmed_by_user_id: null,
                        confirmed_at: null,
                        withdrawn_by_user_id: null,
                        withdrawn_at: null,
                      },
                    ],
                  }),
            }),
          ],
        },
        permissions,
        held,
      );
    expect(actions(owed())).toEqual([`refund-check-${REFUND_ID}`, FORM]);
    expect(owed()).toContain('At most $50.00');
    const mine = owed(PERSON_ID);
    const theirs = owed(READ_ID);
    // everybody sees the same: the page compares nobody with whoever wrote it down (D-9)
    for (const one of [mine, theirs]) {
      expect(actions(one)).toEqual([`refund-check-${REFUND_ID}`, CONFIRM, WITHDRAW, FORM]);
      expect(one).toContain('Whoever wrote this record down cannot confirm it');
    }
    expect(theirs).toContain('BOOK-17');
    expect(theirs).toContain('Confirm that the customer got $20.00 another way');
    // only for whoever may refund, and never beside a refund that is still unanswered
    expect(owed(READ_ID, ['payment.reconcile'])).not.toContain('refund-given-back');
    expect(actions(owed(undefined, BOTH, true))).not.toContain(FORM);
    const held = actions(owed(READ_ID, BOTH, true));
    expect(held).toContain(WITHDRAW);
    for (const id of [CONFIRM, FORM]) expect(held).not.toContain(id);
  });

  it('G-COM-005-47: a refund made by hand covers it: the page asks whether the customer got both, and never says that it is owed', () => {
    const covered = (waiting: boolean) =>
      page({
        ...closed('UNKNOWN'),
        refunds: [
          refund({
            not_paid: 'CLOSED',
            covered: true,
            given_back: true,
            outside_limit_amount: usd(4000),
            covered_by_hand_amount: usd(4000),
            ...(waiting
              ? {
                  outside_records: [
                    {
                      id: READ_ID,
                      standing: 'WAITING' as const,
                      amount: usd(2000),
                      given_back_on: '2026-12-22',
                      reference: 'BOOK-17',
                      proposed_by_user_id: OTHER_REFUND,
                      proposed_at: '2026-12-22T09:30:00.000Z',
                      confirmed_by_user_id: null,
                      confirmed_at: null,
                      withdrawn_by_user_id: null,
                      withdrawn_at: null,
                    },
                  ],
                }
              : {}),
          }),
        ],
      });
    const [none, waits] = [covered(false), covered(true)];
    const FORM = `refund-given-back-${REFUND_ID}`;
    expect(actions(none)).toContain(FORM);
    expect(actions(waits)).toContain(`refund-given-back-confirm-${REFUND_ID}`);
    for (const markup of [none, waits]) {
      expect(markup).toContain(
        'A refund made by hand at the card provider already counts for $40.00 of it. Go on only if the customer got both',
      );
      expect(markup).toContain('At most $40.00 for this refund.');
      expect(markup).not.toContain('still has to get');
      expect(markup).not.toContain('Fixora owes $');
      expect(actions(markup)).not.toContain(`refund-send-again-${REFUND_ID}`);
    }
    expect(waits).toContain('Whoever wrote this record down cannot confirm it');
    // a part is still owed: the page names both parts, and only more than that part needs both payments
    const partly = page({
      ...closed('UNKNOWN'),
      refunds: [
        refund({
          not_paid: 'OWED',
          still_owed_amount: usd(1000),
          outside_limit_amount: usd(5000),
          covered_by_hand_amount: usd(4000),
        }),
      ],
    });
    expect(partly).toContain(
      'The customer still has to get $10.00 of it. A refund made by hand at the card provider already counts for $40.00 of it. Write down more than $10.00 only if the customer got both',
    );
    expect(partly).not.toContain('Go on only');
  });

  it('while a record waits, both refund forms name it instead, also once its refund is not owed', () => {
    const record = {
      id: READ_ID,
      standing: 'WAITING' as const,
      amount: usd(2000),
      given_back_on: '2026-12-22',
      reference: 'BOOK-17',
      proposed_by_user_id: OTHER_REFUND,
      proposed_at: '2026-12-22T09:30:00.000Z',
      confirmed_by_user_id: null,
      confirmed_at: null,
      withdrawn_by_user_id: null,
      withdrawn_at: null,
    };
    const of = (one: Partial<ReturnType<typeof refund>>) =>
      page({
        ...closed('DECLINED'),
        state: 'CAPTURED',
        refunds: [refund({ outside_records: [record], ...one })],
      });
    const owed = of({ not_paid: 'OWED' });
    expect(actions(owed)).not.toContain('payment-refund');
    expect(actions(owed)).not.toContain(`refund-send-again-${REFUND_ID}`);
    for (const id of ['payment-refund-waits', `refund-send-again-${REFUND_ID}-waits`]) {
      expect(owed).toContain(`data-testid="${id}"`);
    }
    expect(owed.match(/already got \$20\.00 another way on 2026-12-22/g)).toHaveLength(2);
    expect(owed).not.toContain('Not counted');
    // paid after all: it does not vanish, and only withdrawing it is left
    const paid = of({ status: 'COMPLETED', completed_at: '2026-12-23T09:30:00.000Z' });
    expect(paid).toContain('Not counted: check whether the customer got this money twice');
    expect(paid).toContain('data-testid="payment-refund-waits"');
    expect(actions(paid)).toEqual([`refund-given-back-withdraw-${REFUND_ID}`]);
  });

  it('the item of another refund, which only waits, does not say that money is owed', () => {
    const about = (refundId: string | null) =>
      page({
        ...closed('UNKNOWN'),
        refunds: [refund({ not_paid: 'OWED' }), refund({ id: OTHER_REFUND })],
        reconciliation_items: [
          item({ kind: 'PROVIDER_NOT_APPLIED', about: 'PAYMENT', refund_id: refundId }),
        ],
      });
    const said = 'is still owed to the customer';
    expect(about(REFUND_ID)).toContain(said);
    expect(about(OTHER_REFUND)).not.toContain(said);
    expect(about(null)).not.toContain(said);
  });

  it('D-9: once somebody confirmed that a refund paid nothing, everybody reads who cannot send the next one', () => {
    const NOTE =
      'Whoever confirmed that an earlier refund of this payment paid nothing cannot send';
    const ended = (by: string | null, refunds = [refund({ not_paid: 'OWED' })]) =>
      page({
        ...closed('UNKNOWN', {
          not_taken_at: '2026-12-21T10:00:00.000Z',
          not_taken_by_user_id: by,
        }),
        // the charge still offers a new refund beside the old one
        state: 'CAPTURED',
        refunds,
      });
    const again = [
      `refund-check-${REFUND_ID}`,
      `refund-send-again-${REFUND_ID}`,
      `refund-given-back-${REFUND_ID}`,
      'payment-refund',
    ];
    expect(ended(PERSON_ID)).toContain(NOTE);
    expect(actions(ended(PERSON_ID)).sort()).toEqual(again.sort());
    expect(ended(PERSON_ID)).toBe(ended(OTHER_REFUND));
    expect(ended(null)).not.toContain(NOTE);
    // it was given back since: everybody may ask for another one
    const paid = refund({
      id: OTHER_REFUND,
      status: 'COMPLETED',
      requested_at: '2026-12-29T10:00:00.000Z',
      completed_at: '2026-12-29T10:01:00.000Z',
    });
    const covered = refund({ not_paid: 'CLOSED', covered: true });
    const givenBack = refund({ not_paid: 'CLOSED', covered: true, given_back: true });
    expect(ended(PERSON_ID, [givenBack, paid])).not.toContain(NOTE);
    // one that was paid beside it does not count, and one that is only on its way does not either
    expect(ended(PERSON_ID, [refund({ not_paid: 'OWED' }), paid])).toContain(NOTE);
    const asked = refund({ id: OTHER_REFUND, requested_at: '2026-12-29T10:00:00.000Z' });
    expect(ended(PERSON_ID, [covered, asked])).toContain(NOTE);
    // the same refund sent again: on its way, then paid
    const sentAgain = { failed_at: '2026-12-29T10:00:00.000Z' };
    expect(ended(PERSON_ID, [refund(sentAgain), asked])).toContain(NOTE);
    const done = ended(PERSON_ID, [refund({ ...sentAgain, given_back: true }), paid]);
    expect(done).not.toContain(NOTE);
    expect(actions(done)).toContain('payment-refund');
  });

  it('each permission shows its own buttons only, and the page says that some are missing', () => {
    const both = closed('DECLINED');
    expect(actions(page(both, ['payment.refund']))).toEqual([`refund-send-again-${REFUND_ID}`]);
    expect(actions(page(both, ['payment.reconcile']))).toEqual([`refund-check-${REFUND_ID}`]);
    for (const only of BOTH) expect(page(both, [only])).toContain('not-your-action');
    expect(actions(page(closed('NOT_ASKED'), ['payment.reconcile']))).toEqual([]);
    expect(actions(page(closed('DECLINED', PAID), ['payment.refund']))).toEqual([]);
    expect(page(both)).not.toContain('not-your-action');
    expect(actions(page(both, []))).toEqual([]);
  });

  it('beside a refund with no answer nothing is sent again, and nothing is called missing', () => {
    const markup = page(closed('DECLINED'), BOTH, true);
    expect(actions(markup)).toEqual([`refund-check-${REFUND_ID}`, 'payment-refund-again']);
    expect(markup).not.toContain('not-your-action');
  });

  it('a paid refund has no button, and a given-up one is not shown as waited for', () => {
    const paid = closed('DECLINED', PAID);
    const at = '2026-12-21T10:00:00.000Z';
    expect(
      actions(page({ ...paid, refunds: [refund({ status: 'COMPLETED', completed_at: at })] })),
    ).toEqual([]);
    const over = page({ ...closed('NOT_ASKED'), refunds: [refund({ failed_at: at })] });
    expect(actions(over)).toEqual([]);
    expect(over).toContain('no-action');
    expect(over).toContain('$50.00: given up');
    expect(over).not.toContain('not known to be refunded');
  });
});
