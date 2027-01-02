import {
  type FulfillmentApplication,
  type FulfillmentPermission,
  APPOINTMENT_CANCEL,
  APPOINTMENT_RESCHEDULE,
  type AppointmentSide,
  type AssignmentWork,
  BOOKABLE_CASE_STATUSES,
  MAX_KNOWN_REQUESTS,
  CANCEL_REASONS_PROVISIONAL,
  DISPATCH_ASSIGN,
  DISPATCH_ESCALATE,
  DISPATCH_EXCEPTION_READ,
  DISPATCH_MATCH,
  FULFILLMENT_APPLICATION_ERRORS,
  FULFILLMENT_ERRORS,
  FULFILLMENT_RULE_ERRORS,
  JOB_OFFER_READ,
  JOB_OFFER_RESPOND,
  SERVICE_REQUEST_CANCEL,
  SERVICE_REQUEST_CREATE,
  SERVICE_REQUEST_READ,
  TECHNICIAN_APPOINTMENT_CANCEL,
  TECHNICIAN_APPOINTMENT_PROGRESS,
  TECHNICIAN_APPOINTMENT_READ,
  TECHNICIAN_APPOINTMENT_RESCHEDULE,
  TECHNICIAN_APPOINTMENT_SCHEDULE,
  TECHNICIAN_DIAGNOSTIC_BRIEF_READ,
  TECHNICIAN_LOCATION_UPDATE,
  type TechnicianRowScope,
  VISIT_ACTION_PERMISSIONS,
  type VisitAction,
  type VisitSide,
} from '@fixora/domain-marketplace-fulfillment/application';
import { AUTH_FORBIDDEN, type AuthorizationResource, authorize } from '@fixora/platform-auth';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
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
import type { BriefMediaResult, TechnicianBriefReaders } from './technician-brief-types.js';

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
  /**
   * Built by the bootstrap over Diagnosis (S4; `readBookingCase` on the decision pool, FIX-DIAG-010):
   * the case's status and the bookable trade the reviewer gave its published result (`null`: none,
   * not bookable); `undefined` when the case is unknown or of another property than the one the
   * caller was authorised on (one answer, decided before any result is read).
   */
  readonly diagnosisCase: (
    caseId: string,
    propertyId: string,
  ) => Promise<
    | {
        readonly propertyId: string;
        readonly status: string;
        readonly tradeCode: string | null;
      }
    | undefined
  >;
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
  /**
   * Built by the bootstrap over Marketplace Supply (S4): the contractor a technician row belongs to,
   * `undefined` when unknown. A technician route is authorised in the contractor of the RESOURCE's
   * technician row (offer, appointment or active assignment: resolve, then authorize), never of a
   * body or a "single technician of the user" (a user may work for several companies).
   */
  readonly contractorOfTechnician: (technicianId: string) => Promise<string | undefined>;
  /** The contractors of the user's working technician rows, for the routes with no single resource. */
  readonly contractorsOfUser: (userId: string) => Promise<readonly string[]>;
  /**
   * The user's technician rows whose Supply status is exactly ACTIVE (FIX-TECH-006 M1). The brief is a
   * privacy read and refuses a SUSPENDED technician until the founder's suspended-but-assigned rule
   * decides otherwise; the shared `requireOwnTechnician` (ACTIVE or SUSPENDED) is not changed.
   */
  readonly activeTechnicianIdsOfUser: (userId: string) => Promise<readonly string[]>;
  /** Built by the bootstrap over Diagnosis and Home Intelligence (S4, R1): the technician diagnostic brief. */
  readonly technicianBrief: TechnicianBriefReaders;
  /**
   * Built by the bootstrap over Service Execution (S4), on the decision pool: how far the work of these
   * requests is (G-FUL-002-1). Fulfillment declares no port to Service Execution, which reads
   * Fulfillment already, so the route reads the fact and hands it over. A rejection: not readable.
   */
  readonly workOfRequests: (requestIds: readonly string[]) => Promise<readonly AssignmentWork[]>;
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
/** The page bound of the technician's job list (input hygiene, the domain's `LIST_LIMIT`). */
const MAX_PAGE = 50;

function pageLimit(value: string | null): number {
  if (value === null) return MAX_PAGE;
  if (!/^[0-9]{1,3}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit < 1 || limit > MAX_PAGE) throw requestInvalid(['limit']);
  return limit;
}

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
  const {
    application,
    diagnosisCase,
    propertyArea,
    contractorOfTechnician,
    contractorsOfUser,
    activeTechnicianIdsOfUser,
    technicianBrief,
    workOfRequests,
  } = options;
  const { commands, queries, lookups } = application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: Holder;
    readonly resource?: RouteAccess['resource'];
    readonly staff?: boolean;
    /** A staff power action: a sign-in within 15 minutes as well (FIX-FUL-008 D-4). */
    readonly power?: boolean;
    /** The body carries `expected_version`, validated by the pipeline (FIX-API-004). */
    readonly versioned?: boolean;
    /**
     * A technician route: authorised in the contractor of the resource's technician row (`offer`,
     * `appointment`, `request`: the active assignment's) or, with no single resource, the user's first
     * working row (`self`). It declares no session
     * age: ADR-0014's technician rule (12 hours) is declared by the `technician.self.*` surface only, and
     * extending it to these routes is the lead's call (recorded in plan Appendix F).
     */
    readonly technician?:
      | 'offer'
      | 'appointment'
      | 'request'
      | 'assigned'
      | 'own-appointment'
      | 'active-appointment'
      | 'self';
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse> | ApiResponse;
  }): RouteDefinition {
    const declared: RouteAccess =
      input.technician !== undefined
        ? Object.freeze({
            ...access(input.permission, input.resource),
            organization: organizationOf(input.technician, input.permission),
          })
        : access(input.permission, input.resource);
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST'
        ? { body: 'json' as const, idempotency: 'required' as const, serializationRetries: 2 }
        : {}),
      ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
      access:
        input.staff === true
          ? staffAccess(declared, { powerAction: input.power === true })
          : declared,
      errors: input.errors,
      handle: async (request) => input.handle(request),
    });
  }

  /**
   * The brief's one assignment proof (FIX-TECH-006 M1): the caller holds the live assignment
   * (`getAssignment`, own transaction) AND the assignee's Supply row is ACTIVE. A suspended or
   * removed technician, an unknown request and every other non-assignee answer the same
   * `FULFILLMENT_ACTOR_NOT_PERMITTED` (no oracle). Returns the assignee's technician id.
   */
  async function proveActiveAssignee(userId: string, requestId: string): Promise<string> {
    await queries.getAssignment(userId, requestId);
    const technicianId = await lookups.technicianOfRequest(requestId);
    if (technicianId === undefined) throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
    await requireActiveRow(userId, technicianId);
    return technicianId;
  }

  /**
   * The brief's standing proof, the one place the routes ask it (FIX-FUL-008 review m1): the caller's
   * technician row is among the rows Supply reports `ACTIVE` (`activeTechnicianIdsOf`, the function
   * the composition also hands the domain's identity port, so the status test exists once). Not
   * active: the one `FULFILLMENT_ACTOR_NOT_PERMITTED`; Supply unreadable: the typed, retryable
   * `FULFILLMENT_PORT_UNAVAILABLE`, as the commands answer (never a pass, never a 500).
   */
  async function requireActiveRow(userId: string, technicianId: string): Promise<void> {
    let active: readonly string[];
    try {
      active = await activeTechnicianIdsOfUser(userId);
    } catch {
      throw new AppError(error('FULFILLMENT_PORT_UNAVAILABLE'));
    }
    if (!active.includes(technicianId)) {
      throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
    }
  }

  /**
   * The organization of a technician route, resolved from the resource (resolve-then-authorize, the
   * shape of the property-typed routes). An unknown resource resolves to nothing, so it is denied like
   * another company's.
   */
  /**
   * FIX-FUL-007 review M3: one authorizer answer per (permission, target) per HTTP request. The
   * progress taps share one permission, and the list scope, the `self` gate and the action words ask
   * the same organization: each is asked once. A deny is `false`; an outage propagates.
   */
  const answered = new WeakMap<ApiRequest, Map<string, Promise<boolean>>>();
  function holds(
    request: ApiRequest,
    permission: FulfillmentPermission,
    target: { readonly resource: AuthorizationResource } | { readonly organizationId: string },
  ): Promise<boolean> {
    let cache = answered.get(request);
    if (cache === undefined) {
      cache = new Map();
      answered.set(request, cache);
    }
    const key = `${permission.permission.key}|${JSON.stringify(target)}`;
    let answer = cache.get(key);
    if (answer === undefined) {
      answer = authorize(
        { principal: request.principal, permission: permission.permission, ...target },
        { authorizer: request.authorizer },
      ).then(
        () => true,
        (failure: unknown) => {
          if (isAppError(failure) && failure.code === AUTH_FORBIDDEN.code) return false;
          throw failure;
        },
      );
      cache.set(key, answer);
    }
    return answer;
  }

  /**
   * FIX-FUL-007 (plan section 2): the visit actions whose route permission the caller holds on the
   * resource, asked of the authorizer now, so the allowance never lists a word the action's route
   * would refuse.
   */
  async function heldActions(
    request: ApiRequest,
    side: VisitSide,
    target: { readonly resource: AuthorizationResource } | { readonly organizationId: string },
  ): Promise<ReadonlySet<VisitAction>> {
    const held = new Set<VisitAction>();
    for (const [action, holder] of Object.entries(VISIT_ACTION_PERMISSIONS[side])) {
      if (await holds(request, holder, target)) held.add(action as VisitAction);
    }
    return held;
  }

  /**
   * FIX-FUL-007 D-8 and review M1: the organizations of a technician list. For each of the caller's
   * technician rows, the row's contractor (Supply confirms it) must authorise the list's own read
   * permission for the caller, else the row is left out; with `actions`, the visit-action permissions
   * held there come with it. One authorizer round per contractor, all before the read transaction.
   */
  function technicianRowScope(
    request: ApiRequest,
    read: FulfillmentPermission,
    actions: boolean,
  ): TechnicianRowScope {
    const none: ReadonlySet<VisitAction> = new Set<VisitAction>();
    return async (technicianId) => {
      const organizationId = await contractorOfTechnician(technicianId);
      if (organizationId === undefined) return undefined;
      if (!(await holds(request, read, { organizationId }))) return undefined;
      return actions ? heldActions(request, 'TECHNICIAN', { organizationId }) : none;
    };
  }

  /** FIX-FUL-007 review M3: the assignee the `own-appointment` gate proved, so the handler does not prove again. */
  const provedAssignee = new WeakMap<
    ApiRequest,
    { readonly technicianId: string; readonly organizationId: string | undefined }
  >();

  function organizationOf(
    kind:
      | 'offer'
      | 'appointment'
      | 'request'
      | 'assigned'
      | 'own-appointment'
      | 'active-appointment'
      | 'self',
    permission: FulfillmentPermission,
  ): (request: ApiRequest) => Promise<string | undefined> {
    return async (request) => {
      if (kind === 'active-appointment') {
        // FIX-FUL-008 (founder round 17, GAP-1): the technician's visit commands take the brief's
        // proof BEFORE the organization is named: the caller owns the technician row of the
        // appointment's LIVE assignment (FIX-FUL-007 D-5) AND that row's Supply status is ACTIVE.
        // An unknown visit, a colleague's, another company's, a user who is no technician, the
        // displaced technician and a suspended assignee all answer the one
        // `FULFILLMENT_ACTOR_NOT_PERMITTED`, byte for byte. The command proves both again in its
        // own transaction.
        const actor = request.actor;
        if (actor?.kind !== 'user') return undefined;
        const technicianId = await queries.appointmentAssignee(
          actor.id,
          pathId(request, 'appointmentId', 'appointment_id'),
        );
        await requireActiveRow(actor.id, technicianId);
        return contractorOfTechnician(technicianId);
      }
      if (kind === 'own-appointment') {
        // FIX-FUL-007 D-5: the caller's own appointment of a LIVE assignment is proved BEFORE the
        // organization is named, with the one `FULFILLMENT_ACTOR_NOT_PERMITTED` for an unknown
        // appointment, a colleague's, another company's, a user who is no technician and the
        // displaced technician of an ended assignment: byte-identical bodies, no existence oracle
        const actor = request.actor;
        if (actor?.kind !== 'user') return undefined;
        const technicianId = await queries.appointmentAssignee(
          actor.id,
          pathId(request, 'appointmentId', 'appointment_id'),
        );
        const organizationId = await contractorOfTechnician(technicianId);
        provedAssignee.set(request, { technicianId, organizationId });
        return organizationId;
      }
      if (kind === 'assigned') {
        // FIX-TECH-006: the live assignment is proved BEFORE the organization is named, with the one
        // `FULFILLMENT_ACTOR_NOT_PERMITTED` for every case that is not the caller's own live
        // assignment (unknown request, no live assignment, an ended one, a colleague's, another
        // company's, a user who is no technician): no existence oracle, byte-identical bodies.
        const actor = request.actor;
        if (actor?.kind !== 'user') return undefined;
        const requestId = pathId(request, 'requestId', 'request_id');
        const technicianId = await proveActiveAssignee(actor.id, requestId);
        return contractorOfTechnician(technicianId);
      }
      if (kind === 'self') {
        // FIX-FUL-007 review M1: the first of the caller's organizations that authorises THIS route's
        // permission (not merely the first working row), so a company that withdrew the permission
        // does not refuse the caller a list another company still allows; none: the standard refusal.
        // The handler then reads only the rows of authorised organizations (`technicianRowScope`).
        const actor = request.actor;
        if (actor?.kind !== 'user') return undefined;
        for (const organizationId of new Set(await contractorsOfUser(actor.id))) {
          if (await holds(request, permission, { organizationId })) return organizationId;
        }
        return undefined;
      }
      const technicianId =
        kind === 'offer'
          ? await lookups.technicianOfOffer(pathId(request, 'offerId', 'offer_id'))
          : kind === 'appointment'
            ? await lookups.technicianOfAppointment(
                pathId(request, 'appointmentId', 'appointment_id'),
              )
            : await lookups.technicianOfRequest(pathId(request, 'requestId', 'request_id'));
      return technicianId === undefined ? undefined : contractorOfTechnician(technicianId);
    };
  }

  /** `property:<id>` of the appointment's request; an unknown appointment is a resource that exists for nobody (403). */
  async function onAppointment(request: ApiRequest): Promise<{ type: string; id: string }> {
    const id = pathId(request, 'appointmentId', 'appointment_id');
    const facts = await lookups.appointmentFacts(id);
    return Object.freeze({ type: 'property', id: facts?.propertyId ?? id });
  }

  /** The two instants of a window body; the technician or the homeowner proposes, never both. */
  function windowBody(request: ApiRequest): { readonly startsAt: Date; readonly endsAt: Date } {
    const body = readBody(request.body, ['starts_at', 'ends_at']);
    return {
      startsAt: instant(body.starts_at, 'starts_at'),
      endsAt: instant(body.ends_at, 'ends_at'),
    };
  }

  function reasonBody(request: ApiRequest): string {
    const body = readBody(request.body, ['reason_code']);
    if (
      typeof body.reason_code !== 'string' ||
      !(CANCEL_REASONS_PROVISIONAL as readonly string[]).includes(body.reason_code)
    ) {
      throw requestInvalid(['reason_code']);
    }
    return body.reason_code;
  }

  const PART_B_ERRORS: readonly ErrorDefinition[] = Object.freeze([
    ...COMMAND_ERRORS,
    error('FULFILLMENT_ELIGIBILITY_UNDETERMINED'),
    error('FULFILLMENT_NOT_ELIGIBLE'),
    error('FULFILLMENT_ELIGIBILITY_STALE'),
    error('FULFILLMENT_OFFER_ALREADY_ACCEPTED'),
    error('FULFILLMENT_OFFER_EXPIRED'),
    error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID'),
    error('FULFILLMENT_APPOINTMENT_OVERLAP'),
    error('FULFILLMENT_RESCHEDULE_LIMIT'),
    error('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'),
    error('FULFILLMENT_POLICY_UNAVAILABLE'),
    error('FULFILLMENT_PORT_UNAVAILABLE'),
  ]);

  const appointmentCommand = (request: ApiRequest, side: AppointmentSide) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    appointmentId: pathId(request, 'appointmentId', 'appointment_id'),
    side,
  });

  /** `property:<id>` of the request; an unknown request is a resource that exists for nobody (403). */
  async function onRequest(request: ApiRequest): Promise<{ type: string; id: string }> {
    const id = pathId(request, 'requestId', 'request_id');
    const facts = await lookups.requestFacts(id);
    return Object.freeze({ type: 'property', id: facts?.propertyId ?? id });
  }

  /**
   * FIX-FUL-006 D-6, D-8: the booking reads are property-typed: the property is the query's, and the
   * case is read from Diagnosis only for that property (`readBookingCase`: an unknown case and a case
   * of another property are one answer). An unknown property and another household's answer the same
   * 403 (the authorizer's); an unknown case and another property's case under the caller's own
   * property answer the same empty read (lesson 1).
   */
  /** The two query identifiers of a booking read; a malformed one is the same 400 for every caller. */
  function bookingQuery(request: ApiRequest): {
    readonly propertyId: string;
    readonly caseId: string;
  } {
    const propertyId = request.query.get('property_id');
    const caseId = request.query.get('diagnostic_case_id');
    const fields: string[] = [];
    if (propertyId === null || !UUID.test(propertyId)) fields.push('property_id');
    if (caseId === null || !UUID.test(caseId)) fields.push('diagnostic_case_id');
    if (fields.length > 0 || propertyId === null || caseId === null) throw requestInvalid(fields);
    return { propertyId, caseId };
  }
  const onQueryProperty = (request: ApiRequest): { type: string; id: string } =>
    Object.freeze({ type: 'property', id: bookingQuery(request).propertyId });

  const staffCommand = (request: ApiRequest) => {
    const requestId = pathId(request, 'requestId', 'request_id');
    readBody(request.body, []);
    // the policy scope is the one stored with the request at booking: never re-derived here (F1)
    return { actor: actingUser(request), operationId: crypto.randomUUID(), requestId };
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
    // the contract's `offer` is an optional object, never null: no offer made is no property (FIX-FUL-005 F-3)
    ...(data.offer === undefined || data.offer === null ? {} : { offer: data.offer }),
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
        error('FULFILLMENT_OPEN_REQUEST_EXISTS'),
        error('FULFILLMENT_TRADE_NOT_BOOKABLE'),
        error('FULFILLMENT_URGENCY_NOT_SUPPORTED'),
        error('FULFILLMENT_WINDOWS_INVALID'),
        error('FULFILLMENT_POLICY_UNAVAILABLE'),
        // FIX-FUL-006 review M1: the region's zone source failed (retryable; nothing written)
        error('FULFILLMENT_PORT_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'property_id',
          'diagnostic_case_id',
          'trade_code',
          'urgency',
          'availability_windows',
          'known_request_ids',
        ]);
        const propertyId = body.property_id;
        const caseId = body.diagnostic_case_id;
        if (typeof propertyId !== 'string' || !UUID.test(propertyId)) {
          throw requestInvalid(['property_id']);
        }
        if (typeof caseId !== 'string' || !UUID.test(caseId)) {
          throw requestInvalid(['diagnostic_case_id']);
        }
        // FIX-DIAG-010 (D-9): the trade is the published result's, never the client's. The field is
        // optional and kept for compatibility: when sent it must be that same trade
        if (body.trade_code !== undefined && typeof body.trade_code !== 'string') {
          throw requestInvalid(['trade_code']);
        }
        if (typeof body.urgency !== 'string') throw requestInvalid(['urgency']);
        const rawWindows = body.availability_windows;
        if (!Array.isArray(rawWindows)) throw requestInvalid(['availability_windows']);
        const known = body.known_request_ids === undefined ? [] : body.known_request_ids;
        if (
          !Array.isArray(known) ||
          known.length > MAX_KNOWN_REQUESTS ||
          !known.every((id): id is string => typeof id === 'string' && UUID.test(id))
        ) {
          throw requestInvalid(['known_request_ids']);
        }
        const windows = rawWindows.map((raw: unknown, index) => {
          const w = readBody(raw, ['starts_at', 'ends_at']);
          const where = `availability_windows[${String(index)}]`;
          return {
            startsAt: instant(w.starts_at, `${where}.starts_at`),
            endsAt: instant(w.ends_at, `${where}.ends_at`),
          };
        });
        // the case must be of this property and in a state that awaits the customer (S4)
        const found = await diagnosisCase(caseId, propertyId);
        if (found?.propertyId !== propertyId) throw new AppError(NOT_FOUND);
        if (!BOOKABLE_CASE_STATUSES.includes(found.status)) {
          throw new AppError(error('FULFILLMENT_TRADE_NOT_BOOKABLE'));
        }
        // a result whose reviewer named no trade offers no booking; a client trade that differs from
        // the result's is not what the result offers (A-52)
        const tradeCode = found.tradeCode;
        if (
          tradeCode === null ||
          (body.trade_code !== undefined && body.trade_code !== tradeCode)
        ) {
          throw new AppError(error('FULFILLMENT_TRADE_NOT_BOOKABLE'));
        }
        const area = await propertyArea(propertyId);
        if (area === undefined || area.archived) throw new AppError(NOT_FOUND);
        const created = await commands.createServiceRequest(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          propertyId,
          diagnosis: { caseId, status: found.status, tradeCode },
          urgency: body.urgency,
          windows,
          serviceRegionId: area.serviceRegionId,
          postalCode: area.postalCode,
          scope: area.scope,
          knownRequestIds: known,
        });
        return { status: 201, data: created.data as unknown as JsonValue };
      },
    }),
    route({
      method: 'GET',
      path: '/booking/offer',
      operationId: 'getBookingOffer',
      permission: SERVICE_REQUEST_CREATE,
      resource: onQueryProperty,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        // FIX-FUL-006 D-6: present only when the create command would accept a booking of any one
        // offered block now; otherwise `null`, whatever the reason (no reason is given)
        const { propertyId, caseId } = bookingQuery(request);
        const found = await diagnosisCase(caseId, propertyId);
        if (found === undefined) return ok({ booking_offer: null });
        const area = await propertyArea(propertyId);
        if (area === undefined || area.archived) return ok({ booking_offer: null });
        const offer = await queries.getBookingOffer({
          tradeCode: found.tradeCode,
          scope: area.scope,
          // the zone comes through Fulfillment's declared RegionTimeZonePort (FIX-TECH-020)
          serviceRegionId: area.serviceRegionId,
        });
        return ok({ booking_offer: offer === null ? null : { property_id: propertyId, ...offer } });
      },
    }),
    route({
      method: 'GET',
      path: '/booking/service-requests',
      operationId: 'listCaseServiceRequests',
      permission: SERVICE_REQUEST_READ,
      resource: onQueryProperty,
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        // FIX-FUL-006 D-8 (founder round 20, D-9): the caller's own requests booked from this case
        // on this property
        ok({
          service_requests: await queries.listCaseServiceRequests(
            bookingQuery(request).caseId,
            bookingQuery(request).propertyId,
            actingUser(request).userId,
          ),
        }),
    }),
    route({
      method: 'GET',
      path: '/service-requests/:requestId',
      operationId: 'getServiceRequest',
      permission: SERVICE_REQUEST_READ,
      resource: onRequest,
      errors: [REQUEST_INVALID, NOT_FOUND],
      handle: async (request) => {
        // G-FUL-002-1 step 1b: whether THIS viewer may cancel now; the permission of the cancel route is
        // asked on the resource that route authorises on
        const resource = await onRequest(request);
        const requestId = pathId(request, 'requestId', 'request_id');
        return ok(
          await queries.getServiceRequest(requestId, {
            userId: actingUser(request).userId,
            mayCancel: await holds(request, SERVICE_REQUEST_CANCEL, { resource }),
            readWork: () => workOfRequests([requestId]),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/service-requests/:requestId/cancel',
      operationId: 'cancelServiceRequest',
      permission: SERVICE_REQUEST_CANCEL,
      resource: onRequest,
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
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
          requestId,
          reasonCode: body.reason_code,
          readWork: () => workOfRequests([requestId]),
        });
        return ok(result.data);
      },
    }),
    // G-ID-009-4: "yes, keep looking". A "no" is `cancelServiceRequest`, and who may do that may say this
    route({
      method: 'POST',
      path: '/service-requests/:requestId/homeowner-question/answer',
      operationId: 'answerHomeownerQuestion',
      permission: SERVICE_REQUEST_CANCEL,
      resource: onRequest,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['question_id', 'answer']);
        if (typeof body.question_id !== 'string' || !UUID.test(body.question_id)) {
          throw requestInvalid(['question_id']);
        }
        const result = await commands.answerHomeownerQuestion(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          questionId: body.question_id,
          answer: body.answer,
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
    // FIX-OPSW-006: one request in any state, for the workbench (G-OPSW-006-2)
    route({
      method: 'GET',
      path: '/manage/service-requests/:requestId',
      operationId: 'getDispatchRequest',
      permission: DISPATCH_EXCEPTION_READ,
      staff: true,
      errors: [REQUEST_INVALID, NOT_FOUND],
      handle: async (request) =>
        ok(await queries.getDispatchRequest(pathId(request, 'requestId', 'request_id'))),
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
    // the technicians staff can choose from while the request waits for a person; each page is audited
    route({
      method: 'GET',
      path: '/manage/service-requests/:requestId/technicians',
      operationId: 'listTechniciansForRequest',
      permission: DISPATCH_ASSIGN,
      staff: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND,
        error('FULFILLMENT_ELIGIBILITY_UNDETERMINED'),
        error('FULFILLMENT_PORT_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(
          await queries.listTechniciansForRequest({
            userId: actingUser(request).userId,
            requestId: pathId(request, 'requestId', 'request_id'),
            after,
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/start-matching',
      operationId: 'startMatching',
      permission: DISPATCH_MATCH,
      staff: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const input = staffCommand(request);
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
          staffCommand(request),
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
        const result = await commands.offerJob(transactionOf(request), staffCommand(request));
        return ok(matchingView(result.data));
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/escalate',
      operationId: 'escalateManualDispatch',
      permission: DISPATCH_ESCALATE,
      staff: true,
      // whether the staff member has a tie to the job is read from other domains (retryable)
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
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
    // ---- Part B: homeowner appointment routes (property-typed) ------------------------------------
    route({
      method: 'GET',
      path: '/appointments/:appointmentId',
      operationId: 'getAppointment',
      permission: SERVICE_REQUEST_READ,
      resource: onAppointment,
      errors: [REQUEST_INVALID, error('FULFILLMENT_ACTOR_NOT_PERMITTED')],
      handle: async (request) => {
        // FIX-FUL-007: what THIS viewer may do now, in the homeowner's shape; the permissions are
        // asked on the same property resource the action routes authorise on
        const resource = await onAppointment(request);
        return ok(
          await queries.getAppointment(pathId(request, 'appointmentId', 'appointment_id'), {
            userId: actingUser(request).userId,
            permitted: await heldActions(request, 'HOMEOWNER', { resource }),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/service-requests/:requestId/eta',
      operationId: 'getTechnicianEta',
      permission: SERVICE_REQUEST_READ,
      resource: onRequest,
      errors: [REQUEST_INVALID, NOT_FOUND],
      handle: async (request) =>
        ok(await queries.getTechnicianEta(pathId(request, 'requestId', 'request_id'))),
    }),
    route({
      method: 'POST',
      path: '/appointments/:appointmentId/reschedule',
      operationId: 'rescheduleAppointmentAsHomeowner',
      permission: APPOINTMENT_RESCHEDULE,
      resource: onAppointment,
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const window = windowBody(request);
        const result = await commands.rescheduleAppointment(transactionOf(request), {
          ...appointmentCommand(request, 'HOMEOWNER'),
          windowStartsAt: window.startsAt,
          windowEndsAt: window.endsAt,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/appointments/:appointmentId/cancel',
      operationId: 'cancelAppointmentAsHomeowner',
      permission: APPOINTMENT_CANCEL,
      resource: onAppointment,
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const reasonCode = reasonBody(request);
        const result = await commands.cancelAppointment(transactionOf(request), {
          ...appointmentCommand(request, 'HOMEOWNER'),
          reasonCode,
        });
        return ok(result.data);
      },
    }),
    // ---- Part B: technician routes (organization-typed, the actor's own technician) ----------------
    route({
      method: 'GET',
      path: '/technician/job-offers',
      operationId: 'listMyJobOffers',
      permission: JOB_OFFER_READ,
      technician: 'self',
      errors: [REQUEST_INVALID, error('FULFILLMENT_ACTOR_NOT_PERMITTED')],
      // FIX-FUL-007 review M1: only the offers of organizations that authorise the caller to read them
      handle: async (request) =>
        ok({
          offers: await queries.listMyJobOffers(
            actingUser(request).userId,
            technicianRowScope(request, JOB_OFFER_READ, false),
          ),
        }),
    }),
    route({
      method: 'GET',
      path: '/technician/job-offers/:offerId',
      operationId: 'getJobOffer',
      permission: JOB_OFFER_READ,
      technician: 'offer',
      errors: [REQUEST_INVALID, error('FULFILLMENT_ACTOR_NOT_PERMITTED')],
      handle: async (request) =>
        ok(
          await queries.getJobOffer(
            actingUser(request).userId,
            pathId(request, 'offerId', 'offer_id'),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/technician/job-offers/:offerId/accept',
      operationId: 'acceptJobOffer',
      permission: JOB_OFFER_RESPOND,
      technician: 'offer',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.acceptJobOffer(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          offerId: pathId(request, 'offerId', 'offer_id'),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/job-offers/:offerId/decline',
      operationId: 'declineJobOffer',
      permission: JOB_OFFER_RESPOND,
      technician: 'offer',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.declineJobOffer(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          offerId: pathId(request, 'offerId', 'offer_id'),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/technician/appointments',
      operationId: 'listMyAppointments',
      permission: TECHNICIAN_APPOINTMENT_READ,
      technician: 'self',
      errors: [REQUEST_INVALID, error('FULFILLMENT_ACTOR_NOT_PERMITTED')],
      // FIX-FUL-007 D-8: only the rows of organizations the caller is authorised in, each with the
      // server's words for what the caller may do now
      handle: async (request) =>
        ok({
          appointments: await queries.listMyAppointments(
            actingUser(request).userId,
            technicianRowScope(request, TECHNICIAN_APPOINTMENT_READ, true),
          ),
        }),
    }),
    route({
      method: 'GET',
      path: '/technician/appointments/:appointmentId',
      operationId: 'getTechnicianAppointment',
      permission: TECHNICIAN_APPOINTMENT_READ,
      technician: 'own-appointment',
      errors: [
        REQUEST_INVALID,
        error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
        error('FULFILLMENT_PORT_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const userId = actingUser(request).userId;
        const appointmentId = pathId(request, 'appointmentId', 'appointment_id');
        // proved once, by the organization gate; the read holds that technician row against the live
        // assignment in its own transaction, so an assignment that ended since still refuses
        const proved = provedAssignee.get(request) ?? {
          technicianId: await queries.appointmentAssignee(userId, appointmentId),
          organizationId: undefined,
        };
        const organizationId =
          proved.organizationId ?? (await contractorOfTechnician(proved.technicianId));
        const permitted =
          organizationId === undefined
            ? new Set<VisitAction>()
            : await heldActions(request, 'TECHNICIAN', { organizationId });
        const appointment = await queries.getTechnicianAppointment(
          userId,
          appointmentId,
          permitted,
          proved.technicianId,
        );
        // OD-W4-09: absent unless the switch is on and every rule holds; the reason is never said. The
        // visit does not depend on it: an address that cannot be told now is stated beside the visit
        const disclosure = await queries.discloseCustomer({
          userId,
          appointmentId,
          technicianId: proved.technicianId,
          readWork: (requestId) => workOfRequests([requestId]),
        });
        return ok(
          disclosure === undefined
            ? appointment
            : 'status' in disclosure
              ? { ...appointment, customer_disclosure_status: disclosure.status }
              : { ...appointment, customer_disclosure: disclosure },
        );
      },
    }),
    route({
      method: 'GET',
      path: '/technician/assignments',
      operationId: 'listMyAssignments',
      permission: TECHNICIAN_APPOINTMENT_READ,
      technician: 'self',
      errors: [
        REQUEST_INVALID,
        error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
        error('FULFILLMENT_PORT_UNAVAILABLE'),
      ],
      // FIX-FUL-007 D-7: every live job of the caller, offer-born and staff-assigned, in the
      // organizations the caller is authorised in; one keyset page bounded in SQL
      handle: async (request) => {
        const limit = pageLimit(request.query.get('limit'));
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(
          await queries.listMyAssignments(
            actingUser(request).userId,
            technicianRowScope(request, TECHNICIAN_APPOINTMENT_READ, false),
            {
              limit,
              ...(after === undefined ? {} : { after }),
            },
          ),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/technician/service-requests/:requestId/assignment',
      operationId: 'getAssignment',
      permission: TECHNICIAN_APPOINTMENT_READ,
      technician: 'request',
      errors: [REQUEST_INVALID, error('FULFILLMENT_ACTOR_NOT_PERMITTED')],
      handle: async (request) =>
        ok(
          await queries.getAssignment(
            actingUser(request).userId,
            pathId(request, 'requestId', 'request_id'),
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/technician/service-requests/:requestId/diagnostic-brief',
      operationId: 'getTechnicianDiagnosticBrief',
      permission: TECHNICIAN_DIAGNOSTIC_BRIEF_READ,
      technician: 'assigned',
      errors: [
        REQUEST_INVALID,
        error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
        // FIX-FUL-008 review m1: Supply unreadable during the standing proof
        error('FULFILLMENT_PORT_UNAVAILABLE'),
        ...technicianBrief.errors,
      ],
      handle: async (request) => {
        const userId = actingUser(request).userId;
        const requestId = pathId(request, 'requestId', 'request_id');
        // the route proved the live assignment (and an ACTIVE assignee) and the permission in its
        // contractor; the handler proves both again at read time, right before any data is read (a gap
        // of one request at most). Every non-assigned case answers the one `FULFILLMENT_ACTOR_NOT_PERMITTED`.
        await proveActiveAssignee(userId, requestId);
        const facts = await lookups.requestFacts(requestId);
        if (facts === undefined) throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
        const brief = await technicianBrief.brief(facts.diagnosticCaseId);
        if (brief === undefined) throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
        const stopped = brief.state === 'STOPPED';
        const context = stopped
          ? undefined
          : await technicianBrief.propertyContext(facts.propertyId, brief.equipment_id);
        if (!stopped && context === undefined) {
          throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
        }
        const media: BriefMediaResult = stopped
          ? { state: 'NOT_RELEASED', assets: [] }
          : await technicianBrief.media({
              caseId: facts.diagnosticCaseId,
              userId,
              requestId,
            });
        // no case id, property id, address, household, requester, price or raw code is ever part of it
        return ok({
          state: brief.state,
          label: 'PRELIMINARY',
          technician_confirmed: false,
          request_id: requestId,
          safety: { notice: brief.safety.notice },
          recommendations: brief.recommendations.map((r) => ({
            text: r.text,
            source_type: r.source_type,
            confidence: r.confidence,
          })),
          presentation: brief.presentation,
          scope: null,
          equipment: context?.equipment ?? null,
          area: stopped
            ? { postal_code: null, service_region_id: null }
            : { postal_code: facts.postalCode, service_region_id: facts.serviceRegionId },
          property_context: {
            systems: context?.systems ?? [],
            facts: context?.facts ?? [],
          },
          media: { state: media.state, assets: media.assets },
        });
      },
    }),
    // FIX-SVC-008 D-11: the equipment items a part may name it was fitted to, under the brief's
    // access rule exactly (FIX-TECH-006): the live assignment, an ACTIVE assignee, the brief
    // permission, proved again at read time. G-SVC-008-1 decided 2026-11-29 (founder round 31,
    // option A): every item's id and category key, the systems' categories; nothing else
    route({
      method: 'GET',
      path: '/technician/service-requests/:requestId/equipment',
      operationId: 'listTechnicianPropertyEquipment',
      permission: TECHNICIAN_DIAGNOSTIC_BRIEF_READ,
      technician: 'assigned',
      errors: [
        REQUEST_INVALID,
        error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
        error('FULFILLMENT_PORT_UNAVAILABLE'),
        // the brief read can answer that its result is not ready; the media store is never read here
        ...technicianBrief.errors.filter(
          (definition) => definition.code !== 'DIAGNOSIS_STORAGE_UNAVAILABLE',
        ),
      ],
      handle: async (request) => {
        const userId = actingUser(request).userId;
        const requestId = pathId(request, 'requestId', 'request_id');
        await proveActiveAssignee(userId, requestId);
        const facts = await lookups.requestFacts(requestId);
        if (facts === undefined) throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
        // review MINOR-A: an unknown or stopped case shows no property context, as the brief: the
        // ids only (the record check needs them), no category and no system
        const brief = await technicianBrief.brief(facts.diagnosticCaseId);
        const context = brief !== undefined && brief.state !== 'STOPPED';
        const list = await technicianBrief.equipment(facts.propertyId);
        if (list === undefined) throw new AppError(error('FULFILLMENT_ACTOR_NOT_PERMITTED'));
        // no property id, address, household, requester, model, serial or fact is ever part of it
        return ok({
          request_id: requestId,
          equipment: list.equipment.map((item) => ({
            equipment_id: item.equipment_id,
            category_key: context ? item.category_key : null,
          })),
          systems: context
            ? list.systems.map((system) => ({ category_key: system.category_key }))
            : [],
        });
      },
    }),
    route({
      method: 'POST',
      path: '/technician/service-requests/:requestId/appointment',
      operationId: 'scheduleAppointment',
      permission: TECHNICIAN_APPOINTMENT_SCHEDULE,
      technician: 'assigned',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const window = windowBody(request);
        const result = await commands.scheduleAppointment(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId: pathId(request, 'requestId', 'request_id'),
          windowStartsAt: window.startsAt,
          windowEndsAt: window.endsAt,
        });
        return { status: 201, data: result.data as unknown as JsonValue };
      },
    }),
    route({
      method: 'POST',
      path: '/technician/appointments/:appointmentId/reschedule',
      operationId: 'rescheduleAppointmentAsTechnician',
      permission: TECHNICIAN_APPOINTMENT_RESCHEDULE,
      technician: 'active-appointment',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const window = windowBody(request);
        const result = await commands.rescheduleAppointment(transactionOf(request), {
          ...appointmentCommand(request, 'TECHNICIAN'),
          windowStartsAt: window.startsAt,
          windowEndsAt: window.endsAt,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/appointments/:appointmentId/cancel',
      operationId: 'cancelAppointmentAsTechnician',
      permission: TECHNICIAN_APPOINTMENT_CANCEL,
      technician: 'active-appointment',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const reasonCode = reasonBody(request);
        const result = await commands.cancelAppointment(transactionOf(request), {
          ...appointmentCommand(request, 'TECHNICIAN'),
          reasonCode,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/appointments/:appointmentId/en-route',
      operationId: 'markTechnicianEnRoute',
      permission: TECHNICIAN_APPOINTMENT_PROGRESS,
      technician: 'active-appointment',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.markTechnicianEnRoute(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          appointmentId: pathId(request, 'appointmentId', 'appointment_id'),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/appointments/:appointmentId/arrived',
      operationId: 'markTechnicianArrived',
      permission: TECHNICIAN_APPOINTMENT_PROGRESS,
      technician: 'active-appointment',
      errors: PART_B_ERRORS,
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.markTechnicianArrived(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          appointmentId: pathId(request, 'appointmentId', 'appointment_id'),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/location',
      operationId: 'updateOperationalLocation',
      permission: TECHNICIAN_LOCATION_UPDATE,
      technician: 'self',
      errors: [
        REQUEST_INVALID,
        error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
        error('FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED'),
        error('FULFILLMENT_PORT_UNAVAILABLE'),
      ],
      // the body is never read: capture is refused before any coordinate is looked at (OD-W4-05)
      handle: async (request) =>
        await commands.updateOperationalLocation(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
        }),
    }),
    // ---- Part B: staff dispatch (the H-S1 wrapper) -------------------------------------------------
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/assign',
      operationId: 'assignTechnician',
      permission: DISPATCH_ASSIGN,
      staff: true,
      errors: PART_B_ERRORS,
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['assignee_technician_id']);
        if (
          typeof body.assignee_technician_id !== 'string' ||
          !UUID.test(body.assignee_technician_id)
        ) {
          throw requestInvalid(['assignee_technician_id']);
        }
        const result = await commands.assignTechnician(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          assigneeTechnicianId: body.assignee_technician_id,
        });
        return ok(result.data);
      },
    }),
    // FIX-FUL-008 (founder round 17, GAP-2): the staff takeover of an assigned or scheduled request,
    // one audited edge back to MANUAL_DISPATCH; then `assignTechnician` resolves it. Authorised by
    // the assigner's permission (D-4) and a power action (a sign-in within 15 minutes)
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/take-over',
      operationId: 'takeOverServiceRequest',
      permission: DISPATCH_ASSIGN,
      staff: true,
      power: true,
      versioned: true,
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['expected_version', 'reason_code']);
        const version = request.expectedVersion;
        if (version === undefined) throw requestInvalid(['expected_version']);
        if (
          typeof body.reason_code !== 'string' ||
          !/^[A-Z][A-Z0-9_]{0,63}$/.test(body.reason_code)
        ) {
          throw requestInvalid(['reason_code']);
        }
        const result = await commands.takeOverServiceRequest(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          expectedVersion: version,
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
    // G-FUL-002-1 step 1 (founder direction 2026-12-28, statement 4): a visit under way that only staff
    // can end, before the work starts or after its "stop" was confirmed. Permission and recent sign-in
    // of the takeover; the command itself refuses a person who is not independent of the job
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/end-visit',
      operationId: 'endVisitUnderWay',
      permission: DISPATCH_ASSIGN,
      staff: true,
      power: true,
      versioned: true,
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, [
          'expected_version',
          'next_step',
          'reason_code',
          'work_started_seen',
        ]);
        const version = request.expectedVersion;
        if (version === undefined) throw requestInvalid(['expected_version']);
        const seen = body.work_started_seen;
        if (seen !== undefined && typeof seen !== 'boolean') {
          throw requestInvalid(['work_started_seen']);
        }
        if (body.next_step !== 'REPLACE' && body.next_step !== 'CLOSE') {
          throw requestInvalid(['next_step']);
        }
        if (typeof body.reason_code !== 'string') throw requestInvalid(['reason_code']);
        const result = await commands.endVisitUnderWay(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          expectedVersion: version,
          nextStep: body.next_step,
          reasonCode: body.reason_code,
          workStartedSeen: seen,
          readWork: () => workOfRequests([requestId]),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/homeowner-contacts',
      operationId: 'recordHomeownerContact',
      permission: DISPATCH_ASSIGN,
      staff: true,
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['channel', 'outcome']);
        const result = await commands.recordHomeownerContact(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          channel: body.channel,
          outcome: body.outcome,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/homeowner-question',
      operationId: 'askHomeowner',
      permission: DISPATCH_ASSIGN,
      staff: true,
      errors: [...COMMAND_ERRORS, error('FULFILLMENT_PORT_UNAVAILABLE')],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        readBody(request.body, []);
        const result = await commands.askHomeowner(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/service-requests/:requestId/close-before-work',
      operationId: 'closeServiceRequestBeforeWork',
      permission: DISPATCH_ASSIGN,
      staff: true,
      power: true,
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('FULFILLMENT_PORT_UNAVAILABLE'),
        error('FULFILLMENT_POLICY_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const requestId = pathId(request, 'requestId', 'request_id');
        const body = readBody(request.body, ['expected_version', 'reason_code']);
        const version = request.expectedVersion;
        if (version === undefined) throw requestInvalid(['expected_version']);
        if (typeof body.reason_code !== 'string') throw requestInvalid(['reason_code']);
        const result = await commands.closeServiceRequestBeforeWork(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          requestId,
          expectedVersion: version,
          reasonCode: body.reason_code,
          readWork: () => workOfRequests([requestId]),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/visits-for-staff',
      operationId: 'listVisitsForStaff',
      permission: DISPATCH_EXCEPTION_READ,
      staff: true,
      errors: [],
      handle: async (request) =>
        ok(
          await queries.listVisitsForStaff({
            userId: actingUser(request).userId,
            readWork: workOfRequests,
          }),
        ),
    }),
  ];
}
