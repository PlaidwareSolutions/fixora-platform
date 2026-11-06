/**
 * The closed vocabularies of the `supply` schema (FIX-SUP-001 decisions D-4, D-5, D-7). Each list is
 * held equal to its named CHECK constraint of migration `0029` by the schema suite. A value the
 * specifications do not define is not here: the founder-owned lists (trades, skills, credentials,
 * training, background-check outcomes) stay opaque codes, OD-W2-03, OD-W3-02, OD-W3-04 and OD-W3-10.
 */

/** Specification section 5. The moves between them are FIX-SUP-003's. */
export const TECHNICIAN_STATUSES = Object.freeze([
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'INACTIVE',
] as const);
export type TechnicianStatus = (typeof TECHNICIAN_STATUSES)[number];

/** Specification section 5. The moves between them are FIX-SUP-003's. */
export const CREDENTIAL_STATUSES = Object.freeze([
  'SUBMITTED',
  'VERIFYING',
  'VERIFIED',
  'REJECTED',
  'EXPIRING',
  'EXPIRED',
] as const);
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number];

/** Decision D-5: which detail table a credential has. `OTHER` means none, not a category. */
export const CREDENTIAL_KINDS = Object.freeze(['LICENSE', 'INSURANCE', 'OTHER'] as const);
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

/** Decision D-7. One placeholder class with no duration: OD-W3-09 is open, so nothing expires. */
export const EVIDENCE_RETENTION_POLICIES = Object.freeze(['SUPPLY_RETENTION_UNDECIDED'] as const);
export type EvidenceRetentionPolicy = (typeof EVIDENCE_RETENTION_POLICIES)[number];

export const EVIDENCE_DELETION_STATUSES = Object.freeze([
  'ACTIVE',
  'DELETION_PENDING',
  'DELETED',
] as const);
export type EvidenceDeletionStatus = (typeof EVIDENCE_DELETION_STATUSES)[number];

export const EVIDENCE_PROCESSING_STATUSES = Object.freeze([
  'PENDING_UPLOAD',
  'UPLOADED',
  'REJECTED',
] as const);
export type EvidenceProcessingStatus = (typeof EVIDENCE_PROCESSING_STATUSES)[number];

/** The aggregates an operation id is recorded against (decision D-17). */
export const OPERATION_AGGREGATES = Object.freeze([
  'Contractor',
  'Technician',
  'Credential',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isTechnicianStatus = member(TECHNICIAN_STATUSES);
export const isCredentialStatus = member(CREDENTIAL_STATUSES);
export const isCredentialKind = member(CREDENTIAL_KINDS);
export const isEvidenceProcessingStatus = member(EVIDENCE_PROCESSING_STATUSES);
export const isEvidenceDeletionStatus = member(EVIDENCE_DELETION_STATUSES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
