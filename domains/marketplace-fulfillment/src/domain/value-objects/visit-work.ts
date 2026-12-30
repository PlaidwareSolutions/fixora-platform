/**
 * What is known about the work of a job (G-FUL-002-1 step 1). Service Execution owns the fact and states
 * it in these words (`createServiceExecutionVisitWork`); Fulfillment asks nobody: the API route reads it
 * and hands it over (ADR-0011 S4), because Service Execution already reads Fulfillment.
 */
export const VISIT_WORK_STATES = Object.freeze([
  'NOT_STARTED',
  'STARTED',
  /** The work had started; after a rejected change a person confirmed the technician's "stop". */
  'STOP_CONFIRMED',
  /** The work is done. The job is the company's, and nobody ends its visit. */
  'COMPLETED',
  /** The fact could not be read, or it fits no case above. Never read as "not started". */
  'NOT_KNOWN',
] as const);
export type VisitWork = (typeof VISIT_WORK_STATES)[number];

/** The work of one assignment. An assignment that is not in the answer has no work order. */
export interface AssignmentWork {
  readonly assignmentId: string;
  readonly work: VisitWork;
  /** The work order is cancelled, whatever word its work has. */
  readonly cancelled?: boolean;
}

/** `null`: the source could not be read. No work order means that no work can have started. */
export function workOfAssignment(
  answer: readonly AssignmentWork[] | null,
  assignmentId: string,
): VisitWork {
  if (!Array.isArray(answer)) return 'NOT_KNOWN';
  const found = (answer as readonly AssignmentWork[]).find((a) => a.assignmentId === assignmentId);
  if (found === undefined) return 'NOT_STARTED';
  return VISIT_WORK_STATES.includes(found.work) ? found.work : 'NOT_KNOWN';
}

/**
 * The job is still to be done: its work has not started or is under way, and its work order is not
 * cancelled. A list of what is allowed, so a new word, and an entry that does not say that it is not
 * cancelled, are refused.
 */
export function workIsToBeDone(answer: readonly AssignmentWork[], assignmentId: string): boolean {
  const work = workOfAssignment(answer, assignmentId);
  if (work !== 'NOT_STARTED' && work !== 'STARTED') return false;
  return answer.every((a) => a.assignmentId !== assignmentId || a.cancelled === false);
}
