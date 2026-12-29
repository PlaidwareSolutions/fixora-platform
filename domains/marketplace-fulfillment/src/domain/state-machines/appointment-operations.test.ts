import { describe, expect, test } from 'vitest';

import {
  cancelAppointment,
  confirmAppointment,
  endVisitUnderWay,
  isLiveAppointment,
  markNoShow,
  markTechnicianArrived,
  markTechnicianEnRoute,
  visitDayAhead,
  openAppointment,
  rescheduleAppointment,
  scheduleAppointment,
} from './appointment-operations.js';
import {
  ASSIGNMENT_ID,
  APPOINTMENT_ID,
  EARLIER,
  LATER,
  MUCH_LATER,
  NOW,
  OTHER_REQUEST_ID,
  REQUEST_ID,
  TECH_A,
  TECH_B,
  appointment,
  assignment,
  codeOf,
  request,
} from './fixtures.test-support.js';

const window = { windowStartsAt: LATER, windowEndsAt: MUCH_LATER };
const schedule = {
  ...window,
  request: request('ASSIGNED'),
  assignment: assignment(),
  otherAppointments: [],
};
const open = request('SCHEDULED');
const tech = { kind: 'TECHNICIAN', technicianId: TECH_A } as const;

describe('openAppointment', () => {
  test('opens a row for the active assignment of an ASSIGNED or SCHEDULED request', () => {
    for (const state of ['ASSIGNED', 'SCHEDULED'] as const) {
      expect(
        openAppointment({
          request: request(state),
          assignment: assignment(),
          otherAppointments: [],
        }),
      ).toEqual({
        serviceRequestId: REQUEST_ID,
        assignmentId: ASSIGNMENT_ID,
      });
    }
  });

  test.each([
    [
      'a request that is not assigned',
      { request: request('OFFERING'), assignment: assignment(), otherAppointments: [] },
    ],
    [
      'an ended assignment',
      {
        request: request('ASSIGNED'),
        assignment: assignment({ endedAt: NOW }),
        otherAppointments: [],
      },
    ],
    [
      'another request’s assignment',
      {
        request: request('ASSIGNED', { id: OTHER_REQUEST_ID }),
        assignment: assignment(),
        otherAppointments: [],
      },
    ],
    [
      'another live appointment',
      {
        request: request('ASSIGNED'),
        assignment: assignment(),
        otherAppointments: [
          appointment('CONFIRMED', { id: '66666666-6666-4666-8666-666666666667' }),
        ],
      },
    ],
  ])('%s is refused', (_name, input) => {
    expect(codeOf(() => openAppointment(input)).code).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
  });

  test('terminal appointments are not live', () => {
    expect(
      ['RESCHEDULED', 'CANCELLED', 'NO_SHOW'].map((s) =>
        isLiveAppointment(appointment(s as never)),
      ),
    ).toEqual([false, false, false]);
    expect(
      ['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED'].every((s) =>
        isLiveAppointment(appointment(s as never)),
      ),
    ).toBe(true);
  });
});

describe('scheduleAppointment', () => {
  test('UNSCHEDULED -> SCHEDULED with the window, and the ASSIGNED request becomes SCHEDULED', () => {
    const result = scheduleAppointment(appointment('UNSCHEDULED'), schedule);
    expect(result.change).toEqual({
      id: APPOINTMENT_ID,
      state: 'SCHEDULED',
      version: 4,
      ...window,
    });
    expect(result.request).toEqual({ id: REQUEST_ID, state: 'SCHEDULED', version: 3 });
    expect(result.requestTransition).toMatchObject({
      operation: 'scheduleRequest',
      from: 'ASSIGNED',
      to: 'SCHEDULED',
    });
  });

  test('a replacement for a rescheduled appointment leaves the SCHEDULED request alone', () => {
    const result = scheduleAppointment(appointment('UNSCHEDULED'), {
      ...schedule,
      request: request('SCHEDULED'),
      otherAppointments: [
        appointment('RESCHEDULED', { id: '66666666-6666-4666-8666-666666666667' }),
      ],
    });
    expect(result.request).toBeNull();
  });

  test('an exact time (equal ends) is allowed; an end before the start is refused; no lead time is applied', () => {
    expect(() =>
      scheduleAppointment(appointment('UNSCHEDULED'), { ...schedule, windowEndsAt: LATER }),
    ).not.toThrow();
    expect(
      codeOf(() =>
        scheduleAppointment(appointment('UNSCHEDULED'), { ...schedule, windowEndsAt: NOW }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(() =>
      scheduleAppointment(appointment('UNSCHEDULED'), {
        ...schedule,
        windowStartsAt: EARLIER,
        windowEndsAt: EARLIER,
      }),
    ).not.toThrow();
    expect(() =>
      scheduleAppointment(appointment('UNSCHEDULED'), {
        ...schedule,
        windowStartsAt: new Date('x'),
      }),
    ).toThrow(TypeError);
  });

  test('another live appointment of the assignment, an ended assignment and a foreign assignment are refused', () => {
    const other = appointment('SCHEDULED', { id: '66666666-6666-4666-8666-666666666667' });
    expect(
      codeOf(() =>
        scheduleAppointment(appointment('UNSCHEDULED'), {
          ...schedule,
          otherAppointments: [other],
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        scheduleAppointment(appointment('UNSCHEDULED'), {
          ...schedule,
          assignment: assignment({ endedAt: NOW }),
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        scheduleAppointment(
          appointment('UNSCHEDULED', { assignmentId: '55555555-5555-4555-8555-555555555556' }),
          schedule,
        ),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        scheduleAppointment(appointment('UNSCHEDULED'), {
          ...schedule,
          request: request('OFFERING'),
        }),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });
});

describe('the progress of a visit', () => {
  test('SCHEDULED -> CONFIRMED -> EN_ROUTE -> ARRIVED, EN_ROUTE only from CONFIRMED', () => {
    expect(confirmAppointment(appointment('SCHEDULED'), { request: open }).change.state).toBe(
      'CONFIRMED',
    );
    const en = markTechnicianEnRoute(appointment('CONFIRMED'), {
      request: open,
      actor: tech,
      assignment: assignment(),
      now: NOW,
      zone: null,
    });
    expect(en.change).toMatchObject({ state: 'EN_ROUTE', enRouteAt: NOW });
    expect(
      codeOf(() =>
        markTechnicianEnRoute(appointment('SCHEDULED'), {
          request: open,
          actor: tech,
          assignment: assignment(),
          now: NOW,
          zone: null,
        }),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
    const arrived = markTechnicianArrived(appointment('EN_ROUTE'), {
      request: open,
      actor: tech,
      assignment: assignment(),
      now: LATER,
    });
    expect(arrived.change).toMatchObject({ state: 'ARRIVED', arrivedAt: LATER });
  });

  test('only the assigned technician, under an active assignment of this appointment, may move it', () => {
    for (const bad of [
      { actor: { kind: 'TECHNICIAN', technicianId: TECH_B } as const, assignment: assignment() },
      { actor: { kind: 'OPERATIONS', technicianId: TECH_A } as never, assignment: assignment() },
    ]) {
      expect(
        codeOf(() =>
          markTechnicianEnRoute(appointment('CONFIRMED'), {
            request: open,
            ...bad,
            now: NOW,
            zone: null,
          }),
        ).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      expect(
        codeOf(() =>
          markTechnicianArrived(appointment('EN_ROUTE'), { request: open, ...bad, now: NOW }),
        ).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    }
    expect(
      codeOf(() =>
        markTechnicianEnRoute(appointment('CONFIRMED'), {
          request: open,
          actor: tech,
          assignment: assignment({ endedAt: NOW }),
          now: NOW,
          zone: null,
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        markTechnicianEnRoute(appointment('CONFIRMED'), {
          request: open,
          actor: tech,
          assignment: assignment({ id: '55555555-5555-4555-8555-555555555556' }),
          now: NOW,
          zone: null,
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
  });
});

describe('G-FUL-007-1: "on the way" is said on the day of the visit', () => {
  const at = (iso: string) => new Date(iso);
  const CHICAGO = 'America/Chicago';

  test.each([
    // [what, start, now, zone, still ahead]
    ['a week ahead', '2027-01-04T15:00:00Z', '2026-12-28T15:00:00Z', CHICAGO, true],
    ['the evening before', '2027-01-04T15:00:00Z', '2027-01-04T05:59:59Z', CHICAGO, true],
    ['midnight of the day itself', '2027-01-04T15:00:00Z', '2027-01-04T06:00:00Z', CHICAGO, false],
    ['the same day, hours early', '2027-01-04T23:00:00Z', '2027-01-04T13:00:00Z', CHICAGO, false],
    // the same UTC date, two local days: the zone decides, not UTC
    ['one UTC date, two local days', '2027-01-04T15:00:00Z', '2027-01-04T02:00:00Z', CHICAGO, true],
    // two UTC dates, one local day
    [
      'two UTC dates, one local day',
      '2027-01-05T01:00:00Z',
      '2027-01-04T15:00:00Z',
      CHICAGO,
      false,
    ],
    ['the start has passed', '2027-01-04T15:00:00Z', '2027-01-06T15:00:00Z', CHICAGO, false],
    // the clock goes back on 2026-11-01: that local day has 25 hours, all of them one day
    ['the 25 hour day', '2026-11-02T05:59:00Z', '2026-11-01T05:00:00Z', CHICAGO, false],
    // the clock goes forward on 2027-03-14: 23.5 hours are already the day after
    ['the 23 hour day', '2027-03-15T05:15:00Z', '2027-03-14T05:45:00Z', CHICAGO, true],
    // no zone: only what is certain in every zone is refused
    ['no zone, a week ahead', '2027-01-04T15:00:00Z', '2026-12-28T15:00:00Z', null, true],
    ['no zone, 25 hours ahead', '2027-01-04T15:00:00Z', '2027-01-03T14:00:00Z', null, true],
    ['no zone, under 25 hours', '2027-01-04T15:00:00Z', '2027-01-03T14:00:01Z', null, false],
  ])('%s', (_what, start, now, zone, ahead) => {
    expect(visitDayAhead(at(start), at(now), zone)).toBe(ahead);
  });

  test('the command refuses with its own precondition and accepts from local midnight', () => {
    const visit = appointment('CONFIRMED', {
      windowStartsAt: at('2027-01-04T15:00:00Z'),
      windowEndsAt: at('2027-01-04T17:00:00Z'),
    });
    const setOut = (now: string) =>
      markTechnicianEnRoute(visit, {
        request: open,
        actor: tech,
        assignment: assignment(),
        now: at(now),
        zone: CHICAGO,
      });
    const refused = codeOf(() => setOut('2027-01-04T05:59:59Z'));
    expect(refused.code).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(refused.details).toMatchObject({ precondition: 'VISIT_DAY_NOT_REACHED' });
    expect(setOut('2027-01-04T06:00:00Z').change.state).toBe('EN_ROUTE');
  });

  test('a stranger and a wrong state are told their own refusal, not the day', () => {
    const early = { windowStartsAt: at('2027-01-04T15:00:00Z') };
    const input = { request: open, assignment: assignment(), now: NOW, zone: CHICAGO };
    expect(
      codeOf(() =>
        markTechnicianEnRoute(appointment('CONFIRMED', early), {
          ...input,
          actor: { kind: 'TECHNICIAN', technicianId: TECH_B },
        }),
      ).code,
    ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    expect(
      codeOf(() =>
        markTechnicianEnRoute(appointment('SCHEDULED', early), { ...input, actor: tech }),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });
});

describe('rescheduleAppointment, cancelAppointment and markNoShow', () => {
  test('a reschedule retires the row and returns a replacement for the new window', () => {
    const result = rescheduleAppointment(appointment('CONFIRMED'), {
      ...window,
      request: request('SCHEDULED'),
      assignment: assignment(),
    });
    expect(result.superseded.change).toEqual({
      id: APPOINTMENT_ID,
      state: 'RESCHEDULED',
      version: 4,
    });
    expect(result.replacement).toEqual({
      serviceRequestId: REQUEST_ID,
      assignmentId: ASSIGNMENT_ID,
    });
    expect([result.windowStartsAt, result.windowEndsAt]).toEqual([LATER, MUCH_LATER]);
    expect(
      codeOf(() =>
        rescheduleAppointment(appointment('SCHEDULED'), {
          ...window,
          windowEndsAt: NOW,
          request: request('SCHEDULED'),
          assignment: assignment(),
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        rescheduleAppointment(appointment('EN_ROUTE'), {
          ...window,
          request: request('SCHEDULED'),
          assignment: assignment(),
        }),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });

  test('cancellation stamps the time and applies no consequence', () => {
    const result = cancelAppointment(appointment('SCHEDULED'), { request: open, now: NOW });
    expect(result.change).toEqual({
      id: APPOINTMENT_ID,
      state: 'CANCELLED',
      version: 4,
      cancelledAt: NOW,
    });
    expect(
      codeOf(() => cancelAppointment(appointment('EN_ROUTE'), { request: open, now: NOW })).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });

  test('a no-show is refused before the window starts and allowed at it', () => {
    expect(
      codeOf(() => markNoShow(appointment('CONFIRMED'), { request: open, now: NOW })).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(markNoShow(appointment('CONFIRMED'), { request: open, now: LATER }).change.state).toBe(
      'NO_SHOW',
    );
    expect(
      codeOf(() => markNoShow(appointment('UNSCHEDULED'), { request: open, now: LATER })).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });
});

describe('F5: no appointment operation but the cleanup cancel proceeds on a closed request', () => {
  const closed = [request('CANCELLED'), request('UNFULFILLED')];

  test.each(closed)(
    '%#: every operation is refused while the request is closed',
    (closedRequest) => {
      const refused = (work: () => unknown) => {
        expect(codeOf(work)).toMatchObject({ code: 'FULFILLMENT_PRECONDITION_NOT_MET' });
      };
      const refusedTransition = (work: () => unknown) => {
        expect(codeOf(work).code).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
      };
      // confirm, en route, arrived, reschedule, cancel, no-show: the closed-request precondition
      refused(() => confirmAppointment(appointment('SCHEDULED'), { request: closedRequest }));
      refused(() =>
        markTechnicianEnRoute(appointment('CONFIRMED'), {
          request: closedRequest,
          actor: tech,
          assignment: assignment(),
          now: NOW,
          zone: null,
        }),
      );
      refused(() =>
        markTechnicianArrived(appointment('EN_ROUTE'), {
          request: closedRequest,
          actor: tech,
          assignment: assignment(),
          now: NOW,
        }),
      );
      refused(() =>
        rescheduleAppointment(appointment('SCHEDULED'), {
          ...window,
          request: closedRequest,
          assignment: assignment(),
        }),
      );
      // cancelAppointment alone stays legal: A-1's cleanup move (lead ruling, OD-W4-10)
      expect(
        cancelAppointment(appointment('SCHEDULED'), { request: closedRequest, now: NOW }).change
          .state,
      ).toBe('CANCELLED');
      refused(() => markNoShow(appointment('CONFIRMED'), { request: closedRequest, now: LATER }));
      // scheduling: the request machine has no scheduleRequest row from a closed state
      refusedTransition(() =>
        scheduleAppointment(appointment('UNSCHEDULED'), {
          ...window,
          request: closedRequest,
          assignment: assignment(),
          otherAppointments: [],
        }),
      );
      // and no new row is opened for it
      refused(() =>
        openAppointment({
          request: closedRequest,
          assignment: assignment(),
          otherAppointments: [],
        }),
      );
    },
  );
});

describe('n-3: the request handed in must be the appointment’s own', () => {
  const foreign = request('OFFERING', { id: OTHER_REQUEST_ID });
  const wrong = (work: () => unknown) => {
    expect(work).toThrow(TypeError);
  };

  test('every operation that takes a request refuses a foreign one', () => {
    wrong(() => confirmAppointment(appointment('SCHEDULED'), { request: foreign }));
    wrong(() =>
      markTechnicianEnRoute(appointment('CONFIRMED'), {
        request: foreign,
        actor: tech,
        assignment: assignment(),
        now: NOW,
        zone: null,
      }),
    );
    wrong(() =>
      markTechnicianArrived(appointment('EN_ROUTE'), {
        request: foreign,
        actor: tech,
        assignment: assignment(),
        now: NOW,
      }),
    );
    wrong(() =>
      rescheduleAppointment(appointment('SCHEDULED'), {
        ...window,
        request: foreign,
        assignment: assignment(),
      }),
    );
    wrong(() => cancelAppointment(appointment('SCHEDULED'), { request: foreign, now: NOW }));
    wrong(() => markNoShow(appointment('CONFIRMED'), { request: foreign, now: LATER }));
    wrong(() => endVisitUnderWay(appointment('ARRIVED'), { request: foreign, now: NOW }));
    wrong(() =>
      scheduleAppointment(appointment('UNSCHEDULED'), {
        ...window,
        request: foreign,
        assignment: assignment(),
        otherAppointments: [],
      }),
    );
  });
});
