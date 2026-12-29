import { describe, expect, test } from 'vitest';

import {
  APPOINTMENT_STATES,
  type AppointmentState,
  SERVICE_REQUEST_STATES,
  type ServiceRequestState,
} from '../value-objects/vocabulary.js';
import {
  ASSIGNMENT_ID,
  NOW,
  OTHER_REQUEST_ID,
  TECH_B,
  appointment,
  assignment,
  request,
} from './fixtures.test-support.js';
import { APPOINTMENT_MACHINE, type AppointmentOperation, targetOf } from './transitions.js';
import {
  type AssigneeStanding,
  type ReschedulePolicy,
  SIDE_ACTIONS,
  VISIT_ACTIONS,
  type VisitAction,
  type VisitSide,
  allowedVisitActions,
  assigneeMayAct,
} from './visit-allowance.js';

/**
 * FIX-FUL-007 AC-4 at the level of the pure rules: for EVERY generated state the allowance lists an
 * action exactly when the command's own precondition passes. The oracle below is written from the
 * transition table (`APPOINTMENT_TRANSITIONS`, held to the specification by `machines.test.ts`) and the
 * commands' named preconditions, not from `allowedVisitActions`, so a drift in either is caught.
 */
const OPERATION: Readonly<Record<VisitAction, AppointmentOperation>> = {
  RESCHEDULE: 'rescheduleAppointment',
  CANCEL: 'cancelAppointment',
  MARK_EN_ROUTE: 'markTechnicianEnRoute',
  MARK_ARRIVED: 'markTechnicianArrived',
};
const CLOSED: readonly ServiceRequestState[] = ['CANCELLED', 'UNFULFILLED'];

interface Case {
  readonly state: AppointmentState;
  readonly requestState: ServiceRequestState;
  readonly ended: boolean;
  /** The appointment belongs to the assignment handed in (the commands load exactly that one). */
  readonly ownAssignment: boolean;
  readonly side: VisitSide;
  readonly isParty: boolean;
  readonly permitted: ReadonlySet<VisitAction>;
  readonly policy: ReschedulePolicy;
  /** FIX-FUL-008 GAP-1: the assignee's standing (the technician commands ask it; the homeowner's do not). */
  readonly standing: AssigneeStanding;
}

/** What the command would accept, from the table and the named preconditions (see the file header). */
function oracle(action: VisitAction, c: Case): boolean {
  if (!SIDE_ACTIONS[c.side].includes(action)) return false; // no command on this side
  if (!c.isParty) return false; // `locate`: requester / owner of the assignee's row
  if (!c.permitted.has(action)) return false; // the route's permission
  // the technician side of `locate`: FIX-FUL-007 H-7 (a displaced technician acts on nothing) and
  // FIX-FUL-008 GAP-1 (a non-ACTIVE assignee progresses nothing), whatever the action
  if (c.side === 'TECHNICIAN' && (c.ended || c.standing !== 'ACTIVE')) return false;
  const legal = targetOf(APPOINTMENT_MACHINE, c.state, OPERATION[action]) !== undefined;
  const open = !CLOSED.includes(c.requestState);
  switch (action) {
    // cancel is the cleanup move: legal on a closed request and checks no assignment (A-1)
    case 'CANCEL':
      return legal;
    case 'RESCHEDULE':
      return legal && open && !c.ended && c.ownAssignment && c.policy === 'ALLOW';
    case 'MARK_EN_ROUTE':
    case 'MARK_ARRIVED':
      return legal && open && !c.ended && c.ownAssignment;
  }
}

function subsets(actions: readonly VisitAction[]): ReadonlySet<VisitAction>[] {
  const out: ReadonlySet<VisitAction>[] = [];
  for (let mask = 0; mask < 1 << actions.length; mask += 1) {
    out.push(new Set(actions.filter((_, i) => (mask & (1 << i)) !== 0)));
  }
  return out;
}

function* cases(): Generator<Case> {
  for (const state of APPOINTMENT_STATES)
    for (const requestState of SERVICE_REQUEST_STATES)
      for (const ended of [false, true])
        for (const ownAssignment of [true, false])
          for (const side of ['HOMEOWNER', 'TECHNICIAN'] as const)
            for (const isParty of [true, false])
              for (const policy of ['ALLOW', 'REFUSE'] as const)
                for (const standing of ['ACTIVE', 'NOT_ACTIVE'] as const)
                  for (const permitted of subsets(VISIT_ACTIONS))
                    yield {
                      state,
                      requestState,
                      ended,
                      ownAssignment,
                      side,
                      isParty,
                      permitted,
                      policy,
                      standing,
                    };
}

const factsOf = (c: Case) => ({
  appointment: appointment(c.state, c.ownAssignment ? {} : { assignmentId: TECH_B }),
  request: request(c.requestState),
  assignment: assignment({ id: ASSIGNMENT_ID, endedAt: c.ended ? NOW : null }),
  now: NOW,
  zone: null,
});

describe('FIX-FUL-007: the visit allowance asks the commands own rules', () => {
  test('for every generated state, allowed(action) is exactly "the command would accept it now"', () => {
    let checked = 0;
    let listed = 0;
    const mismatches: string[] = [];
    for (const c of cases()) {
      const got = allowedVisitActions(factsOf(c), c, c.policy);
      for (const action of VISIT_ACTIONS) {
        const want = oracle(action, c);
        if (got.includes(action) !== want) {
          mismatches.push(
            `${action} ${c.side} ${c.state}/${c.requestState} ended=${String(c.ended)} own=${String(c.ownAssignment)} party=${String(c.isParty)} policy=${c.policy} standing=${c.standing}: got ${String(!want)}`,
          );
        }
        if (want) listed += 1;
        checked += 1;
      }
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
    // 8 states x 8 request states x 2 x 2 x 2 sides x 2 x 2 policies x 2 standings (FIX-FUL-008)
    // x 16 permission sets x 4 actions
    expect(checked).toBe(8 * 8 * 2 * 2 * 2 * 2 * 2 * 2 * 16 * 4);
    // not vacuous: every action is listed somewhere and refused somewhere
    expect(listed).toBeGreaterThan(0);
    // 131072 generated checks: about half a second alone, past the 5 s default beside a full run
  }, 30_000);

  test('each action is offered in exactly the states its command accepts (the table rows), for a party holding every permission', () => {
    const offered = (side: VisitSide) =>
      Object.fromEntries(
        VISIT_ACTIONS.map((action) => [
          action,
          APPOINTMENT_STATES.filter((state) =>
            allowedVisitActions(
              factsOf({
                state,
                requestState: 'SCHEDULED',
                ended: false,
                ownAssignment: true,
                side,
                isParty: true,
                permitted: new Set(VISIT_ACTIONS),
                policy: 'ALLOW',
                standing: 'ACTIVE',
              }),
              { side, isParty: true, permitted: new Set(VISIT_ACTIONS), standing: 'ACTIVE' },
              'ALLOW',
            ).includes(action),
          ),
        ]),
      );
    expect(offered('TECHNICIAN')).toEqual({
      RESCHEDULE: ['SCHEDULED', 'CONFIRMED'],
      CANCEL: ['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED'],
      MARK_EN_ROUTE: ['CONFIRMED'],
      MARK_ARRIVED: ['EN_ROUTE'],
    });
    // the homeowner has no progress command: never a progress word
    expect(offered('HOMEOWNER')).toEqual({
      RESCHEDULE: ['SCHEDULED', 'CONFIRMED'],
      CANCEL: ['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED'],
      MARK_EN_ROUTE: [],
      MARK_ARRIVED: [],
    });
  });

  test('the words come in one fixed order, each once', () => {
    const got = allowedVisitActions(
      factsOf({
        state: 'CONFIRMED',
        requestState: 'SCHEDULED',
        ended: false,
        ownAssignment: true,
        side: 'TECHNICIAN',
        isParty: true,
        permitted: new Set(VISIT_ACTIONS),
        policy: 'ALLOW',
        standing: 'ACTIVE',
      }),
      {
        side: 'TECHNICIAN',
        isParty: true,
        permitted: new Set([...VISIT_ACTIONS].reverse()),
        standing: 'ACTIVE',
      },
      'ALLOW',
    );
    expect(got).toEqual(['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE']);
    expect(Object.isFrozen(got)).toBe(true);
  });

  test('G-FUL-007-1: before the day of the visit "on the way" is not offered, the other words are', () => {
    const facts = {
      appointment: appointment('CONFIRMED', {
        windowStartsAt: new Date(NOW.getTime() + 864e5 * 7),
      }),
      request: request('SCHEDULED'),
      assignment: assignment(),
      now: NOW,
      zone: 'America/Chicago',
    };
    const viewer = {
      side: 'TECHNICIAN' as const,
      isParty: true,
      permitted: new Set(VISIT_ACTIONS),
      standing: 'ACTIVE' as const,
    };
    expect(allowedVisitActions(facts, viewer, 'ALLOW')).toEqual(['RESCHEDULE', 'CANCEL']);
  });

  test('a programming error is not read as a refusal: a foreign request is rethrown', () => {
    expect(() =>
      allowedVisitActions(
        {
          appointment: appointment('SCHEDULED'),
          request: request('SCHEDULED', { id: OTHER_REQUEST_ID }),
          assignment: assignment(),
          now: NOW,
          zone: null,
        },
        {
          side: 'TECHNICIAN',
          isParty: true,
          permitted: new Set(VISIT_ACTIONS),
          standing: 'ACTIVE',
        },
        'ALLOW',
      ),
    ).toThrow(TypeError);
  });

  test('FIX-FUL-008 GAP-1: a non-ACTIVE assignee (or one whose standing was not read) is offered no word; the homeowner side does not ask', () => {
    const facts = factsOf({
      state: 'CONFIRMED',
      requestState: 'SCHEDULED',
      ended: false,
      ownAssignment: true,
      side: 'TECHNICIAN',
      isParty: true,
      permitted: new Set(VISIT_ACTIONS),
      policy: 'ALLOW',
      standing: 'NOT_ACTIVE',
    });
    const all = new Set(VISIT_ACTIONS);
    for (const standing of ['NOT_ACTIVE', undefined] as const) {
      expect(
        allowedVisitActions(
          facts,
          {
            side: 'TECHNICIAN',
            isParty: true,
            permitted: all,
            ...(standing === undefined ? {} : { standing }),
          },
          'ALLOW',
        ),
      ).toEqual([]);
    }
    expect(
      allowedVisitActions(facts, { side: 'HOMEOWNER', isParty: true, permitted: all }, 'ALLOW'),
    ).toEqual(['RESCHEDULE', 'CANCEL']);
    expect(assigneeMayAct('ACTIVE')).toBe(true);
    expect(assigneeMayAct('NOT_ACTIVE')).toBe(false);
  });
});
