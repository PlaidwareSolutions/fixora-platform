/**
 * The statements of the provider-call record (ADR-0019; migration `*_payment-provider-calls.sql` of
 * `@fixora/platform-database`). Internal: the record is written only through `calls.ts`. Every time
 * this package writes is the database's clock; the provider's own time is a parameter and is never
 * compared with it.
 */
export const PAYMENT_CALLS_TABLE = 'platform.payment_provider_calls';
export const PAYMENT_CALL_AMOUNTS_TABLE = 'platform.payment_provider_call_amounts';

const COLUMNS =
  "operation_id::text AS operation_id, operation, provider, request_fingerprint, state, attempt, failure_code, provider_reference, provider_occurred_at, settled_by, (state = 'IN_FLIGHT' AND lease_expires_at < now()) AS lease_lapsed";

/** The row of an operation id, locked for the rest of the caller's transaction. */
export const LOCK_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1 FOR UPDATE`;

/** The row of an operation id, read without a lock. */
export const READ_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1`;

/** The amounts of an operation id, as text (ADR-0018 M-8: a bigint is read as text and parsed once). */
export const READ_AMOUNTS_SQL =
  'SELECT role, currency, amount_minor::text AS amount_minor FROM platform.payment_provider_call_amounts WHERE operation_id = $1';

/** A new claim: attempt 1, in flight, leased for `$5` seconds; nothing when the id exists already. */
export const INSERT_CLAIM_SQL =
  "INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at) VALUES ($1::uuid, $2, $3, $4, 'IN_FLIGHT', 1, now() + make_interval(secs => $5::int)) ON CONFLICT (operation_id) DO NOTHING";

/** A retry after `PROVIDER_UNAVAILABLE` (PC-3): the next attempt under the same operation id. */
export const RECLAIM_SQL =
  "UPDATE platform.payment_provider_calls SET state = 'IN_FLIGHT', attempt = attempt + 1, failure_code = NULL, lease_expires_at = now() + make_interval(secs => $3::int), updated_at = now() WHERE operation_id = $1::uuid AND state = 'NOT_APPLIED' AND failure_code = 'PROVIDER_UNAVAILABLE' AND attempt = $2 RETURNING attempt";

export const INSERT_AMOUNT_SQL =
  'INSERT INTO platform.payment_provider_call_amounts (operation_id, role, currency, amount_minor) VALUES ($1::uuid, $2, $3, $4::bigint) ON CONFLICT (operation_id, role) DO NOTHING';

/**
 * The completion (PC-4): compare-and-set on the state and the attempt, so a stale or repeated
 * completion changes nothing. `$3` state, `$4` failure code, `$5` provider reference, `$6` the
 * provider's own time.
 */
export const COMPLETE_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $3, failure_code = $4, provider_reference = $5, provider_occurred_at = $6, settled_by = CASE WHEN $3 IN ('SUCCEEDED', 'DECLINED', 'PENDING') THEN 'ANSWER' ELSE NULL END, answered_at = now(), updated_at = now() WHERE operation_id = $1::uuid AND state = 'IN_FLIGHT' AND attempt = $2";

/**
 * The resolution of an unknown outcome by a status read (PC-5): only a row `UNKNOWN`, or `IN_FLIGHT`
 * past its lease. `$2` state, `$3` provider reference, `$4` the provider's own time.
 */
export const RESOLVE_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $2, failure_code = NULL, provider_reference = $3, provider_occurred_at = $4, settled_by = 'READ', answered_at = now(), updated_at = now() WHERE operation_id = $1::uuid AND (state = 'UNKNOWN' OR (state = 'IN_FLIGHT' AND lease_expires_at < now()))";
