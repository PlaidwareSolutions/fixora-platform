import type { Transaction } from '@fixora/platform-database';

import type { Assignment, ServiceRequest } from '../../domain/aggregates/model.js';
import { ASSIGNED_TECHNICIAN_UNAVAILABLE } from '../../domain/value-objects/decisions.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { type FulfillmentRuntime, claimOperation } from './runtime.js';

/** Why staff find the request on the dispatch list: the assigned technician is a party to the job. */
export const OWN_HOUSEHOLD_REASON = 'TECHNICIAN_OWN_HOUSEHOLD';

const SCOPE = 'own-household';

/**
 * Tells dispatch staff that the assigned technician may not work on this job: the decision
 * `ListOpenDispatchExceptions` already reads for a suspended technician, with its own reason. The
 * command that found it is refused and rolls back, so this commits on its own, on the pool the
 * composition names for it (never the pool of the open request transaction, ADR-0011 P1).
 *
 * Once for each assignment, however often the technician tries. The dispatch reads count the flag only
 * while that assignment is live, so a takeover or a new assignment ends it, also one that commits while
 * this is being written. No lock is taken here: the refused command's own transaction is still open and
 * waits for this one, which the database could not see as a deadlock. A failure is logged and changes
 * nothing for the caller: the command is refused either way, and the next refusal writes the flag.
 */
export async function flagOwnHousehold(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  assignment: Assignment,
): Promise<void> {
  try {
    if (runtime.refusals === undefined) throw new Error('no database is composed for refusals');
    await runtime.refusals.transaction(async (tx: Transaction) => {
      const live = await runtime.assignments.loadActiveAssignment(tx, request.id);
      if (live?.id !== assignment.id) return;
      const recorded = await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: request.id },
        derivedOperationId(SCOPE, assignment.id, request.id),
        'FlagAssignedTechnicianUnavailable',
      );
      if (!recorded) return;
      await runtime.decisions.appendDecision(tx, {
        serviceRequestId: request.id,
        technicianId: assignment.technicianId,
        decisionCode: ASSIGNED_TECHNICIAN_UNAVAILABLE,
        reasonCodes: [OWN_HOUSEHOLD_REASON],
        evaluatedAt: runtime.clock(),
      });
    });
  } catch {
    try {
      runtime.logger.error('fulfillment assignment not flagged for a person', {
        aggregate_type: 'ServiceRequest',
        aggregate_id: request.id,
        ops_review: true,
      });
    } catch {
      // telemetry never fails the work
    }
  }
}
