import type { Outcome } from '../booking/request-view';
import { type AppointmentOutcome, isUnderway } from './appointment-view';

/** What became of the visit of a scheduled request, for the words of the page around its own cards. */
export type VisitStage = 'planned' | 'begun' | 'cancelled' | 'done';

/**
 * The work order as last read. `started` also stands for a start that is only remembered: the page then
 * knows that work began once, not that it goes on.
 */
export type WorkStage = 'none' | 'started' | 'in_progress' | 'done' | 'cancelled';

/** An appointment's outcome, with the id of the appointment it was read from. */
export interface VisitRead {
  readonly appointmentId: string;
  readonly outcome: AppointmentOutcome;
}

/**
 * The page's words about the visit. What was read of an earlier appointment says nothing about the one
 * the request names now, so it counts only for its own. `underWay` is only what a read says: on the way,
 * arrived, or work in progress.
 */
export function visitStageOf(facts: {
  readonly request: Outcome;
  readonly currentAppointmentId: string | undefined;
  readonly visit: VisitRead | undefined;
  readonly work: WorkStage;
}): { readonly stage: VisitStage; readonly underWay: boolean } {
  const { request, currentAppointmentId, visit, work } = facts;
  if (request !== 'scheduled') return { stage: 'planned', underWay: false };
  if (work === 'done') return { stage: 'done', underWay: false };
  const read =
    visit !== undefined && visit.appointmentId === currentAppointmentId ? visit.outcome : undefined;
  const underWay = work === 'in_progress' || (read !== undefined && isUnderway(read));
  if (underWay || work !== 'none' || read === 'closed') return { stage: 'begun', underWay };
  return { stage: read === 'cancelled' ? 'cancelled' : 'planned', underWay };
}
