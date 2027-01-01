import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import { isNoActiveVersion } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import type {
  AppointmentRepository,
  AssignmentRepository,
  DispatchAttemptRepository,
  FulfillmentDecisionRepository,
  JobOfferRepository,
  MatchCandidateRepository,
  AppointmentRescheduleRepository,
  OperationRepository,
  RequestAvailabilityRepository,
  ServiceRequest,
  ServiceRequestChange,
  ServiceRequestRepository,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  type AssigneeStanding,
  assigneeMayAct,
} from '../../domain/state-machines/visit-allowance.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { FULFILLMENT_ACTOR_NOT_PERMITTED } from '../../domain/errors/fulfillment-rule-errors.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';
import {
  FULFILLMENT_IDEMPOTENCY_MISMATCH,
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
  FULFILLMENT_REQUEST_INVALID,
} from '../../domain/errors/fulfillment-application-errors.js';
import type { JobRepository } from '../../infrastructure/repositories/job-repository.js';
import type { CandidatePoolPort } from '../ports/candidate-pool.js';
import type {
  FulfillmentPolicyPort,
  PolicyDecision,
  PolicyPreview,
  PolicyValues,
} from '../ports/policy.js';
import type { AreaTechniciansPort } from '../ports/area-technicians.js';
import type { JobPartiesPort } from '../ports/job-parties.js';
import type { RegionTimeZonePort } from '../ports/region-time-zone.js';
import type { TechnicianIdentityPort } from '../ports/technician-identity.js';
import type { TransitionSink } from '../ports/transition-sink.js';

/**
 * What every Fulfillment command shares (FIX-FUL-002 plan sections 3 and 5; the FIX-DIAG-002 and
 * FIX-SUP-002 pattern). A command never opens or commits a transaction, never authorises (the
 * route's `access` declaration did, ADR-0011 S5), takes its actor from the authenticated context
 * and never from a body, lets every refusal propagate so the caller's unit of work rolls back, and
 * ends by handing its transition records to the sink inside the same transaction. The one thing a
 * command does NOT roll back is a fail-closed routing to manual dispatch, which is a committed
 * outcome (specification section 17).
 */
export const DOMAIN = 'marketplace-fulfillment';
/** The registered system actor of the matching job (ADR-0012 R4; the job itself is FIX-FUL-004's). */
export const MATCHING_JOB_KEY = 'fulfillment.matching-job';
/** The registered system actor of the offer-expiry job (registry v16; the job itself is FIX-FUL-004's). */
export const OFFER_EXPIRY_JOB_KEY = 'fulfillment.offer-expiry-job';

export const FULFILLMENT_COMMANDS_COUNTER = defineCounter({
  name: 'fulfillment.commands',
  unit: '1',
  description: 'Fulfillment command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}
export type Actor = UserActor | SystemActor;

export interface FulfillmentRuntime {
  readonly requests: ServiceRequestRepository;
  readonly candidates: MatchCandidateRepository;
  readonly offers: JobOfferRepository;
  readonly assignments: AssignmentRepository;
  readonly appointments: AppointmentRepository;
  readonly attempts: DispatchAttemptRepository;
  readonly decisions: FulfillmentDecisionRepository;
  readonly operations: OperationRepository;
  readonly availability: RequestAvailabilityRepository;
  readonly reschedules: AppointmentRescheduleRepository;
  /** Time-driven reads of the jobs and the consumers, and the exception list (FIX-FUL-004). */
  readonly jobs: JobRepository;
  readonly technicians: TechnicianIdentityPort | undefined;
  readonly policy: FulfillmentPolicyPort | undefined;
  readonly pool: CandidatePoolPort | undefined;
  /** FIX-FUL-006: the zone of a service region (the booking blocks' wall clock); absent: no zone, no booking. */
  readonly regionTimeZones?: RegionTimeZonePort | undefined;
  /** G-FUL-002-1: who has a tie to a job; absent: nobody is shown to be independent. */
  readonly jobParties?: JobPartiesPort | undefined;
  /** Who works in the trade and area of a request, for the staff list; absent: the list is unavailable. */
  readonly areaTechnicians?: AreaTechniciansPort | undefined;
  /** Q7a: whether a policy version marked as a placeholder counts; `false` in Production. */
  readonly acceptPlaceholderValues: boolean;
  readonly transitions: TransitionSink;
  /** Where a refusal that rolls back leaves its one record (`own-household-flag.ts`): never the request pool. */
  readonly refusals: Pick<Database, 'transaction'> | undefined;
  readonly systemActors: SystemActorRegistry | undefined;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
  readonly newId: () => string;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(FULFILLMENT_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

export function readId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

export function userActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/** The people behind a staff command: the actor, and whoever proposed and approved it (G-FUL-002-2). */
export function deciders(actor: UserActor, others: readonly string[] = []): readonly string[] {
  return [actor.userId, ...others.map((id) => readId(id, 'alsoDecidedBy'))];
}

/** A registered system actor, by registry key: the only system actor a system-driven command accepts. */
function systemActorOf(
  runtime: FulfillmentRuntime,
  key: string,
  operation: string,
  value: unknown,
): SystemActor {
  const registry = runtime.systemActors ?? SYSTEM_ACTORS;
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    systemActorId(key, registry).toLowerCase() !== id.toLowerCase()
  ) {
    throw new TypeError(
      `${operation}: actor must be the registered ${key} system actor (FIX-FUL-002)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

/** The matching job, by registry. */
export const matchingJob = (
  runtime: FulfillmentRuntime,
  operation: string,
  value: unknown,
): SystemActor => systemActorOf(runtime, MATCHING_JOB_KEY, operation, value);

/** The offer-expiry job, by registry: the only system actor `ExpireJobOffer` accepts. */
export const offerExpiryJob = (
  runtime: FulfillmentRuntime,
  operation: string,
  value: unknown,
): SystemActor => systemActorOf(runtime, OFFER_EXPIRY_JOB_KEY, operation, value);

/** The three consumers that may withdraw candidacy (FIX-FUL-004 D-7, review item 5), by registry key. */
export const WITHDRAW_CAPABLE_CONSUMER_KEYS: readonly string[] = Object.freeze([
  'fulfillment.technician-suspended',
  'fulfillment.eligibility-block-created',
  'fulfillment.technician-availability-changed',
]);

/**
 * One of the three removal consumers, by registry: a `system` actor of kind `consumer` whose key is in
 * `WITHDRAW_CAPABLE_CONSUMER_KEYS`. No other Fulfillment consumer (the diagnostic-result consumer
 * withdraws nothing) and no other system actor passes.
 */
export function withdrawConsumer(
  runtime: FulfillmentRuntime,
  operation: string,
  value: unknown,
): SystemActor {
  const registry = runtime.systemActors ?? SYSTEM_ACTORS;
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  const entry =
    typeof id === 'string'
      ? registry.entries.find((e) => e.actor_id.toLowerCase() === id.toLowerCase())
      : undefined;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    entry?.kind !== 'consumer' ||
    !WITHDRAW_CAPABLE_CONSUMER_KEYS.includes(entry.key)
  ) {
    throw new TypeError(
      `${operation}: actor must be a removal consumer of Fulfillment (FIX-FUL-004)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

/** A user, the matching job or one of the three removal consumers: who may withdraw an admission. */
export function userOrMatchingJobOrConsumer(
  runtime: FulfillmentRuntime,
  operation: string,
  value: unknown,
): Actor {
  if (!isRecord(value) || value.type !== 'system') return userActor(value, operation);
  const key = [...(runtime.systemActors ?? SYSTEM_ACTORS).entries].find(
    (e) => typeof value.id === 'string' && e.actor_id.toLowerCase() === value.id.toLowerCase(),
  )?.key;
  return key === MATCHING_JOB_KEY
    ? matchingJob(runtime, operation, value)
    : withdrawConsumer(runtime, operation, value);
}

/** A user, or the matching job: the shape of the commands the jobs and the audited script share. */
export function userOrMatchingJob(
  runtime: FulfillmentRuntime,
  operation: string,
  value: unknown,
): Actor {
  return isRecord(value) && value.type === 'system'
    ? matchingJob(runtime, operation, value)
    : userActor(value, operation);
}

export const actorNotPermitted = (): AppError => new AppError(FULFILLMENT_ACTOR_NOT_PERMITTED);

/**
 * Every working technician row of the authenticated user, through the identity port (guard G-10:
 * never a body field). An unreadable source is the retryable port error, never a pass (ADR-0011 S6).
 */
export async function technicianIdsOf(
  runtime: FulfillmentRuntime,
  userId: string,
): Promise<readonly string[]> {
  if (runtime.technicians === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  try {
    return (await runtime.technicians.techniciansOfUser(userId)).filter(isUuid);
  } catch {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

/**
 * Per-resource identity: the technician on the resource must be one of the caller's own rows. Another
 * technician, an unknown resource and a user who is no technician answer alike (no existence oracle).
 */
export async function requireOwnTechnician(
  runtime: FulfillmentRuntime,
  userId: string,
  resourceTechnicianId: string | undefined,
): Promise<string> {
  const own = await technicianIdsOf(runtime, userId);
  if (resourceTechnicianId === undefined || !own.includes(resourceTechnicianId)) {
    throw actorNotPermitted();
  }
  return resourceTechnicianId;
}

/**
 * FIX-FUL-008 (founder round 17, GAP-1): the standing of one of the caller's own technician rows, read
 * through the brief's proof (Supply status exactly `ACTIVE`). An unreadable source is the retryable
 * port error, never `ACTIVE` (fail closed).
 */
export async function standingOf(
  runtime: FulfillmentRuntime,
  userId: string,
  technicianId: string,
): Promise<AssigneeStanding> {
  return (await activeTechnicianIdsOf(runtime, userId)).has(technicianId) ? 'ACTIVE' : 'NOT_ACTIVE';
}

/** The caller's technician rows in good standing (GAP-1); one port read, fail closed. */
export async function activeTechnicianIdsOf(
  runtime: FulfillmentRuntime,
  userId: string,
): Promise<ReadonlySet<string>> {
  if (runtime.technicians === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  try {
    return new Set((await runtime.technicians.activeTechniciansOfUser(userId)).filter(isUuid));
  } catch {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

/**
 * GAP-1: the technician progress commands (schedule, reschedule, cancel, en route, arrived) act only
 * for an assignee in good standing. A non-`ACTIVE` assignee meets the same refusal as a stranger (the
 * brief's proof, byte for byte), through the predicate the visit words also ask (`assigneeMayAct`).
 */
export async function requireAssigneeInStanding(
  runtime: FulfillmentRuntime,
  userId: string,
  technicianId: string,
): Promise<void> {
  if (!assigneeMayAct(await standingOf(runtime, userId, technicianId))) throw actorNotPermitted();
}

/** The user a technician row belongs to; a failed read is the retryable port error, never "no user". */
export async function userIdOfTechnician(
  runtime: FulfillmentRuntime,
  technicianId: string,
): Promise<string | null> {
  if (runtime.technicians === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  try {
    return await runtime.technicians.userOfTechnician(technicianId);
  } catch {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

/**
 * The claim of a request: unchanged in state, saved FIRST under the version the caller read (plan
 * section 5.2). Whichever of two writers commits first moves the version; the other gets
 * `VERSION_CONFLICT`.
 */
export const claimOf = (request: ServiceRequest): ServiceRequestChange =>
  Object.freeze({ id: request.id, state: request.state, version: request.version });

export const auditActor = (actor: Actor): { type: 'user' | 'system'; id: string } =>
  actor.type === 'user' ? { type: 'user', id: actor.userId } : { type: 'system', id: actor.id };

/**
 * The audit row of a dispatch step (FIX-FUL-005 F-2; OD-W4-01: the audited script runs
 * `StartMatching`, `GenerateMatchCandidates` and `OfferJob` under a named staff actor; FIX-FUL-009
 * D-11: the matching job's runs of the same commands are audited too). Written in the command's own
 * transaction, only when the call changed something: actor (`user`, or `system` for the matching job),
 * action, resource, the reason code (the result's routing reason, else `STAFF_DISPATCH_STEP` or
 * `AUTOMATIC_DISPATCH_STEP`), the request's state and version before, and its state, version and the
 * authority after (the permission the route authorised, or `fulfillment.matching-job`).
 * `EscalateManualDispatch` writes its own row in the same shape. Ids and closed codes only: no address,
 * contact or coordinates.
 */
export async function auditedStaffRun<
  T extends {
    readonly request: { readonly state: string; readonly version: number };
    readonly reason?: string | null;
  },
>(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  spec: {
    readonly actor: unknown;
    readonly requestId: unknown;
    readonly action: string;
    readonly authority: string;
  },
  work: () => Promise<CommandResult<T>>,
): Promise<CommandResult<T>> {
  const { actor, requestId } = spec;
  // FIX-FUL-009 review m4: an automatic step (the matching job) is audited too, under its system actor
  // and a reason of its own, so a person's step and the worker's are told apart in the audit trail
  const auditActor =
    isRecord(actor) && actor.type === 'user' && isUuid(actor.userId)
      ? { type: 'user' as const, id: actor.userId }
      : isRecord(actor) &&
          actor.type === 'system' &&
          typeof actor.id === 'string' &&
          isUuid(actor.id)
        ? { type: 'system' as const, id: actor.id }
        : undefined;
  if (auditActor === undefined || !isUuid(requestId)) {
    return work(); // an invalid call is refused by the command itself, before anything is written
  }
  const before = await runtime.requests.loadServiceRequest(tx, requestId);
  const result = await work();
  if (result.outcome === 'changed' && before !== undefined) {
    const automatic = auditActor.type === 'system';
    await runtime.audit(tx, {
      actor: auditActor,
      action: spec.action,
      resource: { type: 'service_request', id: requestId },
      reason: result.data.reason ?? (automatic ? 'AUTOMATIC_DISPATCH_STEP' : 'STAFF_DISPATCH_STEP'),
      before: { state: before.state, version: before.version },
      after: {
        state: result.data.request.state,
        version: result.data.request.version,
        // a person acts under the permission of the route; the job under its registered actor
        authority: automatic ? MATCHING_JOB_KEY : spec.authority,
      },
    });
  }
  return result;
}

/** `observed` for a staff-runnable dispatch step: the audit row of `auditedStaffRun` is written inside the observed work. */
export async function observedStaffRun<
  T extends {
    readonly request: { readonly state: string; readonly version: number };
    readonly reason?: string | null;
  },
>(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  spec: {
    readonly operation: string;
    readonly actor: unknown;
    readonly requestId: string;
    readonly action: string;
    readonly authority: string;
  },
  work: () => Promise<CommandResult<T>>,
): Promise<CommandResult<T>> {
  return observed(runtime, spec.operation, spec.requestId, () =>
    auditedStaffRun(runtime, tx, spec, work),
  );
}

/** Counts and logs the outcome of a command, whatever it was; telemetry never fails the work. */
export async function observed<T>(
  runtime: FulfillmentRuntime,
  operation: string,
  aggregateId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('fulfillment command', {
        operation,
        result: 'ok',
        ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
      });
    } catch {
      // never fails the work it observes
    }
    return result;
  } catch (error) {
    try {
      runtime.counter.add(1, {
        operation,
        result: 'refused',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work it observes
    }
    throw error;
  }
}

/**
 * Records `(aggregate, operationId)` once. `false` means this operation id already ran for this
 * command: the caller returns the aggregate as it now is and applies nothing. The same id for another
 * command is `FULFILLMENT_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  aggregate: { readonly type: OperationAggregate; readonly id: string },
  operationId: string,
  command: string,
): Promise<boolean> {
  const { recorded } = await runtime.operations.recordOperation(
    tx,
    aggregate,
    operationId,
    command,
  );
  if (recorded) return true;
  const earlier = await runtime.operations.commandOf(tx, aggregate, operationId);
  if (earlier !== command) throw new AppError(FULFILLMENT_IDEMPOTENCY_MISMATCH);
  return false;
}

/**
 * Hands the transition records of a command to the sink in the caller's transaction, naming who acted
 * (ADR-0012 R2 to R5): the actor of the command, never a body field. Guard G-1 holds that every
 * state-changing command calls it, and that every call passes the actor.
 */
export async function handOver(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  operation: string,
  records: readonly (TransitionRecord | undefined)[],
  actor: Actor,
): Promise<void> {
  const present = records.filter((r): r is TransitionRecord => r !== undefined);
  if (present.length > 0) {
    await runtime.transitions.record(tx, present, { operation, actor: auditActor(actor) });
  }
}

// policy ----------------------------------------------------------------------------------------

export type PolicyAnswer =
  | { readonly kind: 'DECIDED'; readonly decision: PolicyDecision }
  | { readonly kind: 'NO_ACTIVE_POLICY' }
  /** The context did not match the policy's schema: the caller's input was malformed, not a source failure. */
  | { readonly kind: 'CONTEXT_INVALID' }
  | { readonly kind: 'UNAVAILABLE' };

/**
 * Evaluates one policy through the port. No port, no active version or any failure is a closed
 * answer, never an allow (ADR-0011 S6; ADR-0010 PE-11: the caller acts on the most restrictive).
 */
export async function evaluatePolicy(
  runtime: FulfillmentRuntime,
  input: {
    readonly policyName: string;
    readonly request: Pick<ServiceRequest, 'id'>;
    readonly scope: unknown;
    readonly context: unknown;
    readonly actor: Actor;
  },
): Promise<PolicyAnswer> {
  if (runtime.policy === undefined) return { kind: 'UNAVAILABLE' };
  try {
    const decision = await runtime.policy.evaluate({
      policyName: input.policyName,
      subject: { type: 'service_request', id: input.request.id },
      scope: input.scope,
      context: input.context,
      operationId: runtime.newId(),
      actor: auditActor(input.actor),
    });
    return { kind: 'DECIDED', decision };
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      return { kind: 'NO_ACTIVE_POLICY' };
    }
    if (isAppError(error) && error.code === 'POLICY_CONTEXT_INVALID') {
      return { kind: 'CONTEXT_INVALID' };
    }
    return { kind: 'UNAVAILABLE' };
  }
}

export type PolicyPreviewAnswer =
  | { readonly kind: 'DECIDED'; readonly decision: PolicyPreview }
  | { readonly kind: 'NO_ACTIVE_POLICY' }
  | { readonly kind: 'CONTEXT_INVALID' }
  | { readonly kind: 'UNAVAILABLE' };

/**
 * `evaluatePolicy` for a read that gates nothing (FIX-FUL-007 D-2; ADR-0010 PE-22): the same request
 * and the same closed answers, through the port's `preview`, so no decision row and no audit row is
 * written. No port, no `preview`, no active version or any failure is a closed answer, never an allow.
 */
export async function previewPolicy(
  runtime: FulfillmentRuntime,
  input: {
    readonly policyName: string;
    readonly request: Pick<ServiceRequest, 'id'>;
    readonly scope: unknown;
    readonly context: unknown;
  },
): Promise<PolicyPreviewAnswer> {
  const port = runtime.policy;
  if (port?.preview === undefined) return { kind: 'UNAVAILABLE' };
  try {
    const decision = await port.preview({
      policyName: input.policyName,
      subject: { type: 'service_request', id: input.request.id },
      scope: input.scope,
      context: input.context,
    });
    return { kind: 'DECIDED', decision };
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      return { kind: 'NO_ACTIVE_POLICY' };
    }
    if (isAppError(error) && error.code === 'POLICY_CONTEXT_INVALID') {
      return { kind: 'CONTEXT_INVALID' };
    }
    return { kind: 'UNAVAILABLE' };
  }
}

/** The values of a decided version; any failure is unavailable (never a default). */
export async function valuesOfDecision(
  runtime: FulfillmentRuntime,
  decision: PolicyDecision,
): Promise<PolicyValues> {
  if (runtime.policy === undefined) throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  try {
    return await runtime.policy.valuesOf(decision);
  } catch {
    throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  }
}

export const versionNumberOf = (label: string): number => {
  const parsed = /^v([1-9][0-9]*)$/.exec(label);
  if (parsed?.[1] === undefined) throw new TypeError('a policy version label is v<n>');
  return Number(parsed[1]);
};

/** `ALLOW`, `DENY` or `REVIEW`: the recorded decision code of a policy outcome. */
export const decisionCodeOf = (outcome: PolicyDecision['outcome']): string => outcome.toUpperCase();

export async function recordPolicyDecision(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
  decision: PolicyDecision,
  at: Date,
): Promise<void> {
  await runtime.decisions.appendDecision(tx, {
    serviceRequestId: requestId,
    policyName: decision.policyName,
    policyVersion: versionNumberOf(decision.policyVersion),
    decisionCode: decisionCodeOf(decision.outcome),
    reasonCodes: decision.reasonCodes,
    evaluatedAt: at,
  });
}

/** A decision with no active policy names none (OD-W4-02: fail closed). */
export async function recordUnpolicied(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
  decisionCode: string,
  reasonCodes: readonly string[],
  at: Date,
): Promise<void> {
  await runtime.decisions.appendDecision(tx, {
    serviceRequestId: requestId,
    decisionCode,
    reasonCodes,
    evaluatedAt: at,
  });
}
