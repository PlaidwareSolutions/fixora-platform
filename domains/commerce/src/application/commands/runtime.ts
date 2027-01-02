import { type Money, isMoney } from '@fixora/money';
import type { AuditEventInput } from '@fixora/platform-audit';
import { VERSION_CONFLICT, type Database, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';

import type {
  CustomerPaymentProfileRepository,
  IntentRepository,
  ItemSettlementRepository,
  KeptHoldRepository,
  OperationRepository,
  PayeeReferenceRepository,
  PayeeStatusRepository,
  Payment,
  PaymentRepository,
  ProviderEventRepository,
  UnreadableEventRepository,
  ReconciliationRepository,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_APPROVED_PRICE_UNAVAILABLE,
  COMMERCE_IDEMPOTENCY_MISMATCH,
  COMMERCE_PORT_UNAVAILABLE,
  COMMERCE_PROVIDER_NOT_CONFIGURED,
  COMMERCE_REQUEST_INVALID,
} from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_ACTOR_NOT_PERMITTED } from '../../domain/errors/commerce-rule-errors.js';
import type { ApprovedPrice, TransitionRecord } from '../../domain/state-machines/common.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type AssignmentStanding,
  WORK_ORDER_STATES_WORK_COMPLETED,
  isPayable,
} from './assignment-standing.js';
import type {
  ApprovedScopePort,
  ApprovedScopeView,
  CommerceEventActor,
  CommerceFact,
  CommercePolicyPort,
  OrganizationMembershipPort,
  PaymentParties,
  PaymentPartiesPort,
  StaffStandingPort,
  TransitionSink,
  WorkOrderClaimsPort,
  WorkRecordsPort,
} from '../ports/ports.js';

/**
 * What every Commerce command shares (FIX-COM-002 plan sections 3 and 4; the FIX-SVC-002 and
 * FIX-FUL-002 shape). A command never opens or commits the request transaction and never authorises
 * a permission (the route's `access` declaration did, ADR-0011 S5); it takes its actor from the
 * authenticated context, never from a body, re-checks who the actor is against the payment, reads
 * every other domain's fact through a port before its first write, lets every refusal propagate so
 * the caller's unit of work rolls back, and writes one audit row inside the same transaction. A
 * provider is never called here: a command that needs one records its intent and names it as the
 * follow-up the route runs after the commit (plan D-2).
 */
export const DOMAIN = 'commerce';

export const COMMERCE_COMMANDS_COUNTER = defineCounter({
  name: 'commerce.commands',
  unit: '1',
  description: 'Commerce command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

export interface CommerceRuntime {
  readonly payments: PaymentRepository;
  readonly operations: OperationRepository;
  readonly intents: IntentRepository;
  readonly reconciliation: ReconciliationRepository;
  /** FIX-COM-004 Part 2: the provider events and the facts Commerce kept with them. */
  readonly providerEvents: ProviderEventRepository;
  readonly profiles: CustomerPaymentProfileRepository;
  /** FIX-COM-006 P2-D3: the payee's recorded account at the provider, for a bound status read. */
  readonly payeeReferences: PayeeReferenceRepository;
  /** G-COM-002-7: what the provider last answered about a company's account. */
  readonly payeeStatuses: PayeeStatusRepository;
  /** G-COM-006-3: the provider's events nobody could read, and the item that lists them. */
  readonly unreadableEvents: UnreadableEventRepository;
  /** FIX-COM-005 box 4: what staff decided about a kept hold, and a false report of a charge. */
  readonly keptHolds: KeptHoldRepository;
  /** FIX-COM-005 box 4: how two people end an alert about money that nothing in Fixora settles. */
  readonly settlements: ItemSettlementRepository;
  /** The request pool, on which the advance and the queries open their own transactions. */
  readonly database: Database | undefined;
  /** Absent in every deployable until a provider is chosen (OD-W6-17): provider commands refuse. */
  readonly providers: RegisteredPaymentProviders | undefined;
  readonly approvedScope: ApprovedScopePort | undefined;
  readonly parties: PaymentPartiesPort | undefined;
  readonly memberships: OrganizationMembershipPort | undefined;
  /** Without it nobody confirms what a colleague stated about an alert. */
  readonly staffStanding: StaffStandingPort | undefined;
  readonly policy: CommercePolicyPort | undefined;
  /** Whether a problem report about the job is open; without it no kept hold is charged. */
  readonly workOrderClaims: WorkOrderClaimsPort | undefined;
  /** The records of a job that the charge of a kept hold can rest on; without it none is charged. */
  readonly workRecords: WorkRecordsPort | undefined;
  readonly transitions: TransitionSink;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (
    tx: Transaction,
    input: AuditEventInput,
  ) => Promise<{ readonly auditId: string }>;
  /** The reason that an audit record holds; `null` when there is none (FIX-COM-005 box 4). */
  readonly auditedReason: (tx: Transaction, auditId: string) => Promise<string | null>;
  readonly clock: () => Date;
  readonly newId: () => string;
}

/** The provider call the route runs once the command's transaction committed (plan D-2). */
export interface FollowUp {
  readonly operationId: string;
  /** `ReconcilePayment` `READ`: an open call may be settled from a bound read (plan D-6). */
  readonly read: boolean;
  /**
   * `ReconcilePayment` `SEND_AGAIN`: a request that the provider did not take, or that did not reach it, may be
   * sent. A `READ` sends nothing (FIX-COM-005 box 2; G-COM-002-16, G-COM-002-29).
   */
  readonly sendAgain?: true;
  /**
   * `AuthorizePayment` only: the provider's method reference the call sends, carried in memory to
   * the call and never stored (no payment method is kept, FIX-COM-001 D-15; OD-W6-18 option A).
   */
  readonly paymentMethodReference?: string;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
  readonly followUp?: FollowUp;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(COMMERCE_REQUEST_INVALID, {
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

/** The person as FIX-COM-003's rules take one (a relationship discriminator, D-14). */
export const personOf = (actor: UserActor): { readonly kind: 'PERSON'; readonly userId: string } =>
  Object.freeze({ kind: 'PERSON', userId: actor.userId });

/**
 * The one non-participant answer (plan D-14): an unknown payment, a homeowner who is not the payer
 * and a rule's actor refusal all answer this; the route answers it as the Authorizer's deny.
 */
export const notParticipant = (): AppError => new AppError(COMMERCE_ACTOR_NOT_PERMITTED);

export const portUnavailable = (): AppError => new AppError(COMMERCE_PORT_UNAVAILABLE);

export function requireProviders(runtime: CommerceRuntime): RegisteredPaymentProviders {
  if (runtime.providers === undefined) throw new AppError(COMMERCE_PROVIDER_NOT_CONFIGURED);
  return runtime.providers;
}

export function requireDatabase(runtime: Pick<CommerceRuntime, 'database'>): Database {
  if (runtime.database === undefined) {
    throw new TypeError('commerce: the composition has no database for its own transactions');
  }
  return runtime.database;
}

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: unknown): void {
  if (expected === undefined) return;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expected_version']);
  }
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

/**
 * G-COM-005-33: the approved scope version whose words and price the person had in front of them. Approving extra
 * work does not change the payment, so its version does not tell. Another one than now stands: the read is out of
 * date, nothing is asked, and the person looks again. The route always passes it.
 */
export function requireSeenScope(
  payment: Pick<Payment, 'version'>,
  approved: Pick<ApprovedPrice, 'scopeVersionId'>,
  seen: unknown,
): void {
  if (seen === undefined) return;
  if (readId(seen, 'scope_version_id') !== approved.scopeVersionId) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: payment.version } });
  }
}

/** The payment of a command, or the non-participant answer (an unknown id reveals nothing). */
export async function loadPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  id: string,
): Promise<Payment> {
  const found = await runtime.payments.loadPayment(tx, id);
  if (found === undefined) throw notParticipant();
  return found;
}

// ports: every failure is unavailable, never a pass (ADR-0011 S6) -------------------------------

export async function approvedScopeOf(
  runtime: CommerceRuntime,
  workOrderId: string,
): Promise<ApprovedScopeView | undefined> {
  if (runtime.approvedScope === undefined) throw portUnavailable();
  try {
    return await runtime.approvedScope.approvedScope(workOrderId);
  } catch {
    throw portUnavailable();
  }
}

/**
 * The work-order states of Service Execution specification section 5 with its amendments, as
 * Commerce recognises them (FIX-COM-004 review MAJOR-1; held equal to the specification by
 * `work-order-states.test.ts`). `CANCELLED` refuses a charge (a cancelled work order has no work to
 * pay for, G-SVC-003-02-1) and so does `CLOSED` (OD-COM-004-01, decided by the owner on 2026-11-28:
 * "Create, hold and capture are allowed through completion and customer review, and refused once
 * the work order is closed"). `COMPLETED` and `CUSTOMER_REVIEW` pass: capture after completion is
 * the decided path (OD-W6-03).
 */
export const WORK_ORDER_STATES_KNOWN: ReadonlySet<string> = new Set([
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
  'SCOPE_CHANGE_PENDING',
  'CUSTOMER_APPROVED',
  'CUSTOMER_REJECTED',
  'CANCELLED',
]);
export const WORK_ORDER_STATES_REFUSING_CHARGE: ReadonlySet<string> = new Set([
  'CANCELLED',
  'CLOSED',
]);

/** The stable reason of each refusing state (`details.reason` of the approved-price refusal). */
export const WORK_ORDER_REFUSAL_REASONS: Readonly<Record<string, string>> = Object.freeze({
  CANCELLED: 'WORK_ORDER_CANCELLED',
  CLOSED: 'WORK_ORDER_CLOSED',
});

export const priceUnavailable = (reason: string): AppError =>
  new AppError(COMMERCE_APPROVED_PRICE_UNAVAILABLE, { details: { reason } });

/**
 * The FIX-SVC-006 hand-off (plan D-7): the approved price of the current authorised scope version,
 * `{ scopeVersionId, amount: total }` with the `Money` as returned. Refused, never read as zero, for
 * an unknown work order, a scope not confirmed, a version without a price and a pending change.
 */
export function approvedPriceFrom(
  view: ApprovedScopeView | undefined,
  currency?: string,
): ApprovedPrice {
  if (view === undefined) throw priceUnavailable('WORK_ORDER_UNKNOWN');
  // FIX-COM-004 review MAJOR-1 (G-COM-004-1 remedy a): nothing is created, held, raised or charged
  // for a cancelled work order; a state Commerce does not know refuses too (fail closed)
  if (!WORK_ORDER_STATES_KNOWN.has(view.workOrderState)) {
    throw priceUnavailable('WORK_ORDER_STATE_UNKNOWN');
  }
  if (WORK_ORDER_STATES_REFUSING_CHARGE.has(view.workOrderState)) {
    throw priceUnavailable(
      WORK_ORDER_REFUSAL_REASONS[view.workOrderState] ?? 'WORK_ORDER_CANCELLED',
    );
  }
  if (view.current === null) throw priceUnavailable('SCOPE_NOT_CONFIRMED');
  const total: Money | null = view.current.total;
  if (total === null || !isMoney(total)) throw priceUnavailable('PRICE_NOT_RECORDED');
  if (view.changePending) throw priceUnavailable('CHANGE_PENDING');
  if (currency !== undefined && total.currency !== currency) {
    throw priceUnavailable('CURRENCY_MISMATCH');
  }
  return Object.freeze({ scopeVersionId: view.current.scopeVersionId, amount: total });
}

/** Who pays and who is paid, read from the work order's own assignment. */
export async function partiesOf(
  runtime: CommerceRuntime,
  scope: ApprovedScopeView,
): Promise<PaymentParties | null> {
  if (runtime.parties === undefined) throw portUnavailable();
  try {
    return await runtime.parties.partiesOfRequest(
      scope.serviceRequestId,
      scope.assignmentId,
      WORK_ORDER_STATES_WORK_COMPLETED.has(scope.workOrderState),
    );
  } catch {
    throw portUnavailable();
  }
}

const standingOf = async (
  runtime: CommerceRuntime,
  scope: ApprovedScopeView,
): Promise<AssignmentStanding> =>
  (await partiesOf(runtime, scope))?.assignmentStanding ?? 'UNKNOWN';

/**
 * The approved price of a request that asks for NEW money: a card entry, a hold, a raise, a charge.
 * G-COM-002-22: refused also once the job was taken back from the company of the payment before its
 * work was completed, or when Commerce cannot tell how its assignment ended. A payment names its company for good, and its work
 * order stays open after a takeover or a cancellation until another replaces it or staff close it.
 * Reads, confirmations, refunds and the release of a hold never ask this.
 */
export async function approvedPriceOf(
  runtime: CommerceRuntime,
  workOrderId: string,
  currency?: string,
): Promise<ApprovedPrice> {
  const scope = await approvedScopeOf(runtime, workOrderId);
  const price = approvedPriceFrom(scope, currency);
  const standing = scope === undefined ? 'UNKNOWN' : await standingOf(runtime, scope);
  if (isPayable(standing)) return price;
  throw priceUnavailable(
    standing === 'TAKEN_BACK' ? 'ASSIGNMENT_TAKEN_BACK' : 'ASSIGNMENT_END_UNKNOWN',
  );
}

type ChargeStanding = 'CHARGEABLE' | 'REFUSED' | 'TAKEN_BACK' | 'UNKNOWN';

async function chargeStandingOf(
  runtime: CommerceRuntime,
  workOrderId: string,
): Promise<ChargeStanding> {
  const scope = await approvedScopeOf(runtime, workOrderId);
  if (scope === undefined || !WORK_ORDER_STATES_KNOWN.has(scope.workOrderState)) return 'UNKNOWN';
  if (WORK_ORDER_STATES_REFUSING_CHARGE.has(scope.workOrderState)) return 'REFUSED';
  const standing = await standingOf(runtime, scope);
  if (standing === 'TAKEN_BACK') return 'TAKEN_BACK';
  return isPayable(standing) ? 'CHARGEABLE' : 'UNKNOWN';
}

/**
 * The same question just before a call is sent: `REFUSED` when the work order is cancelled or closed,
 * or the job was taken back; `UNKNOWN` when anything it reads is missing, unreadable or not known.
 * The work order is read before its assignment, and `REFUSED` ends the request for good. The work may
 * be completed and the job cancelled between the two reads, so "taken back" counts only when the
 * whole question, asked again after the assignment had ended, gives it again.
 */
export async function mayStillAskFor(
  runtime: CommerceRuntime,
  workOrderId: string,
): Promise<'CHARGEABLE' | 'REFUSED' | 'UNKNOWN'> {
  try {
    let standing = await chargeStandingOf(runtime, workOrderId);
    if (standing === 'TAKEN_BACK') standing = await chargeStandingOf(runtime, workOrderId);
    return standing === 'TAKEN_BACK' ? 'REFUSED' : standing;
  } catch {
    return 'UNKNOWN';
  }
}

export async function organizationsOf(
  runtime: CommerceRuntime,
  userId: string,
): Promise<readonly string[]> {
  if (runtime.memberships === undefined) throw portUnavailable();
  try {
    return await runtime.memberships.organizationsOf(userId);
  } catch {
    throw portUnavailable();
  }
}

// idempotency, sink, audit, telemetry ------------------------------------------------------------

/**
 * Records `(Payment, operationId)` once (FIX-COM-001 D-16). `false` means this operation id already
 * ran this command; the same id for another command is `COMMERCE_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  operationId: string,
  command: string,
): Promise<boolean> {
  const aggregate = { type: 'Payment' as const, id: paymentId };
  const { recorded } = await runtime.operations.recordOperation(
    tx,
    aggregate,
    operationId,
    command,
  );
  if (recorded) return true;
  const earlier = await runtime.operations.commandOf(tx, aggregate, operationId);
  if (earlier !== command) throw new AppError(COMMERCE_IDEMPOTENCY_MISMATCH);
  return false;
}

/**
 * Hands the records and the facts of one change to the sink in the caller's transaction (every
 * committed move and every non-move fact, FIX-COM-004 D-3). A failure is never caught: the change
 * rolls back with it.
 */
export async function handOver(
  runtime: CommerceRuntime,
  tx: Transaction,
  operation: string,
  records: readonly TransitionRecord[],
  actor: CommerceEventActor,
  facts: readonly CommerceFact[] = [],
): Promise<void> {
  if (records.length === 0 && facts.length === 0) return;
  await runtime.transitions.record(tx, records, { operation, actor, facts });
}

/** The event actor of a person's command or confirmation. */
export const personActor = (actor: UserActor): CommerceEventActor =>
  Object.freeze({ type: 'user' as const, id: actor.userId });

/**
 * The audit row of a person's money command (plan D-18): actor, action, the payment, its state and
 * version before and after, and closed codes and ids. No amount, provider reference or token. Returns the
 * row's id.
 */
export async function auditPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly action: string;
    readonly before: Pick<Payment, 'id' | 'state' | 'version'>;
    readonly after: Pick<Payment, 'state' | 'version'>;
    readonly extra?: Readonly<Record<string, string | number | boolean | null>>;
    readonly reason?: string;
  },
): Promise<string> {
  const { auditId } = await runtime.audit(tx, {
    actor: { type: 'user', id: input.actor.userId },
    action: input.action,
    resource: { type: 'payment', id: input.before.id },
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    before: { state: input.before.state, version: input.before.version },
    after: { state: input.after.state, version: input.after.version, ...(input.extra ?? {}) },
  });
  return auditId;
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: CommerceRuntime,
  operation: string,
  aggregateId: string | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('commerce command', {
        operation,
        result: 'ok',
        aggregate_type: 'Payment',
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
