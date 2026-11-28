import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { type JobReport, END_REASON_LABEL, WORK_ORDER_STATE_LABEL } from '../lib/job-report';
import { JobReportRefused, JobReportView, NOTHING_YET } from './job-report';

const rows = (table: Readonly<Record<string, string>>, counts: Record<string, number> = {}) =>
  Object.entries(table).map(([key, label]) => ({ label, count: counts[key] ?? 0, known: true }));

const report = (over: Partial<JobReport> = {}): JobReport => ({
  readAt: '2026-11-27, 14:05 UTC',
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
    expect(markup).toContain('<caption>Assignments</caption>');
    expect(markup).toContain('<caption>Work orders by state</caption>');
    expect(markup.match(/<th scope="col">/g)).toHaveLength(4);
    // 1 live + 4 ended reasons + 15 states, each a row header with its count
    expect(markup.match(/<th scope="row">/g)).toHaveLength(20);
    expect(cells(markup)).toEqual([
      '2',
      '0',
      '0',
      '7',
      '0',
      ...['0', '0', '0', '0', '0', '0', '0'],
      '1',
      '0',
      '0',
      '3',
      '0',
      '0',
      '0',
      '0',
    ]);
    expect(markup).toContain('<th scope="row">Live now</th>');
    expect(markup).toContain('<th scope="row">Ended: Work completed</th>');
    expect(markup).toContain('Counted at 2026-11-27, 14:05 UTC.');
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
  });

  it('refuses calmly, naming no other company', () => {
    const markup = renderToStaticMarkup(<JobReportRefused />);
    expect(markup).toContain('data-state="forbidden"');
    expect(markup).toContain('The job report is not available');
    expect(markup).not.toMatch(/company|organization|another|other/i);
  });
});
