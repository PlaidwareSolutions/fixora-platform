import { type CurrencyCode, type Money, currencyCode, moneyFromMinorText } from '@fixora/money';
import {
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_STATEMENT_FAILED,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  COMMERCE_PAYMENT_NOT_FOUND,
  COMMERCE_PAYOUT_NOT_FOUND,
  COMMERCE_WRITE_CONFLICT,
  COMMERCE_WRITE_REJECTED,
} from '../../domain/errors/commerce-errors.js';
import { COMMERCE_LIVE_PAYMENT_EXISTS } from '../../domain/errors/commerce-rule-errors.js';

/**
 * What the Commerce repositories share (the `sql.ts` pattern of FIX-SUP-001, FIX-FUL-001 and
 * FIX-SVC-001): the `Transaction` check, the translation of a rejected write, the compare-and-set
 * save, the bump of the root version a child write is taken under, and the M-8 amount read. The
 * repositories name only `commerce.*` tables, bind every value and log nothing.
 */

const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

/**
 * The unique constraints and once-only guards whose violation is a conflict with an existing record,
 * not an internal fault (decision D-19): an id a retried create already holds, an authorization
 * number already taken, a second fee or payee share for a capture, a second payout of a share, a
 * provider event, dispute or provider reference recorded twice, a provider reference already
 * written, a completed refund, a resolved dispute or reconciliation item, and a second profile
 * reference. A violation of any other constraint stays a rejected write.
 */
export const CONFLICT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'payments_pkey',
  'payments_provider_reference_key',
  'payments_provider_reference_fixed',
  'payment_authorizations_pkey',
  'payment_authorizations_sequence_key',
  'payment_captures_pkey',
  'platform_fees_pkey',
  'platform_fees_capture_key',
  'payee_amounts_pkey',
  'payee_amounts_fee_key',
  'processing_fees_pkey',
  'processing_fees_capture_key',
  'refunds_pkey',
  'refunds_completed_fixed',
  // FIX-COM-005: a failed refund replaced twice, or completed in one step
  'refunds_replaces_key',
  'refunds_failed_fixed',
  'refunds_provider_reference_fixed',
  'disputes_pkey',
  'disputes_provider_reference_key',
  'disputes_resolved_fixed',
  'payouts_pkey',
  'payouts_payee_amount_key',
  'payouts_provider_reference_key',
  'payouts_provider_reference_fixed',
  'payouts_paid_after_failed_fixed',
  'payout_adjustments_pkey',
  'provider_events_pkey',
  'provider_events_provider_event_key',
  'reconciliation_items_pkey',
  'reconciliation_items_resolved_fixed',
  'customer_payment_profile_references_pkey',
  'customer_payment_profile_references_reference_key',
  // G-COM-002-1 (migration 0134): one customer reference per payer, provider and payee (ADR-0021
  // SC-2 option A), and one open ask of it
  'customer_payment_profile_references_payer_payee_key',
  'customer_reference_intents_pkey',
  'customer_reference_intents_open_key',
  // FIX-COM-002 Part 11 (migration 0146): one open onboarding ask per payee and provider
  'payee_onboarding_intents_pkey',
  'payee_onboarding_intents_open_key',
  // FIX-COM-002 (migration 0071): an intent recorded twice under one operation id
  'provider_call_intents_pkey',
  // FIX-COM-005 (migration 0151): one open request to charge a payment
  'provider_call_intents_open_capture_key',
  // FIX-COM-005 box 4 (migration 0169): one open decision about a kept hold, one request for each, and one
  // release that stands; a decision or a read confirmed twice
  'provider_call_intents_release_key',
  'provider_call_intents_decision_key',
  'kept_hold_decisions_pkey',
  'kept_hold_decisions_open_key',
  'false_charge_reviews_pkey',
  // FIX-COM-005 box 4: a second statement about how an alert ended
  'item_settlements_open_key',
  'payout_outcome_reviews_pkey',
  // FIX-COM-004 Part 2 (migration 0092): a provider event's fact recorded twice
  'provider_event_facts_pkey',
  'provider_event_fact_amounts_pkey',
  'reconciliation_item_operations_pkey',
  // FIX-COM-004 Part 3 (migration 0113): a fact swept twice, an examination numbered twice
  'provider_event_fact_sweeps_pkey',
  'provider_call_read_attempts_pkey',
  // G-COM-005-2 (migration 0149): a failed sweep numbered twice
  'provider_event_fact_sweep_failures_pkey',
]);

/**
 * FIX-COM-002 plan D-10 (FIX-COM-003 D-2, D-13): the partial unique index on the live payment of a
 * work order. A racing second creation is the rule's own refusal, not a generic conflict.
 */
export const LIVE_PAYMENT_CONSTRAINT = 'payments_live_work_order_key';

/** The constraint PostgreSQL named, read from the cause chain. */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/**
 * A violation of one of the constraints a caller can meet by writing a record that already exists
 * becomes `COMMERCE_WRITE_CONFLICT` (409); any other constraint violation or refused statement (a
 * guard trigger, a mixed currency, a fee not rounded down included) becomes `COMMERCE_WRITE_REJECTED`
 * (500). The FIX-DATA-003 error stays as `cause`; availability and serialization failures keep their
 * own codes; anything else is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    const constraint = constraintOf(error);
    if (constraint === LIVE_PAYMENT_CONSTRAINT) {
      return new AppError(COMMERCE_LIVE_PAYMENT_EXISTS, { cause: error });
    }
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      return new AppError(COMMERCE_WRITE_CONFLICT, { cause: error });
    }
    return new AppError(COMMERCE_WRITE_REJECTED, { cause: error });
  }
  return error;
}

export async function write<Row extends QueryRow = QueryRow>(
  tx: Transaction,
  sql: string,
  params: readonly QueryParam[],
): Promise<QueryResult<Row>> {
  try {
    return await tx.query<Row>(sql, params);
  } catch (error) {
    throw translateWriteFailure(error);
  }
}

/** The one row an INSERT ... RETURNING wrote. */
export async function insertOne<Row extends QueryRow>(
  tx: Transaction,
  operation: string,
  sql: string,
  params: readonly QueryParam[],
): Promise<Row> {
  const row = (await write<Row>(tx, sql, params)).rows[0];
  if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
  return row;
}

/**
 * A compare-and-set save: `updateSql` is the aggregate's UPDATE (it sets `version = version + 1`
 * and compares `version = $n`), `currentVersionSql` reads the stored version by id. A missing row
 * is the aggregate's own not-found; a stale caller is `VERSION_CONFLICT` with the current version.
 * Returns the new version.
 */
export async function saveVersioned(
  tx: Transaction,
  input: {
    readonly id: string;
    readonly updateSql: string;
    readonly updateParams: readonly QueryParam[];
    readonly currentVersionSql: string;
    readonly notFound: ErrorDefinition;
    /**
     * The refusal when the row is at the expected version but another condition of the update did
     * not hold (FIX-COM-003 D-21: the row is no longer in the change's `from` state).
     */
    readonly notApplied?: ErrorDefinition;
  },
): Promise<number> {
  let outcome;
  try {
    outcome = await versionedUpdate(tx, {
      update: { sql: input.updateSql, params: input.updateParams },
      current: { sql: input.currentVersionSql, params: [input.id] },
    });
  } catch (error) {
    throw translateWriteFailure(error);
  }
  if (outcome.outcome === 'not-found') throw new AppError(input.notFound);
  if (outcome.outcome === 'not-applied') {
    // FIX-COM-003 second review m-3: the from-state no longer holds, told apart from a key conflict
    if (input.notApplied !== undefined) {
      throw new AppError(input.notApplied, { details: { conflict: 'STATE_CHANGED' } });
    }
    // an update that compares only id and version and is unapplied at the same version is a fault
    throw new Error('saveVersioned: the update was not applied');
  }
  return outcome.version;
}

const BUMP_PAYMENT_SQL = `UPDATE commerce.payments SET version = version + 1, updated_at = now()
  WHERE id = $1 AND version = $2 RETURNING version`;
const PAYMENT_VERSION_SQL = 'SELECT version FROM commerce.payments WHERE id = $1';
const BUMP_PAYOUT_SQL = `UPDATE commerce.payouts SET version = version + 1, updated_at = now()
  WHERE id = $1 AND version = $2 RETURNING version`;
const PAYOUT_VERSION_SQL = 'SELECT version FROM commerce.payouts WHERE id = $1';

/**
 * Compares and bumps the payment version a child write is taken under (decision D-2): two commands
 * that read the same version cannot both write. Returns the new version.
 */
export const bumpPayment = (
  tx: Transaction,
  paymentId: string,
  expectedVersion: number,
): Promise<number> =>
  saveVersioned(tx, {
    id: paymentId,
    updateSql: BUMP_PAYMENT_SQL,
    updateParams: [paymentId, expectedVersion],
    currentVersionSql: PAYMENT_VERSION_SQL,
    notFound: COMMERCE_PAYMENT_NOT_FOUND,
  });

/** The same for a payout and its adjustments. */
export const bumpPayout = (
  tx: Transaction,
  payoutId: string,
  expectedVersion: number,
): Promise<number> =>
  saveVersioned(tx, {
    id: payoutId,
    updateSql: BUMP_PAYOUT_SQL,
    updateParams: [payoutId, expectedVersion],
    currentVersionSql: PAYOUT_VERSION_SQL,
    notFound: COMMERCE_PAYOUT_NOT_FOUND,
  });

/** ADR-0018 M-8: an amount column read as `<column>::text` and built with `BigInt`. */
export const amountOf = (text: string, currency: string): Money =>
  moneyFromMinorText(text, currency);

/** The currency column of a row, already held to the supported set by its CHECKs. */
export const currencyOf = (text: string): CurrencyCode => currencyCode(text);

/** Every request that the payout report names, one row each, also a null one. */
export const REQUESTS_NAMED = (fact: string): string =>
  `(VALUES (${fact}.ask_operation_id), (${fact}.echoed_operation_id),
     (CASE WHEN ${fact}.named_request <> 'UNCLEAR' THEN ${fact}.named_request::uuid END))`;
