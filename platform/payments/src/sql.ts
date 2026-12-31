import {
  NEXT_EVENT_ORDER_SQL,
  checkPlaceSql,
  eventOrderSql,
  isStartUnknownSql,
} from './event-order.js';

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
export const PAYMENT_CALL_ANSWERS_TABLE = 'platform.payment_call_answers';

const COLUMNS =
  "operation_id::text AS operation_id, operation, provider, request_fingerprint, state, attempt, failure_code, provider_reference, provider_occurred_at, settled_by, settled_event_source, settled_event_id, created_at AS claimed_at, hold_already_ended, (state = 'IN_FLIGHT' AND lease_expires_at < clock_timestamp()) AS lease_lapsed";

/** The row of an operation id, locked for the rest of the claiming transaction. */
export const LOCK_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1 FOR UPDATE`;

/** The row of an operation id, read without a lock (also the join by an echoed operation id). */
export const READ_CALL_SQL = `SELECT ${COLUMNS} FROM platform.payment_provider_calls WHERE operation_id = $1`;

/**
 * G-COM-002-14: how a call was settled and until when its caller may still answer: to the end of its
 * lease while it is in flight or only an early webhook settled it. In every other state the caller
 * has answered or given up, at `answered_at` or before (a later webhook or read settles only such a
 * call, or one past its lease). G-COM-002-13: an own answer of this attempt that is kept ends it too,
 * also one that contradicts the webhook and so left the row as it was. One plain `SELECT`, so it also runs in the claim's `beforeSend`.
 */
export const READ_CALL_STANDING_SQL =
  "SELECT state, settled_by, attempt, answer_until, (answer_until >= clock_timestamp()) AS answer_expected FROM (SELECT c.state, c.settled_by, c.attempt, CASE WHEN a.saved_at IS NOT NULL THEN LEAST(c.lease_expires_at, a.saved_at) WHEN c.state = 'IN_FLIGHT' OR c.settled_by = 'EARLY_EVENT' THEN c.lease_expires_at ELSE LEAST(c.lease_expires_at, c.answered_at) END AS answer_until FROM platform.payment_provider_calls c LEFT JOIN platform.payment_call_answers a ON a.operation_id = c.operation_id AND a.attempt = c.attempt WHERE c.operation_id = $1) AS call";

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
 * provider's own time, `$7` whether a released hold had already ended (`null` for any other answer).
 */
export const COMPLETE_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $3, failure_code = $4, provider_reference = $5, provider_occurred_at = $6, hold_already_ended = $7::boolean, settled_by = CASE WHEN $3 IN ('SUCCEEDED', 'DECLINED', 'PENDING') THEN 'ANSWER' ELSE NULL END, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND state = 'IN_FLIGHT' AND attempt = $2";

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
 * `EARLY_EVENT`), `$6` and `$7` the webhook's source and event id when an event, `$9` whether a
 * released hold had already ended (`null` when not said, and for any other call).
 */
export const SETTLE_OPEN_CALL_SQL =
  "UPDATE platform.payment_provider_calls SET state = $2, failure_code = NULL, provider_reference = COALESCE($3, provider_reference), provider_occurred_at = $4, settled_by = $5, settled_event_source = $6, settled_event_id = $7, hold_already_ended = $9::boolean, answered_at = clock_timestamp(), updated_at = clock_timestamp() WHERE operation_id = $1::uuid AND (state = 'UNKNOWN' OR (state = 'IN_FLIGHT' AND (lease_expires_at < clock_timestamp() OR $8::boolean)))";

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
export const READ_STARTED_SQL = `SELECT clock_timestamp()::text AS started_at, ${NEXT_EVENT_ORDER_SQL} AS started_no`;

/**
 * Whether the kept read `n` counts as later than `r` (G-COM-005-39): then `n` may contradict `r`. To take back what
 * `r` showed, `n` must prove something itself (`ENDS`).
 */
const LATER = (n: string, r: string): string =>
  `(${checkPlaceSql(n)}, ${n}.id) > (${checkPlaceSql(r)}, ${r}.id)`;
const ENDS = (n: string, r: string): string => `NOT ${isStartUnknownSql(n)} AND ${LATER(n, r)}`;
/** What a read found; nothing, when nobody knows when it began. */
const PROVEN_FINDING = (table: string): string =>
  `CASE WHEN ${isStartUnknownSql(table)} THEN 'NOTHING' ELSE ${table}.finding END`;
/** Whether the moment `$1` is less than `$2` seconds ago, on the database clock. */
export const WITHIN_SECONDS_SQL =
  'SELECT clock_timestamp() < $1::timestamptz + make_interval(secs => $2::int) AS within';
export const INSERT_PAYOUT_READ_SQL =
  "INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at, started_at, started_no) SELECT c.operation_id, $2, $3::timestamptz, $4::timestamptz, $5::bigint FROM platform.payment_provider_calls c WHERE c.operation_id = $1::uuid AND c.operation = 'createPayout' AND c.state IN ('PENDING', 'SUCCEEDED') AND c.provider_reference IS NOT NULL";
/** A read of a stuck payout (G-COM-005-9): `$5` the references asked about, `$6` the reports known, `$7` those of them that did not say failed, `$8` the payout found, `$9` whether one was shown pending or paid, `$10` how often the request had been sent when the account's whole list was read, else null; `$11` how many payouts of that list name no request and did not fail (G-COM-005-19). */
export const INSERT_STUCK_PAYOUT_READ_SQL =
  "INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at, started_at, asked_references, reports_seen, undeclined_reports_seen, provider_reference, shown_not_failed, attempts_listed, unnamed_payouts, started_no) SELECT c.operation_id, $2, $3::timestamptz, $4::timestamptz, $5::text[], $6::integer, $7::integer, $8, $9::boolean, $10::integer, $11::integer, $12::bigint FROM platform.payment_provider_calls c WHERE c.operation_id = $1::uuid AND c.operation = 'createPayout' RETURNING read_id::text AS read_id";
export const LATEST_PAYOUT_READ_SQL = `SELECT read_id::text AS read_id, ${PROVEN_FINDING('payment_payout_reads')} AS finding, provider_occurred_at, started_at, asked_references, reports_seen, undeclined_reports_seen, provider_reference, attempts_listed, unnamed_payouts FROM platform.payment_payout_reads WHERE operation_id = $1::uuid AND ($2::uuid IS NULL OR read_id = $2::uuid) ORDER BY ${checkPlaceSql('payment_payout_reads')} DESC, id DESC LIMIT 1`;
/**
 * What was found about a payout and not taken back by a read that provably began later: the newest finding, and,
 * when nobody knows when that read began, the ones before it as well, up to the newest whose start is known.
 */
export const STANDING_PAYOUT_FINDINGS_SQL = `SELECT DISTINCT r.finding FROM platform.payment_payout_reads r WHERE r.operation_id = $1::uuid AND r.finding <> 'NOTHING' AND NOT EXISTS (SELECT 1 FROM platform.payment_payout_reads n WHERE n.operation_id = r.operation_id AND ${ENDS('n', 'r')})`;
/** The newest read of any of these payout requests (G-COM-005-19). */
export const NEWEST_PAYOUT_READ_SQL = `SELECT read_id::text AS read_id FROM platform.payment_payout_reads WHERE operation_id = ANY($1::uuid[]) ORDER BY ${checkPlaceSql('payment_payout_reads')} DESC, id DESC LIMIT 1`;

/** The latest read that found every payout of a request failed, and whether one that started later showed a payout that had not (G-COM-005-9). `$2` the reads that do not count. */
export const LATEST_PAYOUT_FAILURE_READ_SQL = `SELECT r.read_id::text AS read_id, r.asked_references, r.reports_seen, r.undeclined_reports_seen, r.attempts_listed, EXISTS (SELECT 1 FROM platform.payment_payout_reads l WHERE l.operation_id = r.operation_id AND l.shown_not_failed AND ${LATER('l', 'r')}) AS contradicted FROM platform.payment_payout_reads r WHERE r.operation_id = $1::uuid AND r.finding = 'FAILED' AND r.asked_references IS NOT NULL AND NOT ${isStartUnknownSql('r')} AND NOT (r.read_id = ANY($2::uuid[])) ORDER BY ${checkPlaceSql('r')} DESC, r.id DESC LIMIT 1`;

/** G-COM-005-13 (ADR-0019 PC-5, second amendment of 2026-12-24): `closed-calls.ts` only. */
export const PAYMENT_CLOSED_CALL_READS_TABLE = 'platform.payment_closed_call_reads';
export const INSERT_CLOSED_CALL_READ_SQL =
  'INSERT INTO platform.payment_closed_call_reads (operation_id, finding, provider_reference, provider_occurred_at, started_at, showed, showed_reference, started_no, hold_shown) VALUES ($1::uuid, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8::bigint, $9) RETURNING read_id::text AS read_id';
/** FIX-COM-005 box 4: what a read about a hold showed as charged, or about a refund as paid for another amount. */
export const INSERT_CLOSED_CALL_CHARGE_SQL =
  'INSERT INTO platform.payment_closed_call_charges (read_id, provider_reference, currency, amount_minor, provider_occurred_at) VALUES ($1::uuid, $2, $3, $4::bigint, $5::timestamptz)';
/** G-COM-005-21: the platform fee that a read of a charge showed. */
export const INSERT_CLOSED_CALL_FEE_SQL =
  'INSERT INTO platform.payment_closed_call_fees (read_id, currency, amount_minor) VALUES ($1::uuid, $2, $3::bigint)';
export const LATEST_CLOSED_CALL_READ_SQL = `SELECT r.read_id::text AS read_id, ${PROVEN_FINDING('r')} AS finding, r.provider_reference, r.provider_occurred_at, r.started_at, ${eventOrderSql('r.started_no', 'r.started_at')} AS started_order, CASE WHEN NOT ${isStartUnknownSql('r')} THEN r.showed END AS showed, CASE WHEN NOT ${isStartUnknownSql('r')} THEN r.hold_shown END AS hold_shown, c.provider_reference AS charge_reference, c.currency AS charge_currency, c.amount_minor::text AS charge_minor, c.provider_occurred_at AS charge_occurred_at, f.currency AS fee_currency, f.amount_minor::text AS fee_minor FROM platform.payment_closed_call_reads r LEFT JOIN platform.payment_closed_call_charges c ON c.read_id = r.read_id AND NOT ${isStartUnknownSql('r')} LEFT JOIN platform.payment_closed_call_fees f ON f.read_id = r.read_id AND NOT ${isStartUnknownSql('r')} WHERE r.operation_id = $1::uuid ORDER BY ${checkPlaceSql('r')} DESC, r.id DESC LIMIT 1`;
export const CLOSED_CALL_LAST_SHOWN_SQL = `SELECT CASE WHEN bool_or(r.finding = 'SUCCEEDED' AND NOT EXISTS (SELECT 1 FROM platform.payment_closed_call_reads n WHERE n.operation_id = r.operation_id AND n.finding = 'DECLINED' AND n.provider_reference = r.provider_reference AND ${ENDS('n', 'r')})) THEN 'SUCCEEDED' WHEN count(*) > 0 THEN 'DECLINED' END AS finding FROM platform.payment_closed_call_reads r WHERE r.operation_id = $1::uuid AND r.finding <> 'NOTHING' AND (r.finding = 'SUCCEEDED' OR NOT ${isStartUnknownSql('r')}) AND NOT coalesce(r.provider_reference = ANY($2::text[]), false)`;

/** G-COM-002-33: the refund that the newest "still pending" read of a request named. */
export const CLOSED_CALL_PENDING_REFERENCE_SQL = `SELECT showed_reference FROM platform.payment_closed_call_reads WHERE operation_id = $1::uuid AND showed = 'PENDING' AND showed_reference IS NOT NULL ORDER BY ${checkPlaceSql('payment_closed_call_reads')} DESC, id DESC LIMIT 1`;

/**
 * Whether a read of a hold, for whatever request, showed it charged for whatever amount, and no newer read of
 * the same request showed that hold gone. `$2`: only reads that began then or later; null for every one.
 * `$3`: only reads of that hold, or of one that the read does not name; null for every hold.
 */
export const CLOSED_CALL_SHOWED_CHARGE_SQL = `SELECT EXISTS (SELECT 1 FROM platform.payment_closed_call_reads r WHERE r.operation_id = $1::uuid AND (r.finding = 'SUCCEEDED' OR r.showed = 'CHARGED') AND ($2::float8 IS NULL OR ${checkPlaceSql('r')} >= $2::float8) AND ($3::text IS NULL OR coalesce(r.provider_reference, r.showed_reference, $3::text) = $3::text) AND NOT EXISTS (SELECT 1 FROM platform.payment_closed_call_reads n WHERE n.operation_id = r.operation_id AND n.finding = 'DECLINED' AND n.provider_reference = coalesce(r.provider_reference, r.showed_reference) AND ${ENDS('n', 'r')})) AS charged`;

/** Every read of a request with the object of the provider that it showed, the newest first. */
export const LIST_CLOSED_CALL_READS_SQL = `SELECT read_id::text AS read_id, ${PROVEN_FINDING('r')} AS proven, finding, showed, coalesce(provider_reference, showed_reference) AS reference, started_at, ${eventOrderSql('r.started_no', 'r.started_at')} AS started_order FROM platform.payment_closed_call_reads r WHERE operation_id = $1::uuid ORDER BY ${checkPlaceSql('r')} DESC, id DESC`;

/** Whether a read of one of these requests may have begun after this one, or nobody knows when this one began. */
export const CLOSED_CALL_READ_REPLACED_SQL = `SELECT EXISTS (SELECT 1 FROM platform.payment_closed_call_reads n JOIN platform.payment_closed_call_reads r ON r.read_id = $1::uuid WHERE n.operation_id = ANY($2::uuid[]) AND (${isStartUnknownSql('r')} OR ${LATER('n', 'r')})) AS replaced`;

/**
 * What earlier reads showed that no newer one has cleared. "Not paid" clears it when it is about the same
 * object of the provider, or the one the call itself named; after an answer nobody could read, or a row
 * older than migration 0166, any does. Pending is also cleared by "paid" about that same object.
 */
export const CLOSED_CALL_DOUBTS_SQL = `SELECT DISTINCT coalesce(r.showed, 'UNKNOWN') AS showed FROM platform.payment_closed_call_reads r JOIN platform.payment_provider_calls c ON c.operation_id = r.operation_id WHERE r.operation_id = $1::uuid AND r.finding = 'NOTHING' AND r.showed IS DISTINCT FROM 'NONE' AND NOT coalesce(r.showed_reference = ANY($2::text[]), false) AND NOT EXISTS (SELECT 1 FROM platform.payment_closed_call_reads n WHERE n.operation_id = r.operation_id AND ${ENDS('n', 'r')} AND ((n.finding = 'DECLINED' AND (r.showed IS NULL OR r.showed = 'UNREADABLE' OR n.provider_reference IN (r.showed_reference, c.provider_reference))) OR (r.showed = 'PENDING' AND r.showed_reference IN (CASE WHEN n.finding = 'SUCCEEDED' THEN n.provider_reference END, CASE WHEN n.showed = 'PAID_OTHERWISE' THEN n.showed_reference END))))`;

/** Whether the first claim of an operation id is younger than the given seconds (database clock). */
export const IN_REPEAT_WINDOW_SQL =
  'SELECT clock_timestamp() < created_at + make_interval(secs => $2::integer) AS in_window FROM platform.payment_provider_calls WHERE operation_id = $1::uuid';

/** The end of that window (`paymentCallRepeatableUntil`). */
export const REPEATABLE_UNTIL_SQL =
  'SELECT created_at + make_interval(secs => $2::integer) AS until FROM platform.payment_provider_calls WHERE operation_id = $1::uuid';

/** G-COM-002-13: the provider's own answer to an attempt, kept once (`call-answers.ts`). */
export const INSERT_CALL_ANSWER_SQL =
  'INSERT INTO platform.payment_call_answers (operation_id, attempt, state, conflict, provider_reference) VALUES ($1::uuid, $2, $3, $4, $5) ON CONFLICT (operation_id, attempt) DO NOTHING';

/** G-COM-005-13: the amount that answer named, if any. */
export const INSERT_CALL_ANSWER_AMOUNT_SQL =
  'INSERT INTO platform.payment_call_answer_amounts (operation_id, attempt, currency, amount_minor) VALUES ($1::uuid, $2, $3, $4::bigint) ON CONFLICT (operation_id, attempt) DO NOTHING';

/** Every own answer the call gave, compared or not, by attempt. */
export const LIST_CALL_ANSWERS_SQL = `SELECT a.state, a.conflict, a.provider_reference, a.saved_at, ${eventOrderSql('a.saved_no', 'a.saved_at')} AS saved_order, m.amount_minor::text AS amount_minor, m.currency FROM platform.payment_call_answers a LEFT JOIN platform.payment_call_answer_amounts m ON m.operation_id = a.operation_id AND m.attempt = a.attempt WHERE a.operation_id = $1::uuid ORDER BY a.attempt`;

const NO_LATER_ANSWER =
  'NOT EXISTS (SELECT 1 FROM platform.payment_call_answers later WHERE later.operation_id = a.operation_id AND later.attempt > a.attempt)';

/** The answer to the latest answered attempt; an earlier one was not taken and is history. */
export const READ_CALL_ANSWER_SQL =
  'SELECT operation_id::text AS operation_id, conflict, carried_over, saved_at, (compared_at IS NOT NULL) AS compared FROM platform.payment_call_answers WHERE operation_id = $1::uuid ORDER BY attempt DESC LIMIT 1';

export const FIND_CALL_OF_ANSWER_SQL =
  'SELECT a.operation_id::text AS operation_id FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE c.provider = $1 AND c.operation = $2 AND a.provider_reference = $3 ORDER BY a.saved_at, a.operation_id LIMIT 1';

/** Every one of them, the earliest first (G-COM-005-56). */
export const LIST_CALLS_OF_ANSWER_SQL =
  'SELECT a.operation_id::text AS operation_id FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE c.provider = $1 AND c.operation = $2 AND a.provider_reference = $3 GROUP BY a.operation_id ORDER BY min(a.saved_at), a.operation_id';

export const LIST_CALLS_SHARING_ANSWER_SQL =
  'SELECT DISTINCT unnest(array_agg(a.operation_id::text)) AS operation_id FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE c.operation = $1 AND a.provider_reference IS NOT NULL GROUP BY c.provider, a.provider_reference HAVING count(DISTINCT a.operation_id) > 1 ORDER BY 1';

/**
 * The mark, set once. `$2` null marks whatever is there; otherwise only the answer the caller holds:
 * the conflict, or the agreeing answer whose state is still `$3` (a pending answer beside a report's
 * final one agrees with it).
 */
export const MARK_ANSWER_COMPARED_SQL = `UPDATE platform.payment_call_answers a SET compared_at = clock_timestamp() WHERE a.operation_id = $1::uuid AND a.compared_at IS NULL AND ${NO_LATER_ANSWER} AND ($2::boolean IS NULL OR (a.conflict = $2::boolean AND ($2::boolean OR a.state IN ($3::text, 'PENDING'))))`;

export const LIST_UNCOMPARED_ANSWERS_SQL = `SELECT a.operation_id::text AS operation_id, a.conflict, a.carried_over, a.saved_at, false AS compared, a.saved_at::text || '|' || a.operation_id::text AS cursor FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE a.compared_at IS NULL AND a.saved_at <= $2::timestamptz AND ($3::text IS NULL OR (a.saved_at, a.operation_id) > ($3::timestamptz, $4::uuid)) AND c.operation = ANY($1::text[]) AND ${NO_LATER_ANSWER} ORDER BY a.saved_at, a.operation_id LIMIT $5`;

/**
 * G-COM-002-28 (`record-answers.ts`): a kept customer or payee reference that differs: it contradicted
 * the call when it was saved, or the call is settled with another one since. Every attempt counts.
 */
const RECORD_DIFFERS =
  "(a.conflict OR (c.state = 'SUCCEEDED' AND a.provider_reference IS DISTINCT FROM c.provider_reference))";

export const UNCOMPARED_RECORD_SQL = `SELECT 1 AS found FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE a.operation_id = $1::uuid AND a.compared_at IS NULL AND ${RECORD_DIFFERS} LIMIT 1`;

export const MARK_RECORDS_COMPARED_SQL = `UPDATE platform.payment_call_answers a SET compared_at = clock_timestamp() FROM platform.payment_provider_calls c WHERE c.operation_id = a.operation_id AND a.operation_id = $1::uuid AND a.compared_at IS NULL AND ${RECORD_DIFFERS}`;

export const LIST_UNCOMPARED_RECORDS_SQL = `SELECT a.operation_id::text AS operation_id, a.conflict, a.carried_over, a.saved_at, false AS compared, a.saved_at::text || '|' || a.operation_id::text AS cursor FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c ON c.operation_id = a.operation_id WHERE a.compared_at IS NULL AND a.saved_at <= $2::timestamptz AND ($3::text IS NULL OR (a.saved_at, a.operation_id) > ($3::timestamptz, $4::uuid)) AND c.operation = ANY($1::text[]) AND ${RECORD_DIFFERS} ORDER BY a.saved_at, a.operation_id LIMIT $5`;

/** A record the provider listed for a call that is settled with another one; once per reference. */
export const KEEP_LISTED_RECORD_SQL =
  "INSERT INTO platform.payment_call_answers (operation_id, attempt, state, conflict, provider_reference) SELECT c.operation_id, 1 + GREATEST(c.attempt, (SELECT max(k.attempt) FROM platform.payment_call_answers k WHERE k.operation_id = c.operation_id)), 'SUCCEEDED', true, $2 FROM platform.payment_provider_calls c WHERE c.operation_id = $1::uuid AND c.state = 'SUCCEEDED' AND c.provider_reference IS DISTINCT FROM $2 AND NOT EXISTS (SELECT 1 FROM platform.payment_call_answers k WHERE k.operation_id = c.operation_id AND k.provider_reference = $2)";

/**
 * G-PROD-006-5: whether an accepted call (`$1` provider, `$2` operations) was answered `$4` minutes ago or
 * earlier and no report was accepted since it was claimed (`$3`, the order of the last one). What came first is
 * asked of the two numbers (G-COM-005-39). A call from before the numbers has none and is not waited for: its
 * report may have none either. The next call has one, so a report that stays away is seen then.
 * `$5` and `$6` are the window receipts are kept for: an older call may have had a report that is no longer
 * known. A release of a hold that had already ended changed nothing at the provider, so no report follows it.
 */
export const REPORT_OVERDUE_SQL =
  "SELECT EXISTS (SELECT 1 FROM platform.payment_provider_calls WHERE provider = $1 AND operation = ANY($2::text[]) AND state IN ('SUCCEEDED', 'PENDING') AND settled_by IN ('ANSWER', 'READ') AND hold_already_ended IS NOT TRUE AND answered_at <= clock_timestamp() - make_interval(mins => $4::int) AND claimed_no > COALESCE($3::bigint, 0) AND ($5::int IS NULL OR created_at > (now() AT TIME ZONE 'UTC' - make_interval(years => $5::int, days => $6::int)) AT TIME ZONE 'UTC')) AS overdue";
