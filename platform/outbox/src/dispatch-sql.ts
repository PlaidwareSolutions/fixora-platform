/**
 * The dispatcher side of `platform.outbox_events` and the `platform.job_failures` table (FIX-EVT-003,
 * decisions D2 and D3; migration `0005_outbox-dispatch.sql`). Every value is a bind parameter; the
 * clock is the dispatcher's, passed in, so a tick is deterministic under test. Internal.
 */

/** Unpublished, not parked, due; oldest first; rows another dispatcher holds are skipped. */
export const CLAIM_DUE_EVENTS_SQL =
  'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, attempt_count, last_error, next_attempt_at FROM platform.outbox_events WHERE published_at IS NULL AND parked_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= $1) ORDER BY recorded_at, id LIMIT $2 FOR UPDATE SKIP LOCKED';

export const MARK_PUBLISHED_SQL =
  'UPDATE platform.outbox_events SET published_at = $2 WHERE id = $1 AND published_at IS NULL';

export const RECORD_DISPATCH_FAILURE_SQL =
  'UPDATE platform.outbox_events SET attempt_count = attempt_count + 1, last_error = $2, next_attempt_at = $3 WHERE id = $1 AND published_at IS NULL';

export const PARK_EVENT_SQL =
  'UPDATE platform.outbox_events SET attempt_count = attempt_count + 1, last_error = $2, next_attempt_at = NULL, parked_at = $3 WHERE id = $1 AND published_at IS NULL';

export const RETRY_PARKED_SQL =
  'UPDATE platform.outbox_events SET parked_at = NULL, next_attempt_at = NULL, attempt_count = 0, last_error = NULL WHERE id = $1 AND published_at IS NULL AND parked_at IS NOT NULL';

/** G-PROD-006-2: the row a restart decides on, locked so that two restarts take turns. */
export const READ_PARKED_FOR_RESTART_SQL =
  'SELECT recorded_at, published_at, parked_at, attempt_count, last_error FROM platform.outbox_events WHERE id = $1 FOR UPDATE';

/** G-PROD-006-2: which of the events have a dispatch failure record, open or resolved. */
export const WAS_EVER_PARKED_SQL =
  'SELECT job_id FROM platform.job_failures WHERE job_type = $1 AND job_id = ANY($2::text[])';

export const READ_DISPATCH_FAILURES_SQL =
  'SELECT id, event_type, attempt_count, last_error, next_attempt_at, parked_at, recorded_at, correlation_id FROM platform.outbox_events WHERE published_at IS NULL AND attempt_count > 0 ORDER BY recorded_at, id LIMIT $1';

/** One open row per (job_type, job_id); a repeated failure updates the count, code and last time; a reopened (resolved) record restarts its first failure time and clears its resolution time (FIX-DATA-007 D6). */
export const UPSERT_JOB_FAILURE_SQL =
  "INSERT INTO platform.job_failures (job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, 'open') ON CONFLICT (job_type, job_id) DO UPDATE SET last_error_code = CASE WHEN platform.job_failures.status = 'open' AND platform.job_failures.last_error_code = $9 THEN platform.job_failures.last_error_code ELSE EXCLUDED.last_error_code END, attempt_count = EXCLUDED.attempt_count, first_failed_at = CASE WHEN platform.job_failures.status = 'resolved' THEN EXCLUDED.first_failed_at ELSE platform.job_failures.first_failed_at END, last_failed_at = EXCLUDED.last_failed_at, status = 'open', resolved_at = NULL RETURNING last_error_code";

/** Resolution records its time on the database clock; resolved records expire one year after it (FIX-DATA-007 D6). */
export const RESOLVE_JOB_FAILURE_SQL =
  "UPDATE platform.job_failures SET status = 'resolved', resolved_at = now() WHERE job_type = $1 AND job_id = $2 AND status = 'open'";

/** A record that is not open stays as it is, and a late answer never moves the time back. */
export const RENEW_OPEN_JOB_FAILURE_SQL =
  "UPDATE platform.job_failures SET last_failed_at = GREATEST(last_failed_at, $3::timestamptz) WHERE job_type = $1 AND job_id = $2 AND status = 'open'";

/** Closes a record only once nothing failed for `$3` milliseconds. */
export const RESOLVE_QUIET_JOB_FAILURE_SQL =
  "UPDATE platform.job_failures SET status = 'resolved', resolved_at = now() WHERE job_type = $1 AND job_id = $2 AND status = 'open' AND last_failed_at <= now() - make_interval(secs => $3::float8 / 1000)";

/** Closes every open record of a job type but those named in `$2`. */
export const RESOLVE_OTHER_JOB_FAILURES_SQL =
  "UPDATE platform.job_failures SET status = 'resolved', resolved_at = now() WHERE job_type = $1 AND job_id <> ALL($2::text[]) AND status = 'open'";

export const JOB_FAILURE_OPEN_WITH_SQL =
  "SELECT 1 FROM platform.job_failures WHERE job_type = $1 AND job_id = $2 AND status = 'open' AND last_error_code = $3";

export const READ_OPEN_JOB_FAILURES_SQL =
  "SELECT id, job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status, ops_case_id FROM platform.job_failures WHERE status = 'open' ORDER BY last_failed_at, id LIMIT $1";

/**
 * FIX-DATA-007 expiry statements (decision D4), internal. `$1` is the cutoff, `$2` the batch limit.
 * Delivered rows only: an unpublished or parked row has a null `published_at` and is never deleted
 * ("do not delete failed events to clear a queue"). Resolved failure records only: an open record
 * never expires. Each scan is served by a partial index of migration `0011`
 * (`outbox_events_published_idx`, `job_failures_resolved_idx`), and rows another transaction holds
 * are skipped, never waited on.
 */
export const EXPIRE_DELIVERED_EVENTS_SQL =
  'DELETE FROM platform.outbox_events WHERE id IN (SELECT id FROM platform.outbox_events WHERE published_at IS NOT NULL AND published_at <= $1 ORDER BY published_at LIMIT $2 FOR UPDATE SKIP LOCKED)';

export const OLDEST_DELIVERED_OVERDUE_SQL =
  'SELECT min(published_at) AS anchor FROM platform.outbox_events WHERE published_at IS NOT NULL AND published_at <= $1';

export const EXPIRE_RESOLVED_FAILURES_SQL =
  "DELETE FROM platform.job_failures WHERE id IN (SELECT id FROM platform.job_failures WHERE status = 'resolved' AND resolved_at <= $1 ORDER BY resolved_at LIMIT $2 FOR UPDATE SKIP LOCKED)";

export const OLDEST_RESOLVED_OVERDUE_SQL =
  "SELECT min(resolved_at) AS anchor FROM platform.job_failures WHERE status = 'resolved' AND resolved_at <= $1";

/**
 * FIX-EVT-003B (decision D2; migration `0022_outbox-redispatch.sql`): the redispatch sweep's reads
 * and its one write. `$1` and `$2` are the keyset position (`published_at`, `id`; the epoch and the
 * nil uuid start a scan), `$3` the page size. Published rows the sweep still watches, oldest first,
 * served by the partial index `outbox_events_redispatch_idx`; no lock is taken (the sweep is a
 * read-decide-write over rows whose event columns are immutable, and the settle is idempotent).
 */
export const READ_WATCHED_EVENTS_SQL =
  'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, attempt_count, last_error, next_attempt_at, published_at FROM platform.outbox_events WHERE published_at IS NOT NULL AND redispatch_settled_at IS NULL AND (published_at, id) > ($1, $2::uuid) ORDER BY published_at, id LIMIT $3';

/** The one stored event a delivered job names (`stored-event.ts`); served by the primary key. */
export const READ_MATCHING_EVENT_SQL =
  'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, attempt_count, last_error, next_attempt_at FROM platform.outbox_events WHERE id = $1 AND event_type = $2 AND event_version = $3 AND aggregate_type = $4 AND aggregate_id = $5 AND payload_json = $6::jsonb';

export const SETTLE_REDISPATCH_SQL =
  'UPDATE platform.outbox_events SET redispatch_settled_at = $2 WHERE id = ANY($1::uuid[]) AND published_at IS NOT NULL AND redispatch_settled_at IS NULL';

export const READ_OPEN_JOB_FAILURE_KEYS_SQL =
  "SELECT job_type, job_id FROM platform.job_failures WHERE status = 'open' AND job_type = ANY($1::text[]) AND job_id = ANY($2::text[])";

/**
 * FIX-INT-004 (plan D-6): the recorded rows of the given event types in source order (the instant
 * to the millisecond, then the id), after a position. Published or not: a committed row is a fact
 * that happened, and a reader that replays must not miss one the dispatcher has yet to mark. Only
 * the reference, type, instant and market are read: never the payload, the actor or the metadata.
 */
export const READ_RECORDED_EVENTS_OF_TYPES_SQL =
  "SELECT id, event_type, date_trunc('milliseconds', occurred_at) AS occurred_at, market_id FROM platform.outbox_events WHERE event_type = ANY($1::text[]) AND (date_trunc('milliseconds', occurred_at), id) > ($2::timestamptz, $3::uuid) ORDER BY date_trunc('milliseconds', occurred_at), id LIMIT $4";

export const READ_NEWEST_RECORDED_EVENT_OF_TYPES_SQL =
  "SELECT id, date_trunc('milliseconds', occurred_at) AS occurred_at FROM platform.outbox_events WHERE event_type = ANY($1::text[]) ORDER BY date_trunc('milliseconds', occurred_at) DESC, id DESC LIMIT 1";
