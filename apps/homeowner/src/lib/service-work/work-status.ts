/**
 * The plain-words work status of a visit (FIX-HO-011 D-3; OD-W5-10 option A): a total copy table
 * from the server's `WorkOrder` state to an outcome, read with `Object.hasOwn`, exact case, anything
 * else neutral (the FIX-HO-008/009/010 pattern). It holds words and two display groupings only; it
 * offers and refuses nothing. Its keys are held EQUAL to the server's `WORK_ORDER_STATES` by
 * `work-status.test.ts`, so a new server state fails this app's suite until it is placed on purpose.
 */
export type WorkOutcome =
  | 'reviewing'
  | 'confirmed'
  | 'in_progress'
  | 'change_waiting'
  | 'change_approved'
  | 'change_declined'
  | 'completed'
  | 'closed'
  | 'cancelled'
  | 'neutral';

export const WORK_OUTCOMES: Readonly<Record<string, WorkOutcome>> = Object.freeze({
  // no scope version exists before the confirmation (FIX-TECH-008 F2)
  CREATED: 'reviewing',
  ACCEPTED: 'reviewing',
  TECH_REVIEW: 'reviewing',
  // every state from the confirmation to the arrival follows a confirmed scope
  SCOPE_CONFIRMED: 'confirmed',
  SCHEDULED: 'confirmed',
  EN_ROUTE: 'confirmed',
  ARRIVED: 'confirmed',
  IN_PROGRESS: 'in_progress',
  SCOPE_CHANGE_PENDING: 'change_waiting',
  CUSTOMER_APPROVED: 'change_approved',
  CUSTOMER_REJECTED: 'change_declined',
  COMPLETED: 'completed',
  CUSTOMER_REVIEW: 'completed',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
});

export function workOutcomeOf(state: unknown): WorkOutcome {
  if (typeof state !== 'string' || !Object.hasOwn(WORK_OUTCOMES, state)) return 'neutral';
  return WORK_OUTCOMES[state] ?? 'neutral';
}

/**
 * OD-W5-10 A: the arrived card is kept until work starts. True once the server's state is past the
 * start of work; a neutral (unknown) state keeps the Wave 4 view, fail closed.
 */
export const workStarted = (outcome: WorkOutcome): boolean =>
  !beforeStart(outcome) && outcome !== 'neutral';

/** The server's state is known and comes before the start of the work. */
export const beforeStart = (outcome: WorkOutcome): boolean =>
  outcome === 'reviewing' || outcome === 'confirmed';

/** Whether the work order can still move, so a screen keeps asking (the two terminal states do not). */
export const workChanges = (outcome: WorkOutcome): boolean =>
  outcome !== 'closed' && outcome !== 'cancelled';

/**
 * FIX-HO-014 D-3, D-4: whether the server's state says the work is completed (`COMPLETED`,
 * `CUSTOMER_REVIEW`, `CLOSED`), so the completion page reads the technician's record and the work
 * status card links to it. The reads themselves decide who may see it (the server, OD-W7-09 C).
 */
export const workCompleted = (outcome: WorkOutcome): boolean =>
  outcome === 'completed' || outcome === 'closed';
