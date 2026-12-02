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
import type { Outbox } from '@fixora/platform-outbox';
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
import { createCaseIntakeConsumers } from '../application/commands/case-intake.js';
import {
  type AuthorizeManualActionInput,
  type ExecuteManualActionInput,
  type ExecuteManualActionResult,
  type ExecutionCompletion,
  type ManualActionCommandData,
  type ManualActionCommandResult,
  type ProposeManualActionInput,
  authorizeManualActionCommand,
  completeManualActionExecution,
  executeManualActionCommand,
  proposeManualActionCommand,
} from '../application/commands/manual-action-commands.js';
import type {
  ManualActionCall,
  ManualActionPort,
  ManualActionPorts,
} from '../application/ports/manual-action-ports.js';
import {
  MANUAL_ACTION_KINDS,
  type ManualActionKindDeclaration,
  validateKindDeclarations,
} from '../domain/state-machines/invariants.js';
import { createOperationsConsumers } from '../application/commands/erasure-held-report.js';
import { createTimelineConsumers } from '../application/commands/timeline-projection.js';
import {
  type SlaRunResult,
  runSlaMonitor,
  runStaleCaseReminder,
} from '../application/commands/sla-jobs.js';
import {
  OPERATIONS_COMMANDS_COUNTER,
  type OperationsRuntime,
  type UserActor,
  userActor,
} from '../application/commands/runtime.js';
import {
  getManualAction,
  getManualActionHistory,
  getOpsCase,
  getOpsCaseSlaStatus,
  getUnifiedTimeline,
  type QueueCaseOptions,
  type TimelineOptions,
  listOpsQueueCases,
  listOpsQueues,
} from '../application/queries/queries.js';
import {
  type OperationalSearchResult,
  type SearchService,
  classifySearchKey,
  lookUp,
  readSearchText,
  recordSearch,
} from '../application/queries/search.js';
import type {
  ManualActionHistory,
  ManualActionView,
  OpsCaseSlaStatus,
  OpsCaseView,
  OpsQueueCasePage,
  OpsQueueView,
  UnifiedTimelinePage,
} from '../domain/aggregates/dto.js';
import {
  manualActionRepository,
  opsCaseRepository,
  opsQueueRepository,
  slaRepository,
  timelineRepository,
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

// FIX-OPS-004 Part A1: the case intake consumers and the SLA runs -------------------------------

export { intakeCaseId } from '../application/commands/case-intake.js';
export type { IntakeOutcome } from '../application/commands/case-intake.js';
export { CASE_SIGNALS } from '../application/commands/case-signals.js';
export {
  SUBJECT_FIELDS,
  TIMELINE_SOURCES,
  type TimelineSource,
} from '../application/commands/timeline-sources.js';
export { timelineConsumerName } from '../application/commands/timeline-projection.js';
export type { SlaRunResult } from '../application/commands/sla-jobs.js';

export interface OperationsCaseIntakeDeps {
  /** The transactional outbox: required, so `OPS_CASE_CREATED` is never silently dropped (D-12). */
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  readonly clock?: () => Date;
  /** A test registry; it also reaches the audit writer. */
  readonly systemActors?: SystemActorRegistry;
}

export interface OperationsCaseIntake {
  /** One consumer per failure signal of plan D-2 (FIX-OPS-004 Part A1). */
  readonly consumers: readonly EventConsumer[];
}

function auditWriter(systemActors: SystemActorRegistry | undefined) {
  return (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(tx, input, systemActors === undefined ? {} : { registry: systemActors });
}

function requireOutbox(outbox: unknown, caller: string): Outbox {
  if (
    typeof outbox !== 'object' ||
    outbox === null ||
    typeof (outbox as { append?: unknown }).append !== 'function'
  ) {
    throw new TypeError(`${caller}: outbox must be the transactional outbox (plan D-12)`);
  }
  return outbox as Outbox;
}

/**
 * The Operations case intake of `fixora-worker` (FIX-OPS-004 Part A1, plan D-2, D-9, D-10): each
 * failure signal opens or links one case per subject and kind. Composed beside the held report.
 */
export function createOperationsCaseIntake(deps: OperationsCaseIntakeDeps): OperationsCaseIntake {
  const outbox = requireOutbox(deps.outbox, 'createOperationsCaseIntake');
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const runtime: OperationsRuntime = Object.freeze({
    cases: opsCaseRepository,
    queues: opsQueueRepository,
    actions: manualActionRepository,
    // the intake escalates nothing and proposes no manual action
    escalationReasons: Object.freeze([]),
    manualActionKinds: Object.freeze([]),
    manualActionReasons: Object.freeze({}),
    manualActionPorts: Object.freeze({}),
    manualActionPortTimeoutMs: MANUAL_ACTION_PORT_TIMEOUT_MS,
    logger: deps.logger.child({ domain: 'operations' }),
    counter: telemetry.counter(OPERATIONS_COMMANDS_COUNTER),
    outbox,
    audit: auditWriter(deps.systemActors),
    clock: deps.clock ?? (() => new Date()),
  });
  return Object.freeze({
    consumers: createCaseIntakeConsumers({
      operations: runtime,
      systemActors: deps.systemActors ?? SYSTEM_ACTORS,
    }),
  });
}

/**
 * `TimelineProjection` (FIX-OPS-004 Part A2, plan D-14 to D-16): one consumer per source event type,
 * each writing the entries of the case subjects the event names. Composed by `fixora-worker`.
 */
export function createOperationsTimeline(): { readonly consumers: readonly EventConsumer[] } {
  return Object.freeze({ consumers: createTimelineConsumers({ timeline: timelineRepository }) });
}

/**
 * `SLAMonitor` and `StaleCaseReminder` (plan D-11; OD-W8-05 B): each runs in the caller's
 * transaction, finds no SLA target and computes nothing. Not scheduled yet.
 */
export const OPERATIONS_SLA_JOBS = Object.freeze({
  slaMonitor: (tx: Transaction): Promise<SlaRunResult> =>
    runSlaMonitor({ queues: opsQueueRepository, slas: slaRepository }, tx),
  staleCaseReminder: (tx: Transaction): Promise<SlaRunResult> =>
    runStaleCaseReminder({ queues: opsQueueRepository, slas: slaRepository }, tx),
});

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
  OPS_MANUAL_ACTION_AUTHORIZE,
  OPS_MANUAL_ACTION_EXECUTE,
  OPS_MANUAL_ACTION_PROPOSE,
  OPS_QUEUE_READ,
} from '../application/commands/permissions.js';
export type { OperationsPermission } from '../application/commands/permissions.js';
export { OPERATIONS_APPLICATION_ERRORS } from '../domain/errors/operations-application-errors.js';
export { OPERATIONS_ERRORS } from '../domain/errors/operations-errors.js';
// FIX-OPS-003 D-13: the refusals of the machines, invariants and the separation-of-duties check
export { OPERATIONS_RULE_ERRORS } from '../domain/errors/operations-rule-errors.js';
export { CASE_KINDS, ESCALATION_REASONS } from '../domain/value-objects/catalogue.js';
export {
  QUEUE_PAGE_DEFAULT,
  QUEUE_PAGE_LIMIT,
  TIMELINE_PAGE_LIMIT,
  type QueueCaseOptions,
  type TimelineOptions,
} from '../application/queries/queries.js';
// FIX-OPSW-003: the search port the composition builds per request, and its answer
export { SEARCH_HIT_KINDS, SEARCH_TEXT_MAX } from '../application/queries/search.js';
export type {
  OperationalSearchResult,
  SearchHit,
  SearchHitKind,
  SearchHitView,
  SearchService,
} from '../application/queries/search.js';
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
  TimelineEntryView,
  UnifiedTimelinePage,
} from '../domain/aggregates/dto.js';
// FIX-OPS-002 Part 2: the manual-action kinds, ports and commands
export { MANUAL_ACTION_KINDS };
export type {
  AuthorizeManualActionInput,
  ExecuteManualActionInput,
  ExecuteManualActionResult,
  ExecutionCompletion,
  ManualActionCall,
  ManualActionCommandData,
  ManualActionCommandResult,
  ManualActionKindDeclaration,
  ManualActionPort,
  ManualActionPorts,
  ProposeManualActionInput,
};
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
  /** FIX-OPS-004 D-8, D-12: the transactional outbox; REQUIRED, so no case event is dropped. */
  readonly outbox: Outbox;
  readonly clock?: () => Date;
  /** A test registry; it also reaches the audit writer. */
  readonly systemActors?: SystemActorRegistry;
  /**
   * FIX-OPS-002 Part 2 (plan D-22, D-23): one port per declared kind, implemented by the composition
   * root over the owning domain's application. A declared kind without a port here is refused at
   * every step; a port for an undeclared kind is a composition error. None by default.
   */
  readonly manualActionPorts?: ManualActionPorts;
  /** The declared kinds; `MANUAL_ACTION_KINDS` unless a suite composes its own. */
  readonly manualActionKinds?: readonly ManualActionKindDeclaration[];
  /**
   * Founder round 34 item 4: the reason codes each kind's owning command accepts (the composition
   * reads them from the owning domain). A listed kind refuses any other code at propose. None by
   * default.
   */
  readonly manualActionReasons?: Readonly<Record<string, readonly string[]>>;
  /** How long an execution waits for its port (D-24); a technical setting, 10 s by default. */
  readonly manualActionPortTimeoutMs?: number;
}

/** The composed reason lists by kind, checked and frozen (founder round 34 item 4). */
function reasonsByKind(
  value: Readonly<Record<string, readonly string[]>> | undefined,
): Readonly<Record<string, readonly string[]>> {
  if (value === undefined) return Object.freeze({});
  const out: Record<string, readonly string[]> = {};
  for (const [kind, codes] of Object.entries(value) as [string, unknown][]) {
    if (
      !Array.isArray(codes) ||
      codes.length === 0 ||
      !codes.every((c: unknown) => typeof c === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(c))
    ) {
      throw new TypeError(
        `composeOperationsApplication: manualActionReasons.${kind} must be a non-empty list of upper-case codes`,
      );
    }
    out[kind] = Object.freeze([...(codes as readonly string[])]);
  }
  return Object.freeze(out);
}

/** D-24: the wait for a port before its answer is unresolved; a technical setting (ADR-0011 P3). */
export const MANUAL_ACTION_PORT_TIMEOUT_MS = 10_000;

type Command<I> = (tx: Transaction, input: I) => Promise<CaseCommandResult>;

export interface OperationsApplication {
  readonly commands: {
    readonly createOpsCase: Command<CreateOpsCaseInput>;
    readonly assignOpsCase: Command<AssignOpsCaseInput>;
    readonly escalateOpsCase: Command<EscalateOpsCaseInput>;
    readonly addInternalNote: Command<AddInternalNoteInput>;
    readonly resolveOpsCase: Command<ResolveOpsCaseInput>;
    readonly closeOpsCase: Command<CloseOpsCaseInput>;
    /** FIX-OPS-002 Part 2 (plan D-19 to D-24). */
    readonly proposeManualAction: (
      tx: Transaction,
      input: ProposeManualActionInput,
    ) => Promise<ManualActionCommandResult>;
    readonly authorizeManualAction: (
      tx: Transaction,
      input: AuthorizeManualActionInput,
    ) => Promise<ManualActionCommandResult>;
    /** The claim only: saved `EXECUTING`, answering the call to make after the commit. */
    readonly executeManualAction: (
      tx: Transaction,
      input: ExecuteManualActionInput,
    ) => Promise<ExecuteManualActionResult>;
  };
  /**
   * Makes a claimed call once, outside any transaction, and records its answer in a transaction of
   * its own on the composition database. Never throws.
   */
  readonly completeManualActionExecution: (call: ManualActionCall) => Promise<ExecutionCompletion>;
  /** Each query runs in its own transaction on the composition database. */
  readonly queries: {
    /** FIX-OPSW-002 D-2: the viewer's own count per queue. */
    readonly listOpsQueues: (
      viewer: unknown,
    ) => Promise<{ readonly queues: readonly OpsQueueView[] }>;
    /** FIX-OPSW-002 D-1: `assignee: 'me'` reads the viewer, never the request. */
    readonly listOpsQueueCases: (
      viewer: unknown,
      queueId: string,
      options?: QueueCaseOptions,
    ) => Promise<OpsQueueCasePage>;
    /** Audited: the viewer is recorded (the case carries RESTRICTED note text). */
    readonly getOpsCase: (viewer: unknown, caseId: string) => Promise<OpsCaseView>;
    readonly getOpsCaseSlaStatus: (caseId: string) => Promise<OpsCaseSlaStatus>;
    readonly getManualActionHistory: (caseId: string) => Promise<ManualActionHistory>;
    /** FIX-OPS-002 Part 2 (D-26): one action, read by the execute route before its transaction. */
    readonly getManualAction: (actionId: string) => Promise<ManualActionView>;
    /** FIX-OPS-004 Part A2 (D-17): one page of the case subject's timeline, oldest first. */
    readonly getUnifiedTimeline: (
      caseId: string,
      options?: TimelineOptions,
    ) => Promise<UnifiedTimelinePage>;
    /**
     * FIX-OPSW-003 (D-2 to D-6): the key is checked first, the lookups run through the caller's
     * `SearchService` (each domain in its own transaction), then one audit row without the text.
     */
    readonly searchOperationalEntities: (
      viewer: unknown,
      body: unknown,
      service: SearchService,
    ) => Promise<OperationalSearchResult>;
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
      'composeOperationsApplication: escalationReasons must be a list of upper-case codes (ESCALATION_REASONS on main, OD-OPS-002-01)',
    );
  }
  const outbox = requireOutbox(deps.outbox, 'composeOperationsApplication');
  const ported = composeManualActionKinds(
    deps.manualActionKinds ?? MANUAL_ACTION_KINDS,
    deps.manualActionPorts ?? {},
  );
  const timeoutMs = deps.manualActionPortTimeoutMs ?? MANUAL_ACTION_PORT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError(
      'composeOperationsApplication: manualActionPortTimeoutMs must be a positive integer',
    );
  }
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const audit = auditWriter(deps.systemActors);
  const runtime: OperationsRuntime = Object.freeze({
    cases: opsCaseRepository,
    queues: opsQueueRepository,
    actions: manualActionRepository,
    escalationReasons: Object.freeze([...deps.escalationReasons]),
    manualActionKinds: ported.kinds,
    manualActionReasons: reasonsByKind(deps.manualActionReasons),
    manualActionPorts: ported.ports,
    manualActionPortTimeoutMs: timeoutMs,
    logger: deps.logger.child({ domain: 'operations' }),
    counter: telemetry.counter(OPERATIONS_COMMANDS_COUNTER),
    outbox,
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
      proposeManualAction: (tx: Transaction, input: ProposeManualActionInput) =>
        proposeManualActionCommand(runtime, tx, input),
      authorizeManualAction: (tx: Transaction, input: AuthorizeManualActionInput) =>
        authorizeManualActionCommand(runtime, tx, input),
      executeManualAction: (tx: Transaction, input: ExecuteManualActionInput) =>
        executeManualActionCommand(runtime, tx, input),
    }),
    completeManualActionExecution: (call: ManualActionCall) => {
      if (deps.database === undefined) {
        return Promise.resolve('AWAITING_RECONCILIATION' as const);
      }
      return completeManualActionExecution(runtime, deps.database, call);
    },
    queries: Object.freeze({
      listOpsQueues: (viewer: unknown) => {
        const actor = userActor(viewer, 'ListOpsQueues');
        return read((tx) => listOpsQueues(runtime, tx, actor));
      },
      listOpsQueueCases: (viewer: unknown, queueId: string, options?: QueueCaseOptions) => {
        const actor = userActor(viewer, 'ListOpsQueueCases');
        return read((tx) => listOpsQueueCases(runtime, tx, actor, queueId, options));
      },
      getOpsCase: (viewer: unknown, caseId: string) => {
        const actor = viewerOf(viewer);
        return read((tx) => getOpsCase(runtime, tx, actor, caseId));
      },
      getOpsCaseSlaStatus: (caseId: string) =>
        read((tx) => getOpsCaseSlaStatus(runtime, tx, caseId)),
      getManualActionHistory: (caseId: string) =>
        read((tx) => getManualActionHistory(runtime, tx, caseId)),
      getManualAction: (actionId: string) => read((tx) => getManualAction(runtime, tx, actionId)),
      getUnifiedTimeline: (caseId: string, options?: TimelineOptions) =>
        read((tx) => getUnifiedTimeline(runtime, timelineRepository, tx, caseId, options)),
      searchOperationalEntities: async (viewer: unknown, body: unknown, service: SearchService) => {
        const actor = userActor(viewer, 'SearchOperationalEntities');
        const key = classifySearchKey(readSearchText(body));
        const hits = await lookUp(service, key);
        return read((tx) => recordSearch(runtime, tx, actor, key, hits));
      },
    }),
  });
}

/**
 * D-22: the usable kinds are the declared kinds whose port the composition passed (invariant 2: a
 * kind calls exactly its own port, and a kind with no port cannot be proposed). A port for a kind
 * that is not declared is a composition error.
 */
function composeManualActionKinds(
  declared: readonly ManualActionKindDeclaration[],
  ports: unknown,
): { kinds: readonly ManualActionKindDeclaration[]; ports: ManualActionPorts } {
  validateKindDeclarations(declared);
  if (typeof ports !== 'object' || ports === null || Array.isArray(ports)) {
    throw new TypeError('composeOperationsApplication: manualActionPorts must be an object');
  }
  const entries = Object.entries(ports as Record<string, unknown>);
  for (const [kind, port] of entries) {
    if (typeof port !== 'function') {
      throw new TypeError(`composeOperationsApplication: the port of ${kind} is not a function`);
    }
    if (!declared.some((k) => k.kind === kind)) {
      throw new TypeError(`composeOperationsApplication: ${kind} has a port but is not declared`);
    }
  }
  const composed = Object.freeze(Object.fromEntries(entries)) as ManualActionPorts;
  return {
    kinds: Object.freeze(declared.filter((k) => Object.hasOwn(composed, k.kind))),
    ports: composed,
  };
}
