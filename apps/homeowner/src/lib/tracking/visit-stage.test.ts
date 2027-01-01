import { describe, expect, it } from 'vitest';

import type { AppointmentOutcome } from './appointment-view';
import { type WorkStage, visitStageOf } from './visit-stage';

const stage = (
  outcome: AppointmentOutcome | undefined,
  work: WorkStage = 'none',
  over: Partial<Parameters<typeof visitStageOf>[0]> = {},
) => {
  const said = visitStageOf({
    request: 'scheduled',
    currentAppointmentId: 'a1',
    visit: outcome === undefined ? undefined : { appointmentId: 'a1', outcome },
    work,
    ...over,
  });
  return [said.stage, said.underWay];
};

describe('visitStageOf', () => {
  it.each([
    [undefined, 'planned', false],
    ['unscheduled', 'planned', false],
    ['scheduled', 'planned', false],
    ['replaced', 'planned', false],
    ['neutral', 'planned', false],
    ['enroute', 'begun', true],
    ['arrived', 'begun', true],
    ['closed', 'begun', false],
    ['cancelled', 'cancelled', false],
  ] as const)('before any work the visit speaks: %s', (outcome, said, underWay) => {
    expect(stage(outcome)).toEqual([said, underWay]);
  });

  it('what was read of an earlier visit says nothing about the one the request names now', () => {
    for (const outcome of ['cancelled', 'arrived', 'enroute', 'closed'] as const) {
      const earlier = { visit: { appointmentId: 'a0', outcome } };
      expect(stage(undefined, 'none', earlier), outcome).toEqual(['planned', false]);
      expect(
        stage(undefined, 'none', { ...earlier, currentAppointmentId: undefined }),
        outcome,
      ).toEqual(['planned', false]);
    }
  });

  it('under way is said only of a visit on the way or arrived, or of work in progress', () => {
    expect(stage(undefined, 'in_progress')).toEqual(['begun', true]);
    expect(stage('arrived', 'started')).toEqual(['begun', true]);
    expect(stage(undefined, 'started')).toEqual(['begun', false]);
    expect(stage(undefined, 'cancelled')).toEqual(['begun', false]);
    expect(stage('arrived', 'done')).toEqual(['done', false]);
  });

  it('a request that is not scheduled has no stage of its own', () => {
    expect(stage('arrived', 'in_progress', { request: 'manual' })).toEqual(['planned', false]);
    expect(stage('cancelled', 'none', { request: 'cancelled' })).toEqual(['planned', false]);
  });
});
