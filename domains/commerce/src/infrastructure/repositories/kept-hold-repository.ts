import type { QueryRow, Transaction } from '@fixora/platform-database';
import { countedOrNull, eventOrderSql } from '@fixora/platform-payments';

import {
  CHARGED_FOR,
  type ChargedFor,
  type FalseChargeRead,
  type KeptHoldDecision,
  type KeptHoldOutcome,
  type KeptHoldRepository,
  type KeptHoldStatus,
  type NewKeptHoldDecision,
  type RecordedChargeJob,
  WORK_RECORD_KINDS,
  type WorkRecordKind,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isPositiveAmount,
  isRecord,
  isUuid,
  isProvider,
} from '../../domain/value-objects/checks.js';
import {
  PAYMENT_STATES_CHARGED,
  type PaymentState,
} from '../../domain/value-objects/vocabulary.js';
import { amountOf, assertTransaction, write } from './sql.js';

/**
 * What staff decided about a kept hold, and their check of a false report of a charge (FIX-COM-005 box 4;
 * migration `0169`). The table holds the rules that must stand with two staff at once: one open decision
 * for a payment, never above the limit, and a second person for a charge.
 */

const COLUMNS = `d.id, d.payment_id, c.currency, d.outcome, d.status, c.payment_authorization_id,
  c.scope_version_id, c.hold_minor::text AS hold_minor, c.chargeable_minor::text AS chargeable_minor,
  c.amount_minor::text AS amount_minor, c.evidence_kind, c.evidence_id, c.charged_for,
  c.proposed_audit_id, d.proposed_by_user_id, d.proposed_at, d.decided_by_user_id, d.decided_at,
  d.ended_at`;
const FROM = `commerce.kept_hold_decisions d
  LEFT JOIN commerce.kept_hold_charges c ON c.id = d.kept_hold_charge_id`;

interface DecisionRow extends QueryRow {
  readonly id: string;
  readonly payment_id: string;
  readonly currency: string | null;
  readonly outcome: KeptHoldOutcome;
  readonly status: KeptHoldStatus;
  readonly payment_authorization_id: string | null;
  readonly scope_version_id: string | null;
  readonly hold_minor: string | null;
  readonly chargeable_minor: string | null;
  readonly amount_minor: string | null;
  readonly evidence_kind: WorkRecordKind | null;
  readonly evidence_id: string | null;
  readonly charged_for: ChargedFor | null;
  readonly proposed_audit_id: string | null;
  readonly proposed_by_user_id: string;
  readonly proposed_at: Date;
  readonly decided_by_user_id: string | null;
  readonly decided_at: Date | null;
  readonly ended_at: Date | null;
}

function chargeOf(row: DecisionRow): KeptHoldDecision['charge'] {
  if (
    row.currency === null ||
    row.payment_authorization_id === null ||
    row.scope_version_id === null ||
    row.hold_minor === null ||
    row.chargeable_minor === null ||
    row.amount_minor === null ||
    row.evidence_kind === null ||
    row.evidence_id === null ||
    row.charged_for === null ||
    row.proposed_audit_id === null
  ) {
    return null;
  }
  return Object.freeze({
    paymentAuthorizationId: row.payment_authorization_id,
    scopeVersionId: row.scope_version_id,
    held: amountOf(row.hold_minor, row.currency),
    limit: amountOf(row.chargeable_minor, row.currency),
    amount: amountOf(row.amount_minor, row.currency),
    evidence: Object.freeze({ kind: row.evidence_kind, id: row.evidence_id }),
    chargedFor: row.charged_for,
    proposedAuditId: row.proposed_audit_id,
  });
}

const toDecision = (row: DecisionRow): KeptHoldDecision =>
  Object.freeze({
    id: row.id,
    paymentId: row.payment_id,
    outcome: row.outcome,
    status: row.status,
    charge: chargeOf(row),
    proposedByUserId: row.proposed_by_user_id,
    proposedAt: row.proposed_at,
    decidedByUserId: row.decided_by_user_id,
    decidedAt: row.decided_at,
    endedAt: row.ended_at,
  });

function assertNewDecision(input: NewKeptHoldDecision, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
  assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
  assertThat(isUuid(input.proposedByUserId), operation, 'proposedByUserId', 'a lowercase uuid');
  assertThat(isDate(input.proposedAt), operation, 'proposedAt', 'a valid Date');
  const charge = input.charge;
  if (charge === null) return;
  assertThat(isUuid(charge.paymentAuthorizationId), operation, 'paymentAuthorizationId', 'a uuid');
  assertThat(isUuid(charge.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
  assertThat(isUuid(charge.proposedAuditId), operation, 'proposedAuditId', 'a lowercase uuid');
  for (const field of ['held', 'limit', 'amount'] as const) {
    assertThat(isPositiveAmount(charge[field]), operation, field, 'a positive Money');
    assertThat(
      charge[field].currency === input.currency,
      operation,
      field,
      "in the payment's currency",
    );
  }
  assertThat(
    WORK_RECORD_KINDS.includes(charge.evidence.kind) && isUuid(charge.evidence.id),
    operation,
    'evidence',
    'a record of the job',
  );
  assertThat(CHARGED_FOR.includes(charge.chargedFor), operation, 'chargedFor', 'a known word');
}

export const keptHoldRepository: KeptHoldRepository = Object.freeze<KeptHoldRepository>({
  async recordDecision(tx: Transaction, input) {
    const operation = 'recordDecision';
    assertTransaction(tx, operation);
    assertNewDecision(input, operation);
    const { charge } = input;
    if (charge !== null) {
      await write(
        tx,
        `INSERT INTO commerce.kept_hold_charges
           (id, payment_id, currency, payment_authorization_id, scope_version_id, hold_minor,
            chargeable_minor, amount_minor, evidence_kind, evidence_id, charged_for,
            proposed_audit_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          input.id,
          input.paymentId,
          input.currency,
          charge.paymentAuthorizationId,
          charge.scopeVersionId,
          charge.held.amountMinor,
          charge.limit.amountMinor,
          charge.amount.amountMinor,
          charge.evidence.kind,
          charge.evidence.id,
          charge.chargedFor,
          charge.proposedAuditId,
        ],
      );
    }
    await write(
      tx,
      `INSERT INTO commerce.kept_hold_decisions
         (id, payment_id, outcome, status, kept_hold_charge_id, proposed_by_user_id, proposed_at,
          decided_by_user_id, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        input.id,
        input.paymentId,
        charge === null ? 'RELEASE' : 'CHARGE',
        input.decided ? 'DECIDED' : 'PROPOSED',
        charge === null ? null : input.id,
        input.proposedByUserId,
        input.proposedAt,
        input.decided ? input.proposedByUserId : null,
        input.decided ? input.proposedAt : null,
      ],
    );
    const { rows } = await tx.query<DecisionRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE d.id = $1`, [
      input.id,
    ]);
    if (rows[0] === undefined) throw new Error('recordDecision: the decision vanished');
    return toDecision(rows[0]);
  },

  async loadDecision(tx: Transaction, id) {
    assertTransaction(tx, 'loadDecision');
    assertThat(isUuid(id), 'loadDecision', 'id', 'a lowercase uuid');
    const { rows } = await tx.query<DecisionRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE d.id = $1`, [
      id,
    ]);
    return rows[0] === undefined ? undefined : toDecision(rows[0]);
  },

  async listDecisions(tx: Transaction, paymentId) {
    assertTransaction(tx, 'listDecisions');
    assertThat(isUuid(paymentId), 'listDecisions', 'paymentId', 'a lowercase uuid');
    const { rows } = await tx.query<DecisionRow>(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE d.payment_id = $1
        ORDER BY d.proposed_at, d.created_at, d.id`,
      [paymentId],
    );
    return Object.freeze(rows.map(toDecision));
  },

  async confirmDecision(tx: Transaction, id, input) {
    const operation = 'confirmDecision';
    assertTransaction(tx, operation);
    assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
    assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
    assertThat(isDate(input.at), operation, 'at', 'a valid Date');
    const { rowCount } = await write(
      tx,
      `UPDATE commerce.kept_hold_decisions
          SET status = 'DECIDED', decided_by_user_id = $2, decided_at = $3, one_person_allowed = $4,
              updated_at = now()
        WHERE id = $1 AND status = 'PROPOSED'`,
      [id, input.userId, input.at, input.onePersonAllowed],
    );
    return rowCount === 1;
  },

  async endDecision(tx: Transaction, id, status, at) {
    const operation = 'endDecision';
    assertTransaction(tx, operation);
    assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
    assertThat(isDate(at), operation, 'at', 'a valid Date');
    const from = {
      WITHDRAWN: ['PROPOSED'],
      OVERTAKEN: ['PROPOSED', 'DECIDED'],
      NOT_CHARGED: ['DECIDED'],
    }[status];
    const { rowCount } = await write(
      tx,
      `UPDATE commerce.kept_hold_decisions SET status = $2, ended_at = $3, updated_at = now()
        WHERE id = $1 AND status = ANY($4::text[])`,
      [id, status, at, from],
    );
    return rowCount === 1;
  },

  async listDecisionsOfPayee(tx: Transaction, payeeOrganizationId, limit) {
    const operation = 'listDecisionsOfPayee';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
    assertThat(
      Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000,
      operation,
      'limit',
      'an integer from 1 to 1000',
    );
    const { rows } = await tx.query<
      DecisionRow & {
        readonly work_order_id: string;
        readonly payment_state: PaymentState;
        readonly charged: boolean;
        readonly with_person: boolean;
      }
    >(
      `SELECT ${COLUMNS}, p.work_order_id, p.state AS payment_state,
              EXISTS (SELECT 1 FROM commerce.payment_captures t WHERE t.payment_id = p.id) AS charged,
              EXISTS (SELECT 1 FROM commerce.provider_call_intents i
                       WHERE i.kept_hold_decision_id = d.id
                         AND i.resolution = 'RECONCILIATION') AS with_person
         FROM ${FROM} JOIN commerce.payments p ON p.id = d.payment_id
        WHERE p.payee_organization_id = $1
          -- or it was said to have taken nothing, and its charge was found and recorded later
          AND (d.status = 'DECIDED' OR EXISTS (
            SELECT 1 FROM commerce.platform_fees f
             WHERE f.payment_id = p.id AND f.kept_hold_charge_id = d.id))
          -- the work goes on or was completed after all, and the charge was recorded for it: its pay waits
          AND NOT EXISTS (
            SELECT 1 FROM commerce.false_charge_reviews r
             WHERE r.payment_id = p.id AND r.result = 'CHARGED' AND r.confirmed_at IS NOT NULL
               AND r.job <> 'ENDED')
          -- the work was completed after all and charged on another payment: not an unfinished job
          AND NOT EXISTS (
            SELECT 1 FROM commerce.payments o
             WHERE o.work_order_id = p.work_order_id AND o.id <> p.id
               AND o.state IN ('CAPTURE_PENDING', 'CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'))
        ORDER BY d.decided_at DESC, d.id DESC LIMIT $2`,
      [payeeOrganizationId, limit],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          decision: toDecision(row),
          workOrderId: row.work_order_id,
          paymentState: row.payment_state,
          charged: row.charged,
          withPerson: row.with_person,
        }),
      ),
    );
  },

  async recordFalseChargeRead(tx: Transaction, input) {
    const operation = 'recordFalseChargeRead';
    assertTransaction(tx, operation);
    for (const field of ['providerReadId', 'paymentId', 'operationId', 'readByUserId'] as const) {
      assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
    }
    assertThat(isDate(input.readAt), operation, 'readAt', 'a valid Date');
    await write(
      tx,
      `INSERT INTO commerce.false_charge_reviews
         (provider_read_id, payment_id, operation_id, read_at, read_by_user_id, result, read_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.providerReadId,
        input.paymentId,
        input.operationId,
        input.readAt,
        input.readByUserId,
        input.result,
        countedOrNull(input.readOrder),
      ],
    );
  },

  async loadFalseChargeRead(tx: Transaction, providerReadId) {
    const operation = 'loadFalseChargeRead';
    assertTransaction(tx, operation);
    assertThat(isUuid(providerReadId), operation, 'providerReadId', 'a lowercase uuid');
    const row = (
      await tx.query<
        {
          readonly payment_id: string;
          readonly read_at: Date;
          readonly read_by_user_id: string;
          readonly result: FalseChargeRead['result'];
          readonly confirmed: boolean;
        } & QueryRow
      >(
        `SELECT payment_id, read_at, read_by_user_id, result, confirmed_at IS NOT NULL AS confirmed
           FROM commerce.false_charge_reviews WHERE provider_read_id = $1`,
        [providerReadId],
      )
    ).rows[0];
    if (row === undefined) return undefined;
    return Object.freeze<FalseChargeRead>({
      providerReadId,
      paymentId: row.payment_id,
      readAt: row.read_at,
      readByUserId: row.read_by_user_id,
      result: row.result,
      confirmed: row.confirmed,
    });
  },

  async confirmFalseChargeRead(tx: Transaction, providerReadId, input) {
    const operation = 'confirmFalseChargeRead';
    assertTransaction(tx, operation);
    assertThat(isUuid(providerReadId), operation, 'providerReadId', 'a lowercase uuid');
    assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
    assertThat(isDate(input.at), operation, 'at', 'a valid Date');
    const { rowCount } = await write(
      tx,
      `UPDATE commerce.false_charge_reviews
          SET confirmed_by_user_id = $2, confirmed_at = $3, job = $4
        WHERE provider_read_id = $1 AND confirmed_at IS NULL`,
      [providerReadId, input.userId, input.at, input.job ?? 'ENDED'],
    );
    return rowCount === 1;
  },

  async listFalseChargeReads(tx: Transaction, paymentId) {
    const operation = 'listFalseChargeReads';
    assertTransaction(tx, operation);
    assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
    const { rows } = await tx.query<
      {
        readonly provider_read_id: string;
        readonly operation_id: string;
        readonly read_at: Date;
        readonly read_order: number;
      } & QueryRow
    >(
      `SELECT provider_read_id, operation_id, read_at,
              ${eventOrderSql('read_no', 'read_at')} AS read_order
         FROM commerce.false_charge_reviews
        WHERE payment_id = $1 AND result = 'FALSE' AND confirmed_at IS NOT NULL
        ORDER BY read_order, provider_read_id`,
      [paymentId],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          providerReadId: row.provider_read_id,
          operationId: row.operation_id,
          readAt: row.read_at,
          readOrder: row.read_order,
        }),
      ),
    );
  },

  async recordedChargeJob(tx: Transaction, paymentId) {
    const operation = 'recordedChargeJob';
    assertTransaction(tx, operation);
    assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
    const { rows } = await tx.query<{ readonly job: RecordedChargeJob } & QueryRow>(
      `SELECT job FROM commerce.false_charge_reviews
        WHERE payment_id = $1 AND result = 'CHARGED' AND confirmed_at IS NOT NULL
          -- with a fee it is the charge that Fixora asked for, which only a second person could confirm
          AND NOT EXISTS (SELECT 1 FROM commerce.platform_fees f WHERE f.payment_id = $1)`,
      [paymentId],
    );
    return rows[0]?.job ?? null;
  },

  async recordedChargeRequest(tx: Transaction, paymentId) {
    const operation = 'recordedChargeRequest';
    assertTransaction(tx, operation);
    assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
    const { rows } = await tx.query<{ readonly operation_id: string } & QueryRow>(
      `SELECT operation_id FROM commerce.false_charge_reviews
        WHERE payment_id = $1 AND result = 'CHARGED' AND confirmed_at IS NOT NULL
        ORDER BY confirmed_at DESC LIMIT 1`,
      [paymentId],
    );
    return rows[0]?.operation_id ?? null;
  },

  async chargedDecision(tx: Transaction, paymentId) {
    const operation = 'chargedDecision';
    assertTransaction(tx, operation);
    assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
    // a charge goes by the id of its decision
    const { rows } = await tx.query<{ readonly kept_hold_charge_id: string } & QueryRow>(
      `SELECT kept_hold_charge_id FROM commerce.platform_fees
        WHERE payment_id = $1 AND kept_hold_charge_id IS NOT NULL`,
      [paymentId],
    );
    return rows[0]?.kept_hold_charge_id ?? null;
  },

  async listRecordedCharges(tx: Transaction, input) {
    const operation = 'listRecordedCharges';
    assertTransaction(tx, operation);
    const { provider, limit, afterPaymentId = null } = input;
    assertThat(isProvider(provider), operation, 'provider', 'a provider key');
    assertThat(
      afterPaymentId === null || isUuid(afterPaymentId),
      operation,
      'afterPaymentId',
      'a lowercase uuid',
    );
    assertThat(
      Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000,
      operation,
      'limit',
      'an integer from 1 to 1000',
    );
    const { rows } = await tx.query<
      { readonly payment_id: string; readonly work_order_id: string } & QueryRow
    >(
      `SELECT DISTINCT p.id AS payment_id, p.work_order_id
         FROM commerce.false_charge_reviews r JOIN commerce.payments p ON p.id = r.payment_id
        WHERE p.provider = $1 AND r.result = 'CHARGED' AND r.confirmed_at IS NOT NULL
          AND r.job <> 'OTHER_PAYMENT' AND ($2::uuid IS NULL OR p.id > $2::uuid)
          AND NOT EXISTS (SELECT 1 FROM commerce.platform_fees f WHERE f.payment_id = p.id)
        ORDER BY p.id LIMIT $3`,
      [provider, afterPaymentId, limit],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({ paymentId: row.payment_id, workOrderId: row.work_order_id }),
      ),
    );
  },

  async correctChargeJob(tx: Transaction, paymentId, job) {
    const operation = 'correctChargeJob';
    assertTransaction(tx, operation);
    assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
    const { rowCount } = await write(
      tx,
      `UPDATE commerce.false_charge_reviews SET job = $2
        WHERE payment_id = $1 AND result = 'CHARGED' AND confirmed_at IS NOT NULL
          AND job <> 'OTHER_PAYMENT' AND job <> $2`,
      [paymentId, job],
    );
    return rowCount > 0;
  },

  async listReportedChargesOfPayee(tx: Transaction, payeeOrganizationId, limit) {
    const operation = 'listReportedChargesOfPayee';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
    assertThat(
      Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000,
      operation,
      'limit',
      'an integer from 1 to 1000',
    );
    const { rows } = await tx.query<
      {
        readonly work_order_id: string;
        readonly captured_at: Date;
      } & QueryRow
    >(
      `SELECT p.work_order_id, c.captured_at
         FROM commerce.false_charge_reviews r
         JOIN commerce.payments p ON p.id = r.payment_id
         JOIN commerce.payment_captures c ON c.payment_id = p.id
        WHERE p.payee_organization_id = $1 AND r.result = 'CHARGED' AND r.confirmed_at IS NOT NULL
          AND r.job = 'ENDED'
          AND NOT EXISTS (SELECT 1 FROM commerce.platform_fees f WHERE f.payment_id = p.id)
          -- staff had decided to free the hold: the list of decisions tells of that job, with the charge
          AND NOT EXISTS (
            SELECT 1 FROM commerce.kept_hold_decisions d
             WHERE d.payment_id = p.id AND d.status = 'DECIDED')
        ORDER BY c.captured_at DESC, c.id DESC LIMIT $2`,
      [payeeOrganizationId, limit],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          workOrderId: row.work_order_id,
          capturedAt: row.captured_at,
        }),
      ),
    );
  },

  async listWaitingPayOfPayee(tx: Transaction, payeeOrganizationId, limit, after) {
    const operation = 'listWaitingPayOfPayee';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
    assertThat(
      Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000,
      operation,
      'limit',
      'an integer from 1 to 1000',
    );
    const { rows } = await tx.query<
      {
        readonly payment_id: string;
        readonly beside_live: boolean;
        readonly work_order_id: string;
        readonly since: Date;
        readonly reads_given_back: boolean;
      } & QueryRow
    >(
      `SELECT * FROM (
       SELECT p.id AS payment_id, p.beside_live, p.work_order_id,
              date_trunc('milliseconds', max(r.confirmed_at)) AS since,
              p.beside_live AND NOT (p.state <> 'REFUNDED') AS reads_given_back
         FROM commerce.false_charge_reviews r
         JOIN commerce.payments p ON p.id = r.payment_id
        WHERE p.payee_organization_id = $1 AND r.result = 'CHARGED' AND r.confirmed_at IS NOT NULL
          -- a charge beside another payment stops that one, but not when that one was charged before: the
          -- company's pay for it goes its ordinary way
          AND (r.job = 'APPROVED_PRICE' OR (r.job = 'OTHER_PAYMENT'
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payments o
               WHERE o.work_order_id = p.work_order_id AND NOT o.beside_live
                 AND o.state = ANY($3::text[]))))
          AND NOT EXISTS (SELECT 1 FROM commerce.platform_fees f WHERE f.payment_id = p.id)
        GROUP BY p.id) w
        WHERE $4::uuid IS NULL
           OR (w.reads_given_back, $5::timestamptz, w.payment_id) > ($6::boolean, w.since, $4::uuid)
        -- one that reads as given back waits only when a refund of it failed since (G-COM-005-37), which the reader
        -- finds out: so it comes last, and never takes the place of one that waits for certain
        ORDER BY w.reads_given_back, w.since DESC, w.payment_id LIMIT $2`,
      [
        payeeOrganizationId,
        limit,
        [...PAYMENT_STATES_CHARGED],
        after?.paymentId ?? null,
        after?.since ?? null,
        after?.readsGivenBack ?? null,
      ],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          paymentId: row.payment_id,
          besideLive: row.beside_live,
          readsGivenBack: row.reads_given_back,
          workOrderId: row.work_order_id,
          since: row.since,
        }),
      ),
    );
  },
});
