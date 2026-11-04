import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  assertThat,
  isPositiveInt,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, requireNumber, write } from './sql.js';

/**
 * The two records of migration `0022` (FIX-DIAG-002 decisions D-9 and D-10): the property-context
 * version a case was opened against, and the append-only submit-time safety checks. Domain-private:
 * `contracts/application.ts` exports neither the interface nor an implementation. The repository
 * opens no transaction, writes no audit row and logs nothing.
 */

export interface SafetyCheck {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly operationId: string;
  /** `null` exactly when no policy was active (the outcome is then `review`). */
  readonly policyName: string | null;
  readonly policyVersion: number | null;
  readonly decisionId: string | null;
  readonly outcome: 'allow' | 'deny' | 'review';
  /** True only for `allow` (the table holds the equality). */
  readonly allowsResult: boolean;
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: Date;
}

export interface NewSafetyCheck {
  readonly diagnosticCaseId: string;
  readonly operationId: string;
  readonly policyName: string | null;
  readonly policyVersion: number | null;
  readonly decisionId: string | null;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export interface ApplicationRepository {
  recordOpening(tx: Transaction, caseId: string, propertyContextVersion: number): Promise<void>;
  /** The property-context version the case was opened against, or `undefined` (a case opened before `0022`). */
  findOpeningVersion(tx: Transaction, caseId: string): Promise<number | undefined>;
  /** Appends the check; a repeat of `(case, operation)` returns the stored one (a retried command). */
  recordSafetyCheck(tx: Transaction, input: NewSafetyCheck): Promise<SafetyCheck>;
  /** The newest check of the case, or `undefined` when none was taken. */
  findLatestSafetyCheck(tx: Transaction, caseId: string): Promise<SafetyCheck | undefined>;
  /** The property a case is about, for the route's resource; `undefined` for an unknown case. */
  findCasePropertyId(tx: Transaction, caseId: string): Promise<string | undefined>;
}

interface CheckRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly operation_id: string;
  readonly policy_name: string | null;
  readonly policy_version: number | null;
  readonly decision_id: string | null;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly allows_result: boolean;
  readonly reason_codes: string[];
  readonly evaluated_at: Date;
}

const CHECK_COLUMNS =
  'id, diagnostic_case_id, operation_id, policy_name, policy_version, decision_id, outcome, allows_result, reason_codes, evaluated_at';

const toCheck = (row: CheckRow): SafetyCheck =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    operationId: row.operation_id,
    policyName: row.policy_name,
    policyVersion: row.policy_version === null ? null : requireNumber(row.policy_version),
    decisionId: row.decision_id,
    outcome: row.outcome,
    allowsResult: row.allows_result,
    reasonCodes: Object.freeze([...row.reason_codes]),
    evaluatedAt: row.evaluated_at,
  });

export const INSERT_OPENING_SQL =
  'INSERT INTO diagnosis.case_openings (diagnostic_case_id, property_context_version) VALUES ($1, $2) ON CONFLICT (diagnostic_case_id) DO NOTHING';
export const SELECT_OPENING_SQL =
  'SELECT property_context_version FROM diagnosis.case_openings WHERE diagnostic_case_id = $1';
export const INSERT_CHECK_SQL = `INSERT INTO diagnosis.safety_checks
  (diagnostic_case_id, operation_id, policy_name, policy_version, decision_id, outcome, allows_result, reason_codes)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  ON CONFLICT (diagnostic_case_id, operation_id) DO NOTHING RETURNING ${CHECK_COLUMNS}`;
export const SELECT_CHECK_BY_OPERATION_SQL = `SELECT ${CHECK_COLUMNS} FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 AND operation_id = $2`;
export const SELECT_LATEST_CHECK_SQL = `SELECT ${CHECK_COLUMNS} FROM diagnosis.safety_checks WHERE diagnostic_case_id = $1 ORDER BY evaluated_at DESC, id DESC LIMIT 1`;
export const SELECT_CASE_PROPERTY_SQL =
  'SELECT property_id FROM diagnosis.diagnostic_cases WHERE id = $1';

export const applicationRepository: ApplicationRepository = Object.freeze({
  async recordOpening(tx: Transaction, caseId: string, propertyContextVersion: number) {
    assertTransaction(tx, 'recordOpening');
    assertThat(isUuid(caseId), 'recordOpening', 'caseId', 'a lowercase uuid');
    assertThat(
      isPositiveInt(propertyContextVersion),
      'recordOpening',
      'propertyContextVersion',
      'a positive integer',
    );
    await write(tx, INSERT_OPENING_SQL, [caseId, propertyContextVersion]);
  },

  async findOpeningVersion(tx: Transaction, caseId: string) {
    assertTransaction(tx, 'findOpeningVersion');
    assertThat(isUuid(caseId), 'findOpeningVersion', 'caseId', 'a lowercase uuid');
    const result = await tx.query<{ property_context_version: number } & QueryRow>(
      SELECT_OPENING_SQL,
      [caseId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : requireNumber(row.property_context_version);
  },

  async recordSafetyCheck(tx: Transaction, input: NewSafetyCheck) {
    const operation = 'recordSafetyCheck';
    assertTransaction(tx, operation);
    assertThat(isRecord(input), operation, 'input', 'an object');
    assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
    assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
    assertThat(
      ['allow', 'deny', 'review'].includes(input.outcome),
      operation,
      'outcome',
      'allow, deny or review',
    );
    assertThat(
      input.reasonCodes.length >= 1 && input.reasonCodes.length <= 16,
      operation,
      'reasonCodes',
      'one to sixteen codes',
    );
    const inserted = await write<CheckRow>(tx, INSERT_CHECK_SQL, [
      input.diagnosticCaseId,
      input.operationId,
      input.policyName,
      input.policyVersion,
      input.decisionId,
      input.outcome,
      input.outcome === 'allow',
      [...input.reasonCodes],
    ]);
    const row =
      inserted.rows[0] ??
      (
        await tx.query<CheckRow>(SELECT_CHECK_BY_OPERATION_SQL, [
          input.diagnosticCaseId,
          input.operationId,
        ])
      ).rows[0];
    if (row === undefined) throw new Error(`${operation}: the safety check cannot be read`);
    return toCheck(row);
  },

  async findLatestSafetyCheck(tx: Transaction, caseId: string) {
    assertTransaction(tx, 'findLatestSafetyCheck');
    assertThat(isUuid(caseId), 'findLatestSafetyCheck', 'caseId', 'a lowercase uuid');
    const result = await tx.query<CheckRow>(SELECT_LATEST_CHECK_SQL, [caseId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toCheck(row);
  },

  async findCasePropertyId(tx: Transaction, caseId: string) {
    assertTransaction(tx, 'findCasePropertyId');
    assertThat(isUuid(caseId), 'findCasePropertyId', 'caseId', 'a lowercase uuid');
    const result = await tx.query<{ property_id: string } & QueryRow>(SELECT_CASE_PROPERTY_SQL, [
      caseId,
    ]);
    return result.rows[0]?.property_id;
  },
});
