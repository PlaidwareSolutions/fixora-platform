import { describe, expect, it } from 'vitest';

import { EMPTY_WINDOW, instantText, windowOf } from './window';

describe('the effective window (FIX-MGMT-004 D-5)', () => {
  it('is optional and sent as UTC instants', () => {
    expect(windowOf(EMPTY_WINDOW)).toEqual({ ok: true, from: null, to: null });
    const local = windowOf({ from: '2027-01-01T09:00', to: '' });
    expect(local.ok && local.from).toBe(new Date('2027-01-01T09:00').toISOString());
  });

  it('an end needs a start and may not be before it', () => {
    expect(windowOf({ from: '', to: '2027-01-01T09:00' })).toMatchObject({
      ok: false,
      field: 'effective_to',
    });
    expect(windowOf({ from: '2027-01-02T09:00', to: '2027-01-01T09:00' })).toMatchObject({
      ok: false,
      field: 'effective_to',
    });
    expect(windowOf({ from: '2027-01-01T09:00', to: '2027-01-01T09:00' }).ok).toBe(true);
  });

  it('shows an instant in UTC', () => {
    expect(instantText('2027-01-01T09:00:00.000Z')).toBe('2027-01-01 09:00 UTC');
    expect(instantText(null, 'no end')).toBe('no end');
  });
});
