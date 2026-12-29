import type { OpenCustomerConcernListResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ComplaintList } from './complaint-list';
import { ProblemCards } from './reported-problems';

/**
 * The problems customers reported (FIX-HO-014 Part 3's staff read), rendered to static markup: the
 * words as text, who sees the list and who may open a complaint from it. The reads, the paging, the
 * refusals and the filled form are proved in the browser suite (`e2e/specs/complaints.spec.ts`).
 */
const DATA: OpenCustomerConcernListResponse = {
  concerns: [
    {
      concern_id: '00000901-0000-4000-8000-000000000000',
      work_order_id: '00000601-0000-4000-8000-000000000000',
      service_request_id: '00000301-0000-4000-8000-000000000000',
      work_order_state: 'CUSTOMER_REVIEW',
      work_order_version_read: 7,
      statement: '<img src=x> still drips',
      reported_at: '2026-12-01T10:00:00.000Z',
    },
  ],
  next_after: null,
};

const page = (permissions: readonly string[]): string => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    services,
    <ShellContext.Provider
      value={{ userId: '11111111-1111-4111-8111-111111111111', permissions: [...permissions] }}
    >
      <ComplaintList />
    </ShellContext.Provider>,
  );
};
const cards = (onOpen: (() => void) | undefined, openOff = false): string => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(services, <ProblemCards data={DATA} onOpen={onOpen} openOff={openOff} />);
};

describe('the problems customers reported', () => {
  it('shows the whole statement as text, the job and its state', () => {
    const markup = cards(undefined);
    expect(markup).toContain('&lt;img src=x&gt; still drips');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('Work order 00000601');
    expect(markup).toContain('Customer review');
    expect(markup).toContain('1 Dec 2026, 10:00 UTC');
    expect(markup).not.toContain('<button');
  });

  it('names the job on the button, which is off while the form is in use', () => {
    expect(cards(() => undefined)).toContain('Open a complaint on work order 00000601');
    expect(cards(() => undefined)).not.toContain('disabled');
    expect(cards(() => undefined, true)).toContain('disabled');
  });

  it('mounts the list only for a holder of its key, and says so to anyone else', () => {
    const holder = page(['risk.complaint.read', 'work-order.staff-read']);
    expect(holder).toContain('data-list="reported-problems"');
    expect(holder).not.toContain('problems-not-yours');
    const other = page(['risk.complaint.read']);
    expect(other).not.toContain('data-list="reported-problems"');
    expect(other).toContain('problems-not-yours');
  });
});
