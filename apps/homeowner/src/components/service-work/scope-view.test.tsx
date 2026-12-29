import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ScopeView } from '../../lib/service-work/read';
import type { WorkOutcome } from '../../lib/service-work/work-status';
import { ScopeDetails, ScopeInactive, ScopeNoWorkOrder, ScopeUnreadable } from './scope-view';
import { WORK_COPY, WorkStatusCard, WorkUnavailable } from './work-status';

const noop = () => undefined;
const MONEY =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund|\bamount/i;
/** No promise of a time or an outcome (lesson 9). */
const PROMISE =
  /\bwill\b|\bsoon\b|\bshortly\b|\bminutes?\b|\bguarantee|\bwithin\b|\bby (today|tomorrow)/i;
const OUTCOMES = Object.keys(WORK_COPY) as WorkOutcome[];
const AT = '2030-03-01T15:30:00.000Z';
const v = (id: string, number: number, text: string) => ({ id, number, text, recordedAt: AT });

describe('FIX-HO-011 section 3: the work status card', () => {
  it('every outcome has a title and a line, with no money word and no promise', () => {
    for (const outcome of OUTCOMES) {
      const html = renderToStaticMarkup(
        <WorkStatusCard outcome={outcome} stale={false} onRetry={noop} />,
      );
      expect(html).toContain(WORK_COPY[outcome].title.replace(/'/g, '&#x27;'));
      expect(MONEY.test(html), outcome).toBe(false);
      expect(PROMISE.test(html), outcome).toBe(false);
    }
  });

  it('no dead end: where the next step lies outside this app, support is linked', () => {
    for (const outcome of [
      'change_waiting',
      'change_declined',
      'completed',
      'cancelled',
      'neutral',
    ] as const) {
      const html = renderToStaticMarkup(
        <WorkStatusCard outcome={outcome} stale={false} onRetry={noop} />,
      );
      expect(html, outcome).toContain('data-testid="service-work-support"');
      expect(html).toContain('href="/support"');
    }
  });

  it('OD-W5-05: no line tells the reader they are the one who decides (members read it too)', () => {
    for (const outcome of OUTCOMES)
      expect(
        /awaiting you|your answer|you (must|need to|can) (approve|answer|decide)/i.test(
          WORK_COPY[outcome].text + WORK_COPY[outcome].title,
        ),
      ).toBe(false);
  });

  it('never uses the app-wide status selectors; it links the scope screen when asked; a stale read says so', () => {
    const html = renderToStaticMarkup(
      <WorkStatusCard outcome="in_progress" stale onRetry={noop} scopeHref="/service/x/scope" />,
    );
    expect(html).not.toMatch(/role="status"|data-state=|class="state"/);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('href="/service/x/scope"');
    expect(html).toContain('This may be out of date.');
    expect(renderToStaticMarkup(<WorkUnavailable onRetry={noop} />)).not.toMatch(
      /role="status"|data-state=|class="state"/,
    );
  });
});

describe('FIX-HO-011 D-5: the scope details', () => {
  const view: ScopeView = {
    outcome: 'change_waiting',
    current: v('a', 1, 'Clear the line'),
    proposedId: 'b',
    versions: [v('a', 1, 'Clear the line'), v('b', 2, 'Also <b>the</b> trap'), v('c', 3, 'Old')],
  };

  it('labels the technician-confirmed scope apart from the diagnosis result (AC-1)', () => {
    const html = renderToStaticMarkup(<ScopeDetails view={view} stale={false} onRetry={noop} />);
    expect(html).toContain('The work your technician confirmed');
    expect(html).toContain('Version 1');
    expect(html).toContain('separate from the preliminary result of your diagnosis');
    expect(html).toContain(`dateTime="${AT}"`);
  });

  it('labels each version by the server links only: current, proposed and not approved, not current', () => {
    const html = renderToStaticMarkup(<ScopeDetails view={view} stale={false} onRetry={noop} />);
    expect(html.match(/data-label="(\w+)"/g)).toEqual([
      'data-label="current"',
      'data-label="proposed"',
      'data-label="other"',
    ]);
    expect(html).toContain('Proposed change, not approved');
    expect(html).toContain('Not the current version');
    // the server's words are text, never markup
    expect(html).toContain('Also &lt;b&gt;the&lt;/b&gt; trap');
  });

  it('no approve, reject, sign-off or evidence control and no money word anywhere (D-6)', () => {
    const html = renderToStaticMarkup(<ScopeDetails view={view} stale={false} onRetry={noop} />);
    expect(html).not.toMatch(/<button|<form|<input/);
    expect(MONEY.test(html)).toBe(false);
  });

  it('AC-2: no scope yet is an honest empty state', () => {
    const empty = renderToStaticMarkup(
      <ScopeDetails
        view={{ outcome: 'reviewing', current: null, proposedId: null, versions: [] }}
        stale={false}
        onRetry={noop}
      />,
    );
    expect(empty).toContain('The work is shown here once your technician confirms it.');
    expect(empty).not.toContain('The work your technician confirmed');
    // no scope: the line about the scope the technician confirmed is not there either
    expect(empty).not.toContain('This is the scope your technician confirmed');
    expect(empty).not.toContain('All versions');
    // work that ended without a scope: none is to come
    for (const outcome of ['cancelled', 'closed'] as const) {
      const ended = renderToStaticMarkup(
        <ScopeDetails
          view={{ outcome, current: null, proposedId: null, versions: [] }}
          stale={false}
          onRetry={noop}
        />,
      );
      expect(ended).toContain('No scope of work is confirmed for this visit.');
      expect(ended).not.toMatch(/once your technician|Nothing to show yet/);
    }
    expect(renderToStaticMarkup(<ScopeNoWorkOrder />)).toContain(
      'Your technician has not confirmed the work for this visit yet.',
    );
    const inactive = renderToStaticMarkup(<ScopeInactive requestId="r1" />);
    expect(inactive).toContain('href="/diagnose/request?request=r1"');
    expect(renderToStaticMarkup(<ScopeUnreadable onRetry={noop} />)).toContain('href="/support"');
  });
});
