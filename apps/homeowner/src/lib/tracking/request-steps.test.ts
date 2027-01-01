import { describe, expect, it } from 'vitest';

import { type StepFacts, requestSteps } from './request-steps';

const ID = '44444444-4444-4444-8444-444444444444';
const facts = (over: Partial<StepFacts> = {}): StepFacts => ({
  request: 'scheduled',
  currentAppointmentId: ID,
  visit: { appointmentId: ID, outcome: 'scheduled' },
  work: 'none',
  stage: 'none',
  timesPassed: false,
  ...over,
});
const now = (over: Partial<StepFacts> = {}) =>
  requestSteps(facts(over), true).find(({ status }) => status === 'now')?.key;

describe('requestSteps', () => {
  it('lists the last step done, the present one and those after it', () => {
    expect(requestSteps(facts(), true)).toEqual([
      { key: 'assigned', label: 'Technician assigned', status: 'done' },
      { key: 'planned', label: 'Visit planned', status: 'now' },
      { key: 'en_route', label: 'The technician sets out', status: 'later' },
      { key: 'arrived', label: 'The technician reaches your home', status: 'later' },
      { key: 'confirmed', label: 'The technician confirms the work', status: 'later' },
      { key: 'started', label: 'The work starts', status: 'later' },
      { key: 'finished', label: 'The technician finishes the work', status: 'later' },
      { key: 'signed_off', label: 'Sign-off by your household', status: 'later' },
    ]);
  });

  it('never words a step still to come as if it had happened', () => {
    const later = requestSteps(
      facts({ request: 'matching', currentAppointmentId: undefined }),
      true,
    )
      .filter(({ status }) => status === 'later')
      .map(({ label }) => label)
      .join('. ');
    expect(later).not.toMatch(/on the way|arrived|started|finished|confirmed|assigned/i);
  });

  it('starts with the search, with nothing before it', () => {
    const steps = requestSteps(
      facts({ request: 'matching', currentAppointmentId: undefined }),
      true,
    );
    expect(steps[0]).toMatchObject({ key: 'looking', status: 'now' });
  });

  it('leaves the sign-off out where the app does not show it', () => {
    const keys = requestSteps(facts(), false).map(({ key }) => key);
    expect(keys).not.toContain('signed_off');
    expect(keys.at(-1)).toBe('finished');
  });

  it('follows the visit and the work the server names', () => {
    expect(now({ request: 'assigned', currentAppointmentId: undefined, visit: undefined })).toBe(
      'assigned',
    );
    expect(now({ visit: { appointmentId: ID, outcome: 'enroute' } })).toBe('en_route');
    expect(now({ visit: { appointmentId: ID, outcome: 'arrived' } })).toBe('arrived');
    expect(now({ visit: { appointmentId: ID, outcome: 'arrived' }, work: 'confirmed' })).toBe(
      'confirmed',
    );
    expect(now({ work: 'in_progress', stage: 'in_progress' })).toBe('started');
    expect(now({ work: 'completed', stage: 'done' })).toBe('finished');
  });

  it('shows work confirmed before the visit as done, once, and never as still to come', () => {
    const confirmed = requestSteps(facts({ work: 'confirmed' }), true).filter(
      ({ key }) => key === 'confirmed',
    );
    expect(confirmed).toEqual([{ key: 'confirmed', label: 'Work confirmed', status: 'done' }]);
  });

  it('lists nothing after a technician took the request while the work order is not read', () => {
    for (const outcome of ['unscheduled', 'scheduled', 'enroute', 'arrived'] as const)
      expect(
        requestSteps(facts({ visit: { appointmentId: ID, outcome }, work: undefined }), true),
        outcome,
      ).toEqual([]);
    const early = { request: 'assigned', currentAppointmentId: undefined } as const;
    expect(requestSteps(facts({ ...early, work: undefined }), true)).toEqual([]);
    // before that there is no work order to read
    expect(now({ ...early, request: 'matching', work: undefined })).toBe('looking');
  });

  it('lists nothing once no visit can be set any more', () => {
    for (const request of ['assigned', 'scheduled'] as const)
      expect(
        requestSteps(
          facts({ request, currentAppointmentId: undefined, visit: undefined, timesPassed: true }),
          true,
        ),
        request,
      ).toEqual([]);
  });

  it('lists nothing where no usual step follows or none is proven', () => {
    for (const request of ['manual', 'none', 'cancelled', 'neutral'] as const)
      expect(requestSteps(facts({ request }), true), request).toEqual([]);
    const cases: Partial<StepFacts>[] = [
      { visit: undefined },
      { visit: { appointmentId: 'another', outcome: 'scheduled' } },
      { visit: { appointmentId: ID, outcome: 'cancelled' } },
      { visit: { appointmentId: ID, outcome: 'neutral' } },
      { currentAppointmentId: undefined },
      // a start that is only remembered
      { stage: 'started' },
      { work: 'change_declined', stage: 'in_progress' },
      { work: 'cancelled', stage: 'cancelled' },
      { work: 'neutral', stage: 'in_progress' },
    ];
    for (const over of cases)
      expect(requestSteps(facts(over), true), JSON.stringify(over)).toEqual([]);
  });
});
