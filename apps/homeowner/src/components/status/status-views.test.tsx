import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { schema, validate } from '../../lib/property-dashboard/contract-schema.test-support';
import { CASE_ID, status } from '../../lib/status/fixtures.test-support';
import { STEP_VIEWS } from '../../lib/status/steps';
import { StatusView } from './status-views';

/**
 * FIX-HO-006 AC-01, AC-04, AC-06, AC-07 at the view level: every step shows the server's text and
 * nothing the server did not say; a stop replaces the progress; a stale status is labelled; the
 * live region exists exactly where the status can change.
 */
const noop = () => undefined;
const html = (data = status(), over: { stale?: boolean; updatedAt?: Date } = {}): string =>
  renderToStaticMarkup(
    <StatusView
      caseId={CASE_ID}
      data={data}
      stale={over.stale ?? false}
      updatedAt={over.updatedAt}
      onRetry={noop}
    />,
  );

describe('every step shows the server text for that step (AC-01)', () => {
  it('the fixtures are valid against the generated schema', () => {
    for (const step of Object.keys(STEP_VIEWS)) {
      expect(
        validate(schema('AnalysisStatusResponse'), status({ step: step as never })),
        step,
      ).toEqual([]);
    }
  });

  it.each(Object.keys(STEP_VIEWS))('%s shows its own title and text, verbatim', (step) => {
    const markup = html(status({ step: step as never }));
    expect(markup).toContain(`SERVER TITLE ${step}`);
    expect(markup).toContain(`SERVER TEXT ${step}`);
    expect(markup).toContain(`data-step="${step}"`);
  });

  it('an unknown step is the neutral view and shows no server step text', () => {
    const markup = html(status({ step: 'FROM_A_NEWER_SERVER' as never }));
    expect(markup).toContain('data-testid="status-neutral"');
    expect(markup).not.toContain('SERVER TITLE');
  });
});

describe('the stop replaces the status (AC-04)', () => {
  const stopped = status({
    step: 'STOPPED',
    status: 'CLOSED',
    safety_notice: 'SERVER SAFETY WORDING',
  });

  it('shows the server wording as an alert, with the support path and no progress', () => {
    const markup = html(stopped);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('SERVER SAFETY WORDING');
    expect(markup).toContain('href="/support"');
    expect(markup).not.toContain('status-live');
    expect(markup).not.toContain('status-refresh');
    expect(markup).not.toContain('Back to home');
  });

  it('a stop with no server safety wording invents none', () => {
    const markup = html({ ...stopped, safety_notice: null });
    expect(markup).not.toContain('safety-notice');
    expect(markup).toContain('SERVER TITLE STOPPED');
  });

  it('a stored review is shown as the server wording in progress, not as an alert', () => {
    const markup = html(
      status({ step: 'WAITING_FOR_PERSON', safety_notice: 'SERVER REVIEW WORDING' }),
    );
    expect(markup).toContain('SERVER REVIEW WORDING');
    expect(markup).not.toContain('role="alert"');
    expect(markup).toContain('status-live');
  });
});

describe('waits, stale data and the live region (AC-06, AC-07)', () => {
  it('a turnaround and a stuck sentence appear only when the server sends them', () => {
    const plain = html(status({ step: 'WITH_A_PERSON' }));
    expect(plain).not.toContain('status-turnaround');
    expect(plain).not.toContain('status-stuck');
    const both = html(
      status({
        step: 'WITH_A_PERSON',
        turnaround_notice: 'SERVER TURNAROUND',
        stuck: true,
        stuck_notice: 'SERVER STUCK',
      }),
    );
    expect(both).toContain('SERVER TURNAROUND');
    expect(both).toContain('SERVER STUCK');
    expect(both).toContain('href="/support"');
  });

  it('a stale status is labelled and offers a retry; a fresh one is not', () => {
    expect(html(status(), { stale: true })).toContain('data-testid="status-stale"');
    expect(html(status())).not.toContain('status-stale');
  });

  it('the live region holds the step title; the final steps have none to refresh', () => {
    expect(html(status({ step: 'RECEIVED' }))).toContain('aria-live="polite"');
    const ready = html(status({ step: 'READY' }));
    expect(ready).toContain('SERVER TITLE READY');
    expect(ready).not.toContain('status-refresh');
  });

  it('says while it waits that the page can be left, and where the problem is found again', () => {
    const waiting = html(status({ step: 'WAITING_FOR_PERSON' }));
    expect(waiting).toContain('data-testid="status-leave"');
    expect(waiting).toContain('href="/services"');
    expect(waiting).toContain('href="/account/preferences"');
    expect(html(status({ step: 'READY' }))).not.toContain('status-leave');
  });

  it('AC-07: one polite region holds the step and every sentence that can appear while polling', () => {
    const markup = html(
      status({
        step: 'WITH_A_PERSON',
        safety_notice: 'SERVER REVIEW WORDING',
        stuck: true,
        stuck_notice: 'SERVER STUCK',
        turnaround_notice: 'SERVER TURNAROUND',
      }),
      { stale: true },
    );
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup.match(/aria-live=/g)).toHaveLength(1);
    const start = markup.indexOf('data-testid="status-live"');
    const end = markup.indexOf('</div>', start);
    const region = markup.slice(start, end);
    for (const text of [
      'SERVER TITLE WITH_A_PERSON',
      'SERVER REVIEW WORDING',
      'SERVER STUCK',
      'SERVER TURNAROUND',
      'status-stale',
    ]) {
      expect(region, text).toContain(text);
    }
  });

  it('the ways forward are plain links to the capture and the questions', () => {
    const more = html(status({ step: 'MORE_EVIDENCE', status: 'DRAFT' }));
    expect(more).toContain(`href="/diagnose/capture?case=${CASE_ID}"`);
    const notSent = html(status({ step: 'NOT_SENT', status: 'DRAFT' }));
    expect(notSent).toContain(`href="/diagnose/intake?case=${CASE_ID}"`);
    expect(html(status({ step: 'RECEIVED' }))).not.toContain('status-action');
  });

  it('FIX-HO-007: only the READY step links to the result; being prepared has no link (H-Result)', () => {
    expect(html(status({ step: 'READY' }))).toContain(`href="/diagnose/result?case=${CASE_ID}"`);
    for (const step of Object.keys(STEP_VIEWS).filter((key) => key !== 'READY')) {
      expect(html(status({ step: step as never })), step).not.toMatch(/href="[^"]*result/);
    }
  });
});
