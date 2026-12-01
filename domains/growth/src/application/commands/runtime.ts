import type { AuditEventInput } from '@fixora/platform-audit';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { JsonValue } from '@fixora/shared-types';

import type {
  AttributionRepository,
  AudienceRepository,
  CampaignRepository,
  CampaignRunRepository,
  ErasureRepository,
  LifecycleRepository,
  OperationRepository,
  RecipientRepository,
} from '../../domain/aggregates/model.js';
import { GROWTH_REQUEST_INVALID } from '../../domain/errors/growth-application-errors.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { GROWTH_DOMAIN, growthLogContext } from '../../domain/value-objects/log-context.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';
import { type EventFacts, type EventRecord, publishRecord } from '../events/growth-events.js';
import type { GrowthPorts } from '../ports/ports.js';

/**
 * What every Growth command and query shares (FIX-GROW-002 plan D-1, D-12, D-14; the FIX-OPS-002
 * and FIX-ENG-002 shape). A command never opens or commits a transaction and never authorises a
 * permission (the route's `access` declaration did, before any transaction opened: ADR-0011 S5); it
 * takes its actor from the caller, never from a body, lets every refusal propagate so the caller's
 * unit of work rolls back, and writes one audit row per change in the same transaction. No log
 * line, audit row or error carries a recipient's user id, a property id or a segment value
 * (specification sections 15 and 18).
 */
export const GROWTH_COMMANDS_COUNTER = defineCounter({
  name: 'growth.commands',
  unit: '1',
  description: 'Growth command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated staff user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** A registered system actor, by its registry `actor_id` (the FIX-GROW-004 jobs; registered there). */
export interface SystemActor {
  readonly type: 'system';
  readonly actorId: string;
}

export type GrowthActor = UserActor | SystemActor;

export function actorRef(actor: GrowthActor): {
  readonly type: 'user' | 'system';
  readonly id: string;
} {
  return actor.type === 'user'
    ? { type: 'user', id: actor.userId }
    : { type: 'system', id: actor.actorId };
}

export interface GrowthRepositories {
  readonly audiences: AudienceRepository;
  readonly campaigns: CampaignRepository;
  readonly runs: CampaignRunRepository;
  readonly recipients: RecipientRepository;
  readonly attributions: AttributionRepository;
  readonly lifecycle: LifecycleRepository;
  /** FIX-GROW-004 D-7: the erasure tombstones and the deletion of a person's records. */
  readonly erasures: ErasureRepository;
  /** FIX-GROW-004 D-10: the jobs' idempotency keys (`growth.aggregate_operations`). */
  readonly operations: OperationRepository;
}

export interface GrowthRuntime {
  readonly repositories: GrowthRepositories;
  readonly ports: GrowthPorts;
  /** FIX-GROW-004 D-3: the transactional outbox every event is appended to, in the change's transaction. */
  readonly outbox: Outbox;
  /**
   * G-GROW-003-1 (lead item): how old the live consent read may be when a send is requested. NOT
   * DECIDED: every composition on `main` passes `undefined`, so no send is requested and the
   * recipient stays ELIGIBLE (`GROWTH_SEND_NOT_PERMITTED`, `CONSENT_FRESHNESS_UNDECIDED`).
   */
  readonly consentFreshness: unknown;
  /** OD-W9-10 (deferred): the attribution rule; `undefined` on `main`, so no conversion is claimed. */
  readonly attributionPolicy: unknown;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
  /** FIX-GROW-004 D-12: the registry the consumers and jobs take their actor ids from. */
  readonly systemActors: SystemActorRegistry;
}

/** A registered system actor's id by key (ADR-0012 R4); an unregistered key is a `TypeError`. */
export function systemActorOf(runtime: GrowthRuntime, key: string): SystemActor {
  const entry = runtime.systemActors.entries.find((e) => e.key === key);
  if (entry === undefined) throw new TypeError(`${key}: no registered system actor`);
  return Object.freeze({ type: 'system', actorId: entry.actor_id });
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(GROWTH_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

export function userActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/** A staff user, or a registered system actor (the jobs of FIX-GROW-004). */
export function growthActor(value: unknown, operation: string): GrowthActor {
  if (isRecord(value) && value.type === 'system') {
    // the audit writer then refuses an id the system-actor registry does not hold (ADR-0012 R4)
    if (isUuid(value.actorId)) return Object.freeze({ type: 'system', actorId: value.actorId });
    throw new TypeError(`${operation}: a system actor needs its registry actor id (a uuid)`);
  }
  return userActor(value, operation);
}

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: number): void {
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

/** The longest reason, as `platform.audit_events` keeps it. */
export const MAX_REASON_LENGTH = 1000;
// every C0 and C1 control character
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** Specification section 15 (D-14): every staff mutation names why; non-blank, one bounded line. */
export function isReason(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_REASON_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

type AuditValue = JsonValue;

/**
 * FIX-GROW-004 D-2: appends the event the record announces (or none, by the one table), in the
 * caller's transaction. Never caught: a refused append rolls the state change back.
 */
export function publish(
  runtime: GrowthRuntime,
  tx: Transaction,
  actor: GrowthActor,
  record: EventRecord,
  facts: EventFacts,
): Promise<void> {
  return publishRecord(runtime.outbox, tx, record, actorRef(actor), facts);
}

/** The audit row of a change (D-14): the actor, the action, the record, before and after, the reason. */
export async function auditChange(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: {
    readonly actor: GrowthActor;
    readonly action: string;
    readonly resource: { readonly type: string; readonly id: string };
    readonly reason?: string;
    readonly before: Readonly<Record<string, AuditValue>> | null;
    readonly after: Readonly<Record<string, AuditValue>>;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: actorRef(input.actor),
    action: input.action,
    resource: { type: input.resource.type, id: input.resource.id },
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.before === null ? {} : { before: { ...input.before } }),
    after: { ...input.after },
  });
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: GrowthRuntime,
  operation: string,
  aggregate: { readonly type: OperationAggregate; readonly id: string | undefined },
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      runtime.logger.info('growth command', {
        operation,
        result: 'ok',
        ...(aggregate.id === undefined || !isUuid(aggregate.id)
          ? { domain: GROWTH_DOMAIN, aggregate_type: aggregate.type }
          : growthLogContext(aggregate.type, aggregate.id)),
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
