import type {
  Appointment,
  Assignment,
  AvailabilityWindowRecord,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import {
  type AssigneeStanding,
  type ReschedulePolicy,
  type VisitAction,
  type VisitSide,
  allowedVisitActions,
} from '../../domain/state-machines/visit-allowance.js';
import { SCHEDULING_POLICY_NAME } from '../../policies/scheduling.js';
import { availabilityOf } from '../commands/appointment-commands.js';
import { type FulfillmentRuntime, previewPolicy } from '../commands/runtime.js';
import {
  type SchedulingAsk,
  arrivalMinutesOf,
  schedulingAsk,
  technicianWindowExists,
} from '../commands/scheduling-context.js';

/**
 * The ONE place that decides what a viewer may do with a visit now (FIX-FUL-007 plan section 2). It
 * receives the facts the commands would gather (read by the caller in Fulfillment's own read
 * transaction, which is CLOSED before this runs: review M3), and asks the pure `allowedVisitActions`,
 * which asks the commands' own rules. For a technician reschedule it then asks, outside any
 * Fulfillment transaction, what the reschedule command asks: the scheduling policy (PREVIEWED, nothing
 * recorded) with the command's own context, the decided arrival length, the assignee's declared
 * availability through the pool, and whether ANY window the command would take exists (review M2).
 * Every failure is "not offered", and no reason is given to the viewer.
 *
 * FIX-FUL-008 (GAP-1) narrowed it here: the technician side carries the assignee's standing, and
 * `allowedVisitActions` lists no word unless `assigneeMayAct` (the predicate the commands call)
 * accepts it; the contract does not change (a word simply disappears).
 */

export interface VisitViewerInput {
  readonly side: VisitSide;
  /** The command's identity check, already answered by the caller (requester, or owner of the assignee's row). */
  readonly isParty: boolean;
  /** The actions whose route permission the viewer holds on the resource, asked of the authorizer by the route. */
  readonly permitted: ReadonlySet<VisitAction>;
  /** FIX-FUL-008 GAP-1: the assignee's standing (technician side; absent there is `NOT_ACTIVE`). */
  readonly standing?: AssigneeStanding;
}

export interface LocatedVisit {
  readonly appointment: Appointment;
  readonly request: ServiceRequest;
  readonly assignment: Assignment;
}

/**
 * What a TECHNICIAN reschedule reads from Fulfillment before it decides, gathered in the read
 * transaction: the homeowner's stored windows, the technician side's reschedule count and the
 * technician's live appointments (the calendar). Absent on the list reads, which never carry
 * RESCHEDULE (review M3: the single read is the authority for it).
 */
export interface RescheduleFacts {
  readonly homeownerWindows: readonly AvailabilityWindowRecord[];
  readonly rescheduleCount: number;
  readonly live: readonly Appointment[];
}

/** The reschedule command's own policy, availability and window questions, read only. */
async function technicianReschedule(
  runtime: FulfillmentRuntime,
  visit: LocatedVisit,
  facts: RescheduleFacts,
  now: Date,
): Promise<ReschedulePolicy> {
  let ask: SchedulingAsk | null;
  try {
    ask = schedulingAsk(
      visit.request,
      facts.homeownerWindows,
      visit.request.requestedAt,
      facts.rescheduleCount,
    );
  } catch {
    return 'REFUSE'; // `windowStats` refuses the set: the command could not evaluate either
  }
  if (ask === null) return 'REFUSE';
  const answer = await previewPolicy(runtime, {
    policyName: SCHEDULING_POLICY_NAME,
    request: visit.request,
    scope: ask.scope,
    context: ask.context,
  });
  if (answer.kind !== 'DECIDED' || answer.decision.outcome !== 'allow') return 'REFUSE';
  if (runtime.policy === undefined) return 'REFUSE';
  let arrival: number | undefined;
  try {
    arrival = arrivalMinutesOf(await runtime.policy.valuesOf(answer.decision));
  } catch {
    return 'REFUSE';
  }
  if (arrival === undefined) return 'REFUSE';
  let technician;
  try {
    technician = await availabilityOf(runtime, visit.request, visit.assignment.technicianId);
  } catch {
    return 'REFUSE'; // no pool, an unknown answer or a failed read: the command refuses PORT_UNAVAILABLE
  }
  return technicianWindowExists({
    appointmentId: visit.appointment.id,
    arrivalMinutes: arrival,
    now,
    homeowner: facts.homeownerWindows,
    technician,
    live: facts.live,
  })
    ? 'ALLOW'
    : 'REFUSE';
}

/**
 * The words for one visit. `now` is read once from the runtime's clock, the source the commands read
 * (`runtime.clock()`), so a read and a command at the same instant judge the same windows.
 */
export async function visitAllowance(
  runtime: FulfillmentRuntime,
  visit: LocatedVisit,
  viewer: VisitViewerInput,
  reschedule?: RescheduleFacts,
  /**
   * The zone of the visit's area (G-FUL-007-1). The list reads pass none, because they make no outside
   * read: there "on the way" may be listed on the evening before, and the command still refuses it.
   */
  zone: string | null = null,
): Promise<readonly VisitAction[]> {
  const now = runtime.clock();
  const facts = { ...visit, now, zone };
  // first without the policy: the outside reads are made only when they are the last thing that could refuse
  const provisional = allowedVisitActions(facts, viewer, 'ALLOW');
  if (!provisional.includes('RESCHEDULE')) return provisional;
  // OD-FUL-007-01: the homeowner's reschedule is judged on a window the homeowner proposes, and no
  // window is offered until that decision; a list read carries no reschedule facts
  const policy =
    viewer.side === 'TECHNICIAN' && reschedule !== undefined
      ? await technicianReschedule(runtime, visit, reschedule, now)
      : 'REFUSE';
  return allowedVisitActions(facts, viewer, policy);
}
