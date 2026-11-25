/**
 * @fixora/domain-service-execution - public application contract (`contracts/public.ts`).
 *
 * FIX-SVC-001: the closed vocabularies, as constants and types only; FIX-SVC-002: the response DTOs
 * of the queries and commands it publishes, as types only (specification section 8). This
 * file is the domain's sole public entry point ("." in the exports map): other domains and
 * applications can import nothing else from this package. No repository, row, SQL, `Transaction`
 * or persistence type is exported, and no price, object key or bucket is named; the contract test
 * holds the runtime export list. The commands and queries are the composition-root entry
 * (`./application`), importable from `apps/` only.
 */
export {
  EVIDENCE_KINDS,
  EVIDENCE_PROCESSING_STATUSES,
  FINDING_SOURCE_TYPES,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
} from '../domain/value-objects/vocabulary.js';
export type {
  EvidenceKind,
  EvidenceProcessingStatus,
  FindingSourceType,
  ScopeChangeStatus,
  WorkOrderState,
} from '../domain/value-objects/vocabulary.js';
export type {
  CompletionEvidenceDto,
  CompletionEvidenceListDto,
  CurrentScopeDto,
  CustomerApprovalStatusDto,
  InstalledPartDto,
  PendingLiveness,
  PendingScopeChangeListDto,
  ScopeChangeDto,
  ScopeHistoryDto,
  ScopeVersionDto,
  ServiceOutcomeDto,
  ServiceOutcomeViewDto,
  TechnicianFindingDto,
  TechnicianFindingsDto,
  WorkOrderDto,
  WorkOrderListDto,
  WorkTaskDto,
} from '../domain/aggregates/dto.js';
