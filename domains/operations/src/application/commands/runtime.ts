import type { AuditEventInput } from '@fixora/platform-audit';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

import type {
  ManualActionRepository,
  OpsCaseRepository,
  OpsQueueRepository,
} from '../../domain/aggregates/model.js';
import type { ManualActionKindDeclaration } from '../../domain/state-machines/invariants.js';
import { OPERATIONS_REQUEST_INVALID } from '../../domain/errors/operations-application-errors.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { OPERATIONS_DOMAIN, operationsLogContext } from '../../domain/value-objects/log-context.js';
import type { OperationsAggregate } from '../../domain/value-objects/vocabulary.js';
import type { ManualActionPorts } from '../ports/manual-action-ports.js';

/**
 * What every Operations command and query shares (FIX-OPS-002 plan D-11, D-16; the FIX-ENG-002
 * shape). A command never opens or commits a transaction and never authorises a permission (the
 * route's `access` declaration did, before any transaction opened: ADR-0011 S5); it takes its actor
 * from the caller, never from a body, lets every refusal propagate so the caller's unit of work rolls
 * back, and writes one audit row in the same transaction. No log line, audit row or error carries a
 * subject id, a user id beyond the audit actor, or note text (specification sections 15 and 18).
 */
export const OPERATIONS_COMMANDS_COUNTER = defineCounter({
  name: 'operations.commands',
  unit: '1',
  description: 'Operations command outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated staff user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** A registered system actor (FIX-OPS-004 D-10): the case intake consumers. */
export interface SystemActor {
  readonly type: 'system';
  readonly actorId: string;
}

export type OperationsActor = UserActor | SystemActor;

/** The `actor_type` and `actor_id` of an event or the actor of an audit row. */
export function actorRef(actor: OperationsActor): {
  readonly type: 'user' | 'system';
  readonly id: string;
} {
  return actor.type === 'user'
    ? { type: 'user', id: actor.userId }
    : { type: 'system', id: actor.actorId };
}

export interface OperationsRuntime {
  readonly cases: OpsCaseRepository;
  readonly queues: OpsQueueRepository;
  readonly actions: ManualActionRepository;
  /**
   * The closed list of escalation reason codes (plan D-13): the owner's (OD-OPS-002-01), passed by
   * the composition. EMPTY on main, so every escalation is refused until the list is named.
   */
  readonly escalationReasons: readonly string[];
  /**
   * FIX-OPS-002 Part 2 (plan D-22): the declared kinds whose port the composition passed; a kind
   * outside this list cannot be proposed, authorized or executed. Empty where no port is composed.
   */
  readonly manualActionKinds: readonly ManualActionKindDeclaration[];
  /**
   * Founder round 34 item 4: the reason codes the owning domain accepts, by kind, passed by the
   * composition. A kind listed here takes only those codes at propose, so a proposal the owning
   * command would refuse never reaches a second person's authorization. A kind not listed keeps
   * the machine's check only.
   */
  readonly manualActionReasons: Readonly<Record<string, readonly string[]>>;
  /** The composed ports by kind (D-23); called only after the action is saved `EXECUTING`. */
  readonly manualActionPorts: ManualActionPorts;
  /** How long an execution waits for its port before the answer is unresolved (D-24; technical). */
  readonly manualActionPortTimeoutMs: number;
  readonly logger: Logger;
  readonly counter: Counter;
  /** FIX-OPS-004 D-8, D-12: the transactional outbox; required, so no event is silently dropped. */
  readonly outbox: Outbox;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
}

export interface CommandResult<D> {
  readonly outcome: 'created' | 'changed';
  readonly aggregateId: string;
  readonly data: D;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(OPERATIONS_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

export function userActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: number): void {
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

type AuditValue = string | number | boolean | null;

/**
 * The audit row of a command (plan D-11): the user, the action, the case, its state and version
 * before and after, and the ids and closed codes of what it wrote. Never note text or a subject id.
 */
export async function auditCase(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: {
    readonly actor: OperationsActor;
    readonly action: string;
    readonly caseId: string;
    readonly before: Readonly<Record<string, AuditValue>> | null;
    readonly after: Readonly<Record<string, AuditValue>>;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: actorRef(input.actor),
    action: input.action,
    resource: { type: 'ops_case', id: input.caseId },
    ...(input.before === null ? {} : { before: { ...input.before } }),
    after: { ...input.after },
  });
}

/** Counts and logs the outcome of a command; telemetry never fails the work. */
export async function observed<T>(
  runtime: OperationsRuntime,
  operation: string,
  aggregate: { readonly type: OperationsAggregate; readonly id: string | undefined },
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
    } catch {
      // never fails the work it observes, and a refused count never takes the log line with it
    }
    try {
      runtime.logger.info('operations command', {
        operation,
        result: 'ok',
        ...(aggregate.id === undefined || !isUuid(aggregate.id)
          ? { domain: OPERATIONS_DOMAIN, aggregate_type: aggregate.type }
          : operationsLogContext(aggregate.type, aggregate.id)),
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
