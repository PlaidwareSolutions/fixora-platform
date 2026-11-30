import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { WorkOrderRepository } from '../../domain/aggregates/model.js';
import {
  SERVICE_WORK_ORDER_NOT_FOUND,
  SERVICE_WRITE_CONFLICT,
} from '../../domain/errors/service-errors.js';
import {
  MAX_IDENTIFIER_LENGTH,
  assertThat,
  isCode,
  isDate,
  isPositiveInteger,
  isRecord,
  isText,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type ScopePrice, isScopePrice } from '../../domain/value-objects/price.js';
import { isRejectionPath, isWorkOrderState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, bumpWorkOrder, insertOne, saveVersioned, write } from './sql.js';
import {
  COMPLETION_COLUMNS,
  CONFIRMATION_COLUMNS,
  type CompletionRow,
  type ConfirmationRow,
  FINDING_COLUMNS,
  type FindingRow,
  INSTALLED_PART_COLUMNS,
  type InstalledPartRow,
  OUTCOME_COLUMNS,
  type OutcomeRow,
  REJECTION_PATH_COLUMNS,
  type RejectionPathRow,
  SCOPE_VERSION_COLUMNS,
  SCOPE_VERSION_PRICE_COLUMN,
  SIGNOFF_COLUMNS,
  type ScopeVersionRow,
  type SignoffRow,
  WORK_ORDER_COLUMNS,
  WORK_TASK_COLUMNS,
  type WorkOrderRow,
  type WorkTaskRow,
  toCompletion,
  toConfirmation,
  toFinding,
  toInstalledPart,
  toOutcome,
  toRejectionPathChoice,
  toScopeVersion,
  toSignoff,
  toWorkOrder,
  toWorkTask,
} from './work-order-rows.js';

/**
 * The WorkOrder aggregate repository (FIX-SVC-001 decisions D-1 to D-11, D-17): the root, saved by
 * compare-and-set, and its append-only children. Every child is written under the work-order
 * version the caller read (compared and bumped in the same transaction), because a child races
 * with the state moves of its work order: a finding or a part must not land after a concurrent
 * completion or cancellation the caller has not seen. It writes the state it is given: which moves
 * are legal is FIX-SVC-003's, and which child may be written in which state is FIX-SVC-002's.
 */

const SELECT_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders WHERE id = $1`;
const SELECT_BY_ASSIGNMENT_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE assignment_id = $1`;
const SELECT_BY_REQUEST_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE service_request_id = $1 ORDER BY created_at, id LIMIT $2`;
const SELECT_BY_TECHNICIANS_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE technician_id = ANY($1::uuid[]) ORDER BY created_at DESC, id LIMIT $2`;
// state_changed_at moves only when the state does
const UPDATE_SQL = `UPDATE service.work_orders SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM service.work_orders WHERE id = $1';

const uuidOrNull = (value: unknown): boolean => value === null || isUuid(value);
const textOrNull = (value: unknown, max?: number): boolean => value === null || isText(value, max);

/**
 * FIX-SVC-006 D-1, D-5: the price and its lines, in the transaction that appends the version and
 * before it is confirmed or proposed (`scope_version_prices_version_open`); the deferred sum check
 * is then run at once, so a mismatch is refused here as a rejected write, not at commit.
 */
async function insertPrice(
  tx: Transaction,
  scopeVersionId: string,
  workOrderId: string,
  price: ScopePrice,
): Promise<void> {
  await write(
    tx,
    `INSERT INTO service.scope_version_prices (scope_version_id, work_order_id, total_minor, currency)
     VALUES ($1, $2, $3::bigint, $4)`,
    [scopeVersionId, workOrderId, price.total.amountMinor.toString(), price.total.currency],
  );
  for (const line of price.lines) {
    await write(
      tx,
      `INSERT INTO service.scope_version_price_lines
         (scope_version_id, line_kind, amount_minor, currency)
       VALUES ($1, $2, $3::bigint, $4)`,
      [scopeVersionId, line.kind, line.amount.amountMinor.toString(), line.amount.currency],
    );
  }
  // run the deferred sum check now (a refusal is this write's), then defer it again for the next
  await write(tx, `SET CONSTRAINTS ${SUM_CHECKS} IMMEDIATE`, []);
  await write(tx, `SET CONSTRAINTS ${SUM_CHECKS} DEFERRED`, []);
}

const SUM_CHECKS =
  'service.scope_version_prices_sum_check, service.scope_version_price_lines_sum_check';

export function createWorkOrderRepository(): WorkOrderRepository {
  return Object.freeze<WorkOrderRepository>({
    // the root ------------------------------------------------------------------------------------

    async createWorkOrder(tx: Transaction, input) {
      const operation = 'createWorkOrder';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(isUuid(input.assignmentId), operation, 'assignmentId', 'a lowercase uuid');
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      const row = await insertOne<WorkOrderRow>(
        tx,
        operation,
        `INSERT INTO service.work_orders (id, service_request_id, assignment_id, technician_id)
         VALUES ($1, $2, $3, $4) RETURNING ${WORK_ORDER_COLUMNS}`,
        [id, input.serviceRequestId, input.assignmentId, input.technicianId],
      );
      return toWorkOrder(row);
    },

    async loadWorkOrder(tx: Transaction, id) {
      assertTransaction(tx, 'loadWorkOrder');
      assertThat(isUuid(id), 'loadWorkOrder', 'id', 'a lowercase uuid');
      const row = (await tx.query<WorkOrderRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toWorkOrder(row);
    },

    async loadWorkOrderByAssignment(tx: Transaction, assignmentId) {
      const operation = 'loadWorkOrderByAssignment';
      assertTransaction(tx, operation);
      assertThat(isUuid(assignmentId), operation, 'assignmentId', 'a lowercase uuid');
      const row = (await tx.query<WorkOrderRow>(SELECT_BY_ASSIGNMENT_SQL, [assignmentId])).rows[0];
      return row === undefined ? undefined : toWorkOrder(row);
    },

    async listWorkOrdersForServiceRequest(tx: Transaction, serviceRequestId, limit) {
      const operation = 'listWorkOrdersForServiceRequest';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(
        limit === undefined || isPositiveInteger(limit),
        operation,
        'limit',
        'a positive integer',
      );
      // no bound: NULL is LIMIT ALL in PostgreSQL
      const rows = (
        await tx.query<WorkOrderRow>(SELECT_BY_REQUEST_SQL, [serviceRequestId, limit ?? null])
      ).rows;
      return Object.freeze(rows.map(toWorkOrder));
    },

    async listWorkOrdersForTechnicians(tx: Transaction, technicianIds, limit) {
      const operation = 'listWorkOrdersForTechnicians';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && Array.from(technicianIds as unknown[]).every(isUuid),
        operation,
        'technicianIds',
        'a list of lowercase uuids',
      );
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      if (technicianIds.length === 0) return Object.freeze([]);
      const rows = (
        await tx.query<WorkOrderRow>(SELECT_BY_TECHNICIANS_SQL, [[...technicianIds], limit])
      ).rows;
      return Object.freeze(rows.map(toWorkOrder));
    },

    async saveWorkOrder(tx: Transaction, next) {
      const operation = 'saveWorkOrder';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isWorkOrderState(next.state), operation, 'state', 'a known state');
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [next.id, next.state, next.version],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: SERVICE_WORK_ORDER_NOT_FOUND,
      });
      const row = (await tx.query<WorkOrderRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toWorkOrder(row);
    },

    // findings (invariant 1) ----------------------------------------------------------------------

    async appendFinding(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendFinding';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const supersedes = input.supersedesFindingId ?? null;
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertThat(isText(input.description), operation, 'description', 'text of 1 to 4000');
      assertThat(isDate(input.observedAt), operation, 'observedAt', 'a valid Date');
      assertThat(uuidOrNull(supersedes), operation, 'supersedesFindingId', 'a uuid or null');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<FindingRow>(
        tx,
        operation,
        `INSERT INTO service.technician_findings
           (work_order_id, technician_id, description, observed_at, supersedes_finding_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${FINDING_COLUMNS}`,
        [workOrderId, input.technicianId, input.description, input.observedAt, supersedes],
      );
      return Object.freeze({ finding: toFinding(row), workOrderVersion });
    },

    async listFindings(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listFindings');
      assertThat(isUuid(workOrderId), 'listFindings', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<FindingRow>(
        `SELECT ${FINDING_COLUMNS} FROM service.technician_findings WHERE work_order_id = $1
         ORDER BY observed_at, created_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toFinding));
    },

    // scope versions and confirmations (invariant 2) ---------------------------------------------

    async appendScopeVersion(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendScopeVersion';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        uuidOrNull(input.basedOnScopeVersionId),
        operation,
        'basedOnScopeVersionId',
        'a uuid or null',
      );
      assertThat(isText(input.workDescription), operation, 'workDescription', 'text of 1 to 4000');
      assertThat(
        isUuid(input.authoredByTechnicianId),
        operation,
        'authoredByTechnicianId',
        'a lowercase uuid',
      );
      const price = input.price ?? null;
      assertThat(price === null || isScopePrice(price), operation, 'price', 'a ScopePrice or null');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      // the next number is taken in the insert; a racing append that got past the version check
      // would lose on scope_versions_number_key
      const row = await insertOne<ScopeVersionRow>(
        tx,
        operation,
        `INSERT INTO service.scope_versions
           (work_order_id, version_number, based_on_scope_version_id, work_description,
            authored_by_technician_id)
         SELECT $1::uuid, COALESCE(MAX(version_number), 0) + 1, $2::uuid, $3::text, $4::uuid
           FROM service.scope_versions WHERE work_order_id = $1::uuid
         RETURNING ${SCOPE_VERSION_COLUMNS}`,
        [
          workOrderId,
          input.basedOnScopeVersionId,
          input.workDescription,
          input.authoredByTechnicianId,
        ],
      );
      if (price !== null) await insertPrice(tx, row.id, workOrderId, price);
      return Object.freeze({
        scopeVersion: Object.freeze({ ...toScopeVersion(row), price }),
        workOrderVersion,
      });
    },

    async loadScopeVersion(tx: Transaction, id) {
      assertTransaction(tx, 'loadScopeVersion');
      assertThat(isUuid(id), 'loadScopeVersion', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ScopeVersionRow>(
          `SELECT ${SCOPE_VERSION_COLUMNS}, ${SCOPE_VERSION_PRICE_COLUMN}
           FROM service.scope_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toScopeVersion(row);
    },

    async listScopeVersions(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listScopeVersions');
      assertThat(isUuid(workOrderId), 'listScopeVersions', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<ScopeVersionRow>(
        `SELECT ${SCOPE_VERSION_COLUMNS}, ${SCOPE_VERSION_PRICE_COLUMN}
           FROM service.scope_versions WHERE work_order_id = $1
         ORDER BY version_number`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toScopeVersion));
    },

    async confirmScopeVersion(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'confirmScopeVersion';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
      assertThat(
        isUuid(input.confirmedByTechnicianId),
        operation,
        'confirmedByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.confirmedAt), operation, 'confirmedAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<ConfirmationRow>(
        tx,
        operation,
        `INSERT INTO service.scope_confirmations
           (work_order_id, scope_version_id, confirmed_by_technician_id, confirmed_at)
         VALUES ($1, $2, $3, $4) RETURNING ${CONFIRMATION_COLUMNS}`,
        [workOrderId, input.scopeVersionId, input.confirmedByTechnicianId, input.confirmedAt],
      );
      return Object.freeze({ confirmation: toConfirmation(row), workOrderVersion });
    },

    async listScopeConfirmations(tx: Transaction, workOrderId) {
      const operation = 'listScopeConfirmations';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<ConfirmationRow>(
        `SELECT ${CONFIRMATION_COLUMNS} FROM service.scope_confirmations WHERE work_order_id = $1
         ORDER BY confirmed_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toConfirmation));
    },

    // tasks and parts (invariants 3 and 6) --------------------------------------------------------

    async appendWorkTask(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendWorkTask';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
      assertThat(isText(input.description), operation, 'description', 'text of 1 to 4000');
      assertThat(
        isUuid(input.performedByTechnicianId),
        operation,
        'performedByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.completedAt), operation, 'completedAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<WorkTaskRow>(
        tx,
        operation,
        `INSERT INTO service.work_tasks
           (work_order_id, scope_version_id, description, performed_by_technician_id, completed_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${WORK_TASK_COLUMNS}`,
        [
          workOrderId,
          input.scopeVersionId,
          input.description,
          input.performedByTechnicianId,
          input.completedAt,
        ],
      );
      return Object.freeze({ workTask: toWorkTask(row), workOrderVersion });
    },

    async listWorkTasks(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listWorkTasks');
      assertThat(isUuid(workOrderId), 'listWorkTasks', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<WorkTaskRow>(
        `SELECT ${WORK_TASK_COLUMNS} FROM service.work_tasks WHERE work_order_id = $1
         ORDER BY completed_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toWorkTask));
    },

    async appendInstalledPart(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendInstalledPart';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const fields = {
        workTaskId: input.workTaskId ?? null,
        manufacturer: input.manufacturer ?? null,
        modelNumber: input.modelNumber ?? null,
        serialNumber: input.serialNumber ?? null,
        equipmentId: input.equipmentId ?? null,
        supersedes: input.supersedesInstalledPartId ?? null,
      };
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(uuidOrNull(fields.workTaskId), operation, 'workTaskId', 'a uuid or null');
      assertThat(isText(input.description), operation, 'description', 'text of 1 to 4000');
      for (const [field, value] of [
        ['manufacturer', fields.manufacturer],
        ['modelNumber', fields.modelNumber],
        ['serialNumber', fields.serialNumber],
      ] as const) {
        assertThat(textOrNull(value, MAX_IDENTIFIER_LENGTH), operation, field, 'text or null');
      }
      assertThat(uuidOrNull(fields.equipmentId), operation, 'equipmentId', 'a uuid or null');
      assertThat(isPositiveInteger(input.quantity), operation, 'quantity', 'a positive integer');
      assertThat(
        isUuid(input.installedByTechnicianId),
        operation,
        'installedByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.installedAt), operation, 'installedAt', 'a valid Date');
      assertThat(
        uuidOrNull(fields.supersedes),
        operation,
        'supersedesInstalledPartId',
        'a uuid or null',
      );
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<InstalledPartRow>(
        tx,
        operation,
        `INSERT INTO service.installed_parts
           (work_order_id, work_task_id, description, manufacturer, model_number, serial_number,
            quantity, installed_by_technician_id, installed_at, supersedes_installed_part_id,
            equipment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${INSTALLED_PART_COLUMNS}`,
        [
          workOrderId,
          fields.workTaskId,
          input.description,
          fields.manufacturer,
          fields.modelNumber,
          fields.serialNumber,
          input.quantity,
          input.installedByTechnicianId,
          input.installedAt,
          fields.supersedes,
          fields.equipmentId,
        ],
      );
      return Object.freeze({ installedPart: toInstalledPart(row), workOrderVersion });
    },

    async listInstalledParts(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listInstalledParts');
      assertThat(isUuid(workOrderId), 'listInstalledParts', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<InstalledPartRow>(
        `SELECT ${INSTALLED_PART_COLUMNS} FROM service.installed_parts WHERE work_order_id = $1
         ORDER BY installed_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toInstalledPart));
    },

    // completion, sign-off and outcome ------------------------------------------------------------

    async recordTechnicianCompletion(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'recordTechnicianCompletion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(
        isUuid(input.completedByTechnicianId),
        operation,
        'completedByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.completedAt), operation, 'completedAt', 'a valid Date');
      const decisionId = input.policyDecisionId ?? null;
      assertThat(uuidOrNull(decisionId), operation, 'policyDecisionId', 'a lowercase uuid or null');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<CompletionRow>(
        tx,
        operation,
        `INSERT INTO service.technician_completions
           (work_order_id, completed_by_technician_id, completed_at, policy_decision_id)
         VALUES ($1, $2, $3, $4) RETURNING ${COMPLETION_COLUMNS}`,
        [workOrderId, input.completedByTechnicianId, input.completedAt, decisionId],
      );
      return Object.freeze({ completion: toCompletion(row), workOrderVersion });
    },

    // the path after a rejected change (OD-W5-06; migration `_service-rejection-path-and-completion-decision.sql`) ---------------------------------

    async recordRejectionPathChoice(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'recordRejectionPathChoice';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isUuid(input.scopeChangeId), operation, 'scopeChangeId', 'a lowercase uuid');
      assertThat(isRejectionPath(input.choice), operation, 'choice', 'RESUME or CANCEL');
      assertThat(
        isUuid(input.chosenByTechnicianId),
        operation,
        'chosenByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.chosenAt), operation, 'chosenAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<RejectionPathRow>(
        tx,
        operation,
        `INSERT INTO service.rejection_path_choices
           (work_order_id, scope_change_id, choice, chosen_by_technician_id, chosen_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${REJECTION_PATH_COLUMNS}`,
        [
          workOrderId,
          input.scopeChangeId,
          input.choice,
          input.chosenByTechnicianId,
          input.chosenAt,
        ],
      );
      return Object.freeze({ choice: toRejectionPathChoice(row), workOrderVersion });
    },

    async loadRejectionPathChoice(tx: Transaction, scopeChangeId) {
      const operation = 'loadRejectionPathChoice';
      assertTransaction(tx, operation);
      assertThat(isUuid(scopeChangeId), operation, 'scopeChangeId', 'a lowercase uuid');
      const row = (
        await tx.query<RejectionPathRow>(
          `SELECT ${REJECTION_PATH_COLUMNS} FROM service.rejection_path_choices
            WHERE scope_change_id = $1`,
          [scopeChangeId],
        )
      ).rows[0];
      return row === undefined ? undefined : toRejectionPathChoice(row);
    },

    async confirmRejectionPathChoice(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'confirmRejectionPathChoice';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.confirmedByUserId),
        operation,
        'confirmedByUserId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.confirmedAt), operation, 'confirmedAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = (
        await write<RejectionPathRow>(
          tx,
          `UPDATE service.rejection_path_choices
              SET confirmed_by_user_id = $3, confirmed_at = $4
            WHERE id = $1 AND work_order_id = $2 AND confirmed_at IS NULL
            RETURNING ${REJECTION_PATH_COLUMNS}`,
          [input.id, workOrderId, input.confirmedByUserId, input.confirmedAt],
        )
      ).rows[0];
      if (row === undefined) throw new AppError(SERVICE_WRITE_CONFLICT);
      return Object.freeze({ choice: toRejectionPathChoice(row), workOrderVersion });
    },

    async loadTechnicianCompletion(tx: Transaction, workOrderId) {
      const operation = 'loadTechnicianCompletion';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      const row = (
        await tx.query<CompletionRow>(
          `SELECT ${COMPLETION_COLUMNS} FROM service.technician_completions
           WHERE work_order_id = $1`,
          [workOrderId],
        )
      ).rows[0];
      return row === undefined ? undefined : toCompletion(row);
    },

    async recordCustomerSignoff(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'recordCustomerSignoff';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(
        isUuid(input.technicianCompletionId),
        operation,
        'technicianCompletionId',
        'a lowercase uuid',
      );
      assertThat(isUuid(input.signedOffByUserId), operation, 'signedOffByUserId', 'a uuid');
      const recordedBy = input.recordedByUserId ?? null;
      assertThat(uuidOrNull(recordedBy), operation, 'recordedByUserId', 'a uuid or null');
      assertThat(isDate(input.signedOffAt), operation, 'signedOffAt', 'a valid Date');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<SignoffRow>(
        tx,
        operation,
        `INSERT INTO service.customer_signoffs
           (work_order_id, technician_completion_id, signed_off_by_user_id, recorded_by_user_id,
            signed_off_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${SIGNOFF_COLUMNS}`,
        [
          workOrderId,
          input.technicianCompletionId,
          input.signedOffByUserId,
          recordedBy,
          input.signedOffAt,
        ],
      );
      return Object.freeze({ signoff: toSignoff(row), workOrderVersion });
    },

    async loadCustomerSignoff(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'loadCustomerSignoff');
      assertThat(isUuid(workOrderId), 'loadCustomerSignoff', 'workOrderId', 'a lowercase uuid');
      const row = (
        await tx.query<SignoffRow>(
          `SELECT ${SIGNOFF_COLUMNS} FROM service.customer_signoffs WHERE work_order_id = $1`,
          [workOrderId],
        )
      ).rows[0];
      return row === undefined ? undefined : toSignoff(row);
    },

    async appendServiceOutcome(tx: Transaction, workOrderId, expectedVersion, input) {
      const operation = 'appendServiceOutcome';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const summary = input.summary ?? null;
      const supersedes = input.supersedesOutcomeId ?? null;
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isCode(input.outcomeCode), operation, 'outcomeCode', 'an upper-case code');
      assertThat(textOrNull(summary), operation, 'summary', 'text of 1 to 4000 or null');
      assertThat(isUuid(input.recordedByActorId), operation, 'recordedByActorId', 'a uuid');
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      assertThat(uuidOrNull(supersedes), operation, 'supersedesOutcomeId', 'a uuid or null');
      const workOrderVersion = await bumpWorkOrder(tx, workOrderId, expectedVersion);
      const row = await insertOne<OutcomeRow>(
        tx,
        operation,
        `INSERT INTO service.service_outcomes
           (work_order_id, outcome_code, summary, recorded_by_actor_id, recorded_at,
            supersedes_outcome_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${OUTCOME_COLUMNS}`,
        [
          workOrderId,
          input.outcomeCode,
          summary,
          input.recordedByActorId,
          input.recordedAt,
          supersedes,
        ],
      );
      return Object.freeze({ outcome: toOutcome(row), workOrderVersion });
    },

    async listServiceOutcomes(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listServiceOutcomes');
      assertThat(isUuid(workOrderId), 'listServiceOutcomes', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<OutcomeRow>(
        `SELECT ${OUTCOME_COLUMNS} FROM service.service_outcomes WHERE work_order_id = $1
         ORDER BY recorded_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toOutcome));
    },
  });
}

export const workOrderRepository: WorkOrderRepository = createWorkOrderRepository();
