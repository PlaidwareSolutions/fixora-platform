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
import { type Logger, NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';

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
  type MetricQuery,
  getDashboardProjection,
  getGeoDensity,
  getMetric,
  getModelEvaluation,
} from '../application/queries/queries.js';
import type {
  DashboardProjectionView,
  GeoDensityView,
  MetricView,
  ModelEvaluationView,
} from '../domain/aggregates/dto.js';
import { isMinimumGroupSize } from '../domain/value-objects/suppression.js';
import {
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
export { MINIMUM_GROUP_SIZE, WITHHELD_REASONS } from '../domain/value-objects/suppression.js';
export type { DisplayedValue, WithheldReason } from '../domain/value-objects/suppression.js';
export { VALUE_PAGE_DEFAULT, VALUE_PAGE_LIMIT } from '../application/queries/queries.js';
export { MAX_REASON_LENGTH } from '../application/commands/runtime.js';
export type {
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
  ModelEvaluationView,
  ProjectionCommandView,
  RegionDensityView,
} from '../domain/aggregates/dto.js';
export type {
  DefineMetricInput,
  EvaluationCommandResult,
  EvaluationConsentReader,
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
   * OD-W9-15: the owner's minimum group size. REQUIRED, so a composition states it: `null` on main
   * (`MINIMUM_GROUP_SIZE`), and every count, rate and density is withheld until the owner names it.
   */
  readonly minimumGroupSize: number | null;
  /**
   * OD-W9-14: the live consent read `RecordModelEvaluation` needs; none by default, so every
   * evaluation record is refused until FIX-INT-004 binds the Customer & Identity read.
   */
  readonly evaluationConsent?: EvaluationConsentReader;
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
    /** Audited: the viewer is recorded (a person-linked record, OD-W9-14). */
    readonly getModelEvaluation: (
      viewer: unknown,
      evaluationId: string,
    ) => Promise<ModelEvaluationView>;
  };
}

export function composeIntelligenceApplication(
  deps: IntelligenceApplicationDeps,
): IntelligenceApplication {
  if (!Object.hasOwn(deps, 'minimumGroupSize') || !isMinimumGroupSize(deps.minimumGroupSize)) {
    throw new TypeError(
      'composeIntelligenceApplication: minimumGroupSize must be null (OD-W9-15 undecided) or a whole number from 1',
    );
  }
  if (deps.evaluationConsent !== undefined && typeof deps.evaluationConsent !== 'function') {
    throw new TypeError('composeIntelligenceApplication: evaluationConsent must be a function');
  }
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const runtime: IntelligenceRuntime = Object.freeze({
    projections: projectionRepository,
    metrics: metricRepository,
    evaluations: evaluationRepository,
    minimumGroupSize: deps.minimumGroupSize,
    evaluationConsent: deps.evaluationConsent,
    logger: deps.logger.child({ domain: 'intelligence' }),
    counter: telemetry.counter(INTELLIGENCE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    clock: deps.clock ?? (() => new Date()),
  });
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
      getModelEvaluation: (viewer: unknown, evaluationId: string) => {
        const actor = userActor(viewer, 'GetModelEvaluation');
        return read((tx) => getModelEvaluation(runtime, tx, actor, evaluationId));
      },
    }),
  });
}
