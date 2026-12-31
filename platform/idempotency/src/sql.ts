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

/**
 * The processed-event marker (FIX-EVT-004). Since FIX-ID-004 (decision D13) it is stamped with the
 * `consumer-dedupe-marker` window of the retention registry (`$3` years, `$4` days, UTC), or with a
 * null `expires_at` while that class is deferred (both null).
 */
export const CLAIM_PROCESSED_EVENT_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, status, expires_at) VALUES ($1, $2, 'completed', CASE WHEN $3::int IS NULL THEN NULL ELSE (now() AT TIME ZONE 'UTC' + make_interval(years => $3::int, days => $4::int)) AT TIME ZONE 'UTC' END) ON CONFLICT (operation, idempotency_key) DO NOTHING";

/**
 * FIX-ID-004 D13: expiry of the class `consumer-dedupe-marker`, all internal. The statement names the
 * `event-consumer:` namespace literally and reads stamped markers only, through the partial index
 * `idempotency_records_expires_idx`; HTTP records and webhook receipts are never touched. Rows
 * another transaction holds are skipped, never waited on. `$1` the reference time, `$2` the limit.
 */
export const EXPIRE_CONSUMER_MARKERS_SQL =
  "DELETE FROM platform.idempotency_records WHERE (operation, idempotency_key) IN (SELECT operation, idempotency_key FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'event-consumer:%' ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)";

export const OLDEST_CONSUMER_MARKER_OVERDUE_SQL =
  "SELECT min(expires_at) AS stamped FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'event-consumer:%'";

/** Whether a consumer's marker for an event exists (FIX-ID-004 D8): a read, no lock. */
export const SELECT_PROCESSED_EVENT_SQL =
  'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

/** The operation namespace of HTTP idempotency records (FIX-API-003): `http:<operationId>`. */
export const HTTP_OPERATION_PREFIX = 'http:';

/**
 * FIX-API-003 statements, all internal. The lock is transaction-scoped and tried, never waited for:
 * a concurrent request with the same key is answered at once. A hash collision between two keys only
 * yields a spurious, retryable in-progress answer; the record itself is keyed exactly.
 */
export const TRY_KEY_LOCK_SQL =
  'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked';

/**
 * FIX-DATA-007 (decisions D3 and D5): a record is honoured for the registry window of the class
 * `http-idempotency-key` from its creation. The window arrives as the bind parameters of
 * `windowParams` (`$3`, `$4` here; `$5`, `$6` in the claim) and is applied in UTC, so 30 days is
 * exactly 720 hours in every session time zone. `expired` reads `expires_at`, or for a record written
 * before FIX-DATA-007 (null `expires_at`) its creation time plus the window.
 */
export const READ_HTTP_RECORD_SQL =
  "SELECT request_hash, status, response_snapshot_or_hash, COALESCE(expires_at, (created_at AT TIME ZONE 'UTC' + make_interval(years => $3::int, days => $4::int)) AT TIME ZONE 'UTC') <= now() AS expired FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2";

export const CLAIM_HTTP_RECORD_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, actor_id, request_hash, status, expires_at) VALUES ($1, $2, $3, $4, 'in_progress', (now() AT TIME ZONE 'UTC' + make_interval(years => $5::int, days => $6::int)) AT TIME ZONE 'UTC')";

export const COMPLETE_HTTP_RECORD_SQL =
  "UPDATE platform.idempotency_records SET status = 'completed', response_snapshot_or_hash = $3 WHERE operation = $1 AND idempotency_key = $2";

/** Releases a claim whose handler failed, or a stale record nothing executes any more. Internal. */
export const RELEASE_HTTP_RECORD_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

/**
 * FIX-ID-008 (G-ID-008-1): the account erasure forgets the erased person's HTTP records. `actor_id`
 * is the `provider:subject` text the claim stores (`$1` the list of them); the statement names the
 * `http:` namespace literally, so consumer markers and webhook receipts are never touched. A record
 * another transaction is still writing is not yet visible and is not waited on. Internal.
 */
export const FORGET_HTTP_RECORDS_OF_SQL =
  "DELETE FROM platform.idempotency_records WHERE operation LIKE 'http:%' AND actor_id = ANY($1::text[])";

/** The operation namespace of webhook receipt markers (FIX-API-005): `webhook:<namespace>.<provider>`. */
export const WEBHOOK_OPERATION_PREFIX = 'webhook:';

/**
 * FIX-API-005 statements, all internal. A committed receipt is read without any lock; an unfinished
 * one is behind the same tried, never-waited transaction-scoped advisory lock as an HTTP key, so a
 * concurrent delivery is answered at once and never waits on the other transaction's row (D6, amended
 * in review). The marker is written `completed` inside the transaction that carries the handler's
 * effects. The body hash is kept for diagnosis only. A payment receipt is stamped with the
 * `webhook-receipt-marker` window (`$4` years, `$5` days, UTC); any other receipt with none (both null).
 * It also takes the next number of the counter `platform.event_order_seq`, which says what came first
 * (G-PROD-006-5); no other row of the table does.
 */
export const TRY_WEBHOOK_LOCK_SQL =
  'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked';

export const CLAIM_WEBHOOK_RECEIPT_SQL =
  "INSERT INTO platform.idempotency_records (operation, idempotency_key, request_hash, status, expires_at, accepted_no) VALUES ($1, $2, $3, 'completed', CASE WHEN $4::int IS NULL THEN NULL ELSE (now() AT TIME ZONE 'UTC' + make_interval(years => $4::int, days => $5::int)) AT TIME ZONE 'UTC' END, CASE WHEN $1 LIKE 'webhook:payments.%' THEN nextval('platform.event_order_seq') END) ON CONFLICT (operation, idempotency_key) DO NOTHING";

/**
 * G-COM-006-2: expiry of the class `webhook-receipt-marker`, as the consumer markers'. The statement
 * names the `webhook:payments.` namespace literally: email and partner receipts are never touched.
 */
export const EXPIRE_WEBHOOK_RECEIPTS_SQL =
  "DELETE FROM platform.idempotency_records WHERE (operation, idempotency_key) IN (SELECT operation, idempotency_key FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'webhook:payments.%' ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)";

export const OLDEST_WEBHOOK_RECEIPT_OVERDUE_SQL =
  "SELECT min(expires_at) AS stamped FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'webhook:payments.%'";

export const READ_WEBHOOK_RECEIPT_SQL =
  'SELECT request_hash FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

export const RELEASE_WEBHOOK_RECEIPT_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2';

/**
 * FIX-DATA-007 expiry of the class `http-idempotency-key` (decisions D4 and D5), all internal. Every
 * statement names the `http:` namespace literally, so a consumer or webhook marker is never deleted
 * or counted here whatever its `expires_at` (those classes are deferred), and each scan is served by
 * a partial index: stamped records by `idempotency_records_expires_idx` (`expires_at`), records
 * written before FIX-DATA-007 by `idempotency_records_http_unexpired_idx` (`created_at`, migration
 * `0011`). Rows another transaction holds are skipped, never waited on. `$1` is the reference time
 * or the cutoff, `$2` the batch limit.
 */
export const EXPIRE_HTTP_STAMPED_SQL =
  "DELETE FROM platform.idempotency_records WHERE (operation, idempotency_key) IN (SELECT operation, idempotency_key FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'http:%' ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)";

export const EXPIRE_HTTP_LEGACY_SQL =
  "DELETE FROM platform.idempotency_records WHERE (operation, idempotency_key) IN (SELECT operation, idempotency_key FROM platform.idempotency_records WHERE expires_at IS NULL AND operation LIKE 'http:%' AND created_at <= $1 ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED)";

/** The oldest overdue stamped expiry (`$1` the reference time) and legacy creation time (`$2` the cutoff). */
export const OLDEST_HTTP_OVERDUE_SQL =
  "SELECT (SELECT min(expires_at) FROM platform.idempotency_records WHERE expires_at IS NOT NULL AND expires_at <= $1 AND operation LIKE 'http:%') AS stamped, (SELECT min(created_at) FROM platform.idempotency_records WHERE expires_at IS NULL AND operation LIKE 'http:%' AND created_at <= $2) AS legacy";

/** FIX-EVT-003B: the markers among the given consumer operations and event ids, one read, no lock. */
export const SELECT_PROCESSED_EVENTS_SQL =
  'SELECT operation, idempotency_key FROM platform.idempotency_records WHERE operation = ANY($1::text[]) AND idempotency_key = ANY($2::text[])';

/**
 * FIX-DIAG-013: takes a key for the time one request runs, on its own statement. An expired lease (a
 * process that stopped mid-request) is taken over. It stores no fingerprint and no result: the row
 * says that a request with this key is running, nothing else. `$4` is the lease in milliseconds.
 */
export const TAKE_RUNNING_KEY_SQL =
  "INSERT INTO platform.idempotency_records AS held (operation, idempotency_key, actor_id, status, expires_at) VALUES ($1, $2, $3, 'in_progress', clock_timestamp() + make_interval(secs => $4::int / 1000.0)) ON CONFLICT (operation, idempotency_key) DO UPDATE SET expires_at = excluded.expires_at, created_at = now() WHERE held.status = 'in_progress' AND held.expires_at <= clock_timestamp() RETURNING expires_at::text AS lease";

/** Gives the key back, only while the lease is still the taker's own (`$3`). */
export const RELEASE_RUNNING_KEY_SQL =
  'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 AND expires_at = $3::timestamptz';

/**
 * G-PROD-006-5: the highest number of the kept receipts of a source (`$1`), and whether one of them is younger than
 * `$2` milliseconds. A receipt past its window counts as gone, whether or not the expiry job has removed it.
 */
export const LAST_WEBHOOK_RECEIPT_SQL =
  'SELECT max(accepted_no)::float8 AS last_no, COALESCE(bool_or(created_at > now() - make_interval(secs => $2::float8 / 1000)), false) AS recent FROM platform.idempotency_records WHERE operation = $1 AND (expires_at IS NULL OR expires_at > now())';
