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
  OPS_MANUAL_ACTION_AUTHORIZE,
  OPS_MANUAL_ACTION_EXECUTE,
  OPS_MANUAL_ACTION_PROPOSE,
  OPS_QUEUE_READ,
  type OperationsApplication,
  type OperationsPermission,
  QUEUE_PAGE_DEFAULT,
  QUEUE_PAGE_LIMIT,
  type SearchService,
  TIMELINE_PAGE_LIMIT,
} from '@fixora/domain-operations/application';
import {
  type PermissionDefinition,
  authorize,
  requireRecentAuthentication,
} from '@fixora/platform-auth';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { StatusNotifier } from '@fixora/platform-realtime';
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
  /**
   * FIX-OPSW-014 D-2: the notifier of the queue and case streams. Present only where the process has
   * its stream settings; without it the two `/events` routes are not mounted and nothing is published.
   */
  readonly stream?: { readonly notifier: StatusNotifier };
}

/** The stream resource types of FIX-OPSW-014 D-1. */
export const OPS_QUEUE_STREAM = 'ops-queue';
export const OPS_CASE_STREAM = 'ops-case';

/**
 * FIX-OPS-002 Part 2 (plan D-26): the permission of each kind's owning staff route, by kind.
 * Executing a manual action needs the executor to hold it as well as `ops-manual-action.execute`,
 * so Operations never lets a person run an owning command they could not run on its own route
 * (invariant 5). The composition module (`routes/index.ts`) supplies it, because naming the owning
 * domains' keys here would make this module reach their application entries (ADR-0011 T1). A kind
 * with no entry is refused.
 */
export type ManualActionOwningPermissions = Readonly<Record<string, PermissionDefinition>>;

/**
 * FIX-OPSW-003 D-3 (OD-W8-19 A): the search port of one request, built by the composition module
 * from each domain's own staff read and the caller's keys (`routes/index.ts`), for the same reason.
 */
export type OperationalSearchOf = (request: ApiRequest) => SearchService;

/** Whether the session's sign-in is within the staff power-action window (ADR-0014 decision 2). */
function signedInRecently(request: ApiRequest): boolean {
  const principal = request.principal;
  if (principal.kind !== 'authenticated') return false;
  try {
    requireRecentAuthentication(principal, { now: new Date() });
    return true;
  } catch {
    // fail closed: a stale, untimed or unreadable sign-in is not recent
    return false;
  }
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
    throw requestInvalid([...new Set([...unknown, ...repeated])].sort(), unknown);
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

/** The timeline's `limit`: an integer from 1 to `TIMELINE_PAGE_LIMIT` (plan D-17). */
function timelineLimit(value: string): number {
  if (!/^[0-9]{1,2}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit < 1 || limit > TIMELINE_PAGE_LIMIT) throw requestInvalid(['limit']);
  return limit;
}

/** The versioned command's `expected_version`, validated by the pipeline (FIX-API-004). */
function expectedVersionOf(request: ApiRequest): number {
  if (request.expectedVersion === undefined) throw requestInvalid(['expected_version']);
  return request.expectedVersion;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });
const accepted = (data: unknown): ApiResponse => ({ status: 202, data: data as JsonValue });

export function operationsRoutes(
  options: OperationsRoutesOptions,
  owningPermissions: ManualActionOwningPermissions,
  searchOf: OperationalSearchOf,
): RouteDefinition[] {
  const { commands, queries } = options.application;
  const notifier = options.stream?.notifier;

  /**
   * FIX-OPSW-014 D-3: says that a case, and the queue it is in, changed. Called only after the
   * command's transaction committed. A notice holds the resource type, its id and the case's version,
   * nothing of the case. Publishing never fails a request: the stream is a hint, and every screen
   * reads again on its next `sync`.
   */
  function publishCaseChanged(data: unknown, withVersion = true): void {
    if (notifier === undefined) return;
    const summary = isRecord(data) && isRecord(data.case) ? data.case : undefined;
    if (summary === undefined || typeof summary.id !== 'string' || !UUID.test(summary.id)) return;
    try {
      notifier.publish({
        resource: { type: OPS_CASE_STREAM, id: summary.id },
        ...(withVersion && typeof summary.version === 'number' ? { version: summary.version } : {}),
      });
      const queueId = summary.ops_queue_id;
      if (typeof queueId === 'string' && UUID.test(queueId)) {
        notifier.publish({ resource: { type: OPS_QUEUE_STREAM, id: queueId } });
      }
    } catch {
      // a notifier fault is never the command's
    }
  }

  /** A stream of one record's notices (D-1): a platform key, the path's id, 404 for any other id. */
  function stream(
    path: string,
    operationId: string,
    permission: OperationsPermission,
    type: string,
    param: string,
  ): RouteDefinition[] {
    if (notifier === undefined) return [];
    return [
      defineRoute({
        method: 'GET',
        path: `${API_PREFIX}/manage/ops${path}`,
        operationId,
        auth: 'authenticated',
        stream: {
          permission: permission.permission,
          scope: 'platform',
          // a malformed id is no resource: the pipeline answers 404 before it authorises
          resource: (request) => {
            const id = request.params[param];
            return { type, id: id !== undefined && UUID.test(id) ? id : '' };
          },
          notifier,
        },
      }),
    ];
  }

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: OperationsPermission;
    readonly versioned?: boolean;
    /** OD-W8-24 A: a sign-in within 15 minutes (the execute route only). */
    readonly power?: boolean;
    /** Runs before any transaction (the execute route's owning-permission check, D-26). */
    readonly resource?: (request: ApiRequest) => Promise<undefined>;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
    /** The handler publishes its own notices (the execute route, around its owning call). */
    readonly publishesItself?: boolean;
  }): RouteDefinition {
    // FIX-OPSW-014 D-3: every command says the case changed once its transaction committed; a
    // replayed answer runs no handler, so it publishes nothing
    const handle =
      notifier === undefined || input.method !== 'POST' || input.publishesItself === true
        ? input.handle
        : async (request: ApiRequest): Promise<ApiResponse> => {
            const response = await input.handle(request);
            request.afterCommit?.(() => {
              publishCaseChanged('data' in response ? response.data : undefined);
            });
            return response;
          };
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
      // D-7: no case route is a staff power action; Part 2 D-28: the manual-action execute is
      access: staffAccess(
        Object.freeze({
          permission: input.permission.permission,
          ...(input.resource === undefined ? {} : { resource: input.resource }),
        }),
        { powerAction: input.power === true },
      ),
      errors: input.errors,
      handle,
    });
  }

  /** FIX-OPS-003 D-13: the machine's refusals of a kind, record type, reason or closed case. */
  const MANUAL_ACTION_RULE_ERRORS = [
    error('OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN'),
    error('OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED'),
    error('OPERATIONS_MANUAL_ACTION_REASON_REQUIRED'),
    error('OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN'),
  ];
  /** The errors every command on an existing manual action may answer. */
  const actionCommandErrors = [
    REQUEST_INVALID,
    error('OPERATIONS_MANUAL_ACTION_NOT_FOUND'),
    VERSION_CONFLICT,
    error('OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED'),
    ...MANUAL_ACTION_RULE_ERRORS,
    WRITE_CONFLICT,
    WRITE_REJECTED,
  ];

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
        return ok(await queries.listOpsQueues(actingUser(request)));
      },
    }),
    route({
      method: 'GET',
      path: '/queues/:queueId/cases',
      operationId: 'listOpsQueueCases',
      permission: OPS_QUEUE_READ,
      errors: [REQUEST_INVALID, error('OPERATIONS_QUEUE_NOT_FOUND')],
      handle: async (request) => {
        readQuery(request, ['limit', 'state', 'assignee', 'order']);
        const queueId = pathId(request, 'queueId', 'queue_id');
        // FIX-OPSW-002 D-1: the filters' values are checked by the query; `assignee=me` is the
        // signed-in actor, never an id the request names.
        const optional = (name: string) => {
          const value = request.query.get(name);
          return value === null ? {} : { [name]: value };
        };
        return ok(
          await queries.listOpsQueueCases(actingUser(request), queueId, {
            limit: pageLimit(request.query.get('limit')),
            ...optional('state'),
            ...optional('assignee'),
            ...optional('order'),
          }),
        );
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
    // FIX-OPS-004 Part A2 (plan D-17): the case subject's unified timeline, a projection
    route({
      method: 'GET',
      path: '/cases/:caseId/timeline',
      operationId: 'getOpsCaseTimeline',
      permission: OPS_CASE_READ,
      errors: [REQUEST_INVALID, CASE_NOT_FOUND],
      handle: async (request) => {
        readQuery(request, ['after', 'limit']);
        const after = request.query.get('after');
        const limit = request.query.get('limit');
        return ok(
          await queries.getUnifiedTimeline(pathId(request, 'caseId', 'case_id'), {
            ...(after === null ? {} : { after: after.toLowerCase() }),
            ...(limit === null ? {} : { limit: timelineLimit(limit) }),
          }),
        );
      },
    }),
    // FIX-OPSW-003 D-1 to D-6: one search by a key the server allows; POST so the text is never in a
    // URL or a request log line. Each kind is answered only to a holder of its own read key (D-4).
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/ops/search`,
      operationId: 'searchOperationalEntities',
      auth: 'authenticated',
      body: 'json',
      access: staffAccess(Object.freeze({ permission: OPS_CASE_READ.permission })),
      errors: [REQUEST_INVALID, error('OPERATIONS_SEARCH_KEY_REFUSED')],
      handle: async (request) =>
        ok(
          await queries.searchOperationalEntities(
            actingUser(request),
            request.body,
            searchOf(request),
          ),
        ),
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
    // ---- FIX-OPS-002 Part 2: manual actions (plan D-19 to D-28) ---------------------------------
    route({
      method: 'POST',
      path: '/cases/:caseId/manual-actions',
      operationId: 'proposeOpsManualAction',
      permission: OPS_MANUAL_ACTION_PROPOSE,
      versioned: true,
      errors: [
        REQUEST_INVALID,
        CASE_NOT_FOUND,
        VERSION_CONFLICT,
        ...MANUAL_ACTION_RULE_ERRORS,
        WRITE_CONFLICT,
        WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'action_kind',
          'target_type',
          'target_id',
          'reason_code',
          'expected_version',
          // FIX-OPS-006 D-2: the kind's input; its shape is the kind's declaration, checked by the command
          'input',
        ]);
        const result = await commands.proposeManualAction(transactionOf(request), {
          actor: actingUser(request),
          caseId: pathId(request, 'caseId', 'case_id'),
          expectedVersion: expectedVersionOf(request),
          actionId: crypto.randomUUID(),
          actionKind: body.action_kind,
          targetType: body.target_type,
          targetId: body.target_id,
          reasonCode: body.reason_code,
          recordedInput: body.input,
        });
        return created(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manual-actions/:actionId/authorization',
      operationId: 'authorizeOpsManualAction',
      permission: OPS_MANUAL_ACTION_AUTHORIZE,
      versioned: true,
      errors: [
        ...actionCommandErrors,
        error('OPERATIONS_SECOND_PERSON_REQUIRED'),
        error('OPERATIONS_FRESH_SIGN_IN_REQUIRED'),
        error('OPERATIONS_MONEY_AMOUNT_UNNAMED'),
      ],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.authorizeManualAction(transactionOf(request), {
          actor: actingUser(request),
          actionId: pathId(request, 'actionId', 'manual_action_id'),
          expectedVersion: expectedVersionOf(request),
          // FIX-OPS-003 D-7: computed here from the session, never a body field
          signedInRecently: signedInRecently(request),
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manual-actions/:actionId/execution',
      operationId: 'executeOpsManualAction',
      permission: OPS_MANUAL_ACTION_EXECUTE,
      versioned: true,
      // OD-W8-24 A: executing changes another domain's record on a person's say: a power action
      power: true,
      // D-26: the executor also holds the kind's owning permission, checked before any transaction
      resource: async (request) => {
        // the route's own key first, so a caller without it learns nothing about the action
        await authorize(
          { principal: request.principal, permission: OPS_MANUAL_ACTION_EXECUTE.permission },
          { authorizer: request.authorizer },
        );
        const action = await queries.getManualAction(
          pathId(request, 'actionId', 'manual_action_id'),
        );
        const owning = owningPermissions[action.action_kind];
        if (owning === undefined)
          throw new AppError(error('OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN'));
        await authorize(
          { principal: request.principal, permission: owning },
          { authorizer: request.authorizer },
        );
        return undefined;
      },
      errors: actionCommandErrors,
      publishesItself: true,
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.executeManualAction(transactionOf(request), {
          actor: actingUser(request),
          actionId: pathId(request, 'actionId', 'manual_action_id'),
          expectedVersion: expectedVersionOf(request),
          executionOperationId: crypto.randomUUID(),
        });
        // D-24: the claim is saved; the one owning-domain call runs after it commits, outside any
        // transaction, and its answer is recorded in a transaction of its own. A replay of this
        // key answers the stored 202 and calls nothing (no afterReplay: never a second call)
        const call = result.call;
        if (request.afterCommit === undefined) {
          throw new Error('the manual-action execute route was reached without afterCommit');
        }
        request.afterCommit(async () => {
          // FIX-OPSW-014 D-3: the claim is visible now, and the recorded result when it is known
          publishCaseChanged(result.data);
          try {
            await options.application.completeManualActionExecution(call);
          } finally {
            publishCaseChanged(result.data, false);
          }
        });
        return accepted(result.data);
      },
    }),
    ...stream(
      '/queues/:queueId/events',
      'streamOpsQueueEvents',
      OPS_QUEUE_READ,
      OPS_QUEUE_STREAM,
      'queueId',
    ),
    ...stream(
      '/cases/:caseId/events',
      'streamOpsCaseEvents',
      OPS_CASE_READ,
      OPS_CASE_STREAM,
      'caseId',
    ),
  ];
}
