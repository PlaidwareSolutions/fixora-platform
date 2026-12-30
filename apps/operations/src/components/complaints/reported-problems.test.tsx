import type { OpenCustomerConcernListResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { inUse } from '../claims/claim-forms';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ComplaintList, draftFor } from './complaint-list';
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

/** `configured`: with an API client, so that a read counts as being made. */
const page = (permissions: readonly string[], configured = false): string => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    configured ? { ...services, api: {} as NonNullable<typeof services.api> } : services,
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
    expect(markup).toContain('Dec 1, 2026, 4:00 AM CST');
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

  it('leaves Refresh to a person without the queue key, whose count is never asked for', () => {
    const refresh = (markup: string): string => {
      const button = /<button(?:(?!<button).)*?Refresh.*?<\/button>/s.exec(markup)?.[0];
      if (button === undefined) throw new Error('no Refresh button');
      return button;
    };
    const keys = ['risk.complaint.read', 'work-order.staff-read'];
    expect(refresh(page(keys, true))).not.toContain('disabled');
    // the count of a holder is being read, so the button waits for it
    expect(refresh(page([...keys, 'ops-queue.read'], true))).toContain('disabled');
  });

  it('fills the form with the job alone, and keeps what was chosen only for the same job', () => {
    const job = '00000601-0000-4000-8000-000000000000';
    const chosen = { subject: 'TECHNICIAN', category: 'LATE_ARRIVAL' };
    expect(draftFor({ workOrder: ` ${job.toUpperCase()} `, ...chosen }, job)).toEqual({
      workOrder: job,
      ...chosen,
    });
    for (const workOrder of ['', 'not a reference', '00000602-0000-4000-8000-000000000000']) {
      expect(draftFor({ workOrder, ...chosen }, job)).toEqual({
        workOrder: job,
        subject: '',
        category: '',
      });
    }
  });

  it('counts the form as in use while its action is confirmed or sent', () => {
    expect(inUse({ confirming: false, busy: false })).toBe(false);
    expect(inUse({ confirming: true, busy: false })).toBe(true);
    expect(inUse({ confirming: false, busy: true })).toBe(true);
  });
});
