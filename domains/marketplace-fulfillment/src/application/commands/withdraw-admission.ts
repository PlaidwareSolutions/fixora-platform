import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS } from '../../domain/errors/fulfillment-rule-errors.js';
import {
  isOpenOffer,
  offersToWithdrawForAdmission,
  withdrawOffer,
} from '../../domain/state-machines/job-offer-operations.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { isCode } from '../../domain/value-objects/checks.js';
import { FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  claimOf,
  claimOperation,
  handOver,
  observed,
  readId,
  requestInvalid,
  userOrMatchingJobOrConsumer,
} from './runtime.js';

/**
 * `withdrawAdmission` (internal; FIX-FUL-002 Part B, plan sections 2 and 5.2): the ONLY caller of
 * `withdrawCandidate` (guard G-5). It removes the known lock inversion of FUL-003 D-16: it saves the
 * REQUEST CLAIM first, then withdraws the open offers made under the admission (ascending id), and
 * only then withdraws the admission, so every path through the application layer takes the request
 * row before the admission row, as accept does. FIX-FUL-004's consumers call it; there is no route.
 */
export interface WithdrawAdmissionInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  readonly candidateId: string;
  /** A closed, upper-case reason code (recorded against the decision; never free text). */
  readonly reasonCode: string;
}

export interface WithdrawAdmissionResult {
  readonly candidateId: string;
  readonly withdrawnOffers: number;
}

export async function withdrawAdmission(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: WithdrawAdmissionInput,
): Promise<CommandResult<WithdrawAdmissionResult>> {
  const operation = 'WithdrawAdmission';
  const actor = userOrMatchingJobOrConsumer(runtime, operation, input.actor);
  const requestId = readId(input.requestId, 'requestId');
  const candidateId = readId(input.candidateId, 'candidateId');
  readId(input.operationId, 'operationId');
  if (!isCode(input.reasonCode)) throw requestInvalid(['reasonCode']);
  return observed(runtime, operation, requestId, async () => {
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: requestId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: { candidateId, withdrawnOffers: 0 },
      };
    }
    const request = await runtime.requests.loadServiceRequest(tx, requestId);
    if (request === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
    const candidate = (await runtime.candidates.listCandidates(tx, requestId)).find(
      (a) => a.id === candidateId,
    );
    if (candidate === undefined) throw new AppError(FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND);
    const active = await runtime.assignments.loadActiveAssignment(tx, requestId);
    if (active?.matchCandidateId === candidateId) {
      throw new AppError(FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS);
    }
    const offers = await runtime.offers.listOffersForRequest(tx, requestId);
    const open = offersToWithdrawForAdmission(offers, candidateId)
      .filter(isOpenOffer)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const now = runtime.clock();
    // the claim, FIRST (before the admission is locked by withdrawCandidate)
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const records: TransitionRecord[] = [];
    for (const offer of open) {
      const withdrawal = withdrawOffer(offer, { reasonCode: 'ADMISSION_WITHDRAWN' });
      await runtime.offers.saveJobOffer(tx, withdrawal.change);
      records.push(withdrawal.transition);
    }
    await runtime.candidates.withdrawCandidate(tx, candidateId, now);
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      technicianId: candidate.technicianId,
      decisionCode: 'ADMISSION_WITHDRAWN',
      reasonCodes: [input.reasonCode],
      evaluatedAt: now,
    });
    await handOver(runtime, tx, operation, records, actor);
    return {
      outcome: 'changed',
      aggregateId: requestId,
      data: { candidateId, withdrawnOffers: open.length },
    };
  });
}
