import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OPERATION_ID,
  PERSON_ID,
  READ_ID,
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
import { holdGoneWords, pendingHoldWords, reportedWords } from './read-actions';

/**
 * The check and the confirmation of a charge and of a wrong hold on the payment's page (FIX-OPSW-008).
 * Which case offers which is the table of `read-offer.test.ts`; what is sent is proved in the browser
 * suite (`e2e/specs/provider-reads.spec.ts`).
 */
const noop = (): void => undefined;

function page(
  data: StaffPaymentResponse,
  permissions: readonly string[] = ['payment.reconcile'],
  /** The read that was shown when this person asked for a new one; `none` when there was none. */
  asked?: string,
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  if (asked !== undefined) {
    services.drafts.set(`${paymentScope(data.id)}:read-asked:${OPERATION_ID}`, asked);
  }
  const context: PaymentContext = {
    deps: { drafts: services.drafts } as unknown as PaymentDeps,
    onDone: noop,
    onRefetch: noop,
    onBlock: noop,
    onNotice: noop,
  };
  const keys = createReleaseKeys(() => ({
    getItem: () => null,
    setItem: noop,
    removeItem: noop,
  }));
  return render(
    services,
    <ShellContext.Provider value={{ userId: PERSON_ID, staleLists: undefined, permissions }}>
      <PaymentBody payment={data} context={context} notice={null} keys={keys} />
    </ShellContext.Provider>,
  );
}

const closed = (
  kind: 'charge' | 'hold',
  found: NonNullable<PaymentIntent['provider_read']>['found'] | null,
  overrides: Partial<PaymentIntent> = {},
): StaffPaymentResponse =>
  payment({
    state: kind === 'charge' ? 'CAPTURE_PENDING' : 'AUTHORIZATION_PENDING',
    intents: [
      intent({
        command: kind === 'charge' ? 'CapturePayment' : 'AuthorizePayment',
        resolution: 'RECONCILIATION',
        resolved_at: '2026-12-20T11:05:00.000Z',
        provider_answer:
          kind === 'charge'
            ? { status: 'DECLINED', amount: null, needs_confirmation: false }
            : { status: 'CONFIRMED', amount: usd(28000), needs_confirmation: false },
        provider_read:
          found === null ? null : { id: READ_ID, found, read_at: '2026-12-21T09:30:00.000Z' },
        ...overrides,
      }),
    ],
  });
const actions = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] ?? '');
const textOf = (markup: string, testId: string): string =>
  new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`).exec(markup)?.[1] ?? 'not on the page';

describe('reading a charge and a hold at the provider', () => {
  it.each([
    ['charge', 'SUCCEEDED', 'DECLINED'],
    ['hold', 'DECLINED', 'SUCCEEDED'],
  ] as const)('a %s: checked first, confirmed only on a read that shows %s', (kind, yes, no) => {
    const check = `${kind}-check-${OPERATION_ID}`;
    const unread = page(closed(kind, null));
    expect(actions(unread)).toEqual([check]);
    expect(textOf(unread, `${kind}-read-${OPERATION_ID}`)).toContain('No staff member has asked');
    for (const found of [no, 'NOTHING'] as const) {
      // a charge whose hold is gone has a confirmation of its own, below
      if (kind === 'charge' && found === 'DECLINED') continue;
      expect(actions(page(closed(kind, found)))).toEqual([check]);
    }
    const shown = page(closed(kind, yes));
    expect(actions(shown)).toEqual([`${kind}-confirm-${OPERATION_ID}`, check]);
    expect(textOf(shown, `${kind}-found-${OPERATION_ID}`)).toMatch(/^Asked .*2026/);
  });

  it('the card is not charged again beside a read that shows the charge as made', () => {
    const everything = ['payment.reconcile', 'payment.refund', 'payment.capture'];
    const check = `charge-check-${OPERATION_ID}`;
    for (const found of [null, 'NOTHING'] as const) {
      expect(actions(page(closed('charge', found), everything))).toEqual([
        check,
        'payment-charge-again',
      ]);
    }
    // the hold is gone: there is nothing left to charge
    expect(actions(page(closed('charge', 'DECLINED'), everything))).toEqual([
      `charge-hold-confirm-${OPERATION_ID}`,
      check,
    ]);
    const made = closed('charge', 'SUCCEEDED');
    expect(actions(page(made, everything))).toEqual([`charge-confirm-${OPERATION_ID}`, check]);
    // hidden from a person who may charge and not confirm, too: the page says that something is missing
    const charger = page(made, ['payment.capture']);
    expect(actions(charger)).toEqual([]);
    expect(charger).toContain('not-your-action');
    // and a person who may ask and not charge is told so while the card could be charged again
    const asker = page(closed('charge', null));
    expect(actions(asker)).toEqual([check]);
    expect(asker).toContain('not-your-action');
  });

  it.each([
    ['charge', 'SUCCEEDED'],
    ['hold', 'DECLINED'],
  ] as const)('a %s: once asked again, the older read is not confirmed', (kind, yes) => {
    const check = `${kind}-check-${OPERATION_ID}`;
    const line = `${kind}-read-${OPERATION_ID}`;
    const held = page(closed(kind, yes), undefined, READ_ID);
    expect(actions(held)).toEqual([check]);
    expect(textOf(held, line)).toMatch(/not here yet.*older answer, from .*2026/);
    // the first question: there is no older one to name
    const first = textOf(page(closed(kind, null), undefined, 'none'), line);
    expect(first).toContain('not here yet');
    expect(first).not.toContain('older');
    // another read than the one shown then: it is the answer
    const newer = page(closed(kind, yes), undefined, 'none');
    expect(actions(newer)).toEqual([`${kind}-confirm-${OPERATION_ID}`, check]);
    expect(textOf(newer, line)).toMatch(/^Asked /);
  });

  it('a read that settles nothing says so, and is never written as done', () => {
    const line = (kind: 'charge' | 'hold', found: 'DECLINED' | 'NOTHING') =>
      textOf(page(closed(kind, found)), `${kind}-read-${OPERATION_ID}`);
    expect(line('charge', 'NOTHING')).toContain('That is no proof that the card was not charged');
    expect(line('charge', 'DECLINED')).toContain('so the card was not charged');
    expect(line('hold', 'NOTHING')).toContain('did not show that the hold is gone');
  });

  it('without the permission there is no button, and the page says that some are missing', () => {
    const markup = page(closed('charge', 'SUCCEEDED'), []);
    expect(actions(markup)).toEqual([]);
    expect(markup).toContain('not-your-action');
    expect(page(closed('charge', 'SUCCEEDED'))).not.toContain('not-your-action');
  });

  it('an open request keeps its one question, shows what a read found, and can be confirmed', () => {
    const open: Partial<PaymentIntent> = {
      resolution: null,
      resolved_at: null,
      provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
    };
    const markup = page(closed('charge', 'SUCCEEDED', open));
    expect(actions(markup).sort()).toEqual([
      `ask-${OPERATION_ID}`,
      `charge-confirm-${OPERATION_ID}`,
    ]);
    expect(textOf(page(closed('charge', 'NOTHING', open)), 'provider-read')).toContain('no proof');
    // asked again: the older read is named as older and is not confirmed until a newer one is shown
    const held = page(closed('charge', 'SUCCEEDED', open), undefined, READ_ID);
    expect(actions(held)).toEqual([`ask-${OPERATION_ID}`]);
    expect(textOf(held, 'provider-read')).toMatch(/not here yet.*older answer, from .*2026/);
  });

  it('a charge whose hold is gone: ending the payment is offered, never recording a charge (G-COM-005-14)', () => {
    const markup = page(closed('charge', 'DECLINED'));
    expect(actions(markup)).toContain(`charge-hold-confirm-${OPERATION_ID}`);
    expect(actions(markup)).not.toContain(`charge-confirm-${OPERATION_ID}`);
    expect(textOf(markup, `charge-hold-found-${OPERATION_ID}`)).toContain('was not charged');
    expect(actions(page(closed('charge', 'SUCCEEDED')))).not.toContain(
      `charge-hold-confirm-${OPERATION_ID}`,
    );
  });

  it('a charge whose amount cannot be read is shown, and says so instead of an amount', () => {
    const markup = page(
      closed('charge', 'SUCCEEDED', { amount: { amount_minor: 1.5, currency: 'USD' } }),
    );
    expect(textOf(markup, `charge-found-${OPERATION_ID}`)).not.toContain('$');
  });

  describe('one of two holds of a payment (ADR-0023 RH-14)', () => {
    const first = intent({
      command: 'AuthorizePayment',
      resolution: 'APPLIED',
      asked_at: '2026-12-20T10:00:00.000Z',
    });
    const newer = intent({
      operation_id: 'newer',
      command: 'AdjustAuthorization',
      replaces_hold: true,
      resolution: 'APPLIED',
    });
    const read = { id: READ_ID, found: 'DECLINED', read_at: '2026-12-21T09:30:00.000Z' } as const;
    const reported = (
      shown: 'GONE' | 'HELD' | 'CHARGED',
      overrides: Partial<StaffPaymentResponse> = {},
    ) =>
      payment({
        intents: [{ ...first, provider_read: read }, newer],
        reported_charge: {
          operation_id: OPERATION_ID,
          read_by_user_id: 'somebody-else',
          shown,
          charged_amount: shown === 'CHARGED' ? usd(30000) : null,
        },
        ...overrides,
      });
    const effect = (data: StaffPaymentResponse) => reportedWords(data, first, '$300.00').effect;

    it('says what becomes of the other hold, and never that the payment has none', () => {
      const gone = effect(reported('GONE'));
      expect(gone).toContain('The newer hold can be charged again when the work is completed.');
      expect(gone).not.toContain('goes on without a hold');
      expect(effect(reported('HELD'))).toContain('must still be freed at the provider');
      expect(effect(reported('CHARGED'))).toContain(
        'Fixora then asks the provider to free every other hold of this payment, and never charges one.',
      );
      // a payment with one hold ends when that hold is gone
      const one = { ...reported('GONE'), intents: [first] };
      expect(effect(one)).toContain('ends without a charge');
    });

    it('after the charge: a false word leaves it as it is, and a second charge goes to the lead', () => {
      const charged = {
        state: 'CAPTURED',
        capture: { id: 'capture', amount: usd(30000), captured_at: '2026-12-21T09:00:00.000Z' },
      } as const;
      expect(effect(reported('GONE', charged))).toContain('for this payment stays as it is');
      const twice = page(reported('CHARGED', charged));
      expect(actions(twice)).not.toContain(`reported-confirm-${OPERATION_ID}`);
      expect(twice).toContain('Tell the commerce lead now');
    });

    describe('one request made several holds (ADR-0023 RH-16)', () => {
      const request = { ...newer, resolution: 'RECONCILIATION', provider_read: read } as const;
      const of = (
        shown: 'GONE' | 'CHARGED' | 'HELD',
        left: number,
        overrides: Partial<StaffPaymentResponse> = {},
      ) =>
        payment({
          intents: [first, request],
          reported_charge: {
            operation_id: 'newer',
            read_by_user_id: 'somebody-else',
            shown,
            charged_amount: shown === 'CHARGED' ? usd(15000) : null,
            holds_to_settle: left,
          },
          ...overrides,
        });
      const words = (data: StaffPaymentResponse) => reportedWords(data, request, '$300.00');

      it('one is gone: the other one comes next, and after the last one the homeowner asks again', () => {
        expect(words(of('GONE', 2)).effect).toContain('An item about it stays open');
        expect(words(of('GONE', 2)).effect).not.toContain('The payment ends');
        expect(words(of('GONE', 1)).effect).toContain('ask for the new hold again');
        const html = page(of('GONE', 2));
        expect(actions(html)).toContain('reported-confirm-newer');
        expect(html).toContain('Check the next hold with the provider');
      });

      it('one is still on the card: the page says that the next check asks about another one', () => {
        const next = 'The next check asks about another hold of this request';
        expect(page(of('HELD', 2))).toContain(next);
        expect(page(of('HELD', 1))).not.toContain(next);
      });

      it('a first request: the payment ends after the last one', () => {
        const waits = { state: 'AUTHORIZATION_PENDING' } as const;
        expect(words(of('GONE', 1, waits)).effect).toContain('the payment ends without a charge');
      });

      it('less was charged than approved: both amounts are on the page before anybody confirms', () => {
        const { found, effect } = words(of('CHARGED', 2));
        expect(found).toContain('$150.00');
        expect(found).toContain('less than the approved $300.00');
        expect(effect).toContain('it is checked next');
        expect(page(of('CHARGED', 2))).toContain('less than the approved');
      });
    });

    it('a new hold of another amount that is gone does not end the payment', () => {
      const html = page(
        payment({
          intents: [
            first,
            {
              ...newer,
              resolution: 'RECONCILIATION',
              reconciliation_item_id: 'refused',
              provider_answer: {
                status: 'CONFIRMED',
                amount: usd(28000),
                needs_confirmation: false,
              },
              provider_read: read,
            },
          ],
          reconciliation_items: [item({ id: 'refused', kind: 'PROVIDER_FACT_REFUSED' })],
        }),
      );
      expect(actions(html)).toContain('hold-confirm-newer');
      expect(holdGoneWords(newer).effect).toContain('ask for the new hold again');
      expect(holdGoneWords(newer).effect).not.toContain('ends this payment');
      expect(holdGoneWords(first).effect).toContain('ends this payment');
    });
  });
});

describe('a request that the provider answered with "pending" (G-COM-002-16)', () => {
  const pending = (
    command: 'AdjustAuthorization' | 'RefundPayment',
    found: NonNullable<PaymentIntent['provider_read']>['found'] | null,
  ): StaffPaymentResponse => {
    const back = refund({});
    return payment({
      state: command === 'RefundPayment' ? 'CAPTURED' : 'AUTHORIZED',
      refunds: command === 'RefundPayment' ? [back] : [],
      intents: [
        intent({
          command,
          refund_id: command === 'RefundPayment' ? back.id : null,
          provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
          provider_read:
            found === null ? null : { id: READ_ID, found, read_at: '2026-12-21T09:30:00.000Z' },
        }),
      ],
    });
  };
  const line = (markup: string) => textOf(markup, `pending-${OPERATION_ID}`);

  it.each(['AdjustAuthorization', 'RefundPayment'] as const)(
    '%s: the page says since when it is pending and when it was last asked, and offers the question',
    (command) => {
      const unread = page(pending(command, null));
      expect(line(unread)).toMatch(
        /Pending at the provider since .*2026.*No staff member has asked/,
      );
      expect(actions(unread)).toEqual([`ask-${OPERATION_ID}`]);
      const read = page(pending(command, 'NOTHING'));
      expect(line(read)).toMatch(/The provider was last asked .*2026/);
      expect(actions(read)).toEqual([`ask-${OPERATION_ID}`]);
      expect(textOf(read, 'provider-read')).toContain('Ask again later');
      // settled: it is not pending any more
      const done = pending(command, 'SUCCEEDED');
      const settled = {
        ...done,
        intents: done.intents.map((i) => ({ ...i, resolution: 'APPLIED' as const })),
      };
      expect(line(page(settled))).toBe('not on the page');
    },
  );

  it('a raise that the hold shows is confirmed, and not once it was asked again', () => {
    const shown = page(pending('AdjustAuthorization', 'SUCCEEDED'));
    expect(actions(shown)).toEqual([`ask-${OPERATION_ID}`, `raise-confirm-${OPERATION_ID}`]);
    expect(textOf(shown, `raise-found-${OPERATION_ID}`)).toContain('now keeps exactly $300.00');
    // asked again, the older answer is not confirmed any more
    expect(actions(page(pending('AdjustAuthorization', 'SUCCEEDED'), undefined, READ_ID))).toEqual([
      `ask-${OPERATION_ID}`,
    ]);
  });

  it('a refund that is shown as failed is confirmed, and the page says that no money arrived', () => {
    const data = pending('RefundPayment', 'DECLINED');
    const id = data.refunds[0]?.id ?? '';
    const shown = page(data);
    expect(actions(shown)).toEqual([`ask-${OPERATION_ID}`, `refund-not-paid-${id}`]);
    expect(textOf(shown, `refund-found-${id}`)).toContain('The customer did not get the money');
  });
});

describe('a hold that the provider answered with "pending" (G-COM-005-44)', () => {
  type Shown = 'MADE' | 'CANCELED' | 'UNFINISHED';
  const waiting = (isNew: boolean, shownAs: Shown | undefined): StaffPaymentResponse =>
    payment({
      state: isNew ? 'AUTHORIZED' : 'AUTHORIZATION_PENDING',
      ...(isNew ? {} : { authorizations: [] }),
      intents: [
        intent({
          command: isNew ? 'AdjustAuthorization' : 'AuthorizePayment',
          ...(isNew ? { replaces_hold: true } : {}),
          provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
          provider_read:
            shownAs === undefined
              ? null
              : {
                  id: READ_ID,
                  found: shownAs === 'MADE' ? 'NOTHING' : 'DECLINED',
                  read_at: '2026-12-21T09:30:00.000Z',
                  hold_shown: shownAs,
                },
        }),
      ],
    });

  it.each([
    [false, 'MADE', 'showed the hold on the card, with exactly $300.00', 'can be charged when'],
    [true, 'MADE', 'showed the hold on the card, with exactly $300.00', 'free the earlier hold'],
    [false, 'CANCELED', 'showed the hold as cancelled', 'ends this payment without a hold'],
    [true, 'CANCELED', 'showed the hold as cancelled', 'ask for the new hold again'],
    [false, 'UNFINISHED', 'was never completed', 'ends this payment without a hold'],
    [true, 'UNFINISHED', 'was never completed', 'ask for the new hold again'],
  ] as const)(
    'new hold: %s, %s: said plainly, and one person confirms it',
    (isNew, as, found, next) => {
      expect(actions(page(waiting(isNew, undefined)))).toEqual([`ask-${OPERATION_ID}`]);
      const shown = page(waiting(isNew, as));
      expect(actions(shown)).toEqual([`ask-${OPERATION_ID}`, `hold-confirm-${OPERATION_ID}`]);
      const said = textOf(shown, `hold-found-${OPERATION_ID}`);
      expect(said).toContain(found);
      const [request] = waiting(isNew, as).intents;
      if (request === undefined) throw new Error('no request');
      expect(pendingHoldWords(request, as, '$300.00').effect).toContain(next);
      expect(shown).not.toContain('the provider held another amount');
      // asked again, the older answer is not confirmed any more
      expect(actions(page(waiting(isNew, as), undefined, READ_ID))).toEqual([
        `ask-${OPERATION_ID}`,
      ]);
    },
  );

  it('nothing about a refused hold claims that a card was declined or money moved', () => {
    for (const as of ['CANCELED', 'UNFINISHED'] as const) {
      const [request] = waiting(false, as).intents;
      if (request === undefined) throw new Error('no request');
      const words = pendingHoldWords(request, as, '$300.00');
      expect(`${words.found} ${words.effect} ${words.applied}`).not.toMatch(/declined|refund/i);
      expect(words.found).toContain('nothing was charged');
    }
  });
});
