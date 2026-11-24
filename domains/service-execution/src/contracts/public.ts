/**
 * @fixora/domain-service-execution - public application contract (`contracts/public.ts`).
 *
 * FIX-SVC-001: the closed vocabularies, as constants and types only. The response DTOs stay
 * internal (`domain/aggregates/dto.ts`) until FIX-SVC-002 publishes the queries that return them. This
 * file is the domain's sole public entry point ("." in the exports map): other domains and
 * applications can import nothing else from this package. No repository, row, SQL, `Transaction`
 * or persistence type is exported, and no price, object key or bucket is named; the contract test
 * holds the runtime export list. The commands and queries arrive with FIX-SVC-002.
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
