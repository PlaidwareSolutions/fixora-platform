/**
 * The statements of the provider-call record (ADR-0019; migration `*_payment-provider-calls.sql` of
 * `@fixora/platform-database`). Internal: the record is written only through `calls.ts` and
 * `webhook-facts.ts`, each in a transaction of this package's own (ADR-0019 PC-4; ADR-0011 T1
 * unchanged). Every time this package writes is the database's clock (`clock_timestamp()`, so a lease
 * is measured from the statement, not from the start of its transaction); the provider's own time is
 * a parameter and is never compared with it.
 */
export const PAYMENT_CALLS_TABLE = 'platform.payment_provider_calls';
export const PAYMENT_CALL_AMOUNTS_TABLE = 'platform.payment_provider_call_amounts';
export const PAYMENT_PAYOUT_READS_TABLE = 'platform.payment_payout_reads';

const COLUMNS =
  "operation_id::text AS operation_id, operation, provider, request_fingerprint, state, attempt, failure_code, provider_reference, provider_occurred_at, settled_by, settled_event_source, settled_event_id, created_at AS claimed_at, (state = 'IN_FLIGHT' AND lease_expires_at < clock_timestamp()) AS lease_lapsed";

/** The row of an operation id, locked for the rest of the claiming transaction. */
export const LOCK_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1 FOR UPDATE`;

/** The row of an operation id, read without a lock (also the join by an echoed operation id). */
export const READ_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1`;

/**
 * G-COM-002-14: how a call was settled and until when its caller may still answer. The lease end is
 * kept after a settlement, so it also bounds the answer of a call an early webhook settled. One plain
 * `SELECT`, so it also runs in the claim's `beforeSend`.
 */
export const READ_CALL_STANDING_SQL =
  'SELECT state, settled_by, attempt, lease_expires_at, (lease_expires_at >= clock_timestamp()) AS in_lease FROM platform.payment_provider_calls WHERE operation_id = $1';

/**
 * The join of a fact to the call that created its object (review A1): by the provider reference the
 * row holds, for one provider and the operations that create the subject's object. A plain read
 * (second review B1): it runs on the webhook receipt's own connection and locks nothing; a settlement
 * happens later, in a transaction of its own, by compare-and-set.
 */
export const JOIN_BY_REFERENCE_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE provider = $1 AND provider_reference = $2 AND operation = ANY($3::text[]) ORDER BY created_at LIMIT 2`;

/** The amounts of an operation id, as text (ADR-0018 M-8: a bigint is read as text and parsed once). */
export const READ_AMOUNTS_SQL =
  'SELECT role, currency, amount_minor::text AS amount_minor FROM platform.payment_provider_call_amounts WHERE operation_id = $1';

/** A new claim: attempt 1, in flight, leased for `$5` seconds; nothing when the id exists already. */
export const INSERT_CLAIM_SQL =
  "INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at) VALUES ($1::uuid, $2, $3, $4, 'IN_FLIGHT', 1, clock_timestamp() + make_interval(secs => $5::int)) ON CONFLICT (operation_id) DO NOTHING";

/** A retry after `PROVIDER_UNAVAILABLE` (PC-3): the next attempt under the same operation id. */
export const RECLAIM_SQL =
  "UPDATE platform.payment_provider_calls SET state = 'IN_FLIGHT', attempt = attempt + 1, failure_code = NULL, lease_expires_at = clock_timestamp() + make_interval(secs => $3::int), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND state = 'NOT_APPLIED' AND failure_code = 'PROVIDER_UNAVAILABLE' AND attempt = $2 RETURNING attempt";

/**
 * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B): the next attempt of a customer or payee call
 * whose outcome is unknown, only inside the window from the first claim, on the database clock.
 */
export const RECLAIM_UNCLEAR_SQL =
  "UPDATE platform.payment_provider_calls SET state = 'IN_FLIGHT', attempt = attempt + 1, failure_code = NULL, answered_at = NULL, lease_expires_at = clock_timestamp() + make_interval(secs => $3::int), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND operation IN ('createCustomerReference', 'onboardPayee') AND (state = 'UNKNOWN' OR (state = 'IN_FLIGHT' AND lease_expires_at < clock_timestamp())) AND attempt = $2 AND created_at > clock_timestamp() - make_interval(secs => $4::int) RETURNING attempt";

/**
 * G-COM-002-9: whoever records the reference of a customer or a payee takes this lock first, so two calls
 * that name one reference are recorded one after the other and the second sees the first.
 */
export const LOCK_REFERENCE_SQL =
  "SELECT pg_advisory_xact_lock(hashtextextended('payment-reference:' || $1::text || ':' || $2::text, 0))";
/** Whether another call of the provider holds the reference: `$1` provider, `$2` reference, `$3` this call. */
export const REFERENCE_HELD_SQL =
  'SELECT 1 AS found FROM platform.payment_provider_calls WHERE provider = $1 AND provider_reference = $2 AND operation_id <> $3::uuid LIMIT 1';
/**
 * The settlement of an unclear customer or payee call by the record a person confirmed (`$2`, made at
 * `$3`): never a reference another call holds, whatever the provider's list says.
 */
export const SETTLE_CREATED_RECORD_SQL =
  "UPDATE platform.payment_provider_calls c SET state = 'SUCCEEDED', failure_code = NULL, provider_reference = $2, provider_occurred_at = $3, settled_by = 'READ', settled_event_source = NULL, settled_event_id = NULL, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE c.operation_id = $1::uuid AND (c.state = 'UNKNOWN' OR (c.state = 'IN_FLIGHT' AND c.lease_expires_at < clock_timestamp())) AND NOT EXISTS (SELECT 1 FROM platform.payment_provider_calls o WHERE o.provider = c.provider AND o.provider_reference = $2 AND o.operation_id <> c.operation_id)";

/** An amount; nothing when the role is recorded already (the caller then compares, review minor). */
export const INSERT_AMOUNT_SQL =
  'INSERT INTO platform.payment_provider_call_amounts (operation_id, role, currency, amount_minor) VALUES ($1::uuid, $2, $3, $4::bigint) ON CONFLICT (operation_id, role) DO NOTHING';

/**
 * The completion (PC-4): compare-and-set on the state and the attempt, so a stale or repeated
 * completion changes nothing. `$3` state, `$4` failure code, `$5` provider reference, `$6` the
 * provider's own time.
 */
export const COMPLETE_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $3, failure_code = $4, provider_reference = $5, provider_occurred_at = $6, settled_by = CASE WHEN $3 IN ('SUCCEEDED', 'DECLINED', 'PENDING') THEN 'ANSWER' ELSE NULL END, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND state = 'IN_FLIGHT' AND attempt = $2";

/**
 * G-COM-002-14 (ADR-0019 PC-9, clarification 2026-12-24): the call's own answer agrees with the
 * webhook that settled it early, so the row is settled by its answer. The state, reference and
 * provider's time stay; the table allows a webhook's id only on a row a webhook settled, so it is
 * cleared here (the owning domain keeps the webhook). `$3` is the state both agree on.
 */
export const CONFIRM_OWN_ANSWER_SQL =
  "UPDATE platform.payment_provider_calls SET settled_by = 'ANSWER', settled_event_source = NULL, settled_event_id = NULL, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND attempt = $2 AND state = $3 AND settled_by = 'EARLY_EVENT'";

/**
 * The settlement of an unknown outcome (PC-5, PC-7): a row `UNKNOWN`, or `IN_FLIGHT` past its lease;
 * with `$8` true (a webhook naming the row's operation id, final check), also an `IN_FLIGHT` row
 * within its lease. `$2` state, `$3` provider reference (a decline without one never erases a recorded
 * one; third review minor 7), `$4` the provider's own time, `$5` how (`READ`, `EVENT` or
 * `EARLY_EVENT`), `$6` and `$7` the webhook's source and event id when an event.
 */
export const SETTLE_OPEN_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $2, failure_code = NULL, provider_reference = COALESCE($3, provider_reference), provider_occurred_at = $4, settled_by = $5, settled_event_source = $6, settled_event_id = $7, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND (state = 'UNKNOWN' OR (state = 'IN_FLIGHT' AND (lease_expires_at < clock_timestamp() OR $8::boolean)))";

/**
 * FIX-COM-004 Part 3 (ADR-0019 PC-7 amendment of 2026-12-01, condition 1): the platform webhook
 * receipt `receiveOnce` of `@fixora/platform-idempotency` committed for `(source, event id)`. A plain
 * read on the caller's transaction. The table and the `webhook:<source>` operation are that
 * package's; `restore.test.ts` holds the prefix and the table equal to its own statements, because
 * this package cannot depend on it (the lockfile change is refused offline).
 */
export const WEBHOOK_RECEIPT_OPERATION_PREFIX = 'webhook:';
export const READ_WEBHOOK_RECEIPT_SQL =
  "SELECT 1 AS found FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 AND status = 'completed'";

/**
 * G-COM-002-10 (ADR-0019 PC-5, amendment 2026-12-24): a person's read of a payout never reported on, kept
 * apart from the call's row. The start is read as text, so its microseconds order two reads; the insert
 * writes nothing unless the call is a payout the provider accepted.
 */
export const READ_STARTED_SQL = 'SELECT clock_timestamp()::text AS started_at';
export const INSERT_PAYOUT_READ_SQL =
  "INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at, started_at) SELECT c.operation_id, $2, $3::timestamptz, $4::timestamptz FROM platform.payment_provider_calls c WHERE c.operation_id = $1::uuid AND c.operation = 'createPayout' AND c.state IN ('PENDING', 'SUCCEEDED') AND c.provider_reference IS NOT NULL";
export const LATEST_PAYOUT_READ_SQL =
  'SELECT read_id::text AS read_id, finding, provider_occurred_at, started_at FROM platform.payment_payout_reads WHERE operation_id = $1::uuid ORDER BY started_at DESC, id DESC LIMIT 1';

/** Whether the first claim of an operation id is younger than the given seconds (database clock). */
export const IN_REPEAT_WINDOW_SQL =
  'SELECT clock_timestamp() < created_at + make_interval(secs => $2::integer) AS in_window FROM platform.payment_provider_calls WHERE operation_id = $1::uuid';
