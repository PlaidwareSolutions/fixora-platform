import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type AssignmentDto, toAssignmentDto } from '../../domain/aggregates/dto.js';
import type { MatchCandidate, ServiceRequest } from '../../domain/aggregates/model.js';
import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { FULFILLMENT_ELIGIBILITY_UNDETERMINED } from '../../domain/errors/fulfillment-rule-errors.js';
import { dispatchTechnicianManually } from '../../domain/state-machines/assignment-operations.js';
import { requireEligible } from '../../domain/state-machines/eligibility.js';
import { DecisionLedger, freshnessError, freshnessRefusal } from './decision-support.js';
import { assessNow } from './offer-commands.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  actorNotPermitted,
  claimOf,
  claimOperation,
  deciders,
  handOver,
  observed,
  readId,
  userIdOfTechnician,
  userActor,
} from './runtime.js';
import { tiesOfAll } from './staff-independence.js';

/**
 * `AssignTechnician` (manual dispatch, invariant 6; FIX-FUL-002 Part B, plan sections 3 and 5.2). The same eligibility check applies as to an automated assignment, and a staff
 * member who is the technician being assigned is refused (OD-SEC-H-S1-01: no self-dispatch), and so is one
 * who is not independent of that technician or of the job (G-FUL-002-2, the rule `EndVisitUnderWay` has).
 */

export interface AssignTechnicianInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /** The technician staff chose: a target, never the caller (guard G-10 reads `actor`). */
  readonly assigneeTechnicianId: string;
  /** Who proposed and who approved it, when it is an approved manual action; the actor is checked anyway. */
  readonly alsoDecidedBy?: readonly string[];
}

export interface AssignTechnicianResult {
  readonly assignment: AssignmentDto;
  readonly request: { readonly id: string; readonly state: string; readonly version: number };
}

async function loadRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

export async function assignTechnician(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AssignTechnicianInput,
): Promise<CommandResult<AssignTechnicianResult>> {
  const operation = 'AssignTechnician';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  const assignee = readId(input.assigneeTechnicianId, 'technicianId');
  readId(input.operationId, 'operationId');
  const people = deciders(actor, input.alsoDecidedBy);
  return observed(runtime, operation, requestId, async () => {
    // OD-SEC-H-S1-01: a staff member never dispatches themself. The check is on the ASSIGNEE's own
    // row (whose user is it?), so a user holding technician rows at several companies is refused for
    // every one of them; a failed read is the retryable port error, never a pass (fail closed)
    const own = await userIdOfTechnician(runtime, assignee);
    if (own !== null && people.includes(own)) throw actorNotPermitted();
    const ties = tiesOfAll({ parties: runtime.jobParties, logger: runtime.logger }, people);
    const company = await ties.company(assignee);
    if (company === 'TIED') throw actorNotPermitted();
    const view = async (
      outcome: 'changed' | 'unchanged',
    ): Promise<CommandResult<AssignTechnicianResult>> => {
      const request = await loadRequest(runtime, tx, requestId);
      const active = await runtime.assignments.loadActiveAssignment(tx, requestId);
      if (active === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
      return {
        outcome,
        aggregateId: requestId,
        data: {
          assignment: toAssignmentDto(active),
          request: { id: request.id, state: request.state, version: request.version },
        },
      };
    };
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: requestId },
        input.operationId,
        operation,
      ))
    ) {
      return await view('unchanged');
    }
    const request = await loadRequest(runtime, tx, requestId);
    const household = await ties.household(request);
    if (household === 'TIED') throw actorNotPermitted();
    if (request.geographyScope === null) {
      throw new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
    }
    const admissions = await runtime.candidates.listCandidates(tx, requestId);

    // the same freshness and the same finding as an automated assignment: assessed before any write
    const assessment = await assessNow(runtime, request, assignee);
    const now = runtime.clock();
    const ledger = new DecisionLedger(runtime, tx, requestId);
    const stale = await freshnessRefusal(
      runtime,
      ledger,
      request,
      request.geographyScope,
      actor,
      [assessment.finding],
      now,
    );
    if (stale !== null) throw freshnessError(stale);
    // an ineligible technician is refused before any admission is created, whatever the actor
    requireEligible(assessment.finding, {
      technicianId: assignee,
      serviceRequestId: requestId,
      now,
    });
    // after the refusals that say more: a technician nobody knows is answered as before
    if (company === 'NOT_KNOWN' || household === 'NOT_KNOWN')
      throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);

    await ledger.flush();
    let claimedVersion: number;
    const current = admissions.find((a) => a.technicianId === assignee && a.withdrawnAt === null);
    if (current === undefined) {
      // the admission is created under the request version read (the claim bumps it)
      claimedVersion = await runtime.candidates.addCandidates(tx, requestId, request.version, [
        {
          technicianId: assignee,
          eligibilityResult: 'ELIGIBLE',
          eligibilityEvaluatedAt: assessment.finding.evaluatedAt,
          rank: null,
        },
      ]);
    } else {
      claimedVersion = (await runtime.requests.saveServiceRequest(tx, claimOf(request))).version;
    }
    const claimed: ServiceRequest = { ...request, version: claimedVersion };
    const candidate: MatchCandidate | undefined = (
      await runtime.candidates.listCandidates(tx, requestId)
    ).find((a) => a.technicianId === assignee && a.withdrawnAt === null);
    if (candidate === undefined) throw new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED);
    const result = dispatchTechnicianManually({
      actor: { kind: 'OPERATIONS', userId: actor.userId },
      request: claimed,
      candidate,
      finding: assessment.finding,
      activeAssignment: await runtime.assignments.loadActiveAssignment(tx, requestId),
      assignedAt: now,
    });
    await runtime.requests.saveServiceRequest(tx, result.request);
    await runtime.assignments.createAssignment(tx, result.assignment);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: requestId,
      mode: 'MANUAL',
      outcomeCode: 'MANUAL_ASSIGNED',
      actorUserId: actor.userId,
      attemptedAt: now,
    });
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      technicianId: assignee,
      decisionCode: 'MANUAL_ASSIGNED',
      reasonCodes: ['MANUAL_DISPATCH'],
      evaluatedAt: now,
    });
    await runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'service_request.assign',
      resource: { type: 'service_request', id: requestId },
      reason: 'MANUAL_DISPATCH',
      before: { state: request.state, version: request.version },
      after: {
        state: result.request.state,
        version: result.request.version,
        authority: 'dispatch.assign',
      },
    });
    await handOver(runtime, tx, operation, [result.transition], actor);
    return await view('changed');
  });
}
