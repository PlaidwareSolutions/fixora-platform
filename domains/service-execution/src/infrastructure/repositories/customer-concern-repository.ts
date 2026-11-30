import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  CUSTOMER_CONCERN_STATES,
  type CustomerConcern,
  type CustomerConcernRepository,
  type CustomerConcernState,
  type OpenCustomerConcern,
} from '../../domain/aggregates/customer-concerns.js';
import {
  assertThat,
  isDate,
  isPositiveInteger,
  isRecord,
  isText,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { isWorkOrderState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, bumpWorkOrder, insertOne } from './sql.js';

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; plan section 10): the homeowner's statements of a problem.
 * The append is the child-write pattern (FIX-SVC-001 D-7): the work-order version is compared and
 * bumped, then the row is inserted, in the caller's transaction. The list is one statement, oldest
 * first, keyset on `(reported_at, id)`, over the work orders still open for a person (`service`
 * only). The statement text is bound, never logged.
 */

const COLUMNS = `id, work_order_id, reported_by_user_id, statement, work_order_version,
  work_order_state, reported_at`;

const INSERT_SQL = `INSERT INTO service.customer_concerns
  (work_order_id, reported_by_user_id, statement, work_order_version, work_order_state, reported_at)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`;

const LIST_OPEN_SQL = `SELECT c.id, c.work_order_id, c.reported_by_user_id, c.statement,
  c.work_order_version, c.work_order_state, c.reported_at,
  w.service_request_id, w.state AS current_state
  FROM service.customer_concerns c
  JOIN service.work_orders w ON w.id = c.work_order_id
  WHERE w.state IN ('COMPLETED', 'CUSTOMER_REVIEW')
    AND ($2::uuid IS NULL OR (c.reported_at, c.id) >
      (SELECT k.reported_at, k.id FROM service.customer_concerns k WHERE k.id = $2::uuid))
  ORDER BY c.reported_at, c.id LIMIT $1`;

interface ConcernRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly reported_by_user_id: string;
  readonly statement: string;
  readonly work_order_version: number;
  readonly work_order_state: string;
  readonly reported_at: Date;
}

interface ListedRow extends ConcernRow {
  readonly service_request_id: string;
  readonly current_state: string;
}

const isConcernState = (value: unknown): value is CustomerConcernState =>
  (CUSTOMER_CONCERN_STATES as readonly unknown[]).includes(value);

function toConcern(row: ConcernRow, operation: string): CustomerConcern {
  if (!isConcernState(row.work_order_state)) {
    throw new Error(`${operation}: an unknown concern state`);
  }
  return Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    reportedByUserId: row.reported_by_user_id,
    statement: row.statement,
    workOrderVersion: row.work_order_version,
    workOrderState: row.work_order_state,
    reportedAt: row.reported_at,
  });
}

export function createCustomerConcernRepository(): CustomerConcernRepository {
  return Object.freeze<CustomerConcernRepository>({
    async appendCustomerConcern(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendCustomerConcern';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.reportedByUserId), operation, 'reportedByUserId', 'a lowercase uuid');
      assertThat(isText(input.statement), operation, 'statement', 'text of 1 to 4000');
      assertThat(
        input.workOrderVersion === expectedVersion,
        operation,
        'workOrderVersion',
        'the expected version',
      );
      assertThat(
        isConcernState(input.workOrderState),
        operation,
        'workOrderState',
        'COMPLETED or CUSTOMER_REVIEW',
      );
      assertThat(isDate(input.reportedAt), operation, 'reportedAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<ConcernRow>(tx, operation, INSERT_SQL, [
        workOrderId,
        input.reportedByUserId,
        input.statement,
        input.workOrderVersion,
        input.workOrderState,
        input.reportedAt,
      ]);
      return Object.freeze({ concern: toConcern(row, operation), workOrderVersion });
    },

    async listOpenCustomerConcerns(tx: Transaction, limit, after) {
      const operation = 'listOpenCustomerConcerns';
      assertTransaction(tx, operation);
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const { rows } = await tx.query<ListedRow>(LIST_OPEN_SQL, [limit, after ?? null]);
      return Object.freeze(
        rows.map((row): OpenCustomerConcern => {
          if (!isWorkOrderState(row.current_state)) {
            throw new Error(`${operation}: an unknown work-order state`);
          }
          return Object.freeze({
            concern: toConcern(row, operation),
            serviceRequestId: row.service_request_id,
            workOrderState: row.current_state,
          });
        }),
      );
    },
  });
}

export const customerConcernRepository: CustomerConcernRepository =
  createCustomerConcernRepository();
