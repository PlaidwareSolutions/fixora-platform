import type { Outcome } from '../booking/request-view';
import type { WorkOutcome } from '../service-work/work-status';
import type { VisitRead, WorkStage } from './visit-stage';

/**
 * "What happens next" on the request page: the usual steps, with the one the server's states prove as
 * the present one. Pure. Where no usual step follows (a request that ended or that a person handles, a
 * visit that was cancelled, a declined change), or where what was read does not prove a step, there is no
 * list. It names no time and no person, and a step before the present one is called done only because the
 * server's own state tables lead through it.
 */
const STEPS = Object.freeze({
  looking: 'Looking for a technician',
  assigned: 'Technician assigned',
  planned: 'Visit planned',
  en_route: 'Technician on the way',
  arrived: 'Technician arrived',
  confirmed: 'Work confirmed',
  started: 'Work started',
  finished: 'Work finished',
  signed_off: 'Sign-off by your household',
});
export type StepKey = keyof typeof STEPS;
/** A step still to come is said as one, so nobody reads it as a claim that it happened. */
const LATER: Readonly<Partial<Record<StepKey, string>>> = Object.freeze({
  assigned: 'A technician takes the job',
  planned: 'The visit is planned',
  en_route: 'The technician sets out',
  arrived: 'The technician reaches your home',
  confirmed: 'The technician confirms the work',
  started: 'The work starts',
  finished: 'The technician finishes the work',
});
const ORDER = Object.keys(STEPS) as readonly StepKey[];

export interface RequestStep {
  readonly key: StepKey;
  readonly label: string;
  readonly status: 'done' | 'now' | 'later';
}

export interface StepFacts {
  readonly request: Outcome;
  readonly currentAppointmentId: string | undefined;
  /** The visit as read now; it counts only for the appointment the request names now. */
  readonly visit: VisitRead | undefined;
  /**
   * The state of the work order, `none` when the server says that there is none. Absent while that is
   * not known (still loading, failed, out of date, unreadable): a visit stays "arrived" after the work,
   * so without it no step is proven.
   */
  readonly work: WorkOutcome | 'none' | undefined;
  readonly stage: WorkStage;
  /** The server says that no visit can be set any more: no usual step follows. */
  readonly timesPassed: boolean;
}

const WORK: Readonly<Partial<Record<WorkOutcome | 'none', StepKey>>> = Object.freeze({
  in_progress: 'started',
  change_waiting: 'started',
  change_approved: 'started',
  completed: 'finished',
});

function presentStep(facts: StepFacts): StepKey | undefined {
  const { request, currentAppointmentId, visit, work, stage } = facts;
  if (request === 'matching') return 'looking';
  if (request !== 'assigned' && request !== 'scheduled') return undefined;
  if (work === undefined || facts.timesPassed) return undefined;
  const byWork = WORK[work];
  if (byWork !== undefined) return byWork;
  // a start that is only remembered, a stopped visit, an unknown or ended state: nothing is proven
  if (stage !== 'none' || (work !== 'none' && work !== 'reviewing' && work !== 'confirmed'))
    return undefined;
  if (currentAppointmentId === undefined) return request === 'assigned' ? 'assigned' : undefined;
  if (visit?.appointmentId !== currentAppointmentId) return undefined;
  switch (visit.outcome) {
    case 'unscheduled':
      return 'assigned';
    case 'scheduled':
      return 'planned';
    case 'enroute':
      return 'en_route';
    case 'arrived':
      return work === 'confirmed' ? 'confirmed' : 'arrived';
    default:
      return undefined;
  }
}

/** The last step that is done, the present one and those after it, in order; empty when there is no list. */
export function requestSteps(
  facts: StepFacts,
  /** False where the app shows no sign-off (its wording is not released there). */
  signoffShown: boolean,
): readonly RequestStep[] {
  const now = presentStep(facts);
  if (now === undefined) return [];
  const at = ORDER.indexOf(now);
  // the technician may confirm the work before the visit: then it is done, not still to come
  const early = facts.work === 'confirmed' && at < ORDER.indexOf('confirmed');
  const step = (key: StepKey, status: RequestStep['status']): RequestStep =>
    Object.freeze({
      key,
      label: status === 'later' ? (LATER[key] ?? STEPS[key]) : STEPS[key],
      status,
    });
  return Object.freeze([
    ...ORDER.slice(Math.max(0, at - 1), at).map((key) => step(key, 'done')),
    ...(early ? [step('confirmed', 'done')] : []),
    step(now, 'now'),
    ...ORDER.slice(at + 1)
      .filter((key) => !(early && key === 'confirmed') && (signoffShown || key !== 'signed_off'))
      .map((key) => step(key, 'later')),
  ]);
}
