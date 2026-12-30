import { describe, expect, it } from 'vitest';

import { WORKING_STATES } from '../cases/offer';
import { NOTHING_HEARD, hear, incidentQueue, incidentsCounted, isUrgent } from './urgent';
import type { OpsQueue } from './use-queue-data';

/** G-OPS-004-10 D-1, D-5, D-8: which case is urgent, and what a screen reader is told and when. */
const T1 = '2026-12-26T10:00:05.000Z';
const T2 = '2026-12-26T10:00:40.000Z';
const queue = (count: number, newest: string | null, key = 'SAFETY'): OpsQueue => ({
  id: '00000700-0000-4000-8000-000000000000',
  queue_key: key,
  open_case_count: 9,
  oldest_opened_at: T1,
  my_case_count: 0,
  untaken_incident_count: count,
  newest_untaken_incident_opened_at: newest,
});

describe('an open incident', () => {
  it('is urgent until it is resolved or closed, whoever holds it; no other subject ever is', () => {
    for (const state of WORKING_STATES) {
      expect(isUrgent({ subject_type: 'INCIDENT', state }), state).toBe(true);
      expect(isUrgent({ subject_type: 'WORK_ORDER', state }), state).toBe(false);
    }
    for (const state of ['RESOLVED', 'CLOSED'] as const) {
      expect(isUrgent({ subject_type: 'INCIDENT', state }), state).toBe(false);
    }
  });

  it('is looked for in every queue the server listed', () => {
    const safety = queue(1, T1);
    expect(incidentQueue([queue(0, null, 'DISPATCH'), safety])).toBe(safety);
    expect(incidentQueue([queue(0, null)])).toBeUndefined();
  });

  it('is unknown, not absent, when the API does not count incidents yet (D-10)', () => {
    const older = Object.fromEntries(
      Object.entries(queue(0, null)).filter(([name]) => !name.includes('untaken')),
    ) as unknown as OpsQueue;
    expect(incidentsCounted([queue(0, null)])).toBe(true);
    expect(incidentsCounted([queue(0, null), older])).toBe(false);
    expect(incidentQueue([older])).toBeUndefined();
  });

  it('is spoken when it appears and never again for the same answer', () => {
    const first = hear(NOTHING_HEARD, queue(1, T1));
    expect(first.spoken).toBe(
      'Urgent: incident. 1 incident is open and nobody has taken it. It may involve an injury, so look at it first. The newest was opened Dec 26, 2026, 4:00:05 AM CST.',
    );
    // the same answer read again is the same object: no render, nothing said
    expect(hear(first, queue(1, T1))).toBe(first);
    const second = hear(first, queue(2, T2));
    expect(second.spoken).toContain(
      '2 incidents are open and nobody has taken them. They may involve an injury, so look at them first.',
    );
    expect(second.spoken).not.toBe(first.spoken);
  });

  it('one taken while another arrives in the same minute is spoken, though the count did not change', () => {
    const first = hear(NOTHING_HEARD, queue(1, T1));
    const next = hear(first, queue(1, T2));
    expect(next.spoken).toContain('4:00:40 AM CST');
    expect(next.spoken).not.toBe(first.spoken);
  });

  it('a taken case is silent; one that waits again is spoken', () => {
    const two = hear(NOTHING_HEARD, queue(2, T2));
    const one = hear(two, queue(1, T1));
    expect(one.spoken).toBe('');
    expect(hear(one, queue(2, T2)).spoken).not.toBe('');
    expect(hear(one, undefined)).toEqual(NOTHING_HEARD);
  });
});
