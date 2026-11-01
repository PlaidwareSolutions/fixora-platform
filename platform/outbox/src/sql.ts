/** The table of migration `0003_outbox-events.sql` of `@fixora/platform-database`. */
export const OUTBOX_TABLE = 'platform.outbox_events';

/**
 * The one write this package sends (FIX-EVT-002, decision D4); every value is a bind parameter.
 * `published_at`, `attempt_count` and `last_error` take their defaults: they belong to the
 * dispatcher (FIX-EVT-003). Internal: a row enters the table only through `append`.
 */
export const INSERT_OUTBOX_EVENT_SQL =
  'INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)';

/**
 * The workflow health read (FIX-OBS-003, decision D2): rows still due or retrying, rows parked, the
 * oldest of the former and the open job failures, in one statement over the partial indexes on
 * unpublished rows and open failures. Internal.
 */
export const OUTBOX_HEALTH_SQL =
  "SELECT (SELECT count(*) FROM platform.outbox_events WHERE published_at IS NULL AND parked_at IS NULL)::text AS pending, (SELECT count(*) FROM platform.outbox_events WHERE published_at IS NULL AND parked_at IS NOT NULL)::text AS parked, (SELECT min(recorded_at) FROM platform.outbox_events WHERE published_at IS NULL AND parked_at IS NULL) AS oldest_pending, (SELECT count(*) FROM platform.job_failures WHERE status = 'open')::text AS open_failures";

/** The one read (decision D5), served by the partial index on unpublished rows. Internal. */
export const OUTBOX_BACKLOG_SQL =
  'SELECT count(*)::text AS unpublished, min(recorded_at) AS oldest FROM platform.outbox_events WHERE published_at IS NULL';
