/**
 * @fixora/domain-intelligence/application - the composition-root entry (the FIX-ID-002 D5
 * `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). Since FIX-INT-002 it holds `composeIntelligenceApplication`:
 * the staff commands and queries `fixora-api` mounts under `/api/v1/manage/analytics`, the system
 * command `RecordModelEvaluation` FIX-INT-004's consumer will call, their permissions, errors and
 * answers (plan D-13). The commands run in the caller's transaction; each query in its own
 * transaction on the composition database. Nothing here is read by a transactional decision of any
 * domain (invariant 1): the queries answer staff routes only, and the public entry (".") still
 * exports no callable.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { type Logger, NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ScheduledJob } from '@fixora/platform-scheduler';

import { createErasureConsumers } from '../application/commands/erasure-consumers.js';
import {
  type ErasurePassResult,
  runErasureHardDeletePass,
} from '../application/commands/erasure-pass.js';
import { createEvaluationConsumers } from '../application/commands/evaluation-consumers.js';
import {
  type IntelligenceJobSettings,
  createComputeMetricsJob,
  createRebuildProjectionJob,
} from '../application/commands/jobs.js';
import { createProjectionConsumers } from '../application/commands/projection-consumers.js';
import type { CanonicalEvent, CanonicalEventSource } from '../application/ports/ports.js';

import {
  type EvaluationCommandResult,
  type RecordModelEvaluationInput,
  recordModelEvaluationCommand,
} from '../application/commands/evaluation-commands.js';
import {
  type DefineMetricInput,
  type MetricCommandResult,
  defineMetricCommand,
} from '../application/commands/metric-commands.js';
import {
  type ProjectionCommandResult,
  type RebuildProjectionInput,
  rebuildProjectionCommand,
} from '../application/commands/projection-commands.js';
import {
  type EvaluationConsentReader,
  INTELLIGENCE_COMMANDS_COUNTER,
  type IntelligenceRuntime,
  userActor,
} from '../application/commands/runtime.js';
import {
  type AgreementQuery,
  type MetricQuery,
  getDashboardProjection,
  getGeoDensity,
  getMetric,
  getModelEvaluation,
  getModelEvaluationAgreement,
  listAnalyticsCatalog,
} from '../application/queries/queries.js';
import type {
  AnalyticsCatalogView,
  DashboardProjectionView,
  GeoDensityView,
  MetricView,
  ModelEvaluationAgreementView,
  ModelEvaluationView,
} from '../domain/aggregates/dto.js';
import { isMinimumGroupSize } from '../domain/value-objects/suppression.js';
import { experimentRepository } from '../infrastructure/repositories/experiment-repository.js';
import {
  erasureRepository,
  evaluationLinkRepository,
  evaluationRepository,
  metricRepository,
  projectionRepository,
} from '../infrastructure/repositories/repositories.js';

export {
  ANALYTICS_EVALUATION_READ,
  ANALYTICS_METRIC_DEFINE,
  ANALYTICS_PROJECTION_REBUILD,
  ANALYTICS_READ,
  INTELLIGENCE_PERMISSIONS,
} from '../application/commands/permissions.js';
export type { IntelligencePermission } from '../application/commands/permissions.js';
export { INTELLIGENCE_APPLICATION_ERRORS } from '../domain/errors/intelligence-application-errors.js';
export { INTELLIGENCE_ERRORS } from '../domain/errors/intelligence-errors.js';
export { INTELLIGENCE_RULE_ERRORS } from '../domain/errors/intelligence-rule-errors.js';
export { METRIC_CATALOG } from '../domain/value-objects/metric-catalog.js';
export type { MetricCatalogEntry } from '../domain/value-objects/metric-catalog.js';
export {
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  WITHHELD_REASONS,
} from '../domain/value-objects/suppression.js';
export type { DisplayedValue, WithheldReason } from '../domain/value-objects/suppression.js';
export {
  KNOWN_PROJECTION_KEYS,
  VALUE_PAGE_DEFAULT,
  VALUE_PAGE_LIMIT,
} from '../application/queries/queries.js';
export { MAX_REASON_LENGTH } from '../application/commands/runtime.js';
export {
  DEFAULT_INTELLIGENCE_JOB_SETTINGS,
  validateIntelligenceJobSettings,
} from '../application/commands/jobs.js';
export { INTELLIGENCE_EVENT_ERRORS } from '../domain/errors/intelligence-event-errors.js';
export type { FactPosition } from '../domain/aggregates/model.js';
export type {
  AnalyticsCatalogView,
  CatalogMetricView,
  CatalogProjectionView,
  CatalogVersionView,
  DashboardProjectionView,
  DashboardValueView,
  EvaluationRecordView,
  EvaluationStageView,
  GeoDensityView,
  MetricDefinitionView,
  MetricReadValueView,
  MetricValueView,
  MetricVersionView,
  MetricView,
  ModelEvaluationAgreementView,
  ModelEvaluationView,
  ProjectionCommandView,
  RegionDensityView,
} from '../domain/aggregates/dto.js';
export type {
  AgreementQuery,
  CanonicalEvent,
  CanonicalEventSource,
  DefineMetricInput,
  ErasurePassResult,
  EvaluationCommandResult,
  EvaluationConsentReader,
  IntelligenceJobSettings,
  MetricCommandResult,
  MetricQuery,
  ProjectionCommandResult,
  RebuildProjectionInput,
  RecordModelEvaluationInput,
};

export interface IntelligenceApplicationDeps {
  /** The request pool, for the queries; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /**
   * OD-W9-15: the owner's minimum group size, in people. REQUIRED, so a composition states it: 10
   * on main (`MINIMUM_GROUP_SIZE`); `null` withholds every figure of the evaluation agreement read.
   */
  readonly minimumGroupSize: number | null;
  /**
   * The minimum the metric reads apply to event counts. Absent on main, which is `null`
   * (`EVENT_COUNT_MINIMUM_GROUP_SIZE`; G-INT-002-1 undecided): every metric value is withheld. Only
   * a suite states one, to prove the boundary.
   */
  readonly eventCountMinimumGroupSize?: number | null;
  /**
   * OD-W9-14: the live consent read `RecordModelEvaluation` needs; none by default, so every
   * evaluation record is refused. Only `createIntelligenceWorker` requires one (FIX-INT-004 D-15).
   */
  readonly evaluationConsent?: EvaluationConsentReader;
  /** FIX-INT-004 D-15: the transactional outbox; a command that announces an event needs it. */
  readonly outbox?: Outbox;
  /** FIX-INT-004 D-6: the rebuild job's source. */
  readonly eventSource?: CanonicalEventSource;
  /** The actor registry (ADR-0012 R4); the platform's by default. A suite passes its own. */
  readonly systemActors?: SystemActorRegistry;
  readonly clock?: () => Date;
}

export interface IntelligenceApplication {
  readonly commands: {
    /** Staff: the next definition version from the metric list, audited (a power action route). */
    readonly defineMetric: (
      tx: Transaction,
      input: DefineMetricInput,
    ) => Promise<MetricCommandResult>;
    /** Staff: mark stale if current, start the rebuild and clear the derived rows; audited. */
    readonly rebuildProjection: (
      tx: Transaction,
      input: RebuildProjectionInput,
    ) => Promise<ProjectionCommandResult>;
    /** System only (FIX-INT-004): one evaluation stage, consent read live first (OD-W9-14). */
    readonly recordModelEvaluation: (
      tx: Transaction,
      input: RecordModelEvaluationInput,
    ) => Promise<EvaluationCommandResult>;
  };
  /** Each query runs in its own transaction on the composition database. */
  readonly queries: {
    readonly getMetric: (metricKey: string, query?: MetricQuery) => Promise<MetricView>;
    readonly getDashboardProjection: (
      projectionKey: string,
      query?: { readonly limit?: number },
    ) => Promise<DashboardProjectionView>;
    readonly getGeoDensity: (metricKey: string, query?: MetricQuery) => Promise<GeoDensityView>;
    /** FIX-MGMT-011 D-2: the metric list and the known projections; no count, rate or density. */
    readonly listAnalyticsCatalog: () => Promise<AnalyticsCatalogView>;
    /** Audited: the viewer is recorded (a person-linked record, OD-W9-14). */
    readonly getModelEvaluation: (
      viewer: unknown,
      evaluationId: string,
    ) => Promise<ModelEvaluationView>;
    /** FIX-INT-006: counts of one exact version set, each withheld under the minimum group size. */
    readonly getModelEvaluationAgreement: (
      query: AgreementQuery,
    ) => Promise<ModelEvaluationAgreementView>;
  };
}

function composeIntelligenceRuntime(deps: IntelligenceApplicationDeps): IntelligenceRuntime {
  if (!Object.hasOwn(deps, 'minimumGroupSize') || !isMinimumGroupSize(deps.minimumGroupSize)) {
    throw new TypeError(
      'composeIntelligenceApplication: minimumGroupSize must be null (OD-W9-15 undecided) or a whole number from 1',
    );
  }
  if (
    deps.eventCountMinimumGroupSize !== undefined &&
    !isMinimumGroupSize(deps.eventCountMinimumGroupSize)
  ) {
    throw new TypeError(
      'composeIntelligenceApplication: eventCountMinimumGroupSize must be null (G-INT-002-1 undecided) or a whole number from 1',
    );
  }
  if (deps.evaluationConsent !== undefined && typeof deps.evaluationConsent !== 'function') {
    throw new TypeError('composeIntelligenceApplication: evaluationConsent must be a function');
  }
  if (deps.outbox !== undefined && typeof deps.outbox.append !== 'function') {
    throw new TypeError('composeIntelligenceApplication: outbox must be an Outbox');
  }
  const source = deps.eventSource;
  if (
    source !== undefined &&
    (typeof source.readAfter !== 'function' || typeof source.readNewest !== 'function')
  ) {
    throw new TypeError(
      'composeIntelligenceApplication: eventSource must be a CanonicalEventSource',
    );
  }
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const registry = deps.systemActors;
  return Object.freeze({
    projections: projectionRepository,
    metrics: metricRepository,
    evaluations: evaluationRepository,
    links: evaluationLinkRepository,
    erasures: erasureRepository,
    experiments: experimentRepository,
    outbox: deps.outbox,
    eventSource: source,
    systemActors: registry ?? SYSTEM_ACTORS,
    minimumGroupSize: deps.minimumGroupSize,
    eventCountMinimumGroupSize: deps.eventCountMinimumGroupSize ?? null,
    evaluationConsent: deps.evaluationConsent,
    logger: deps.logger.child({ domain: 'intelligence' }),
    counter: telemetry.counter(INTELLIGENCE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) =>
      recordAuditEvent(tx, input, registry === undefined ? {} : { registry }),
    clock: deps.clock ?? (() => new Date()),
  });
}

export function composeIntelligenceApplication(
  deps: IntelligenceApplicationDeps,
): IntelligenceApplication {
  const runtime = composeIntelligenceRuntime(deps);
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('an Intelligence query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  return Object.freeze({
    commands: Object.freeze({
      defineMetric: (tx: Transaction, input: DefineMetricInput) =>
        defineMetricCommand(runtime, tx, input),
      rebuildProjection: (tx: Transaction, input: RebuildProjectionInput) =>
        rebuildProjectionCommand(runtime, tx, input),
      recordModelEvaluation: (tx: Transaction, input: RecordModelEvaluationInput) =>
        recordModelEvaluationCommand(runtime, tx, input),
    }),
    queries: Object.freeze({
      getMetric: (metricKey: string, query?: MetricQuery) =>
        read((tx) => getMetric(runtime, tx, metricKey, query)),
      getDashboardProjection: (projectionKey: string, query?: { readonly limit?: number }) =>
        read((tx) => getDashboardProjection(runtime, tx, projectionKey, query)),
      getGeoDensity: (metricKey: string, query?: MetricQuery) =>
        read((tx) => getGeoDensity(runtime, tx, metricKey, query)),
      listAnalyticsCatalog: () => read((tx) => listAnalyticsCatalog(runtime, tx)),
      getModelEvaluation: (viewer: unknown, evaluationId: string) => {
        const actor = userActor(viewer, 'GetModelEvaluation');
        return read((tx) => getModelEvaluation(runtime, tx, actor, evaluationId));
      },
      getModelEvaluationAgreement: (query: AgreementQuery) =>
        read((tx) => getModelEvaluationAgreement(runtime, tx, query)),
    }),
  });
}

export interface IntelligenceWorkerOptions extends Omit<
  IntelligenceApplicationDeps,
  'database' | 'outbox' | 'evaluationConsent' | 'eventSource'
> {
  /** The worker's database: the jobs' and the pass's transactions. */
  readonly database: Pick<Database, 'transaction'>;
  /** REQUIRED (D-15): a worker composition cannot drop an event. */
  readonly outbox: Outbox;
  /** REQUIRED (D-15; OD-W9-14): the live Customer & Identity consent read. */
  readonly evaluationConsent: EvaluationConsentReader;
  /** REQUIRED (D-6): the rebuild's source of recorded canonical events. */
  readonly eventSource: CanonicalEventSource;
  /** Validated engineering settings of the two jobs (`validateIntelligenceJobSettings`). */
  readonly jobs: IntelligenceJobSettings;
}

export interface IntelligenceWorker {
  /** `ProjectCanonicalEvents`: the eight projection consumers (D-2). */
  readonly projectionConsumers: readonly EventConsumer[];
  /** `EvaluateModels` (seven) and the consent withdrawal (D-7 to D-12). */
  readonly evaluationConsumers: readonly EventConsumer[];
  /** The four ADR-0017 consumers (D-13). */
  readonly erasureConsumers: readonly EventConsumer[];
  readonly computeMetricsJob: ScheduledJob;
  readonly rebuildProjectionJob: ScheduledJob;
  /** ADR-0017 phase 3, exposed and not scheduled (D-13; the runbook's step). */
  readonly runErasureHardDeletePass: (options: {
    readonly batchSize: number;
  }) => Promise<ErasurePassResult>;
}

/** The Intelligence side of `fixora-worker` (FIX-INT-004 D-15) over one runtime. */
export function createIntelligenceWorker(options: IntelligenceWorkerOptions): IntelligenceWorker {
  for (const required of ['outbox', 'evaluationConsent', 'eventSource'] as const) {
    // a JavaScript caller, or a composition that lost a dependency: found at start, not at a write
    if ((options as Partial<IntelligenceWorkerOptions>)[required] === undefined) {
      throw new TypeError(`createIntelligenceWorker: ${required} is required (FIX-INT-004 D-15)`);
    }
  }
  const runtime = composeIntelligenceRuntime(options);
  const jobDeps = { runtime, database: options.database, settings: options.jobs };
  return Object.freeze({
    projectionConsumers: createProjectionConsumers(runtime),
    evaluationConsumers: createEvaluationConsumers(runtime),
    erasureConsumers: createErasureConsumers(runtime),
    computeMetricsJob: createComputeMetricsJob(jobDeps),
    rebuildProjectionJob: createRebuildProjectionJob(jobDeps),
    runErasureHardDeletePass: (pass: { readonly batchSize: number }) =>
      runErasureHardDeletePass(runtime, options.database, pass),
  });
}
