import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type JobOfferDto,
  toJobOfferDto,
  toServiceRequestDto,
} from '../../domain/aggregates/dto.js';
import type { MatchCandidate, ServiceRequest } from '../../domain/aggregates/model.js';
import { rankFindings } from '../../domain/state-machines/ranking.js';
import {
  earliestArrival,
  hasTimeLeft,
  lastArrivalStart,
  offerExpiry,
} from '../../domain/state-machines/windows.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  findingContextOf,
  outcomeOf,
  selectCandidates,
} from '../../domain/state-machines/eligibility.js';
import {
  createJobOffer,
  isLiveOffer,
  isOpenOffer,
  sendOffer,
} from '../../domain/state-machines/job-offer-operations.js';
import { beginOffering } from '../../domain/state-machines/service-request-operations.js';
import { MATCHING_POLICY_NAME } from '../../policies/matching.js';
import type { CandidateAssessment, PoolRequest } from '../ports/candidate-pool.js';
import { DecisionLedger, bookedScheduling, freshnessRefusal } from './decision-support.js';
import { escalateRequest, openOfferExists } from './escalation.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  evaluatePolicy,
  observedStaffRun,
  claimOperation,
  handOver,
  readId,
  userOrMatchingJob,
  valuesOfDecision,
} from './runtime.js';
import type { ServiceRequestResult } from './request-commands.js';

/**
 * `GenerateMatchCandidates` and `OfferJob` (FIX-FUL-002 Part A; plan sections 3, 5.3, 6, 7, 8).
 *
 * Both fail closed into manual dispatch (specification section 17, a COMMITTED outcome, never a
 * rolled-back error) when automation cannot decide safely: no active policy, a policy source
 * failure, an eligibility source failure or unknown answer, an eligibility answer older than the
 * freshness policy allows, no eligible candidate. Eligibility is decided BEFORE ranking and a rank
 * cannot lift a block (invariants 1 and 4); the offer limits, expiry and order are policy values,
 * never constants here.
 *
 * `OfferJob` never escalates over a live offer (Fulfillment specification, amendment 2026-12-28): with
 * one, whatever keeps it from making another is `FULFILLMENT_OPEN_OFFER_EXISTS`. A person who wants the
 * request anyway runs `EscalateManualDispatch`.
 */

export interface MatchingResult extends ServiceRequestResult {
  /** `OFFERING`, or `MANUAL_DISPATCH` with the recorded `reason`. */
  readonly routedTo: 'OFFERING' | 'MANUAL_DISPATCH';
  readonly reason: string | null;
  readonly admitted: number;
}

export interface OfferJobResult extends MatchingResult {
  readonly offer: JobOfferDto | null;
}

export interface MatchingInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /**
   * FIX-FUL-009 review m7: the matching job's mode. An answer that is only "a source could not be read
   * now" (a policy port or the eligibility pool unavailable or timed out) rolls the step back with the
   * retryable `FULFILLMENT_PORT_UNAVAILABLE` instead of routing the request to a person, so the job
   * retries on its next run and escalates through its own three-failure rule (`JOB_FAILED`). A definite
   * answer (no active version, no eligible candidate, a refused or stale finding) still routes at once.
   * A person's call (the staff route) never sets it: there the answer is shown at once, as before.
   */
  readonly retryUnavailable?: boolean;
}

async function loadRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  // the request is read FIRST, before any offer (plan section 5.1; FUL-003 hand-off b)
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

const poolRequestOf = (request: ServiceRequest, rejectUnavailable = false): PoolRequest => ({
  serviceRequestId: request.id,
  tradeCode: request.tradeCode,
  serviceRegionId: request.serviceRegionId,
  postalCode: request.postalCode,
  requesterUserId: request.requesterUserId,
  propertyId: request.propertyId,
  // second review item 2: the job's mode reaches the assembly, so an outage is a retry, not a refusal
  ...(rejectUnavailable ? { rejectUnavailable: true } : {}),
});

export async function generateMatchCandidates(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: MatchingInput,
): Promise<CommandResult<MatchingResult>> {
  const operation = 'GenerateMatchCandidates';
  const actor = userOrMatchingJob(runtime, operation, input.actor);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  return observedStaffRun(
    runtime,
    tx,
    {
      operation,
      actor: input.actor,
      requestId,
      action: 'service_request.generate_candidates',
      authority: 'dispatch.match',
    },
    async () => {
      const replay = async (): Promise<CommandResult<MatchingResult>> => {
        const current = await loadRequest(runtime, tx, requestId);
        return {
          outcome: 'unchanged',
          aggregateId: requestId,
          data: {
            request: toServiceRequestDto(current),
            routedTo: current.state === 'MANUAL_DISPATCH' ? 'MANUAL_DISPATCH' : 'OFFERING',
            reason: null,
            admitted: 0,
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
        return await replay();
      }
      const request = await loadRequest(runtime, tx, requestId);
      // refuses at once unless the request is MATCHING (the table decides)
      const offeringMove = beginOffering(request);
      const ledger = new DecisionLedger(runtime, tx, requestId);
      // the scope the booking was evaluated under, stored with the request (F1); none is never Global
      const scope: unknown = request.geographyScope;

      const toManual = async (reason: string): Promise<CommandResult<MatchingResult>> => {
        await ledger.flush();
        const records = await escalateRequest(runtime, tx, request, {
          reasonCode: reason,
          actor,
          at: runtime.clock(),
        });
        await handOver(runtime, tx, operation, records, actor);
        const saved = await loadRequest(runtime, tx, requestId);
        return {
          outcome: 'changed',
          aggregateId: requestId,
          data: {
            request: toServiceRequestDto(saved),
            routedTo: 'MANUAL_DISPATCH',
            reason,
            admitted: 0,
          },
        };
      };
      // review m7: a source that could not be read now is a retry for the job, a person for staff
      const unavailable = (reason: string): Promise<CommandResult<MatchingResult>> =>
        input.retryUnavailable === true
          ? Promise.reject(new AppError(FULFILLMENT_PORT_UNAVAILABLE, { details: { reason } }))
          : toManual(reason);

      if (request.geographyScope === null) return toManual('GEOGRAPHY_UNKNOWN');
      const windows = await runtime.availability.listWindows(tx, requestId);
      if (windows.length === 0) return toManual('NO_WINDOWS');
      // booking policy: the arrival window length (and a re-check that the booking is still allowed)
      const scheduling = await bookedScheduling(runtime, ledger, request, windows, actor);
      if ('reason' in scheduling) {
        return scheduling.unavailable
          ? unavailable(scheduling.reason)
          : toManual(scheduling.reason);
      }
      const { arrivalMinutes, bookable } = scheduling;
      // F9: the trade must still be on the decided bookable list (it may have fallen off since booking)
      if (!Array.isArray(bookable) || !bookable.includes(request.tradeCode)) {
        return toManual('TRADE_NO_LONGER_BOOKABLE');
      }
      // a booking whose times are over goes to a person as one without times
      if (!hasTimeLeft(windows, runtime.clock(), arrivalMinutes)) return toManual('NO_WINDOWS');

      const matching = await evaluatePolicy(runtime, {
        policyName: MATCHING_POLICY_NAME,
        request,
        scope,
        context: { closedOfferCount: 0, openOfferCount: 0 },
        actor,
      });
      if (matching.kind === 'NO_ACTIVE_POLICY') return toManual('NO_ACTIVE_POLICY');
      if (matching.kind === 'UNAVAILABLE') return unavailable('POLICY_UNAVAILABLE');
      if (matching.kind !== 'DECIDED') return toManual('POLICY_UNAVAILABLE');
      ledger.policy(matching.decision, runtime.clock());
      if (matching.decision.outcome !== 'allow') {
        return toManual(matching.decision.reasonCodes[0] ?? 'VALUES_INVALID');
      }

      // eligibility: the one assembly point is the composition-root adapter (S6: unknown fails closed)
      if (runtime.pool === undefined) return await toManual('ELIGIBILITY_UNDETERMINED');
      let assessments: readonly CandidateAssessment[];
      try {
        assessments = await runtime.pool.assess(
          poolRequestOf(request, input.retryUnavailable === true),
        );
      } catch {
        return unavailable('ELIGIBILITY_UNDETERMINED');
      }
      // read AFTER the assessment: a finding is stamped at its compute time, never later than now
      const now = runtime.clock();
      if (assessments.length === 0) return toManual('NO_ELIGIBLE_CANDIDATE');
      const stale = await freshnessRefusal(
        runtime,
        ledger,
        request,
        scope,
        actor,
        assessments.map((a) => a.finding),
        now,
      );
      if (stale === 'POLICY_UNAVAILABLE') return unavailable(stale);
      if (stale !== null) return toManual(stale);

      const ids = assessments.map((a) => a.finding.technicianId);
      const busy = await runtime.appointments.liveWindowsForTechnicians(tx, ids);
      const lastOffered = await runtime.offers.lastOfferedAt(tx, ids);
      const byTechnician = new Map(assessments.map((a) => [a.finding.technicianId, a]));
      const entries = rankFindings(
        assessments.map((a) => a.finding),
        (technicianId) => ({
          technicianId,
          earliestArrival: earliestArrival({
            homeowner: windows,
            technician: byTechnician.get(technicianId)?.availability ?? [],
            busy: busy.get(technicianId) ?? [],
            notBefore: now,
            arrivalMinutes,
          }),
          lastOfferedAt: lastOffered.get(technicianId) ?? null,
        }),
      );
      // eligibility BEFORE rank: a refused entry's rank is never read (invariants 1 and 4)
      const selection = selectCandidates(entries, { serviceRequestId: requestId, now });
      for (const refused of selection.refused) {
        ledger.technician(
          refused.technicianId,
          refused.outcome === 'INELIGIBLE' ? 'CANDIDATE_REFUSED' : 'CANDIDATE_UNDETERMINED',
          refused.reasonCodes,
          now,
        );
      }
      // an eligible technician with no feasible arrival window is not admitted
      // ranks are the positions among the admitted (dense from 1): a refused technician takes none
      const admitted = selection.admitted
        .filter((a) => a.rank !== null)
        .map((a, index) => ({ ...a, rank: index + 1 }));
      if (admitted.length === 0) return toManual('NO_ELIGIBLE_CANDIDATE');

      // every evaluation is done: the decision rows and the first domain write follow (S3)
      await ledger.flush();
      const newVersion = await runtime.candidates.addCandidates(
        tx,
        requestId,
        request.version,
        admitted.map((a) => ({
          technicianId: a.technicianId,
          eligibilityResult: 'ELIGIBLE' as const,
          eligibilityEvaluatedAt: a.evaluatedAt,
          rank: a.rank,
        })),
      );
      const saved = await runtime.requests.saveServiceRequest(tx, {
        ...offeringMove.change,
        version: newVersion,
      });
      await runtime.attempts.appendAttempt(tx, {
        serviceRequestId: requestId,
        mode: 'AUTOMATED',
        outcomeCode: 'CANDIDATES_GENERATED',
        attemptedAt: now,
      });
      await handOver(runtime, tx, operation, [offeringMove.transition], actor);
      return {
        outcome: 'changed',
        aggregateId: requestId,
        data: {
          request: toServiceRequestDto(saved),
          routedTo: 'OFFERING',
          reason: null,
          admitted: admitted.length,
        },
      };
    },
  );
}

const CLOSED_OFFER_STATES: readonly string[] = ['DECLINED', 'EXPIRED'];

/** The reasons that say the policy is missing, unreadable or unusable, not that it decided against. */
const POLICY_FAULTS: ReadonlySet<string> = new Set([
  'GEOGRAPHY_UNKNOWN',
  'NO_ACTIVE_POLICY',
  'POLICY_UNAVAILABLE',
  'VALUES_INVALID',
  'ORDERING_RULE_UNKNOWN',
]);

export async function offerJob(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: MatchingInput,
): Promise<CommandResult<OfferJobResult>> {
  const operation = 'OfferJob';
  const actor = userOrMatchingJob(runtime, operation, input.actor);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  return observedStaffRun(
    runtime,
    tx,
    {
      operation,
      actor: input.actor,
      requestId,
      action: 'service_request.offer',
      authority: 'dispatch.match',
    },
    async () => {
      const view = async (
        reason: string | null,
        offer: JobOfferDto | null,
        outcome: 'changed' | 'unchanged',
      ): Promise<CommandResult<OfferJobResult>> => {
        const current = await loadRequest(runtime, tx, requestId);
        return {
          outcome,
          aggregateId: requestId,
          data: {
            request: toServiceRequestDto(current),
            routedTo: current.state === 'MANUAL_DISPATCH' ? 'MANUAL_DISPATCH' : 'OFFERING',
            reason,
            admitted: 0,
            offer,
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
        return await view(null, null, 'unchanged');
      }
      // request first, then the offers and the admissions (FUL-003 binding hand-off b)
      const request = await loadRequest(runtime, tx, requestId);
      if (request.state !== 'OFFERING') throw precondition('REQUEST_NOT_OFFERING');
      const offers = await runtime.offers.listOffersForRequest(tx, requestId);
      const admissions = await runtime.candidates.listCandidates(tx, requestId);
      const ledger = new DecisionLedger(runtime, tx, requestId);
      // the scope the booking was evaluated under, stored with the request (F1); none is never Global
      const scope: unknown = request.geographyScope;

      const readAt = runtime.clock();
      const live = offers.some((o) => isLiveOffer(o, readAt));
      const toManual = async (reason: string): Promise<CommandResult<OfferJobResult>> => {
        // escalating withdraws every open offer, and "one more offer cannot be made" is no reason to
        // take away one a technician can still accept: refused, nothing is written
        if (live) {
          if (POLICY_FAULTS.has(reason)) {
            // the request waits for the offer, so nothing lists it for a person: the fault is told here
            runtime.logger.warn('fulfillment: no further offer, the policy could not be used', {
              operation,
              service_request_id: requestId,
              reason_code: reason,
            });
          }
          throw openOfferExists();
        }
        await ledger.flush();
        const records = await escalateRequest(runtime, tx, request, {
          reasonCode: reason,
          actor,
          at: runtime.clock(),
        });
        await handOver(runtime, tx, operation, records, actor);
        return view(reason, null, 'changed');
      };
      // review m7: a source that could not be read now is a retry for the job, a person for staff
      const unavailable = (reason: string): Promise<CommandResult<OfferJobResult>> =>
        input.retryUnavailable === true
          ? Promise.reject(new AppError(FULFILLMENT_PORT_UNAVAILABLE, { details: { reason } }))
          : toManual(reason);

      const closed = offers.filter((o) => CLOSED_OFFER_STATES.includes(o.state)).length;
      const open = offers.filter(isOpenOffer).length;
      if (request.geographyScope === null) return toManual('GEOGRAPHY_UNKNOWN');
      const matching = await evaluatePolicy(runtime, {
        policyName: MATCHING_POLICY_NAME,
        request,
        scope,
        context: { closedOfferCount: closed, openOfferCount: open },
        actor,
      });
      if (matching.kind === 'NO_ACTIVE_POLICY') return toManual('NO_ACTIVE_POLICY');
      if (matching.kind === 'UNAVAILABLE') return unavailable('POLICY_UNAVAILABLE');
      if (matching.kind !== 'DECIDED') return toManual('POLICY_UNAVAILABLE');
      ledger.policy(matching.decision, runtime.clock());
      if (matching.decision.outcome !== 'allow') {
        const reason = matching.decision.reasonCodes[0] ?? 'VALUES_INVALID';
        // one offer at a time (OD-W4-02 A): an open offer is an obstacle, not a reason to escalate
        if (reason === 'OFFER_ALREADY_OPEN') {
          throw openOfferExists();
        }
        return toManual(reason);
      }
      let expiryMinutes: unknown;
      try {
        expiryMinutes = (await valuesOfDecision(runtime, matching.decision)).offerExpiryMinutes;
      } catch {
        return unavailable('POLICY_UNAVAILABLE');
      }
      if (typeof expiryMinutes !== 'number') return toManual('POLICY_UNAVAILABLE');

      // serial: the best-ranked current admission this request has not offered yet
      const tried = new Set(offers.map((o) => o.technicianId));
      const untried: MatchCandidate[] = admissions
        .filter(
          (a) =>
            a.withdrawnAt === null &&
            a.eligibilityResult === 'ELIGIBLE' &&
            a.rank !== null &&
            !tried.has(a.technicianId),
        )
        .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
      if (untried.length === 0) return toManual('CANDIDATES_EXHAUSTED');

      // the times may have passed since the candidates were admitted (an offer can lapse unanswered):
      // the rule of the admission is asked again, so no visit is offered that cannot be planned
      const windows = await runtime.availability.listWindows(tx, requestId);
      if (windows.length === 0) return toManual('NO_WINDOWS');
      const scheduling = await bookedScheduling(runtime, ledger, request, windows, actor);
      if ('reason' in scheduling) {
        return scheduling.unavailable
          ? unavailable(scheduling.reason)
          : toManual(scheduling.reason);
      }
      const { arrivalMinutes } = scheduling;
      const lastStart = lastArrivalStart(windows, arrivalMinutes);
      if (lastStart === null || runtime.clock().getTime() > lastStart.getTime()) {
        return toManual('NO_WINDOWS');
      }
      const busy = await runtime.appointments.liveWindowsForTechnicians(
        tx,
        untried.map((candidate) => candidate.technicianId),
      );

      for (const candidate of untried) {
        if (runtime.pool === undefined) return await toManual('ELIGIBILITY_UNDETERMINED');
        let assessment: CandidateAssessment | null;
        try {
          assessment = await runtime.pool.assessOne(
            poolRequestOf(request, input.retryUnavailable === true),
            candidate.technicianId,
          );
        } catch {
          return unavailable('ELIGIBILITY_UNDETERMINED');
        }
        const now = runtime.clock();
        if (assessment === null) continue;
        const stale = await freshnessRefusal(
          runtime,
          ledger,
          request,
          scope,
          actor,
          [assessment.finding],
          now,
        );
        if (stale === 'POLICY_UNAVAILABLE') return unavailable(stale);
        if (stale !== null) return toManual(stale);
        if (outcomeOf(assessment.finding, findingContextOf(candidate, now)) !== 'ELIGIBLE') {
          ledger.unpolicied('CANDIDATE_REFUSED', ['NOT_ELIGIBLE'], now);
          continue;
        }
        const arrival = earliestArrival({
          homeowner: windows,
          technician: assessment.availability,
          busy: busy.get(candidate.technicianId) ?? [],
          notBefore: now,
          arrivalMinutes,
        });
        // no time left in which this technician could come: passed over, as at the admission
        if (arrival === null) continue;
        const expiresAt = offerExpiry({ now, expiryMinutes, lastStart });
        // every evaluation is done: the decision rows and the first domain write follow (S3)
        await ledger.flush();
        // creation: the claim FIRST (rules.test-support's makeOffer shape), then the row
        const made = createJobOffer({
          request,
          candidate,
          finding: assessment.finding,
          existingOffers: offers,
          now,
        });
        await runtime.requests.saveServiceRequest(tx, made.requestClaim);
        const created = await runtime.offers.createJobOffer(tx, made.offer);
        // sending: re-read the request (the claim moved its version) and the siblings, then claim again
        const claimed = await loadRequest(runtime, tx, requestId);
        const siblings = await runtime.offers.listOffersForRequest(tx, requestId);
        const sent = sendOffer(created, {
          request: claimed,
          candidate,
          finding: assessment.finding,
          siblingOffers: siblings,
          offeredAt: now,
          expiresAt,
        });
        await runtime.requests.saveServiceRequest(tx, sent.requestClaim);
        const saved = await runtime.offers.saveJobOffer(tx, sent.change);
        await runtime.attempts.appendAttempt(tx, {
          serviceRequestId: requestId,
          mode: 'AUTOMATED',
          outcomeCode: 'OFFERED',
          attemptedAt: now,
        });
        await handOver(runtime, tx, operation, [sent.transition], actor);
        return view(null, toJobOfferDto(saved), 'changed');
      }
      return toManual('NO_ELIGIBLE_CANDIDATE');
    },
  );
}
