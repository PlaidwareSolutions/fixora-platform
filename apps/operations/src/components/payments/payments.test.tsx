import type { StaffPaymentResponse, StaffPayoutResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  COMPANY_ID,
  ITEM_ID,
  OPERATION_ID,
  PAYMENT_ID,
  PAYOUT_ID,
  PERSON_ID,
  READ_ID,
  intent,
  item,
  payment,
  payout,
  release,
  usd,
} from '../../lib/payments/fixtures';
import { PAYOUT_STATE } from '../../lib/payments/labels';
import { ACTION_KEY } from '../../lib/payments/offer';
import type { PaymentDeps } from '../../lib/payments/payment-api';
import { type HeldRelease, createReleaseKeys } from '../../lib/payments/release-keys';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ASKED, type PaymentContext, confirmed } from './payment-forms';
import { CloseUnmatchedForm, CompanyItem, ItemTable } from './payment-list';
import { PaymentNotice } from './payment-notice';
import { PaymentBody } from './payment-workbench';
import { PayoutBody } from './payout-workbench';

/**
 * The payment and payout pages for each state, rendered to static markup (FIX-OPSW-008 D-4 to D-9,
 * D-15). What is not offered is absent. What is sent, the sign-in, the reload and the refusals are
 * proved in the browser suite (`e2e/specs/payments.spec.ts`).
 */
const noop = (): void => undefined;
const ALL = [...new Set(Object.values(ACTION_KEY))];

interface Options {
  readonly permissions?: readonly string[];
  readonly userId?: string;
  readonly stale?: boolean;
  readonly held?: HeldRelease;
}

function show(body: (context: PaymentContext) => React.ReactNode, options: Options = {}): string {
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
    <ShellContext.Provider
      value={{
        userId: options.userId ?? PERSON_ID,
        staleLists: options.stale,
        permissions: options.permissions ?? ALL,
      }}
    >
      {body(context)}
    </ShellContext.Provider>,
  );
}

const paymentPage = (data: StaffPaymentResponse, options?: Options): string =>
  show((context) => <PaymentBody payment={data} context={context} notice={null} />, options);

function payoutPage(data: StaffPayoutResponse, options: Options = {}): string {
  const items = new Map<string, string>();
  const keys = createReleaseKeys(() => ({
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => void items.set(name, value),
    removeItem: (name) => void items.delete(name),
  }));
  if (options.held !== undefined) keys.keep(PERSON_ID, PAYOUT_ID, options.held);
  return show(
    (context) => (
      <PayoutBody
        payout={data}
        payment={{ state: { phase: 'ready', data: payment() } }}
        context={context}
        notice={null}
        keys={keys}
      />
    ),
    options,
  );
}

const HELD: HeldRelease = {
  kind: 'release',
  key: '55555555-5555-4555-8555-555555555555',
  version: 3,
  reason: 'Checked the work',
};

const actions = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('what a payment’s page offers (D-4)', () => {
  it.each([
    ['CREATED', []],
    ['AUTHORIZATION_PENDING', []],
    ['AUTHORIZED', ['payment-capture']],
    ['AUTH_FAILED', []],
    ['CAPTURE_PENDING', []],
    ['CAPTURED', ['payment-refund']],
    ['PARTIALLY_REFUNDED', ['payment-refund']],
    ['REFUNDED', []],
    ['DISPUTED', ['payment-check-disputes']],
  ] as const)('%s offers %j and nothing else', (state, offered) => {
    const markup = paymentPage(payment({ state }));
    expect(actions(markup)).toEqual([...offered]);
    expect(markup.includes('data-testid="no-action"')).toBe(offered.length === 0);
  });

  it('G-COM-006-1: a hold that ended is not shown as held', () => {
    const ended = paymentPage(payment({ state: 'AUTHORIZED', hold_ended: true }));
    expect(ended).toContain('The hold on the card has ended, not charged');
    expect(ended).not.toContain('Held on the card, not charged');
    expect(actions(ended)).toEqual([]);
    expect(ended).toContain('data-testid="hold-ended"');
    expect(ended).not.toContain('data-testid="no-action"');
    expect(paymentPage(payment({ state: 'AUTHORIZED' }))).toContain(
      'Held on the card, not charged',
    );
  });

  it('a report that waits on the list is told with a link, and changes no action', () => {
    for (const of of [
      { state: 'CAPTURE_PENDING' as const, intents: [intent()] },
      { state: 'AUTHORIZED' as const },
      { state: 'AUTH_FAILED' as const },
    ]) {
      const items = { reconciliation_items: [item()] };
      const plain = paymentPage(payment({ ...of, ...items }));
      const told = paymentPage(payment({ ...of, ...items, unmatched_report_open: true }));
      expect(plain).not.toContain('data-testid="unmatched-report"');
      expect(told).toContain('data-testid="unmatched-report"');
      expect(told).toContain('href="/ops/payments"');
      expect(told).toMatch(/“Tied\s+to no payment”/);
      // all of the page but that text is the same, actions included
      expect(told.replace(/<p data-testid="unmatched-report">.*?<\/p>/s, '')).toBe(plain);
    }
    // with the short reference that the list shows, or without one from an older server
    const ids = (unmatched_report_item_ids?: string[]) =>
      paymentPage(
        payment({
          unmatched_report_open: true,
          ...(unmatched_report_item_ids === undefined ? {} : { unmatched_report_item_ids }),
        }),
      ).replace(/<!-- -->/g, '');
    expect(ids()).toContain('“Tied to no payment”. The oldest');
    // the button may not be there: with an older server, or when nothing more is open
    expect(ids()).toContain(
      'press “Show more items” for as long as the list offers it. If it is still not there, tell the commerce lead.',
    );
    expect(ids([READ_ID])).toContain(`, as item ${READ_ID.slice(0, 8)}. The oldest`);
    expect(ids([READ_ID, PAYOUT_ID])).toContain(
      `, as items ${READ_ID.slice(0, 8)}, ${PAYOUT_ID.slice(0, 8)}. The oldest`,
    );
    // without an item of its own it does not say “None.” beside the report
    const bare = paymentPage(payment({ unmatched_report_open: true }));
    expect(bare).toContain('data-testid="unmatched-report"');
    expect(bare).not.toContain('data-testid="items-none"');
  });

  it('an open request is asked about; an answer a person must confirm is shown and confirmed', () => {
    expect(
      actions(paymentPage(payment({ state: 'CAPTURE_PENDING', intents: [intent()] }))),
    ).toEqual([`ask-${OPERATION_ID}`]);
    const markup = paymentPage(
      payment({
        state: 'CAPTURE_PENDING',
        intents: [
          intent({
            provider_answer: { status: 'CONFIRMED', amount: usd(30000), needs_confirmation: true },
          }),
        ],
      }),
    );
    expect(actions(markup)).toEqual([`confirm-${OPERATION_ID}`]);
    expect(markup).toContain(
      'The provider confirmed the request to charge the card $300.00, with the amount $300.00.',
    );
  });

  it('an open charge the provider did not take is called "send again", and never only a question', () => {
    const open = (status: 'NOT_APPLIED' | 'UNKNOWN'): string =>
      paymentPage(
        payment({
          state: 'CAPTURE_PENDING',
          intents: [
            intent({ provider_answer: { status, amount: null, needs_confirmation: false } }),
          ],
        }),
      );
    expect(open('NOT_APPLIED')).toContain('Send again what the provider did not take');
    expect(open('NOT_APPLIED')).not.toContain('Ask the provider what happened');
    expect(open('UNKNOWN')).toContain('Ask the provider what happened');
  });

  it('a declined charge can be tried again: the amount of the newest hold, and what the request does', () => {
    const declined = payment({
      state: 'CAPTURE_PENDING',
      intents: [
        intent({
          resolution: 'RECONCILIATION',
          provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: false },
        }),
      ],
    });
    const markup = paymentPage(declined);
    expect(actions(markup)).toEqual([`charge-check-${OPERATION_ID}`, 'payment-charge-again']);
    expect(markup).toContain('Charge $300.00 again</h3>');
    expect(markup).toContain('The provider declined the charge of');
    expect(markup).not.toContain('data-testid="no-action"');
    const reader = paymentPage(declined, { permissions: ['payment.staff-read', 'payment.refund'] });
    expect(actions(reader)).toEqual([]);
    expect(reader).toContain('data-testid="not-your-action"');
    const hold = declined.authorizations[0];
    if (hold === undefined) throw new Error('fixture');
    const unreadable = paymentPage({
      ...declined,
      authorizations: [{ ...hold, amount: { amount_minor: 1.5, currency: 'USD' } }],
    });
    expect(actions(unreadable)).toEqual([`charge-check-${OPERATION_ID}`]);
    expect(unreadable).toContain('data-testid="charge-again-unreadable"');
  });

  it('a payout missing because the amounts differ: the charge can be read again, and the item closed', () => {
    const differs = payment({
      state: 'CAPTURED',
      capture: { id: ITEM_ID, amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' },
      reconciliation_items: [item({ kind: 'PAYOUT_NOT_CREATED', difference: usd(-500) })],
    });
    const markup = paymentPage(differs);
    expect(actions(markup)).toEqual(['payment-check-charge', `close-${ITEM_ID}`, 'payment-refund']);
    expect(markup).toContain('this helps only once it shows $300.00');
    const refunder = paymentPage(differs, {
      permissions: ['payment.staff-read', 'payment.refund'],
    });
    expect(actions(refunder)).toEqual(['payment-refund']);
    expect(refunder).toContain('data-testid="not-your-action"');
  });

  it('counts the read of a charge among the actions an account may lack', () => {
    const closed = payment({
      state: 'REFUNDED',
      capture: { id: ITEM_ID, amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' },
      reconciliation_items: [
        item({ kind: 'PAYOUT_NOT_CREATED', difference: usd(-500), status: 'RESOLVED' }),
      ],
    });
    expect(actions(paymentPage(closed))).toEqual(['payment-check-charge']);
    expect(paymentPage(closed)).not.toContain('data-testid="not-your-action"');
    const reader = paymentPage(closed, { permissions: ['payment.staff-read'] });
    expect(actions(reader)).toEqual([]);
    expect(reader).toContain('data-testid="not-your-action"');
    expect(reader).not.toContain('data-testid="no-action"');
  });

  it('an item is closed only when no request behind it is open', () => {
    const open = [item()];
    expect(
      actions(paymentPage(payment({ state: 'DISPUTED', reconciliation_items: open }))),
    ).toEqual(['payment-check-disputes', `close-${ITEM_ID}`]);
    expect(
      actions(
        paymentPage(
          payment({
            state: 'CAPTURE_PENDING',
            reconciliation_items: open,
            intents: [intent({ reconciliation_item_id: ITEM_ID })],
          }),
        ),
      ),
    ).toEqual([`ask-${OPERATION_ID}`]);
  });

  it('a person without a key is offered nothing of it, and is told so', () => {
    const markup = paymentPage(
      payment({ state: 'CAPTURED', reconciliation_items: [item()], intents: [intent()] }),
      { permissions: ['payment.staff-read'] },
    );
    expect(actions(markup)).toEqual([]);
    expect(markup).toContain('data-testid="not-your-action"');
    expect(markup).not.toContain('data-testid="no-action"');
  });

  it('an amount that cannot be read switches the charge off', () => {
    const data = payment();
    const hold = data.authorizations[0];
    if (hold === undefined) throw new Error('fixture');
    const markup = paymentPage({
      ...data,
      authorizations: [{ ...hold, amount: { amount_minor: 1.5, currency: 'USD' } }],
    });
    expect(actions(markup)).toEqual([]);
    expect(markup).toContain('data-testid="capture-unreadable"');
    expect(markup).toContain('An amount this screen cannot read');
  });

  it('the charge names the newest hold, whatever order the server sent', () => {
    const data = payment();
    const hold = data.authorizations[0];
    if (hold === undefined) throw new Error('fixture');
    expect(
      paymentPage({
        ...data,
        authorizations: [{ ...hold, id: 'h2', sequence_number: 2, amount: usd(35000) }, hold],
      }),
    ).toContain('Charge $350.00</h3>');
  });
});

describe('what a payout’s page offers (D-4, D-15)', () => {
  it.each([
    ['NOT_ELIGIBLE', ['payout-evaluate']],
    ['ELIGIBLE', []],
    ['HOLD', ['payout-release']],
    ['RELEASED', []],
    ['PAID', []],
    ['FAILED', ['payout-retry']],
  ] as const)('%s offers %j and nothing else', (state, offered) => {
    expect(actions(payoutPage(payout({ state })))).toEqual([...offered]);
  });

  const pending = payout({
    state: 'RELEASE_PENDING',
    version: 4,
    release_requests: [release()],
  });

  it('a pending release the provider was never asked about: ask again only with the kept request', () => {
    const withKey = payoutPage(pending, { held: HELD });
    expect(actions(withKey)).toEqual(['payout-ask-again']);
    expect(withKey).toContain('Checked the work');
    expect(withKey).not.toContain(HELD.key);
    const without = payoutPage(pending);
    expect(actions(without)).toEqual([]);
    expect(without).toContain('data-testid="waiting-for-person"');
    expect(without).not.toMatch(/<button/);
    // another person, and a request of an earlier version, count as no kept request
    expect(actions(payoutPage(pending, { held: HELD, userId: OPERATION_ID }))).toEqual([]);
    expect(actions(payoutPage(pending, { held: { ...HELD, version: 1 } }))).toEqual([]);
  });

  it('while an earlier request may be unanswered, no new one can be made beside it', () => {
    const markup = payoutPage(payout({ state: 'HOLD', version: 3 }), { held: HELD });
    expect(actions(markup)).toEqual(['payout-ask-again']);
  });

  it('a release handed to a person has no button that pretends to fix it (G-COM-005-9)', () => {
    const markup = payoutPage(
      { ...pending, release_requests: [release({ resolution: 'RECONCILIATION' })] },
      { held: HELD },
    );
    expect(actions(markup)).toEqual([]);
    expect(markup).toContain('data-testid="handed-over"');
  });

  it('confirming what a read found names it, and asking again stays possible', () => {
    const markup = payoutPage(
      payout({
        state: 'RELEASED',
        release_requests: [
          release({
            resolution: 'APPLIED',
            provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
            provider_read: {
              id: READ_ID,
              found: 'FAILED',
              read_at: '2026-12-22T10:00:00.000Z',
              read_by_user_id: null,
            },
          }),
        ],
      }),
    );
    expect(actions(markup)).toEqual(['payout-confirm', 'payout-ask']);
    expect(markup).toContain('the provider showed this payout as FAILED');
  });
});

describe('unknown is never success (D-6)', () => {
  it('RELEASED reads as sent and not reported paid; only PAID reads as paid', () => {
    expect(PAYOUT_STATE.RELEASED).toBe('Sent, not yet reported paid');
    for (const [state, text] of Object.entries(PAYOUT_STATE)) {
      expect(/^Paid$/.test(text), state).toBe(state === 'PAID');
    }
    expect(payoutPage(payout({ state: 'RELEASED' }))).toContain('It has not reported it paid.');
  });

  it('an accepted request and a refused confirmation say that nothing is known or done', () => {
    expect(ASKED).toContain('not known yet');
    expect(ASKED).not.toMatch(/\b(charged|refunded|paid|sent|done|success)/i);
    expect(confirmed('RECONCILIATION')).toMatch(/^Not applied/);
    expect(confirmed(undefined)).toBe(ASKED);
    expect(confirmed('WAITING')).toBe(ASKED);
  });

  it('an open request reads as not settled, with what the provider answered', () => {
    const markup = paymentPage(payment({ state: 'CAPTURE_PENDING', intents: [intent()] }));
    expect(markup).toContain('Asked, and nobody knows the outcome');
    expect(markup).toContain('Not settled.');
    expect(markup).toContain('Asked to charge, the outcome is not known yet');
  });
});

describe('a payout the provider was too busy to take (G-COM-005-9)', () => {
  const SOMEBODY = '99999999-9999-4999-8999-999999999999';
  const stuck = (askedBy: string, overrides: Partial<StaffPayoutResponse> = {}) =>
    payout({
      state: 'RELEASE_PENDING',
      way_out: 'SEND_SAME_AGAIN',
      release_requests: [
        release({
          asked_by_user_id: askedBy,
          resolution: 'RECONCILIATION',
          resolved_at: '2026-12-20T13:01:00.000Z',
          reconciliation_item_id: ITEM_ID,
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
      ],
      ...overrides,
    });

  it('another person than the one who asked is offered to send the same again', () => {
    const markup = payoutPage(stuck(SOMEBODY));
    expect(actions(markup)).toEqual(['payout-send-same']);
    expect(markup.replace(/\s+/g, ' ')).toContain(
      'or confirmed that a stuck earlier try of this payout failed',
    );
    expect(markup.replace(/\s+/g, ' ')).toContain('what the provider shows of a refund');
    expect(markup).toContain('It needs a second person');
    expect(markup.replace(/\s+/g, ' ')).toContain('asked for a check of its disputes');
    expect(markup).not.toContain('data-testid="handed-over"');
  });

  it('the person who asked first keeps the button and is told that somebody else must press it (D-9)', () => {
    const me = '77777777-7777-4777-8777-777777777777';
    const markup = payoutPage(stuck(me), { userId: me });
    expect(actions(markup)).toEqual(['payout-send-same']);
    expect(markup).toContain('somebody else must do this');
    expect(markup).not.toContain(me.slice(0, 8));
  });

  it('without a way out, or without the key, there is no button', () => {
    const none = payoutPage(stuck(SOMEBODY, { way_out: null }));
    expect(actions(none)).toEqual([]);
    expect(none).toContain('data-testid="handed-over"');
    const reader = payoutPage(stuck(SOMEBODY), {
      permissions: ALL.filter((key) => key !== ACTION_KEY.release),
    });
    expect(actions(reader)).toEqual([]);
    expect(reader).toContain('data-testid="not-your-action"');
  });

  it('its releaser closed an item at an unknown time: no button, and what to do instead (G-COM-005-23)', () => {
    const blocked = payoutPage(
      stuck(SOMEBODY, { way_out: null, way_out_refused: 'JUDGED_AT_UNKNOWN_TIME' }),
    );
    expect(actions(blocked)).toEqual([]);
    expect(blocked).toContain('data-testid="cannot-send-again"');
    expect(blocked).not.toContain('data-testid="handed-over"');
    expect(blocked.replace(/\s+/g, ' ')).toContain('have the provider send its report again');
    // later on the provider can be asked: one way on, not two notes
    const [request] = stuck(SOMEBODY).release_requests;
    if (request === undefined) throw new Error('no request');
    const readable = payoutPage(
      stuck(SOMEBODY, {
        way_out: null,
        way_out_refused: 'JUDGED_AT_UNKNOWN_TIME',
        release_requests: [{ ...request, outcome_step: 'ASK_PROVIDER' }],
      }),
    );
    expect(readable).not.toContain('data-testid="cannot-send-again"');
    const older = stuck(SOMEBODY, { way_out: null });
    Reflect.deleteProperty(older, 'way_out_refused');
    expect(payoutPage(older)).toContain('data-testid="handed-over"');
  });

  it('an unmatched dispute is warned about on the page', () => {
    expect(payoutPage(stuck(SOMEBODY))).not.toContain('unmatched-dispute');
    expect(payoutPage(stuck(SOMEBODY, { unmatched_dispute_open: true }))).toContain(
      'data-testid="unmatched-dispute"',
    );
  });
});

describe('a stuck payout that can be started again or read (section 4d)', () => {
  const stuck = (
    stuck_step: StaffPayoutResponse['stuck_step'],
    request: Parameters<typeof release>[0] = {},
    more: Partial<StaffPayoutResponse> = {},
  ) =>
    payout({
      state: 'RELEASE_PENDING',
      version: 4,
      stuck_step,
      release_requests: [
        release({
          resolution: 'RECONCILIATION',
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
          ...request,
        }),
      ],
      ...more,
    });
  const readAt = (found: 'PAID' | 'FAILED' | 'NOTHING') => ({
    provider_read: {
      id: READ_ID,
      found,
      read_at: '2026-12-22T10:00:00.000Z',
      read_by_user_id: null,
    },
  });
  const text = (markup: string) => markup.replace(/<!-- -->/g, '').replace(/\s+/g, ' ');

  it('START_NEW: one button, what happened, and who the server refuses', () => {
    const refused = payoutPage(stuck('START_NEW'));
    expect(actions(refused)).toEqual(['payout-start']);
    expect(text(refused)).toContain('The provider refused the last request');
    expect(text(refused)).toContain('Write in the reason what was fixed');
    // G-COM-005-5: the same people as for sending the same again
    expect(text(refused)).toContain('whoever asked for a check of this payment’s disputes');
    expect(refused).not.toContain('data-testid="handed-over"');
    const withheld = payoutPage(
      stuck('START_NEW', {
        provider_answer: { status: 'NOT_ASKED', amount: null, needs_confirmation: false },
      }),
    );
    expect(text(withheld)).toContain('the provider never got it');
  });

  it('while a start may be unanswered, only the same one can be asked again', () => {
    const held: HeldRelease = { ...HELD, kind: 'start', version: 4 };
    expect(actions(payoutPage(stuck('START_NEW'), { held }))).toEqual(['payout-ask-again']);
    // also when a report has taken the hint away since
    expect(actions(payoutPage(stuck(null), { held }))).toEqual(['payout-ask-again']);
    expect(actions(payoutPage(stuck('START_NEW'), { held: { ...held, version: 3 } }))).toEqual([
      'payout-start',
    ]);
  });

  it('ASK_PROVIDER: only asking, and it never says whether the money arrived', () => {
    const first = payoutPage(stuck('ASK_PROVIDER'));
    expect(actions(first)).toEqual(['payout-ask']);
    expect(text(first)).toContain('may or may not have the money');
    const nothing = payoutPage(stuck('ASK_PROVIDER', readAt('NOTHING')));
    expect(text(nothing)).toContain('did not settle it');
    expect(text(nothing)).toContain('tell the commerce lead');
    // a finding that something new was added to is not offered for confirmation
    const old = payoutPage(stuck('ASK_PROVIDER', readAt('FAILED')));
    expect(actions(old)).toEqual(['payout-ask']);
    expect(text(old)).toContain('can no longer be confirmed');
  });

  it('CONFIRM_FOUND: confirm what the read found, or ask again', () => {
    for (const found of ['PAID', 'FAILED'] as const) {
      const markup = payoutPage(stuck('CONFIRM_FOUND', readAt(found)));
      expect(actions(markup)).toEqual(['payout-confirm', 'payout-ask']);
      expect(markup).toContain(`the provider showed this payout as ${found}`);
      expect(markup).not.toContain('data-testid="unnamed-payouts"');
    }
  });

  it('a list that settled nothing says why, and whether asking again helps (G-COM-005-19)', () => {
    const { provider_read } = readAt('NOTHING');
    const shown = (more: { too_early_until?: string; unnamed_payouts?: number }) =>
      text(
        payoutPage(
          stuck(null, {
            provider_read: { ...provider_read, ...more },
            outcome_step: 'ASK_PROVIDER',
          }),
        ),
      );
    const early = shown({ too_early_until: '2026-12-22T10:04:00.000Z', unnamed_payouts: 1 });
    expect(early).toContain('too soon after the last try to send this payout');
    expect(early).toContain('You can ask again from');
    expect(early).not.toContain('names no request');
    expect(shown({ unnamed_payouts: 1 })).toContain('also has 1 payout that names no request');
    expect(shown({ unnamed_payouts: 1 })).toContain('asking again does not help');
    expect(shown({ unnamed_payouts: 2 })).toContain('also has 2 payouts that name no request');
    expect(shown({})).toContain('did not settle it. You can ask again later.');
  });

  it('payouts that name no request are told before the confirmation (G-COM-005-19)', () => {
    const shown = (count: number) => {
      const { provider_read } = readAt('FAILED');
      return payoutPage(
        stuck(null, {
          provider_read: { ...provider_read, unnamed_payouts: count },
          outcome_step: 'CONFIRM_FOUND',
        }),
      );
    };
    expect(actions(shown(1))).toContain('payout-confirm');
    expect(text(shown(1))).toContain('also has 1 payout that names no request of Fixora');
    expect(text(shown(2))).toContain('also has 2 payouts that name no request of Fixora');
    expect(text(shown(2))).toContain('before you confirm');
  });

  it('each button needs its own key', () => {
    const without = (key: 'release' | 'ask') => ({
      permissions: ALL.filter((one) => one !== ACTION_KEY[key]),
    });
    const start = payoutPage(stuck('START_NEW'), without('release'));
    expect(actions(start)).toEqual([]);
    expect(start).toContain('data-testid="not-your-action"');
    const read = payoutPage(stuck('CONFIRM_FOUND', readAt('PAID')), without('ask'));
    expect(actions(read)).toEqual([]);
    expect(read).toContain('data-testid="not-your-action"');
  });

  it('an older API, or a step this page does not know, offers nothing and says so', () => {
    const older: Partial<StaffPayoutResponse> = stuck(null);
    Reflect.deleteProperty(older, 'stuck_step');
    for (const data of [older, { ...older, stuck_step: 'SOMETHING_NEW' }]) {
      const markup = payoutPage(data as StaffPayoutResponse);
      expect(actions(markup)).toEqual([]);
      expect(markup).toContain('data-testid="handed-over"');
    }
  });

  it('an unmatched dispute is warned about before a new request, not before a question', () => {
    const more = { unmatched_dispute_open: true };
    expect(payoutPage(stuck('START_NEW', {}, more))).toContain('data-testid="unmatched-dispute"');
    expect(payoutPage(stuck('ASK_PROVIDER', {}, more))).not.toContain('unmatched-dispute');
  });
});

describe('a dispute that matches no payment (G-COM-005-7)', () => {
  const warned = (state: StaffPayoutResponse['state'], options?: Options): string =>
    payoutPage(payout({ state, unmatched_dispute_open: true }), options);

  it.each(['NOT_ELIGIBLE', 'HOLD', 'FAILED'] as const)(
    '%s: the page says that no payout is sent meanwhile; the buttons stay, and the server refuses (D-9)',
    (state) => {
      const markup = warned(state);
      expect(markup).toContain('data-testid="unmatched-dispute"');
      expect(markup).not.toContain('You can still send the payout');
      expect(actions(markup)).toEqual(actions(payoutPage(payout({ state }))));
    },
  );

  it.each(['ELIGIBLE', 'RELEASE_PENDING', 'RELEASED', 'PAID'] as const)(
    '%s: the page offers no way to send it, so the page does not warn',
    (state) => {
      expect(warned(state)).not.toContain('unmatched-dispute');
    },
  );

  it('asking again to send it is warned about too', () => {
    const pending = payout({
      state: 'RELEASE_PENDING',
      version: 4,
      release_requests: [release()],
      unmatched_dispute_open: true,
    });
    const markup = payoutPage(pending, { held: HELD });
    expect(actions(markup)).toEqual(['payout-ask-again']);
    expect(markup).toContain('unmatched-dispute');
  });

  it('no such dispute, no warning', () => {
    expect(payoutPage(payout({ state: 'HOLD' }))).not.toContain('unmatched-dispute');
  });
});

describe('whoever helped to set up the company does not send its payout: said to everybody, the server refuses (OD-COM-002-06, D-9)', () => {
  const NOTE = 'Whoever helped to set up this company’s bank account';
  const byMe = { set_up_by_user_ids: [PERSON_ID] };

  it.each([
    ['HOLD', () => payout({ state: 'HOLD', ...byMe })],
    ['FAILED', () => payout({ state: 'FAILED', ...byMe })],
    [
      'the same request again',
      () =>
        payout({
          state: 'RELEASE_PENDING',
          version: 4,
          way_out: 'SEND_SAME_AGAIN',
          release_requests: [
            release({
              resolution: 'RECONCILIATION',
              provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
            }),
          ],
          ...byMe,
        }),
    ],
    [
      'a new request',
      () =>
        payout({
          state: 'RELEASE_PENDING',
          version: 4,
          stuck_step: 'START_NEW',
          release_requests: [
            release({
              resolution: 'RECONCILIATION',
              provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
            }),
          ],
          ...byMe,
        }),
    ],
  ] as const)(
    '%s: the button is there for whoever set it up too, beside who cannot send',
    (_name, data) => {
      const markup = payoutPage(data());
      expect(markup).toContain(NOTE);
      expect(markup).toContain('cannot send money to it: the server refuses that');
      expect(markup).toContain('If nobody else can');
      expect(
        actions(markup).some((one) => /^payout-(release|retry|start|send-same)$/.test(one)),
      ).toBe(true);
      // the same page for everybody
      expect(markup).toBe(payoutPage({ ...data(), set_up_by_user_ids: [PAYOUT_ID] }));
    },
  );

  it('nobody is known to have set it up, or an older server does not say: the button is there, without the sentence', () => {
    const usual = actions(payoutPage(payout({ state: 'HOLD' })));
    expect(usual).not.toEqual([]);
    expect(payoutPage(payout({ state: 'HOLD' }))).not.toContain(NOTE);
    const older = { ...payout({ state: 'HOLD' }) };
    Reflect.deleteProperty(older, 'set_up_by_user_ids');
    expect(actions(payoutPage(older))).toEqual(usual);
    expect(payoutPage(older)).not.toContain(NOTE);
  });

  it('nothing to send now, or no right to send: no note', () => {
    expect(payoutPage(payout({ state: 'PAID', ...byMe }))).not.toContain(NOTE);
    const checks = payoutPage(payout({ state: 'HOLD', ...byMe }), {
      permissions: ['payout.evaluate'],
    });
    expect(checks).not.toContain(NOTE);
  });
});

describe('two people for a disputed payout: shown, never worked out (D-9)', () => {
  const closedByMe = payment({
    state: 'DISPUTED',
    reconciliation_items: [
      item({
        status: 'RESOLVED',
        resolved_by_user_id: PERSON_ID,
        resolved_at: '2026-12-21T10:00:00.000Z',
        version: 2,
      }),
    ],
  });

  it('says who closed the item and still offers the release to that person', () => {
    const markup = show((context) => (
      <PayoutBody
        payout={payout()}
        payment={{ state: { phase: 'ready', data: closedByMe } }}
        context={context}
        notice={null}
        keys={createReleaseKeys(() => undefined)}
      />
    ));
    expect(markup).toContain('Closed by you');
    expect(actions(markup)).toEqual(['payout-release']);
  });
});

describe('the lists and the notice', () => {
  const row = {
    id: ITEM_ID,
    kind: 'DISPUTE_NOT_RECORDED',
    status: 'OPEN' as const,
    difference: usd(0),
    detected_at: '2026-12-20T12:00:00.000Z',
    version: 1,
    payment_id: PAYMENT_ID as string | null,
    payout_id: PAYOUT_ID as string | null,
    payee_organization_id: null,
    unreadable_events: [] as {
      event_id: string;
      event_type: string;
      provider_account: string;
      payee_organization_id: string | null;
    }[],
    unreadable_events_total: 0,
    provider_record: null,
  };

  it('names the record to look up at the provider and the reported amount, only when a report did', () => {
    const shown = (provider_record: unknown) =>
      show(() => (
        <ItemTable
          data={{ items: [{ ...row, provider_record: provider_record as null }], truncated: false }}
        />
      )).replace(/<!-- -->/g, '');
    const at = '2026-12-20T09:30:00.000Z';
    const full = shown({ reference: 'acct_a1/re_b2', amount: usd(1250), occurred_at: at });
    expect(full).toContain('<code>re_b2</code>, in the company account <code>acct_a1</code>');
    expect(full).toContain('Reported amount: $12.50. Reported for Dec 20, 2026, 3:30 AM CST.');
    expect(shown({ reference: 'plain', amount: null, occurred_at: at })).toContain(
      'Look up at the provider: <code>plain</code>. It names no amount.',
    );
    // what came after the report that opened the item: nobody states how it ended without having read it
    const later = { count: 1, outcome: 'CONFIRMED', amount: usd(6000), occurred_at: at };
    const again = { reference: 'plain', amount: usd(5000), occurred_at: at };
    expect(shown({ ...again, later })).toContain(
      'Another report about it came since. It says that it went through: $60.00.',
    );
    expect(
      shown({ ...again, later: { ...later, count: 3, outcome: 'DECLINED', amount: null } }),
    ).toContain(
      '3 more reports about it came since. The newest one says that it did not go through, and names no amount.',
    );
    expect(shown(again)).not.toContain('came since');
    const nameless = shown({ reference: null, amount: null, occurred_at: at });
    expect(nameless).toContain('names no record');
    expect(nameless).toContain('Search at the provider by the time.');
    expect(shown({ reference: null, amount: usd(1250), occurred_at: at })).toContain(
      'Search at the provider by the amount and the time.',
    );
    expect(full).not.toContain('Search at the provider');
    // no report, or an API that does not send the field yet
    for (const none of [null, undefined]) expect(shown(none)).not.toContain('at the provider');
  });

  it('links each item to its payment and payout, and says when it has neither', () => {
    const markup = show(() => (
      <ItemTable
        data={{
          items: [
            row,
            { ...row, id: READ_ID, kind: 'UNMATCHED_CAPTURE', payment_id: null, payout_id: null },
            { ...row, id: PAYMENT_ID, kind: 'NEW' },
          ],
          truncated: true,
        }}
      />
    ));
    expect(markup).toContain(`href="/ops/payments/${PAYMENT_ID}"`);
    expect(markup).toContain(`href="/ops/payments/payouts/${PAYOUT_ID}"`);
    expect(markup).toContain('A charge was reported that matches no payment');
    expect(markup.match(/Tied to no payment/g)).toHaveLength(1);
    expect(markup).toContain('Another kind of item (NEW)');
    expect(markup).toContain('data-testid="open-items-truncated"');
  });

  it('each item has its short reference, and the page says how many are shown while more are open', () => {
    const shown = (rest: { truncated: boolean; next_after?: string | null }) =>
      show(() => <ItemTable data={{ items: [{ ...row, id: READ_ID }], ...rest }} />).replace(
        /<!-- -->/g,
        '',
      );
    const more = shown({ truncated: true, next_after: READ_ID });
    expect(more).toContain(`(item ${READ_ID.slice(0, 8)})`);
    expect(more).toContain('The oldest 1 are shown, and more are open. Press “Show more items”');
    // an older server has no next page to ask for
    expect(shown({ truncated: true })).toContain('the oldest are listed first');
    expect(shown({ truncated: false, next_after: null })).not.toContain('open-items-truncated');
  });

  const unmatched = { ...row, kind: 'UNMATCHED_REFUND', payment_id: null, payout_id: null };
  const table = (item: typeof row, mayClose: boolean) =>
    show(() => <ItemTable data={{ items: [item], truncated: false }} mayClose={mayClose} />);

  it('an unmatched report says where it is closed, or that this account cannot', () => {
    expect(table(unmatched, true)).toContain('Close it below');
    expect(table(unmatched, false)).toContain('Your account can see it, but not close it');
    for (const may of [true, false]) {
      expect(table(unmatched, may)).not.toContain('commerce lead');
      // an item of another kind has no command here, whoever looks
      expect(table({ ...unmatched, kind: 'DISPUTE_OPENED' }, may)).toContain('commerce lead');
    }
  });

  it('closing one asks for a reason and says what to check first; a dispute warns about the payout', () => {
    const form = (kind: string) =>
      show((context) => <CloseUnmatchedForm context={context} item={{ ...unmatched, kind }} />);
    expect(actions(form('UNMATCHED_REFUND'))).toEqual([`close-${ITEM_ID}`]);
    expect(form('UNMATCHED_REFUND')).toContain('Reason (required)');
    expect(form('UNMATCHED_REFUND')).not.toContain('sends no payout at all');
    expect(form('UNMATCHED_DISPUTE')).toContain('sends no payout at all while this item is open');
  });

  it('each step that ends an item names that item in short words, and the text above says which it is', () => {
    const OTHER_ID = '99999999-9999-4999-8999-999999999999';
    const statement = {
      id: OPERATION_ID,
      finding: 'EXTRA_MONEY_CAME_BACK',
      stated_at: '2026-12-21T10:00:00.000Z',
      stands: true,
    };
    // two alike: their titles are the same, so only the number tells their buttons apart
    const both = (outside: object) =>
      [ITEM_ID, OTHER_ID].map((id) =>
        item({ id, kind: 'PROVIDER_CALL_MISMATCH', difference: usd(1250), ...outside }),
      );
    const steps = (markup: string) =>
      markup
        .split('data-action="')
        .slice(1)
        .map((panel) => {
          const [above = '', words] = panel.split(/<button type="button"(?: disabled="")?>/);
          return { id: panel.split('"')[0] ?? '', above, words: words?.split('</button>')[0] };
        })
        .filter(({ id }) => id.endsWith(ITEM_ID) || id.endsWith(OTHER_ID));
    const cases: [object, string[]][] = [
      [{}, ['Close item #']],
      [{ outside: { statement: null } }, ['State how item # ended']],
      [{ outside: { statement: { ...statement, stands: false } } }, ['State how item # ended']],
      [
        { outside: { statement } },
        ['Confirm and close item #', 'Take back the statement on item #'],
      ],
    ];
    for (const [outside, words] of cases) {
      const items = both(outside);
      const named = [ITEM_ID, OTHER_ID].flatMap((id) =>
        words.map((step) => `Review and confirm: ${step.replace('#', id.slice(0, 8))}`),
      );
      for (const markup of [
        paymentPage(payment({ state: 'CAPTURED', reconciliation_items: items })),
        show((context) =>
          items.map((one) => (
            <CloseUnmatchedForm
              key={one.id}
              context={context}
              item={{ ...unmatched, ...one, payment_id: null, payout_id: null }}
            />
          )),
        ),
      ]) {
        const shown = steps(markup);
        expect(shown.map((step) => step.words)).toEqual(named);
        for (const { id, above } of shown) {
          expect(above.replaceAll('<!-- -->', '')).toContain(`Item ${id.slice(-36, -28)}`);
        }
      }
    }
  });

  it('reports nobody could read are listed by number, type and account, and closed here', () => {
    const item = {
      ...unmatched,
      kind: 'UNREADABLE_PROVIDER_EVENT',
      unreadable_events: [
        {
          event_id: 'evt_1',
          event_type: 'charge.dispute.created',
          provider_account: 'acct_1',
          payee_organization_id: COMPANY_ID,
        },
        {
          event_id: 'evt_2',
          event_type: 'refund.updated',
          provider_account: 'acct_2',
          payee_organization_id: null,
        },
      ],
      unreadable_events_total: 37,
    };
    expect(table(item, true)).toContain('Close it below');
    const form = (one: typeof item) =>
      show((context) => <CloseUnmatchedForm context={context} item={one} />);
    for (const text of ['evt_1', 'charge.dispute.created', 'acct_1', 'does not stop a payout']) {
      expect(form(item)).toContain(text);
    }
    // some of them, of how many, with a way to every one; and whose account each is
    const markup = form(item).replace(/<!-- -->/g, '');
    expect(markup).toContain('2 of 37 reports shown.');
    expect(markup).toContain('Show every report</button>');
    expect(markup).toContain(`/ops/credentials/companies/${COMPANY_ID}`);
    expect(markup).toContain('the account’s name at the provider shows which company it is');
    expect(form({ ...item, unreadable_events_total: 2 })).not.toContain(
      'Show every report</button>',
    );
    // an API older than this screen does not send the fields
    const older = {
      ...item,
      unreadable_events: undefined,
      unreadable_events_total: undefined,
    } as unknown as typeof item;
    expect(form(older)).not.toContain('evt_1');
  });

  it('a refused payout lists each condition in words', () => {
    const markup = show(() => (
      <PaymentNotice
        refusal={{
          id: 'payout_not_eligible',
          effect: 'refetch',
          reference: 'corr-1',
          reasons: ['CLAIM_OPEN', 'SIGNOFF_MISSING'],
          settled: true,
        }}
      />
    ));
    expect(markup).toContain('A claim about this work is open.');
    expect(markup).toContain('The customer has not signed off the work.');
    expect(markup).toContain('corr-1');
  });

  it('shows no provider reference, and no whole identifier of a person or a company', () => {
    const data = payment();
    const text = paymentPage(data).replace(/<[^>]+>/g, ' ');
    for (const id of [data.payer_user_id, data.payee_organization_id, data.work_order_id]) {
      expect(text).not.toContain(id);
    }
  });
});

describe('a lost customer record or company account (section 4c)', () => {
  const unclear = item({
    kind: 'PROVIDER_OUTCOME_UNKNOWN',
    about: 'CUSTOMER_RECORD',
    version: 2,
  });
  const created = payment({
    state: 'CREATED',
    authorizations: [],
    reconciliation_items: [unclear],
  });

  it('on the payment: only looking is offered at first, beside closing, and it says that none proves nothing', () => {
    const markup = paymentPage(created);
    expect(actions(markup)).toEqual([`look-${ITEM_ID}`, `close-${ITEM_ID}`]);
    expect(markup).toContain('If none is found, that does not prove that none was made.');
    expect(markup).toContain('The answer about a customer record was lost');
    expect(markup).toContain('Send it again first');
    const reader = paymentPage(created, { permissions: ['payment.staff-read', 'payee.onboard'] });
    expect(actions(reader)).toEqual([]);
    expect(reader).toContain('data-testid="not-your-action"');
  });

  it('once the customer has a record, only closing is offered, with words of its own', () => {
    const markup = paymentPage({
      ...created,
      reconciliation_items: [{ ...unclear, record_held: true }],
    });
    expect(actions(markup)).toEqual([`close-${ITEM_ID}`]);
    expect(markup).toContain('Nothing waits for the older request');
    expect(markup).not.toContain('Send it again first');
  });

  it('another unclear item of a payment keeps its own way', () => {
    const asked = payment({
      state: 'CAPTURE_PENDING',
      reconciliation_items: [{ ...unclear, about: 'PAYMENT' }],
      intents: [intent({ reconciliation_item_id: ITEM_ID })],
    });
    expect(actions(paymentPage(asked))).toEqual([`ask-${OPERATION_ID}`]);
  });

  it('a record lost on a payment that has an older request gets its buttons too (G-OPSW-008-8)', () => {
    const later = payment({
      state: 'AUTH_FAILED',
      reconciliation_items: [unclear],
      intents: [intent({ command: 'AuthorizePayment', resolution: 'APPLIED' })],
    });
    expect(actions(paymentPage(later))).toEqual([`look-${ITEM_ID}`, `close-${ITEM_ID}`]);
    // and nothing is guessed about an item that is not about one
    const other = payment({
      state: 'CREATED',
      reconciliation_items: [{ ...unclear, about: 'PAYMENT' }],
    });
    expect(actions(paymentPage(other))).toEqual([`close-${ITEM_ID}`]);
  });

  const listed = (kind: string) => ({
    id: ITEM_ID,
    kind,
    status: 'OPEN' as const,
    difference: usd(0),
    detected_at: '2026-12-20T12:00:00.000Z',
    version: 1,
    payment_id: null,
    payout_id: null,
    payee_organization_id: COMPANY_ID,
    unreadable_events: [],
    unreadable_events_total: 0,
    provider_record: null,
  });
  const company = (kind: string, mayOnboard: boolean, mayClose: boolean, held = false) =>
    show((context) => (
      <CompanyItem
        item={{ ...listed(kind), record_held: held }}
        companyId={COMPANY_ID}
        only
        context={context}
        mayOnboard={mayOnboard}
        mayClose={mayClose}
        onRecorded={() => ''}
      />
    ));

  it('on the list: the company is named, and each key shows its own actions', () => {
    const both = company('PROVIDER_OUTCOME_UNKNOWN', true, true);
    expect(actions(both)).toEqual([`look-${ITEM_ID}`, `close-${ITEM_ID}`]);
    expect(both).toContain(COMPANY_ID);
    // the same short reference as its row on the list
    expect(both.replace(/<!-- -->/g, '')).toContain(
      `company ${COMPANY_ID.slice(0, 8)} (item ${ITEM_ID.slice(0, 8)}), opened`,
    );
    expect(both).not.toContain('data-testid="not-your-action"');
    const onboard = company('PROVIDER_OUTCOME_UNKNOWN', true, false);
    expect(actions(onboard)).toEqual([`look-${ITEM_ID}`]);
    expect(onboard).toContain('data-testid="not-your-action"');
    expect(actions(company('PROVIDER_OUTCOME_UNKNOWN', false, true))).toEqual([`close-${ITEM_ID}`]);
  });

  it('once the company has its account, only closing is offered, with words of its own', () => {
    const markup = company('PROVIDER_OUTCOME_UNKNOWN', true, true, true);
    expect(actions(markup)).toEqual([`close-${ITEM_ID}`]);
    expect(markup).toContain('Nothing waits for the older request');
    expect(markup).not.toContain('23 hours');
    expect(markup).not.toContain('data-testid="not-your-action"');
  });

  it('two answers about a company are never looked for again, and go to the commerce lead', () => {
    const markup = company('PROVIDER_ANSWER_CONFLICT', true, true);
    expect(actions(markup)).toEqual([`close-${ITEM_ID}`]);
    expect(markup).toContain('tell the commerce lead');
    expect(markup).not.toContain('payout again');
  });

  it('the table says which company, and where to handle it', () => {
    const table = (mayClose: boolean, mayOnboard: boolean, kind = 'PROVIDER_OUTCOME_UNKNOWN') =>
      show(() => (
        <ItemTable
          data={{ items: [listed(kind)], truncated: false }}
          mayClose={mayClose}
          mayOnboard={mayOnboard}
        />
      ));
    expect(table(false, true)).toContain('The answer about a company’s account was lost');
    expect(table(false, true)).toContain(`About company ${COMPANY_ID.slice(0, 8)}`);
    expect(table(false, true)).toContain('Handle it below');
    expect(table(false, false)).toContain('not handle it');
    expect(table(false, true, 'PROVIDER_ANSWER_CONFLICT')).toContain('not handle it');
  });
});
