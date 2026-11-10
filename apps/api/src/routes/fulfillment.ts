import {
  type FulfillmentApplication,
  type FulfillmentPermission,
  BOOKABLE_CASE_STATUSES,
  CANCEL_REASONS_PROVISIONAL,
  DISPATCH_ESCALATE,
  DISPATCH_EXCEPTION_READ,
  DISPATCH_MATCH,
  FULFILLMENT_APPLICATION_ERRORS,
  FULFILLMENT_ERRORS,
  FULFILLMENT_RULE_ERRORS,
  SERVICE_REQUEST_CANCEL,
  SERVICE_REQUEST_CREATE,
  SERVICE_REQUEST_READ,
} from '@fixora/domain-marketplace-fulfillment/application';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Marketplace Fulfillment routes of FIX-FUL-002 Part A (plan sections 10 and 12; ADR-0011 S4,
 * S5). Every route declares `access`, authorised before any transaction opens. Homeowner routes carry
 * property-typed permissions; the dispatch routes are staff routes under `/api/v1/manage` with the
 * staff session rules (H-S1 wrapper; NOT a power action: lead ruling 15). Every `POST` is
 * idempotent (FIX-API-003) and opts in to the bounded serialization retry; each handler run uses a
 * fresh `operationId`, so an HTTP replay never reaches a command. The actor is `request.actor`, never
 * a body field. An unknown request answers the same 403 as a request of another household (the
 * withheld-key precedent): the resource function resolves an unknown id to a resource that exists
 * for nobody. `GET /service-requests` (the requester's own list) is FIX-HO-009's route; the query
 * exists here.
 */
export interface FulfillmentRoutesOptions {
  readonly application: FulfillmentApplication;
  /** Built by the bootstrap over Diagnosis (S4): the case's property and status; `undefined` when unknown. */
  readonly diagnosisCase: (
    caseId: string,
  ) => Promise<{ readonly propertyId: string; readonly status: string } | undefined>;
  /** Built by the bootstrap over Home Intelligence (S4): the property's area and geography scope. */
  readonly propertyArea: (propertyId: string) => Promise<
    | {
        readonly serviceRegionId: string | null;
        readonly postalCode: string | null;
        readonly scope: unknown;
        readonly archived: boolean;
      }
    | undefined
  >;
  /** The PE-3 geography scope of a service region (S4); the global scope when it has none. */
  readonly scopeOfRegion: (serviceRegionId: string | null) => Promise<unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const byCode = new Map(
  [...FULFILLMENT_ERRORS, ...FULFILLMENT_RULE_ERRORS, ...FULFILLMENT_APPLICATION_ERRORS].map(
    (definition) => [definition.code, definition],
  ),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`fulfillmentRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('FULFILLMENT_REQUEST_INVALID');
const NOT_FOUND = error('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');

const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  NOT_FOUND,
  VERSION_CONFLICT,
  error('FULFILLMENT_INVALID_STATE_TRANSITION'),
  error('FULFILLMENT_PRECONDITION_NOT_MET'),
  error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
  error('FULFILLMENT_OPEN_OFFER_EXISTS'),
  error('FULFILLMENT_IDEMPOTENCY_MISMATCH'),
  error('FULFILLMENT_WRITE_CONFLICT'),
  error('FULFILLMENT_WRITE_REJECTED'),
]);

function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    throw new Error('a fulfillment route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('a fulfillment command was reached without its request transaction');
  }
  return request.transaction;
}

/** A closed body: absent or `{}` is empty; any other shape or an unknown key is refused. */
function readBody(body: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (body === undefined || body === null) return Object.freeze({});
  if (typeof body !== 'object' || Array.isArray(body)) throw requestInvalid(['body']);
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((field) => !allowed.includes(field))) throw requestInvalid(['body']);
  return record;
}

function instant(value: unknown, field: string): Date {
  if (typeof value !== 'string' || !INSTANT.test(value)) throw requestInvalid([field]);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw requestInvalid([field]);
  return date;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });

type Holder = FulfillmentPermission;
function access(declared: Holder, resource?: RouteAccess['resource']): RouteAccess {
  return Object.freeze({
    permission: declared.permission,
    ...(resource === undefined ? {} : { resource }),
  });
}

export function fulfillmentRoutes(options: FulfillmentRoutesOptions): RouteDefinition[] {
  const { application, diagnosisCase, propertyArea, scopeOfRegion } = options;
  const { commands, queries, lookups } = application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: Holder;
    readonly resource?: RouteAccess['resource'];
    readonly staff?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse> | ApiResponse;
  }): RouteDefinition {
    const declared = access(input.permission, input.resource);
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST'
        ? { body: 'json' as const, idempotency: 'required' as const, serializationRetries: 2 }
        : {}),
      access: input.staff === true ? staffAccess(declared) : declared,
      errors: input.errors,
      handle: async (request) => input.handle(request),
    });
  }

  /** `property:<id>` of the request; an unknown request is a resource that exists for nobody (403). */
  async function onRequest(request: ApiRequest): Promise<{ type: string; id: string }> {
    const id = pathId(request, 'requestId', 'request_id');
    const facts = await lookups.requestFacts(id);
    return Object.freeze({ type: 'property', id: facts?.propertyId ?? id });
  }

  const staffCommand = async (request: ApiRequest) => {
    const requestId = pathId(request, 'requestId', 'request_id');
    readBody(request.body, []);
    const facts = await lookups.requestFacts(requestId);
    if (facts === undefined) throw new AppError(NOT_FOUND);
    return {
      actor: actingUser(request),
      operationId: crypto.randomUUID(),
      requestId,
      scope: await scopeOfRegion(facts.serviceRegionId),
    };
  };

  const matchingView = (data: {
    request: unknown;
    routedTo: string;
    reason: string | null;
    admitted: number;
    offer?: unknown;
  }) => ({
    request: data.request,
    routed_to: data.routedTo,
    reason: data.reason,
    admitted: data.admitted,
    ...(data.offer === undefined ? {} : { offer: data.offer }),
  });

  return [
    route({
      method: 'POST',
      path: '/service-requests',
      operationId: 'createServiceRequest',
      permission: SERVICE_REQUEST_CREATE,
      resource: (request) => {
        const body = request.body;
        const id =
          typeof body === 'object' && body !== null
            ? (body as Record<string, unknown>).property_id
            : undefined;
        if (typeof id !== 'string' || !UUID.test(id)) throw requestInvalid(['property_id']);
        return Object.freeze({ type: 'property', id });
      },
      errors: [
        ...COMMAND_ERRORS,
        error('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'),
        error('FULFILLMENT_TRADE_NOT_BOOKABLE'),
        error('FULFILLMENT_URGENCY_NOT_SUPPORTED'),
        error('FULFILLMENT_WINDOWS_INVALID'),
        error('FULFILLMENT_POLICY_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'property_id',
          'diagnostic_case_id',
          'trade_code',
          'urgency',
          'availability_windows',
        ]);
        const propertyId = body.property_id;
        const caseId = body.diagnostic_case_id;
        if (typeof propertyId !== 'string' || !UUID.test(propertyId)) {
          throw requestInvalid(['property_id']);
        }
        if (typeof caseId !== 'string' || !UUID.test(caseId)) {
          throw requestInvalid(['diagnostic_case_id']);
        }
        if (typeof body.trade_code !== 'string') throw requestInvalid(['trade_code']);
        if (typeof body.urgency !== 'string') throw requestInvalid(['urgency']);
        const rawWindows = body.availability_windows;
        if (!Array.isArray(rawWindows)) throw requestInvalid(['availability_windows']);
        const windows = rawWindows.map((raw: unknown, index) => {
          const w = readBody(raw, ['starts_at', 'ends_at']);
          const where = `availability_windows[${String(index)}]`;
          return {
            startsAt: instant(w.starts_at, `${where}.starts_at`),
            endsAt: instant(w.ends_at, `${where}.ends_at`),
          };
        });
        // the case must be of this property and in a state that awaits the customer (S4)
        const found = await diagnosisCase(caseId);
        if (found?.propertyId !== propertyId) throw new AppError(NOT_FOUND);
        if (!BOOKABLE_CASE_STATUSES.includes(found.status)) {
          throw new AppError(error('FULFILLMENT_TRADE_NOT_BOOKABLE'));
        }
        const area = await propertyArea(propertyId);
        if (area === undefined || area.archived) throw new AppError(NOT_FOUND);
        const created = await commands.createServiceRequest(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          propertyId,
          diagnosis: { caseId, status: found.status, tradeCode: body.trade_code },
          urgency: body.urgency,
          windows,
          serviceRegionId: area.serviceRegionId,
          postalCode: area.postalCode,
          scope: area.scope,
        });
        return { status: 201, data: created.data as unknown as JsonValue };
      },
    }),
    route({
      method: 'GET',
      path: '/service-requests/:requestId',
      operationId: 'getServiceRequest',
      permission: SERVICE_REQUEST_READ,
      resource: onRequest,
      errors: [REQUEST_INVALID, NOT_FOUND],
      handle: async (request) =>
        ok(await queries.getServiceRequest(pathId(request, 'requestId', 'request_id'))),
    }),
    route({
      method: 'POST',
      path: '/service-requests/:requestId/cancel',
      operationId: 'cancelServiceRequest',
      permission: SERVICE_REQUEST_CANCEL,
      resource: onRequest,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const body = readBody(request.body, ['reason_code']);
        if (
          typeof body.reason_code !== 'string' ||
          !(CANCEL_REASONS_PROVISIONAL as readonly string[]).includes(body.reason_code)
        ) {
          throw requestInvalid(['reason_code']);
        }
        const result = await commands.cancelServiceRequest(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId: pathId(request, 'requestId', 'request_id'),
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/dispatch-exceptions',
      operationId: 'listOpenDispatchExceptions',
      permission: DISPATCH_EXCEPTION_READ,
      staff: true,
      errors: [REQUEST_INVALID],
      handle: async () => ok({ exceptions: await queries.listOpenDispatchExceptions() }),
    }),
    route({
      method: 'GET',
      path: '/manage/service-requests/:requestId/candidates',
      operationId: 'getMatchCandidates',
      permission: DISPATCH_EXCEPTION_READ,
      staff: true,
      errors: [REQUEST_INVALID, NOT_FOUND],
      handle: async (request) =>
        ok({
          candidates: await queries.getMatchCandidates(pathId(request, 'requestId', 'request_id')),
        }),
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/start-matching',
      operationId: 'startMatching',
      permission: DISPATCH_MATCH,
      staff: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const input = await staffCommand(request);
        const result = await commands.startMatching(transactionOf(request), {
          actor: input.actor,
          operationId: input.operationId,
          requestId: input.requestId,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/generate-candidates',
      operationId: 'generateMatchCandidates',
      permission: DISPATCH_MATCH,
      staff: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const result = await commands.generateMatchCandidates(
          transactionOf(request),
          await staffCommand(request),
        );
        return ok(matchingView(result.data));
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/offer',
      operationId: 'offerJob',
      permission: DISPATCH_MATCH,
      staff: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const result = await commands.offerJob(transactionOf(request), await staffCommand(request));
        return ok(matchingView(result.data));
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/escalate',
      operationId: 'escalateManualDispatch',
      permission: DISPATCH_ESCALATE,
      staff: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['reason_code']);
        if (typeof body.reason_code !== 'string') throw requestInvalid(['reason_code']);
        const result = await commands.escalateManualDispatch(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
  ];
}
