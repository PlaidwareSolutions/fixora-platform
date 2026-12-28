import {
  CAMPAIGN_APPROVE,
  CAMPAIGN_DRAFT,
  CAMPAIGN_READ,
  CAMPAIGN_RUN,
  GROWTH_APPLICATION_ERRORS,
  GROWTH_ERRORS,
  GROWTH_RULE_ERRORS,
  type GrowthApplication,
  type GrowthPermission,
} from '@fixora/domain-growth/application';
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
 * The Growth staff routes of FIX-GROW-002 (plan D-1, D-9, D-17): the campaign, segment and status
 * routes under `/api/v1/manage/growth`. Every route is a staff route (two factor kinds, the staff
 * session age), authorised on its own key before any transaction opens; OD-W9-06 (founder round 27)
 * gives the keys to `platform_admin` only. Approving (`ScheduleCampaign`) and starting a run are
 * staff power actions (a sign-in within 15 minutes, ADR-0014): each lets a promotional send begin.
 * Every POST is idempotent (FIX-API-003) with the bounded serialization retry; every command on an
 * existing campaign carries `expected_version` (FIX-API-004). The actor is `request.actor`, never a
 * body field, and each new record's id is minted once per handler run (an HTTP replay returns the
 * stored answer). No route reaches a recipient command: those are the system's (FIX-GROW-004).
 * `CreateOffer` and `GetCapacityOpportunity` are not built (OD-W9-08, OD-W9-04).
 */
export interface GrowthRoutesOptions {
  readonly application: GrowthApplication;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...GROWTH_ERRORS, ...GROWTH_APPLICATION_ERRORS, ...GROWTH_RULE_ERRORS].map((d) => [d.code, d]),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`growthRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('GROWTH_REQUEST_INVALID');
const CAMPAIGN_NOT_FOUND = error('GROWTH_CAMPAIGN_NOT_FOUND');
const VERSION_NOT_FOUND = error('GROWTH_CAMPAIGN_VERSION_NOT_FOUND');
const AUDIENCE_NOT_FOUND = error('GROWTH_AUDIENCE_DEFINITION_NOT_FOUND');
const INVALID_TRANSITION = error('GROWTH_INVALID_STATE_TRANSITION');
const PRECONDITION = error('GROWTH_PRECONDITION_NOT_MET');
const VERSION_IMMUTABLE = error('GROWTH_CAMPAIGN_VERSION_IMMUTABLE');
const WRITE_CONFLICT = error('GROWTH_WRITE_CONFLICT');
const WRITE_REJECTED = error('GROWTH_WRITE_REJECTED');
/** The founder-decided rules a version is checked against (OD-W9-04, OD-W9-07, invariant 6). */
const VERSION_RULES = [
  error('GROWTH_CAMPAIGN_TYPE_UNDECIDED'),
  error('GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED'),
  error('GROWTH_SEGMENT_ATTRIBUTE_GATED'),
  error('GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED'),
];

function requestInvalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] }, unknownFields });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const actor = request.actor;
  if (actor?.kind !== 'user')
    throw new Error('a growth route was reached without a registered actor');
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('a growth command was reached without its request transaction');
  }
  return request.transaction;
}

/** A closed body: an object holding only the allowed keys. */
function readBody(body: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (body === undefined || body === null) return Object.freeze({});
  if (typeof body !== 'object' || Array.isArray(body)) throw requestInvalid(['body']);
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((field) => !allowed.includes(field))) throw requestInvalid(['body']);
  return record;
}

/** The staff lists read `limit` and `after` only (FIX-MGMT-010 D-2). */
function pageQuery(request: ApiRequest): { readonly limit: unknown; readonly after: unknown } {
  const keys = [...new Set(request.query.keys())].filter((k) => k !== 'limit' && k !== 'after');
  if (keys.length > 0) throw requestInvalid(keys.sort(), keys);
  return { limit: request.query.get('limit'), after: request.query.get('after') };
}

/** No query parameter is read by any other Growth route. */
function noQuery(request: ApiRequest): void {
  const keys = [...new Set(request.query.keys())];
  if (keys.length > 0) throw requestInvalid(keys.sort(), keys);
}

/** The versioned command's `expected_version`, validated by the pipeline (FIX-API-004). */
function expectedVersionOf(request: ApiRequest): number {
  if (request.expectedVersion === undefined) throw requestInvalid(['expected_version']);
  return request.expectedVersion;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });

export function growthRoutes(options: GrowthRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: GrowthPermission;
    readonly versioned?: boolean;
    /** ADR-0014: a sign-in within 15 minutes (the approval and the run start). */
    readonly power?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}/manage/growth${input.path}`,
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

  /** The errors every staff command on an existing campaign may answer. */
  const campaignCommandErrors = (...extra: readonly ErrorDefinition[]) => [
    REQUEST_INVALID,
    CAMPAIGN_NOT_FOUND,
    VERSION_CONFLICT,
    ...extra,
    WRITE_CONFLICT,
    WRITE_REJECTED,
  ];
  const transitionErrors = [INVALID_TRANSITION, PRECONDITION];

  /** The common fields of a command on an existing campaign. */
  const target = (request: ApiRequest, body: Readonly<Record<string, unknown>>) => ({
    actor: actingUser(request),
    campaignId: pathId(request, 'campaignId', 'campaign_id'),
    expectedVersion: expectedVersionOf(request),
    reason: body.reason,
  });

  return [
    route({
      method: 'POST',
      path: '/campaigns',
      operationId: 'createCampaign',
      permission: CAMPAIGN_DRAFT,
      errors: [
        REQUEST_INVALID,
        error('GROWTH_CAMPAIGN_TYPE_UNDECIDED'),
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['campaign_type', 'display_name', 'reason']);
        const result = await commands.createCampaign(transactionOf(request), {
          actor: actingUser(request),
          campaignId: crypto.randomUUID(),
          campaignType: body.campaign_type,
          displayName: body.display_name,
          reason: body.reason,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/campaigns',
      operationId: 'listCampaigns',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => ok(await queries.listCampaigns(pageQuery(request))),
    }),
    route({
      method: 'GET',
      path: '/audiences',
      operationId: 'listAudiences',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => ok(await queries.listAudiences(pageQuery(request))),
    }),
    route({
      method: 'GET',
      path: '/campaigns/:campaignId',
      operationId: 'getCampaign',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, CAMPAIGN_NOT_FOUND],
      handle: async (request) => {
        noQuery(request);
        return ok(await queries.getCampaign(pathId(request, 'campaignId', 'campaign_id')));
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/versions',
      operationId: 'createCampaignVersion',
      permission: CAMPAIGN_DRAFT,
      versioned: true,
      errors: campaignCommandErrors(
        error('GROWTH_CAMPAIGN_NOT_DRAFT'),
        AUDIENCE_NOT_FOUND,
        VERSION_IMMUTABLE,
      ),
      handle: async (request) => {
        const body = readBody(request.body, [
          'audience_definition_id',
          'expected_version',
          'reason',
        ]);
        const result = await commands.createCampaignVersion(transactionOf(request), {
          ...target(request, body),
          campaignVersionId: crypto.randomUUID(),
          triggerId: crypto.randomUUID(),
          audienceDefinitionId: body.audience_definition_id,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/validation',
      operationId: 'validateCampaign',
      permission: CAMPAIGN_DRAFT,
      versioned: true,
      errors: campaignCommandErrors(VERSION_NOT_FOUND, ...transitionErrors, ...VERSION_RULES),
      handle: async (request) => {
        const body = readBody(request.body, ['campaign_version_id', 'expected_version', 'reason']);
        const result = await commands.validateCampaign(transactionOf(request), {
          ...target(request, body),
          campaignVersionId: body.campaign_version_id,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/schedule',
      operationId: 'scheduleCampaign',
      permission: CAMPAIGN_APPROVE,
      versioned: true,
      power: true,
      errors: campaignCommandErrors(
        VERSION_NOT_FOUND,
        ...transitionErrors,
        ...VERSION_RULES,
        error('GROWTH_APPROVER_IS_DRAFTER'),
        error('GROWTH_DRAFTER_UNKNOWN'),
        error('GROWTH_APPROVER_INELIGIBLE'),
        error('GROWTH_PROPOSER_INELIGIBLE'),
        VERSION_IMMUTABLE,
      ),
      handle: async (request) => {
        const body = readBody(request.body, [
          'campaign_version_id',
          'scheduled_for',
          'expected_version',
          'reason',
        ]);
        const result = await commands.scheduleCampaign(transactionOf(request), {
          ...target(request, body),
          campaignVersionId: body.campaign_version_id,
          scheduledFor: body.scheduled_for,
          campaignRunId: crypto.randomUUID(),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/run',
      operationId: 'startCampaignRun',
      permission: CAMPAIGN_RUN,
      versioned: true,
      power: true,
      errors: campaignCommandErrors(...transitionErrors),
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.startCampaignRun(
          transactionOf(request),
          target(request, body),
        );
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/pause',
      operationId: 'pauseCampaign',
      permission: CAMPAIGN_RUN,
      versioned: true,
      errors: campaignCommandErrors(...transitionErrors),
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.pauseCampaign(transactionOf(request), target(request, body));
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/campaigns/:campaignId/completion',
      operationId: 'completeCampaign',
      permission: CAMPAIGN_RUN,
      versioned: true,
      errors: campaignCommandErrors(...transitionErrors),
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.completeCampaign(
          transactionOf(request),
          target(request, body),
        );
        return ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/campaign-runs/:campaignRunId',
      operationId: 'getCampaignRun',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, error('GROWTH_CAMPAIGN_RUN_NOT_FOUND')],
      handle: async (request) => {
        noQuery(request);
        return ok(
          await queries.getCampaignRun(pathId(request, 'campaignRunId', 'campaign_run_id')),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/campaign-recipients/:campaignRecipientId',
      operationId: 'getCampaignRecipientStatus',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, error('GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND')],
      handle: async (request) => {
        noQuery(request);
        return ok(
          await queries.getRecipientStatus(
            pathId(request, 'campaignRecipientId', 'campaign_recipient_id'),
          ),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/campaign-recipients/:campaignRecipientId/attributions',
      operationId: 'getCampaignAttributions',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, error('GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND')],
      handle: async (request) => {
        noQuery(request);
        return ok(
          await queries.getAttribution(
            pathId(request, 'campaignRecipientId', 'campaign_recipient_id'),
          ),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/segments',
      operationId: 'createSegment',
      permission: CAMPAIGN_DRAFT,
      errors: [
        REQUEST_INVALID,
        AUDIENCE_NOT_FOUND,
        error('GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED'),
        error('GROWTH_SEGMENT_ATTRIBUTE_GATED'),
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'audience_definition_id',
          'audience_display_name',
          'attribute',
          'attribute_value',
          'reason',
        ]);
        const result = await commands.createSegment(transactionOf(request), {
          actor: actingUser(request),
          segmentId: crypto.randomUUID(),
          newAudienceDefinitionId: crypto.randomUUID(),
          audienceDefinitionId: body.audience_definition_id,
          audienceDisplayName: body.audience_display_name,
          attribute: body.attribute,
          attributeValue: body.attribute_value,
          reason: body.reason,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/segments/:segmentId',
      operationId: 'getSegment',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, error('GROWTH_SEGMENT_NOT_FOUND')],
      handle: async (request) => {
        noQuery(request);
        return ok(await queries.getSegment(pathId(request, 'segmentId', 'segment_id')));
      },
    }),
    route({
      method: 'GET',
      path: '/lifecycle-states/:userId',
      operationId: 'getLifecycleState',
      permission: CAMPAIGN_READ,
      errors: [REQUEST_INVALID, error('GROWTH_LIFECYCLE_STATE_NOT_FOUND')],
      handle: async (request) => {
        noQuery(request);
        return ok(await queries.getLifecycleState(pathId(request, 'userId', 'user_id')));
      },
    }),
  ];
}
