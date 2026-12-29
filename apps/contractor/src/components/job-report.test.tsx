import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  type JobReport,
  END_REASON_LABEL,
  JOB_REPORT_VIEWED,
  WORK_ORDER_STATE_LABEL,
} from '../lib/job-report';
import type { OrgView } from '../lib/org-context';
import { ROUTES } from '../lib/routes';
import { render, testServices } from '../lib/test-services';
import {
  JobReportFailed,
  JobReportFrame,
  JobReportRefused,
  JobReportView,
  NOTHING_YET,
  ReadAt,
} from './job-report';

const rows = (table: Readonly<Record<string, string>>, counts: Record<string, number> = {}) =>
  Object.entries(table).map(([key, label]) => ({ label, count: counts[key] ?? 0, known: true }));

const report = (over: Partial<JobReport> = {}): JobReport => ({
  readAt: 'Nov 27, 2026, 2:05 PM UTC',
  asOf: '2026-11-27T14:05:09.123Z',
  live: 2,
  ended: rows(END_REASON_LABEL, { WORK_COMPLETED: 7 }),
  byState: rows(WORK_ORDER_STATE_LABEL, { CLOSED: 3, IN_PROGRESS: 1 }),
  nothingYet: false,
  ...over,
});

const cells = (markup: string): string[] =>
  [...markup.matchAll(/<td data-testid="count">(\d+)<\/td>/g)].map((m) => m[1] ?? '');

describe('the job report view (FIX-CON-009 Part 2)', () => {
  it('renders two tables with captions, column and row headers, every row with its count, zero included', () => {
    const markup = renderToStaticMarkup(<JobReportView report={report()} />);
    expect(markup.match(/<table/g)).toHaveLength(2);
    expect(markup).toContain('<caption>Jobs given to your company</caption>');
    expect(markup).toContain('<caption>Where the work stands</caption>');
    expect(markup.match(/<th scope="col">/g)).toHaveLength(4);
    // 1 live + 4 ended reasons + 15 states, each a row header with its count
    expect(markup.match(/<th scope="row">/g)).toHaveLength(20);
    expect(cells(markup)).toEqual([
      // the live count, then the rows with work, then the rows at zero
      ...['2', '7', '0', '0', '0'],
      ...['1', '3'],
      ...Array.from({ length: 13 }, () => '0'),
    ]);
    expect(markup).toContain('<th scope="row">Open now</th>');
    expect(markup).toContain('<th scope="row">Ended: Work completed</th>');
    expect(markup).not.toContain(NOTHING_YET);
  });

  it('derives nothing: no total, share, rate, ranking, comparison, period or target', () => {
    const markup = renderToStaticMarkup(<JobReportView report={report()} />);
    expect(markup).not.toMatch(
      /total|%|percent|rate|average|rank|score|best|worst|compared|this week|this month|target|goal|performance|<svg|<canvas/i,
    );
    // the counts shown are exactly the ones given: no extra number appears
    expect(
      cells(markup)
        .map(Number)
        .reduce((a, b) => a + b, 0),
    ).toBe(13);
    expect(markup.match(/data-testid="count-row"/g)).toHaveLength(20);
  });

  it('keeps the rows at zero on the page behind one closed "Show every status"', () => {
    const markup = renderToStaticMarkup(<JobReportView report={report()} />);
    const hidden = markup.match(/<tr[^>]*hidden=""[^>]*>/g) ?? [];
    expect(hidden).toHaveLength(16);
    expect(hidden.every((row) => row.includes('data-zero="true"'))).toBe(true);
    expect(markup.match(/aria-expanded="false"/g)).toHaveLength(1);
    expect(markup).toContain('Show every status');
    // the live count is always shown, at zero as well
    const none = renderToStaticMarkup(<JobReportView report={report({ live: 0 })} />);
    expect(none.match(/<tr[^>]*hidden=""[^>]*>/g)).toHaveLength(16);
  });

  it('says plainly that every count is zero, and still shows every row', () => {
    const markup = renderToStaticMarkup(
      <JobReportView
        report={report({
          live: 0,
          ended: rows(END_REASON_LABEL),
          byState: rows(WORK_ORDER_STATE_LABEL),
          nothingYet: true,
        })}
      />,
    );
    expect(markup).toContain(NOTHING_YET);
    expect(markup).toContain('role="status"');
    expect(cells(markup)).toHaveLength(20);
    expect(cells(markup).every((c) => c === '0')).toBe(true);
  });

  it('shows an unknown key from a newer server as its own row, marked unknown', () => {
    const markup = renderToStaticMarkup(
      <JobReportView
        report={report({
          byState: [
            ...rows(WORK_ORDER_STATE_LABEL),
            { label: 'Unknown status', count: 4, known: false },
          ],
        })}
      />,
    );
    expect(markup).toContain('data-known="false"');
    expect(markup).toContain('<th scope="row">Unknown status</th><td data-testid="count">4</td>');
    // it has work, so it is in sight and never among the rows at zero
    const row = /<tr[^>]*data-known="false"[^>]*>/.exec(markup)?.[0];
    expect(row).toBeDefined();
    expect(row).not.toMatch(/hidden|data-zero/);
  });

  it('refuses calmly, naming no other company', () => {
    const markup = renderToStaticMarkup(<JobReportRefused />);
    expect(markup).toContain('data-state="forbidden"');
    expect(markup).toContain('The job report is not available');
    expect(markup).not.toMatch(/company|organization|another|other/i);
  });
});

describe('review fix round (FIX-CON-009 Part 2, PR #478)', () => {
  const ORG = '33333333-3333-4333-8333-333333333333';
  const ready = (role: 'contractor_admin' | 'technician'): OrgView => ({
    phase: 'ready',
    organizationId: ORG,
    name: 'Acme Plumbing LLC',
    role,
  });
  const noop = () => undefined;

  it('MINOR-1: the funnel report is exactly kind, name and route, and the reporter delivers it', () => {
    expect(JOB_REPORT_VIEWED).toEqual({
      kind: 'funnel',
      name: 'job_report_viewed',
      route: ROUTES.jobs,
    });
    const { services, reports } = testServices();
    services.reporter.report(JOB_REPORT_VIEWED);
    expect(reports).toEqual([{ kind: 'funnel', name: 'job_report_viewed', route: '/jobs' }]);
    // the screen sends that constant and no inline funnel report of its own
    const source = readFileSync(join(import.meta.dirname, 'job-report.tsx'), 'utf8');
    expect(source.match(/reporter\.report\(/g)).toHaveLength(2);
    expect(source).toContain('reporter.report(JOB_REPORT_VIEWED)');
    expect(source).not.toMatch(/kind: 'funnel'/);
  });

  it('MINOR-1: a technician-role view mounts the refusal and not the body that reads the server', () => {
    let calls = 0;
    const { services } = testServices();
    const counted = {
      ...services,
      api: {
        call: () => {
          calls += 1;
          return Promise.reject(new Error('no network'));
        },
      },
    } as typeof services;
    const technician = render(counted, <JobReportFrame view={ready('technician')} retry={noop} />);
    expect(technician).toContain('data-state="forbidden"');
    expect(technician).toContain('The job report is not available');
    expect(technician).not.toContain('<h1>Jobs</h1>');
    expect(technician).not.toContain('data-state="loading"');
    expect(technician).not.toContain('data-testid="report-read-at"');
    // the administrator's view does mount the body (its first state is loading)
    const admin = render(counted, <JobReportFrame view={ready('contractor_admin')} retry={noop} />);
    expect(admin).toContain('<h1>Jobs</h1>');
    expect(admin).toContain('data-state="loading"');
    expect(admin).toContain('data-testid="report-read-at"');
    // a static render runs no effect, so no request either way; the browser specs count them
    expect(calls).toBe(0);
  });

  it.each(['validation', 'not_found', 'unexpected', 'unavailable', 'conflict'] as const)(
    'MINOR-2: a failed read (%s) always offers a retry',
    (state) => {
      const markup = renderToStaticMarkup(
        <JobReportFailed state={state} reference="c-1" onRetry={noop} />,
      );
      expect(markup).toContain('Try again');
      expect(markup).toContain('c-1');
      expect(renderToStaticMarkup(<JobReportFailed state={state} onRetry={noop} />)).toContain(
        'Try again',
      );
    },
  );

  it('MINOR-3: the read time is a <time> with its machine value, in a polite live region that is there even while counting', () => {
    const shown = renderToStaticMarkup(<ReadAt report={report()} />);
    expect(shown).toContain('role="status"');
    expect(shown).toContain('aria-live="polite"');
    expect(shown).toContain(
      'Updated <time dateTime="2026-11-27T14:05:09.123Z">Nov 27, 2026, 2:05 PM UTC</time>.',
    );
    const empty = renderToStaticMarkup(<ReadAt report={undefined} />);
    expect(empty).toContain('aria-live="polite"');
    expect(empty).not.toContain('Updated');
  });
});
