/**
 * The closed vocabularies of the `service` schema (FIX-SVC-001 decisions D-4, D-6, D-8, D-13, D-16).
 * Each list is held equal to its named CHECK constraint of migration `0053` by the schema suite.
 * The work-order states are those of Service Execution specification section 5 (both blocks); the
 * moves between them are FIX-SVC-003's. A value no source defines is not here: outcome codes stay
 * opaque (OD-W5-09). OD-W5-06 (option A, decided) sets no expiry and no automatic outcome, so a
 * scope change has no expired or withdrawn value.
 */

export const WORK_ORDER_STATES = Object.freeze([
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
  'SCOPE_CHANGE_PENDING',
  'CUSTOMER_APPROVED',
  'CUSTOMER_REJECTED',
  'CANCELLED',
] as const);
export type WorkOrderState = (typeof WORK_ORDER_STATES)[number];

/**
 * Whether work had started (G-FUL-002-1 step 2, migration `0163`), kept also after `CANCELLED`. The
 * database sets it from the state; no command writes it. `NOT_KNOWN`: a work order that was cancelled
 * before the fact was kept and does not tell. A decision about money reads everything except
 * `NOT_STARTED` as started.
 */
export const WORK_STARTS = Object.freeze(['NOT_STARTED', 'STARTED', 'NOT_KNOWN'] as const);
export type WorkStart = (typeof WORK_STARTS)[number];

/**
 * Why a work order became `CANCELLED`, one per path (G-COM-004-1 step 1): the confirmed choice to
 * stop after a rejected scope change, the supersession by a new work order after a takeover, and the
 * staff close after the assignment ended. Published on `WORK_ORDER_CANCELLED`; not stored.
 */
export const CANCELLATION_CAUSES = Object.freeze([
  'REJECTED_SCOPE_CHANGE',
  'SUPERSEDED',
  'ASSIGNMENT_ENDED',
] as const);
export type CancellationCause = (typeof CANCELLATION_CAUSES)[number];

/** Decision D-8: the outcomes of the section 5 scope-change branch and the section 9 events. */
export const SCOPE_CHANGE_STATUSES = Object.freeze(['PENDING', 'APPROVED', 'REJECTED'] as const);
export type ScopeChangeStatus = (typeof SCOPE_CHANGE_STATUSES)[number];

/** The statuses a decision may write: a decided change never returns to `PENDING`. */
export const SCOPE_CHANGE_DECISIONS = Object.freeze(['APPROVED', 'REJECTED'] as const);
export type ScopeChangeDecision = (typeof SCOPE_CHANGE_DECISIONS)[number];

/** Decision D-6, invariant 1: a finding here is technician-confirmed by construction. */
export const FINDING_SOURCE_TYPES = Object.freeze(['TECHNICIAN_CONFIRMED'] as const);
export type FindingSourceType = (typeof FINDING_SOURCE_TYPES)[number];

/** Decision D-13: the four work-order object prefixes of Data Architecture section 16. */
export const EVIDENCE_KINDS = Object.freeze([
  'BEFORE',
  'AFTER',
  'SCOPE_CHANGE',
  'COMPLETION',
] as const);
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const EVIDENCE_PROCESSING_STATUSES = Object.freeze([
  'PENDING_UPLOAD',
  'UPLOADED',
  'REJECTED',
] as const);
export type EvidenceProcessingStatus = (typeof EVIDENCE_PROCESSING_STATUSES)[number];

export const EVIDENCE_DELETION_STATUSES = Object.freeze([
  'ACTIVE',
  'DELETION_PENDING',
  'DELETED',
] as const);
export type EvidenceDeletionStatus = (typeof EVIDENCE_DELETION_STATUSES)[number];

/** Decision D-13 and OD-W5-11: one placeholder with no duration, so nothing expires by it. */
export const EVIDENCE_RETENTION_POLICIES = Object.freeze(['SERVICE_RETENTION_UNDECIDED'] as const);
export type EvidenceRetentionPolicy = (typeof EVIDENCE_RETENTION_POLICIES)[number];

/**
 * OD-W5-06 option A (FIX-SVC-002 review M3): the path after a rejected scope change the technician
 * records and a person confirms: continue under the last authorised scope, or stop. Held equal to
 * `rejection_path_choices_choice_check` of migration `_service-rejection-path-and-completion-decision.sql`.
 */
export const REJECTION_PATHS = Object.freeze(['RESUME', 'CANCEL'] as const);
export type RejectionPath = (typeof REJECTION_PATHS)[number];

/**
 * FIX-SVC-006 D-2 (OD-W6-04 option A): the kinds of a price line on a scope version, the two priced
 * words of business plan section 8.10 ("materials/labor/price"); at most one line per kind. No fee,
 * tax, discount, minimum or service-fee kind (FD-12, OD-W6-05, OD-W6-10). Held equal to
 * `scope_version_price_lines_line_kind_check` of migration `_service-scope-price.sql`.
 */
export const PRICE_LINE_KINDS = Object.freeze(['LABOR', 'MATERIALS'] as const);
export type PriceLineKind = (typeof PRICE_LINE_KINDS)[number];

/** The aggregate roots an operation id is recorded against (decision D-16). */
export const OPERATION_AGGREGATES = Object.freeze([
  'WorkOrder',
  'ScopeChange',
  'CompletionEvidence',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isWorkOrderState = member(WORK_ORDER_STATES);
export const isScopeChangeStatus = member(SCOPE_CHANGE_STATUSES);
export const isScopeChangeDecision = member(SCOPE_CHANGE_DECISIONS);
export const isFindingSourceType = member(FINDING_SOURCE_TYPES);
export const isEvidenceKind = member(EVIDENCE_KINDS);
export const isEvidenceProcessingStatus = member(EVIDENCE_PROCESSING_STATUSES);
export const isEvidenceDeletionStatus = member(EVIDENCE_DELETION_STATUSES);
export const isEvidenceRetentionPolicy = member(EVIDENCE_RETENTION_POLICIES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
export const isRejectionPath = member(REJECTION_PATHS);
export const isPriceLineKind = member(PRICE_LINE_KINDS);
