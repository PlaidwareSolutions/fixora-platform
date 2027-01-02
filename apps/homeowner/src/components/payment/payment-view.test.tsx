import { type ReactElement, type ReactNode, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PAY, WO, paymentBody, scopeBody } from '../../lib/payment/fixtures.test-support';
import { COMMAND_WORDS } from '../../lib/payment/commands';
import type { EntryResult } from '../../lib/payment/entry';
import {
  type NewHoldView,
  type PaymentView,
  parseAuthorizedScope,
  parsePayment,
} from '../../lib/payment/read';
import {
  BEING_PREPARED,
  NEW_HOLD_WORDS,
  RAISE_COPY,
  MAY_HAVE_RUN_OUT_COPY,
  RAN_OUT_BESIDE_COPY,
  RAN_OUT_COPY,
  STATUS_COPY,
  UNFINISHED_COPY,
} from '../../lib/payment/status';
import { render, testServices } from '../../lib/test-services';
import { EntryUnavailable, PROVIDER_ENTRY_WORDS, PaymentEntry } from './payment-entry';
import { PaymentLink } from './payment-link';
import {
  HoldRaiseSection,
  NoticeView,
  DraftWording,
  OfferSection,
  RETURN_WORDS,
  ScopeSection,
  PaymentUnreadable,
  StaleNote,
  StatusSection,
  StepUp,
  ChargeDifferenceSection,
  PastPaymentSection,
  UnfinishedChargeSection,
} from './payment-view';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;
const view = (o: Parameters<typeof paymentBody>[0]): PaymentView => {
  const answer = parsePayment(paymentBody(o), PAY, WO);
  if (answer.kind !== 'payment') throw new Error('fixture unreadable');
  return answer.view;
};
const scope = (options?: Parameters<typeof scopeBody>[0]) => {
  const answer = parseAuthorizedScope(scopeBody(options), WO);
  if (answer.kind !== 'scope') throw new Error('fixture unreadable');
  return answer.view;
};

/** Expands function components and walks the element tree for the element with this test id. */
function find(node: ReactNode, testId: string): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const hit = find(child, testId);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === 'function') {
    return find((element.type as (p: unknown) => ReactNode)(element.props), testId);
  }
  if (element.props['data-testid'] === testId) return element;
  return find(element.props.children as ReactNode, testId);
}

const target = { paymentId: PAY, version: 1 };

describe('FIX-HO-013 D-4: what is being authorized', () => {
  it('the scope words and the technician-confirmed price, each line and the total, formatted', () => {
    const html = renderToStaticMarkup(<ScopeSection scope={scope()} />);
    expect(html).toContain('Clear the condensate line');
    expect(html).toContain('$125.00');
    expect(html).toContain('$60.50');
    expect(html).toContain('$185.50');
    expect(html.indexOf('Labor')).toBeLessThan(html.indexOf('Materials'));
  });

  it('no current version or no price: nothing to authorize, no amount', () => {
    const none = renderToStaticMarkup(<ScopeSection scope={scope({ current: false })} />);
    expect(none).toContain('data-testid="payment-no-scope"');
    const unpriced = renderToStaticMarkup(<ScopeSection scope={scope({ priced: false })} />);
    expect(unpriced).toContain('data-testid="payment-no-price"');
    expect(unpriced).not.toContain('$');
  });

  it('OD-W6-12: the draft wording ends with the placeholder mark', () => {
    expect(renderToStaticMarkup(<DraftWording />)).toBe(
      `<p class="help">${BEING_PREPARED} <small class="placeholder" data-status="not-for-release" data-testid="payment-not-for-release">${PLACEHOLDER}</small></p>`,
    );
  });
});

describe('FIX-COM-005 box 4: the charge for work that was not completed', () => {
  const charged = (minor: number, what?: string) =>
    view({ state: 'CAPTURED', capture: minor, unfinished: { minor, for: what ?? 'WORK' } });

  it('says how much, what for, why, and how to object through support', () => {
    for (const [what, words] of Object.entries(UNFINISHED_COPY.chargedFor)) {
      const html = renderToStaticMarkup(<UnfinishedChargeSection payment={charged(4050, what)} />);
      expect(html).toContain('$40.50');
      expect(html).toContain(words);
      expect(html).toContain('ended after it was started and before it was completed');
      expect(html).toContain('If you do not agree with this charge');
      expect(html).toContain('href="/support"');
      // the page's own status says whether the card was charged
      expect(html).not.toContain('payment-unfinished-state');
    }
  });

  it('standing alone it also says what became of the charge, and lists its refunds', () => {
    const pending = view({
      state: 'CAPTURE_PENDING',
      requests: ['WAITING'],
      unfinished: { minor: 4050 },
    });
    const waiting = renderToStaticMarkup(<UnfinishedChargeSection payment={pending} standalone />);
    expect(waiting).toContain(STATUS_COPY.CAPTURE_PENDING.title);
    expect(waiting).not.toContain(STATUS_COPY.CAPTURED.title);
    const back = view({
      state: 'REFUNDED',
      capture: 4050,
      refunds: [{ minor: 4050, completed: true }],
      unfinished: { minor: 4050 },
    });
    const html = renderToStaticMarkup(<UnfinishedChargeSection payment={back} standalone />);
    expect(html).toContain(STATUS_COPY.REFUNDED.title);
    expect(html).toContain('data-testid="payment-refund"');
  });

  it('a decided charge on its way is never told as a charge of the whole hold', () => {
    expect(STATUS_COPY.CAPTURE_PENDING.text).not.toContain('held amount');
  });

  it('a decided charge that a person has: checked, with no amount and no answer awaited', () => {
    const payment = view({ state: 'CAPTURE_PENDING', holds: [12550], requests: ['RESOLVED'] });
    const alone = renderToStaticMarkup(<PastPaymentSection payment={payment} />);
    const status = renderToStaticMarkup(
      <StatusSection payment={payment} stale={false} onRetry={() => undefined} />,
    );
    for (const html of [alone, status]) {
      expect(html).toContain('A person at Fixora is checking this payment');
      expect(html).toContain('Fixora has recorded no charge of your card');
      expect(html).toContain('href="/support"');
      expect(html).not.toContain('waiting for its answer');
      expect(html).not.toContain('Fixora decided to charge');
    }
    expect(alone).not.toContain('$');
    // nobody knows whether the card still holds it: only what Fixora recorded is said
    expect(status).toContain('Amount held, as Fixora recorded it');
    expect(status).not.toContain('Held on your card');
    // nothing is promised, support is named
    expect(alone).toContain('Fixora support can tell you the outcome');
    expect(alone).not.toContain('the page shows what Fixora then records');
    expect(status).toContain('the page shows what Fixora then records');
    // beside the page's own status it is not said twice
    expect(renderToStaticMarkup(<UnfinishedChargeSection payment={payment} />)).toBe('');
  });

  it('a charge nobody decided is never told as a decision of Fixora', () => {
    const payment = view({
      state: 'CAPTURED',
      capture: 18550,
      unfinished: { minor: 18550, for: null },
    });
    const html = renderToStaticMarkup(<UnfinishedChargeSection payment={payment} standalone />);
    expect(html).toContain('$185.50');
    expect(html).toContain('Nobody at Fixora decided this charge');
    expect(html).toContain('href="/support"');
    expect(html).toContain(STATUS_COPY.CAPTURED.title);
    expect(html).not.toContain('Fixora decided to charge');
    expect(html).not.toContain('payment-unfinished-for');
  });

  it('G-COM-005-16: once the bank gave it back, or while nobody can tell, no refund is promised', () => {
    const shown = (o: Partial<Parameters<typeof view>[0]>) =>
      renderToStaticMarkup(
        <UnfinishedChargeSection
          payment={view({
            state: 'CAPTURED',
            capture: 18550,
            unfinished: { minor: 18550, for: null },
            ...o,
          })}
        />,
      );
    const promise = 'can refund a part of the charge or all of it';
    for (const bankReturn of [undefined, 0]) {
      const none = shown(bankReturn === undefined ? {} : { bankReturn });
      expect(none).toContain(promise);
      expect(none).not.toContain('payment-bank-return');
    }
    const undecided = shown({ bankReturn: 'undecided' });
    expect(undecided).toContain('the outcome is not clear yet');
    const part = shown({ bankReturn: 700 });
    expect(part).toContain('Given back by your bank');
    expect(part).toContain('$7.00');
    expect(part).toContain('can refund the rest or a part of it');
    const refunds = [{ minor: 17850, completed: true }];
    for (const all of [shown({ bankReturn: 18550 }), shown({ bankReturn: 700, refunds })]) {
      expect(all).toContain('You have all of this charge back.');
      expect(all).not.toContain('can refund');
    }
    // a refund that is only asked for is not back yet
    expect(shown({ bankReturn: 700, refunds: [{ minor: 17850, completed: false }] })).toContain(
      'You have a part of this charge back.',
    );
    for (const html of [undecided, part]) expect(html).not.toContain(promise);
  });

  it('is not there for any other payment', () => {
    const other = view({ state: 'CAPTURED', capture: 4050 });
    expect(renderToStaticMarkup(<UnfinishedChargeSection payment={other} standalone />)).toBe('');
  });
});

describe('FIX-COM-005 box 4: the payment of an ended or earlier job is told in every outcome', () => {
  const past = (o: Parameters<typeof view>[0]) =>
    renderToStaticMarkup(<PastPaymentSection payment={view(o)} />);
  const holds = [18550];

  it('what a person records afterwards takes the place of "is checking"', () => {
    const outcomes: readonly (readonly [Parameters<typeof view>[0], string])[] = [
      [{ state: 'CAPTURED', holds, capture: 12050 }, 'The card provider charged the amount below.'],
      [
        { state: 'CAPTURE_PENDING', holds, requests: ['WAITING'] },
        'Fixora asked the card provider to charge your card and is waiting for its answer.',
      ],
      [{ state: 'AUTH_FAILED', holds }, 'Your card is no longer held for this work'],
      [{ state: 'CREATED', release: 'RELEASED' }, 'Your card is no longer held for this work'],
      [{ state: 'AUTHORIZED', holds }, 'Amount held for work that ended'],
      [{ state: 'AUTHORIZED', holds, release: 'PENDING' }, 'Amount held for work that ended'],
    ];
    for (const [body, words] of outcomes) {
      const html = past(body);
      expect(html, words).toContain(words);
      expect(html, words).toContain('href="/support"');
      expect(html, words).not.toContain('is checking this payment');
      // a card cannot be entered for a job that ended
      expect(html, words).not.toContain('try again with a card');
    }
  });

  it('a charge is shown with its amount and its refunds', () => {
    const refunds = [{ minor: 5000, completed: true }];
    const html = past({ state: 'PARTIALLY_REFUNDED', holds, capture: 12050, refunds });
    expect(html).toContain('$120.50');
    expect(html).toContain('$50.00 refunded');
    expect(html).not.toContain('$185.50');
  });

  it('what is held is told as recorded, and nothing is held once it ended', () => {
    for (const release of [undefined, 'PENDING'] as const) {
      const html = past({ state: 'AUTHORIZED', holds, ...(release && { release }) });
      expect(html).toContain('Amount held, as Fixora recorded it');
      expect(html).toContain('$185.50');
      expect(html).not.toContain('Nothing has been charged');
    }
    expect(past({ state: 'AUTH_FAILED', holds })).not.toContain('$');
  });

  it('a card that was never held is not told', () => {
    expect(past({ state: 'AUTH_FAILED' })).toBe('');
    expect(past({ state: 'CREATED' })).toBe('');
  });
});

describe('G-COM-005-16: what was authorized, what was charged and what is owed back', () => {
  const charged = {
    state: 'PARTIALLY_REFUNDED',
    capture: 20000,
    difference: { reason: 'APPROVED_PRICE', authorized: 18550, owed: 950 },
    refunds: [
      { minor: 500, completed: true },
      { minor: 950, completed: false },
    ],
  } as const;

  it('shows the three amounts of the server, and support', () => {
    const html = renderToStaticMarkup(<ChargeDifferenceSection payment={view(charged)} />);
    expect(html).toContain('data-testid="payment-difference-authorized">$185.50');
    expect(html).toContain('data-testid="payment-difference-charged">$200.00');
    expect(html).toContain('data-testid="payment-difference-owed">$9.50');
    expect(html).toContain('href="/support"');
    // the status beside it lists the refunds
    expect(html).not.toContain('payment-refunds');
  });

  it('of an ended or earlier job it stands alone, with its state and its refunds', () => {
    const html = renderToStaticMarkup(<PastPaymentSection payment={view(charged)} />);
    expect(html).toContain(STATUS_COPY.PARTIALLY_REFUNDED.title);
    expect(html).toContain('$5.00 refunded');
    // a refund without an answer is not one that was made
    expect(html).toContain('$9.50 refund asked; waiting for the card provider');
  });

  it('nothing is owed: no such row; no difference: no section', () => {
    const settled = { ...charged, difference: { ...charged.difference, owed: 0 } };
    expect(renderToStaticMarkup(<ChargeDifferenceSection payment={view(settled)} />)).not.toContain(
      'payment-difference-owed',
    );
    const other = view({ state: 'CAPTURED', capture: 4050 });
    expect(renderToStaticMarkup(<ChargeDifferenceSection payment={other} />)).toBe('');
  });
});

describe('FIX-HO-013 D-4, D-10: the server-confirmed status', () => {
  it('authorized: the hold; a raised hold (adjusted) names the earlier one', () => {
    const one = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [18550] })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(one).toContain(STATUS_COPY.AUTHORIZED.title);
    expect(one).toContain('Held on your card');
    expect(one).toContain('$185.50');
    const raised = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [12500, 18550] })}
        stale={false}
        onRetry={noop}
      />,
    );
    // a raise is the same hold, so nothing is said about a second one
    expect(raised).toContain('the hold was raised');
    expect(raised).not.toContain('never charges both');
    const replaced = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [12500, 18550], newHolds: true })}
        stale={false}
        onRetry={noop}
      />,
    );
    // once one of two holds was charged, the other one is not shown as a second charge
    const charged = (newHolds: boolean) =>
      renderToStaticMarkup(
        <StatusSection
          payment={view({ state: 'CAPTURED', holds: [12500, 18550], newHolds, capture: 18550 })}
          stale={false}
          onRetry={noop}
        />,
      );
    expect(charged(true)).toContain('A hold is not a charge, and it ends by itself.');
    expect(charged(false)).not.toContain('payment-other-hold');
    expect(replaced).not.toContain('payment-other-hold');
    expect(replaced).toContain('the newest hold');
    expect(replaced).toContain('Your bank may still show an earlier one');
    expect(one).not.toContain('never charges both');
    expect(raised).toContain('data-testid="payment-earlier-hold">$125.00');
    expect(raised).toContain('data-testid="payment-hold-amount">$185.50');
  });

  it('MINOR-7: once the card was charged, the hold is no longer shown beside the charge', () => {
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'CAPTURED', holds: [18550], capture: 18550 })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain('data-testid="payment-capture-amount">$185.50');
    expect(html).not.toContain('payment-holds');
    expect(html).not.toContain('Held on your card');
    const pending = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'CAPTURE_PENDING', holds: [18550], requests: ['WAITING'] })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(pending).toContain('Held on your card');
  });

  it('captured and refunded: the charge and each refund with its own status', () => {
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({
          state: 'PARTIALLY_REFUNDED',
          holds: [18550],
          capture: 18550,
          refunds: [
            { minor: 5000, completed: true },
            { minor: 1000, completed: false },
          ],
        })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain(STATUS_COPY.PARTIALLY_REFUNDED.title);
    expect(html).toContain('data-testid="payment-capture-amount">$185.50');
    expect(html).toContain('$50.00 refunded');
    expect(html).toContain('$10.00 refund asked; waiting for the card provider');
  });

  it('a refund that did not go through is not shown as one that is on its way (G-COM-002-16)', () => {
    const shown = (
      state: 'CAPTURED' | 'DISPUTED',
      notPaid: 'OWED' | 'CLOSED' = 'OWED',
      bankReturn?: number | 'undecided',
    ) =>
      renderToStaticMarkup(
        <StatusSection
          payment={view({
            state,
            holds: [18550],
            capture: 18550,
            refunds: [{ minor: 6000, completed: false, notPaid }],
            ...(bankReturn === undefined ? {} : { bankReturn }),
          })}
          stale={false}
          onRetry={noop}
        />,
      );
    const html = shown('CAPTURED');
    expect(html).toContain('$60.00 refund did not go through. Fixora still owes you this money.');
    expect(html).not.toContain('waiting for the card provider');
    // the bank decides a dispute, and staff can close a refund: nothing is promised then
    // the same once the bank gave money of a recorded charge back, or may have (G-COM-005-16)
    for (const other of [
      shown('DISPUTED'),
      shown('CAPTURED', 'CLOSED'),
      shown('CAPTURED', 'OWED', 'undecided'),
      shown('CAPTURED', 'OWED', 6000),
    ]) {
      expect(other).toContain('$60.00 refund did not go through');
      expect(other).not.toContain('still owes');
    }
    // nobody promises anything any more, so the homeowner reads whom to ask, also while the charge stands
    expect(shown('CAPTURED', 'CLOSED')).toContain('data-testid="payment-support"');
    expect(html).not.toContain('data-testid="payment-support"');
  });

  it.each(['REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED'] as const)(
    'a refund that may have failed after it was recorded never reads as refunded, %s (G-COM-005-37)',
    (state) => {
      const html = renderToStaticMarkup(
        <StatusSection
          payment={view({
            state,
            holds: [18550],
            capture: 18550,
            refunds: [
              { minor: 6000, completed: true, inQuestion: true },
              { minor: 1000, completed: true },
            ],
          })}
          stale={false}
          onRetry={noop}
        />,
      );
      expect(html).toContain(
        '$60.00 refund: a person at Fixora is checking whether it went through',
      );
      expect(html).not.toContain('$60.00 refunded');
      expect(html).toContain('$10.00 refunded');
      expect(html).toContain('data-testid="payment-support"');
      expect(html).toContain(
        STATUS_COPY[state === 'DISPUTED' ? 'DISPUTED' : 'refundChecking'].title,
      );
      expect(html).not.toContain(STATUS_COPY.REFUNDED.title);
      expect(html).not.toContain(STATUS_COPY.PARTIALLY_REFUNDED.title);
    },
  );
  it('a refund that was taken back and is said to be paid after all: a person checks it, nobody waits', () => {
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({
          state: 'CAPTURED',
          holds: [18550],
          capture: 18550,
          refunds: [{ minor: 6000, completed: false, inQuestion: true }],
        })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain('$60.00 refund: a person at Fixora is checking whether it went through');
    expect(html).not.toContain('waiting for the card provider');
  });
  it('a refund that did not go through, once another one gave back a part: only the rest is owed', () => {
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({
          state: 'PARTIALLY_REFUNDED',
          holds: [18550],
          capture: 18550,
          refunds: [
            { minor: 6000, completed: false, notPaid: 'OWED', stillOwed: 4000 },
            { minor: 2000, completed: true },
          ],
        })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain(
      '$60.00 refund did not go through. Another refund gave you back a part of it. Fixora still owes you $40.00.',
    );
    expect(html).not.toContain('still owes you this money');
  });

  it.each([
    // all of it, and a part of it while the rest is still owed
    [{ notPaid: 'CLOSED', otherWay: 6000 }, '', false],
    [{ notPaid: 'OWED', otherWay: 2000, stillOwed: 4000 }, ' Fixora still owes you $40.00.', false],
    // staff closed the rest: the way to ask is beside it
    [{ notPaid: 'CLOSED', otherWay: 2000 }, ' ', true],
    // a new card refund is for the rest, so nothing is left to ask
    [
      { notPaid: 'CLOSED', otherWay: 2000, covered: true },
      ' Another refund is for the rest',
      false,
    ],
    [{ notPaid: 'CLOSED', otherWay: 6000, covered: true }, '', false],
  ] as const)(
    'money of a refund that came another way is said with its day: %j',
    (one, rest, ask) => {
      const html = renderToStaticMarkup(
        <StatusSection
          payment={view({
            state: 'CAPTURED',
            holds: [18550],
            capture: 18550,
            refunds: [{ minor: 6000, completed: false, ...one }],
          })}
          stale={false}
          onRetry={noop}
        />,
      );
      const line = /data-testid="payment-refund">(.*?)<\/li>/.exec(html)?.[1] ?? '';
      const given = one.otherWay === 6000 ? '$60.00' : '$20.00';
      expect(line).toContain(
        `$60.00 refund did not go through. Fixora gave you ${given} back another way on Dec 22, 2026`,
      );
      if (rest.trim() !== '') expect(line).toContain(`Dec 22, 2026.${rest}`);
      expect(line).not.toContain('Another refund gave');
      expect(line.includes('Another refund')).toBe(rest.includes('Another refund'));
      expect(line.includes('support')).toBe(ask);
    },
  );

  it('AC-3: an unclear answer is "a person is checking", with the contact, and never says authorized', () => {
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZATION_PENDING', requests: ['RESOLVED'] })}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain(STATUS_COPY.checking.title);
    expect(html).toContain('data-testid="payment-support"');
    expect(html).not.toMatch(/Your card is authorized|was charged/);
    expect(html).not.toContain('<button');
  });

  it('the status is its own polite region', () => {
    const html = renderToStaticMarkup(
      <StatusSection payment={null} stale={false} onRetry={noop} />,
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('role="status"');
  });
});

describe('FIX-HO-013 D-5, D-6, D-8: the offer, the entry and the notices', () => {
  it('the offer is absent for none and names what each offer does', () => {
    expect(renderToStaticMarkup(<OfferSection offer="none" busy={false} onStart={noop} />)).toBe(
      '',
    );
    const start = renderToStaticMarkup(
      <OfferSection offer="authorize" busy={false} onStart={noop} />,
    );
    expect(start).toContain('Enter your card');
    expect(start).toContain('never in this app');
    expect(
      renderToStaticMarkup(<OfferSection offer="retry" busy={false} onStart={noop} />),
    ).toContain('Try again with a card');
    expect(
      renderToStaticMarkup(<OfferSection offer="start" busy={true} onStart={noop} />),
    ).toContain('disabled=""');
  });

  it('AC-5: the fixture entry has no field at all and hands back only an opaque reference or a cancel', () => {
    const results: EntryResult[] = [];
    const tree = PaymentEntry({
      entry: { kind: 'fixture' },
      busy: false,
      onResult: (r) => results.push(r),
    });
    const html = renderToStaticMarkup(tree);
    expect(html).not.toMatch(/<input|<form|<textarea|<select/);
    (find(tree, 'payment-entry-fixture')?.props.onClick as () => void)();
    (find(tree, 'payment-entry-cancel')?.props.onClick as () => void)();
    expect(results[0]?.kind).toBe('method');
    expect(results[0]?.kind === 'method' ? results[0].reference : '').toMatch(/^fixture-method-/);
    expect(results[1]).toEqual({ kind: 'cancelled' });
  });

  it('MINOR-4: the unavailable entry names the contact, offers nothing and never says something was sent', () => {
    for (const html of [renderToStaticMarkup(<EntryUnavailable />)]) {
      expect(html).toContain('Card entry is not available in this app yet');
      expect(html).toContain('data-testid="payment-support"');
      expect(html).not.toContain('<button');
      expect(html).not.toMatch(/was sent/i);
    }
  });

  it("Part 2, P2-3, AC-5: the provider entry has no field of Fixora's: a container for the provider's frames, its words and two buttons", () => {
    const html = renderToStaticMarkup(
      <PaymentEntry
        entry={{
          kind: 'provider',
          entry: {
            handle: 'seti_1_secret_test',
            clientKey: 'pk_test_1',
            account: 'acct_1',
            validUntil: 1,
          },
        }}
        busy={false}
        onResult={noop}
        open={() => Promise.resolve(undefined)}
      />,
    );
    expect(html).not.toMatch(/<input|<form|<textarea|<select|<iframe/);
    expect(html).toContain('data-entry="provider"');
    expect(html).toContain('data-testid="payment-entry-fields"');
    expect(html).toContain(PROVIDER_ENTRY_WORDS.intro);
    // nothing of the entry is written into the page
    expect(html).not.toMatch(/seti_1|pk_test_1|acct_1/);
    // until the provider's fields are ready, the card cannot be confirmed; cancel always works
    expect(html).toMatch(/data-testid="payment-entry-confirm" disabled=""/);
    expect(html).toMatch(/data-testid="payment-entry-cancel">/);
    for (const words of Object.values(PROVIDER_ENTRY_WORDS)) {
      expect(words).not.toMatch(/authorized|approved|successful|paid/i);
    }
  });

  it('every "Try again" of the page is the shared one, which answers a press', () => {
    for (const view of [
      <StaleNote key="stale" onRetry={noop} />,
      <PaymentUnreadable key="unreadable" onRetry={noop} />,
    ])
      expect(renderToStaticMarkup(view)).toContain('data-testid="try-again-said"');
  });

  it('Part 2, P2-2, P2-6: the entry notices never say a payment happened; the entry step-up asks to open card entry again', () => {
    const unavailable = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'entry_unavailable', pressed: { after: null } }} />,
    );
    expect(unavailable).toContain(COMMAND_WORDS.entryUnavailable);
    expect(unavailable).toContain('data-notice="entry_unavailable"');
    expect(unavailable).toContain('data-testid="payment-support"');
    const again = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'entry_try_again', reference: 'corr-9' }} />,
    );
    expect(again).toContain(COMMAND_WORDS.entryTryAgain);
    expect(again).toContain('Reference: corr-9.');
    const stepUp = renderToStaticMarkup(<StepUp step="entry" busy={false} onResend={noop} />);
    expect(stepUp).toContain('data-step="entry"');
    expect(stepUp).toContain(COMMAND_WORDS.entryStepUp);
    expect(stepUp).toContain(COMMAND_WORDS.entryReopen);
    expect(stepUp).not.toContain(COMMAND_WORDS.resend + '<');
    // review MINOR-5: the card was taken, the device was offline: the reference is kept
    const kept = renderToStaticMarkup(<StepUp step="offline" busy={false} onResend={noop} />);
    expect(kept).toContain(COMMAND_WORDS.keptOfflineHeading);
    expect(kept).toContain('nothing was sent');
    expect(kept).toContain('You do not need to enter your card again');
    expect(kept).toContain(COMMAND_WORDS.resend);
    expect(kept).not.toContain(COMMAND_WORDS.keptPriceChanged);
    const changed = renderToStaticMarkup(
      <StepUp step="offline" priceChanged busy={false} onResend={noop} />,
    );
    expect(changed).toContain(COMMAND_WORDS.keptPriceChanged);
  });

  it('MAJOR-1: an unsettled send says it could not confirm, never "nothing was sent", with the reference and the contact', () => {
    const authorize = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'unsettled', step: 'authorize', reference: 'corr-1' }} />,
    );
    expect(authorize).toContain(COMMAND_WORDS.unsettledAuthorize);
    expect(authorize).toContain('data-notice="unsettled"');
    expect(authorize).toContain('corr-1');
    expect(authorize).toContain('data-testid="payment-support"');
    expect(authorize).not.toMatch(/nothing was sent/i);
    const create = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'unsettled', step: 'create' }} />,
    );
    expect(create).toContain(COMMAND_WORDS.unsettledCreate);
    expect(create).not.toMatch(/nothing was sent/i);
  });

  it('MINOR-3: after an unsettled authorization the offer resends the entered reference, without a card entry', () => {
    const html = renderToStaticMarkup(
      <OfferSection offer="authorize" resend busy={false} onStart={noop} />,
    );
    expect(html).toContain(COMMAND_WORDS.resendKept);
    expect(html).toContain('Do not enter your card again');
    expect(html).not.toContain('Enter your card<');
  });

  it('the same card again at a new price: the price is said, and the button is not "again"', () => {
    const html = renderToStaticMarkup(
      <OfferSection offer="authorize" resend priceChanged busy={false} onStart={noop} />,
    );
    expect(html).toContain(COMMAND_WORDS.keptPriceChanged);
    expect(html).toContain(`>${COMMAND_WORDS.resend}</button>`);
    expect(html).toContain('Do not enter your card again');
    expect(html).not.toContain('you already made');
  });

  it('rule 1: after the 202 the notice says nothing is confirmed; after a return, only Fixora decides', () => {
    expect(renderToStaticMarkup(<NoticeView notice={{ kind: 'sent', target }} />)).toContain(
      COMMAND_WORDS.sent,
    );
    expect(renderToStaticMarkup(<NoticeView notice={{ kind: 'returned' }} />)).toContain(
      RETURN_WORDS,
    );
    const refused = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'not_available', pressed: { after: null } }} />,
    );
    expect(refused).toContain('Nothing was charged');
    expect(refused).toContain('data-testid="payment-support"');
    const company = renderToStaticMarkup(
      <NoticeView notice={{ kind: 'not_available', about: 'company', pressed: { after: null } }} />,
    );
    expect(company).toContain('A person at Fixora has been told');
    expect(company).not.toContain(COMMAND_WORDS.notAvailable);
    // a raise: an earlier payment of the same work can have been charged
    for (const about of [{}, { about: 'company' }] as const) {
      const raise = renderToStaticMarkup(
        <NoticeView
          notice={{ kind: 'not_available', ...about, raise: true, pressed: { after: null } }}
        />,
      );
      expect(raise).toContain('This request charged nothing');
      expect(raise).not.toContain('Nothing was charged');
      expect(raise.includes('A person at Fixora has been told')).toBe('about' in about);
    }
    for (const raise of [false, true]) {
      const entry = renderToStaticMarkup(
        <NoticeView notice={{ kind: 'entry_unavailable', raise, pressed: { after: null } }} />,
      );
      expect(entry).toContain('Card entry is not available');
      expect(entry.includes('This request charged nothing')).toBe(raise);
      expect(entry.includes('Nothing was charged')).toBe(!raise);
    }
  });

  it("ADR-0014: the step-up is an alert and resends with the kept reference on the person's tap only", () => {
    let sent = 0;
    const tree = StepUp({ busy: false, onResend: () => (sent += 1) });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('role="alert"');
    expect(html).toContain(COMMAND_WORDS.stepUp);
    expect(sent).toBe(0);
    (find(tree, 'payment-resend')?.props.onClick as () => void)();
    expect(sent).toBe(1);
  });

  it('D-1: the request page link goes to the payment page', () => {
    const { services } = testServices();
    expect(
      render(services, <PaymentLink requestId="33333333-3333-4333-8333-333333333333" />),
    ).toContain('href="/service/33333333-3333-4333-8333-333333333333/payment"');
  });

  it('MINOR-5 (OD-W6-12): production shows no link to the payment page; staging does', () => {
    for (const [appEnv, shown] of [
      ['production', false],
      ['staging', true],
    ] as const) {
      const { services } = testServices();
      const html = render(
        { ...services, settings: { ...services.settings, appEnv } },
        <PaymentLink requestId="33333333-3333-4333-8333-333333333333" />,
      );
      expect(html.includes('service-payment-link'), appEnv).toBe(shown);
    }
  });
});

describe('FIX-HO-013 H-5: raising the hold', () => {
  const section = (
    standing: 'NEEDED' | 'WAITING' | 'NOT_RAISED' | 'CHECKING',
    offered = true,
    newHold?: NewHoldView,
    otherCardOffered = true,
  ) =>
    renderToStaticMarkup(
      <HoldRaiseSection
        raise={{
          standing,
          paymentId: PAY,
          version: 2,
          ...(newHold === undefined ? {} : { newHold }),
        }}
        offered={offered}
        otherCardOffered={otherCardOffered}
        busy={false}
        onAsk={noop}
        onOtherCard={noop}
      />,
    );

  it('G-HO-013-H5-1: two holds may show is read before the buttons, and another card can be used', () => {
    const newHold = { reason: 'NEW_TOTAL', bothMayShow: true } as const;
    const html = section('NEEDED', true, newHold);
    const said = html.indexOf(NEW_HOLD_WORDS.twoHolds);
    expect(said).toBeGreaterThan(0);
    expect(said).toBeLessThan(html.indexOf('payment-raise-ask'));
    expect(said).toBeLessThan(html.indexOf('payment-raise-other-card'));
    expect(section('WAITING', true, newHold)).not.toContain('<button');
    expect(section('NEEDED', false, newHold)).not.toContain('<button');
    expect(section('NEEDED')).not.toContain('payment-raise-other-card');
    // an earlier request without an answer: first the page reads, then another card is asked for
    const held = section('NEEDED', true, newHold, false);
    expect(held).toContain('payment-raise-ask');
    expect(held).not.toContain('payment-raise-other-card');
  });

  it('a card that was not accepted: another card and support are offered, not the same card again', () => {
    const html = section('NOT_RAISED', true, {
      reason: 'NEW_TOTAL',
      bothMayShow: true,
      cardNotAccepted: 'EARLIER_CARD',
    });
    expect(html).toContain(NEW_HOLD_WORDS.notRaised.cardNotAccepted);
    expect(html).toContain('payment-raise-other-card');
    expect(html).toContain('data-testid="payment-support"');
    expect(html).not.toContain('payment-raise-ask');
  });

  it('G-HO-013-H5-1: a hold that ran out is not shown as held', () => {
    const newHold = { reason: 'HOLD_RAN_OUT', bothMayShow: false } as const;
    expect(section('NEEDED', true, newHold)).toContain('A new hold on your card');
    const html = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [18550] })}
        ranOut
        stale={false}
        onRetry={noop}
      />,
    );
    expect(html).toContain(RAN_OUT_COPY.title);
    expect(html).toContain('Held until it ran out');
    expect(html).not.toContain(STATUS_COPY.AUTHORIZED.title);
    const beside = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [18550], holdEnded: true })}
        ranOut
        owedBeside
        stale={false}
        onRetry={noop}
      />,
    );
    expect(beside).toContain(RAN_OUT_BESIDE_COPY.text);
    const maybe = renderToStaticMarkup(
      <StatusSection
        payment={view({ state: 'AUTHORIZED', holds: [18550] })}
        mayHaveRunOut
        stale={false}
        onRetry={noop}
      />,
    );
    expect(maybe).toContain(MAY_HAVE_RUN_OUT_COPY.title);
    expect(maybe).not.toMatch(/Held on your card|Held until/);
  });

  it('each word of the server, announced, with a button only where a request is allowed', () => {
    for (const standing of ['NEEDED', 'WAITING', 'NOT_RAISED', 'CHECKING'] as const) {
      const html = section(standing);
      expect(html).toContain(RAISE_COPY[standing].text);
      expect(html).toContain('aria-live="polite"');
      expect(html.includes('payment-raise-ask'), standing).toBe(
        standing === 'NEEDED' || standing === 'NOT_RAISED',
      );
    }
    expect(section('NEEDED')).toContain('A hold is not a charge.');
    expect(section('NOT_RAISED')).toContain('data-testid="payment-support"');
  });

  it('where nothing may be offered the words stay and the button goes', () => {
    expect(section('NEEDED', false)).toContain(RAISE_COPY.NEEDED.text);
    expect(section('NEEDED', false)).not.toContain('payment-raise-ask');
    expect(section('NEEDED', false)).not.toContain('ask the card provider');
  });

  it('the notices never say "raised"; an unsettled one never says that nothing was sent', () => {
    expect(renderToStaticMarkup(<NoticeView notice={{ kind: 'raise_sent', target }} />)).toContain(
      COMMAND_WORDS.raiseSent,
    );
    expect(renderToStaticMarkup(<NoticeView notice={{ kind: 'raise_offline' }} />)).toContain(
      COMMAND_WORDS.raiseOffline,
    );
    const lost = renderToStaticMarkup(<NoticeView notice={{ kind: 'unsettled', step: 'raise' }} />);
    expect(lost).toContain(COMMAND_WORDS.raiseUnsettled);
    expect(lost).not.toMatch(/nothing was sent/i);
    const stepUp = renderToStaticMarkup(<StepUp step="raise" busy={false} onResend={noop} />);
    expect(stepUp).toContain(COMMAND_WORDS.raiseStepUp);
    expect(stepUp).toContain(COMMAND_WORDS.raiseResend);
  });
});
