import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { OrgView } from '../lib/org-context';
import { type PayoutReport, readPayouts } from '../lib/payouts';
import { render, testServices } from '../lib/test-services';
import { EXPORT_NOTE, NONE_YET, PayoutsBody, PayoutsFrame } from './payouts';

const ORG = '33333333-3333-4333-8333-333333333333';
const noop = () => undefined;
const report = (payouts: unknown[] = [], over: Record<string, unknown> = {}): PayoutReport => {
  const read = readPayouts(
    {
      contractor_id: ORG,
      as_of: '2026-12-01T14:05:09.123Z',
      has_more: false,
      payouts,
      ...over,
    },
    ORG,
  );
  if (read === undefined) throw new Error('fixture unreadable');
  return read;
};
const row = {
  payout_id: '44444444-4444-4444-8444-444444444441',
  work_order_id: '66666666-6666-4666-8666-666666666661',
  status: 'FAILED',
  status_changed_at: '2026-11-30T10:00:00.000Z',
  recorded_at: '2026-11-29T09:00:00.000Z',
  amount: { amount_minor: 8_200, currency: 'USD' },
};
const ready = (role: 'contractor_admin' | 'technician'): OrgView => ({
  phase: 'ready',
  organizationId: ORG,
  name: 'Acme',
  role,
});
const body = (display: Parameters<typeof PayoutsBody>[0]['display']) =>
  renderToStaticMarkup(<PayoutsBody display={display} onExport={noop} onRetry={noop} />);

describe('the payouts screen (FIX-CON-010)', () => {
  it('shows each payout: status in words, the amount paid out, a table with a caption', () => {
    const markup = body({ kind: 'current', report: report([row]) });
    expect(markup).toContain('<caption>Payouts to your company</caption>');
    expect(markup).toContain('The payout did not go through. Contact Fixora support');
    expect(markup).toContain('$82.00');
    expect(markup).toContain('Updated');
    expect(markup).toContain('data-testid="payouts-export"');
  });

  it('a work order shows its short reference and opens to the whole one, not only on hover', () => {
    const markup = body({ kind: 'current', report: report([row]) });
    expect(markup).toMatch(
      new RegExp(`<summary><code>66666666</code></summary><code>${row.work_order_id}</code>`),
    );
    expect(markup).not.toContain('title=');
  });

  it('a state newer than this app reads as words with its code, and the rest of the report stays (D-10)', () => {
    const markup = body({
      kind: 'current',
      report: report([
        { ...row, status: 'ON_REVIEW' },
        { ...row, payout_id: '44444444-4444-4444-8444-444444444442' },
      ]),
    });
    expect(markup).toContain('Status not known: On review');
    expect(markup).toContain('The payout did not go through. Contact Fixora support');
    expect(markup.match(/\$82\.00/g)).toHaveLength(2);
    expect(markup).toContain('data-testid="payouts-export"');
    // the code stands beside unknown words only
    expect(markup).not.toContain('FAILED</');
  });

  it('none recorded: the empty state, and nothing to export (G-COM-002-6)', () => {
    const markup = body({ kind: 'current', report: report() });
    expect(markup).toContain(NONE_YET);
    expect(markup).not.toContain('payouts-export');
  });

  it('a stale report is marked "Not current" with the time Fixora answered, and the export is withdrawn (D-7, D-9)', () => {
    for (const reason of ['offline', 'read_failed', 'checking'] as const) {
      const markup = body({ kind: 'stale', report: report([row]), reason });
      expect(markup).toContain('Not current.');
      expect(markup).toContain('Dec 1, 2026, 2:05 PM UTC');
      expect(markup).not.toContain('payouts-export');
      expect(markup).not.toContain('payouts-current');
      expect(markup).toContain('$82.00');
    }
  });

  it('FIX-COM-005 box 4: what was decided about an unfinished job, and that it is not a payout', () => {
    const jobs = [
      {
        work_order_id: row.work_order_id,
        outcome: 'CHARGED',
        // an API older than this app still sends them: they are never shown (OD-W6-20 option A)
        amount: { amount_minor: 4_000, currency: 'USD' },
        given_back: { amount_minor: 1_250, currency: 'USD' },
        decided_at: '2026-11-30T10:00:00.000Z',
      },
      {
        work_order_id: '66666666-6666-4666-8666-666666666662',
        outcome: 'NOTHING_CHARGED',
        decided_at: '2026-11-29T10:00:00.000Z',
      },
      {
        work_order_id: '66666666-6666-4666-8666-666666666663',
        outcome: 'BEING_CHECKED',
        decided_at: '2026-11-28T10:00:00.000Z',
      },
    ];
    const markup = body({ kind: 'current', report: report([], { unfinished_jobs: jobs }) });
    expect(markup).toContain('The homeowner was charged');
    expect(markup).not.toMatch(/\$|40\.00|12\.50|[Gg]iven back/);
    expect(markup).toContain('Nothing was charged to the homeowner');
    expect(markup).toContain('A person at Fixora is checking the charge');
    // what it is, and what the company can do
    expect(markup).toContain('This list is not a payout and shows no amounts.');
    expect(markup).toContain('the payout is listed above with its amount');
    expect(markup).toContain('If you expected pay for one of these jobs');
    expect(markup).toContain('href="/support"');
    // no payout came of it; the file holds the jobs shown
    expect(markup).toContain(NONE_YET);
    expect(markup).toContain('data-testid="payouts-export"');
    expect(body({ kind: 'current', report: report([row]) })).not.toContain('unfinished-job');
  });

  it('G-COM-005-16: a job whose pay waits for Fixora is told, without an amount or a promise', () => {
    const waiting = [
      {
        work_order_id: '0a1b2c3d-4e5f-4a6b-8c7d-000000000901',
        since: '2026-11-30T10:00:00.000Z',
      },
    ];
    const markup = body({ kind: 'current', report: report([], { pay_waiting: waiting }) });
    expect(markup).toContain('Pay on hold');
    expect(markup).toContain('Your company’s pay for them waits until that is settled.');
    expect(markup).toContain('Nov 30, 2026, 10:00 AM UTC');
    expect(markup.match(/data-testid="pay-waiting-job"/g)).toHaveLength(1);
    expect(markup).toContain('data-testid="payouts-export"');
    expect(body({ kind: 'current', report: report([row]) })).not.toContain('pay-waiting');
  });

  it('beside other lists the page says that the export holds every row, and where an amount is', () => {
    const waiting = [{ work_order_id: row.work_order_id, since: '2026-11-30T10:00:00.000Z' }];
    const ended = [
      {
        work_order_id: row.work_order_id,
        outcome: 'CHARGED',
        decided_at: '2026-11-30T10:00:00.000Z',
      },
    ];
    for (const lists of [{ pay_waiting: waiting }, { unfinished_jobs: ended }]) {
      expect(body({ kind: 'current', report: report([row], lists) })).toContain(EXPORT_NOTE);
      // also when they are the only rows
      expect(body({ kind: 'current', report: report([], lists) })).toContain(EXPORT_NOTE);
      expect(
        body({ kind: 'stale', reason: 'offline', report: report([row], lists) }),
      ).not.toContain('payouts-export');
    }
    expect(body({ kind: 'current', report: report([row]) })).not.toContain(EXPORT_NOTE);
  });

  it('older payouts beyond the bound are said to be left out of the screen and the export', () => {
    expect(body({ kind: 'current', report: report([row], { has_more: true }) })).toContain(
      'Older payouts are not listed here or in the export.',
    );
  });

  it('a refusal or an unreadable answer shows nothing of any report', () => {
    const refused = body({ kind: 'refused' });
    expect(refused).toContain('The payout report is not available');
    expect(refused).not.toContain('USD');
    expect(body({ kind: 'unreadable' })).not.toContain('<table');
  });

  it('a technician-role view mounts the refusal and not the panel that reads the server (D-2)', () => {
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
    const technician = render(counted, <PayoutsFrame view={ready('technician')} retry={noop} />);
    expect(technician).toContain('The payout report is not available');
    expect(technician).not.toContain('<h1>Payouts</h1>');
    const admin = render(counted, <PayoutsFrame view={ready('contractor_admin')} retry={noop} />);
    expect(admin).toContain('<h1>Payouts</h1>');
    expect(admin).toContain('data-state="loading"');
    expect(calls).toBe(0);
  });

  it('D-11: no payout action; the only controls are the export and the re-read; nothing stored', () => {
    const source = readFileSync(join(import.meta.dirname, 'payouts.tsx'), 'utf8');
    expect(source.match(/<button/g)).toHaveLength(2);
    expect(source).not.toMatch(/<form|<input|<select|<a\s/);
    expect(source.match(/api\.call\(/g)).toHaveLength(1);
    expect(source).toContain("api.call('listContractorPayoutsV2'");
    expect(source).not.toMatch(/Storage|indexedDB|caches\./);
  });
});
