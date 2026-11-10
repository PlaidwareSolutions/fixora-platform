/**
 * @fixora/domain-marketplace-fulfillment/application - the composition-root entry (`./application`).
 *
 * FIX-FUL-002 Part A. The commands run in the caller's request transaction (FIX-API-003 D2), so they
 * cannot sit behind the cross-domain facade of `contracts/public.ts`: this entry is imported only by
 * the composition root and the routes of `apps/api` (`ARCH_ROUTE_SINGLE_APPLICATION`). It exports
 * the application bound to its ports, the policy definitions Trust & Risk is handed (ADR-0010
 * PE-17), the error catalogue and the permission declarations. No repository, row or SQL is exported.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { type Logger, type Telemetry, NOOP_TELEMETRY } from '@fixora/platform-observability';
import { randomUUID } from 'node:crypto';

import type { CandidatePoolPort } from '../application/ports/candidate-pool.js';
import type { FulfillmentPolicyPort } from '../application/ports/policy.js';
import {
  type TransitionSink,
  createPendingTransitionSink,
} from '../application/ports/transition-sink.js';
import {
  type MatchingInput,
  generateMatchCandidates,
  offerJob,
} from '../application/commands/matching-commands.js';
import {
  type CancelServiceRequestInput,
  type CreateServiceRequestInput,
  type EscalateManualDispatchInput,
  type StartMatchingInput,
  cancelServiceRequest,
  createServiceRequest,
  escalateManualDispatch,
  startMatching,
} from '../application/commands/request-commands.js';
import {
  FULFILLMENT_COMMANDS_COUNTER,
  type FulfillmentRuntime,
} from '../application/commands/runtime.js';
import {
  getMatchCandidates,
  getServiceRequest,
  listMyServiceRequests,
  listOpenDispatchExceptions,
} from '../application/queries/queries.js';
import { appointmentRepository } from '../infrastructure/repositories/appointment-repository.js';
import { assignmentRepository } from '../infrastructure/repositories/assignment-repository.js';
import { dispatchAttemptRepository } from '../infrastructure/repositories/dispatch-attempt-repository.js';
import { fulfillmentDecisionRepository } from '../infrastructure/repositories/fulfillment-decision-repository.js';
import { jobOfferRepository } from '../infrastructure/repositories/job-offer-repository.js';
import { matchCandidateRepository } from '../infrastructure/repositories/match-candidate-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { requestAvailabilityRepository } from '../infrastructure/repositories/request-availability-repository.js';
import { serviceRequestRepository } from '../infrastructure/repositories/service-request-repository.js';

export {
  contextSchema as eligibilityFreshnessContextSchema,
  eligibilityFreshnessPolicy,
} from '../policies/eligibility-freshness.js';
export { contextSchema as matchingContextSchema, matchingPolicy } from '../policies/matching.js';
export {
  contextSchema as schedulingContextSchema,
  schedulingPolicy,
} from '../policies/scheduling.js';
export { ELIGIBILITY_FRESHNESS_POLICY_NAME } from '../policies/eligibility-freshness.js';
export { MATCHING_POLICY_NAME } from '../policies/matching.js';
export { SCHEDULING_POLICY_NAME } from '../policies/scheduling.js';
export { FULFILLMENT_APPLICATION_ERRORS } from '../domain/errors/fulfillment-application-errors.js';
export * from '../domain/errors/fulfillment-application-errors.js';
export { FULFILLMENT_ERRORS } from '../domain/errors/fulfillment-errors.js';
export { FULFILLMENT_RULE_ERRORS } from '../domain/errors/fulfillment-rule-errors.js';
export * from '../application/commands/permissions.js';
export { CANCEL_REASONS_PROVISIONAL } from '../application/commands/request-commands.js';
export type { CommandResult, UserActor } from '../application/commands/runtime.js';
export type {
  CandidateAssessment,
  CandidatePoolPort,
  PoolRequest,
} from '../application/ports/candidate-pool.js';
export { UNAVAILABLE_CANDIDATE_POOL } from '../application/ports/candidate-pool.js';
export type {
  FulfillmentPolicyPort,
  PolicyDecision,
  PolicyRequest,
  PolicyValues,
} from '../application/ports/policy.js';
export {
  type TransitionSink,
  createPendingTransitionSink,
} from '../application/ports/transition-sink.js';
export type { DispatchExceptionDto, MatchCandidateDto } from '../application/queries/queries.js';

export interface FulfillmentApplicationDeps {
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Absent: every policy-gated command fails closed (no policy, nothing offered). */
  readonly policy?: FulfillmentPolicyPort;
  /** Absent: matching fails closed into manual dispatch. */
  readonly pool?: CandidatePoolPort;
  /** The pending sink by default (plan section 9); FIX-FUL-004 composes the outbox writer. */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
  /** Test-only registry replacing the registered system actors. */
  readonly systemActors?: SystemActorRegistry;
}

export interface FulfillmentApplication {
  readonly commands: {
    readonly createServiceRequest: (
      tx: Transaction,
      input: CreateServiceRequestInput,
    ) => ReturnType<typeof createServiceRequest>;
    readonly startMatching: (
      tx: Transaction,
      input: StartMatchingInput,
    ) => ReturnType<typeof startMatching>;
    readonly generateMatchCandidates: (
      tx: Transaction,
      input: MatchingInput,
    ) => ReturnType<typeof generateMatchCandidates>;
    readonly offerJob: (tx: Transaction, input: MatchingInput) => ReturnType<typeof offerJob>;
    readonly escalateManualDispatch: (
      tx: Transaction,
      input: EscalateManualDispatchInput,
    ) => ReturnType<typeof escalateManualDispatch>;
    readonly cancelServiceRequest: (
      tx: Transaction,
      input: CancelServiceRequestInput,
    ) => ReturnType<typeof cancelServiceRequest>;
  };
  readonly queries: {
    readonly getServiceRequest: (
      tx: Transaction,
      id: string,
    ) => ReturnType<typeof getServiceRequest>;
    readonly getMatchCandidates: (
      tx: Transaction,
      requestId: string,
    ) => ReturnType<typeof getMatchCandidates>;
    readonly listMyServiceRequests: (
      tx: Transaction,
      userId: string,
    ) => ReturnType<typeof listMyServiceRequests>;
    readonly listOpenDispatchExceptions: (
      tx: Transaction,
    ) => ReturnType<typeof listOpenDispatchExceptions>;
  };
  /** The transition sink in use, so a composition test can pin it (guard G-2). */
  readonly transitionSink: TransitionSink;
}

export function composeFulfillmentApplication(
  deps: FulfillmentApplicationDeps,
): FulfillmentApplication {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const sink = deps.transitions ?? createPendingTransitionSink();
  const runtime: FulfillmentRuntime = Object.freeze({
    requests: serviceRequestRepository,
    candidates: matchCandidateRepository,
    offers: jobOfferRepository,
    assignments: assignmentRepository,
    appointments: appointmentRepository,
    attempts: dispatchAttemptRepository,
    decisions: fulfillmentDecisionRepository,
    operations: operationRepository,
    availability: requestAvailabilityRepository,
    policy: deps.policy,
    pool: deps.pool,
    transitions: sink,
    systemActors: deps.systemActors,
    logger: deps.logger.child({ domain: 'marketplace-fulfillment' }),
    counter: telemetry.counter(FULFILLMENT_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
  });
  const commands: FulfillmentApplication['commands'] = Object.freeze({
    createServiceRequest: (tx, input) => createServiceRequest(runtime, tx, input),
    startMatching: (tx, input) => startMatching(runtime, tx, input),
    generateMatchCandidates: (tx, input) => generateMatchCandidates(runtime, tx, input),
    offerJob: (tx, input) => offerJob(runtime, tx, input),
    escalateManualDispatch: (tx, input) => escalateManualDispatch(runtime, tx, input),
    cancelServiceRequest: (tx, input) => cancelServiceRequest(runtime, tx, input),
  });
  const queries: FulfillmentApplication['queries'] = Object.freeze({
    getServiceRequest: (tx, id) => getServiceRequest(runtime, tx, id),
    getMatchCandidates: (tx, requestId) => getMatchCandidates(runtime, tx, requestId),
    listMyServiceRequests: (tx, userId) => listMyServiceRequests(runtime, tx, userId),
    listOpenDispatchExceptions: (tx) => listOpenDispatchExceptions(runtime, tx),
  });
  return Object.freeze({ commands, queries, transitionSink: sink });
}
