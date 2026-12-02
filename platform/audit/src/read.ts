import type { QueryParam, QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { MAX_AUDIT_ACTION_LENGTH, MAX_AUDIT_TYPE_LENGTH } from './record.js';

/**
 * The staff read of `platform.audit_events` (FIX-PLAT-009, plan decisions D-1, D-2, D-4, D-5).
 *
 * One keyset page of identifiers, actions and times, newest first. The free-text and caller-shaped
 * columns (`reason`, `before_summary`, `after_summary`) are never selected: the statement states
 * only whether each was recorded, so their content cannot leave the database through this read
 * (OD-W8-06 A; OD-PLAT-009-01 A shows them only through `revealAuditEventText`). An identifier
 * is returned only when it is a uuid, a code only when it has the writer's grammar; any other
 * stored value is returned as null and named in `withheld`. This function neither authorises nor
 * audits nor opens a transaction: the caller does all three (`apps/api`, OD-W8-08 A).
 */

/** One page: an implementation bound (the OD-SVC-003-02 list's), not policy. */
export const PLATFORM_READ_PAGE_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE_TOKEN = /^[a-z][a-z0-9_-]*$/;
const ACTION = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/;
const ACTOR_TYPES: readonly string[] = Object.freeze(['user', 'system', 'anonymous']);

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function isAuditTypeToken(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_AUDIT_TYPE_LENGTH && TYPE_TOKEN.test(value)
  );
}

export function isAuditAction(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_AUDIT_ACTION_LENGTH && ACTION.test(value);
}

/** The filters of the staff read; every value is exact and already shaped (the route validates). */
export interface AuditEventQuery {
  /** The changed record: its type alone (an area, FIX-MGMT-013 D-2), or its type and id. */
  readonly resource?: { readonly type: string; readonly id?: string };
  readonly actorId?: string;
  readonly action?: string;
  /** Inclusive lower bound on `occurred_at`. */
  readonly occurredFrom?: Date;
  /** Exclusive upper bound on `occurred_at`. */
  readonly occurredBefore?: Date;
  /** The `audit_id` of the last row of the previous page. */
  readonly after?: string;
}

export type AuditEventField =
  | 'actor_type'
  | 'actor_id'
  | 'action'
  | 'resource_type'
  | 'resource_id'
  | 'request_id'
  | 'correlation_id';

/** One row as the staff read shows it. */
export interface AuditEventView {
  readonly auditId: string;
  readonly actorType: string | null;
  readonly actorId: string | null;
  readonly action: string | null;
  readonly resourceType: string | null;
  readonly resourceId: string | null;
  readonly requestId: string | null;
  readonly correlationId: string | null;
  readonly occurredAt: string;
  readonly reasonRecorded: boolean;
  readonly beforeRecorded: boolean;
  readonly afterRecorded: boolean;
  /** The fields returned as null because the stored value failed its rule (D-5). */
  readonly withheld: readonly AuditEventField[];
}

export interface AuditEventPage {
  readonly rows: readonly AuditEventView[];
  /** The `audit_id` to pass as `after` for the next page; null on the last page. */
  readonly nextAfter: string | null;
}

interface StoredAuditRow extends QueryRow {
  readonly audit_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly occurred_at: Date;
  readonly reason_recorded: boolean;
  readonly before_recorded: boolean;
  readonly after_recorded: boolean;
}

/**
 * The column list of the read. `reason`, `before_summary` and `after_summary` appear only inside
 * `IS NOT NULL`, never as values (`read.test.ts` pins this).
 */
export const AUDIT_READ_COLUMNS =
  'audit_id, actor_type, actor_id, action, resource_type, resource_id, request_id, correlation_id, occurred_at, reason IS NOT NULL AS reason_recorded, before_summary IS NOT NULL AS before_recorded, after_summary IS NOT NULL AS after_recorded';

/** The statement for a query: fixed clauses, every value a bind parameter. */
export function auditEventPageStatement(query: AuditEventQuery): {
  readonly sql: string;
  readonly params: readonly QueryParam[];
} {
  const where: string[] = [];
  const params: QueryParam[] = [];
  const bind = (value: QueryParam): string => {
    params.push(value);
    return `$${String(params.length)}`;
  };
  if (query.resource !== undefined) {
    where.push(`resource_type = ${bind(query.resource.type)}`);
    if (query.resource.id !== undefined) where.push(`resource_id = ${bind(query.resource.id)}`);
  }
  if (query.actorId !== undefined) where.push(`actor_id = ${bind(query.actorId)}`);
  if (query.action !== undefined) where.push(`action = ${bind(query.action)}`);
  if (query.occurredFrom !== undefined) where.push(`occurred_at >= ${bind(query.occurredFrom)}`);
  if (query.occurredBefore !== undefined) where.push(`occurred_at < ${bind(query.occurredBefore)}`);
  if (query.after !== undefined) {
    // an id that names no row compares with NULL and yields an empty page (plan D-4)
    where.push(
      `(occurred_at, audit_id) < (SELECT c.occurred_at, c.audit_id FROM platform.audit_events c WHERE c.audit_id = ${bind(query.after)}::uuid)`,
    );
  }
  const limit = bind(PLATFORM_READ_PAGE_LIMIT + 1);
  const sql = `SELECT ${AUDIT_READ_COLUMNS} FROM platform.audit_events${
    where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`
  } ORDER BY occurred_at DESC, audit_id DESC LIMIT ${limit}`;
  return Object.freeze({ sql, params: Object.freeze(params) });
}

function assertQuery(query: unknown): asserts query is AuditEventQuery {
  if (!isRecord(query)) throw new TypeError('listAuditEventPage: query must be an object');
  const { resource, actorId, action, occurredFrom, occurredBefore, after } = query;
  if (
    resource !== undefined &&
    (!isRecord(resource) ||
      !isAuditTypeToken(resource.type) ||
      (resource.id !== undefined && !isUuid(resource.id)))
  ) {
    throw new TypeError('listAuditEventPage: resource must be { type: a code, id?: a uuid }');
  }
  if (actorId !== undefined && !isUuid(actorId)) {
    throw new TypeError('listAuditEventPage: actorId must be a uuid');
  }
  if (action !== undefined && !isAuditAction(action)) {
    throw new TypeError('listAuditEventPage: action must be lowercase dotted tokens');
  }
  for (const bound of [occurredFrom, occurredBefore]) {
    if (bound !== undefined && !(bound instanceof Date && Number.isFinite(bound.getTime()))) {
      throw new TypeError('listAuditEventPage: time bounds must be valid Dates');
    }
  }
  if (after !== undefined && !isUuid(after)) {
    throw new TypeError('listAuditEventPage: after must be a uuid');
  }
}

/** The field rules of plan section 1.2, applied to one stored row. */
export function presentAuditRow(row: StoredAuditRow): AuditEventView {
  const withheld: AuditEventField[] = [];
  const keep = <T extends string>(
    field: AuditEventField,
    value: T | null,
    rule: (candidate: unknown) => boolean,
  ): T | null => {
    if (value === null) return null;
    if (rule(value)) return value;
    withheld.push(field);
    return null;
  };
  const actorType = keep('actor_type', row.actor_type, (v) => ACTOR_TYPES.includes(v as string));
  const actorId = keep('actor_id', row.actor_id, isUuid);
  const action = keep('action', row.action, isAuditAction);
  const resourceType = keep('resource_type', row.resource_type, isAuditTypeToken);
  const resourceId = keep('resource_id', row.resource_id, isUuid);
  const requestId = keep('request_id', row.request_id, isUuid);
  const correlationId = keep('correlation_id', row.correlation_id, isUuid);
  return Object.freeze({
    auditId: row.audit_id,
    actorType,
    actorId,
    action,
    resourceType,
    resourceId,
    requestId,
    correlationId,
    occurredAt: row.occurred_at.toISOString(),
    reasonRecorded: row.reason_recorded,
    beforeRecorded: row.before_recorded,
    afterRecorded: row.after_recorded,
    withheld: Object.freeze(withheld),
  });
}

/**
 * One page of audit events, newest first, read in the caller's transaction (FIX-PLAT-009). The
 * statement is a read only: it takes no lock beyond an ordinary SELECT, so it never blocks the
 * writer (plan D-9).
 */
export async function listAuditEventPage(
  tx: Transaction,
  query: AuditEventQuery,
): Promise<AuditEventPage> {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError('listAuditEventPage: tx must be a Transaction');
  }
  assertQuery(query);
  const statement = auditEventPageStatement(query);
  const result = await tx.query<StoredAuditRow>(statement.sql, statement.params);
  const more = result.rows.length > PLATFORM_READ_PAGE_LIMIT;
  const page = result.rows.slice(0, PLATFORM_READ_PAGE_LIMIT);
  return Object.freeze({
    rows: Object.freeze(page.map(presentAuditRow)),
    nextAfter: more ? (page.at(-1)?.audit_id ?? null) : null,
  });
}
