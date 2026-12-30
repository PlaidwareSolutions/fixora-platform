import type { AuditEventInput } from '@fixora/platform-audit';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';

import type {
  CompletionEvidenceRepository,
  OperationRepository,
  ScopeChangeRepository,
  WorkOrder,
  WorkOrderRepository,
} from '../../domain/aggregates/model.js';
import type { CustomerConcernRepository } from '../../domain/aggregates/customer-concerns.js';
import type { ExceptionRecordRepository } from '../../domain/aggregates/exception-records.js';
import { toWorkOrderDto, type WorkOrderDto } from '../../domain/aggregates/dto.js';
import {
  SERVICE_IDEMPOTENCY_MISMATCH,
  SERVICE_PORT_UNAVAILABLE,
  SERVICE_REQUEST_INVALID,
} from '../../domain/errors/service-application-errors.js';
import { SERVICE_ACTOR_NOT_PERMITTED } from '../../domain/errors/service-rule-errors.js';
import type { ServiceActor, TransitionRecord } from '../../domain/state-machines/common.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';
import type { EvidenceLimits, EvidenceStore } from '../ports/evidence-store.js';
import type {
  AssignmentContext,
  RequestParties,
  ServiceFulfillmentPort,
} from '../ports/fulfillment.js';
import type {
  ServiceCloseReasonsPort,
  ServiceOutcomeCodesPort,
} from '../ports/governed-configuration.js';
import type { MinimumPriceAlertPort } from '../ports/minimum-price-alert.js';
import type { ServicePolicyPort } from '../ports/policy.js';
import type { ServicePropertyAccessPort } from '../ports/property-access.js';
import type { ServiceTechnicianPort } from '../ports/technician-identity.js';
import type { ServiceTradePort } from '../ports/trades.js';
import type { TransitionSink } from '../ports/transition-sink.js';

/**
 * What every Service Execution command shares (FIX-SVC-002 plan sections 3 and 7; the FIX-FUL-002
 * and FIX-SUP-002 shape). A command never opens or commits a transaction and never authorises a
 * permission (the route's `access` declaration did, ADR-0011 S5); it takes its actor from the
 * authenticated context, never from a body, re-checks who the actor is against the work order,
 * lets every refusal propagate so the caller's unit of work rolls back, hands its transition records
 * to the sink and writes one audit row inside the same transaction.
 */
export const DOMAIN = 'service-execution';

export const SERVICE_COMMANDS_COUNTER = defineCounter({
  name: 'service.commands',
  unit: '1',
  description: 'Service Execution command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/**
 * A registered system actor (ADR-0012 R4): one of this domain's consumers (FIX-SVC-004 D-5). Only
 * the commands a consumer runs accept one, each naming the exact registry key it admits.
 */
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

/** Who a command acts as: the authenticated user, or (for the consumer-run commands) a system actor. */
export type CommandActor = UserActor | SystemActor;

export interface ServiceRuntime {
  readonly workOrders: WorkOrderRepository;
  readonly scopeChanges: ScopeChangeRepository;
  readonly evidence: CompletionEvidenceRepository;
  readonly operations: OperationRepository;
  /** FIX-SVC-007: the needs-person records and the refused completions (plan D-2, D-4). */
  readonly exceptions: ExceptionRecordRepository;
  /** FIX-HO-014 Part 3: the homeowner's statements of a problem (G-HO-014-1 option A). */
  readonly concerns: CustomerConcernRepository;
  readonly fulfillment: ServiceFulfillmentPort | undefined;
  readonly technicians: ServiceTechnicianPort | undefined;
  /** C-10: absent, the trade of a job is unknown to the price check (fail closed). */
  readonly trades: ServiceTradePort | undefined;
  /** Trust & Risk `EvaluatePolicy` (ADR-0010 PE-22); absent, completion is refused as unconfigured. */
  readonly policy: ServicePolicyPort | undefined;
  readonly outcomeCodes: ServiceOutcomeCodesPort;
  /** OD-SVC-003-03: the reasons of the staff close; `null` (no list passed) refuses every close. */
  readonly closeReasons: ServiceCloseReasonsPort;
  /**
   * FIX-HO-014 Part 2 (OD-W7-13): the version label of the sign-off statement this composition
   * serves to the homeowner; `null` (production: the wording is interim, pending counsel review)
   * refuses the homeowner's own sign-off and states `can_sign_off` false.
   */
  readonly signoffStatementVersion: string | null;
  /**
   * G-SVC-006-1: whether a policy version marked as a placeholder may act. `false` in Production and
   * whenever the composition does not say.
   */
  readonly acceptPlaceholderValues: boolean;
  /** G-SVC-006-1: tells staff that a placeholder is in the way of a minimum price. */
  readonly minimumPriceAlert: MinimumPriceAlertPort | undefined;
  /** OD-SVC-003-04 option D: Customer & Identity's homes and companies of a person; absent, refused. */
  readonly propertyAccess: ServicePropertyAccessPort | undefined;
  readonly store: EvidenceStore | undefined;
  readonly evidenceLimits: EvidenceLimits | null;
  readonly transitions: TransitionSink;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
  readonly newId: () => string;
  /** The system-actor registry the consumer actors are resolved in; `SYSTEM_ACTORS` by default. */
  readonly systemActors: SystemActorRegistry;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(SERVICE_REQUEST_INVALID, {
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

/**
 * The one non-participant answer (FIX-SVC-002 D-18; OD-W5-05 placeholder): an unknown or foreign
 * work order, a technician who is not the assignee or not ACTIVE, a homeowner who is not the
 * request's creator, and a rule's actor refusal all answer this, byte for byte.
 */
export const notParticipant = (): AppError => new AppError(SERVICE_ACTOR_NOT_PERMITTED);

export const portUnavailable = (): AppError => new AppError(SERVICE_PORT_UNAVAILABLE);

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: number | undefined): void {
  if (expected === undefined) return;
  if (!Number.isSafeInteger(expected) || expected < 1) throw requestInvalid(['expected_version']);
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

// ports: every failure is unavailable, never a pass (ADR-0011 S6) -------------------------------

export async function assignmentContext(
  runtime: ServiceRuntime,
  assignmentId: string,
): Promise<AssignmentContext | null> {
  if (runtime.fulfillment === undefined) throw portUnavailable();
  try {
    return await runtime.fulfillment.assignment(assignmentId);
  } catch {
    throw portUnavailable();
  }
}

export async function requestParties(
  runtime: ServiceRuntime,
  serviceRequestId: string,
): Promise<RequestParties | null> {
  if (runtime.fulfillment === undefined) throw portUnavailable();
  try {
    return await runtime.fulfillment.request(serviceRequestId);
  } catch {
    throw portUnavailable();
  }
}

/**
 * The caller as the work order's technician (D-13): one of the user's Supply rows must be the work
 * order's technician AND be `ACTIVE`. A suspended, blocked or removed assignee is refused with the
 * non-participant answer until the founder's suspended-but-assigned rule says otherwise (OD-W4-10;
 * GAP-1's rule for the visit). A failed read is the retryable port error, never "not a technician".
 */
export async function technicianActorFor(
  runtime: ServiceRuntime,
  userId: string,
  workOrder: WorkOrder,
): Promise<ServiceActor> {
  if (runtime.technicians === undefined) throw portUnavailable();
  let rows;
  try {
    rows = await runtime.technicians.techniciansOfUser(userId);
  } catch {
    throw portUnavailable();
  }
  const own = rows.find((row) => row.technicianId === workOrder.technicianId);
  if (own?.status !== 'ACTIVE') throw notParticipant();
  return Object.freeze({ kind: 'TECHNICIAN', technicianId: workOrder.technicianId });
}

/** The caller as the request's creator (OD-W5-05): anyone else answers as a non-participant. */
export async function requireRequestCreator(
  runtime: ServiceRuntime,
  userId: string,
  workOrder: WorkOrder,
): Promise<RequestParties> {
  const parties = await requestParties(runtime, workOrder.serviceRequestId);
  if (parties?.requesterUserId !== userId) throw notParticipant();
  return parties;
}

/**
 * FIX-SVC-005 F-1 and F-2 (FIX-SVC-002 hand-offs H-2, H-3; plan D-11; review M1): the second person
 * a rule relies on may not be the work order's own technician. The decision reads the work order's
 * OWN technician row (Supply's affiliation, whatever its status: an INACTIVE, SUSPENDED or REJECTED
 * row is still the same person) and refuses with the non-participant answer when its user is the
 * actor: as the person confirming the path after a rejection, recording the homeowner's sign-off,
 * outcome or closure, and as the homeowner deciding a change to work they will do themselves
 * (OD-SVC-005-01, fail closed). A row Supply does not know cannot be proved independent: refused.
 * The Fulfillment self-dispatch rule is the precedent. A failed read is the retryable port error,
 * never a pass (S6).
 */
export async function requireIndependentOf(
  runtime: ServiceRuntime,
  userId: string,
  workOrder: WorkOrder,
): Promise<void> {
  requireNotTechnician(await technicianRowOf(runtime, workOrder), userId);
}

type TechnicianRow = Awaited<ReturnType<ServiceTechnicianPort['ownerOfTechnician']>>;

/** The user and the contractor of the work order's own technician row; `null` when Supply knows none. */
export async function technicianRowOf(
  runtime: ServiceRuntime,
  workOrder: WorkOrder,
): Promise<TechnicianRow> {
  if (runtime.technicians === undefined) throw portUnavailable();
  try {
    return await runtime.technicians.ownerOfTechnician(workOrder.technicianId);
  } catch {
    throw portUnavailable();
  }
}

/** The one comparison of a person with that row (`requireIndependentOf`, `requireIndependentOfJob`). */
export function requireNotTechnician(
  row: TechnicianRow,
  userId: string,
): asserts row is NonNullable<TechnicianRow> {
  if (row === null || row.userId === userId) throw notParticipant();
}

/**
 * Review M1: the work order's Fulfillment assignment must still be LIVE for anyone to act on the
 * work order as its technician or as the homeowner deciding a change. Once Fulfillment ended it (a
 * cancellation, or the GAP-2 takeover) the work order is frozen for both, with the one
 * non-participant answer: a displaced technician can no longer start, record or upload, and an
 * approval no longer authorises work nobody is assigned to. Read through the Fulfillment port before
 * the first write; an unreadable fact is the retryable port error, never a pass (S6).
 */
export async function requireLiveAssignment(
  runtime: ServiceRuntime,
  workOrder: WorkOrder,
): Promise<AssignmentContext> {
  const context = await assignmentContext(runtime, workOrder.assignmentId);
  if (!isLiveAssignmentOf(context, workOrder)) throw notParticipant();
  return context;
}

/**
 * The test of `requireLiveAssignment`, on a fact already read: the assignment exists, has not ended,
 * and is still this work order's (its technician row and request). G-TECH-009-1: the staff list of
 * awaiting rejection paths tells a frozen `RESUME` by this same test (lesson 7).
 */
export function isLiveAssignmentOf(
  context: AssignmentContext | null | undefined,
  workOrder: WorkOrder,
): context is AssignmentContext {
  return (
    context?.endedAt === null &&
    context.technicianId === workOrder.technicianId &&
    context.serviceRequestId === workOrder.serviceRequestId
  );
}

// idempotency, sink, audit, telemetry ------------------------------------------------------------

/**
 * Records `(aggregate, operationId)` once (FIX-SVC-002 D-6). `false` means this operation id already
 * ran this command: the caller returns the aggregate as it now is and applies nothing. The same id
 * for another command is `SERVICE_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: ServiceRuntime,
  tx: Transaction,
  aggregate: { readonly type: OperationAggregate; readonly id: string },
  operationId: unknown,
  command: string,
): Promise<boolean> {
  const id = readId(operationId, 'operation_id');
  const { recorded } = await runtime.operations.recordOperation(tx, aggregate, id, command);
  if (recorded) return true;
  const earlier = await runtime.operations.commandOf(tx, aggregate, id);
  if (earlier !== command) throw new AppError(SERVICE_IDEMPOTENCY_MISMATCH);
  return false;
}

export const auditActorOf = (actor: CommandActor): { type: 'user' | 'system'; id: string } =>
  actor.type === 'user' ? { type: 'user', id: actor.userId } : { type: 'system', id: actor.id };

/** The registered system actor of a Service Execution consumer, by registry key (D-5). */
export function systemActorOf(runtime: ServiceRuntime, key: string): SystemActor {
  return Object.freeze({ type: 'system' as const, id: systemActorId(key, runtime.systemActors) });
}

/**
 * The actor of a command a route or one named consumer may run: the authenticated user, or exactly
 * the registered system actor `allowedKey` (D-6). Any other value is the caller's error (`TypeError`).
 */
export function userOrConsumerActor(
  runtime: ServiceRuntime,
  value: unknown,
  operation: string,
  allowedKey: string,
): CommandActor {
  if (isRecord(value) && value.type === 'system') {
    const allowed = systemActorId(allowedKey, runtime.systemActors).toLowerCase();
    if (typeof value.id === 'string' && value.id.toLowerCase() === allowed) {
      return Object.freeze({ type: 'system', id: allowed });
    }
    throw new TypeError(`${operation}: the only system actor accepted is ${allowedKey}`);
  }
  return userActor(value, operation);
}

/** Hands the records to the sink in the caller's transaction (guard G-1: every state change). */
export async function handOver(
  runtime: ServiceRuntime,
  tx: Transaction,
  operation: string,
  records: readonly (TransitionRecord | undefined)[],
  actor: CommandActor,
): Promise<void> {
  const present = records.filter((r): r is TransitionRecord => r !== undefined);
  if (present.length > 0) {
    await runtime.transitions.record(tx, present, { operation, actor: auditActorOf(actor) });
  }
}

/**
 * The audit row of a state-changing command (D-19): actor, action, the work order, its state and
 * version before and after, and closed codes. No text, no object key, no other party's id.
 */
export async function auditWorkOrder(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: {
    readonly actor: CommandActor;
    readonly action: string;
    readonly before: Pick<WorkOrder, 'id' | 'state' | 'version'>;
    readonly after: Pick<WorkOrder, 'state' | 'version'>;
    readonly extra?: Readonly<Record<string, string | number | boolean | null>>;
    readonly reason?: string;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: auditActorOf(input.actor),
    action: input.action,
    resource: { type: 'work_order', id: input.before.id },
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    before: { state: input.before.state, version: input.before.version },
    after: { state: input.after.state, version: input.after.version, ...(input.extra ?? {}) },
  });
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: ServiceRuntime,
  operation: string,
  aggregateId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('service command', {
        operation,
        result: 'ok',
        aggregate_type: 'WorkOrder',
        ...(aggregateId === undefined || !isUuid(aggregateId) ? {} : { aggregate_id: aggregateId }),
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
 * What every work-order command answers: the work order as it now is, and the record it wrote when
 * it wrote one (one `WorkOrderCommandResponse` in the contract; a replay carries the work order only).
 */
export interface WorkOrderCommandData {
  readonly work_order: WorkOrderDto;
  readonly [record: string]: unknown;
}

export function result(
  outcome: CommandResult<unknown>['outcome'],
  workOrder: WorkOrder,
  records: Readonly<Record<string, unknown>> = {},
): CommandResult<WorkOrderCommandData> {
  return Object.freeze({
    outcome,
    aggregateId: workOrder.id,
    data: Object.freeze({ work_order: toWorkOrderDto(workOrder), ...records }),
  });
}

/** A replayed operation id: the work order as it now is, nothing applied. */
export const unchanged = (workOrder: WorkOrder): CommandResult<WorkOrderCommandData> =>
  result('unchanged', workOrder);
