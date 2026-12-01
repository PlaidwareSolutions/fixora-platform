/**
 * @fixora/domain-operations/application - the composition-root entry (the FIX-ID-002 D5
 * `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). Since G-OPS-001-1 (reporting half, founder round 31) it holds
 * the Operations held report of the ADR-0017 account-deletion run: one consumer of
 * `ACCOUNT_ERASURE_REQUESTED` that writes one audit row naming every Operations table as held under
 * its retention class, and nothing else. The audit writer, the system-actor registry and the
 * retention registry default to the platform's; a suite injects its own.
 *
 * Since FIX-OPS-002 Part 1 it also holds `composeOperationsApplication`, the case and queue
 * commands and queries `fixora-api` mounts under `/api/v1/manage/ops`, with their permissions,
 * errors and answers (plan D-18). The commands run in the route's transaction; each query in its
 * own transaction on the composition database.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { type Logger, NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';

import {
  type AddInternalNoteInput,
  type AssignOpsCaseInput,
  type CaseCommandResult,
  type CloseOpsCaseInput,
  type CreateOpsCaseInput,
  type EscalateOpsCaseInput,
  type ResolveOpsCaseInput,
  addInternalNoteCommand,
  assignOpsCaseCommand,
  closeOpsCaseCommand,
  createOpsCaseCommand,
  escalateOpsCaseCommand,
  resolveOpsCaseCommand,
} from '../application/commands/case-commands.js';
import { createOperationsConsumers } from '../application/commands/erasure-held-report.js';
import {
  OPERATIONS_COMMANDS_COUNTER,
  type OperationsRuntime,
  type UserActor,
  userActor,
} from '../application/commands/runtime.js';
import {
  getManualActionHistory,
  getOpsCase,
  getOpsCaseSlaStatus,
  listOpsQueueCases,
  listOpsQueues,
} from '../application/queries/queries.js';
import type {
  ManualActionHistory,
  OpsCaseSlaStatus,
  OpsCaseView,
  OpsQueueCasePage,
  OpsQueueView,
} from '../domain/aggregates/dto.js';
import {
  manualActionRepository,
  opsCaseRepository,
  opsQueueRepository,
} from '../infrastructure/repositories/repositories.js';

export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  OPERATIONS_HELD_REPORT_CONSUMER,
  OPERATIONS_HELD_REPORT_INTENT_CLAIM,
} from '../application/commands/erasure-held-report.js';
export type { HeldReport, HeldTable } from '../application/commands/erasure-held-report.js';

export interface OperationsWorkerDeps {
  /** A test registry; it also reaches the audit writer, so the actor is a registered one. */
  readonly systemActors?: SystemActorRegistry;
  /** A test retention registry; the platform's otherwise. */
  readonly retention?: RetentionRegistry;
}

export interface OperationsWorker {
  readonly consumers: readonly EventConsumer[];
}

/** The Operations part of `fixora-worker`: its event consumers. Nothing is scheduled. */
export function createOperationsWorker(deps: OperationsWorkerDeps = {}): OperationsWorker {
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  return Object.freeze({
    consumers: createOperationsConsumers({
      audit,
      systemActors: deps.systemActors ?? SYSTEM_ACTORS,
      retention: deps.retention ?? RETENTION_CLASSES,
    }),
  });
}

// FIX-OPS-002 Part 1: the case and queue commands and queries -------------------------------------

export {
  OPERATIONS_PERMISSIONS,
  OPS_CASE_ASSIGN,
  OPS_CASE_CLOSE,
  OPS_CASE_CREATE,
  OPS_CASE_ESCALATE,
  OPS_CASE_NOTE_ADD,
  OPS_CASE_READ,
  OPS_CASE_RESOLVE,
  OPS_QUEUE_READ,
} from '../application/commands/permissions.js';
export type { OperationsPermission } from '../application/commands/permissions.js';
export { OPERATIONS_APPLICATION_ERRORS } from '../domain/errors/operations-application-errors.js';
export { OPERATIONS_ERRORS } from '../domain/errors/operations-errors.js';
// FIX-OPS-003 D-13: the refusals of the machines, invariants and the separation-of-duties check
export { OPERATIONS_RULE_ERRORS } from '../domain/errors/operations-rule-errors.js';
export { CASE_KINDS, ESCALATION_REASONS } from '../domain/value-objects/catalogue.js';
export { QUEUE_PAGE_DEFAULT, QUEUE_PAGE_LIMIT } from '../application/queries/queries.js';
export type {
  ManualActionHistory,
  ManualActionView,
  OpsAssignmentView,
  OpsCaseCommandData,
  OpsCaseSlaStatus,
  OpsCaseSummary,
  OpsCaseView,
  OpsEscalationView,
  OpsNoteView,
  OpsQueueCasePage,
  OpsQueueView,
} from '../domain/aggregates/dto.js';
export type {
  AddInternalNoteInput,
  AssignOpsCaseInput,
  CaseCommandResult,
  CloseOpsCaseInput,
  CreateOpsCaseInput,
  EscalateOpsCaseInput,
  ResolveOpsCaseInput,
};

export interface OperationsApplicationDeps {
  /** The request pool, for the queries; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /**
   * The closed list of escalation reason codes (plan D-13; OD-OPS-002-01). REQUIRED, so a
   * composition states it: `[]` on main, and every escalation is refused until the owner names it.
   */
  readonly escalationReasons: readonly string[];
  readonly clock?: () => Date;
  /** A test registry; it also reaches the audit writer. */
  readonly systemActors?: SystemActorRegistry;
}

type Command<I> = (tx: Transaction, input: I) => Promise<CaseCommandResult>;

export interface OperationsApplication {
  readonly commands: {
    readonly createOpsCase: Command<CreateOpsCaseInput>;
    readonly assignOpsCase: Command<AssignOpsCaseInput>;
    readonly escalateOpsCase: Command<EscalateOpsCaseInput>;
    readonly addInternalNote: Command<AddInternalNoteInput>;
    readonly resolveOpsCase: Command<ResolveOpsCaseInput>;
    readonly closeOpsCase: Command<CloseOpsCaseInput>;
  };
  /** Each query runs in its own transaction on the composition database. */
  readonly queries: {
    readonly listOpsQueues: () => Promise<{ readonly queues: readonly OpsQueueView[] }>;
    readonly listOpsQueueCases: (queueId: string, limit?: number) => Promise<OpsQueueCasePage>;
    /** Audited: the viewer is recorded (the case carries RESTRICTED note text). */
    readonly getOpsCase: (viewer: unknown, caseId: string) => Promise<OpsCaseView>;
    readonly getOpsCaseSlaStatus: (caseId: string) => Promise<OpsCaseSlaStatus>;
    readonly getManualActionHistory: (caseId: string) => Promise<ManualActionHistory>;
  };
}

export function composeOperationsApplication(
  deps: OperationsApplicationDeps,
): OperationsApplication {
  const reasons: unknown = deps.escalationReasons;
  if (
    !Array.isArray(reasons) ||
    !reasons.every((r: unknown) => typeof r === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(r))
  ) {
    throw new TypeError(
      'composeOperationsApplication: escalationReasons must be a list of upper-case codes ([] while OD-OPS-002-01 is open)',
    );
  }
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  const runtime: OperationsRuntime = Object.freeze({
    cases: opsCaseRepository,
    queues: opsQueueRepository,
    actions: manualActionRepository,
    escalationReasons: Object.freeze([...deps.escalationReasons]),
    logger: deps.logger.child({ domain: 'operations' }),
    counter: telemetry.counter(OPERATIONS_COMMANDS_COUNTER),
    audit,
    clock: deps.clock ?? (() => new Date()),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('an Operations query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const viewerOf = (value: unknown): UserActor => userActor(value, 'GetOpsCase');
  return Object.freeze({
    commands: Object.freeze({
      createOpsCase: (tx: Transaction, input: CreateOpsCaseInput) =>
        createOpsCaseCommand(runtime, tx, input),
      assignOpsCase: (tx: Transaction, input: AssignOpsCaseInput) =>
        assignOpsCaseCommand(runtime, tx, input),
      escalateOpsCase: (tx: Transaction, input: EscalateOpsCaseInput) =>
        escalateOpsCaseCommand(runtime, tx, input),
      addInternalNote: (tx: Transaction, input: AddInternalNoteInput) =>
        addInternalNoteCommand(runtime, tx, input),
      resolveOpsCase: (tx: Transaction, input: ResolveOpsCaseInput) =>
        resolveOpsCaseCommand(runtime, tx, input),
      closeOpsCase: (tx: Transaction, input: CloseOpsCaseInput) =>
        closeOpsCaseCommand(runtime, tx, input),
    }),
    queries: Object.freeze({
      listOpsQueues: () => read((tx) => listOpsQueues(runtime, tx)),
      listOpsQueueCases: (queueId: string, limit?: number) =>
        read((tx) => listOpsQueueCases(runtime, tx, queueId, limit)),
      getOpsCase: (viewer: unknown, caseId: string) => {
        const actor = viewerOf(viewer);
        return read((tx) => getOpsCase(runtime, tx, actor, caseId));
      },
      getOpsCaseSlaStatus: (caseId: string) =>
        read((tx) => getOpsCaseSlaStatus(runtime, tx, caseId)),
      getManualActionHistory: (caseId: string) =>
        read((tx) => getManualActionHistory(runtime, tx, caseId)),
    }),
  });
}
