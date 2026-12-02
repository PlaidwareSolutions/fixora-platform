import { describe, expect, it } from 'vitest';

import { ageOf, filtersFrom, queueLabel, searchOf, takeable } from './filters';

/** The queue page's URL filters (FIX-OPSW-002 D-1, D-4): only the server's values, in one order. */
describe('the filters of the URL', () => {
  it('reads the server’s values and drops anything else', () => {
    const search = new URLSearchParams('state=ASSIGNED&assignee=me&order=newest&limit=5&user_id=x');
    expect(filtersFrom(search)).toEqual({ state: 'ASSIGNED', assignee: 'me', order: 'newest' });
    expect(
      filtersFrom(
        new URLSearchParams(
          'state=CLOSED&assignee=11111111-1111-4111-8111-111111111111&order=random',
        ),
      ),
    ).toEqual({});
    expect(filtersFrom(new URLSearchParams('state=assigned&assignee=ME'))).toEqual({});
  });

  it('writes them in a fixed order, with no empty value', () => {
    expect(searchOf({})).toBe('');
    expect(searchOf({ order: 'newest', state: 'OPEN' })).toBe('?state=OPEN&order=newest');
    expect(searchOf({ assignee: 'unassigned' })).toBe('?assignee=unassigned');
  });

  it('round-trips', () => {
    const filters = { state: 'ESCALATED', assignee: 'me', order: 'oldest' } as const;
    expect(filtersFrom(new URLSearchParams(searchOf(filters)))).toEqual(filters);
  });
});

describe('the age and labels (D-3, D-7)', () => {
  const now = new Date('2026-12-01T12:00:00.000Z');

  it('is whole hours under two days and whole days after, never a band', () => {
    expect(ageOf('2026-12-01T11:59:00.000Z', now)).toBe('0 hours');
    expect(ageOf('2026-12-01T11:00:00.000Z', now)).toBe('1 hour');
    expect(ageOf('2026-11-29T12:00:01.000Z', now)).toBe('47 hours');
    expect(ageOf('2026-11-29T12:00:00.000Z', now)).toBe('2 days');
    expect(ageOf('2026-11-20T12:00:00.000Z', now)).toBe('11 days');
    expect(ageOf('not a time', now)).toBe('Unknown');
    // a clock behind the server never shows a negative age
    expect(ageOf('2026-12-01T13:00:00.000Z', now)).toBe('0 hours');
  });

  it('names the queues from a closed map and shows an unknown key as sent', () => {
    expect(queueLabel('DISPATCH')).toBe('Dispatch');
    expect(queueLabel('COMPLAINT_CLAIM')).toBe('Complaints and claims');
    expect(queueLabel('PAYMENT')).toBe('Payments');
    expect(queueLabel('LATER_KIND')).toBe('LATER_KIND');
    expect(queueLabel('constructor')).toBe('constructor');
  });

  it('never offers Take on a RESOLVED or CLOSED case', () => {
    expect(takeable('OPEN')).toBe(true);
    expect(takeable('ESCALATED')).toBe(true);
    expect(takeable('RESOLVED')).toBe(false);
    expect(takeable('CLOSED')).toBe(false);
  });
});
