import {
  AUTH_FORBIDDEN,
  type AuthorizationResource,
  type PermissionDefinition,
  authorize,
  isStaffGrant,
} from '@fixora/platform-auth';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  type CommandResult,
  EQUIPMENT_WRITE,
  FACT_DISPUTE,
  GEOGRAPHY_MANAGE,
  GEOGRAPHY_READ,
  HOME_ERRORS,
  type HomeIntelligenceApplication,
  type HomePermission,
  PROPERTY_ACTIVATE,
  PROPERTY_ARCHIVE,
  PROPERTY_CREATE,
  PROPERTY_LIST,
  PROPERTY_READ,
  PROPERTY_UPDATE,
  SERVICEABILITY_CHECK,
  type UserActor,
  WAITLIST_JOIN,
  WAITLIST_LEAVE,
  WAITLIST_READ,
  WAITLIST_READ_DEMAND,
  readCreationHousehold,
} from '@fixora/domain-home-intelligence/application';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  type RouteInput,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';
import type { ServiceHistoryText } from './service-history-types.js';

/**
 * The Home Intelligence routes (FIX-HOME-002 decisions D2, D4, D5 and D11; the plan's section 1.2.1
 * route table). Every route declares `access` (ADR-0011 S5): the permission and the resource the
 * pipeline authorises before any transaction opens; the handler never authorises again. Every
 * `POST` is idempotent (FIX-API-003: keys honoured for 30 days, FIX-DATA-007) and runs its one
 * command in the request transaction, so one transaction writes the `home` schema plus the platform
 * audit and idempotency rows only (ADR-0011 T1). Every command on an existing property is
 * version-checked (FIX-API-004). Each route declares the domain codes its handler can answer.
 *
 * **404 for a property the caller may not see (D5; ADR-0011 "Property reads and updates").** On a
 * `property` route the resource function first authorises `property.read` on the property: a deny
 * answers `HOME_PROPERTY_NOT_FOUND`, the same code, status and body as an unknown id, so possessing
 * an id reveals nothing. The pipeline then authorises the route's own permission, so a caller who
 * may see the property but lacks that permission is refused 403. On the read routes both checks ask
 * `property.read`, so a refusal there is always 404 (reading R-1). Nothing is cached.
 *
 * The composed property list (D10; ADR-0011 R1) asks Customer & Identity for the caller's property
 * ids through `propertyAccess`, which the bootstrap builds over that domain's facade, and Home
 * Intelligence for those properties. This module reaches no other domain's application entry
 * (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */

const HOME_ERROR_BY_CODE = new Map(HOME_ERRORS.map((definition) => [definition.code, definition]));

function homeError(code: string): ErrorDefinition {
  const definition = HOME_ERROR_BY_CODE.get(code);
  if (definition === undefined) {
    throw new TypeError(`homeRoutes: the domain declares no error ${code}`);
  }
  return definition;
}

const REQUEST_INVALID = homeError('HOME_REQUEST_INVALID');
const PROPERTY_NOT_FOUND = homeError('HOME_PROPERTY_NOT_FOUND');
const WRITE_REJECTED = homeError('HOME_WRITE_REJECTED');
const PROPERTY_ARCHIVED = homeError('HOME_PROPERTY_ARCHIVED');
const PROPERTY_TRANSITION_INVALID = homeError('HOME_PROPERTY_TRANSITION_INVALID');
const ADDRESS_REQUIRED = homeError('HOME_PROPERTY_ADDRESS_REQUIRED');
const SUBJECT_NOT_FOUND = homeError('HOME_SUBJECT_NOT_FOUND');
const FACT_NOT_FOUND = homeError('HOME_FACT_NOT_FOUND');
const FACT_TRANSITION_INVALID = homeError('HOME_FACT_TRANSITION_INVALID');
const CATEGORY_MISMATCH = homeError('HOME_EQUIPMENT_CATEGORY_MISMATCH');
// FIX-HOME-009 (plan D-5)
const RECORD_NOT_FOUND = homeError('HOME_RECORD_NOT_FOUND');
const RECORD_SUPERSEDED = homeError('HOME_RECORD_SUPERSEDED');
// FIX-HOME-006 (decision D4)
const CONSENT_REQUIRED = homeError('HOME_WAITLIST_CONSENT_REQUIRED');
const CONSENT_UNAVAILABLE = homeError('HOME_WAITLIST_CONSENT_UNAVAILABLE');
const AREA_SERVED = homeError('HOME_WAITLIST_AREA_SERVED');
const ENTRY_NOT_FOUND = homeError('HOME_WAITLIST_ENTRY_NOT_FOUND');
const GEOGRAPHY_NOT_FOUND = homeError('HOME_GEOGRAPHY_NOT_FOUND');
const REGION_TRANSITION_INVALID = homeError('HOME_SERVICE_REGION_TRANSITION_INVALID');
const POSTAL_CODE_COVERED = homeError('HOME_POSTAL_CODE_COVERED');

/** What every privileged geography command can answer: its body, the lookup, the version. */
const GEOGRAPHY_COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  GEOGRAPHY_NOT_FOUND,
  VERSION_CONFLICT,
  WRITE_REJECTED,
]);

/** What a read of a property can answer. */
const READ_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  PROPERTY_NOT_FOUND,
]);

/** What every command on an existing property can answer: its body, the load, the version, the save. */
const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  PROPERTY_NOT_FOUND,
  VERSION_CONFLICT,
  PROPERTY_ARCHIVED,
  WRITE_REJECTED,
]);

/**
 * What a FIX-HOME-009 record command can answer (D-1, D-5): its body, the property, the subject, the
 * save; no version (the records are their own insert-only aggregates). A correction adds its
 * predecessor's two refusals.
 */
const RECORD_COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  PROPERTY_NOT_FOUND,
  PROPERTY_ARCHIVED,
  SUBJECT_NOT_FOUND,
  WRITE_REJECTED,
]);
const RECORD_CORRECTION_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  ...RECORD_COMMAND_ERRORS,
  RECORD_NOT_FOUND,
  RECORD_SUPERSEDED,
]);

/** A lower-case canonical UUID: the grammar of every Home Intelligence id (FIX-HOME-001 D11). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `HOME_REQUEST_INVALID` naming the fields at fault, never their values. */
function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

/** A path id, or `HOME_REQUEST_INVALID` naming its field, before anything is authorised. */
function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

/** The acting User; the pipeline refused an unregistered principal on every Home route. */
function actingUser(request: ApiRequest): UserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('a home route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

/** The request transaction of an idempotent route (FIX-API-003). */
function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    // defineRoute and the pipeline make this unreachable on an idempotent route
    throw new Error('a home command was reached without its request transaction');
  }
  return request.transaction;
}

/** The DTO in the standard envelope: 201 when the command created something, 200 otherwise. */
function answer<D>(result: CommandResult<D>): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

function ok(data: unknown): ApiResponse {
  return { status: 200, data: data as JsonValue };
}

/**
 * The D5 resource of a `property` route: `property:<id>`, after `property.read` on it is allowed.
 * A deny becomes `HOME_PROPERTY_NOT_FOUND`; an outage or any other failure passes unchanged, so the
 * request fails closed with `AUTH_AUTHORIZER_UNAVAILABLE`.
 */
export async function visibleProperty(request: ApiRequest): Promise<AuthorizationResource> {
  const resource: AuthorizationResource = Object.freeze({
    type: 'property',
    id: pathId(request, 'propertyId', 'property_id'),
  });
  try {
    await authorize(
      { principal: request.principal, permission: PROPERTY_READ.permission, resource },
      { authorizer: request.authorizer },
    );
  } catch (error) {
    if (isAppError(error) && error.code === AUTH_FORBIDDEN.code) {
      throw new AppError(PROPERTY_NOT_FOUND);
    }
    throw error;
  }
  return resource;
}

/** The grant kinds a record write is allowed through (review m-4): the household path only. */
const HOUSEHOLD_PATH_KINDS: ReadonlySet<string> = new Set(['customer', 'partner']);

/** The four record writes that `householdRecordProperty` guards (review M-1). */
export const homeRecordWriteOperations: ReadonlySet<string> = new Set([
  'recordWarranty',
  'correctWarranty',
  'recordMaintenanceCompletion',
  'correctMaintenanceRecord',
]);

/**
 * FIX-HOME-009 review M-1 (lead ruling; FD-13 statement 1): the resource of a warranty or
 * maintenance write. The entries are the homeowner's own (`USER_PROVIDED`, shown as entered by the
 * household), so they are written only through a household-role or grant path (ADR-0012 R17 (a)),
 * never through a staff role (R17 (b)). After the D5 visibility check, `property.update` is decided
 * once more on the property and the decision's allowing grant (`allowedBy`, ADR-0012 note of
 * 2026-11-09: "a fact for the caller's rules") is read: an allow through a staff grant answers
 * `AUTH_FORBIDDEN`, before any transaction, so nothing is written. The Customer & Identity
 * Authorizer names the relationship first, so a staff member acting in their own household is
 * allowed as a member. Fail closed (review m-4): an allow that names no grant is refused like a
 * staff grant, so only a decision naming a `customer` or `partner` grant writes. A deny or an
 * outage passes unchanged.
 */
export async function householdRecordProperty(request: ApiRequest): Promise<AuthorizationResource> {
  const resource = await visibleProperty(request);
  const decided = await authorize(
    { principal: request.principal, permission: PROPERTY_UPDATE.permission, resource },
    { authorizer: request.authorizer },
  );
  // review m-4, fail closed: only an allow that names a customer or partner grant writes; a staff
  // grant and an allow naming no grant at all are refused alike
  const grant = 'allowedBy' in decided ? decided.allowedBy : undefined;
  if (grant === undefined || isStaffGrant(grant) || !HOUSEHOLD_PATH_KINDS.has(grant.roleKind)) {
    throw new AppError(AUTH_FORBIDDEN);
  }
  return resource;
}

/** The creation's household (ADR-0011 "Property creation": `property.create` on `household:<id>`). */
function creationHousehold(request: ApiRequest): AuthorizationResource {
  return Object.freeze({ type: 'household', id: readCreationHousehold(request.body) });
}

function access(declared: HomePermission, resource?: RouteAccess['resource']): RouteAccess {
  const permission: PermissionDefinition = declared.permission;
  return Object.freeze({ permission, ...(resource === undefined ? {} : { resource }) });
}

type HomeRouteInput = Omit<RouteInput, 'auth' | 'path' | 'handle'> & {
  readonly path: string;
  readonly handle: RouteHandler;
};

function route(input: HomeRouteInput): RouteDefinition {
  return defineRoute({ ...input, auth: 'authenticated', path: `${API_PREFIX}${input.path}` });
}

/** The caller's property ids, as Customer & Identity reports them (ADR-0011 R1). */
export type PropertyAccessLookup = (userId: string) => Promise<readonly string[]>;

export interface HomeRoutesOptions {
  /** The composition-root entry the bootstrap composed (D1). */
  readonly application: HomeIntelligenceApplication;
  /** Built by the bootstrap over the Customer & Identity facade's `getPropertyAccess` (D11). */
  readonly propertyAccess: PropertyAccessLookup;
  /**
   * FIX-HO-015 (plan D-4, D-5, D-7): built by the bootstrap over the Marketplace Fulfillment and
   * Service Execution reads (`composeServiceHistoryText`, ADR-0011 R1, S4): the trade and the text of
   * a service-history page, which Home's projection does not store.
   */
  readonly serviceHistoryText: ServiceHistoryText;
}

/**
 * The routes of the plan's section 1.2.1, in its order. Commands run in `request.transaction`;
 * queries and the property-access lookup on their own read transactions.
 */
export function homeRoutes(options: HomeRoutesOptions): RouteDefinition[] {
  const { application, propertyAccess, serviceHistoryText } = options;
  const { commands, queries } = application;
  const propertyId = (request: ApiRequest): string => pathId(request, 'propertyId', 'property_id');
  const onProperty = (request: ApiRequest) => ({
    actor: actingUser(request),
    propertyId: propertyId(request),
    body: request.body,
  });

  const command = (input: {
    readonly path: string;
    readonly operationId: string;
    readonly permission: HomePermission;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
  }): RouteDefinition =>
    route({
      method: 'POST',
      path: input.path,
      operationId: input.operationId,
      body: 'json',
      idempotency: 'required',
      concurrency: 'expected-version',
      access: access(input.permission, visibleProperty),
      errors: input.errors,
      handle: input.handle,
    });

  const read = (input: {
    readonly path: string;
    readonly operationId: string;
    readonly errors?: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
  }): RouteDefinition =>
    route({
      method: 'GET',
      path: input.path,
      operationId: input.operationId,
      access: access(PROPERTY_READ, visibleProperty),
      errors: input.errors ?? READ_ERRORS,
      handle: input.handle,
    });

  return [
    route({
      method: 'GET',
      path: '/properties',
      operationId: 'listProperties',
      access: access(PROPERTY_LIST),
      handle: async (request) => {
        const ids = await propertyAccess(actingUser(request).userId);
        return ok(await queries.listPropertiesByIds(ids));
      },
    }),
    route({
      method: 'POST',
      path: '/properties',
      operationId: 'createProperty',
      body: 'json',
      idempotency: 'required',
      access: access(PROPERTY_CREATE, creationHousehold),
      errors: [REQUEST_INVALID, WRITE_REJECTED],
      handle: async (request) =>
        answer(
          await commands.createProperty(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
        ),
    }),
    read({
      path: '/properties/:propertyId',
      operationId: 'getProperty',
      handle: async (request) => ok(await queries.getProperty(propertyId(request))),
    }),
    read({
      path: '/properties/:propertyId/twin',
      operationId: 'getPropertyTwin',
      handle: async (request) => ok(await queries.getPropertyTwin(propertyId(request))),
    }),
    command({
      path: '/properties/:propertyId/address',
      operationId: 'updatePropertyAddress',
      permission: PROPERTY_UPDATE,
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(await commands.updatePropertyAddress(transactionOf(request), onProperty(request))),
    }),
    command({
      path: '/properties/:propertyId/activate',
      operationId: 'activateProperty',
      permission: PROPERTY_ACTIVATE,
      errors: [...COMMAND_ERRORS, PROPERTY_TRANSITION_INVALID, ADDRESS_REQUIRED],
      handle: async (request) =>
        answer(await commands.activateProperty(transactionOf(request), onProperty(request))),
    }),
    command({
      path: '/properties/:propertyId/archive',
      operationId: 'archiveProperty',
      permission: PROPERTY_ARCHIVE,
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(await commands.archiveProperty(transactionOf(request), onProperty(request))),
    }),
    command({
      path: '/properties/:propertyId/systems',
      operationId: 'addPropertySystem',
      permission: PROPERTY_UPDATE,
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(await commands.addPropertySystem(transactionOf(request), onProperty(request))),
    }),
    read({
      path: '/properties/:propertyId/equipment',
      operationId: 'listEquipment',
      handle: async (request) => ok(await queries.listEquipment(propertyId(request))),
    }),
    command({
      path: '/properties/:propertyId/equipment',
      operationId: 'addEquipment',
      permission: EQUIPMENT_WRITE,
      errors: [...COMMAND_ERRORS, SUBJECT_NOT_FOUND, CATEGORY_MISMATCH],
      handle: async (request) =>
        answer(await commands.addEquipment(transactionOf(request), onProperty(request))),
    }),
    read({
      path: '/properties/:propertyId/equipment/:equipmentId',
      operationId: 'getEquipment',
      errors: [...READ_ERRORS, SUBJECT_NOT_FOUND],
      handle: async (request) =>
        ok(
          await queries.getEquipment(
            propertyId(request),
            pathId(request, 'equipmentId', 'equipment_id'),
          ),
        ),
    }),
    command({
      path: '/properties/:propertyId/equipment/:equipmentId/identification',
      operationId: 'identifyEquipment',
      permission: EQUIPMENT_WRITE,
      errors: [...COMMAND_ERRORS, SUBJECT_NOT_FOUND, FACT_TRANSITION_INVALID],
      handle: async (request) =>
        answer(
          await commands.identifyEquipment(transactionOf(request), {
            ...onProperty(request),
            equipmentId: pathId(request, 'equipmentId', 'equipment_id'),
          }),
        ),
    }),
    command({
      path: '/properties/:propertyId/facts/:factId/dispute',
      operationId: 'disputePropertyFact',
      permission: FACT_DISPUTE,
      errors: [...COMMAND_ERRORS, FACT_NOT_FOUND, FACT_TRANSITION_INVALID],
      handle: async (request) =>
        answer(
          await commands.disputePropertyFact(transactionOf(request), {
            ...onProperty(request),
            factId: pathId(request, 'factId', 'fact_id'),
          }),
        ),
    }),
    command({
      path: '/properties/:propertyId/facts/:factId/supersede',
      operationId: 'supersedePropertyFact',
      permission: PROPERTY_UPDATE,
      errors: [...COMMAND_ERRORS, FACT_NOT_FOUND, FACT_TRANSITION_INVALID, CATEGORY_MISMATCH],
      handle: async (request) =>
        answer(
          await commands.supersedePropertyFact(transactionOf(request), {
            ...onProperty(request),
            factId: pathId(request, 'factId', 'fact_id'),
          }),
        ),
    }),
    read({
      path: '/properties/:propertyId/facts/:factId/provenance',
      operationId: 'getProvenanceHistory',
      errors: [...READ_ERRORS, FACT_NOT_FOUND],
      handle: async (request) =>
        ok(
          await queries.getProvenanceHistory(
            propertyId(request),
            pathId(request, 'factId', 'fact_id'),
          ),
        ),
    }),
    ...recordRoutes(application, onProperty, propertyId),
    serviceHistoryRoute(application, serviceHistoryText, propertyId),
    ...geographyRoutes(application),
  ];
}

/**
 * The FIX-HOME-009 routes (plan D-8, D-13, D-14): the homeowner's warranty entries and maintenance
 * records of a property. Writes need `property.update` and reads `property.read`, both on the
 * property through `visibleProperty` (ADR-0011 S5; a caller who may not read the property gets its
 * 404). Every `POST` is idempotent and carries no `expected_version`: the records are their own
 * insert-only aggregates, and a correction's predecessor is named by the path (D-5). No route
 * returns a coverage, expiry or due state (FD-13; OD-W7-05).
 */
function recordRoutes(
  application: HomeIntelligenceApplication,
  onProperty: (request: ApiRequest) => {
    readonly actor: UserActor;
    readonly propertyId: string;
    readonly body: unknown;
  },
  propertyId: (request: ApiRequest) => string,
): RouteDefinition[] {
  const { commands, queries } = application;
  const write = (input: {
    readonly path: string;
    readonly operationId: string;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
  }): RouteDefinition =>
    route({
      method: 'POST',
      path: input.path,
      operationId: input.operationId,
      body: 'json',
      idempotency: 'required',
      // review M-1: the household's own entries; a staff grant is refused (R17 (a) only)
      access: access(PROPERTY_UPDATE, householdRecordProperty),
      errors: input.errors,
      handle: input.handle,
    });
  const list = (input: {
    readonly path: string;
    readonly operationId: string;
    readonly handle: RouteHandler;
  }): RouteDefinition =>
    route({
      method: 'GET',
      path: input.path,
      operationId: input.operationId,
      access: access(PROPERTY_READ, visibleProperty),
      errors: READ_ERRORS,
      handle: input.handle,
    });
  const after = (request: ApiRequest): string | undefined =>
    request.query.get('after') ?? undefined;
  return [
    list({
      path: '/properties/:propertyId/warranties',
      operationId: 'listWarranties',
      handle: async (request) =>
        ok(await queries.listWarranties(propertyId(request), after(request))),
    }),
    write({
      path: '/properties/:propertyId/warranties',
      operationId: 'recordWarranty',
      errors: RECORD_COMMAND_ERRORS,
      handle: async (request) =>
        answer(await commands.recordWarranty(transactionOf(request), onProperty(request))),
    }),
    write({
      path: '/properties/:propertyId/warranties/:warrantyId/correction',
      operationId: 'correctWarranty',
      errors: RECORD_CORRECTION_ERRORS,
      handle: async (request) =>
        answer(
          await commands.recordWarranty(transactionOf(request), {
            ...onProperty(request),
            supersedesWarrantyId: pathId(request, 'warrantyId', 'warranty_id'),
          }),
        ),
    }),
    list({
      path: '/properties/:propertyId/maintenance-records',
      operationId: 'listMaintenanceRecords',
      handle: async (request) =>
        ok(await queries.listMaintenanceRecords(propertyId(request), after(request))),
    }),
    write({
      path: '/properties/:propertyId/maintenance-records',
      operationId: 'recordMaintenanceCompletion',
      errors: RECORD_COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.recordMaintenanceCompletion(transactionOf(request), onProperty(request)),
        ),
    }),
    write({
      path: '/properties/:propertyId/maintenance-records/:maintenanceRecordId/correction',
      operationId: 'correctMaintenanceRecord',
      errors: RECORD_CORRECTION_ERRORS,
      handle: async (request) =>
        answer(
          await commands.recordMaintenanceCompletion(transactionOf(request), {
            ...onProperty(request),
            supersedesMaintenanceRecordId: pathId(
              request,
              'maintenanceRecordId',
              'maintenance_record_id',
            ),
          }),
        ),
    }),
  ];
}

/**
 * The FIX-HO-015 route (plan D-2 to D-9; requirement amendment A-1): the completed work of a
 * property. `property.read` on the property is authorised in the pipeline (ADR-0011 S5) through
 * `visibleProperty`, so a property the caller may not read answers exactly like an unknown one (404).
 * The handler passes the principal's own user id to `ListServiceHistory`, which returns only the
 * entries whose request that user created (OD-W7-09 placeholder C, enforced in the query; the route
 * neither widens nor repeats it). The trade and text are composed from their owners by the bootstrap's
 * `serviceHistoryText`, never read from Home's tables (FIX-HOME-008 hand-off H-2). No price, estimate,
 * payment or evidence field exists in the answer (W7-C10; OD-W7-09).
 */
function serviceHistoryRoute(
  application: HomeIntelligenceApplication,
  text: ServiceHistoryText,
  propertyId: (request: ApiRequest) => string,
): RouteDefinition {
  const { queries } = application;
  return route({
    method: 'GET',
    path: '/properties/:propertyId/service-history',
    operationId: 'listServiceHistory',
    access: access(PROPERTY_READ, visibleProperty),
    errors: [...READ_ERRORS, ...text.errors],
    handle: async (request) => {
      const userId = actingUser(request).userId;
      const page = await queries.listServiceHistory(
        propertyId(request),
        userId,
        request.query.get('after') ?? undefined,
      );
      return ok(await text.compose(page, userId));
    },
  });
}

/**
 * The FIX-HOME-006 routes (decisions D4, D8, D10; the plan's section 1.2.1): the ZIP-first
 * serviceability check and the waitlist for a homeowner, and the privileged geography
 * administration on the management surface (`geography.*`, `waitlist.read-demand`: `platform_admin`
 * only in Wave 1; a `market` assignment grants nothing, ADR-0012 R9). Every permission has no
 * resource type (R17); the waitlist handlers act only on the actor's own entries. `JoinWaitlist`
 * reads the consent through the Home Intelligence port inside the request transaction, on the
 * decision pool (ADR-0011 P1). Every `POST` is idempotent; the privileged updates are versioned.
 */
function geographyRoutes(application: HomeIntelligenceApplication): RouteDefinition[] {
  const { commands, queries, observations } = application;
  const regionId = (request: ApiRequest): string =>
    pathId(request, 'serviceRegionId', 'service_region_id');
  const manage = (input: {
    readonly path: string;
    readonly operationId: string;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
  }): RouteDefinition =>
    route({
      method: 'POST',
      path: input.path,
      operationId: input.operationId,
      body: 'json',
      idempotency: 'required',
      concurrency: 'expected-version',
      access: staffAccess(access(GEOGRAPHY_MANAGE)),
      errors: input.errors,
      handle: input.handle,
    });
  const onRegion = (request: ApiRequest) => ({
    actor: actingUser(request),
    id: regionId(request),
    body: request.body,
  });

  return [
    route({
      method: 'GET',
      path: '/serviceability',
      operationId: 'checkServiceability',
      access: access(SERVICEABILITY_CHECK),
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(await queries.checkServiceability(request.query.get('postal_code') ?? undefined)),
    }),
    route({
      method: 'POST',
      path: '/waitlist-entries',
      operationId: 'joinWaitlist',
      body: 'json',
      idempotency: 'required',
      access: access(WAITLIST_JOIN),
      errors: [REQUEST_INVALID, CONSENT_REQUIRED, CONSENT_UNAVAILABLE, AREA_SERVED, WRITE_REJECTED],
      handle: async (request) => {
        const joined = await commands.joinWaitlist(transactionOf(request), {
          actor: actingUser(request),
          body: request.body,
        });
        // D12, R2: the waitlist size from committed rows, once this transaction has committed
        if (joined.outcome === 'created') request.afterCommit?.(observations.waitlistSize);
        return answer(joined);
      },
    }),
    route({
      method: 'GET',
      path: '/waitlist-entries',
      operationId: 'listMyWaitlistEntries',
      access: access(WAITLIST_READ),
      handle: async (request) =>
        ok(await queries.listMyWaitlistEntries(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/waitlist-entries/:entryId/leave',
      operationId: 'leaveWaitlist',
      idempotency: 'required',
      access: access(WAITLIST_LEAVE),
      errors: [REQUEST_INVALID, ENTRY_NOT_FOUND, WRITE_REJECTED],
      handle: async (request) => {
        const left = await commands.leaveWaitlist(transactionOf(request), {
          actor: actingUser(request),
          entryId: pathId(request, 'entryId', 'waitlist_entry_id'),
        });
        request.afterCommit?.(observations.waitlistSize); // D12, R2
        return answer(left);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/markets',
      operationId: 'listMarkets',
      access: staffAccess(access(GEOGRAPHY_READ)),
      handle: async () => ok(await queries.listMarkets()),
    }),
    manage({
      path: '/manage/markets/:marketId',
      operationId: 'updateMarket',
      errors: GEOGRAPHY_COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.updateMarket(transactionOf(request), {
            actor: actingUser(request),
            id: pathId(request, 'marketId', 'market_id'),
            body: request.body,
          }),
        ),
    }),
    manage({
      path: '/manage/service-regions/:serviceRegionId',
      operationId: 'renameServiceRegion',
      errors: GEOGRAPHY_COMMAND_ERRORS,
      handle: async (request) =>
        answer(await commands.renameServiceRegion(transactionOf(request), onRegion(request))),
    }),
    manage({
      path: '/manage/communities/:communityId',
      operationId: 'renameCommunity',
      errors: GEOGRAPHY_COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.renameCommunity(transactionOf(request), {
            actor: actingUser(request),
            id: pathId(request, 'communityId', 'community_id'),
            body: request.body,
          }),
        ),
    }),
    manage({
      path: '/manage/service-regions/:serviceRegionId/coverage',
      operationId: 'updateServiceRegionCoverage',
      errors: [...GEOGRAPHY_COMMAND_ERRORS, POSTAL_CODE_COVERED],
      handle: async (request) =>
        answer(
          await commands.updateServiceRegionCoverage(transactionOf(request), onRegion(request)),
        ),
    }),
    manage({
      path: '/manage/service-regions/:serviceRegionId/open',
      operationId: 'openServiceRegion',
      errors: [...GEOGRAPHY_COMMAND_ERRORS, REGION_TRANSITION_INVALID],
      handle: async (request) =>
        answer(await commands.openServiceRegion(transactionOf(request), onRegion(request))),
    }),
    manage({
      path: '/manage/service-regions/:serviceRegionId/close',
      operationId: 'closeServiceRegion',
      errors: [...GEOGRAPHY_COMMAND_ERRORS, REGION_TRANSITION_INVALID],
      handle: async (request) =>
        answer(await commands.closeServiceRegion(transactionOf(request), onRegion(request))),
    }),
    route({
      method: 'GET',
      path: '/manage/waitlist-demand',
      operationId: 'getWaitlistDemand',
      access: staffAccess(access(WAITLIST_READ_DEMAND)),
      handle: async () => ok(await queries.getWaitlistDemand()),
    }),
  ];
}
