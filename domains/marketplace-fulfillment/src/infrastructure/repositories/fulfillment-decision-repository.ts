import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  FulfillmentDecision,
  FulfillmentDecisionRepository,
  NewFulfillmentDecision,
} from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The FulfillmentDecision repository (FIX-FUL-001 decision D-6): the policy decision record of
 * specification section 14, append only in the database. Codes are opaque: no list is defined, and
 * a decision made with no active policy (OD-W4-02) names no policy.
 */

const COLUMNS = `id, service_request_id, technician_id, policy_name, policy_version, decision_code,
  reason_codes, evaluated_at, created_at`;

interface DecisionRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly technician_id: string | null;
  readonly policy_name: string | null;
  readonly policy_version: number | null;
  readonly decision_code: string;
  readonly reason_codes: string[];
  readonly evaluated_at: Date;
  readonly created_at: Date;
}

const toDecision = (row: DecisionRow): FulfillmentDecision =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    technicianId: row.technician_id,
    policyName: row.policy_name,
    policyVersion: row.policy_version,
    decisionCode: row.decision_code,
    reasonCodes: Object.freeze([...row.reason_codes]),
    evaluatedAt: row.evaluated_at,
    createdAt: row.created_at,
  });

export function createFulfillmentDecisionRepository(): FulfillmentDecisionRepository {
  return Object.freeze<FulfillmentDecisionRepository>({
    async appendDecision(tx: Transaction, input: NewFulfillmentDecision) {
      const operation = 'appendDecision';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      const technicianId = input.technicianId ?? null;
      assertThat(
        technicianId === null || isUuid(technicianId),
        operation,
        'technicianId',
        'a uuid or null',
      );
      const policyName = input.policyName ?? null;
      const policyVersion = input.policyVersion ?? null;
      assertThat(
        policyName === null ||
          (typeof policyName === 'string' && policyName.length <= 128 && policyName !== ''),
        operation,
        'policyName',
        'text of 1 to 128 characters or null',
      );
      assertThat(
        policyVersion === null || (Number.isSafeInteger(policyVersion) && policyVersion >= 1),
        operation,
        'policyVersion',
        'a positive integer or null',
      );
      assertThat(
        (policyName === null) === (policyVersion === null),
        operation,
        'policyName and policyVersion',
        'both present or both null',
      );
      assertThat(isCode(input.decisionCode), operation, 'decisionCode', 'an upper-case code');
      assertThat(
        Array.isArray(input.reasonCodes) && input.reasonCodes.every(isCode),
        operation,
        'reasonCodes',
        'an array of upper-case codes',
      );
      assertThat(isDate(input.evaluatedAt), operation, 'evaluatedAt', 'a valid Date');
      const { rows } = await write<DecisionRow>(
        tx,
        `INSERT INTO fulfillment.fulfillment_decisions
           (service_request_id, technician_id, policy_name, policy_version, decision_code,
            reason_codes, evaluated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [
          input.serviceRequestId,
          technicianId,
          policyName,
          policyVersion,
          input.decisionCode,
          [...input.reasonCodes],
          input.evaluatedAt,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toDecision(row);
    },

    async listDecisions(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'listDecisions');
      assertThat(isUuid(serviceRequestId), 'listDecisions', 'serviceRequestId', 'a lowercase uuid');
      const { rows } = await tx.query<DecisionRow>(
        `SELECT ${COLUMNS} FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1
         ORDER BY evaluated_at, created_at, id`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toDecision));
    },
  });
}

export const fulfillmentDecisionRepository: FulfillmentDecisionRepository =
  createFulfillmentDecisionRepository();
