import {
  ANALYTICS_EVALUATION_READ,
  ANALYTICS_METRIC_DEFINE,
  ANALYTICS_PROJECTION_REBUILD,
  ANALYTICS_READ,
  INTELLIGENCE_APPLICATION_ERRORS,
  INTELLIGENCE_ERRORS,
  INTELLIGENCE_RULE_ERRORS,
  type IntelligenceApplication,
  type IntelligencePermission,
  VALUE_PAGE_LIMIT,
} from '@fixora/domain-intelligence/application';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Intelligence staff routes of FIX-INT-002 (plan section 3, D-10, D-11). Every route is a staff
 * route under `/api/v1/manage/analytics` with the staff session rules (two factor kinds, the staff
 * session age), authorised on its own platform key before any transaction opens; the keys are held
 * by `platform_admin` only (OD-W9-06 shape). No homeowner, technician, contractor or partner route
 * exists. Both commands are staff power actions (OD-W8-24 A). `DefineMetric` since FIX-INT-002
 * (OD-INT-002-01: a definition version changes what every later value means, as a message template
 * version does). `RebuildProjection` since FIX-INT-005 (G-INT-005-3): a rebuild deletes every fact
 * and value and re-derives only what the canonical event source still holds, so history older than
 * the source keeps (30 days, G-INT-004-1) is gone for good. Both POSTs
 * are idempotent (FIX-API-003) with the bounded serialization retry; the rebuild carries
 * `expected_version` (FIX-API-004), and the definition its optional `expected_version` in the body
 * (absent for a first version). The reads are read-only for every domain (invariant 1): every
 * metric value is under the owner's minimum of 10 events, rounded to tens (G-INT-002-1), and the
 * evaluation agreement under the same 10 in homeowners (OD-W9-15). `listAnalyticsCatalog`
 * (FIX-MGMT-011 D-2) lists the metric list and the known projections for the Management screen: it
 * reads no fact or value and so carries no count.
 */
export interface IntelligenceRoutesOptions {
  readonly application: IntelligenceApplication;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** PostgreSQL `integer`. */
const MAX_INTEGER = 2_147_483_647;

const byCode = new Map(
  [...INTELLIGENCE_ERRORS, ...INTELLIGENCE_APPLICATION_ERRORS, ...INTELLIGENCE_RULE_ERRORS].map(
    (d) => [d.code, d],
  ),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`intelligenceRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('INTELLIGENCE_REQUEST_INVALID');
const METRIC_NOT_IN_CATALOG = error('INTELLIGENCE_METRIC_NOT_IN_CATALOG');
const DEFINITION_NOT_FOUND = error('INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND');
const PROJECTION_NOT_FOUND = error('INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
const WRITE_CONFLICT = error('INTELLIGENCE_WRITE_CONFLICT');
const WRITE_REJECTED = error('INTELLIGENCE_WRITE_REJECTED');

function requestInvalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] }, unknownFields });
}

function pathParam(request: ApiRequest, param: string, field: string, pattern: RegExp): string {
  const value = request.params[param];
  if (value === undefined || !pattern.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    throw new Error('an intelligence route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('an intelligence command was reached without its request transaction');
  }
  return request.transaction;
}

/** The query string: only the allowed parameters, each once. */
function readQuery(request: ApiRequest, allowed: readonly string[]): void {
  const keys = [...request.query.keys()];
  const unknown = keys.filter((k) => !allowed.includes(k));
  const repeated = allowed.filter((k) => request.query.getAll(k).length > 1);
  if (unknown.length > 0 || repeated.length > 0) {
    throw requestInvalid([...new Set([...unknown, ...repeated])].sort(), unknown);
  }
}

/** A whole number from 1 to `max`, or undefined when absent. */
function wholeNumber(value: string | null, field: string, max: number): number | undefined {
  if (value === null) return undefined;
  if (!/^[1-9][0-9]{0,9}$/.test(value) || Number(value) > max) throw requestInvalid([field]);
  return Number(value);
}

/** The metric read's optional `definition_version` and `limit`. */
function metricQuery(request: ApiRequest) {
  readQuery(request, ['definition_version', 'limit']);
  const definitionVersion = wholeNumber(
    request.query.get('definition_version'),
    'definition_version',
    MAX_INTEGER,
  );
  const limit = wholeNumber(request.query.get('limit'), 'limit', VALUE_PAGE_LIMIT);
  return {
    ...(definitionVersion === undefined ? {} : { definitionVersion }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** The versioned command's `expected_version`, validated by the pipeline (FIX-API-004). */
function expectedVersionOf(request: ApiRequest): number {
  if (request.expectedVersion === undefined) throw requestInvalid(['expected_version']);
  return request.expectedVersion;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });

export function intelligenceRoutes(options: IntelligenceRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: IntelligencePermission;
    readonly versioned?: boolean;
    /** OD-W8-24 A: a sign-in within 15 minutes (OD-INT-002-01, G-INT-005-3). */
    readonly power?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}/manage/analytics${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST'
        ? {
            body: 'json' as const,
            idempotency: 'required' as const,
            serializationRetries: 2,
            ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
          }
        : {}),
      access: staffAccess(Object.freeze({ permission: input.permission.permission }), {
        powerAction: input.power === true,
      }),
      errors: input.errors,
      handle: input.handle,
    });
  }

  const metricKeyOf = (request: ApiRequest) => pathParam(request, 'metricKey', 'metric_key', CODE);
  const projectionKeyOf = (request: ApiRequest) =>
    pathParam(request, 'projectionKey', 'projection_key', CODE);

  return [
    route({
      method: 'GET',
      path: '/catalog',
      operationId: 'listAnalyticsCatalog',
      permission: ANALYTICS_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        readQuery(request, []);
        return ok(await queries.listAnalyticsCatalog());
      },
    }),
    route({
      method: 'GET',
      path: '/metrics/:metricKey',
      operationId: 'getAnalyticsMetric',
      permission: ANALYTICS_READ,
      errors: [REQUEST_INVALID, METRIC_NOT_IN_CATALOG, DEFINITION_NOT_FOUND],
      handle: async (request) => {
        const metricKey = metricKeyOf(request);
        return ok(await queries.getMetric(metricKey, metricQuery(request)));
      },
    }),
    route({
      method: 'GET',
      path: '/metrics/:metricKey/geo-density',
      operationId: 'getAnalyticsGeoDensity',
      permission: ANALYTICS_READ,
      errors: [REQUEST_INVALID, METRIC_NOT_IN_CATALOG, DEFINITION_NOT_FOUND],
      handle: async (request) => {
        const metricKey = metricKeyOf(request);
        return ok(await queries.getGeoDensity(metricKey, metricQuery(request)));
      },
    }),
    route({
      method: 'POST',
      path: '/metrics/:metricKey/versions',
      operationId: 'defineAnalyticsMetric',
      permission: ANALYTICS_METRIC_DEFINE,
      power: true,
      errors: [
        REQUEST_INVALID,
        METRIC_NOT_IN_CATALOG,
        error('INTELLIGENCE_METRIC_UP_TO_DATE'),
        VERSION_CONFLICT,
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const metricKey = metricKeyOf(request);
        const result = await commands.defineMetric(transactionOf(request), {
          actor: actingUser(request),
          metricKey,
          body: request.body,
          definitionId: crypto.randomUUID(),
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/projections/:projectionKey',
      operationId: 'getAnalyticsDashboardProjection',
      permission: ANALYTICS_READ,
      errors: [REQUEST_INVALID, PROJECTION_NOT_FOUND],
      handle: async (request) => {
        const projectionKey = projectionKeyOf(request);
        readQuery(request, ['limit']);
        const limit = wholeNumber(request.query.get('limit'), 'limit', VALUE_PAGE_LIMIT);
        return ok(
          await queries.getDashboardProjection(projectionKey, limit === undefined ? {} : { limit }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/projections/:projectionKey/rebuild',
      operationId: 'rebuildAnalyticsProjection',
      permission: ANALYTICS_PROJECTION_REBUILD,
      versioned: true,
      power: true,
      errors: [
        REQUEST_INVALID,
        PROJECTION_NOT_FOUND,
        VERSION_CONFLICT,
        error('INTELLIGENCE_INVALID_STATE_TRANSITION'),
        error('INTELLIGENCE_PROJECTION_NOT_REBUILDING'),
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const projectionKey = projectionKeyOf(request);
        const result = await commands.rebuildProjection(transactionOf(request), {
          actor: actingUser(request),
          projectionKey,
          expectedVersion: expectedVersionOf(request),
          body: request.body,
        });
        return ok(result.data);
      },
    }),
    // FIX-INT-006: an aggregate of one exact version set, on the aggregate key (it returns no
    // person, case or record id); its own path, so it is never read as an evaluation id
    route({
      method: 'GET',
      path: '/model-evaluation-agreement',
      operationId: 'getModelEvaluationAgreement',
      permission: ANALYTICS_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const names = ['model_version_id', 'prompt_version_id', 'rule_version_id'] as const;
        readQuery(request, names);
        const [modelVersionId, promptVersionId, ruleVersionId] = names.map((name) =>
          request.query.get(name),
        );
        const invalid = names.filter((name) => !UUID.test(request.query.get(name) ?? ''));
        if (invalid.length > 0) throw requestInvalid(invalid);
        return ok(
          await queries.getModelEvaluationAgreement({
            modelVersionId,
            promptVersionId,
            ruleVersionId,
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/model-evaluations/:evaluationId',
      operationId: 'getModelEvaluation',
      permission: ANALYTICS_EVALUATION_READ,
      errors: [REQUEST_INVALID, error('INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND')],
      handle: async (request) => {
        const evaluationId = pathParam(request, 'evaluationId', 'evaluation_id', UUID);
        readQuery(request, []);
        return ok(await queries.getModelEvaluation(actingUser(request), evaluationId));
      },
    }),
  ];
}
