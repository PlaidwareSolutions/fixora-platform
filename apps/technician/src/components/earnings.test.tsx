import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { EarningsDisplay, EarningsView } from '../lib/earnings';
import { EarningsBody, EarningsList } from './earnings';

const view = (over: Partial<EarningsView> = {}): EarningsView => ({
  contractorId: '33333333-3333-4333-8333-333333333333',
  asOf: '2030-01-05T15:00:00Z',
  hasMore: false,
  jobs: [
    {
      workOrderId: 'w1',
      completedAt: '2030-01-04T15:00:00Z',
      payouts: [{ status: 'PAID', statusChangedAt: '2030-01-05T10:00:00Z' }],
    },
    { workOrderId: 'w2', completedAt: '2030-01-03T15:00:00Z', payouts: [] },
  ],
  ...over,
});
const list = (v: EarningsView) => renderToStaticMarkup(<EarningsList view={v} headingId="h" />);
const body = (d: EarningsDisplay) =>
  renderToStaticMarkup(<EarningsBody display={d} headingId="h" />);

describe('the earnings list (FIX-TECH-013 D-9, D-10)', () => {
  it('each job in the server order with its payout status in words; none is "No payout recorded yet"', () => {
    const out = list(view());
    expect(out.match(/data-testid="earnings-job"/g)).toHaveLength(2);
    expect(out.indexOf('data-work-order-id="w1"')).toBeLessThan(
      out.indexOf('data-work-order-id="w2"'),
    );
    expect(out).toContain('data-status="PAID"');
    expect(out).toContain('Paid to your company');
    expect(out).toContain('No payout recorded yet');
    expect(out).toContain('Sat, Jan 5');
    expect(out).not.toContain('earnings-more');
  });

  it('no amount, currency or money sign is ever drawn', () => {
    expect(list(view())).not.toMatch(/\$|USD|amount/i);
  });

  it('an unknown status is shown as "Status not known" with its code', () => {
    const out = list(
      view({
        jobs: [
          {
            workOrderId: 'w1',
            completedAt: '2030-01-04T15:00:00Z',
            payouts: [{ status: 'SOMETHING_NEW', statusChangedAt: '2030-01-05T10:00:00Z' }],
          },
        ],
      }),
    );
    expect(out).toContain('Status not known');
    expect(out).toContain('<code data-testid="payout-status-code">SOMETHING_NEW</code>');
  });

  it('empty and has-more are stated', () => {
    expect(list(view({ jobs: [] }))).toContain('earnings-empty');
    expect(list(view({ hasMore: true }))).toContain(
      'Only your 50 most recent completed jobs are shown.',
    );
  });

  it('no control of any kind in the list: no button, form, input or link (no payout action)', () => {
    expect(list(view())).not.toMatch(/<button|<form|<input|<a /);
  });
});

describe('current and stale (D-11)', () => {
  it('a current list says when Fixora answered and carries no stale notice', () => {
    const out = body({ kind: 'current', view: view() });
    expect(out).toContain('data-testid="earnings-current"');
    expect(out).not.toContain('earnings-stale');
  });

  it('a stale list is marked "Not current" in words with the reason and the time Fixora answered', () => {
    for (const reason of ['offline', 'read_failed', 'checking'] as const) {
      const out = body({ kind: 'stale', view: view(), reason });
      expect(out).toContain(`data-reason="${reason}"`);
      expect(out).toContain('<strong>Not current.</strong>');
      expect(out).toContain('Fixora last answered at Sat, Jan 5');
      expect(out).not.toContain('earnings-current');
      expect(out).toContain('data-testid="earnings-list"');
    }
  });

  it('a refusal shows no list; another failure shows its state and no list', () => {
    const refused = body({ kind: 'error', state: 'forbidden', correlationId: 'c' });
    expect(refused).toContain('earnings-unavailable');
    expect(refused).not.toContain('earnings-list');
    const failed = body({ kind: 'error', state: 'unavailable', correlationId: 'c' });
    expect(failed).toContain('earnings-error');
    expect(failed).not.toContain('earnings-list');
  });
});
