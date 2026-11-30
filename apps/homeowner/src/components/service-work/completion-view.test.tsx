import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CompletedWorkView } from '../../lib/service-work/completion';
import {
  CompletedWork,
  CompletionInactive,
  CompletionNoWorkOrder,
  CompletionUnreadable,
  NotComplete,
} from './completion-view';
import { WorkStatusCard } from './work-status';

const noop = () => undefined;
const AT = '2030-03-01T15:30:00.000Z';
const REQUEST = '33333333-3333-4333-8333-333333333333';
const MONEY =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund|\bamount|\btotal\b/i;
/** OD-W7-07 A (FD-10 open): no window, countdown or automatic close. */
const WINDOW =
  /\bwill\b|\bwithin\b|\bhours?\b|\bdays?\b|\bminutes?\b|\bexpire|\bautomatic|\bdeadline|\bcountdown|\buntil\b/i;

const VIEW: CompletedWorkView = {
  findings: [{ id: 'f1', text: 'The trap was cracked.', observedAt: AT }],
  parts: [
    {
      id: 'p1',
      text: 'P-trap',
      manufacturer: 'Acme',
      modelNumber: null,
      serialNumber: 'SN-1',
      quantity: 2,
      installedAt: AT,
    },
  ],
  outcome: { summary: 'The trap was replaced.', recordedAt: AT },
  actions: { version: 7, canSignOff: true, canReport: true },
};
const render = (view: CompletedWorkView, outcome: 'completed' | 'closed' = 'completed') =>
  renderToStaticMarkup(
    <CompletedWork
      view={view}
      outcome={outcome}
      stale={false}
      onRetry={noop}
      requestId={REQUEST}
    />,
  );

describe('FIX-HO-014 D-5: the completion page', () => {
  it('AC-1: the technician record is labelled and set apart from the preliminary result', () => {
    const html = render(VIEW);
    expect(html).toContain('Recorded by your technician');
    expect(html).toContain('data-testid="completion-separate"');
    expect(html).toContain('separate from the preliminary result of your diagnosis');
    expect(html).toContain('The trap was cracked.');
    expect(html).toContain('P-trap');
    expect(html).toContain('Quantity: 2');
    expect(html).toContain('Make: Acme');
    expect(html).toContain('Serial number: SN-1');
    expect(html).not.toContain('Model:');
    expect(html).toContain('The trap was replaced.');
  });

  it('H-6, H-8: the view itself draws no control; the screen passes the controls it drew from the read', () => {
    const html = render(VIEW);
    expect(html).not.toMatch(/<form|<button|completion-signoff|completion-problem/);
    const withControls = renderToStaticMarkup(
      <CompletedWork
        view={VIEW}
        outcome="completed"
        stale={false}
        onRetry={noop}
        requestId={REQUEST}
        controls={<p data-testid="the-controls">controls</p>}
      />,
    );
    // the controls come after the record and the outcome
    expect(withControls.indexOf('the-controls')).toBeGreaterThan(
      withControls.indexOf('completion-outcome'),
    );
  });

  it('D-6 and OD-W7-07 A: no money word and no window, countdown or close, in every state', () => {
    const empty: CompletedWorkView = {
      findings: [],
      parts: [],
      outcome: null,
      actions: { version: 7, canSignOff: false, canReport: false },
    };
    const pages = [
      render(VIEW),
      render(empty, 'closed'),
      render({ ...VIEW, outcome: { summary: null, recordedAt: AT } }),
      renderToStaticMarkup(
        <NotComplete outcome="in_progress" stale={false} onRetry={noop} requestId={REQUEST} />,
      ),
      renderToStaticMarkup(<CompletionInactive requestId={REQUEST} />),
      renderToStaticMarkup(<CompletionNoWorkOrder />),
      renderToStaticMarkup(<CompletionUnreadable onRetry={noop} />),
    ];
    for (const html of pages) {
      const text = html.replace(/<[^>]+>/g, ' ');
      expect(MONEY.test(text), text).toBe(false);
      expect(WINDOW.test(text), text).toBe(false);
    }
    expect(pages[1]).toContain('No outcome is recorded yet.');
    expect(pages[1]).toContain('Your technician recorded no findings.');
    expect(pages[2]).toContain('Fixora recorded an outcome.');
  });

  it('D-3: the work status card links the completion page only while the server state says completed or closed', () => {
    const href = `/service/${REQUEST}/complete`;
    for (const outcome of ['completed', 'closed'] as const)
      expect(
        renderToStaticMarkup(
          <WorkStatusCard outcome={outcome} stale={false} onRetry={noop} completeHref={href} />,
        ),
      ).toContain('data-testid="service-work-complete-link"');
    for (const outcome of ['in_progress', 'change_waiting', 'cancelled', 'neutral'] as const)
      expect(
        renderToStaticMarkup(
          <WorkStatusCard outcome={outcome} stale={false} onRetry={noop} completeHref={href} />,
        ),
      ).not.toContain('service-work-complete-link');
    // the completion page itself does not link to itself
    expect(render(VIEW)).not.toContain('service-work-complete-link');
  });
});
