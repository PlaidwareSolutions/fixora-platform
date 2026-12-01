import type { AuditEventInput } from '@fixora/platform-audit';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type DestinationResolver,
  type PartnerPort,
  type SecretEnvironment,
  resolveIntegrationSecret,
} from '@fixora/platform-integrations';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';

import type {
  AttentionItemRepository,
  CatalogReferenceRepository,
  CredentialReference,
  EntitlementRepository,
  ExternalIdentifierRepository,
  IntegrationRepository,
  OperationRepository,
  PartnerRepository,
  SyncCheckpointRepository,
  WebhookDeliveryRepository,
} from '../../domain/aggregates/model.js';
import {
  INTEGRATION_IDEMPOTENCY_MISMATCH,
  INTEGRATION_REQUEST_INVALID,
} from '../../domain/errors/integration-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { assertNoSecretDisclosure } from '../../domain/state-machines/invariant-rules.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';
import type { TransitionSink } from '../ports/transition-sink.js';

/**
 * What every Ecosystem command shares (FIX-ECO-002 plan section 3; the FIX-ENG-002 shape). A command
 * never opens or commits a transaction and never authorises a permission (the route's `access`
 * declaration did, ADR-0011 S5): it takes its actor from the caller, never from a body, lets every
 * refusal propagate so the caller's unit of work rolls back, saves only minted changes (FIX-ECO-003
 * D-2), hands its transition records to the sink and writes one audit row inside the same
 * transaction. No log line, audit row, error or record carries a credential variable name, an
 * endpoint URL or an external id (specification section 18; plan D-9).
 */
export const DOMAIN = 'ecosystem';

export const ECOSYSTEM_COMMANDS_COUNTER = defineCounter({
  name: 'ecosystem.commands',
  unit: '1',
  description: 'Ecosystem command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated staff user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** The registered system actor of the partner ingress (`RecordInboundWebhook`). */
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

export type CommandActor = UserActor | SystemActor;

export interface EcosystemRuntime {
  readonly partners: PartnerRepository;
  readonly integrations: IntegrationRepository;
  readonly entitlements: EntitlementRepository;
  readonly identifiers: ExternalIdentifierRepository;
  readonly catalog: CatalogReferenceRepository;
  readonly checkpoints: SyncCheckpointRepository;
  readonly deliveries: WebhookDeliveryRepository;
  readonly operations: OperationRepository;
  /** FIX-ECO-004 plan D-14: the items needing a person (OD-W10-14 A). */
  readonly attention: AttentionItemRepository;
  /** The partner adapter composed for an adapter label, or `undefined` (plan D-17). */
  readonly adapter: (adapterKey: string) => PartnerPort | undefined;
  /** The labels of the adapters composed in this deployable (none on `main`; plan D-11). */
  readonly adapterKeys: readonly string[];
  /** The environment credential variables are resolved from, by name only (plan D-9). */
  readonly secrets: SecretEnvironment;
  /** The resolver of the destination guard at registration (plan D-10). */
  readonly resolveDestination: DestinationResolver;
  /** The deadline of one partner call (FIX-ECO-006's `OUTBOUND_DELIVERY_SETTINGS.timeoutMs`). */
  readonly partnerCallTimeoutMs: number;
  readonly transitions: TransitionSink;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(INTEGRATION_REQUEST_INVALID, {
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
 * The `expected_version` (FIX-API-004) every integration and entitlement change requires (plan
 * D-7): absent or malformed is `INTEGRATION_REQUEST_INVALID`; stale is `VERSION_CONFLICT` naming
 * the current version.
 */
export function requireExpectedVersion(current: number, expected: unknown): number {
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expected_version']);
  }
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
  return expected;
}

/**
 * Records `(aggregate, operationId)` once (plan D-7). `false` means this operation id already ran
 * this command: the caller returns the aggregate as it now is and applies nothing. The same id for
 * another command is `INTEGRATION_IDEMPOTENCY_MISMATCH`.
 */
export async function claimOperation(
  runtime: EcosystemRuntime,
  tx: Transaction,
  aggregate: { readonly type: OperationAggregate; readonly id: string },
  operationId: unknown,
  command: string,
): Promise<boolean> {
  const id = readId(operationId, 'operation_id');
  const { recorded } = await runtime.operations.recordOperation(tx, aggregate, id, command);
  if (recorded) return true;
  const earlier = await runtime.operations.commandOf(tx, aggregate, id);
  if (earlier !== command) throw new AppError(INTEGRATION_IDEMPOTENCY_MISMATCH);
  return false;
}

export const auditActorOf = (actor: CommandActor): { type: 'user' | 'system'; id: string } =>
  actor.type === 'user' ? { type: 'user', id: actor.userId } : { type: 'system', id: actor.id };

/** Hands the records to the sink in the caller's transaction (every state change, plan D-12). */
export async function handOver(
  runtime: EcosystemRuntime,
  tx: Transaction,
  operation: string,
  records: readonly (TransitionRecord | undefined)[],
  actor: CommandActor,
): Promise<void> {
  const present = records.filter((r): r is TransitionRecord => r !== undefined);
  if (present.length === 0) return;
  for (const record of present) assertNoSecretDisclosure(record, `${operation} transition record`);
  await runtime.transitions.record(tx, present, { operation, actor: auditActorOf(actor) });
}

/**
 * The record of a creation (not a move of a section 5 machine): `from` and `to` are empty and the
 * version read is 0; FIX-ECO-004's writer reads the saved row and announces the event it names.
 */
export function creationRecord(
  aggregate: 'Partner' | 'Integration' | 'ExternalIdentifier' | 'ExternalCatalogReference',
  operation: string,
  aggregateId: string,
): TransitionRecord {
  return Object.freeze({ aggregate, operation, aggregateId, versionRead: 0, from: '', to: '' });
}

type AuditValue = string | number | boolean | null;

/**
 * The audit row of a state-changing command (specification section 15; plan D-9): actor, action,
 * the aggregate, its state and version before and after, and closed codes. Both summaries pass
 * `assertNoSecretDisclosure` first, so no variable name can reach an audit row.
 */
export async function auditChange(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: {
    readonly actor: CommandActor;
    readonly action: string;
    readonly resource: { readonly type: string; readonly id: string };
    readonly before: Readonly<Record<string, AuditValue>> | null;
    readonly after: Readonly<Record<string, AuditValue>>;
  },
): Promise<void> {
  assertNoSecretDisclosure(input.before, `${input.action} audit`);
  assertNoSecretDisclosure(input.after, `${input.action} audit`);
  await runtime.audit(tx, {
    actor: auditActorOf(input.actor),
    action: input.action,
    resource: input.resource,
    ...(input.before === null ? {} : { before: { ...input.before } }),
    after: { ...input.after },
  });
}

/**
 * Whether a reference's variable resolves in this deployable (plan D-9; OD-W10-06 A). The value is
 * never revealed, and the resolver's own messages (one names the variable) never leave: any
 * failure is simply "not resolvable".
 */
export function isResolvable(runtime: EcosystemRuntime, reference: CredentialReference): boolean {
  try {
    return resolveIntegrationSecret(runtime.secrets, reference.variableName) !== undefined;
  } catch {
    return false;
  }
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: EcosystemRuntime,
  operation: string,
  aggregate: { readonly type: string; readonly id: string | undefined },
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('ecosystem command', {
        operation,
        result: 'ok',
        domain: DOMAIN,
        aggregate_type: aggregate.type,
        ...(aggregate.id === undefined || !isUuid(aggregate.id)
          ? {}
          : { aggregate_id: aggregate.id }),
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

export const frozen = <D>(
  outcome: CommandResult<D>['outcome'],
  aggregateId: string,
  data: D,
): CommandResult<D> => Object.freeze({ outcome, aggregateId, data });
