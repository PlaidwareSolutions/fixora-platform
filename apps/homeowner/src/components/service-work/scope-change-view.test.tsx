import { type ReactElement, type ReactNode, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { money } from '@fixora/money';

import type { ChangePrices } from '../../lib/payment/change-price';
import { readPrice } from '../../lib/payment/money';
import type { ChangeView } from '../../lib/service-work/read';
import { CHANGE_PRICE_WORDS } from '../payment/change-price';
import { ScopeDetails } from './scope-view';
import type { Answer } from '../../lib/service-work/decision';
import {
  CONFIRM_WORDS,
  ChangeDetails,
  DECISION_WORDS,
  DecisionControls,
  type DecisionControlsProps,
  DecisionNotice,
  DecisionStepUp,
  noticeFor,
} from './scope-change-view';
import { WORK_COPY, WorkStatusCard } from './work-status';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;
const AT = '2030-03-01T15:30:00.000Z';
const MONEY =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund|\bamount/i;
const PROMISE = /\bwill\b|\bsoon\b|\bshortly\b|\bguarantee|\bwithin\b/i;
const pending = {
  id: '88888888-8888-4888-8888-888888888888',
  version: 2,
  requestedAt: AT,
  baseText: 'Clear the condensate line',
  proposedText: 'Clear the line and replace the trap',
  proposedId: '77777777-7777-4777-8777-777777777772',
};
const view = (over: Partial<ChangeView> = {}): ChangeView => ({
  outcome: 'change_waiting',
  pending,
  canApprove: false,
  canReject: false,
  ...over,
});
/** FIX-HO-022: what the server sends a reader it shows no price to (every field null). */
const NO_PRICES: ChangePrices = {
  kind: 'prices',
  changeId: pending.id,
  base: null,
  proposed: null,
  change: null,
};
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const priceOf = (labor: number, materials?: number) => {
  const read = readPrice({
    total: usd(labor + (materials ?? 0)),
    lines: [
      { kind: 'LABOR', amount: usd(labor) },
      ...(materials === undefined ? [] : [{ kind: 'MATERIALS', amount: usd(materials) }]),
    ],
  });
  if (read === undefined) throw new Error('fixture price');
  return read;
};
const prices = (base: number, proposed: number, materials?: number): ChangePrices => ({
  kind: 'prices',
  changeId: pending.id,
  base: priceOf(base),
  proposed: priceOf(proposed, materials),
  change: money(BigInt(proposed + (materials ?? 0) - base), 'USD'),
});
/**
 * The page without the money lane's elements (FIX-HO-022): what is left is this lane's own words,
 * which still carry no money word.
 */
const ownWords = (html: string): string =>
  html
    .replace(/<dl data-testid="change-(?:base|proposed)-price">.*?<\/dl>/g, '')
    .replace(/<p data-testid="change-(?:base|proposed)-no-price">.*?<\/p>/g, '')
    .replace(/<p id="[^"]*" data-testid="(?:change|confirm)-price-change"[^>]*>.*?<\/p>/g, '')
    .replace(/ aria-describedby="confirm-price-change"/g, '');
const render = (v: ChangeView, busy = false, changePrices: ChangePrices = NO_PRICES) =>
  renderToStaticMarkup(
    <ChangeDetails
      view={v}
      changePrices={v.pending === null ? null : changePrices}
      stale={false}
      answered={false}
      onRetry={noop}
      scopeHref="/service/x/scope"
      busy={busy}
      confirming={undefined}
      onChoose={noop}
      onConfirm={noop}
      onBack={noop}
    />,
  );

describe('FIX-HO-012 D-3, D-4: the change page', () => {
  it('shows both versions in full, the scope approved now and the scope proposed, in the server words', () => {
    const html = render(view());
    expect(html).toContain('The scope approved now');
    expect(html).toContain('Clear the condensate line');
    expect(html).toContain('The scope the change proposes');
    expect(html).toContain('Clear the line and replace the trap');
    expect(html).toContain(`dateTime="${AT}"`);
  });

  it('D-2: the answer controls appear exactly as the server states them', () => {
    for (const [canApprove, canReject] of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ] as const) {
      const html = render(view({ canApprove, canReject }));
      expect(
        html.includes('data-testid="change-approve"'),
        `${String(canApprove)} ${String(canReject)}`,
      ).toBe(canApprove);
      expect(html.includes('data-testid="change-reject"')).toBe(canReject);
      expect(html.includes(PLACEHOLDER)).toBe(canApprove || canReject);
      expect(html.includes('data-testid="change-no-answer"')).toBe(!canApprove && !canReject);
    }
  });

  it('a reader not offered an answer is told so with no reason, and support is linked (no dead end)', () => {
    const html = render(view());
    expect(html).toContain(DECISION_WORDS.notOffered);
    expect(html).toContain('href="/support"');
    expect(html).not.toMatch(/created|creator|owner|member|not allowed|permission/i);
  });

  it('D-8: both controls are disabled while a send is in flight', () => {
    const html = render(view({ canApprove: true, canReject: true }), true);
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
  });

  it('no pending change says so; no amount and no promise anywhere; never the app-wide status selectors', () => {
    const none = render(view({ pending: null, outcome: 'in_progress' }));
    expect(none).toContain(DECISION_WORDS.none);
    expect(none).not.toContain('change-approve');
    for (const html of [
      none,
      render(view({ canApprove: true, canReject: true })),
      renderToStaticMarkup(
        <DecisionNotice notice={{ kind: 'recorded', answer: 'approve', changeId: pending.id }} />,
      ),
      renderToStaticMarkup(
        <DecisionNotice notice={{ kind: 'recorded', answer: 'reject', changeId: pending.id }} />,
      ),
      renderToStaticMarkup(<DecisionNotice notice={{ kind: 'conflict', changeId: pending.id }} />),
      renderToStaticMarkup(
        <DecisionNotice
          notice={{ kind: 'conflict', changeId: pending.id }}
          reads={{ failed: true, running: false }}
        />,
      ),
      renderToStaticMarkup(<DecisionStepUp />),
    ]) {
      expect(MONEY.test(ownWords(html)), html).toBe(false);
      expect(PROMISE.test(html), html).toBe(false);
      expect(html).not.toMatch(/role="status"|data-state=|class="state"/);
    }
  });

  it('the outcome is announced in its own polite region; the step-up is an alert', () => {
    expect(
      renderToStaticMarkup(
        <DecisionNotice notice={{ kind: 'recorded', answer: 'reject', changeId: pending.id }} />,
      ),
    ).toMatch(/aria-live="polite".*Fixora recorded that you declined the change/);
    expect(renderToStaticMarkup(<DecisionStepUp />)).toMatch(/role="alert".*Sign in again/);
  });
});

describe('FIX-HO-012 D-1, D-7: the entries to the change page', () => {
  it('the waiting card links the change page, only while the server state says a change waits', () => {
    for (const outcome of Object.keys(WORK_COPY) as (keyof typeof WORK_COPY)[]) {
      const html = renderToStaticMarkup(
        <WorkStatusCard outcome={outcome} stale={false} onRetry={noop} changeHref="/c" />,
      );
      expect(html.includes('data-testid="service-work-change-link"'), outcome).toBe(
        outcome === 'change_waiting',
      );
    }
    expect(WORK_COPY.change_waiting.text).not.toContain('does not offer an answer');
  });

  it('the scope screen links the proposed version to the change page', () => {
    const html = renderToStaticMarkup(
      <ScopeDetails
        view={{
          outcome: 'change_waiting',
          current: { id: 'a', number: 1, text: 'One', recordedAt: AT },
          proposedId: 'b',
          versions: [
            { id: 'a', number: 1, text: 'One', recordedAt: AT },
            { id: 'b', number: 2, text: 'Two', recordedAt: AT },
          ],
        }}
        stale={false}
        onRetry={noop}
        changeHref="/service/x/scope-change"
      />,
    );
    expect(html.match(/data-testid="scope-version-change-link"/g)).toHaveLength(1);
    expect(html.match(/href="\/service\/x\/scope-change"/g)).toHaveLength(2);
  });
});

/**
 * Review minor-1: the app has no DOM library (FIX-HO-009 D15), so a "click" is the element's own
 * `onClick` found in the element tree: function components here are pure and are expanded by calling
 * them; the handler is the one React would attach to the button.
 */
function expand(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((n) => expand(n as ReactNode));
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === 'function') {
    return expand((el.type as (p: unknown) => ReactNode)(el.props));
  }
  return [el, ...expand(el.props.children as ReactNode)];
}
function click(tree: ReactNode, testId: string): void {
  const found = expand(tree).find(
    (e) => (e.props as Record<string, unknown>)['data-testid'] === testId,
  );
  if (found === undefined) throw new Error(`no element ${testId}`);
  (found.props as { onClick: () => void }).onClick();
}
function controls(over: Partial<DecisionControlsProps> = {}) {
  const calls: string[] = [];
  const props: DecisionControlsProps = {
    canApprove: true,
    canReject: true,
    busy: false,
    confirming: undefined,
    changePrices: NO_PRICES,
    onChoose: (answer: Answer) => calls.push(`choose:${answer}`),
    onConfirm: () => calls.push('confirm'),
    onBack: () => calls.push('back'),
    ...over,
  };
  return { tree: <DecisionControls {...props} />, calls };
}

describe('an answer the server recorded, while the page still shows the change', () => {
  const page = (stale: boolean): string =>
    renderToStaticMarkup(
      <ChangeDetails
        view={view({ canApprove: true, canReject: true })}
        changePrices={prices(12500, 15000)}
        stale={stale}
        answered
        onRetry={noop}
        scopeHref="/service/x/scope"
        busy={false}
        confirming={undefined}
        onChoose={noop}
        onConfirm={noop}
        onBack={noop}
      />,
    );

  it('is not asked for a second time, and nothing says that the change waits', () => {
    const html = page(false);
    expect(html).toContain('data-testid="change-pending"');
    expect(html).not.toContain('data-testid="change-decision"');
    expect(html).not.toContain('data-testid="change-no-answer"');
    expect(html).not.toContain('is waiting for an answer');
  });

  it('when the newest state cannot be read, that is said, with a way to try again', () => {
    const html = page(true);
    expect(html).toContain('data-testid="service-work-stale"');
    expect(html).toContain('This may be out of date.');
    expect(html).not.toContain('is waiting for an answer');
    expect(html).not.toContain('data-testid="change-decision"');
  });

  it('keeps the region that announces, empty, so the new state is announced when it comes', () => {
    for (const stale of [false, true])
      expect(page(stale)).toContain(
        '<div aria-live="polite" data-testid="service-work-region"></div>',
      );
  });
});

describe('review minor-1: each button is tied to its own answer', () => {
  it('Approve chooses approve and Decline chooses reject; neither sends (note-7: a first tap opens the confirm state)', () => {
    const a = controls();
    click(a.tree, 'change-approve');
    expect(a.calls).toEqual(['choose:approve']);
    const r = controls();
    click(r.tree, 'change-reject');
    expect(r.calls).toEqual(['choose:reject']);
  });

  it('in the confirm state, confirm sends and go-back closes, for each answer', () => {
    for (const answer of ['approve', 'reject'] as const) {
      const c = controls({ confirming: answer });
      click(c.tree, 'change-confirm-send');
      click(c.tree, 'change-confirm-back');
      expect(c.calls).toEqual(['confirm', 'back']);
    }
  });
});

describe('FIX-HO-022 (gap G-P2a-2): the prices of the change', () => {
  it('D-4: shows each version price under its words, lines then total, and says the change once', () => {
    const html = render(
      view({ canApprove: true, canReject: true }),
      false,
      prices(12500, 15000, 3550),
    );
    expect(html).toMatch(
      /change-base-text.*change-base-price".*Labor.*\$125\.00.*change-base-price-total">\$125\.00.*change-proposed-text/,
    );
    expect(html).toMatch(
      /change-proposed-text.*change-proposed-price-labor">\$150\.00.*change-proposed-price-materials">\$35\.50.*change-proposed-price-total">\$185\.50/,
    );
    expect(html).toContain(CHANGE_PRICE_WORDS.higher('$60.50'));
    // nobody agreed to the proposed total yet: only the approved one is called confirmed
    expect(html.match(/Total confirmed by your technician/g)).toHaveLength(1);
    expect(html).toMatch(/change-proposed-price".*Total the change proposes<\/dt>/);
    expect(html).toContain('data-testid="change-price-change" data-direction="higher"');
    expect(html.match(/data-testid="change-price-change"/g)).toHaveLength(1);
    // the answer wording beside it is still marked not for release, and nothing is promised
    expect(html).toContain(PLACEHOLDER);
    expect(PROMISE.test(html), html).toBe(false);
  });

  it('D-4: a lower total and an equal total are said as such, with a positive amount or none', () => {
    const lower = render(view(), false, prices(15000, 12500));
    expect(lower).toContain(CHANGE_PRICE_WORDS.lower('$25.00'));
    expect(lower).toContain('data-direction="lower"');
    expect(lower).not.toContain('-$');
    const same = render(view(), false, prices(12500, 12500));
    expect(same).toContain(CHANGE_PRICE_WORDS.same);
    expect(same).toContain('data-direction="same"');
  });

  it('D-6: a reader the server sends no price to is told so for each version and for the change; no amount is shown', () => {
    const html = render(view());
    expect(html).toContain('data-testid="change-base-no-price"');
    expect(html).toContain('data-testid="change-proposed-no-price"');
    expect(html).toContain('data-testid="change-price-change" data-direction="unknown"');
    expect(html).not.toContain('$');
    expect(html).not.toContain('price-total');
    const half = render(view(), false, { ...NO_PRICES, proposed: priceOf(15000) });
    expect(half).toContain('data-testid="change-base-no-price"');
    expect(half).toContain('change-proposed-price-total">$150.00');
    expect(half).toContain(CHANGE_PRICE_WORDS.noChange);
  });

  it('D-5: the confirm state of an approval says the change again; a decline does not', () => {
    const changePrices = prices(12500, 15000);
    const approve = renderToStaticMarkup(controls({ confirming: 'approve', changePrices }).tree);
    expect(approve).toContain('data-testid="confirm-price-change" data-direction="higher"');
    expect(approve).toContain(CHANGE_PRICE_WORDS.higher('$25.00'));
    const reject = renderToStaticMarkup(controls({ confirming: 'reject', changePrices }).tree);
    expect(reject).not.toContain('confirm-price-change');
    expect(reject).not.toContain('$');
  });

  it('review finding 2, 3: the page hands the prices to the confirm state, and the confirm control is described by the sentence', () => {
    const html = renderToStaticMarkup(
      <ChangeDetails
        view={view({ canApprove: true, canReject: true })}
        changePrices={prices(12500, 15000)}
        stale={false}
        answered={false}
        onRetry={noop}
        scopeHref="/service/x/scope"
        busy={false}
        confirming="approve"
        onChoose={noop}
        onConfirm={noop}
        onBack={noop}
      />,
    );
    expect(html).toContain('id="confirm-price-change"');
    expect(html).toContain(CHANGE_PRICE_WORDS.higher('$25.00'));
    expect(html).toMatch(
      /data-testid="change-confirm-send" aria-describedby="confirm-price-change"/,
    );
    const decline = renderToStaticMarkup(
      controls({ confirming: 'reject', changePrices: prices(12500, 15000) }).tree,
    );
    expect(decline).not.toContain('aria-describedby');
  });

  it('review nit 4: each price list is named for its version', () => {
    const html = render(view(), false, prices(12500, 15000));
    expect(html).toContain('aria-label="Price of the scope approved now"');
    expect(html).toContain('aria-label="Price of the scope the change proposes"');
  });
});

describe('review note-7: the confirm state (lead-adopted 2026-11-27)', () => {
  it('names the answer, keeps the not-for-release mark, offers confirm and go back, and hides the two answer buttons', () => {
    for (const answer of ['approve', 'reject'] as const) {
      const html = renderToStaticMarkup(controls({ confirming: answer }).tree);
      expect(html).toContain(`data-answer="${answer}"`);
      expect(html).toContain(CONFIRM_WORDS[answer].heading);
      expect(html).toContain(CONFIRM_WORDS[answer].confirm);
      expect(html).toContain(CONFIRM_WORDS.back);
      expect(html).toContain(PLACEHOLDER);
      expect(html).not.toContain('data-testid="change-approve"');
      expect(html).not.toContain('data-testid="change-reject"');
      // focus target: the heading is focusable (the screen moves focus to it when it opens)
      expect(html).toMatch(/<h2 id="change-confirm-heading" tabindex="-1">/);
      expect(MONEY.test(ownWords(html))).toBe(false);
    }
    expect(CONFIRM_WORDS.reject.heading).toBe('You are about to decline this change');
  });

  it('a confirm state for an answer the server no longer offers is not shown', () => {
    const html = renderToStaticMarkup(controls({ confirming: 'reject', canReject: false }).tree);
    expect(html).not.toContain('change-confirm');
    expect(html).toContain('data-testid="change-approve"');
  });

  it('while sending, confirm and go back are disabled', () => {
    const html = renderToStaticMarkup(controls({ confirming: 'approve', busy: true }).tree);
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
  });
});

describe('review minor-3: a notice is shown only beside the change it is about', () => {
  it('kept while no change is pending or the same change is shown; dropped beside another change', () => {
    const recorded = { kind: 'recorded', answer: 'approve', changeId: pending.id } as const;
    expect(noticeFor(recorded, null)).toBe(recorded);
    expect(noticeFor(recorded, pending.id)).toBe(recorded);
    expect(noticeFor(recorded, '99999999-9999-4999-8999-999999999999')).toBeUndefined();
    expect(noticeFor(undefined, null)).toBeUndefined();
  });
});
