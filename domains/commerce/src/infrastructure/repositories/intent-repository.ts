import { basisPoints } from '@fixora/money';
import type { QueryRow, Transaction } from '@fixora/platform-database';
import {
  checkPlaceSql,
  eventOrderSql,
  isCounted,
  isStartUnknownSql,
} from '@fixora/platform-payments';

import {
  type IntentCommand,
  type IntentProviderOperation,
  type IntentRepository,
  type IntentResolution,
  type NewProviderCallIntent,
  type ProviderCallIntent,
  READ_ATTEMPT_OUTCOMES,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isPolicyName,
  isPositiveAmount,
  isRate,
  isRecord,
  isProvider,
  isProviderReference,
  isUuid,
  isVersionNumber,
  optional,
} from '../../domain/value-objects/checks.js';
import { amountOf, assertTransaction, insertOne, write } from './sql.js';

/**
 * The provider-call intent (FIX-COM-002 plan D-3; migration `0071`): what a command asked the
 * provider for, recorded in the command's transaction before the call, under the operation id the
 * provider receives (ADR-0019 PC-1, PC-4). What was asked is fixed once written; the resolution and
 * the reconciliation item are each written once (a guard trigger holds both). Amounts are read as
 * text and built with `@fixora/money` (ADR-0018 M-8). Nothing here is logged.
 */

/**
 * The port operation each command calls (held by the table's shape CHECK too). `AdjustAuthorization` calls
 * `replaceAuthorization` when it asks for a new hold (`NewProviderCallIntent.replacesHold`).
 */
export const INTENT_PROVIDER_OPERATION: Readonly<Record<IntentCommand, IntentProviderOperation>> =
  Object.freeze({
    AuthorizePayment: 'authorize',
    AdjustAuthorization: 'adjustAuthorization',
    CapturePayment: 'capture',
    RefundPayment: 'refund',
    ReleaseAuthorization: 'releaseAuthorization',
    ReleaseReplacedHold: 'releaseAuthorization',
  });

/** Two people took back the refund's record, and it is not recorded as paid again (G-COM-005-37). */
const takenBack = (table: string): string => `FROM commerce.refund_take_backs t
      JOIN commerce.refunds r ON r.id = t.refund_id AND r.status <> 'COMPLETED'
     WHERE t.operation_id = ${table}.operation_id`;

/** `table`: what the query calls `commerce.provider_call_intents`, when that is a short name. */
const columns = (
  table = 'provider_call_intents',
): string => `operation_id, payment_id, currency, command, provider_operation,
  amount_minor::text AS amount_minor, scope_version_id, payment_authorization_id, refund_id,
  split_policy_name, split_policy_version, split_rate_bps, asked_by_user_id, entered_anew,
  kept_hold_decision_id, withdrawn_at,
  GREATEST(
    (SELECT n.confirmed_at FROM commerce.not_taken_confirmations n
      WHERE n.operation_id = ${table}.operation_id),
    (SELECT max(t.confirmed_at) ${takenBack(table)})) AS not_taken_at,
  GREATEST(
    (SELECT ${eventOrderSql('n.confirmed_no', 'n.confirmed_at')} FROM commerce.not_taken_confirmations n
      WHERE n.operation_id = ${table}.operation_id),
    (SELECT max(${eventOrderSql('t.confirmed_no', 't.confirmed_at')}) ${takenBack(table)})) AS not_taken_order,
  (SELECT done.by_user_id FROM (
      SELECT ${eventOrderSql('n.confirmed_no', 'n.confirmed_at')} AS place, n.confirmed_by_user_id AS by_user_id
        FROM commerce.not_taken_confirmations n WHERE n.operation_id = ${table}.operation_id
      UNION ALL SELECT ${eventOrderSql('t.confirmed_no', 't.confirmed_at')}, t.confirmed_by_user_id ${takenBack(table)}) done
    ORDER BY done.place DESC LIMIT 1) AS not_taken_by_user_id,
  asked_at, CASE WHEN EXISTS (SELECT 1 ${takenBack(table)}) THEN 'RECONCILIATION'
    ELSE resolution END AS resolution, resolved_at, reconciliation_item_id, created_at, updated_at,
  ${eventOrderSql(`${table}.asked_no`, `${table}.created_at`)} AS asked_order,
  ${eventOrderSql(`${table}.changed_no`, `${table}.updated_at`)} AS changed_order`;
const COLUMNS = columns();

interface IntentRow extends QueryRow {
  readonly operation_id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly command: IntentCommand;
  readonly provider_operation: IntentProviderOperation;
  readonly amount_minor: string;
  readonly scope_version_id: string | null;
  readonly payment_authorization_id: string | null;
  readonly refund_id: string | null;
  readonly split_policy_name: string | null;
  readonly split_policy_version: number | null;
  readonly split_rate_bps: number | null;
  readonly asked_by_user_id: string | null;
  readonly entered_anew: boolean;
  readonly kept_hold_decision_id: string | null;
  readonly withdrawn_at: Date | null;
  readonly not_taken_at: Date | null;
  readonly not_taken_order: number | null;
  readonly not_taken_by_user_id: string | null;
  readonly asked_at: Date;
  readonly resolution: IntentResolution | null;
  readonly resolved_at: Date | null;
  readonly reconciliation_item_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly asked_order: number;
  readonly changed_order: number;
}

const toIntent = (row: IntentRow): ProviderCallIntent =>
  Object.freeze({
    operationId: row.operation_id,
    paymentId: row.payment_id,
    command: row.command,
    providerOperation: row.provider_operation,
    amount: amountOf(row.amount_minor, row.currency),
    scopeVersionId: row.scope_version_id,
    paymentAuthorizationId: row.payment_authorization_id,
    refundId: row.refund_id,
    feePolicy:
      row.split_policy_name === null ||
      row.split_policy_version === null ||
      row.split_rate_bps === null
        ? null
        : Object.freeze({
            policyName: row.split_policy_name,
            policyVersion: row.split_policy_version,
            rate: basisPoints(row.split_rate_bps),
          }),
    askedByUserId: row.asked_by_user_id,
    enteredAnew: row.entered_anew,
    keptHoldDecisionId: row.kept_hold_decision_id,
    withdrawnAt: row.withdrawn_at,
    notTakenAt: row.not_taken_at,
    notTakenOrder: row.not_taken_order,
    notTakenByUserId: row.not_taken_by_user_id,
    askedAt: row.asked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
    reconciliationItemId: row.reconciliation_item_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    askedOrder: row.asked_order,
    changedOrder: row.changed_order,
  });

const isOptionalUuid = optional(isUuid);
const SELECT_SQL = `SELECT ${COLUMNS} FROM commerce.provider_call_intents WHERE operation_id = $1`;
/**
 * The row alone: a lock that waited sees the row as it is now, but whatever the same statement reads from
 * another table as it was before the wait (READ COMMITTED). The confirmation is read after it.
 */
const LOCK_SQL =
  'SELECT operation_id FROM commerce.provider_call_intents WHERE operation_id = $1 FOR UPDATE';

function assertNewIntent(input: NewProviderCallIntent, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
  assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
  assertThat(
    Object.hasOwn(INTENT_PROVIDER_OPERATION, input.command),
    operation,
    'command',
    'a provider-calling command',
  );
  assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
  assertThat(isOptionalUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a uuid');
  assertThat(
    isOptionalUuid(input.paymentAuthorizationId),
    operation,
    'paymentAuthorizationId',
    'a uuid',
  );
  assertThat(isOptionalUuid(input.refundId), operation, 'refundId', 'a uuid');
  const fee = input.feePolicy;
  if (fee !== undefined && fee !== null) {
    assertThat(isPolicyName(fee.policyName), operation, 'feePolicy.policyName', 'a policy name');
    assertThat(
      isVersionNumber(fee.policyVersion),
      operation,
      'feePolicy.policyVersion',
      'a positive integer',
    );
    assertThat(isRate(fee.rate), operation, 'feePolicy.rate', 'a basis-point Rate');
  }
  const decision = input.keptHoldDecisionId ?? null;
  assertThat(
    decision === null ||
      (isUuid(decision) &&
        (input.command === 'ReleaseAuthorization' || input.command === 'CapturePayment')),
    operation,
    'keptHoldDecisionId',
    'a lowercase uuid, on a release or a charge only',
  );
  assertThat(
    (input.command === 'ReleaseAuthorization' && decision === null) ||
      input.command === 'ReleaseReplacedHold'
      ? input.askedByUserId === null
      : isUuid(input.askedByUserId),
    operation,
    'askedByUserId',
    'a lowercase uuid, and null for a release that nobody decided',
  );
  assertThat(
    input.replacesHold === undefined || input.command === 'AdjustAuthorization',
    operation,
    'replacesHold',
    'given for AdjustAuthorization only',
  );
  assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid Date');
}

export function createIntentRepository(): IntentRepository {
  const load = async (tx: Transaction, id: string): Promise<ProviderCallIntent | undefined> => {
    const row = (await tx.query<IntentRow>(SELECT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toIntent(row);
  };
  const reload = async (tx: Transaction, id: string, operation: string) => {
    const found = await load(tx, id);
    if (found === undefined) throw new Error(`${operation}: the intent cannot be read`);
    return found;
  };

  return Object.freeze<IntentRepository>({
    async recordIntent(tx: Transaction, input) {
      const operation = 'recordIntent';
      assertTransaction(tx, operation);
      assertNewIntent(input, operation);
      const fee = input.feePolicy ?? null;
      const row = await insertOne<IntentRow>(
        tx,
        operation,
        `INSERT INTO commerce.provider_call_intents
           (operation_id, payment_id, currency, command, provider_operation, amount_minor,
            scope_version_id, payment_authorization_id, refund_id,
            split_policy_name, split_policy_version, split_rate_bps, asked_by_user_id, asked_at,
            kept_hold_decision_id, entered_anew)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING ${COLUMNS}`,
        [
          input.operationId,
          input.paymentId,
          input.amount.currency,
          input.command,
          input.replacesHold === undefined
            ? INTENT_PROVIDER_OPERATION[input.command]
            : 'replaceAuthorization',
          input.amount.amountMinor,
          input.scopeVersionId ?? null,
          input.paymentAuthorizationId ?? null,
          input.refundId ?? null,
          fee?.policyName ?? null,
          fee?.policyVersion ?? null,
          fee === null ? null : Number(fee.rate.bps),
          input.askedByUserId,
          input.askedAt,
          input.keptHoldDecisionId ?? null,
          input.replacesHold?.otherCard ?? false,
        ],
      );
      return toIntent(row);
    },

    async loadIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'loadIntent');
      assertThat(isUuid(operationId), 'loadIntent', 'operationId', 'a lowercase uuid');
      return load(tx, operationId);
    },

    async lockIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'lockIntent');
      assertThat(isUuid(operationId), 'lockIntent', 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly operation_id: string }>(LOCK_SQL, [operationId]);
      return rows[0] === undefined ? undefined : reload(tx, operationId, 'lockIntent');
    },

    async listIntentsForPayment(tx: Transaction, paymentId) {
      const operation = 'listIntentsForPayment';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${COLUMNS} FROM commerce.provider_call_intents WHERE payment_id = $1
           ORDER BY asked_at, operation_id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listSweepCandidates(tx: Transaction, input) {
      const operation = 'listSweepCandidates';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.askedBefore), operation, 'askedBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // FIX-COM-004 D-7: unresolved, no item yet, asked before the margin; oldest first (open_idx)
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${COLUMNS} FROM commerce.provider_call_intents
           WHERE resolution IS NULL AND reconciliation_item_id IS NULL AND asked_at < $1
           ORDER BY asked_at, operation_id
           LIMIT $2`,
        [input.askedBefore, input.limit],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listDoubtfulRequests(tx: Transaction, input) {
      const operation = 'listDoubtfulRequests';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.from), operation, 'from', 'a valid Date');
      assertThat(isDate(input.before), operation, 'before', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${columns('i')} FROM commerce.provider_call_intents i
          WHERE i.resolution IS NOT NULL AND i.resolved_at >= $1 AND i.resolved_at < $2
            AND i.command IN ('AuthorizePayment', 'AdjustAuthorization', 'RefundPayment')
            AND ($4::timestamptz IS NULL OR (i.resolved_at, i.operation_id) > ($4, $5::uuid))
            AND (EXISTS (
              SELECT 1 FROM commerce.provider_event_facts f
                LEFT JOIN commerce.provider_event_fact_sweeps s
                  ON s.provider_event_id = f.provider_event_id
               WHERE f.outcome = 'DECLINED'
                 AND (f.ask_operation_id = i.operation_id OR s.restored_operation_id = i.operation_id))
              OR i.reconciliation_item_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM commerce.reconciliation_item_operations h
                          WHERE h.operation_id = i.operation_id))
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_items r
                LEFT JOIN commerce.reconciliation_item_operations o
                  ON o.reconciliation_item_id = r.id
               WHERE r.status = 'OPEN'
                 AND (r.id = i.reconciliation_item_id OR o.operation_id = i.operation_id))
          ORDER BY i.resolved_at, i.operation_id
          LIMIT $3`,
        [
          input.from,
          input.before,
          input.limit,
          input.after?.resolvedAt ?? null,
          input.after?.operationId ?? null,
        ],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listOpenReleases(tx: Transaction, input) {
      const operation = 'listOpenReleases';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const after = input.afterOperationId ?? null;
      assertThat(
        after === null || isUuid(after),
        operation,
        'afterOperationId',
        'a lowercase uuid',
      );
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<{ readonly operation_id: string }>(
        `SELECT i.operation_id FROM commerce.provider_call_intents i
           JOIN commerce.payments p ON p.id = i.payment_id
          WHERE i.resolution IS NULL AND p.provider = $3
            AND i.command IN ('ReleaseAuthorization', 'ReleaseReplacedHold')
            AND ($1::uuid IS NULL OR (i.asked_at, i.operation_id) >
                 (SELECT a.asked_at, a.operation_id FROM commerce.provider_call_intents a
                   WHERE a.operation_id = $1::uuid))
          ORDER BY i.asked_at, i.operation_id
          LIMIT $2`,
        [after, input.limit, input.provider],
      );
      return Object.freeze(rows.map((row) => row.operation_id));
    },

    async listReadCandidates(tx: Transaction, input) {
      const operation = 'listReadCandidates';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.askedBefore), operation, 'askedBefore', 'a valid Date');
      assertThat(isDate(input.lastBefore), operation, 'lastBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.maxAttempts) &&
          input.maxAttempts >= 1 &&
          input.maxAttempts <= 100,
        operation,
        'maxAttempts',
        'an integer from 1 to 100',
      );
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // FIX-COM-004 Part 3 (P3-D6): unresolved, already with a person, asked before the margin; not
      // concluded by an examination, under the attempt limit and past the spacing; oldest first
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${columns('i')} FROM commerce.provider_call_intents i
           WHERE i.resolution IS NULL AND i.reconciliation_item_id IS NOT NULL AND i.asked_at < $1
             AND NOT EXISTS (
               SELECT 1 FROM commerce.provider_call_read_attempts r
                WHERE r.operation_id = i.operation_id
                  AND r.outcome IN ('RESOLVED', 'NOT_OPEN', 'NOT_RECORDED', 'NOT_RESOLVABLE'))
             AND (SELECT count(*) FROM commerce.provider_call_read_attempts r
                   WHERE r.operation_id = i.operation_id AND r.phase = 'STARTED') < $3
             AND COALESCE((SELECT max(r.attempted_at) FROM commerce.provider_call_read_attempts r
                   WHERE r.operation_id = i.operation_id AND r.phase = 'STARTED'),
                   '-infinity'::timestamptz) < $2
           ORDER BY i.asked_at, i.operation_id
           LIMIT $4`,
        [input.askedBefore, input.lastBefore, input.maxAttempts, input.limit],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async claimReadAttempt(tx: Transaction, input) {
      const operation = 'claimReadAttempt';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(input.maxAttempts) &&
          input.maxAttempts >= 1 &&
          input.maxAttempts <= 100,
        operation,
        'maxAttempts',
        'an integer from 1 to 100',
      );
      assertThat(isDate(input.lastBefore), operation, 'lastBefore', 'a valid Date');
      assertThat(isDate(input.attemptedAt), operation, 'attemptedAt', 'a valid Date');
      // review M-1: the limit and the spacing are checked and the claim appended in one statement,
      // under the intent's lock the caller holds; HAVING without GROUP BY yields one row or none
      const { rows } = await write<{ attempt: number } & QueryRow>(
        tx,
        `INSERT INTO commerce.provider_call_read_attempts
           (operation_id, attempt, phase, outcome, attempted_at)
         SELECT $1, COALESCE(max(r.attempt), 0) + 1, 'STARTED', NULL, $4
           FROM commerce.provider_call_read_attempts r
          WHERE r.operation_id = $1 AND r.phase = 'STARTED'
         HAVING count(*) < $2
            AND COALESCE(max(r.attempted_at), '-infinity'::timestamptz) < $3
            AND NOT EXISTS (
              SELECT 1 FROM commerce.provider_call_read_attempts t
               WHERE t.operation_id = $1
                 AND t.outcome IN ('RESOLVED', 'NOT_OPEN', 'NOT_RECORDED', 'NOT_RESOLVABLE'))
         RETURNING attempt`,
        [input.operationId, input.maxAttempts, input.lastBefore, input.attemptedAt],
      );
      const row = rows[0];
      return row === undefined ? undefined : Object.freeze({ attempt: row.attempt });
    },

    async recordReadOutcome(tx: Transaction, input) {
      const operation = 'recordReadOutcome';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(input.attempt) && input.attempt >= 1,
        operation,
        'attempt',
        'a positive integer',
      );
      assertThat(
        (READ_ATTEMPT_OUTCOMES as readonly unknown[]).includes(input.outcome),
        operation,
        'outcome',
        'a read attempt outcome',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      // only a claimed attempt is finished; a second outcome is a key conflict
      await insertOne<{ attempt: number } & QueryRow>(
        tx,
        operation,
        `INSERT INTO commerce.provider_call_read_attempts
           (operation_id, attempt, phase, outcome, attempted_at)
         SELECT operation_id, attempt, 'FINISHED', $3, $4
           FROM commerce.provider_call_read_attempts
          WHERE operation_id = $1 AND attempt = $2 AND phase = 'STARTED'
         RETURNING attempt`,
        [input.operationId, input.attempt, input.outcome, input.recordedAt],
      );
    },

    async linkReconciliationItem(tx: Transaction, operationId, reconciliationItemId) {
      const operation = 'linkReconciliationItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      const updated = await write(
        tx,
        `UPDATE commerce.provider_call_intents SET reconciliation_item_id = $2, updated_at = now()
           WHERE operation_id = $1 AND reconciliation_item_id IS NULL AND resolution IS NULL`,
        [operationId, reconciliationItemId],
      );
      return Object.freeze({
        linked: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },

    async resolveIntent(tx: Transaction, operationId, input) {
      const operation = 'resolveIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        (['APPLIED', 'RECONCILIATION'] as readonly unknown[]).includes(input.resolution),
        operation,
        'resolution',
        'APPLIED or RECONCILIATION',
      );
      assertThat(isDate(input.resolvedAt), operation, 'resolvedAt', 'a valid Date');
      const updated = await write(
        tx,
        `UPDATE commerce.provider_call_intents
           SET resolution = $2, resolved_at = $3, updated_at = now()
           WHERE operation_id = $1 AND resolution IS NULL`,
        [operationId, input.resolution, input.resolvedAt],
      );
      return Object.freeze({
        resolved: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },

    async withdrawIntent(tx: Transaction, operationId, withdrawnAt) {
      const operation = 'withdrawIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isDate(withdrawnAt), operation, 'withdrawnAt', 'a valid Date');
      const updated = await write(
        tx,
        `UPDATE commerce.provider_call_intents
           SET resolution = 'RECONCILIATION', resolved_at = COALESCE(resolved_at, $2),
               withdrawn_at = $2, updated_at = now()
           WHERE operation_id = $1 AND withdrawn_at IS NULL AND resolution IS DISTINCT FROM 'APPLIED'`,
        [operationId, withdrawnAt],
      );
      return updated.rowCount === 1;
    },

    async recordNotTakenCheck(tx: Transaction, input) {
      const operation = 'recordNotTakenCheck';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of ['id', 'paymentId', 'operationId', 'readByUserId'] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(
        typeof input.nothingTaken === 'boolean',
        operation,
        'nothingTaken',
        'true or false',
      );
      assertThat(typeof input.holdGone === 'boolean', operation, 'holdGone', 'true or false');
      assertThat(isDate(input.startedAt), operation, 'startedAt', 'a valid Date');
      assertThat(isCounted(input.startedOrder), operation, 'startedOrder', 'a counted order');
      assertThat(
        input.shownHolds.every(isProviderReference),
        operation,
        'shownHolds',
        'opaque provider references',
      );
      await write(
        tx,
        `INSERT INTO commerce.not_taken_reads
           (id, payment_id, operation_id, read_by_user_id, nothing_taken, started_at, hold_gone,
            started_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          input.id,
          input.paymentId,
          input.operationId,
          input.readByUserId,
          input.nothingTaken,
          input.startedAt,
          input.holdGone,
          input.startedOrder,
        ],
      );
      if (input.shownHolds.length === 0) return;
      await write(
        tx,
        `INSERT INTO commerce.not_taken_read_holds (read_id, provider_reference)
         SELECT $1, reference FROM unnest($2::text[]) AS reference`,
        [input.id, [...input.shownHolds]],
      );
    },

    async listShownHolds(tx: Transaction, operationId) {
      const operation = 'listShownHolds';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly provider_reference: string } & QueryRow>(
        `SELECT DISTINCT h.provider_reference
           FROM commerce.not_taken_read_holds h
           JOIN commerce.not_taken_reads r ON r.id = h.read_id
          WHERE r.operation_id = $1 ORDER BY h.provider_reference`,
        [operationId],
      );
      return Object.freeze(rows.map((row) => row.provider_reference));
    },

    async latestNotTakenCheck(tx: Transaction, operationId) {
      const operation = 'latestNotTakenCheck';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const row = (
        await tx.query<
          {
            readonly id: string;
            readonly nothing_taken: boolean;
            readonly hold_gone: boolean;
            readonly started_at: Date;
            readonly started_order: number;
            readonly read_by_user_id: string;
            readonly shown_holds: string[];
          } & QueryRow
        >(
          // reads can overlap: one shows that nothing was taken only if it began after every read that
          // did not show it was kept
          `SELECT r.id, r.started_at, r.read_by_user_id, r.hold_gone,
                  ${eventOrderSql('r.started_no', 'r.started_at')} AS started_order,
                  ARRAY(SELECT h.provider_reference FROM commerce.not_taken_read_holds h
                         WHERE h.read_id = r.id ORDER BY h.provider_reference) AS shown_holds,
                  r.nothing_taken AND NOT ${isStartUnknownSql('r')} AND NOT EXISTS (
                    SELECT 1 FROM commerce.not_taken_reads o
                     WHERE o.operation_id = r.operation_id AND NOT o.nothing_taken
                       AND ${eventOrderSql('o.kept_no', 'o.created_at')}
                         >= ${eventOrderSql('r.started_no', 'r.started_at')}) AS nothing_taken
             FROM commerce.not_taken_reads r
            WHERE r.operation_id = $1 ORDER BY ${checkPlaceSql('r')} DESC, r.id DESC LIMIT 1`,
          [operationId],
        )
      ).rows[0];
      return row === undefined
        ? undefined
        : Object.freeze({
            id: row.id,
            nothingTaken: row.nothing_taken,
            holdGone: row.hold_gone,
            startedAt: row.started_at,
            startedOrder: row.started_order,
            readByUserId: row.read_by_user_id,
            shownHolds: Object.freeze(row.shown_holds),
          });
    },

    async confirmNotTaken(tx: Transaction, input) {
      const operation = 'confirmNotTaken';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        isUuid(input.confirmedByUserId),
        operation,
        'confirmedByUserId',
        'a lowercase uuid',
      );
      const { check } = input;
      await write(
        tx,
        `INSERT INTO commerce.not_taken_confirmations
           (operation_id, read_id, read_by_user_id, nothing_taken, confirmed_by_user_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          input.operationId,
          check.id,
          check.readByUserId,
          check.nothingTaken,
          input.confirmedByUserId,
        ],
      );
    },
  });
}

export const intentRepository: IntentRepository = createIntentRepository();
