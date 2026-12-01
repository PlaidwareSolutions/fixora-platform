import {
  OPERATIONS_APPLICATION_ERRORS,
  OPERATIONS_ERRORS,
  OPERATIONS_RULE_ERRORS,
  OPS_CASE_ASSIGN,
  OPS_CASE_CLOSE,
  OPS_CASE_CREATE,
  OPS_CASE_ESCALATE,
  OPS_CASE_NOTE_ADD,
  OPS_CASE_READ,
  OPS_CASE_RESOLVE,
  OPS_QUEUE_READ,
  type OperationsApplication,
  type OperationsPermission,
  QUEUE_PAGE_DEFAULT,
  QUEUE_PAGE_LIMIT,
} from '@fixora/domain-operations/application';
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
 * The Operations case and queue routes of FIX-OPS-002 Part 1 (plan section 3, D-6, D-7, D-10,
 * D-14). Every route is a staff route under `/api/v1/manage/ops` with the staff session rules (two
 * factor kinds, the staff session age), authorised on its own platform key before any transaction
 * opens; none is a power action (OD-W8-24 A: no case command changes another person's access, money,
 * eligibility or a governed value). Every POST is idempotent (FIX-API-003) with the bounded
 * serialization retry; every command on an existing case carries `expected_version` (FIX-API-004).
 * The actor is `request.actor`, never a body field, and the new record's id is minted once per
 * handler run (an HTTP replay returns the stored answer). Holding the route's key is the only
 * authority: an assignment grants nothing (invariant 5).
 */
export interface OperationsRoutesOptions {
  readonly application: OperationsApplication;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...OPERATIONS_ERRORS, ...OPERATIONS_APPLICATION_ERRORS, ...OPERATIONS_RULE_ERRORS].map((d) => [
    d.code,
    d,
  ]),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`operationsRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('OPERATIONS_REQUEST_INVALID');
const CASE_NOT_FOUND = error('OPERATIONS_CASE_NOT_FOUND');
const MOVE_NOT_ALLOWED = error('OPERATIONS_CASE_MOVE_NOT_ALLOWED');
const WRITE_CONFLICT = error('OPERATIONS_WRITE_CONFLICT');
const WRITE_REJECTED = error('OPERATIONS_WRITE_REJECTED');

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
    throw new Error('an operations route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('an operations command was reached without its request transaction');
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

/** The query string: only the allowed parameters, each once. */
function readQuery(request: ApiRequest, allowed: readonly string[]): void {
  const keys = [...request.query.keys()];
  const unknown = keys.filter((k) => !allowed.includes(k));
  const repeated = allowed.filter((k) => request.query.getAll(k).length > 1);
  if (unknown.length > 0 || repeated.length > 0) {
    throw requestInvalid([...new Set([...unknown, ...repeated])].sort());
  }
}

/** `limit`: an integer from 1 to `QUEUE_PAGE_LIMIT`, `QUEUE_PAGE_DEFAULT` when absent. */
function pageLimit(value: string | null): number {
  if (value === null) return QUEUE_PAGE_DEFAULT;
  if (!/^[0-9]{1,3}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit < 1 || limit > QUEUE_PAGE_LIMIT) throw requestInvalid(['limit']);
  return limit;
}

/** The versioned command's `expected_version`, validated by the pipeline (FIX-API-004). */
function expectedVersionOf(request: ApiRequest): number {
  if (request.expectedVersion === undefined) throw requestInvalid(['expected_version']);
  return request.expectedVersion;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });

export function operationsRoutes(options: OperationsRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: OperationsPermission;
    readonly versioned?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}/manage/ops${input.path}`,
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
      // D-7: no route here is a staff power action
      access: staffAccess(Object.freeze({ permission: input.permission.permission })),
      errors: input.errors,
      handle: input.handle,
    });
  }

  /** The errors every command on an existing case may answer. */
  const caseCommandErrors = (...extra: readonly ErrorDefinition[]) => [
    REQUEST_INVALID,
    CASE_NOT_FOUND,
    VERSION_CONFLICT,
    MOVE_NOT_ALLOWED,
    ...extra,
    WRITE_CONFLICT,
    WRITE_REJECTED,
  ];

  return [
    route({
      method: 'GET',
      path: '/queues',
      operationId: 'listOpsQueues',
      permission: OPS_QUEUE_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        readQuery(request, []);
        return ok(await queries.listOpsQueues());
      },
    }),
    route({
      method: 'GET',
      path: '/queues/:queueId/cases',
      operationId: 'listOpsQueueCases',
      permission: OPS_QUEUE_READ,
      errors: [REQUEST_INVALID, error('OPERATIONS_QUEUE_NOT_FOUND')],
      handle: async (request) => {
        readQuery(request, ['limit']);
        const queueId = pathId(request, 'queueId', 'queue_id');
        return ok(await queries.listOpsQueueCases(queueId, pageLimit(request.query.get('limit'))));
      },
    }),
    route({
      method: 'POST',
      path: '/cases',
      operationId: 'createOpsCase',
      permission: OPS_CASE_CREATE,
      errors: [
        REQUEST_INVALID,
        error('OPERATIONS_CASE_KIND_UNKNOWN'),
        error('OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED'),
        error('OPERATIONS_CASE_DUPLICATE'),
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['case_kind', 'subject_type', 'subject_id']);
        const result = await commands.createOpsCase(transactionOf(request), {
          actor: actingUser(request),
          caseId: crypto.randomUUID(),
          caseKind: body.case_kind,
          subjectType: body.subject_type,
          subjectId: body.subject_id,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/cases/:caseId',
      operationId: 'getOpsCase',
      permission: OPS_CASE_READ,
      errors: [REQUEST_INVALID, CASE_NOT_FOUND],
      handle: async (request) => {
        readQuery(request, []);
        return ok(
          await queries.getOpsCase(actingUser(request), pathId(request, 'caseId', 'case_id')),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/cases/:caseId/sla-status',
      operationId: 'getOpsCaseSlaStatus',
      permission: OPS_CASE_READ,
      errors: [REQUEST_INVALID, CASE_NOT_FOUND],
      handle: async (request) => {
        readQuery(request, []);
        return ok(await queries.getOpsCaseSlaStatus(pathId(request, 'caseId', 'case_id')));
      },
    }),
    route({
      method: 'GET',
      path: '/cases/:caseId/manual-actions',
      operationId: 'getOpsCaseManualActions',
      permission: OPS_CASE_READ,
      errors: [REQUEST_INVALID, CASE_NOT_FOUND],
      handle: async (request) => {
        readQuery(request, []);
        return ok(await queries.getManualActionHistory(pathId(request, 'caseId', 'case_id')));
      },
    }),
    route({
      method: 'POST',
      path: '/cases/:caseId/assignment',
      operationId: 'assignOpsCase',
      permission: OPS_CASE_ASSIGN,
      versioned: true,
      errors: caseCommandErrors(error('OPERATIONS_CASE_ALREADY_ASSIGNED')),
      handle: async (request) => {
        const body = readBody(request.body, ['assignee_user_id', 'expected_version']);
        const result = await commands.assignOpsCase(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
          assignmentId: crypto.randomUUID(),
          assigneeUserId: body.assignee_user_id,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/cases/:caseId/escalations',
      operationId: 'escalateOpsCase',
      permission: OPS_CASE_ESCALATE,
      versioned: true,
      errors: caseCommandErrors(error('OPERATIONS_ESCALATION_REASON_UNKNOWN')),
      handle: async (request) => {
        const body = readBody(request.body, ['reason_code', 'expected_version']);
        const result = await commands.escalateOpsCase(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
          escalationId: crypto.randomUUID(),
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/cases/:caseId/notes',
      operationId: 'addOpsCaseNote',
      permission: OPS_CASE_NOTE_ADD,
      versioned: true,
      errors: caseCommandErrors(),
      handle: async (request) => {
        const body = readBody(request.body, ['body_text', 'expected_version']);
        const result = await commands.addInternalNote(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
          noteId: crypto.randomUUID(),
          bodyText: body.body_text,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/cases/:caseId/resolution',
      operationId: 'resolveOpsCase',
      permission: OPS_CASE_RESOLVE,
      versioned: true,
      // FIX-OPS-003 D-4: a case nobody holds cannot be resolved
      errors: caseCommandErrors(error('OPERATIONS_CASE_NOT_TAKEN')),
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.resolveOpsCase(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/cases/:caseId/closure',
      operationId: 'closeOpsCase',
      permission: OPS_CASE_CLOSE,
      versioned: true,
      errors: caseCommandErrors(),
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.closeOpsCase(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
        });
        return ok(result.data);
      },
    }),
  ];
}
