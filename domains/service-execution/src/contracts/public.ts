/**
 * @fixora/domain-service-execution - public application contract (`contracts/public.ts`).
 *
 * FIX-SVC-001: the closed vocabularies, as constants and types only; FIX-SVC-002: the response DTOs
 * of the queries and commands it publishes, as types only (specification section 8). This
 * file is the domain's sole public entry point ("." in the exports map): other domains and
 * applications can import nothing else from this package. No repository, row, SQL, `Transaction`
 * or persistence type is exported, and no object key or bucket is named; the contract test
 * holds the runtime export list. The commands and queries are the composition-root entry
 * (`./application`), importable from `apps/` only.
 */
export {
  EVIDENCE_KINDS,
  EVIDENCE_PROCESSING_STATUSES,
  FINDING_SOURCE_TYPES,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
  WORK_STARTS,
} from '../domain/value-objects/vocabulary.js';
export type {
  EvidenceKind,
  EvidenceProcessingStatus,
  FindingSourceType,
  ScopeChangeStatus,
  WorkOrderState,
  WorkStart,
} from '../domain/value-objects/vocabulary.js';
export type {
  CompletionEvidenceDto,
  CompletionCheckDto,
  CompletionCheckStatus,
  CompletionEvidenceListDto,
  CompletionRequirementDto,
  CurrentScopeDto,
  CustomerApprovalStatusDto,
  EndedAssignmentStatus,
  EndedAssignmentWorkOrderListDto,
  EvidenceLimitsDto,
  HomeownerWorkOrderDto,
  HomeownerWorkOrderListDto,
  InstalledPartDto,
  InstalledPartsDto,
  WorkTasksDto,
  PendingLiveness,
  PendingScopeChangeListDto,
  RejectionPathLiveness,
  ScopeChangeDto,
  ScopeHistoryDto,
  ScopeVersionDto,
  ServiceOutcomeDto,
  ServiceOutcomeViewDto,
  TechnicianFindingDto,
  TechnicianFindingsDto,
  UnconfirmedRejectionPathListDto,
  WorkOrderDto,
  WorkOrderListDto,
  WorkTaskDto,
} from '../domain/aggregates/dto.js';
// FIX-SVC-006 (review m2): the cross-domain facade (ADR-0011 S2, T2), with its one read
// `getApprovedScopeVersion` (specification section 8, amendment of 2026-11-25), for Commerce's
// composition-root adapter
export { createServiceExecutionFacade } from '../application/queries/facade.js';
export type {
  ApprovedScopeVersion,
  ServiceExecutionFacade,
} from '../application/queries/facade.js';
export type { ScopePrice, ScopePriceLine } from '../domain/value-objects/price.js';
// FIX-CON-009 (plan D-2): the work-order count per state over named technician rows, for the contractor job report
export {
  createServiceExecutionWorkOrderCounts,
  type ServiceExecutionWorkOrderCounts,
  type WorkOrderStateCounts,
} from '../application/queries/organization-counts.js';
// G-FUL-002-1 step 1: whether work has started, for the staff who end a visit in Fulfillment
export {
  createServiceExecutionVisitWork,
  type ServiceExecutionVisitWork,
  type VisitWorkState,
} from '../application/queries/visit-work.js';
// FIX-TECH-013 (plan D-6): the work orders named technician rows completed, for Commerce's earnings read
export {
  createServiceExecutionCompletedWork,
  type CompletedWork,
  type ServiceExecutionCompletedWork,
} from '../application/queries/completed-work.js';
// FIX-COM-005 box 4: the photos and parts of one job, for the staff decision about a kept hold
export {
  createServiceExecutionJobRecords,
  type JobRecord,
  type ServiceExecutionJobRecords,
} from '../application/queries/job-records.js';
// FIX-SVC-007 (plan D-8): the two staff lists' response DTOs and their closed vocabularies, types only
export type {
  CompletionRefusalBasis,
  NeedsPersonKind,
  NeedsPersonRecordListDto,
  RefusedCompletionListDto,
} from '../domain/aggregates/exception-record-dto.js';
// FIX-HO-014 Part 3: the homeowner's statement of a problem and the staff list, types only
export type {
  CustomerConcernDto,
  CustomerConcernState,
  OpenCustomerConcernListDto,
} from '../domain/aggregates/customer-concern-dto.js';
