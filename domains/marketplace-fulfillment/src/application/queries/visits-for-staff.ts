import type { Transaction } from '@fixora/platform-database';

import { isVisitUnderWay } from '../../domain/state-machines/appointment-operations.js';
import type {
  AppointmentState,
  ServiceRequestState,
} from '../../domain/value-objects/vocabulary.js';
import {
  type AssignmentWork,
  type VisitWork,
  workOfAssignment,
} from '../../domain/value-objects/visit-work.js';
import { NOT_CHECKED_CODES } from '../commands/end-visit-commands.js';
import { readFact } from '../commands/read-fact.js';
import { type FulfillmentRuntime, readId } from '../commands/runtime.js';
import { LIST_LIMIT } from './queries.js';

/**
 * `ListVisitsForStaff` (G-FUL-002-1 step 1): the live jobs that nobody but staff can move on, which no
 * other list shows, and the ended visits a second person looks at.
 *
 * Two kinds of job: its technician is not `ACTIVE` (suspended, or deactivated, for which no event exists:
 * OD-FUL-008-03 option B, read when the list is read), or staff confirmed its "stop" and its visit is
 * still open. A source that cannot be read is named in `not_read`; the list is never silently short.
 */

/**
 * What staff can do now. The published values stay as they are, because a client may not know a new one:
 * after the start `step` stays `NO_STEP_YET` and `step_after_start` says the step that exists since step 3.
 */
export type VisitStep =
  'TAKE_OVER' | 'END_VISIT_REPLACE' | 'END_VISIT_CLOSE' | 'READ_AGAIN' | 'NO_STEP_YET';
/** With `work_started_seen`, `REPLACE` or `CLOSE`. */
export type StepAfterStart = 'END_VISIT_WORK_STARTED';

export interface VisitForStaffDto {
  readonly service_request_id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: string;
  readonly version: number;
  readonly trade_code: string;
  /** The visit still open, or `null`. */
  readonly visit_state: AppointmentState | null;
  /** `null`: could not be read. */
  readonly technician_active: boolean | null;
  /** Completed work is started work here, as it was published; `work_completed` tells them apart. */
  readonly work: Exclude<VisitWork, 'COMPLETED'>;
  readonly work_completed: boolean;
  readonly step: VisitStep;
  readonly step_after_start: StepAfterStart | null;
}

export interface VisitNotCheckedDto {
  readonly service_request_id: string;
  readonly not_checked: string;
  readonly ended_at: string;
  /** The reader ended it, so somebody else has to look. */
  readonly ended_by_you: boolean;
}

export type NotRead = 'TECHNICIAN_STATUS' | 'WORK_STATE' | 'MORE_JOBS' | 'MORE_NOT_CHECKED';

export interface VisitsForStaffDto {
  readonly visits: readonly VisitForStaffDto[];
  /** Newest first. */
  readonly ended_not_checked: readonly VisitNotCheckedDto[];
  readonly not_read: readonly NotRead[];
}

export interface VisitsForStaffInput {
  readonly userId: string;
  /** The work of these requests, from Service Execution, handed over by the route (ADR-0011 S4). */
  readonly readWork: (requestIds: readonly string[]) => Promise<readonly AssignmentWork[]>;
}

const LIVE: readonly ServiceRequestState[] = ['ASSIGNED', 'SCHEDULED'];
const NOT_LIVE_VISIT: readonly AppointmentState[] = ['RESCHEDULED', 'CANCELLED', 'NO_SHOW'];
/** The most live jobs one read looks at (an engineering bound; a longer list says `MORE_JOBS`). */
const SCAN_LIMIT = 1000;

export function stepOf(visitState: AppointmentState | null, work: VisitWork): VisitStep {
  if (work === 'STOP_CONFIRMED') return 'END_VISIT_CLOSE';
  if (visitState === null || !isVisitUnderWay({ state: visitState })) return 'TAKE_OVER';
  if (work === 'NOT_STARTED') return 'END_VISIT_REPLACE';
  return work === 'STARTED' ? 'NO_STEP_YET' : 'READ_AGAIN';
}

/** `read` opens a transaction; the two outside facts are read with none open (ADR-0011 P1). */
export async function listVisitsForStaff(
  runtime: FulfillmentRuntime,
  read: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
  input: VisitsForStaffInput,
): Promise<VisitsForStaffDto> {
  const userId = readId(input.userId, 'userId');
  const { found, attempts } = await read(async (tx) => ({
    found: await runtime.jobs.listLiveJobs(tx, {
      states: LIVE,
      withoutVisitStates: NOT_LIVE_VISIT,
      limit: SCAN_LIMIT,
    }),
    attempts: await runtime.jobs.listAttemptsWithOutcome(tx, {
      outcomeCodes: NOT_CHECKED_CODES,
      limit: LIST_LIMIT,
    }),
  }));
  const notRead = new Set<NotRead>();
  if (found.length === SCAN_LIMIT) notRead.add('MORE_JOBS');
  if (attempts.length === LIST_LIMIT) notRead.add('MORE_NOT_CHECKED');

  const technicianIds = [...new Set(found.map((job) => job.technicianId))];
  const active =
    technicianIds.length === 0
      ? []
      : await readFact(
          runtime.logger,
          'active technicians',
          () => {
            if (runtime.jobParties === undefined) throw new Error('no source');
            return runtime.jobParties.activeTechniciansAmong(technicianIds);
          },
          (value): value is readonly string[] => Array.isArray(value),
        );
  if (active === undefined) notRead.add('TECHNICIAN_STATUS');
  const work =
    found.length === 0
      ? []
      : await readFact(
          runtime.logger,
          'state of the work',
          () => input.readWork(found.map((job) => job.requestId)),
          (value): value is readonly AssignmentWork[] => Array.isArray(value),
        );
  if (work === undefined) notRead.add('WORK_STATE');

  const visits: VisitForStaffDto[] = [];
  for (const job of found) {
    const technicianActive = active === undefined ? null : active.includes(job.technicianId);
    const jobWork = workOfAssignment(work ?? null, job.assignmentId);
    if (technicianActive !== false && jobWork !== 'STOP_CONFIRMED') continue;
    const step = stepOf(job.visitState, jobWork);
    visits.push(
      Object.freeze({
        service_request_id: job.requestId,
        state: job.state,
        state_changed_at: job.stateChangedAt.toISOString(),
        version: job.version,
        trade_code: job.tradeCode,
        visit_state: job.visitState,
        technician_active: technicianActive,
        work: jobWork === 'COMPLETED' ? 'STARTED' : jobWork,
        work_completed: jobWork === 'COMPLETED',
        step,
        step_after_start: step === 'NO_STEP_YET' ? 'END_VISIT_WORK_STARTED' : null,
      }),
    );
  }
  if (visits.length > LIST_LIMIT) notRead.add('MORE_JOBS');
  return Object.freeze({
    visits: Object.freeze(visits.slice(0, LIST_LIMIT)),
    ended_not_checked: Object.freeze(
      attempts.map((a) =>
        Object.freeze({
          service_request_id: a.serviceRequestId,
          not_checked: a.outcomeCode,
          ended_at: a.attemptedAt.toISOString(),
          ended_by_you: a.actorUserId === userId,
        }),
      ),
    ),
    not_read: Object.freeze([...notRead]),
  });
}
