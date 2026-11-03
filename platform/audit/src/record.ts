import type { ActorType } from '@fixora/event-types';
import { type JsonValue, type Transaction, jsonParam } from '@fixora/platform-database';
import { type SystemActorRegistry, actorViolation } from '@fixora/platform-events';
import { getContext } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

/**
 * Implementation safety bounds for an audit record. They protect the table and every reader from
 * unbounded input and stop whole-aggregate snapshots; they are not business, security or API
 * policy, and no source fixes them.
 */
export const MAX_AUDIT_TYPE_LENGTH = 64;
export const MAX_AUDIT_ACTION_LENGTH = 128;
export const MAX_AUDIT_IDENTIFIER_LENGTH = 256;
export const MAX_AUDIT_REASON_LENGTH = 1000;
export const MAX_AUDIT_SUMMARY_BYTES = 16_384;

/** An actor or resource type: lowercase letters, digits, `_` and `-`, starting with a letter. */
const TYPE_TOKEN = /^[a-z][a-z0-9_-]*$/;
/** An action: one or more such tokens joined by dots, for example `case.close`. */
const ACTION = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Who performed the action, as the caller's server-side state knows it: an ADR-0012 actor
 * (FIX-ID-001). `user` with the internal `identity` User id, never a provider subject, e-mail or
 * phone (R3); `system` with a registered system actor's id (R4); `anonymous` with the registry's
 * single anonymous entry (R5). A role name is never an actor type (R6). Nothing here derives an
 * actor from a request, a credential or a provider subject.
 */
export interface AuditActor {
  readonly type: ActorType;
  readonly id: string;
}

/** What the action targeted. */
export interface AuditResource {
  readonly type: string;
  readonly id: string;
}

/**
 * One audit event (Data Architecture Specification section 14). `before` and `after` are short
 * summaries of the change, never snapshots, and never carry secrets, credentials, tokens,
 * credential documents, raw media or unnecessary personal data (Initial Deployment Specification
 * sections 46 and 61). `reason` is required wherever the owning domain requires one, for example a
 * manual override; this package does not decide where.
 */
export interface AuditEventInput {
  readonly actor: AuditActor;
  readonly action: string;
  readonly resource?: AuditResource;
  readonly reason?: string;
  readonly before?: JsonValue;
  readonly after?: JsonValue;
}

export interface RecordedAuditEvent {
  /** The database-generated identifier of the new row. */
  readonly auditId: string;
}

/** The one statement this package sends; every value is a bind parameter. */
export const INSERT_AUDIT_EVENT_SQL =
  'INSERT INTO platform.audit_events (actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, reason, request_id, correlation_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING audit_id';

function isTypeToken(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_AUDIT_TYPE_LENGTH && TYPE_TOKEN.test(value)
  );
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_AUDIT_IDENTIFIER_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

function readResource(value: unknown): { type: string; id: string } {
  if (!isRecord(value) || !isTypeToken(value.type) || !isIdentifier(value.id)) {
    throw new TypeError(
      `recordAuditEvent: resource must be { type, id } with a lowercase type of at most ${String(MAX_AUDIT_TYPE_LENGTH)} characters and a non-blank id without control characters of at most ${String(MAX_AUDIT_IDENTIFIER_LENGTH)}`,
    );
  }
  return { type: value.type, id: value.id };
}

/** ADR-0012 R2 to R5 through `actorViolation`; each field is read once, and the message names the rule, never the value. */
function readActor(
  value: unknown,
  registry: SystemActorRegistry | undefined,
): { type: string; id: string } {
  const { type, id } = isRecord(value) ? value : { type: undefined, id: undefined };
  const violation =
    registry === undefined ? actorViolation(type, id) : actorViolation(type, id, registry);
  if (violation !== undefined) {
    throw new TypeError(
      `recordAuditEvent: actor must be { type, id } with an ADR-0012 actor type (user, system or anonymous) and a uuid id that type allows (${violation})`,
    );
  }
  return { type: type as string, id: id as string };
}

function summaryParam(value: unknown, field: 'before' | 'after') {
  if (value === undefined) return null;
  let param;
  try {
    param = jsonParam(value as JsonValue);
  } catch (error) {
    throw new TypeError(`recordAuditEvent: ${field} must be a JSON summary`, { cause: error });
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_AUDIT_SUMMARY_BYTES) {
    throw new TypeError(
      `recordAuditEvent: ${field} must be a summary of at most ${String(MAX_AUDIT_SUMMARY_BYTES)} bytes, not a snapshot`,
    );
  }
  return param;
}

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

/**
 * Test-only options (FIX-ID-002 decision D10). `registry` replaces the system-actor registry the
 * actor is checked against, in the manner of `actorViolation`'s own argument and FIX-DATA-007's
 * `createHttpIdempotencyRetention({ registry })`, so a suite can record the audit row of a command
 * invoked by a test system actor before the real registry holds one. Production callers pass
 * nothing and the registry is `SYSTEM_ACTORS`.
 */
export interface RecordAuditEventOptions {
  readonly registry?: SystemActorRegistry;
}

/**
 * Records one audit event in the caller's transaction (FIX-SEC-003), so the audited change and its
 * audit record commit together or not at all (Data Architecture Specification section 11). This
 * package never opens, commits or rolls back a transaction.
 *
 * - The correlation and request identifiers are those of the current unit of work
 *   (`@fixora/platform-observability`); outside one, recording is refused, so no audit row lacks
 *   its correlation.
 * - Invalid input, an actor that ADR-0012 R2 to R5 refuses (`actorViolation` of
 *   `@fixora/platform-events`), or a missing unit-of-work context, is a programming error: a
 *   `TypeError` thrown before any statement is sent. Thrown inside the caller's transaction callback, it rolls the
 *   whole transaction back.
 * - A database failure keeps its FIX-DATA-003 code and likewise rolls the transaction back.
 * - The row is append-only: there is no update, delete or read function here, and the database
 *   rejects UPDATE, DELETE and TRUNCATE on `platform.audit_events` (migration `0002`).
 *
 * Nothing is logged here; the transaction already writes its own log line.
 */
export async function recordAuditEvent(
  tx: Transaction,
  input: AuditEventInput,
  options: RecordAuditEventOptions = {},
): Promise<RecordedAuditEvent> {
  if (!isTransaction(tx)) throw new TypeError('recordAuditEvent: tx must be a Transaction');
  if (!isRecord(input)) throw new TypeError('recordAuditEvent: input must be an object');
  if (!isRecord(options)) throw new TypeError('recordAuditEvent: options must be an object');
  const registry: unknown = options.registry;
  if (registry !== undefined && (!isRecord(registry) || !Array.isArray(registry.entries))) {
    throw new TypeError('recordAuditEvent: options.registry must be a system-actor registry');
  }
  const actor = readActor(input.actor, registry as SystemActorRegistry | undefined);
  const action: unknown = input.action;
  if (
    typeof action !== 'string' ||
    action.length > MAX_AUDIT_ACTION_LENGTH ||
    !ACTION.test(action)
  ) {
    throw new TypeError(
      `recordAuditEvent: action must be lowercase dotted tokens of at most ${String(MAX_AUDIT_ACTION_LENGTH)} characters`,
    );
  }
  const resource = input.resource === undefined ? undefined : readResource(input.resource);
  const reason: unknown = input.reason;
  if (
    reason !== undefined &&
    (typeof reason !== 'string' ||
      reason.trim() === '' ||
      reason.length > MAX_AUDIT_REASON_LENGTH ||
      CONTROL_CHARACTER.test(reason.replace(/[\n\t]/g, '')))
  ) {
    throw new TypeError(
      `recordAuditEvent: reason must be non-blank text of at most ${String(MAX_AUDIT_REASON_LENGTH)} characters`,
    );
  }
  const before = summaryParam(input.before, 'before');
  const after = summaryParam(input.after, 'after');

  const context = getContext();
  if (context === undefined) {
    throw new TypeError(
      'recordAuditEvent: no unit-of-work context; an audit record needs the correlation of the request or job that caused it',
    );
  }

  const result = await tx.query<{ audit_id: unknown }>(INSERT_AUDIT_EVENT_SQL, [
    actor.type,
    actor.id,
    action,
    resource?.type ?? null,
    resource?.id ?? null,
    before,
    after,
    reason ?? null,
    context.request_id ?? null,
    context.correlation_id,
  ]);
  const auditId = result.rows[0]?.audit_id;
  if (typeof auditId !== 'string') {
    throw new Error('recordAuditEvent: the insert did not return an audit_id');
  }
  return Object.freeze({ auditId });
}
