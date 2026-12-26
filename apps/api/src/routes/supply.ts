import type { Transaction } from '@fixora/platform-database';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  BACKGROUND_CHECK_RECORD,
  CONTRACTOR_AGREEMENT_ACCEPT,
  CONTRACTOR_CREATE,
  CONTRACTOR_READ,
  CONTRACTOR_UPDATE,
  CREDENTIAL_EVIDENCE_UPLOAD,
  CREDENTIAL_READ,
  CREDENTIAL_REJECT,
  CREDENTIAL_REVIEW_READ,
  CREDENTIAL_SUBMIT,
  CREDENTIAL_VERIFY,
  type CommandResult,
  SERVICE_ZONE_SET,
  SUPPLY_APPLICATION_ERRORS,
  SUPPLY_ERRORS,
  SUPPLY_TRANSITION_ERRORS,
  type SupplyApplication,
  type SupplyPermission,
  type TechnicianServiceArea,
  TECHNICIAN_ACTIVATE,
  TECHNICIAN_APPROVE,
  TECHNICIAN_AVAILABILITY_OVERRIDE,
  TECHNICIAN_AVAILABILITY_SET,
  TECHNICIAN_DEACTIVATE,
  TECHNICIAN_ELIGIBILITY_READ,
  TECHNICIAN_INVITE,
  TECHNICIAN_PAYMENT_READINESS_CONFIRM,
  TECHNICIAN_READ,
  TECHNICIAN_REJECT,
  TECHNICIAN_SELF_AVAILABILITY_READ,
  TECHNICIAN_SELF_AVAILABILITY_SET,
  TECHNICIAN_SELF_CREDENTIALS_READ,
  TECHNICIAN_SELF_PROFILE_CREATE,
  TECHNICIAN_SELF_PROFILE_SUBMIT,
  TECHNICIAN_SELF_READ,
  TECHNICIAN_SKILLS_REVISE,
  TECHNICIAN_SKILLS_SET,
  TECHNICIAN_STEP_CONFIRM,
  TECHNICIAN_SUSPEND,
  ACTIVATION_REVIEW_STATUSES,
  TRADE_MANAGE,
  type UserActor,
} from '@fixora/domain-marketplace-supply/application';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Marketplace Supply routes (FIX-SUP-002 decisions D1, D3, D8 to D10; API & Contract
 * Specification sections 13 and 18). Every route declares `access` (ADR-0011 S5), authorised before
 * any transaction opens.
 *
 * Organization scope (ADR-0012 R9 amendment; FIX-ID-007 hand-off H-3): a contractor-facing route
 * declares an `organization`-typed permission and **resolves the organization from the resource it
 * names**, through Supply itself: the technician's or the credential's own contractor, or the
 * contractor of the path once Supply confirms it. No organization is ever taken from a body, and an
 * unknown id resolves to nothing, which the authoriser denies exactly as it denies a foreign
 * organization. The staff decisions are platform-typed, held by no partner role, and mounted under
 * `/api/v1/manage` with the staff session rules (FIX-SEC-004); they pass no organization.
 *
 * Every `POST` is idempotent (FIX-API-003); each handler run uses a fresh `operationId`, so a replay
 * of the HTTP key never reaches the command. The service regions of a zone write are confirmed here
 * through Home Intelligence (geography by route, ADR-0011 S4). The actor is `request.actor`, never
 * a body field.
 */

/** A service region as Home Intelligence lists it (the facade's `ServiceRegionOptionView`). */
export interface ServiceRegionOption {
  readonly id: string;
  readonly display_name: string;
  readonly status: 'OPEN' | 'CLOSED';
  readonly postal_codes: readonly string[];
}

/** The time zones of the places a technician can be matched in (G-TECH-020-3). */
export interface ServiceAreaTimeZones {
  /** The one IANA zone every place lies in; `null` when there is none, one is unknown, or they differ. */
  readonly timeZone: string | null;
  /** Every known zone of those places, once each, sorted. */
  readonly timeZones: readonly string[];
}

export type ServiceAreaTimeZoneReader = (
  area: TechnicianServiceArea,
) => Promise<ServiceAreaTimeZones>;

export interface SupplyRoutesOptions {
  readonly application: SupplyApplication;
  /**
   * Whether a service region exists, asked of Home Intelligence on the decision pool by the
   * bootstrap (FIX-HOME-006, ADR-0011 S4). A rejection fails the request and writes nothing.
   */
  readonly regionExists: (serviceRegionId: string) => Promise<boolean>;
  /**
   * Every service region with its ZIP coverage, asked of Home Intelligence on the decision pool by
   * the bootstrap (FIX-CON-007; ADR-0011 S4): the data a contractor's service area is chosen from.
   */
  readonly listServiceRegions: () => Promise<readonly ServiceRegionOption[]>;
  /**
   * The time zones of the places a technician can be matched in, asked of Home Intelligence on the
   * decision pool by the bootstrap (G-TECH-020-3; ADR-0011 R1). A rejection is "unknown": the
   * availability is still answered, with no zone and never a default one.
   */
  readonly serviceAreaTimeZones: ServiceAreaTimeZoneReader;
}

const UNKNOWN_TIME_ZONES: ServiceAreaTimeZones = Object.freeze({ timeZone: null, timeZones: [] });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...SUPPLY_ERRORS, ...SUPPLY_TRANSITION_ERRORS, ...SUPPLY_APPLICATION_ERRORS].map(
    (definition) => [definition.code, definition],
  ),
);

function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`supplyRoutes: no error ${code}`);
  return definition;
}

const REQUEST_INVALID = error('SUPPLY_REQUEST_INVALID');
const NOT_FOUND = {
  contractor: error('SUPPLY_CONTRACTOR_NOT_FOUND'),
  technician: error('SUPPLY_TECHNICIAN_NOT_FOUND'),
  credential: error('SUPPLY_CREDENTIAL_NOT_FOUND'),
} as const;
const WRITE = [error('SUPPLY_WRITE_CONFLICT'), error('SUPPLY_WRITE_REJECTED')] as const;
const GATE = [
  error('SUPPLY_STEP_GATE_NOT_SATISFIED'),
  error('SUPPLY_STEP_GATE_UNDETERMINED'),
] as const;
const DECIDER = [
  error('SUPPLY_SELF_APPROVAL_REFUSED'),
  error('SUPPLY_DECIDER_SCOPE_UNKNOWN'),
] as const;
const TRANSITION = [
  VERSION_CONFLICT,
  error('SUPPLY_INVALID_STATE_TRANSITION'),
  error('SUPPLY_IDEMPOTENCY_MISMATCH'),
] as const;
const EVIDENCE = [
  error('SUPPLY_STORAGE_UNAVAILABLE'),
  error('SUPPLY_EVIDENCE_LIMITS_NOT_SET'),
  error('SUPPLY_EVIDENCE_LIMIT_EXCEEDED'),
  error('SUPPLY_EVIDENCE_NOT_FOUND'),
  error('SUPPLY_EVIDENCE_NOT_PENDING'),
  error('SUPPLY_EVIDENCE_NOT_UPLOADED'),
  error('SUPPLY_EVIDENCE_SLOTS_FULL'),
  error('SUPPLY_EVIDENCE_MISMATCH'),
] as const;

function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

const DEFAULT_PAGE = 50;
const MAX_PAGE = 50;

/** The `limit` query parameter of a list: 1 to 50, 50 when absent; anything else is refused 400. */
function pageLimit(value: string | null): number {
  if (value === null) return DEFAULT_PAGE;
  if (!/^[0-9]{1,3}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit < 1 || limit > MAX_PAGE) throw requestInvalid(['limit']);
  return limit;
}

function actingUser(request: ApiRequest): UserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('a supply route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    throw new Error('a supply command was reached without its request transaction');
  }
  return request.transaction;
}

function respond<D>(result: CommandResult<D>): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });

/** The permission keys of the technician self surface (FIX-SUP-002). */
const TECHNICIAN_SELF_PREFIX = 'technician.self.';

interface RouteSpec {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly operationId: string;
  readonly permission: SupplyPermission;
  /** A contractor-facing route: the organization is resolved from the resource (H-3). */
  readonly organization?: (request: ApiRequest) => Promise<string | undefined>;
  /** A staff decision: mounted under `/manage`, with the staff session rules. */
  readonly staff?: boolean;
  /**
   * A staff power action (ADR-0014 decision 2): a sign-in within 15 minutes beside the staff rules.
   * FIX-SUP-006 declares its three staff mutations so (plan D-4; OD-SUP-006-01).
   */
  readonly powerAction?: boolean;
  readonly versioned?: boolean;
  /** A command with no input beyond its path: no body is read. */
  readonly bodyless?: boolean;
  readonly errors: readonly ErrorDefinition[];
  readonly handle: RouteHandler;
}

export function supplyRoutes(options: SupplyRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  const ofContractor = (request: ApiRequest): Promise<string | undefined> =>
    queries.contractorExists(pathId(request, 'contractorId', 'contractor_id'));
  const ofTechnician = (request: ApiRequest): Promise<string | undefined> =>
    queries.contractorOfTechnician(pathId(request, 'technicianId', 'technician_id'));
  const ofCredential = (request: ApiRequest): Promise<string | undefined> =>
    queries.contractorOfCredential(pathId(request, 'credentialId', 'credential_id'));
  /**
   * FIX-SUP-006: the organization of the technician named in the path, **only when that record is
   * the caller's own**. A colleague's record, another company's, an invited slot and an unknown id all
   * resolve to nothing, so the authoriser refuses each of them with the one `AUTH_FORBIDDEN`, and the
   * organization the caller is authorised in is always the one that holds the record that is read or
   * changed (a person may be a technician of two companies).
   */
  const ofOwnTechnician = (request: ApiRequest): Promise<string | undefined> => {
    const technicianId = pathId(request, 'technicianId', 'technician_id');
    const actor = request.actor;
    if (actor?.kind !== 'user') return Promise.resolve(undefined);
    return queries.contractorOfOwnTechnician(technicianId, actor.id);
  };
  /**
   * FIX-TECH-014 D-2: as `ofOwnTechnician`, but for the caller's own record in any status, so a
   * suspended, rejected or inactive technician still reads their credential status; every record
   * that is not the caller's resolves to nothing (the one `AUTH_FORBIDDEN`).
   */
  const ofOwnTechnicianRecord = (request: ApiRequest): Promise<string | undefined> => {
    const technicianId = pathId(request, 'technicianId', 'technician_id');
    const actor = request.actor;
    if (actor?.kind !== 'user') return Promise.resolve(undefined);
    return queries.contractorOfOwnTechnicianRecord(technicianId, actor.id);
  };

  function route(spec: RouteSpec): RouteDefinition {
    const declared: RouteAccess = Object.freeze({
      permission: spec.permission.permission,
      ...(spec.organization === undefined ? {} : { organization: spec.organization }),
      // ADR-0014 note of 2026-11-09: derived from the key, so a technician.self.* route cannot be
      // declared without the 12-hour technician session age
      ...(spec.permission.permission.key.startsWith(TECHNICIAN_SELF_PREFIX)
        ? { sessionAge: 'technician' as const }
        : {}),
    });
    const prefix = spec.staff === true ? '/manage' : '';
    return defineRoute({
      method: spec.method,
      path: `${API_PREFIX}${prefix}${spec.path}`,
      operationId: spec.operationId,
      auth: 'authenticated',
      ...(spec.method === 'POST'
        ? {
            ...(spec.bodyless === true ? {} : { body: 'json' as const }),
            idempotency: 'required' as const,
          }
        : {}),
      ...(spec.versioned === true ? { concurrency: 'expected-version' as const } : {}),
      access:
        spec.staff === true
          ? staffAccess(declared, { powerAction: spec.powerAction === true })
          : declared,
      errors: spec.errors,
      handle: spec.handle,
    });
  }

  /** The id-and-body shape every technician command takes. */
  const technicianCommand = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    technicianId: pathId(request, 'technicianId', 'technician_id'),
    body: request.body,
  });
  const credentialCommand = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    credentialId: pathId(request, 'credentialId', 'credential_id'),
    body: request.body,
  });

  /** The regions a zone body names that Home Intelligence knows (geography by route). */
  async function confirmedRegions(body: unknown): Promise<readonly string[]> {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return [];
    const zones = (body as Record<string, unknown>).zones;
    if (!Array.isArray(zones) || zones.length > 200) return [];
    const wanted = new Set<string>();
    for (const zone of Array.from(zones as readonly unknown[])) {
      const id =
        typeof zone === 'object' && zone !== null && !Array.isArray(zone)
          ? (zone as Record<string, unknown>).service_region_id
          : undefined;
      if (typeof id === 'string' && UUID.test(id)) wanted.add(id);
    }
    // an in-process facade: the lookups run together, not 200 awaits in a row
    const ids = [...wanted];
    const found = await Promise.all(ids.map((id) => options.regionExists(id)));
    return ids.filter((_, index) => found[index]);
  }

  return [
    // contractors -----------------------------------------------------------------------------------
    route({
      method: 'POST',
      path: '/contractors',
      operationId: 'createContractor',
      permission: CONTRACTOR_CREATE,
      staff: true,
      errors: [REQUEST_INVALID, error('SUPPLY_IDEMPOTENCY_MISMATCH'), ...WRITE],
      handle: async (request) =>
        respond(
          await commands.createContractor(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId',
      operationId: 'getContractor',
      permission: CONTRACTOR_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) =>
        ok(await queries.getContractor(pathId(request, 'contractorId', 'contractor_id'))),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/service-zone-options',
      operationId: 'getServiceZoneOptions',
      // reads the same people as the write it serves: only who may set a zone may see what to set
      permission: SERVICE_ZONE_SET,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) => {
        const contractorId = pathId(request, 'contractorId', 'contractor_id');
        const [regions, trades, held] = await Promise.all([
          options.listServiceRegions(),
          queries.listTrades(),
          // FIX-SUP-007: the retired trades the company's zones still name, never offered as choices
          queries.listHeldRetiredTrades(contractorId),
        ]);
        return ok({ regions, trades: trades.trades, held_retired_trades: held.trades });
      },
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/technicians',
      operationId: 'listTechnicians',
      permission: TECHNICIAN_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) => {
        const contractorId = pathId(request, 'contractorId', 'contractor_id');
        const limit = pageLimit(request.query.get('limit'));
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(
          await queries.listTechnicians(contractorId, {
            limit,
            ...(after === undefined ? {} : { after }),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/profile',
      operationId: 'updateContractorProfile',
      permission: CONTRACTOR_UPDATE,
      organization: ofContractor,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor, VERSION_CONFLICT, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.updateContractorProfile(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            contractorId: pathId(request, 'contractorId', 'contractor_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/agreement',
      operationId: 'getContractorAgreement',
      permission: CONTRACTOR_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) =>
        ok(await queries.getContractorAgreement(pathId(request, 'contractorId', 'contractor_id'))),
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/agreement/acceptance',
      operationId: 'acceptContractorAgreement',
      permission: CONTRACTOR_AGREEMENT_ACCEPT,
      organization: ofContractor,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.contractor,
        error('SUPPLY_AGREEMENT_NOT_AVAILABLE'),
        error('SUPPLY_AGREEMENT_VERSION_STALE'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.acceptContractorAgreement(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            contractorId: pathId(request, 'contractorId', 'contractor_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/technicians',
      operationId: 'inviteTechnician',
      permission: TECHNICIAN_INVITE,
      organization: ofContractor,
      bodyless: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.contractor,
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.inviteTechnician(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            contractorId: pathId(request, 'contractorId', 'contractor_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/technicians/me',
      operationId: 'getMyTechnician',
      permission: TECHNICIAN_SELF_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(
          await queries.getMyTechnician(
            pathId(request, 'contractorId', 'contractor_id'),
            actingUser(request).userId,
          ),
        ),
    }),
    route({
      // the open slots the caller could claim (D8), so a technician learns the id to claim; the
      // slot holds no data, and the answer is empty once the caller has a record in this company
      method: 'GET',
      path: '/contractors/:contractorId/technicians/claimable',
      operationId: 'listClaimableTechnicians',
      permission: TECHNICIAN_SELF_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.listClaimableTechnicians(
            pathId(request, 'contractorId', 'contractor_id'),
            actingUser(request).userId,
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/service-zones',
      operationId: 'getContractorServiceZones',
      permission: CONTRACTOR_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) =>
        ok(
          await queries.getServiceZones({
            contractorId: pathId(request, 'contractorId', 'contractor_id'),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/service-zones',
      operationId: 'setContractorServiceZones',
      permission: SERVICE_ZONE_SET,
      organization: ofContractor,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.contractor,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.setServiceZones(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            scope: { contractorId: pathId(request, 'contractorId', 'contractor_id') },
            body: request.body,
            confirmedRegionIds: await confirmedRegions(request.body),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/credentials',
      operationId: 'submitContractorCredential',
      permission: CREDENTIAL_SUBMIT,
      organization: ofContractor,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.submitCredential(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            holder: { contractorId: pathId(request, 'contractorId', 'contractor_id') },
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/contractors/:contractorId/credentials',
      operationId: 'listContractorCredentials',
      // reads the same people as the write it serves: only who may submit and upload may see the status
      permission: CREDENTIAL_READ,
      organization: ofContractor,
      errors: [REQUEST_INVALID, NOT_FOUND.contractor],
      handle: async (request) =>
        ok(
          await queries.listContractorCredentials(pathId(request, 'contractorId', 'contractor_id')),
        ),
    }),
    route({
      method: 'POST',
      path: '/contractors/:contractorId/insurance',
      operationId: 'recordInsurance',
      permission: CREDENTIAL_SUBMIT,
      organization: ofContractor,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        error('SUPPLY_CREDENTIAL_HOLDER_INVALID'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.recordInsurance(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            holder: { contractorId: pathId(request, 'contractorId', 'contractor_id') },
            body: request.body,
          }),
        ),
    }),

    // technicians: contractor administrators ----------------------------------------------------------
    route({
      method: 'GET',
      path: '/technicians/:technicianId',
      operationId: 'getTechnician',
      permission: TECHNICIAN_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(await queries.getTechnician(pathId(request, 'technicianId', 'technician_id'))),
    }),
    route({
      method: 'GET',
      path: '/technicians/:technicianId/skills',
      operationId: 'getTechnicianSkills',
      permission: TECHNICIAN_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(await queries.getTechnicianSkills(pathId(request, 'technicianId', 'technician_id'))),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/skills',
      operationId: 'assignTechnicianSkills',
      permission: TECHNICIAN_SKILLS_SET,
      organization: ofTechnician,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        error('SUPPLY_SKILLS_LOCKED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.assignTechnicianSkills(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'GET',
      path: '/technicians/:technicianId/availability',
      operationId: 'getTechnicianAvailability',
      permission: TECHNICIAN_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(await queries.getAvailability(pathId(request, 'technicianId', 'technician_id'))),
    }),
    route({
      // RETIRED by FIX-SUP-006 review m2 (OD-W4-11 A, the technician sets their own; option C "both"
      // was rejected). The published operation stays, because removing it is a breaking contract change
      // (OAS_BREAKING against main), but it resolves no organization for anyone, so the authoriser
      // refuses every caller with the one 403 and nothing is read or written. Its key's seeded grants
      // cannot be deleted by a migration (DATA-002 M7). Staff use overrideTechnicianAvailability.
      method: 'POST',
      path: '/technicians/:technicianId/availability',
      operationId: 'setTechnicianAvailability',
      permission: TECHNICIAN_AVAILABILITY_SET,
      organization: (request) => {
        pathId(request, 'technicianId', 'technician_id');
        return Promise.resolve(undefined);
      },
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.setTechnicianAvailability(
            transactionOf(request),
            technicianCommand(request),
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/technicians/:technicianId/service-zones',
      operationId: 'getTechnicianServiceZones',
      permission: TECHNICIAN_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, NOT_FOUND.contractor],
      handle: async (request) =>
        ok(
          await queries.getServiceZones({
            technicianId: pathId(request, 'technicianId', 'technician_id'),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/service-zones',
      operationId: 'setTechnicianServiceZones',
      permission: SERVICE_ZONE_SET,
      organization: ofTechnician,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        NOT_FOUND.contractor,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.setServiceZones(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            scope: { technicianId: pathId(request, 'technicianId', 'technician_id') },
            body: request.body,
            confirmedRegionIds: await confirmedRegions(request.body),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/technicians/:technicianId/credentials',
      operationId: 'listTechnicianCredentials',
      permission: CREDENTIAL_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(
          await queries.listTechnicianCredentials(pathId(request, 'technicianId', 'technician_id')),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/credentials',
      operationId: 'submitTechnicianCredential',
      permission: CREDENTIAL_SUBMIT,
      organization: ofTechnician,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.submitCredential(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            holder: { technicianId: pathId(request, 'technicianId', 'technician_id') },
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/technicians/:technicianId/eligibility',
      operationId: 'getTechnicianEligibility',
      permission: TECHNICIAN_ELIGIBILITY_READ,
      organization: ofTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(
          await queries.getTechnicianEligibility(pathId(request, 'technicianId', 'technician_id')),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/deactivate',
      operationId: 'deactivateTechnician',
      permission: TECHNICIAN_DEACTIVATE,
      organization: ofTechnician,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.deactivateTechnician(transactionOf(request), technicianCommand(request)),
        ),
    }),

    // technicians: the technician themself --------------------------------------------------------------
    route({
      method: 'POST',
      path: '/technicians/:technicianId/profile',
      operationId: 'createTechnicianProfile',
      permission: TECHNICIAN_SELF_PROFILE_CREATE,
      organization: ofTechnician,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_PROFILE_NOT_CLAIMABLE'),
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.createTechnicianProfile(
            transactionOf(request),
            technicianCommand(request),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/profile/submit',
      operationId: 'submitTechnicianProfile',
      permission: TECHNICIAN_SELF_PROFILE_SUBMIT,
      organization: ofTechnician,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_ACTOR_NOT_PERMITTED'),
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.submitTechnicianProfile(
            transactionOf(request),
            technicianCommand(request),
          ),
        ),
    }),
    route({
      // FIX-SUP-006 (OD-W4-11 A): the technician reads their own availability
      method: 'GET',
      path: '/technicians/:technicianId/my-availability',
      operationId: 'getMyAvailability',
      permission: TECHNICIAN_SELF_AVAILABILITY_READ,
      organization: ofOwnTechnician,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) => {
        const technicianId = pathId(request, 'technicianId', 'technician_id');
        // the domain's own guard first: the places are read only for the caller's own record
        const own = await queries.getMyAvailability(technicianId, actingUser(request).userId);
        const area = await queries.serviceAreaOfTechnician(technicianId);
        const zones = await options.serviceAreaTimeZones(area).catch(() => UNKNOWN_TIME_ZONES);
        return ok({
          ...own,
          time_zone: zones.timeZone,
          service_area_time_zones: zones.timeZones,
        });
      },
    }),
    route({
      // FIX-SUP-006 (OD-W4-11 A): the technician replaces their own availability (supply intent)
      method: 'POST',
      path: '/technicians/:technicianId/my-availability',
      operationId: 'setMyAvailability',
      permission: TECHNICIAN_SELF_AVAILABILITY_SET,
      organization: ofOwnTechnician,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_ACTOR_NOT_PERMITTED'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.setMyAvailability(transactionOf(request), technicianCommand(request)),
        ),
    }),

    route({
      // FIX-TECH-014 D-2: the technician reads their own credential status, eligibility and account
      // status in one READ COMMITTED transaction (server-held states only; no window is computed for the client)
      method: 'GET',
      path: '/technicians/:technicianId/my-credential-status',
      operationId: 'getMyCredentialStatus',
      permission: TECHNICIAN_SELF_CREDENTIALS_READ,
      organization: ofOwnTechnicianRecord,
      errors: [REQUEST_INVALID, NOT_FOUND.technician],
      handle: async (request) =>
        ok(
          await queries.getMyCredentialStatus(
            pathId(request, 'technicianId', 'technician_id'),
            actingUser(request).userId,
          ),
        ),
    }),

    // credentials: contractor administrators -----------------------------------------------------------
    route({
      method: 'GET',
      path: '/credentials/:credentialId',
      operationId: 'getCredential',
      permission: CREDENTIAL_READ,
      organization: ofCredential,
      errors: [REQUEST_INVALID, NOT_FOUND.credential],
      handle: async (request) =>
        ok(await queries.getCredentialStatus(pathId(request, 'credentialId', 'credential_id'))),
    }),
    route({
      method: 'POST',
      path: '/credentials/:credentialId/evidence-uploads',
      operationId: 'requestCredentialEvidenceUpload',
      permission: CREDENTIAL_EVIDENCE_UPLOAD,
      organization: ofCredential,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        error('SUPPLY_INVALID_STATE_TRANSITION'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...EVIDENCE,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.requestCredentialEvidenceUpload(
            transactionOf(request),
            credentialCommand(request),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/credentials/:credentialId/evidence-uploads/:evidenceId/confirm',
      operationId: 'confirmCredentialEvidenceUpload',
      permission: CREDENTIAL_EVIDENCE_UPLOAD,
      organization: ofCredential,
      bodyless: true,
      errors: [REQUEST_INVALID, NOT_FOUND.credential, ...EVIDENCE, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.confirmCredentialEvidenceUpload(transactionOf(request), {
            ...credentialCommand(request),
            evidenceId: pathId(request, 'evidenceId', 'evidence_id'),
            cancellation: request.signal,
          }),
        ),
    }),

    // staff decisions (under /manage) ---------------------------------------------------------------------
    route({
      // FIX-SUP-006 review m2 (OD-W4-11 A): the technician sets their own availability; this write is
      // the audited staff fallback only, a staff route with the staff session rules. The company's
      // administrator reads availability (getTechnicianAvailability) and no longer writes it.
      method: 'POST',
      path: '/technicians/:technicianId/availability',
      operationId: 'overrideTechnicianAvailability',
      permission: TECHNICIAN_AVAILABILITY_OVERRIDE,
      staff: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        ...DECIDER,
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        VERSION_CONFLICT,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.setTechnicianAvailability(
            transactionOf(request),
            technicianCommand(request),
          ),
        ),
    }),
    // FIX-SUP-006: the reference data, entered by staff through the audited script (D-5)
    route({
      method: 'GET',
      path: '/trades',
      operationId: 'listTradesWithSkills',
      permission: TRADE_MANAGE,
      staff: true,
      errors: [],
      handle: async () => ok(await queries.listTradesWithSkills()),
    }),
    route({
      method: 'POST',
      path: '/trades',
      operationId: 'createTrade',
      permission: TRADE_MANAGE,
      staff: true,
      powerAction: true,
      errors: [REQUEST_INVALID, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.createTrade(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/trades/:tradeId/skills',
      operationId: 'createSkill',
      permission: TRADE_MANAGE,
      staff: true,
      powerAction: true,
      errors: [
        REQUEST_INVALID,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.createSkill(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            tradeId: pathId(request, 'tradeId', 'trade_id'),
            body: request.body,
          }),
        ),
    }),
    // FIX-SUP-007 (OD-W8-23 A, OD-W8-24 A): retiring a code is a power action with a reason
    route({
      method: 'POST',
      path: '/trades/:tradeId/retire',
      operationId: 'retireTrade',
      permission: TRADE_MANAGE,
      staff: true,
      powerAction: true,
      errors: [REQUEST_INVALID, error('SUPPLY_REFERENCE_UNKNOWN'), ...WRITE],
      handle: async (request) =>
        respond(
          await commands.retireTrade(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            tradeId: pathId(request, 'tradeId', 'trade_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/skills/:skillId/retire',
      operationId: 'retireSkill',
      permission: TRADE_MANAGE,
      staff: true,
      powerAction: true,
      errors: [REQUEST_INVALID, error('SUPPLY_REFERENCE_UNKNOWN'), ...WRITE],
      handle: async (request) =>
        respond(
          await commands.retireSkill(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            skillId: pathId(request, 'skillId', 'skill_id'),
            body: request.body,
          }),
        ),
    }),
    // FIX-SUP-007: the reviewer's reads (credential.review.read); every evidence read is audited
    route({
      method: 'GET',
      path: '/technician-activation-reviews',
      operationId: 'listTechnicianActivationReview',
      permission: CREDENTIAL_REVIEW_READ,
      staff: true,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const after = request.query.get('after');
        if (after !== null && !UUID.test(after)) throw requestInvalid(['after']);
        const status = request.query.get('status');
        if (
          status !== null &&
          !(ACTIVATION_REVIEW_STATUSES as readonly string[]).includes(status)
        ) {
          throw requestInvalid(['status']);
        }
        return ok(
          await queries.listTechnicianActivationReview({
            limit: pageLimit(request.query.get('limit')),
            ...(after === null ? {} : { after }),
            ...(status === null
              ? {}
              : { status: status as (typeof ACTIVATION_REVIEW_STATUSES)[number] }),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/credentials/:credentialId/evidence',
      operationId: 'getCredentialEvidence',
      permission: CREDENTIAL_REVIEW_READ,
      staff: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        NOT_FOUND.technician,
        ...DECIDER,
        error('SUPPLY_STORAGE_UNAVAILABLE'),
        error('SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW'),
      ],
      handle: async (request) =>
        ok(
          await queries.getCredentialEvidence({
            credentialId: pathId(request, 'credentialId', 'credential_id'),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      // the post-review skill change: independent staff, a reason (D-5); AssignSkill stays locked
      method: 'POST',
      path: '/technicians/:technicianId/skills',
      operationId: 'reviseTechnicianSkills',
      permission: TECHNICIAN_SKILLS_REVISE,
      staff: true,
      powerAction: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_REFERENCE_UNKNOWN'),
        error('SUPPLY_REFERENCE_RETIRED'),
        ...DECIDER,
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.reviseTechnicianSkills(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/steps/:step/confirm',
      operationId: 'confirmOnboardingStep',
      permission: TECHNICIAN_STEP_CONFIRM,
      staff: true,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...DECIDER, ...GATE, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.confirmOnboardingStep(transactionOf(request), {
            ...technicianCommand(request),
            step: request.params.step ?? '',
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/payment-readiness/confirm',
      operationId: 'confirmPaymentReadiness',
      permission: TECHNICIAN_PAYMENT_READINESS_CONFIRM,
      staff: true,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...DECIDER, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.confirmPaymentReadiness(
            transactionOf(request),
            technicianCommand(request),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/approve',
      operationId: 'approveTechnician',
      permission: TECHNICIAN_APPROVE,
      staff: true,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...GATE, ...DECIDER, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.approveTechnician(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/reject',
      operationId: 'rejectTechnician',
      permission: TECHNICIAN_REJECT,
      staff: true,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...DECIDER, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.rejectTechnician(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/activate',
      operationId: 'activateTechnician',
      permission: TECHNICIAN_ACTIVATE,
      staff: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        ...DECIDER,
        error('SUPPLY_NOT_ELIGIBLE'),
        error('SUPPLY_SERVICE_PROFILE_NOT_APPROVED'),
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.activateTechnician(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/suspend',
      operationId: 'suspendTechnician',
      permission: TECHNICIAN_SUSPEND,
      staff: true,
      versioned: true,
      errors: [REQUEST_INVALID, NOT_FOUND.technician, ...TRANSITION, ...WRITE],
      handle: async (request) =>
        respond(
          await commands.suspendTechnician(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/technicians/:technicianId/background-checks',
      operationId: 'recordBackgroundCheck',
      permission: BACKGROUND_CHECK_RECORD,
      staff: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.technician,
        error('SUPPLY_BACKGROUND_CHECK_UNAVAILABLE'),
        error('SUPPLY_IDEMPOTENCY_MISMATCH'),
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.recordBackgroundCheck(transactionOf(request), technicianCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/credentials/:credentialId/start-verification',
      operationId: 'startCredentialVerification',
      permission: CREDENTIAL_VERIFY,
      staff: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        NOT_FOUND.technician,
        ...DECIDER,
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.startCredentialVerification(
            transactionOf(request),
            credentialCommand(request),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/credentials/:credentialId/verify',
      operationId: 'verifyCredential',
      permission: CREDENTIAL_VERIFY,
      staff: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        NOT_FOUND.technician,
        ...DECIDER,
        error('SUPPLY_CREDENTIAL_EXPIRY_INVALID'),
        error('SUPPLY_CREDENTIAL_EVIDENCE_MISSING'),
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.verifyCredential(transactionOf(request), credentialCommand(request)),
        ),
    }),
    route({
      method: 'POST',
      path: '/credentials/:credentialId/reject',
      operationId: 'rejectCredential',
      permission: CREDENTIAL_REJECT,
      staff: true,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        NOT_FOUND.credential,
        NOT_FOUND.technician,
        ...DECIDER,
        ...TRANSITION,
        ...WRITE,
      ],
      handle: async (request) =>
        respond(
          await commands.rejectCredential(transactionOf(request), credentialCommand(request)),
        ),
    }),
  ];
}
