import { AppError } from '@fixora/platform-errors';

import type { Appointment, Assignment, ServiceRequest } from '../aggregates/model.js';
import {
  cancelAppointment,
  markTechnicianArrived,
  markTechnicianEnRoute,
  rescheduleAppointment,
} from './appointment-operations.js';

/**
 * SERVICE-ONLY. The visit allowance of FIX-FUL-007 (plan section 2): which of the four visit
 * actions the server would accept from one viewer RIGHT NOW. It is not a rule set of its own: every
 * answer comes from asking the commands' own pure operations (`rescheduleAppointment`,
 * `cancelAppointment`, `markTechnicianEnRoute`, `markTechnicianArrived`) with the facts the command
 * would hand them, plus the command's identity check, the route permission and, for a reschedule,
 * the scheduling policy's answer, all three supplied by the caller. An action is listed exactly when
 * none of them refuses. The input of an action (the proposed window, the reason code) is not part of
 * the answer: whether a particular window fits is the command's answer to that input.
 *
 * FIX-FUL-008 (GAP-1) narrows the answer for an assignee who is not in good standing: the technician
 * side carries the assignee's standing and `assigneeMayAct`, the predicate the five technician
 * commands call, decides it; the words simply disappear, so the contract does not change.
 */

/**
 * FIX-FUL-008 (founder round 17, GAP-1): the standing of the assignee's technician row, read through
 * the diagnostic brief's proof (Supply status exactly `ACTIVE`).
 */
export type AssigneeStanding = 'ACTIVE' | 'NOT_ACTIVE';

/**
 * GAP-1: "every technician progress route (schedule, reschedule, cancel, en-route, arrived) refuses a
 * non-`ACTIVE` assignee". The one predicate the commands and the visit words ask.
 */
export function assigneeMayAct(standing: AssigneeStanding): boolean {
  return standing === 'ACTIVE';
}

/** The wire words of the technician's allowance (FIX-TECH-004 D3, FIX-TECH-005 D2). */
export const VISIT_ACTIONS = Object.freeze([
  'RESCHEDULE',
  'CANCEL',
  'MARK_EN_ROUTE',
  'MARK_ARRIVED',
] as const);
export type VisitAction = (typeof VISIT_ACTIONS)[number];

/** Which side acts: the homeowner who made the request, or the assigned technician. */
export type VisitSide = 'HOMEOWNER' | 'TECHNICIAN';

/** The actions a side has a command for: the progress taps are the technician's only. */
export const SIDE_ACTIONS: Readonly<Record<VisitSide, readonly VisitAction[]>> = Object.freeze({
  HOMEOWNER: Object.freeze(['RESCHEDULE', 'CANCEL'] as const),
  TECHNICIAN: VISIT_ACTIONS,
});

export interface VisitFacts {
  readonly appointment: Appointment;
  /** The appointment's own request (a foreign one is the caller's error, as for the rules). */
  readonly request: ServiceRequest;
  /** The appointment's own assignment, live or ended. */
  readonly assignment: Assignment;
  readonly now: Date;
  /** The zone of the request's area, for the day of "on the way"; `null` when it is not known. */
  readonly zone: string | null;
}

export interface VisitViewer {
  readonly side: VisitSide;
  /**
   * The command's identity check passed: the viewer is the requester (homeowner side) or owns the
   * technician row of the appointment's assignment (technician side).
   */
  readonly isParty: boolean;
  /** The actions whose route permission the viewer holds on the resource, asked of the authorizer. */
  readonly permitted: ReadonlySet<VisitAction>;
  /**
   * The technician side's standing (FIX-FUL-008, GAP-1); ignored on the homeowner side, whose
   * commands do not ask it. Absent on the technician side is `NOT_ACTIVE` (fail closed).
   */
  readonly standing?: AssigneeStanding;
}

/**
 * The scheduling policy's answer to this side's reschedule, as the command would get it: `ALLOW` only
 * when the stored scope exists, an active version answers `allow` for the command's own context and
 * its values are readable. Anything else, including "not asked", is `REFUSE`.
 */
export type ReschedulePolicy = 'ALLOW' | 'REFUSE';

/** True when the rule accepts; a stable refusal is `false`; a programming error is rethrown. */
function accepts(rule: () => unknown): boolean {
  try {
    rule();
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

export function allowedVisitActions(
  facts: VisitFacts,
  viewer: VisitViewer,
  reschedulePolicy: ReschedulePolicy,
): readonly VisitAction[] {
  if (!viewer.isParty) return Object.freeze([]);
  // the technician side's `locate`: a displaced technician (FIX-FUL-007 H-7) and an assignee not in
  // good standing (FIX-FUL-008 GAP-1, through the commands' own predicate) may do nothing
  if (
    viewer.side === 'TECHNICIAN' &&
    (facts.assignment.endedAt !== null || !assigneeMayAct(viewer.standing ?? 'NOT_ACTIVE'))
  ) {
    return Object.freeze([]);
  }
  const { appointment, request, assignment, now, zone } = facts;
  // the progress taps are made as the assignment's technician, exactly as `progress` builds its actor
  const actor = { kind: 'TECHNICIAN' as const, technicianId: assignment.technicianId };
  const checks: Readonly<Record<VisitAction, () => boolean>> = {
    // the window is the action's input: an instant probe satisfies the rule's ordering check, so only
    // the state, the request, the assignment and the appointment-of-assignment checks can refuse
    RESCHEDULE: () =>
      reschedulePolicy === 'ALLOW' &&
      accepts(() =>
        rescheduleAppointment(appointment, {
          windowStartsAt: now,
          windowEndsAt: now,
          request,
          assignment,
        }),
      ),
    CANCEL: () => accepts(() => cancelAppointment(appointment, { request, now })),
    MARK_EN_ROUTE: () =>
      accepts(() => markTechnicianEnRoute(appointment, { request, actor, assignment, now, zone })),
    MARK_ARRIVED: () =>
      accepts(() => markTechnicianArrived(appointment, { request, actor, assignment, now })),
  };
  return Object.freeze(
    SIDE_ACTIONS[viewer.side].filter((action) => viewer.permitted.has(action) && checks[action]()),
  );
}
