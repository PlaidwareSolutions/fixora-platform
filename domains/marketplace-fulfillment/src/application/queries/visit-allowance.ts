import type { Transaction } from '@fixora/platform-database';

import type { Appointment, Assignment, ServiceRequest } from '../../domain/aggregates/model.js';
import {
  type ReschedulePolicy,
  type VisitAction,
  type VisitSide,
  allowedVisitActions,
} from '../../domain/state-machines/visit-allowance.js';
import {
  MAX_WINDOWS_PER_REQUEST,
  isOrdered,
  windowStats,
} from '../../domain/state-machines/windows.js';
import { SCHEDULING_POLICY_NAME } from '../../policies/scheduling.js';
import { type FulfillmentRuntime, previewPolicy } from '../commands/runtime.js';

/**
 * The ONE place that decides what a viewer may do with a visit now (FIX-FUL-007 plan section 2). It
 * gathers the facts each command would gather, in the command's own way, and asks the pure
 * `allowedVisitActions`, which asks the commands' own rules. Reads only: the policy is PREVIEWED
 * (nothing is recorded in Trust & Risk) and nothing is written here.
 *
 * FIX-FUL-008 (GAP-1) narrows this function for an assignee who may no longer act; the contract does
 * not change (a word simply disappears).
 */

export interface VisitViewerInput {
  readonly side: VisitSide;
  /** The command's identity check, already answered by the caller (requester, or owner of the assignee's row). */
  readonly isParty: boolean;
  /** The actions whose route permission the viewer holds on the resource, asked of the authorizer by the route. */
  readonly permitted: ReadonlySet<VisitAction>;
}

export interface LocatedVisit {
  readonly appointment: Appointment;
  readonly request: ServiceRequest;
  readonly assignment: Assignment;
}

/**
 * The scheduling policy's answer to a TECHNICIAN reschedule, exactly as `rescheduleAppointment` asks
 * it: the stored scope, urgency `STANDARD`, the homeowner's stored windows measured from the request's
 * submission time and the side's reschedule count; `allow` and readable values, or nothing. A failure
 * of any kind is `REFUSE` and is never explained to the viewer.
 */
async function technicianReschedulePolicy(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
): Promise<ReschedulePolicy> {
  if (request.geographyScope === null) return 'REFUSE';
  const windows = await runtime.availability.listWindows(tx, request.id);
  // `windowStats` refuses an empty, oversized or disordered set: the command could not evaluate either
  if (
    windows.length === 0 ||
    windows.length > MAX_WINDOWS_PER_REQUEST ||
    !windows.every((w) => isOrdered(w))
  ) {
    return 'REFUSE';
  }
  const count = await runtime.reschedules.countBySide(tx, request.id, 'TECHNICIAN');
  const answer = await previewPolicy(runtime, {
    policyName: SCHEDULING_POLICY_NAME,
    request,
    scope: request.geographyScope,
    context: {
      urgency: 'STANDARD',
      ...windowStats(request.requestedAt, windows),
      rescheduleCountBySide: count,
    },
  });
  if (answer.kind !== 'DECIDED' || answer.decision.outcome !== 'allow') return 'REFUSE';
  if (runtime.policy === undefined) return 'REFUSE';
  try {
    const values = await runtime.policy.valuesOf(answer.decision);
    return typeof values.arrivalWindowMinutes === 'number' ? 'ALLOW' : 'REFUSE';
  } catch {
    return 'REFUSE';
  }
}

export async function visitAllowance(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  visit: LocatedVisit,
  viewer: VisitViewerInput,
): Promise<readonly VisitAction[]> {
  const facts = { ...visit, now: runtime.clock() };
  // first without the policy: the preview is asked only when it is the last thing that could refuse
  const provisional = allowedVisitActions(facts, viewer, 'ALLOW');
  if (!provisional.includes('RESCHEDULE')) return provisional;
  // OD-FUL-007-01: the homeowner's reschedule is evaluated on the window the homeowner proposes, and
  // no window is offered until that decision; the homeowner side is never previewed
  const policy =
    viewer.side === 'TECHNICIAN'
      ? await technicianReschedulePolicy(runtime, tx, visit.request)
      : 'REFUSE';
  return allowedVisitActions(facts, viewer, policy);
}
