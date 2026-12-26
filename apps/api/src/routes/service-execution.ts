import {
  SCOPE_CHANGE_DECIDE,
  SERVICE_APPLICATION_ERRORS,
  SERVICE_ERRORS,
  SERVICE_RULE_ERRORS,
  type ServiceApplication,
  type ServicePermission,
  TECHNICIAN_WORK_ORDER_PROGRESS,
  TECHNICIAN_WORK_ORDER_READ,
  TECHNICIAN_WORK_ORDER_RECORD,
  TECHNICIAN_WORK_ORDER_SCOPE,
  WORK_ORDER_CREATE,
  WORK_ORDER_ENDED_ASSIGNMENT_CLOSE,
  WORK_ORDER_CONCERN_RECORD,
  WORK_ORDER_HOMEOWNER_INSTRUCTION,
  WORK_ORDER_READ,
  WORK_ORDER_REJECTION_PATH_CONFIRM,
  WORK_ORDER_SIGNOFF,
  WORK_ORDER_STAFF_READ,
} from '@fixora/domain-service-execution/application';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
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

/**
 * The Service Execution routes of FIX-SVC-002 (plan sections 3, 4 and 6; ADR-0011 S4, S5). Every
 * route declares `access`, authorised before any transaction opens: technician routes in the
 * contractor of the WORK ORDER's technician row (resolve-then-authorize; an unknown work order
 * resolves to no organization and is denied like another company's), homeowner routes on the
 * property of the work order's service request (an unknown one is a resource that exists for
 * nobody), staff routes under `/api/v1/manage` with the staff session rules. The approve, reject,
 * homeowner sign-off and homeowner concern routes need a recent sign-in (ADR-0014 decision 2; OD-W5-05). Every POST is idempotent
 * (FIX-API-003) and opts in to the bounded serialization retry; every work-order mutation but
 * creation and the upload request carries `expected_version` (FIX-API-004). The actor is
 * `request.actor`, never a body field. Each command re-checks who the actor is (D-13, D-18).
 */
export interface ServiceExecutionRoutesOptions {
  readonly application: ServiceApplication;
  /** Built by the bootstrap over Fulfillment (S4): the property of a service request; `undefined` when unknown. */
  readonly requestProperty: (serviceRequestId: string) => Promise<string | undefined>;
  /** Built by the bootstrap over Marketplace Supply (S4): the contractor a technician row belongs to. */
  readonly contractorOfTechnician: (technicianId: string) => Promise<string | undefined>;
  /**
   * Built by the bootstrap over Marketplace Supply (S4): whether a contractor exists, for the one
   * technician route that names its contractor in the path (review m2: a list is authorised in the
   * organization its data comes from).
   */
  readonly contractorExists: (contractorId: string) => Promise<boolean>;
  /**
   * FIX-SVC-008 D-2: built by the bootstrap (`composeWorkOrderEquipment`, S4) over the work order's
   * request, Fulfillment's property of it and Home Intelligence's equipment, every read on the
   * DECISION pool (ADR-0011 P1; review MAJOR-1): the route calls it inside its transaction. Empty
   * for an unknown work order, request or property, or an archived property. Read only when a part
   * names the equipment it was fitted to; the command checks the name against it.
   */
  readonly workOrderEquipmentIds: (workOrderId: string) => Promise<readonly string[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const byCode = new Map(
  [...SERVICE_ERRORS, ...SERVICE_RULE_ERRORS, ...SERVICE_APPLICATION_ERRORS].map((definition) => [
    definition.code,
    definition,
  ]),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`serviceExecutionRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('SERVICE_REQUEST_INVALID');
const NOT_PERMITTED = error('SERVICE_ACTOR_NOT_PERMITTED');
const PORT = error('SERVICE_PORT_UNAVAILABLE');

/** What every work-order mutation can answer: the rules, the repositories and the identity checks. */
const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  PORT,
  VERSION_CONFLICT,
  error('SERVICE_IDEMPOTENCY_MISMATCH'),
  error('SERVICE_INVALID_STATE_TRANSITION'),
  error('SERVICE_PRECONDITION_NOT_MET'),
  error('SERVICE_WRITE_NOT_ALLOWED_IN_STATE'),
  error('SERVICE_WRITE_CONFLICT'),
  error('SERVICE_WRITE_REJECTED'),
  error('SERVICE_WORK_ORDER_NOT_FOUND'),
]);
const SCOPE_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  error('SERVICE_SCOPE_VERSION_STALE'),
  error('SERVICE_SCOPE_APPROVAL_REQUIRED'),
  error('SERVICE_SCOPE_CHANGE_PENDING'),
  error('SERVICE_SCOPE_CHANGE_NOT_FOUND'),
]);
/** G-SVC-006-1: the two operations that take a price, in both published versions. */
const PRICE_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  error('SERVICE_MINIMUM_PRICE_NOT_USABLE'),
  error('SERVICE_PRICE_BELOW_MINIMUM'),
]);
const EVIDENCE_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  error('SERVICE_STORAGE_UNAVAILABLE'),
  error('SERVICE_EVIDENCE_LIMITS_NOT_SET'),
  error('SERVICE_EVIDENCE_LIMIT_EXCEEDED'),
  error('SERVICE_EVIDENCE_NOT_PENDING'),
  error('SERVICE_EVIDENCE_NOT_UPLOADED'),
  error('SERVICE_EVIDENCE_MISMATCH'),
  error('SERVICE_COMPLETION_EVIDENCE_NOT_FOUND'),
]);
// SERVICE_ACTOR_NOT_PERMITTED never leaves a route: it answers as AUTH_FORBIDDEN (review m1)
const READ_ERRORS: readonly ErrorDefinition[] = Object.freeze([REQUEST_INVALID, PORT]);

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
    throw new Error('a service execution route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('a service execution command was reached without its request transaction');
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
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });

export function serviceExecutionRoutes(options: ServiceExecutionRoutesOptions): RouteDefinition[] {
  const {
    application,
    requestProperty,
    contractorOfTechnician,
    contractorExists,
    workOrderEquipmentIds,
  } = options;
  const { commands, queries, lookups } = application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: ServicePermission;
    /** Who the route is for: it decides the resource or organization the permission is checked in. */
    readonly audience:
      'technician' | 'technician-contractor' | 'homeowner' | 'homeowner-request' | 'staff';
    readonly versioned?: boolean;
    readonly recent?: boolean;
    /** A staff power action (ADR-0014 decision 2: a sign-in within 15 minutes). */
    readonly powerAction?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    const declared: RouteAccess = Object.freeze({
      permission: input.permission.permission,
      ...(input.audience === 'technician'
        ? { organization: organizationOfWorkOrder }
        : input.audience === 'technician-contractor'
          ? { organization: organizationOfPath }
          : input.audience === 'homeowner'
            ? { resource: propertyOfWorkOrder }
            : input.audience === 'homeowner-request'
              ? { resource: propertyOfRequest }
              : {}),
      ...(input.recent === true ? { recentAuthentication: true } : {}),
    });
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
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
      access:
        input.audience === 'staff'
          ? staffAccess(declared, { powerAction: input.powerAction === true })
          : declared,
      errors: input.errors,
      handle: async (request) => {
        try {
          return await input.handle(request);
        } catch (failure) {
          // review m1: a command-level non-participant refusal answers EXACTLY like the Authorizer's
          // deny (status, code, body), so a same-company colleague, a non-creator household owner
          // or a displaced technician learns no more than a stranger
          if (isAppError(failure) && failure.code === NOT_PERMITTED.code) {
            throw new AppError(AUTH_FORBIDDEN);
          }
          throw failure;
        }
      },
    });
  }

  /** The contractor of the work order's technician row; unknown resolves to nothing (denied). */
  async function organizationOfWorkOrder(request: ApiRequest): Promise<string | undefined> {
    const facts = await lookups.workOrderFacts(pathId(request, 'workOrderId', 'work_order_id'));
    return facts === undefined ? undefined : contractorOfTechnician(facts.technicianId);
  }

  /** The contractor the path names, when it exists (the list route, review m2). */
  async function organizationOfPath(request: ApiRequest): Promise<string | undefined> {
    const id = pathId(request, 'contractorId', 'contractor_id');
    return (await contractorExists(id)) ? id : undefined;
  }

  /** `property:<id>` of the work order's request; an unknown work order exists for nobody (403). */
  async function propertyOfWorkOrder(request: ApiRequest): Promise<{ type: string; id: string }> {
    const id = pathId(request, 'workOrderId', 'work_order_id');
    const facts = await lookups.workOrderFacts(id);
    const property =
      facts === undefined ? undefined : await requestProperty(facts.serviceRequestId);
    return Object.freeze({ type: 'property', id: property ?? id });
  }

  async function propertyOfRequest(request: ApiRequest): Promise<{ type: string; id: string }> {
    const id = pathId(request, 'requestId', 'request_id');
    return Object.freeze({ type: 'property', id: (await requestProperty(id)) ?? id });
  }

  /**
   * FIX-SVC-008 D-2 (S4): the equipment ids of the work order's property, only when a part names
   * one; read on the decision pool by the composed closure (P1, review MAJOR-1).
   */
  async function equipmentOfWorkOrder(
    request: ApiRequest,
    equipmentId: unknown,
  ): Promise<readonly string[] | undefined> {
    if (equipmentId === undefined || equipmentId === null) return undefined;
    return workOrderEquipmentIds(pathId(request, 'workOrderId', 'work_order_id'));
  }

  /** The common input of a work-order mutation: actor, a fresh operation id, the path id, the version. */
  const onWorkOrder = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    workOrderId: pathId(request, 'workOrderId', 'work_order_id'),
    ...(request.expectedVersion === undefined ? {} : { expectedVersion: request.expectedVersion }),
  });

  /** FIX-SVC-007: the `after` cursor of a staff list (a record id), validated at the edge. */
  const afterOf = (request: ApiRequest): string | undefined => {
    const after = request.query.get('after') ?? undefined;
    if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
    return after;
  };

  /** FIX-SVC-007 D-6: the request's `Idempotency-Key`, as the attempt key (never stored). */
  const attemptKeyOf = (request: ApiRequest): { attemptKey?: string } => {
    const key = request.header('idempotency-key');
    return typeof key === 'string' && key.length > 0 ? { attemptKey: key } : {};
  };

  const technician = (userId: string) => ({ kind: 'TECHNICIAN' as const, userId });
  const homeowner = (userId: string) => ({ kind: 'HOMEOWNER' as const, userId });
  const staff = (userId: string) => ({ kind: 'STAFF' as const, userId });

  /** A body-less versioned technician command: `{ expected_version }` only. */
  const technicianMove = (
    path: string,
    operationId: string,
    permission: ServicePermission,
    run: (request: ApiRequest) => ReturnType<ServiceApplication['commands']['startWork']>,
    errors: readonly ErrorDefinition[] = COMMAND_ERRORS,
  ): RouteDefinition =>
    route({
      method: 'POST',
      path,
      operationId,
      permission,
      audience: 'technician',
      versioned: true,
      errors,
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return ok((await run(request)).data);
      },
    });

  return [
    // ---- technician reads (organization-typed: the assignee's contractor) ----------------------
    route({
      method: 'GET',
      path: '/technician/contractors/:contractorId/work-orders',
      operationId: 'listMyWorkOrders',
      permission: TECHNICIAN_WORK_ORDER_READ,
      audience: 'technician-contractor',
      errors: READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.listMyWorkOrders(
            actingUser(request).userId,
            pathId(request, 'contractorId', 'contractor_id'),
          ),
        ),
    }),
    ...(
      [
        ['', 'getWorkOrderAsTechnician', queries.getWorkOrder],
        ['/scope', 'getCurrentScopeAsTechnician', queries.getCurrentScope],
        ['/scope-history', 'getScopeHistoryAsTechnician', queries.getScopeHistory],
        ['/findings', 'getTechnicianFindings', queries.getTechnicianFindings],
        // FIX-TECH-011 D-3: the installed parts and what RecordInstalledPart accepts now
        ['/parts', 'getInstalledPartsAsTechnician', queries.getInstalledParts],
        // FIX-TECH-022 D-3: the work tasks and what RecordWorkTask accepts now
        ['/tasks', 'getWorkTasksAsTechnician', queries.getWorkTasks],
        ['/evidence', 'getCompletionEvidence', queries.getCompletionEvidence],
      ] as const
    ).map(([suffix, operationId, query]) =>
      route({
        method: 'GET',
        path: `/technician/work-orders/:workOrderId${suffix}`,
        operationId,
        permission: TECHNICIAN_WORK_ORDER_READ,
        audience: 'technician',
        errors: READ_ERRORS,
        handle: async (request) =>
          ok(
            await query(
              technician(actingUser(request).userId),
              pathId(request, 'workOrderId', 'work_order_id'),
            ),
          ),
      }),
    ),

    // ---- technician commands -------------------------------------------------------------------
    technicianMove(
      '/technician/work-orders/:workOrderId/accept',
      'acceptWorkOrder',
      TECHNICIAN_WORK_ORDER_PROGRESS,
      (request) => commands.acceptWorkOrder(transactionOf(request), onWorkOrder(request)),
    ),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/findings',
      operationId: 'recordTechnicianFinding',
      permission: TECHNICIAN_WORK_ORDER_RECORD,
      audience: 'technician',
      versioned: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'description',
          'observed_at',
          'supersedes_finding_id',
        ]);
        const result = await commands.recordTechnicianFinding(transactionOf(request), {
          ...onWorkOrder(request),
          description: body.description,
          observedAt: instant(body.observed_at, 'observed_at'),
          supersedesFindingId: body.supersedes_finding_id,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/scope/confirm',
      operationId: 'confirmScope',
      permission: TECHNICIAN_WORK_ORDER_SCOPE,
      audience: 'technician',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS, ...PRICE_ERRORS],
      handle: async (request) => {
        // FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)
        // FIX-TECH-021 D-3: retired in place (deprecated; successor confirmScopeV2)
        const body = readBody(request.body, ['expected_version', 'work_description', 'price']);
        const result = await commands.confirmScope(transactionOf(request), {
          ...onWorkOrder(request),
          workDescription: body.work_description,
          price: body.price,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/scope-changes',
      operationId: 'requestScopeChange',
      permission: TECHNICIAN_WORK_ORDER_SCOPE,
      audience: 'technician',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS, ...PRICE_ERRORS],
      handle: async (request) => {
        // FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)
        // FIX-TECH-021 D-3: retired in place (deprecated; successor requestScopeChangeV2)
        const body = readBody(request.body, ['expected_version', 'work_description', 'price']);
        const result = await commands.requestScopeChange(transactionOf(request), {
          ...onWorkOrder(request),
          workDescription: body.work_description,
          price: body.price,
        });
        return created(result.data);
      },
    }),
    // FIX-TECH-021 D-2 (OD-SVC-006-02 option B): the next versions of the two scope operations,
    // whose contract requires the field; the same commands. Absent, it is handed over as `null`,
    // which the command refuses by name (SERVICE_REQUEST_INVALID), as the contract says.
    ...(
      [
        ['/technician/work-orders/:workOrderId/scope/confirm/v2', 'confirmScopeV2', 'confirm'],
        [
          '/technician/work-orders/:workOrderId/scope-changes/v2',
          'requestScopeChangeV2',
          'request',
        ],
      ] as const
    ).map(([path, operationId, kind]) =>
      route({
        method: 'POST',
        path,
        operationId,
        permission: TECHNICIAN_WORK_ORDER_SCOPE,
        audience: 'technician',
        versioned: true,
        errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS, ...PRICE_ERRORS],
        handle: async (request) => {
          const body = readBody(request.body, ['expected_version', 'work_description', 'price']);
          const input = {
            ...onWorkOrder(request),
            workDescription: body.work_description,
            price: body.price ?? null,
          };
          if (kind === 'confirm') {
            return ok((await commands.confirmScope(transactionOf(request), input)).data);
          }
          return created((await commands.requestScopeChange(transactionOf(request), input)).data);
        },
      }),
    ),
    technicianMove(
      '/technician/work-orders/:workOrderId/start',
      'startWork',
      TECHNICIAN_WORK_ORDER_PROGRESS,
      (request) => commands.startWork(transactionOf(request), onWorkOrder(request)),
    ),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/tasks',
      operationId: 'recordWorkTask',
      permission: TECHNICIAN_WORK_ORDER_RECORD,
      audience: 'technician',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'scope_version_id',
          'description',
          'completed_at',
        ]);
        const result = await commands.recordWorkTask(transactionOf(request), {
          ...onWorkOrder(request),
          scopeVersionId: body.scope_version_id,
          description: body.description,
          completedAt: instant(body.completed_at, 'completed_at'),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/parts',
      operationId: 'recordInstalledPart',
      permission: TECHNICIAN_WORK_ORDER_RECORD,
      audience: 'technician',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'description',
          'quantity',
          'installed_at',
          'work_task_id',
          'manufacturer',
          'model_number',
          'serial_number',
          'supersedes_installed_part_id',
          'equipment_id',
        ]);
        const propertyEquipment = await equipmentOfWorkOrder(request, body.equipment_id);
        const result = await commands.recordInstalledPart(transactionOf(request), {
          ...onWorkOrder(request),
          description: body.description,
          quantity: body.quantity,
          installedAt: instant(body.installed_at, 'installed_at'),
          workTaskId: body.work_task_id,
          manufacturer: body.manufacturer,
          modelNumber: body.model_number,
          serialNumber: body.serial_number,
          supersedesInstalledPartId: body.supersedes_installed_part_id,
          equipmentId: body.equipment_id,
          ...(propertyEquipment === undefined ? {} : { propertyEquipmentIds: propertyEquipment }),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/evidence',
      operationId: 'requestCompletionEvidenceUpload',
      permission: TECHNICIAN_WORK_ORDER_RECORD,
      audience: 'technician',
      errors: [...COMMAND_ERRORS, ...EVIDENCE_ERRORS],
      handle: async (request) => {
        const body = readBody(request.body, ['evidence_kind', 'content_type', 'size_bytes']);
        const result = await commands.requestCompletionEvidenceUpload(transactionOf(request), {
          actor: actingUser(request),
          // the evidence row's id: a new slot per handler run; an HTTP replay returns the stored answer
          operationId: crypto.randomUUID(),
          workOrderId: pathId(request, 'workOrderId', 'work_order_id'),
          evidenceKind: body.evidence_kind,
          contentType: body.content_type,
          sizeBytes: body.size_bytes,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/evidence/:evidenceId/attach',
      operationId: 'attachCompletionEvidence',
      permission: TECHNICIAN_WORK_ORDER_RECORD,
      audience: 'technician',
      errors: [...COMMAND_ERRORS, ...EVIDENCE_ERRORS],
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.attachCompletionEvidence(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          workOrderId: pathId(request, 'workOrderId', 'work_order_id'),
          evidenceId: pathId(request, 'evidenceId', 'evidence_id'),
          // review m4: the store is inspected inside the transaction, bounded by the request deadline
          cancellation: request.signal,
        });
        return ok(result.data);
      },
    }),
    technicianMove(
      '/technician/work-orders/:workOrderId/complete',
      'completeWork',
      TECHNICIAN_WORK_ORDER_PROGRESS,
      // FIX-SVC-007 D-6: the request's Idempotency-Key names the attempt a refusal record is keyed by
      (request) =>
        commands.completeWork(transactionOf(request), {
          ...onWorkOrder(request),
          ...attemptKeyOf(request),
        }),
      [
        ...COMMAND_ERRORS,
        error('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED'),
        error('SERVICE_COMPLETION_CONDITIONS_NOT_MET'),
      ],
    ),

    // ---- homeowner (property-typed; the decision narrows to the request's creator) --------------
    route({
      method: 'GET',
      path: '/service-requests/:requestId/work-orders',
      operationId: 'listWorkOrdersForServiceRequest',
      permission: WORK_ORDER_READ,
      audience: 'homeowner-request',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.listWorkOrdersForServiceRequest(pathId(request, 'requestId', 'request_id')),
        ),
    }),
    ...(
      [
        ['', 'getWorkOrder', queries.getWorkOrder],
        ['/scope', 'getCurrentScope', queries.getCurrentScope],
        ['/scope-history', 'getScopeHistory', queries.getScopeHistory],
        ['/approval-status', 'getCustomerApprovalStatus', queries.getCustomerApprovalStatus],
        ['/outcome', 'getServiceOutcome', queries.getServiceOutcome],
        // FIX-HO-014 D-2 (OD-W7-09 placeholder C): the request's creator reads completed work
        ['/findings', 'getTechnicianFindingsAsHomeowner', queries.getTechnicianFindings],
        ['/parts', 'getInstalledPartsAsHomeowner', queries.getInstalledParts],
      ] as const
    ).map(([suffix, operationId, query]) =>
      route({
        method: 'GET',
        path: `/work-orders/:workOrderId${suffix}`,
        operationId,
        permission: WORK_ORDER_READ,
        audience: 'homeowner',
        errors: READ_ERRORS,
        handle: async (request) =>
          ok(
            await query(
              homeowner(actingUser(request).userId),
              pathId(request, 'workOrderId', 'work_order_id'),
            ),
          ),
      }),
    ),
    ...(
      [
        ['approve', 'approveScopeChange', commands.approveScopeChange],
        ['reject', 'rejectScopeChange', commands.rejectScopeChange],
      ] as const
    ).map(([verb, operationId, command]) =>
      route({
        method: 'POST',
        path: `/work-orders/:workOrderId/scope-changes/:scopeChangeId/${verb}`,
        operationId,
        permission: SCOPE_CHANGE_DECIDE,
        audience: 'homeowner',
        versioned: true,
        recent: true,
        errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS],
        handle: async (request) => {
          const body = readBody(request.body, ['expected_version', 'proposed_scope_version_id']);
          const result = await command(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            workOrderId: pathId(request, 'workOrderId', 'work_order_id'),
            scopeChangeId: pathId(request, 'scopeChangeId', 'scope_change_id'),
            expectedChangeVersion: request.expectedVersion,
            proposedScopeVersionId: body.proposed_scope_version_id,
          });
          return ok(result.data);
        },
      }),
    ),

    // FIX-HO-014 Part 2 (G-HO-014-2 option A; API section 13): the homeowner's own sign-off; the
    // key is the household owner role's and the command narrows it to the request's creator
    route({
      method: 'POST',
      path: '/work-orders/:workOrderId/signoff',
      operationId: 'recordCustomerSignoffAsHomeowner',
      permission: WORK_ORDER_SIGNOFF,
      audience: 'homeowner',
      versioned: true,
      recent: true,
      errors: [...COMMAND_ERRORS, error('SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED')],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.recordCustomerSignoffAsHomeowner(
          transactionOf(request),
          onWorkOrder(request),
        );
        return ok(result.data);
      },
    }),

    // FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A): the homeowner's "report a
    // problem"; the key is the household owner role's and the command narrows it to the creator
    route({
      method: 'POST',
      path: '/work-orders/:workOrderId/concerns',
      operationId: 'recordCustomerConcern',
      permission: WORK_ORDER_CONCERN_RECORD,
      audience: 'homeowner',
      versioned: true,
      recent: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'statement']);
        const result = await commands.recordCustomerConcern(transactionOf(request), {
          ...onWorkOrder(request),
          statement: body.statement,
        });
        return ok(result.data);
      },
    }),

    // ---- staff (the audited script, OD-W5-02; the homeowner-instruction path, OD-W5-09) ---------
    route({
      method: 'POST',
      path: '/manage/work-orders',
      operationId: 'createWorkOrder',
      permission: WORK_ORDER_CREATE,
      audience: 'staff',
      errors: [
        ...COMMAND_ERRORS,
        error('SERVICE_OPEN_WORK_ORDER_EXISTS'),
        error('SERVICE_ASSIGNMENT_NOT_FOUND'),
        error('SERVICE_ASSIGNMENT_ENDED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['assignment_id']);
        const result = await commands.createWorkOrder(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          assignmentId: body.assignment_id,
        });
        return result.outcome === 'created' ? created(result.data) : ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/work-orders/:workOrderId',
      operationId: 'getWorkOrderAsStaff',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID, error('SERVICE_WORK_ORDER_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.getWorkOrder(
            staff(actingUser(request).userId),
            pathId(request, 'workOrderId', 'work_order_id'),
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/service-requests/:requestId/work-orders',
      operationId: 'listWorkOrdersForServiceRequestAsStaff',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.listWorkOrdersForServiceRequest(pathId(request, 'requestId', 'request_id')),
        ),
    }),
    // FIX-SVC-005 F-4 (FIX-SVC-004 H-7; OD-W5-06 option A): a pending change surfaces to a person
    route({
      method: 'GET',
      path: '/manage/pending-scope-changes',
      operationId: 'listPendingScopeChanges',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      // review m4: one keyset page; `after` is the `next_after` of the previous page
      handle: async (request) => {
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(await queries.listPendingScopeChanges(after));
      },
    }),
    // FIX-SVC-007 D-8 (OD-W5-02 option B): the records a person must look at, audited per page
    route({
      method: 'GET',
      path: '/manage/needs-person-records',
      operationId: 'listNeedsPersonRecords',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(await queries.listNeedsPersonRecords(actingUser(request).userId, afterOf(request))),
    }),
    route({
      method: 'GET',
      path: '/manage/refused-completions',
      operationId: 'listRefusedCompletions',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(await queries.listRefusedCompletions(actingUser(request).userId, afterOf(request))),
    }),
    // FIX-HO-014 Part 3: the homeowners' statements on work orders not yet closed (the OD-W5-02 person path)
    route({
      method: 'GET',
      path: '/manage/customer-concerns',
      operationId: 'listOpenCustomerConcerns',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(await queries.listOpenCustomerConcerns(actingUser(request).userId, afterOf(request))),
    }),
    route({
      method: 'POST',
      path: '/manage/work-orders/:workOrderId/customer-signoff',
      operationId: 'recordCustomerSignoff',
      permission: WORK_ORDER_HOMEOWNER_INSTRUCTION,
      audience: 'staff',
      // review M5: the founder's power-action list does not name it; the lead applied the stricter
      // rule (a sign-in within 15 minutes, fail closed) pending the owner's word
      powerAction: true,
      versioned: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'instruction_reference',
          'instruction_received_at',
        ]);
        const result = await commands.recordCustomerSignoff(transactionOf(request), {
          ...onWorkOrder(request),
          instructionReference: body.instruction_reference,
          instructionReceivedAt: instant(body.instruction_received_at, 'instruction_received_at'),
        });
        return ok(result.data);
      },
    }),
    // ---- the path after a rejected scope change (OD-W5-06 option A; review M3) ------------------
    route({
      method: 'POST',
      path: '/technician/work-orders/:workOrderId/rejection-path',
      operationId: 'recordRejectionPathChoice',
      permission: TECHNICIAN_WORK_ORDER_PROGRESS,
      audience: 'technician',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'choice']);
        const result = await commands.recordRejectionPathChoice(transactionOf(request), {
          ...onWorkOrder(request),
          choice: body.choice,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/work-orders/:workOrderId/rejection-path',
      operationId: 'getRejectionPath',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID, error('SERVICE_WORK_ORDER_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.getRejectionPath(
            staff(actingUser(request).userId),
            pathId(request, 'workOrderId', 'work_order_id'),
          ),
        ),
    }),
    // G-TECH-009-1 (FIX-TECH-009 H-2; OD-W5-06 option A): a recorded path surfaces to the person who
    // must confirm it; built as listPendingScopeChanges (staff read key, not a power action)
    route({
      method: 'GET',
      path: '/manage/unconfirmed-rejection-paths',
      operationId: 'listUnconfirmedRejectionPaths',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID],
      // one keyset page; `after` is the `next_after` of the previous page
      handle: async (request) => {
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(await queries.listUnconfirmedRejectionPaths(after));
      },
    }),
    route({
      method: 'POST',
      path: '/manage/work-orders/:workOrderId/rejection-path/confirm',
      operationId: 'confirmRejectionPath',
      permission: WORK_ORDER_REJECTION_PATH_CONFIRM,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return ok(
          (await commands.confirmRejectionPath(transactionOf(request), onWorkOrder(request))).data,
        );
      },
    }),
    // ---- OD-SVC-003-02 (founder round 21): a work order stranded after its assignment ended -----
    // the staff list the named engineer polls (OD-W5-02 path), audited; the staff read key
    route({
      method: 'GET',
      path: '/manage/ended-assignment-work-orders',
      operationId: 'listEndedAssignmentWorkOrders',
      permission: WORK_ORDER_STAFF_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID, PORT],
      handle: async (request) => {
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(
          await queries.listWorkOrdersWithEndedAssignment(actingUser(request).userId, after),
        );
      },
    }),
    // the audited close by a person independent of the job, with a governed reason. Not a power
    // action: OD-HO-001-04 item 6 does not list it, and this route does not extend that list
    route({
      method: 'POST',
      path: '/manage/work-orders/:workOrderId/close-after-assignment-ended',
      operationId: 'closeWorkOrderAfterAssignmentEnded',
      permission: WORK_ORDER_ENDED_ASSIGNMENT_CLOSE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('SERVICE_ASSIGNMENT_NOT_FOUND'),
        error('SERVICE_CLOSE_REASONS_UNCONFIGURED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason_code']);
        const result = await commands.closeWorkOrderAfterAssignmentEnded(transactionOf(request), {
          ...onWorkOrder(request),
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
  ];
}
