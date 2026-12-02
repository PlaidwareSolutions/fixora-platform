import type {
  AnalyticsCatalogMetric,
  AnalyticsCatalogResponse,
  AnalyticsDashboardProjectionResponse,
  AnalyticsGeoDensityResponse,
  AnalyticsMetricDefinitionResponse,
  AnalyticsMetricResponse,
  AnalyticsProjectionCommandResponse,
} from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { type AnalyticsRefusal, analyticsRefusalOf } from './refusals';
import { recordedVersion } from './rules';

/**
 * Every call the analytics screens make (FIX-MGMT-011 D-3): six Intelligence staff routes under
 * `/api/v1/manage/analytics`, through the shared command layer. The four reads take no key. Each of
 * the two commands takes one key per submission, reused on a retry of the same body, so a step-up
 * resend is the same request (FIX-API-003); both are staff power actions. No call reads a model
 * evaluation or anything about one person (D-10).
 */

export type AnalyticsResult<T> = CommandResult<T, AnalyticsRefusal>;

export const ANALYTICS_SCOPE = 'analytics';

/** The overview: what is measured, and the newest values of each set of counts that exists. */
export interface AnalyticsView {
  readonly catalog: AnalyticsCatalogResponse;
  readonly boards: readonly AnalyticsDashboardProjectionResponse[];
}

const readCatalog = (deps: CommandDeps): Promise<AnalyticsResult<AnalyticsCatalogResponse>> =>
  readWith(deps, analyticsRefusalOf, (correlationId) =>
    deps.api.call('listAnalyticsCatalog', { correlationId }),
  );

/** The list, then each projection that exists; a projection with no row is not asked for. */
export async function readAnalytics(deps: CommandDeps): Promise<AnalyticsResult<AnalyticsView>> {
  const catalog = await readCatalog(deps);
  if (!catalog.ok) return catalog;
  const boards: AnalyticsDashboardProjectionResponse[] = [];
  for (const projection of catalog.data.projections) {
    if (projection.state === null) continue;
    const board = await readWith(deps, analyticsRefusalOf, (correlationId) =>
      deps.api.call('getAnalyticsDashboardProjection', {
        params: { projectionKey: projection.projection_key },
        query: {},
        correlationId,
      }),
    );
    if (!board.ok) return board;
    boards.push(board.data);
  }
  return { ok: true, data: { catalog: catalog.data, boards }, replayed: false };
}

/**
 * One metric: its entry on the list (undefined when the list does not hold the key) and, only when
 * a version is recorded, its values and its values per service region.
 */
export interface MetricView {
  readonly minimumGroupSize: number | null;
  readonly entry: AnalyticsCatalogMetric | undefined;
  readonly metric: AnalyticsMetricResponse | undefined;
  readonly density: AnalyticsGeoDensityResponse | undefined;
}

export async function readMetric(
  deps: CommandDeps,
  metricKey: string,
): Promise<AnalyticsResult<MetricView>> {
  const catalog = await readCatalog(deps);
  if (!catalog.ok) return catalog;
  const entry = catalog.data.metrics.find((metric) => metric.metric_key === metricKey);
  const base = { minimumGroupSize: catalog.data.minimum_group_size, entry };
  if (entry === undefined || recordedVersion(entry) === undefined) {
    return { ok: true, data: { ...base, metric: undefined, density: undefined }, replayed: false };
  }
  const params = { metricKey };
  const metric = await readWith(deps, analyticsRefusalOf, (correlationId) =>
    deps.api.call('getAnalyticsMetric', { params, query: {}, correlationId }),
  );
  if (!metric.ok) return metric;
  // the regions of the version the values are of, so the two tables never mix two meanings
  const query = { definition_version: metric.data.definition_version };
  const density = await readWith(deps, analyticsRefusalOf, (correlationId) =>
    deps.api.call('getAnalyticsGeoDensity', { params, query, correlationId }),
  );
  if (!density.ok) return density;
  return {
    ok: true,
    data: { ...base, metric: metric.data, density: density.data },
    replayed: false,
  };
}

/**
 * Record the next listed version. `expected_version` is the newest recorded version the screen
 * read, absent only while none is recorded (the server's rule for a first version).
 */
export function defineMetric(
  deps: CommandDeps,
  metricKey: string,
  recorded: number | undefined,
  reason: string,
): Promise<AnalyticsResult<AnalyticsMetricDefinitionResponse>> {
  const body = { ...(recorded === undefined ? {} : { expected_version: recorded }), reason };
  return submit(
    deps,
    analyticsRefusalOf,
    `${ANALYTICS_SCOPE}:define:${metricKey}`,
    body,
    (intent) =>
      deps.api.call('defineAnalyticsMetric', { params: { metricKey }, body, ...keyed(intent) }),
  );
}

/** Start a rebuild of the counts read at `version`. */
export function rebuildProjection(
  deps: CommandDeps,
  projection: { readonly projection_key: string; readonly version: number },
  reason: string,
): Promise<AnalyticsResult<AnalyticsProjectionCommandResponse>> {
  const body = { expected_version: projection.version, reason };
  const params = { projectionKey: projection.projection_key };
  return submit(
    deps,
    analyticsRefusalOf,
    `${ANALYTICS_SCOPE}:rebuild:${projection.projection_key}`,
    body,
    (intent) => deps.api.call('rebuildAnalyticsProjection', { params, body, ...keyed(intent) }),
  );
}
