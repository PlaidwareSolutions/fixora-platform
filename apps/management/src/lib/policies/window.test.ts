import { describe, expect, it } from 'vitest';

import { EMPTY_WINDOW, instantText, windowOf } from './window';

/** Before every time below that a test calls future; the real clock passes them one day. */
const BEFORE = Date.parse('2026-12-01T12:00:00.000Z');

describe('the effective window (FIX-MGMT-004 D-5)', () => {
  it('is optional and sent as UTC instants', () => {
    expect(windowOf(EMPTY_WINDOW)).toEqual({ ok: true, from: null, to: null });
    const local = windowOf({ from: '2027-01-01T09:00', to: '' }, BEFORE);
    expect(local.ok && local.from).toBe(new Date('2027-01-01T09:00').toISOString());
  });

  it('refuses a start in the past (no back-dating, ADR-0010 PE-16)', () => {
    const now = Date.parse('2027-01-01T12:00:00.000Z');
    const past = new Date(now - 60_000);
    const local = (at: Date) =>
      `${String(at.getFullYear())}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    expect(windowOf({ from: local(past), to: '' }, now)).toMatchObject({
      ok: false,
      field: 'effective_from',
    });
    expect(windowOf({ from: local(new Date(now + 60_000)), to: '' }, now).ok).toBe(true);
  });

  it('an end needs a start and must be after it', () => {
    expect(windowOf({ from: '', to: '2027-01-01T09:00' }, BEFORE)).toMatchObject({
      ok: false,
      field: 'effective_to',
    });
    expect(windowOf({ from: '2027-01-02T09:00', to: '2027-01-01T09:00' }, BEFORE)).toMatchObject({
      ok: false,
      field: 'effective_to',
    });
    expect(windowOf({ from: '2027-01-01T09:00', to: '2027-01-01T09:00' }, BEFORE)).toMatchObject({
      ok: false,
      field: 'effective_to',
    });
    expect(windowOf({ from: '2027-01-01T09:00', to: '2027-01-01T09:01' }, BEFORE).ok).toBe(true);
  });

  it('says that a time in the hour the clocks jump over does not exist', () => {
    const now = Date.parse('2027-01-01T12:00:00.000Z');
    const text = 'This time does not exist: the clocks go forward.';
    expect(windowOf({ from: '2027-03-14T02:30', to: '' }, now)).toEqual({
      ok: false,
      field: 'effective_from',
      problem: text,
    });
    expect(windowOf({ from: '2027-03-01T09:00', to: '2027-03-14T02:30' }, now)).toMatchObject({
      field: 'effective_to',
      problem: text,
    });
    expect(windowOf({ from: 'soon', to: '' }, now)).toMatchObject({
      problem: 'Enter a date and time.',
    });
  });

  it('shows an instant as every staff screen does', () => {
    expect(instantText('2027-01-01T09:00:00.000Z')).toBe('Jan 1, 2027, 3:00 AM CST');
    expect(instantText(null, 'no end')).toBe('no end');
  });
});
