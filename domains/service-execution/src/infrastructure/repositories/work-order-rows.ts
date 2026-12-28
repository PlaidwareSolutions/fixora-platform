import { moneyFromMinorText } from '@fixora/money';
import type { QueryRow } from '@fixora/platform-database';

import type {
  CustomerSignoff,
  InstalledPart,
  RejectionPathChoice,
  ScopeConfirmation,
  ScopeVersion,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../../domain/aggregates/model.js';
import { type ScopePrice, scopePrice } from '../../domain/value-objects/price.js';
import type {
  FindingSourceType,
  RejectionPath,
  WorkOrderState,
  WorkStart,
} from '../../domain/value-objects/vocabulary.js';

/**
 * The rows of the work-order aggregate and their mapping to the domain model (FIX-SVC-001 D-1).
 * The column lists are the schema suite's exact lists; every mapped value is frozen.
 */

export const WORK_ORDER_COLUMNS = `id, service_request_id, assignment_id, technician_id, state,
  state_changed_at, work_start, version, created_at, updated_at`;

export interface WorkOrderRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly assignment_id: string;
  readonly technician_id: string;
  readonly state: WorkOrderState;
  readonly state_changed_at: Date;
  readonly work_start: WorkStart;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const toWorkOrder = (row: WorkOrderRow): WorkOrder =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    assignmentId: row.assignment_id,
    technicianId: row.technician_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    workStart: row.work_start,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

export const FINDING_COLUMNS = `id, work_order_id, technician_id, source_type, description,
  observed_at, supersedes_finding_id, created_at`;

export interface FindingRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly technician_id: string;
  readonly source_type: FindingSourceType;
  readonly description: string;
  readonly observed_at: Date;
  readonly supersedes_finding_id: string | null;
  readonly created_at: Date;
}

export const toFinding = (row: FindingRow): TechnicianFinding =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    technicianId: row.technician_id,
    sourceType: row.source_type,
    description: row.description,
    observedAt: row.observed_at,
    supersedesFindingId: row.supersedes_finding_id,
    createdAt: row.created_at,
  });

export const SCOPE_VERSION_COLUMNS = `id, work_order_id, version_number, based_on_scope_version_id,
  work_description, authored_by_technician_id, created_at`;

/**
 * FIX-SVC-006 D-1: the price of the version read with it in one statement (no per-row query,
 * lesson 8), amounts as text (ADR-0018 M-8: `::text`, built with `BigInt` by `moneyFromMinorText`,
 * never a driver-wide parser). Used only in a SELECT over `service.scope_versions`.
 */
export const SCOPE_VERSION_PRICE_COLUMN = `(SELECT json_build_object(
    'total_minor', p.total_minor::text, 'currency', p.currency,
    'lines', (SELECT json_agg(json_build_object('kind', l.line_kind,
                'amount_minor', l.amount_minor::text, 'currency', l.currency) ORDER BY l.line_kind)
              FROM service.scope_version_price_lines l
              WHERE l.scope_version_id = p.scope_version_id))
  FROM service.scope_version_prices p WHERE p.scope_version_id = scope_versions.id) AS price`;

export interface ScopeVersionRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly version_number: number;
  readonly based_on_scope_version_id: string | null;
  readonly work_description: string;
  readonly authored_by_technician_id: string;
  readonly created_at: Date;
  /** The `SCOPE_VERSION_PRICE_COLUMN` object, or null; absent from an INSERT's RETURNING. */
  readonly price?: unknown;
}

/** The stored price, rebuilt through the same rules it was written under; a mismatch is a fault. */
function storedPrice(value: unknown): ScopePrice | null {
  if (value === null || value === undefined) return null;
  const record = value as {
    readonly total_minor: string;
    readonly currency: string;
    readonly lines: readonly {
      readonly kind: string;
      readonly amount_minor: string;
      readonly currency: string;
    }[];
  };
  const outcome = scopePrice(
    record.lines.map((line) => ({
      kind: line.kind,
      amount: moneyFromMinorText(line.amount_minor, line.currency),
    })),
    moneyFromMinorText(record.total_minor, record.currency),
  );
  if (!outcome.ok) throw new Error('a stored scope version price does not satisfy its rules');
  return outcome.price;
}

export const toScopeVersion = (row: ScopeVersionRow): ScopeVersion =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    versionNumber: row.version_number,
    basedOnScopeVersionId: row.based_on_scope_version_id,
    workDescription: row.work_description,
    authoredByTechnicianId: row.authored_by_technician_id,
    createdAt: row.created_at,
    price: storedPrice(row.price),
  });

export const CONFIRMATION_COLUMNS = `id, work_order_id, scope_version_id, confirmed_by_technician_id,
  confirmed_at, created_at`;

export interface ConfirmationRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly scope_version_id: string;
  readonly confirmed_by_technician_id: string;
  readonly confirmed_at: Date;
  readonly created_at: Date;
}

export const toConfirmation = (row: ConfirmationRow): ScopeConfirmation =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    scopeVersionId: row.scope_version_id,
    confirmedByTechnicianId: row.confirmed_by_technician_id,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
  });

export const WORK_TASK_COLUMNS = `id, work_order_id, scope_version_id, description,
  performed_by_technician_id, completed_at, created_at`;

export interface WorkTaskRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly scope_version_id: string;
  readonly description: string;
  readonly performed_by_technician_id: string;
  readonly completed_at: Date;
  readonly created_at: Date;
}

export const toWorkTask = (row: WorkTaskRow): WorkTask =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    scopeVersionId: row.scope_version_id,
    description: row.description,
    performedByTechnicianId: row.performed_by_technician_id,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  });

export const INSTALLED_PART_COLUMNS = `id, work_order_id, work_task_id, description, manufacturer,
  model_number, serial_number, equipment_id, quantity, installed_by_technician_id, installed_at,
  supersedes_installed_part_id, created_at`;

export interface InstalledPartRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly work_task_id: string | null;
  readonly description: string;
  readonly manufacturer: string | null;
  readonly model_number: string | null;
  readonly serial_number: string | null;
  readonly equipment_id: string | null;
  readonly quantity: number;
  readonly installed_by_technician_id: string;
  readonly installed_at: Date;
  readonly supersedes_installed_part_id: string | null;
  readonly created_at: Date;
}

export const toInstalledPart = (row: InstalledPartRow): InstalledPart =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    workTaskId: row.work_task_id,
    description: row.description,
    manufacturer: row.manufacturer,
    modelNumber: row.model_number,
    serialNumber: row.serial_number,
    equipmentId: row.equipment_id,
    quantity: row.quantity,
    installedByTechnicianId: row.installed_by_technician_id,
    installedAt: row.installed_at,
    supersedesInstalledPartId: row.supersedes_installed_part_id,
    createdAt: row.created_at,
  });

export const COMPLETION_COLUMNS = `id, work_order_id, completed_by_technician_id, completed_at,
  policy_decision_id, created_at`;

export interface CompletionRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly completed_by_technician_id: string;
  readonly completed_at: Date;
  readonly policy_decision_id: string | null;
  readonly created_at: Date;
}

export const toCompletion = (row: CompletionRow): TechnicianCompletion =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    completedByTechnicianId: row.completed_by_technician_id,
    completedAt: row.completed_at,
    policyDecisionId: row.policy_decision_id,
    createdAt: row.created_at,
  });

export const REJECTION_PATH_COLUMNS = `id, work_order_id, scope_change_id, choice,
  chosen_by_technician_id, chosen_at, confirmed_by_user_id, confirmed_at, created_at`;

export interface RejectionPathRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly scope_change_id: string;
  readonly choice: string;
  readonly chosen_by_technician_id: string;
  readonly chosen_at: Date;
  readonly confirmed_by_user_id: string | null;
  readonly confirmed_at: Date | null;
  readonly created_at: Date;
}

export const toRejectionPathChoice = (row: RejectionPathRow): RejectionPathChoice =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    scopeChangeId: row.scope_change_id,
    choice: row.choice as RejectionPath,
    chosenByTechnicianId: row.chosen_by_technician_id,
    chosenAt: row.chosen_at,
    confirmedByUserId: row.confirmed_by_user_id,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
  });

export const SIGNOFF_COLUMNS = `id, work_order_id, technician_completion_id, signed_off_by_user_id,
  recorded_by_user_id, signed_off_at, created_at`;

export interface SignoffRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly technician_completion_id: string;
  readonly signed_off_by_user_id: string;
  readonly recorded_by_user_id: string | null;
  readonly signed_off_at: Date;
  readonly created_at: Date;
}

export const toSignoff = (row: SignoffRow): CustomerSignoff =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    technicianCompletionId: row.technician_completion_id,
    signedOffByUserId: row.signed_off_by_user_id,
    recordedByUserId: row.recorded_by_user_id,
    signedOffAt: row.signed_off_at,
    createdAt: row.created_at,
  });

export const OUTCOME_COLUMNS = `id, work_order_id, outcome_code, summary, recorded_by_actor_id,
  recorded_at, supersedes_outcome_id, created_at`;

export interface OutcomeRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly outcome_code: string;
  readonly summary: string | null;
  readonly recorded_by_actor_id: string;
  readonly recorded_at: Date;
  readonly supersedes_outcome_id: string | null;
  readonly created_at: Date;
}

export const toOutcome = (row: OutcomeRow): ServiceOutcome =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    outcomeCode: row.outcome_code,
    summary: row.summary,
    recordedByActorId: row.recorded_by_actor_id,
    recordedAt: row.recorded_at,
    supersedesOutcomeId: row.supersedes_outcome_id,
    createdAt: row.created_at,
  });
