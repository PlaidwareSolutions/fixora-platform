import { randomUUID } from 'node:crypto';

import { type Money, basisPoints, splitFee } from '@fixora/money';
import type { QueryRow, Transaction } from '@fixora/platform-database';
import { countedOrNull, eventOrderSql } from '@fixora/platform-payments';
import { AppError } from '@fixora/platform-errors';

import type {
  Dispute,
  FeeSplitRecord,
  Payment,
  PaymentAuthorization,
  PaymentCapture,
  PaymentRepository,
  PayeeAmount,
  PlatformFee,
  ProcessingFee,
  Refund,
  RefundOutsideRecord,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_DISPUTE_NOT_FOUND,
  COMMERCE_PAYMENT_NOT_FOUND,
  COMMERCE_REFUND_NOT_FOUND,
  COMMERCE_WRITE_CONFLICT,
} from '../../domain/errors/commerce-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isAmount,
  isDate,
  isPolicyName,
  isPositiveAmount,
  isProvider,
  isProviderReference,
  isRate,
  isRecord,
  isUuid,
  isVersionNumber,
  optional,
} from '../../domain/value-objects/checks.js';
import {
  type DisputeOutcome,
  type DisputeStatus,
  isDisputeOutcome,
  type PaymentState,
  type RefundStatus,
  isPaymentState,
} from '../../domain/value-objects/vocabulary.js';
import {
  amountOf,
  assertTransaction,
  bumpPayment,
  currencyOf,
  insertOne,
  saveVersioned,
  write,
} from './sql.js';

/**
 * The Payment repository (FIX-COM-001 decisions D-1, D-2, D-5, D-7, D-9, D-10; ADR-0018 M-4 to
 * M-8, M-12). The root is saved by compare-and-set, and every child write compares and bumps the
 * payment's version first, so a stale command writes nothing. Amounts are read as `::text` and
 * built with `@fixora/money` (M-8); the database refuses an amount out of range, an unsupported
 * currency, a child whose currency differs from the payment's, a fee basis that is not the captured
 * amount, a fee not rounded down and a payee share that is not exactly the rest.
 */

const PAYMENT_COLUMNS = `id, work_order_id, payer_user_id, payee_organization_id, provider,
  provider_payment_reference, currency, state, state_changed_at, version, created_at, updated_at,
  beside_live`;
const AUTHORIZATION_COLUMNS = `id, payment_id, currency, sequence_number, scope_version_id,
  amount_minor::text AS amount_minor, provider_reference, authorized_at, created_at`;
/** The looks at the hold `a` (G-COM-006-1). A raised hold has more than one row, and one reference. */
const LOOKS_OF_HOLD = `commerce.hold_looks k
  JOIN commerce.payment_authorizations o ON o.id = k.payment_authorization_id
 WHERE o.payment_id = a.payment_id AND o.provider_reference = a.provider_reference`;
const CAPTURE_COLUMNS = `id, payment_id, currency, amount_minor::text AS amount_minor,
  provider_reference, captured_at, created_at`;
const FEE_COLUMNS = `id, payment_id, currency, payment_capture_id, payment_authorization_id,
  scope_version_id, basis_minor::text AS basis_minor, rate_bps, amount_minor::text AS amount_minor, policy_name, policy_version, computed_at, created_at`;
const PAYEE_COLUMNS = `id, payment_id, currency, payee_organization_id, payment_capture_id,
  platform_fee_id, basis_minor::text AS basis_minor,
  platform_fee_minor::text AS platform_fee_minor, amount_minor::text AS amount_minor, created_at`;
const REFUND_COLUMNS = `id, payment_id, currency, amount_minor::text AS amount_minor, status,
  provider_reference, requested_at, completed_at, failed_at, replaces_refund_id, created_at,
  updated_at, (SELECT c.amount_minor::text FROM commerce.refund_confirmations c
    WHERE c.refund_id = refunds.id AND refunds.status = 'COMPLETED'
    ORDER BY c.confirmed_at DESC, c.provider_read_id LIMIT 1) AS confirmed_minor,
  coalesce(requested_no, (SELECT min(i.asked_no) FROM commerce.provider_call_intents i
    WHERE i.payment_id = refunds.payment_id AND i.refund_id = refunds.id))::float8 AS requested_order,
  ended_no::float8 AS ended_order,
  (SELECT json_build_object('at', t.taken_back_at, 'no', t.confirmed_no)
     FROM commerce.refund_take_backs t WHERE t.refund_id = refunds.id
    ORDER BY ${eventOrderSql('t.confirmed_no', 't.taken_back_at')} DESC LIMIT 1) AS taken_back,
  (SELECT ${eventOrderSql('f.recorded_no', 'refunds.created_at')} FROM commerce.found_refund_records f
    WHERE f.refund_id = refunds.id) AS recorded_order,
  EXISTS (SELECT 1 FROM commerce.found_refund_take_backs t
    WHERE t.refund_id = refunds.id) AS is_taken_out,
  (SELECT json_agg(json_build_object('id', o.id, 'amount', o.amount_minor::text,
      'currency', o.currency, 'on', to_char(o.given_back_on, 'YYYY-MM-DD'), 'reference', o.reference,
      'by', o.proposed_by_user_id, 'at', o.proposed_at, 'outcome', d.outcome,
      'decided_by', d.decided_by_user_id, 'decided_at', d.decided_at, 'decided_no', d.decided_no) ORDER BY o.proposed_at, o.id)
     FROM commerce.refund_outside_records o
     LEFT JOIN commerce.refund_outside_decisions d ON d.record_id = o.id
    WHERE o.refund_id = refunds.id) AS outside`;
const PROCESSING_FEE_COLUMNS = `id, payment_id, currency, payment_capture_id,
  amount_minor::text AS amount_minor, provider_reference, recorded_at, created_at`;
const DISPUTE_COLUMNS = `id, payment_id, currency, amount_minor::text AS amount_minor, provider,
  provider_reference, status, outcome, opened_at, resolved_at, created_at, updated_at`;

interface PaymentRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly payer_user_id: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly provider_payment_reference: string | null;
  readonly currency: string;
  readonly state: PaymentState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly beside_live: boolean;
}

interface AuthorizationRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly sequence_number: number;
  readonly scope_version_id: string;
  readonly amount_minor: string;
  readonly provider_reference: string | null;
  readonly authorized_at: Date;
  readonly created_at: Date;
  /** Only where the looks at the hold are read as well: a row just written has none. */
  readonly hold_ends_at?: Date | null;
  readonly hold_ended?: boolean;
  readonly hold_charged_order?: number | null;
}

interface CaptureRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly provider_reference: string | null;
  readonly captured_at: Date;
  readonly created_at: Date;
}

interface FeeRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly payment_capture_id: string;
  readonly payment_authorization_id: string;
  readonly scope_version_id: string;
  readonly basis_minor: string;
  readonly rate_bps: number;
  readonly amount_minor: string;
  readonly policy_name: string;
  readonly policy_version: number;
  readonly computed_at: Date;
  readonly created_at: Date;
}

interface PayeeRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly payee_organization_id: string;
  readonly payment_capture_id: string;
  readonly platform_fee_id: string;
  readonly basis_minor: string;
  readonly platform_fee_minor: string;
  readonly amount_minor: string;
  readonly created_at: Date;
}

interface ProcessingFeeRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly payment_capture_id: string;
  readonly amount_minor: string;
  readonly provider_reference: string | null;
  readonly recorded_at: Date;
  readonly created_at: Date;
}

/** One record of money given back outside the provider, as `REFUND_COLUMNS` builds it. */
interface OutsideRow {
  readonly id: string;
  readonly amount: string;
  readonly currency: string;
  readonly on: string;
  readonly reference: string;
  readonly by: string;
  readonly at: string;
  readonly outcome: 'CONFIRMED' | 'WITHDRAWN' | null;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly decided_no: number | null;
}

interface RefundRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly status: RefundStatus;
  readonly provider_reference: string | null;
  readonly requested_at: Date;
  readonly completed_at: Date | null;
  readonly failed_at: Date | null;
  readonly replaces_refund_id: string | null;
  readonly confirmed_minor: string | null;
  readonly requested_order: number | null;
  readonly ended_order: number | null;
  readonly taken_back: { readonly at: string; readonly no: number | null } | null;
  readonly recorded_order: number | null;
  readonly is_taken_out: boolean;
  readonly outside: readonly OutsideRow[] | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface DisputeRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly provider: string;
  readonly provider_reference: string;
  readonly status: DisputeStatus;
  readonly outcome: DisputeOutcome | null;
  readonly opened_at: Date;
  readonly resolved_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toPayment = (row: PaymentRow): Payment =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    payerUserId: row.payer_user_id,
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    providerPaymentReference: row.provider_payment_reference,
    currency: currencyOf(row.currency),
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    besideLive: row.beside_live,
  });

const toAuthorization = (row: AuthorizationRow): PaymentAuthorization =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    sequenceNumber: row.sequence_number,
    scopeVersionId: row.scope_version_id,
    amount: amountOf(row.amount_minor, row.currency),
    providerReference: row.provider_reference,
    authorizedAt: row.authorized_at,
    createdAt: row.created_at,
    holdEndsAt: row.hold_ends_at ?? null,
    holdEnded: row.hold_ended === true,
    holdChargedOrder: row.hold_charged_order ?? null,
  });

const toCapture = (row: CaptureRow): PaymentCapture =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    amount: amountOf(row.amount_minor, row.currency),
    providerReference: row.provider_reference,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
  });

const toFee = (row: FeeRow): PlatformFee =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    paymentCaptureId: row.payment_capture_id,
    paymentAuthorizationId: row.payment_authorization_id,
    scopeVersionId: row.scope_version_id,
    basis: amountOf(row.basis_minor, row.currency),
    rate: basisPoints(row.rate_bps),
    amount: amountOf(row.amount_minor, row.currency),
    policyName: row.policy_name,
    policyVersion: row.policy_version,
    computedAt: row.computed_at,
    createdAt: row.created_at,
  });

const toPayee = (row: PayeeRow): PayeeAmount =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    paymentCaptureId: row.payment_capture_id,
    platformFeeId: row.platform_fee_id,
    payeeOrganizationId: row.payee_organization_id,
    basis: amountOf(row.basis_minor, row.currency),
    platformFee: amountOf(row.platform_fee_minor, row.currency),
    amount: amountOf(row.amount_minor, row.currency),
    createdAt: row.created_at,
  });

const toProcessingFee = (row: ProcessingFeeRow): ProcessingFee =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    paymentCaptureId: row.payment_capture_id,
    amount: amountOf(row.amount_minor, row.currency),
    providerReference: row.provider_reference,
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
  });

const toOutside = (row: OutsideRow): RefundOutsideRecord => {
  const decidedAt = row.decided_at === null ? null : new Date(row.decided_at);
  const isConfirmed = row.outcome === 'CONFIRMED';
  const isWithdrawn = row.outcome === 'WITHDRAWN';
  return Object.freeze({
    id: row.id,
    amount: amountOf(row.amount, row.currency),
    givenBackOn: row.on,
    reference: row.reference,
    proposedByUserId: row.by,
    proposedAt: new Date(row.at),
    confirmedByUserId: isConfirmed ? row.decided_by : null,
    confirmedAt: isConfirmed ? decidedAt : null,
    ...(isConfirmed && row.decided_no !== null ? { confirmedOrder: row.decided_no } : {}),
    withdrawnByUserId: isWithdrawn ? row.decided_by : null,
    withdrawnAt: isWithdrawn ? decidedAt : null,
  });
};

const toRefund = (row: RefundRow): Refund =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    amount: amountOf(row.amount_minor, row.currency),
    confirmedAmount:
      row.confirmed_minor === null ? null : amountOf(row.confirmed_minor, row.currency),
    status: row.status,
    providerReference: row.provider_reference,
    requestedAt: row.requested_at,
    ...(row.requested_order === null ? {} : { requestedOrder: row.requested_order }),
    ...(row.ended_order === null ? {} : { endedOrder: row.ended_order }),
    completedAt: row.completed_at,
    ...(row.taken_back === null ? {} : { takenBackAt: new Date(row.taken_back.at) }),
    ...(typeof row.taken_back?.no === 'number' ? { takenBackOrder: row.taken_back.no } : {}),
    ...(row.recorded_order === null
      ? {}
      : { isFound: true as const, recordedOrder: row.recorded_order }),
    ...(row.is_taken_out ? { isTakenOut: true as const } : {}),
    ...(row.outside === null ? {} : { outside: Object.freeze(row.outside.map(toOutside)) }),
    failedAt: row.failed_at,
    replacesRefundId: row.replaces_refund_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toDispute = (row: DisputeRow): Dispute =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    amount: amountOf(row.amount_minor, row.currency),
    provider: row.provider,
    providerReference: row.provider_reference,
    status: row.status,
    outcome: row.outcome,
    openedAt: row.opened_at,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_PAYMENT_SQL = `SELECT ${PAYMENT_COLUMNS} FROM commerce.payments WHERE id = $1`;
const SAVE_PAYMENT_SQL = `UPDATE commerce.payments SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, provider_payment_reference = coalesce($3, provider_payment_reference),
  beside_live = beside_live OR $6, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 AND state = $5 RETURNING version`;
const PAYMENT_VERSION_SQL = 'SELECT version FROM commerce.payments WHERE id = $1';
const PAYEE_OF_PAYMENT_SQL = 'SELECT payee_organization_id FROM commerce.payments WHERE id = $1';

/** A `Money` as the two bound parameters of an amount: the count and its currency. */
const amountParams = (amount: Money): readonly [bigint, string] => [
  amount.amountMinor,
  amount.currency,
];

function assertChildArguments(
  operation: string,
  paymentId: unknown,
  expectedVersion: unknown,
  input: unknown,
): void {
  assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
  assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a positive integer');
  assertThat(isRecord(input), operation, 'input', 'an object');
}

const isOptionalReference = optional(isProviderReference);

export function createPaymentRepository(): PaymentRepository {
  const loadById = async (tx: Transaction, id: string): Promise<Payment | undefined> => {
    const row = (await tx.query<PaymentRow>(SELECT_PAYMENT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toPayment(row);
  };

  return Object.freeze<PaymentRepository>({
    async createPayment(tx: Transaction, input) {
      const operation = 'createPayment';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isUuid(input.payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(
        isUuid(input.payeeOrganizationId),
        operation,
        'payeeOrganizationId',
        'a lowercase uuid',
      );
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        typeof input.currency === 'string',
        operation,
        'currency',
        'a currency code string',
      );
      const row = await insertOne<PaymentRow>(
        tx,
        operation,
        `INSERT INTO commerce.payments
           (id, work_order_id, payer_user_id, payee_organization_id, provider, currency)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${PAYMENT_COLUMNS}`,
        [
          id,
          input.workOrderId,
          input.payerUserId,
          input.payeeOrganizationId,
          input.provider,
          input.currency,
        ],
      );
      return toPayment(row);
    },

    async loadPayment(tx: Transaction, id) {
      assertTransaction(tx, 'loadPayment');
      assertThat(isUuid(id), 'loadPayment', 'id', 'a lowercase uuid');
      return loadById(tx, id);
    },

    async listPaymentsForWorkOrder(tx: Transaction, workOrderId) {
      const operation = 'listPaymentsForWorkOrder';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM commerce.payments WHERE work_order_id = $1
         ORDER BY created_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toPayment));
    },

    async listHeldPayments(tx: Transaction, input) {
      const operation = 'listHeldPayments';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const after = input.afterPaymentId ?? null;
      assertThat(after === null || isUuid(after), operation, 'afterPaymentId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // the creation time never changes, so a payment that moved meanwhile keeps its place
      const { rows } = await tx.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM commerce.payments
          WHERE provider = $3 AND state IN ('AUTHORIZED', 'CAPTURE_PENDING')
            AND ($1::uuid IS NULL OR (created_at, id) >
                 (SELECT a.created_at, a.id FROM commerce.payments a WHERE a.id = $1::uuid))
          ORDER BY created_at, id
          LIMIT $2`,
        [after, input.limit, input.provider],
      );
      return Object.freeze(rows.map(toPayment));
    },

    async listChargesWithoutCompletion(tx: Transaction, input) {
      const operation = 'listChargesWithoutCompletion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const after = input.afterPaymentId ?? null;
      assertThat(after === null || isUuid(after), operation, 'afterPaymentId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // the creation time never changes, so a payment that moved meanwhile keeps its place
      const { rows } = await tx.query<PaymentRow>(
        `SELECT ${PAYMENT_COLUMNS} FROM commerce.payments
          WHERE provider = $3 AND state IN ('CAPTURED', 'PARTIALLY_REFUNDED', 'DISPUTED')
            AND NOT EXISTS (SELECT 1 FROM commerce.work_order_service_facts s
                 WHERE s.work_order_id = payments.work_order_id AND s.kind = 'WORK_COMPLETED')
            AND NOT EXISTS (SELECT 1 FROM commerce.reconciliation_items i
                 WHERE i.payment_id = payments.id AND i.status = 'OPEN'
                   AND i.kind = 'CHARGED_JOB_ENDED')
            AND ($1::uuid IS NULL OR (created_at, id) >
                 (SELECT a.created_at, a.id FROM commerce.payments a WHERE a.id = $1::uuid))
          ORDER BY created_at, id
          LIMIT $2`,
        [after, input.limit, input.provider],
      );
      return Object.freeze(rows.map(toPayment));
    },

    async savePayment(tx: Transaction, next) {
      const operation = 'savePayment';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      // FIX-COM-003 D-21: only a change a state-machine operation minted, unchanged
      assertThat(
        isMintedChange(next),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isPaymentState(next.from), operation, 'from', 'a payment state');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isPaymentState(next.state), operation, 'state', 'a payment state');
      assertThat(
        isOptionalReference(next.providerPaymentReference),
        operation,
        'providerPaymentReference',
        'a provider reference',
      );
      await saveVersioned(tx, {
        id: next.id,
        updateSql: SAVE_PAYMENT_SQL,
        updateParams: [
          next.id,
          next.state,
          next.providerPaymentReference ?? null,
          next.version,
          next.from,
          next.besideLive === true,
        ],
        notApplied: COMMERCE_WRITE_CONFLICT,
        currentVersionSql: PAYMENT_VERSION_SQL,
        notFound: COMMERCE_PAYMENT_NOT_FOUND,
      });
      const saved = await loadById(tx, next.id);
      if (saved === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return saved;
    },

    async appendAuthorization(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'appendAuthorization';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      assertThat(
        isOptionalReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      assertThat(isDate(input.authorizedAt), operation, 'authorizedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      // the next number is taken under the payment's compare-and-set; the unique key backs it
      const row = await insertOne<AuthorizationRow>(
        tx,
        operation,
        `INSERT INTO commerce.payment_authorizations
           (id, payment_id, amount_minor, currency, sequence_number, scope_version_id,
            provider_reference, authorized_at)
         VALUES ($1, $2, $3, $4,
           (SELECT coalesce(max(sequence_number), 0) + 1 FROM commerce.payment_authorizations
            WHERE payment_id = $2),
           $5, $6, $7)
         RETURNING ${AUTHORIZATION_COLUMNS}`,
        [
          randomUUID(),
          paymentId,
          ...amountParams(input.amount),
          input.scopeVersionId,
          input.providerReference ?? null,
          input.authorizedAt,
        ],
      );
      return Object.freeze({ authorization: toAuthorization(row), rootVersion });
    },

    async listAuthorizations(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listAuthorizations');
      assertThat(isUuid(paymentId), 'listAuthorizations', 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<AuthorizationRow>(
        `SELECT ${AUTHORIZATION_COLUMNS},
                (SELECT k.ends_at FROM ${LOOKS_OF_HOLD} AND k.ends_at IS NOT NULL
                  ORDER BY k.looked_no DESC LIMIT 1) AS hold_ends_at,
                EXISTS (SELECT 1 FROM ${LOOKS_OF_HOLD} AND k.shown = 'ENDED') AS hold_ended,
                (SELECT max(k.looked_no)::float8 FROM ${LOOKS_OF_HOLD} AND k.shown = 'CHARGED')
                  AS hold_charged_order
           FROM commerce.payment_authorizations a
          WHERE payment_id = $1 ORDER BY sequence_number`,
        [paymentId],
      );
      return Object.freeze(rows.map(toAuthorization));
    },

    async recordCapture(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'recordCapture';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      assertThat(
        isOptionalReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      assertThat(isDate(input.capturedAt), operation, 'capturedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = await insertOne<CaptureRow>(
        tx,
        operation,
        `INSERT INTO commerce.payment_captures
           (id, payment_id, amount_minor, currency, provider_reference, captured_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${CAPTURE_COLUMNS}`,
        [
          randomUUID(),
          paymentId,
          ...amountParams(input.amount),
          input.providerReference ?? null,
          input.capturedAt,
        ],
      );
      return Object.freeze({ capture: toCapture(row), rootVersion });
    },

    async listCaptures(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listCaptures');
      assertThat(isUuid(paymentId), 'listCaptures', 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<CaptureRow>(
        `SELECT ${CAPTURE_COLUMNS} FROM commerce.payment_captures WHERE payment_id = $1
         ORDER BY captured_at, id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toCapture));
    },

    async recordFeeSplit(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'recordFeeSplit';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.paymentCaptureId), operation, 'paymentCaptureId', 'a lowercase uuid');
      assertThat(
        isUuid(input.paymentAuthorizationId),
        operation,
        'paymentAuthorizationId',
        'a lowercase uuid',
      );
      assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
      assertThat(isPositiveAmount(input.basis), operation, 'basis', 'a positive Money');
      assertThat(isRate(input.rate), operation, 'rate', 'a basis-point Rate');
      assertThat(isPolicyName(input.policyName), operation, 'policyName', 'a policy name');
      assertThat(
        isVersionNumber(input.policyVersion),
        operation,
        'policyVersion',
        'a positive integer',
      );
      assertThat(isDate(input.computedAt), operation, 'computedAt', 'a valid Date');
      // ADR-0018 M-12: computed once, here, from the approved price; the database holds the same rule
      const { platformFee, payeeAmount } = splitFee(input.basis, input.rate);
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const payee = (
        await tx.query<QueryRow & { readonly payee_organization_id: string }>(
          PAYEE_OF_PAYMENT_SQL,
          [paymentId],
        )
      ).rows[0];
      if (payee === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
      const fee = await insertOne<FeeRow>(
        tx,
        operation,
        `INSERT INTO commerce.platform_fees
           (id, payment_id, basis_minor, currency, payment_capture_id, payment_authorization_id,
            scope_version_id, rate_bps, amount_minor, policy_name, policy_version, computed_at,
            kept_hold_charge_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${FEE_COLUMNS}`,
        [
          randomUUID(),
          paymentId,
          ...amountParams(input.basis),
          input.paymentCaptureId,
          input.paymentAuthorizationId,
          input.scopeVersionId,
          Number(input.rate.bps),
          platformFee.amountMinor,
          input.policyName,
          input.policyVersion,
          input.computedAt,
          input.keptHoldDecisionId ?? null,
        ],
      );
      const share = await insertOne<PayeeRow>(
        tx,
        operation,
        `INSERT INTO commerce.payee_amounts
           (id, payment_id, basis_minor, currency, payee_organization_id, payment_capture_id,
            platform_fee_id, platform_fee_minor, amount_minor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${PAYEE_COLUMNS}`,
        [
          randomUUID(),
          paymentId,
          ...amountParams(input.basis),
          payee.payee_organization_id,
          input.paymentCaptureId,
          fee.id,
          platformFee.amountMinor,
          payeeAmount.amountMinor,
        ],
      );
      return Object.freeze({
        split: Object.freeze({ platformFee: toFee(fee), payeeAmount: toPayee(share) }),
        rootVersion,
      });
    },

    async listFeeSplits(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listFeeSplits');
      assertThat(isUuid(paymentId), 'listFeeSplits', 'paymentId', 'a lowercase uuid');
      const fees = (
        await tx.query<FeeRow>(
          `SELECT ${FEE_COLUMNS} FROM commerce.platform_fees WHERE payment_id = $1
           ORDER BY computed_at, id`,
          [paymentId],
        )
      ).rows;
      const shares = (
        await tx.query<PayeeRow>(
          `SELECT ${PAYEE_COLUMNS} FROM commerce.payee_amounts WHERE payment_id = $1`,
          [paymentId],
        )
      ).rows;
      const byFee = new Map(shares.map((row) => [row.platform_fee_id, row]));
      return Object.freeze(
        fees.map((row): FeeSplitRecord => {
          const share = byFee.get(row.id);
          if (share === undefined) throw new Error('listFeeSplits: a fee has no payee share');
          return Object.freeze({ platformFee: toFee(row), payeeAmount: toPayee(share) });
        }),
      );
    },

    async recordProcessingFee(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'recordProcessingFee';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.paymentCaptureId), operation, 'paymentCaptureId', 'a lowercase uuid');
      assertThat(
        isAmount(input.amount) && input.amount.amountMinor >= 0n,
        operation,
        'amount',
        'a non-negative Money',
      );
      assertThat(
        isOptionalReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = await insertOne<ProcessingFeeRow>(
        tx,
        operation,
        `INSERT INTO commerce.processing_fees
           (id, payment_id, amount_minor, currency, payment_capture_id, provider_reference,
            recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${PROCESSING_FEE_COLUMNS}`,
        [
          randomUUID(),
          paymentId,
          ...amountParams(input.amount),
          input.paymentCaptureId,
          input.providerReference ?? null,
          input.recordedAt,
        ],
      );
      return Object.freeze({ processingFee: toProcessingFee(row), rootVersion });
    },

    async listProcessingFees(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listProcessingFees');
      assertThat(isUuid(paymentId), 'listProcessingFees', 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<ProcessingFeeRow>(
        `SELECT ${PROCESSING_FEE_COLUMNS} FROM commerce.processing_fees WHERE payment_id = $1
         ORDER BY recorded_at, id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toProcessingFee));
    },

    async listCapturesAwaitingProcessingFee(tx: Transaction, input) {
      const operation = 'listCapturesAwaitingProcessingFee';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // G-COM-002-6: one processing fee per capture (processing_fees_capture_key), so a capture
      // with a fee is done; a payment a person already holds an item for is the second list's
      const { rows } = await tx.query<CaptureRow>(
        `SELECT c.id, c.payment_id, c.currency, c.amount_minor::text AS amount_minor,
                c.provider_reference, c.captured_at, c.created_at
           FROM commerce.payment_captures c
           JOIN commerce.payments p ON p.id = c.payment_id
          WHERE p.provider = $1
            AND c.provider_reference IS NOT NULL
            -- a charge Fixora never asked for has no share for the company (FIX-COM-005 box 4)
            AND EXISTS (
              SELECT 1 FROM commerce.payee_amounts s WHERE s.payment_capture_id = c.id)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.processing_fees f WHERE f.payment_capture_id = c.id)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_items i
               WHERE i.payment_id = c.payment_id AND i.kind = 'PAYOUT_NOT_CREATED')
          ORDER BY c.captured_at, c.id
          LIMIT $2`,
        [input.provider, input.limit],
      );
      return Object.freeze(rows.map(toCapture));
    },

    async listCapturesWithUnreadableFee(tx: Transaction, input) {
      const operation = 'listCapturesWithUnreadableFee';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        input.afterId === undefined || isUuid(input.afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<CaptureRow>(
        `SELECT c.id, c.payment_id, c.currency, c.amount_minor::text AS amount_minor,
                c.provider_reference, c.captured_at, c.created_at
           FROM commerce.payment_captures c
           JOIN commerce.payments p ON p.id = c.payment_id
          WHERE p.provider = $1
            AND ($3::uuid IS NULL OR c.id > $3::uuid)
            AND c.provider_reference IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM commerce.processing_fees f WHERE f.payment_capture_id = c.id)
            AND EXISTS (
              SELECT 1 FROM commerce.reconciliation_items i
               WHERE i.payment_id = c.payment_id AND i.kind = 'PAYOUT_NOT_CREATED')
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_items i
               WHERE i.payment_id = c.payment_id AND i.kind = 'PAYOUT_NOT_CREATED'
                 AND i.difference_minor <> 0)
          ORDER BY c.id
          LIMIT $2`,
        [input.provider, input.limit, input.afterId ?? null],
      );
      return Object.freeze(rows.map(toCapture));
    },

    async requestRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'requestRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      assertThat(
        isOptionalReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      const replaces = input.replacesRefundId ?? null;
      assertThat(
        replaces === null || isUuid(replaces),
        operation,
        'replacesRefundId',
        'a lowercase uuid',
      );
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = await insertOne<RefundRow>(
        tx,
        operation,
        `INSERT INTO commerce.refunds
           (id, payment_id, amount_minor, currency, provider_reference, requested_at,
            replaces_refund_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${REFUND_COLUMNS}`,
        [
          id,
          paymentId,
          ...amountParams(input.amount),
          input.providerReference ?? null,
          input.requestedAt,
          replaces,
        ],
      );
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async completeRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'completeRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.refundId), operation, 'refundId', 'a lowercase uuid');
      assertThat(isDate(input.completedAt), operation, 'completedAt', 'a valid Date');
      assertThat(
        isOptionalReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = (
        await write<RefundRow>(
          tx,
          `UPDATE commerce.refunds SET status = 'COMPLETED', completed_at = $3,
             provider_reference = coalesce($4, provider_reference), updated_at = now()
           WHERE id = $1 AND payment_id = $2 RETURNING ${REFUND_COLUMNS}`,
          [input.refundId, paymentId, input.completedAt, input.providerReference ?? null],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async recordRefundConfirmation(tx: Transaction, paymentId, input) {
      const operation = 'recordRefundConfirmation';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of [
        'refundId',
        'providerReadId',
        'readByUserId',
        'confirmedByUserId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.refund_confirmations
           (refund_id, payment_id, provider_read_id, read_by_user_id, confirmed_by_user_id,
            amount_minor, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING refund_id`,
        [
          input.refundId,
          paymentId,
          input.providerReadId,
          input.readByUserId,
          input.confirmedByUserId,
          ...amountParams(input.amount),
        ],
      );
    },

    async takeBackRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'takeBackRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      for (const field of [
        'refundId',
        'operationId',
        'providerReadId',
        'readByUserId',
        'confirmedByUserId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      for (const field of ['completedAt', 'takenBackAt', 'readAt'] as const) {
        assertThat(isDate(input[field]), operation, field, 'a valid Date');
      }
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.refund_take_backs
           (refund_id, payment_id, operation_id, provider_read_id, read_by_user_id,
            confirmed_by_user_id, completed_at, taken_back_at, read_at, read_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING refund_id`,
        [
          input.refundId,
          paymentId,
          input.operationId,
          input.providerReadId,
          input.readByUserId,
          input.confirmedByUserId,
          input.completedAt,
          input.takenBackAt,
          input.readAt,
          countedOrNull(input.readOrder),
        ],
      );
      const row = (
        await write<RefundRow>(
          tx,
          `UPDATE commerce.refunds SET status = 'REQUESTED', completed_at = NULL, updated_at = now()
           WHERE id = $1 AND payment_id = $2 RETURNING ${REFUND_COLUMNS}`,
          [input.refundId, paymentId],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async recordFoundRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'recordFoundRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      const { found } = input;
      assertThat(isUuid(input.refundId), operation, 'refundId', 'a lowercase uuid');
      assertThat(
        isUuid(input.confirmedByUserId),
        operation,
        'confirmedByUserId',
        'a lowercase uuid',
      );
      assertThat(isUuid(found.id), operation, 'found.id', 'a lowercase uuid');
      assertThat(isPositiveAmount(found.amount), operation, 'found.amount', 'a positive Money');
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = await insertOne<RefundRow>(
        tx,
        operation,
        `INSERT INTO commerce.refunds
           (id, payment_id, amount_minor, currency, provider_reference, requested_at, status,
            completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'COMPLETED', $6) RETURNING ${REFUND_COLUMNS}`,
        [
          input.refundId,
          paymentId,
          ...amountParams(found.amount),
          found.providerReference,
          input.recordedAt,
        ],
      );
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.found_refund_records
           (found_refund_id, payment_id, read_by_user_id, refund_id, confirmed_by_user_id,
            provider, provider_reference)
         SELECT $1, p.id, $3, $4, $5, p.provider, $6 FROM commerce.payments p WHERE p.id = $2
         RETURNING refund_id`,
        [
          found.id,
          paymentId,
          found.readByUserId,
          input.refundId,
          input.confirmedByUserId,
          found.providerReference,
        ],
      );
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async takeBackFoundRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'takeBackFoundRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      const { look } = input;
      for (const field of ['id', 'refundId', 'readByUserId', 'recordedByUserId'] as const) {
        assertThat(isUuid(look[field]), operation, `look.${field}`, 'a lowercase uuid');
      }
      assertThat(
        isUuid(input.confirmedByUserId),
        operation,
        'confirmedByUserId',
        'a lowercase uuid',
      );
      for (const field of ['completedAt', 'takenBackAt'] as const) {
        assertThat(isDate(input[field]), operation, field, 'a valid Date');
      }
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.found_refund_take_backs
           (refund_id, found_refund_look_id, payment_id, read_by_user_id, recorded_by_user_id,
            confirmed_by_user_id, shown, completed_at, taken_back_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'FAILED', $7, $8) RETURNING refund_id`,
        [
          look.refundId,
          look.id,
          paymentId,
          look.readByUserId,
          look.recordedByUserId,
          input.confirmedByUserId,
          input.completedAt,
          input.takenBackAt,
        ],
      );
      const row = (
        await write<RefundRow>(
          tx,
          `UPDATE commerce.refunds
              SET status = 'FAILED', completed_at = NULL, failed_at = $3, updated_at = now()
            WHERE id = $1 AND payment_id = $2 RETURNING ${REFUND_COLUMNS}`,
          [look.refundId, paymentId, input.takenBackAt],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async recordRefundOutside(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'recordRefundOutside';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      for (const field of ['id', 'refundId', 'proposedByUserId'] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      assertThat(isDate(input.proposedAt), operation, 'proposedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.refund_outside_records
           (id, refund_id, payment_id, amount_minor, currency, given_back_on, reference,
            proposed_by_user_id, proposed_at)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9) RETURNING id`,
        [
          input.id,
          input.refundId,
          paymentId,
          ...amountParams(input.amount),
          input.givenBackOn,
          input.reference,
          input.proposedByUserId,
          input.proposedAt,
        ],
      );
      return rootVersion;
    },

    async decideRefundOutside(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'decideRefundOutside';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      for (const field of [
        'recordId',
        'refundId',
        'proposedByUserId',
        'decidedByUserId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(isDate(input.decidedAt), operation, 'decidedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.refund_outside_decisions
           (record_id, refund_id, proposed_by_user_id, outcome, decided_by_user_id, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING record_id`,
        [
          input.recordId,
          input.refundId,
          input.proposedByUserId,
          input.outcome,
          input.decidedByUserId,
          input.decidedAt,
        ],
      );
      return rootVersion;
    },

    async failRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'failRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.refundId), operation, 'refundId', 'a lowercase uuid');
      assertThat(isDate(input.failedAt), operation, 'failedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = (
        await write<RefundRow>(
          tx,
          `UPDATE commerce.refunds SET status = 'FAILED', failed_at = $3, updated_at = now()
           WHERE id = $1 AND payment_id = $2 RETURNING ${REFUND_COLUMNS}`,
          [input.refundId, paymentId, input.failedAt],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async reopenRefund(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'reopenRefund';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.refundId), operation, 'refundId', 'a lowercase uuid');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = (
        await write<RefundRow>(
          tx,
          `UPDATE commerce.refunds SET status = 'REQUESTED', failed_at = NULL, updated_at = now()
           WHERE id = $1 AND payment_id = $2 RETURNING ${REFUND_COLUMNS}`,
          [input.refundId, paymentId],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_REFUND_NOT_FOUND);
      return Object.freeze({ refund: toRefund(row), rootVersion });
    },

    async listRefunds(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listRefunds');
      assertThat(isUuid(paymentId), 'listRefunds', 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<RefundRow>(
        `SELECT ${REFUND_COLUMNS} FROM commerce.refunds WHERE payment_id = $1
         ORDER BY ${eventOrderSql('requested_no', 'requested_at')}, id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toRefund));
    },

    async openDispute(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'openDispute';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
      assertThat(
        isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'a provider reference',
      );
      assertThat(isDate(input.openedAt), operation, 'openedAt', 'a valid Date');
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = await insertOne<DisputeRow>(
        tx,
        operation,
        // the provider key is the payment's (held equal by disputes_payment_provider_fkey)
        `INSERT INTO commerce.disputes
           (id, payment_id, amount_minor, currency, provider, provider_reference, opened_at)
         SELECT $1, $2, $3, $4, p.provider, $5, $6 FROM commerce.payments p WHERE p.id = $2
         RETURNING ${DISPUTE_COLUMNS}`,
        [id, paymentId, ...amountParams(input.amount), input.providerReference, input.openedAt],
      );
      return Object.freeze({ dispute: toDispute(row), rootVersion });
    },

    async resolveDispute(tx: Transaction, paymentId, expectedVersion, input) {
      const operation = 'resolveDispute';
      assertTransaction(tx, operation);
      assertChildArguments(operation, paymentId, expectedVersion, input);
      assertThat(isUuid(input.disputeId), operation, 'disputeId', 'a lowercase uuid');
      assertThat(isDate(input.resolvedAt), operation, 'resolvedAt', 'a valid Date');
      const outcome = input.outcome ?? null;
      assertThat(
        outcome === null || isDisputeOutcome(outcome),
        operation,
        'outcome',
        'WON, LOST or OTHER',
      );
      const rootVersion = await bumpPayment(tx, paymentId, expectedVersion);
      const row = (
        await write<DisputeRow>(
          tx,
          `UPDATE commerce.disputes
              SET status = 'RESOLVED', resolved_at = $3, outcome = $4, updated_at = now()
            WHERE id = $1 AND payment_id = $2 RETURNING ${DISPUTE_COLUMNS}`,
          [input.disputeId, paymentId, input.resolvedAt, outcome],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(COMMERCE_DISPUTE_NOT_FOUND);
      return Object.freeze({ dispute: toDispute(row), rootVersion });
    },

    async listDisputes(tx: Transaction, paymentId) {
      assertTransaction(tx, 'listDisputes');
      assertThat(isUuid(paymentId), 'listDisputes', 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<DisputeRow>(
        `SELECT ${DISPUTE_COLUMNS} FROM commerce.disputes WHERE payment_id = $1
         ORDER BY opened_at, id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toDispute));
    },

    async lockPayment(tx: Transaction, id) {
      assertTransaction(tx, 'lockPayment');
      assertThat(isUuid(id), 'lockPayment', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<PaymentRow>(
          `SELECT ${PAYMENT_COLUMNS} FROM commerce.payments WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toPayment(row);
    },

    async lockPaymentOfCapture(tx: Transaction, provider, providerReference) {
      const operation = 'lockPaymentOfCapture';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(providerReference),
        operation,
        'providerReference',
        'an opaque provider reference',
      );
      const { rows } = await tx.query<{ payment_id: string }>(
        `SELECT c.payment_id FROM commerce.payment_captures c
           JOIN commerce.payments p ON p.id = c.payment_id
          WHERE p.provider = $1 AND c.provider_reference = $2
          ORDER BY c.captured_at, c.id LIMIT 1
            FOR UPDATE OF p`,
        [provider, providerReference],
      );
      return rows[0]?.payment_id;
    },

    async lockPaymentOfDispute(tx: Transaction, provider, providerReference) {
      const operation = 'lockPaymentOfDispute';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(providerReference),
        operation,
        'providerReference',
        'an opaque provider reference',
      );
      const { rows } = await tx.query<{ payment_id: string }>(
        `SELECT d.payment_id FROM commerce.disputes d
           JOIN commerce.payments p ON p.id = d.payment_id
          WHERE d.provider = $1 AND d.provider_reference = $2
            FOR UPDATE OF p`,
        [provider, providerReference],
      );
      return rows[0]?.payment_id;
    },
  });
}

export const paymentRepository: PaymentRepository = createPaymentRepository();
