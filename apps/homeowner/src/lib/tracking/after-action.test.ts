import { describe, expect, it, vi } from 'vitest';

import { afterCancel, afterReschedule } from './after-action';

const REQ = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const NEXT = '55555555-5555-4555-8555-555555555555';
const deps = () => ({
  setMode: vi.fn(),
  setConfirmed: vi.fn(),
  retryAppointment: vi.fn(),
  retryRequest: vi.fn(),
  replaceTo: vi.fn(),
});

describe('after a reschedule the server answered (m3, m6)', () => {
  it('follows a well-formed replacement and re-reads the request', () => {
    const d = deps();
    afterReschedule(NEXT, { requestId: REQ, appointmentId: APPT }, d);
    expect(d.replaceTo).toHaveBeenCalledWith(
      `/diagnose/request?request=${REQ}&appointment=${NEXT}`,
    );
    expect(d.retryRequest).toHaveBeenCalledTimes(1);
    expect(d.setConfirmed).toHaveBeenCalledWith('rescheduled');
    expect(d.retryAppointment).not.toHaveBeenCalled();
  });
  it('a malformed or unchanged id retries the current appointment in place', () => {
    for (const id of ['nonsense', '', APPT]) {
      const d = deps();
      afterReschedule(id, { requestId: REQ, appointmentId: APPT }, d);
      expect(d.replaceTo).not.toHaveBeenCalled();
      expect(d.retryAppointment).toHaveBeenCalledTimes(1);
      expect(d.retryRequest).toHaveBeenCalledTimes(1);
    }
  });
  it('does nothing without an answer', () => {
    const d = deps();
    afterReschedule(undefined, { requestId: REQ, appointmentId: APPT }, d);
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
