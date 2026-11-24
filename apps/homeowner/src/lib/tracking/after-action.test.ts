import { describe, expect, it, vi } from 'vitest';

import { afterCancel, afterReschedule } from './after-action';

const APPT = '44444444-4444-4444-8444-444444444444';
const NEXT = '55555555-5555-4555-8555-555555555555';
const deps = () => ({
  setMode: vi.fn(),
  setConfirmed: vi.fn(),
  retryAppointment: vi.fn(),
  retryRequest: vi.fn(),
});

describe('after a reschedule the server answered (m3, m6; FIX-FUL-007 D-9)', () => {
  it('re-reads the request (it names the replacement) and the appointment; nothing moves the address', () => {
    for (const id of [NEXT, APPT, 'nonsense']) {
      const d = deps();
      afterReschedule(id, d);
      expect(d.retryRequest).toHaveBeenCalledTimes(1);
      expect(d.retryAppointment).toHaveBeenCalledTimes(1);
      expect(d.setConfirmed).toHaveBeenCalledWith('rescheduled');
      expect(d.setMode).toHaveBeenCalledWith('view');
    }
  });
  it('does nothing without an answer', () => {
    const d = deps();
    afterReschedule(undefined, d);
    for (const f of Object.values(d)) expect(f).not.toHaveBeenCalled();
  });
});

describe('after a cancel the server answered (m3)', () => {
  it('re-reads the request and the appointment', () => {
    const d = deps();
    afterCancel(APPT, d);
    expect(d.retryRequest).toHaveBeenCalledTimes(1);
    expect(d.retryAppointment).toHaveBeenCalledTimes(1);
    expect(d.setConfirmed).toHaveBeenCalledWith('cancelled');
    const none = deps();
    afterCancel(undefined, none);
    expect(none.retryRequest).not.toHaveBeenCalled();
  });
});
