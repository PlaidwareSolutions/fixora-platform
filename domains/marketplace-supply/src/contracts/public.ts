/**
 * @fixora/domain-marketplace-supply - the cross-domain facade (`contracts/public.ts`, entry `.`).
 *
 * FIX-SUP-001: identifiers, the closed vocabularies and the response DTOs, as types and constants
 * only, and since FIX-ID-007 the one facade query `contractorExists` (the organization of ADR-0012
 * R9 exists). No repository, row, SQL, `Transaction` or persistence type is exported; the contract
 * test holds the runtime export list. The commands and queries arrive with FIX-SUP-002.
 */
export {
  CREDENTIAL_KINDS,
  CREDENTIAL_STATUSES,
  EVIDENCE_DELETION_STATUSES,
  EVIDENCE_PROCESSING_STATUSES,
  EVIDENCE_RETENTION_POLICIES,
  TECHNICIAN_STATUSES,
} from '../domain/value-objects/vocabulary.js';
export type {
  CredentialKind,
  CredentialStatus,
  EvidenceDeletionStatus,
  EvidenceProcessingStatus,
  EvidenceRetentionPolicy,
  TechnicianStatus,
} from '../domain/value-objects/vocabulary.js';
export type { ContractorDto, CredentialDto, TechnicianDto } from '../domain/aggregates/dto.js';
export { createMarketplaceSupplyFacade } from '../application/queries/facade.js';
export type { MarketplaceSupplyFacade } from '../application/queries/facade.js';
