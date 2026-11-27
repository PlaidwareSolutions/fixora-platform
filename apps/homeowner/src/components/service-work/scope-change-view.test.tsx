import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ChangeView } from '../../lib/service-work/read';
import { ScopeDetails } from './scope-view';
import {
  ChangeDetails,
  DECISION_NOT_FOR_RELEASE,
  DECISION_WORDS,
  DecisionNotice,
  DecisionStepUp,
} from './scope-change-view';
import { WORK_COPY, WorkStatusCard } from './work-status';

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
const render = (v: ChangeView, busy = false) =>
  renderToStaticMarkup(
    <ChangeDetails
      view={v}
      stale={false}
      onRetry={noop}
      scopeHref="/service/x/scope"
      busy={busy}
      onAnswer={noop}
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
      expect(html.includes(DECISION_NOT_FOR_RELEASE)).toBe(canApprove || canReject);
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
      renderToStaticMarkup(<DecisionNotice notice={{ kind: 'recorded', answer: 'approve' }} />),
      renderToStaticMarkup(<DecisionNotice notice={{ kind: 'recorded', answer: 'reject' }} />),
      renderToStaticMarkup(<DecisionNotice notice={{ kind: 'conflict' }} />),
      renderToStaticMarkup(<DecisionStepUp />),
    ]) {
      expect(MONEY.test(html), html).toBe(false);
      expect(PROMISE.test(html), html).toBe(false);
      expect(html).not.toMatch(/role="status"|data-state=|class="state"/);
    }
  });

  it('the outcome is announced in its own polite region; the step-up is an alert', () => {
    expect(
      renderToStaticMarkup(<DecisionNotice notice={{ kind: 'recorded', answer: 'reject' }} />),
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
