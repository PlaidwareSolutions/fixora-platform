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

/** The operation namespace of HTTP idempotency records (FIX-API-003): `http:<operationId>`. */
export const HTTP_OPERATION_PREFIX = 'http:';

/**
 * FIX-API-003 statements, all internal. The lock is transaction-scoped and tried, never waited for:
 * a concurrent request with the same key is answered at once. A hash collision between two keys only
 * yields a spurious, retryable in-progress answer; the record itself is keyed exactly.
 */
export const TRY_KEY_LOCK_SQL =
  'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked';

export const READ_HTTP_RECORD_SQL =
  'SELECT request_hash, status, response_snapshot_or_hash FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

export const CLAIM_HTTP_RECORD_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, actor_id, request_hash, status) VALUES ($1, $2, $3, $4, 'in_progress')";

export const COMPLETE_HTTP_RECORD_SQL =
  "UPDATE platform.idempotency_records SET status = 'completed', response_snapshot_or_hash = $3 WHERE operation = $1 AND idempotency_key = $2";

/** Releases a claim whose handler failed, or a stale record nothing executes any more. Internal. */
export const RELEASE_HTTP_RECORD_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

/** The operation namespace of webhook receipt markers (FIX-API-005): `webhook:<namespace>.<provider>`. */
export const WEBHOOK_OPERATION_PREFIX = 'webhook:';

/**
 * FIX-API-005 statements, all internal. A committed receipt is read without any lock; an unfinished
 * one is behind the same tried, never-waited transaction-scoped advisory lock as an HTTP key, so a
 * concurrent delivery is answered at once and never waits on the other transaction's row (D6, amended
 * in review). The marker is written `completed` inside the transaction that carries the handler's
 * effects. The body hash is kept for diagnosis only.
 */
export const TRY_WEBHOOK_LOCK_SQL =
  'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked';

export const CLAIM_WEBHOOK_RECEIPT_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, request_hash, status) VALUES ($1, $2, $3, 'completed') ON CONFLICT (operation, idempotency_key) DO NOTHING";

export const READ_WEBHOOK_RECEIPT_SQL =
  'SELECT request_hash FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

export const RELEASE_WEBHOOK_RECEIPT_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';
