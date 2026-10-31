/** The table of migration `0004_idempotency-records.sql` of `@fixora/platform-database`. */
export const IDEMPOTENCY_TABLE = 'platform.idempotency_records';

/** The operation namespace of processed-event markers; FIX-API-003 uses its own prefix. */
export const CONSUMER_OPERATION_PREFIX = 'event-consumer:';

/**
 * The one statement this package sends (FIX-EVT-004, decision D3). The row is visible only once
 * the consumer's transaction, effects included, commits, so `completed` is accurate at that moment.
 * A concurrent duplicate waits on the uncommitted row and then sees the conflict. Internal.
 */
/** Releases a marker whose handler failed, so a caller that swallows the error stores no false `completed`. Internal. */
export const RELEASE_PROCESSED_EVENT_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

export const CLAIM_PROCESSED_EVENT_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, status) VALUES ($1, $2, 'completed') ON CONFLICT (operation, idempotency_key) DO NOTHING";
