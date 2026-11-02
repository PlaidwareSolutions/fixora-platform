/**
 * @fixora/platform-audit/testing (FIX-ID-001, decision D14).
 *
 * A test-only reader of `platform.audit_events`, so a domain's integration suite can prove what its
 * operation recorded without naming a `platform` table in its own SQL
 * (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`). Test-only by contract; the shared lint preset refuses the
 * import outside test files. The root entry stays write-only: production code never reads audit
 * records through this package.
 */
import type { Database, QueryRow } from '@fixora/platform-database';

/** One stored audit row, every column as the driver returns it. */
export interface AuditEventRow extends QueryRow {
  readonly audit_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly before_summary: unknown;
  readonly after_summary: unknown;
  readonly reason: string | null;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly occurred_at: Date;
}

export interface AuditEventFilter {
  /** The actor whose rows are read: an internal User id or a system actor id. */
  readonly actorId: string;
}

/** The one statement of the reader; the actor id is a bind parameter. */
export const SELECT_AUDIT_EVENTS_BY_ACTOR_SQL =
  'SELECT audit_id, actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, reason, request_id, correlation_id, occurred_at FROM platform.audit_events WHERE actor_id = $1 ORDER BY occurred_at, audit_id';

/**
 * Every audit row of one actor, oldest first, read in its own transaction on the given handle.
 * Frozen rows; an empty array when the actor has none.
 */
export async function readAuditEvents(
  database: Database,
  filter: AuditEventFilter,
): Promise<readonly AuditEventRow[]> {
  if (typeof filter.actorId !== 'string' || filter.actorId === '') {
    throw new TypeError('readAuditEvents: filter.actorId must be a non-empty string');
  }
  const result = await database.transaction((tx) =>
    tx.query<AuditEventRow>(SELECT_AUDIT_EVENTS_BY_ACTOR_SQL, [filter.actorId]),
  );
  return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
}
