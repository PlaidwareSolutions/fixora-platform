import type { Transaction } from '@fixora/platform-database';

import type {
  CredentialKind,
  CredentialStatus,
  EvidenceDeletionStatus,
  EvidenceProcessingStatus,
  EvidenceRetentionPolicy,
  OperationAggregate,
  TechnicianStatus,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Marketplace Supply (FIX-SUP-001 decisions D-1, D-15,
 * D-16). Domain-private: `contracts/public.ts` exports identifiers and DTO types only. Every
 * repository method takes the caller's `Transaction` and opens none; a call outside one is a
 * `TypeError`. The repositories write no audit row and no event: commands do (FIX-SUP-002,
 * FIX-SUP-004).
 */

// reference data --------------------------------------------------------------------------------

export interface Trade {
  readonly id: string;
  readonly tradeCode: string;
  /** FIX-SUP-007 (OD-W8-23 A): `null` while active; the instant staff retired it otherwise. */
  readonly retiredAt: Date | null;
}

export interface Skill {
  readonly id: string;
  readonly tradeId: string;
  readonly skillCode: string;
  /** FIX-SUP-007: the skill's own flag; a skill of a retired trade is retired by derivation. */
  readonly retiredAt: Date | null;
}

export interface ReferenceRepository {
  createTrade(tx: Transaction, input: { readonly tradeCode: string }): Promise<Trade>;
  createSkill(
    tx: Transaction,
    input: { readonly tradeId: string; readonly skillCode: string },
  ): Promise<Skill>;
  /** Every trade, retired ones included, in code order (staff history; FIX-SUP-007 D-7 b). */
  listTrades(tx: Transaction): Promise<readonly Trade[]>;
  /** Every skill of a trade, retired ones included, in code order. */
  listSkills(tx: Transaction, tradeId: string): Promise<readonly Skill[]>;
  /** The trades that are not retired, in code order: the only ones offered as new choices (D-7 a). */
  listActiveTrades(tx: Transaction): Promise<readonly Trade[]>;
  /**
   * The retired trades a zone of this contractor (the company's or one of its technicians') still
   * names, in code order: so the company can read what its own zones hold, while the trade is no
   * longer offered as a choice (FIX-SUP-007 review of 2026-11-28).
   */
  listRetiredTradesInZones(tx: Transaction, contractorId: string): Promise<readonly Trade[]>;
  findTrade(tx: Transaction, id: string): Promise<Trade | undefined>;
  findSkill(tx: Transaction, id: string): Promise<Skill | undefined>;
  /**
   * Sets `retired_at` on an active row (FIX-SUP-007 D-8). Answers the row as it now is and whether
   * this call retired it: `false` when it was already retired (no write). `undefined` for no row.
   */
  retireTrade(
    tx: Transaction,
    id: string,
    at: Date,
  ): Promise<{ readonly trade: Trade; readonly retired: boolean } | undefined>;
  retireSkill(
    tx: Transaction,
    id: string,
    at: Date,
  ): Promise<{ readonly skill: Skill; readonly retired: boolean } | undefined>;
}

// contractor ------------------------------------------------------------------------------------

export interface Contractor {
  readonly id: string;
  readonly legalName: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewContractor {
  readonly id?: string;
  readonly legalName: string;
}

/** A save compares `version` and bumps it. */
export interface ContractorState {
  readonly id: string;
  readonly legalName: string;
  readonly version: number;
}

export interface ContractorRepository {
  createContractor(tx: Transaction, input: NewContractor): Promise<Contractor>;
  loadContractor(tx: Transaction, id: string): Promise<Contractor | undefined>;
  saveContractor(tx: Transaction, next: ContractorState): Promise<Contractor>;
}

/** A recorded acceptance of a labelled agreement version (FIX-CON-002). No wording is stored. */
export interface AgreementAcceptance {
  readonly contractorId: string;
  readonly versionLabel: string;
  readonly acceptedAt: Date;
}

export interface AgreementAcceptanceRepository {
  /** Records the acceptance; `false` when this company already accepted this version. */
  recordAcceptance(
    tx: Transaction,
    input: {
      readonly contractorId: string;
      readonly versionLabel: string;
      readonly acceptedByUserId: string;
      readonly acceptedAt: Date;
    },
  ): Promise<boolean>;
  /** The company's most recent acceptance of any version, if any. */
  latestAcceptance(tx: Transaction, contractorId: string): Promise<AgreementAcceptance | undefined>;
  /** The company's acceptance of exactly this version, if any. */
  acceptanceOf(
    tx: Transaction,
    contractorId: string,
    versionLabel: string,
  ): Promise<AgreementAcceptance | undefined>;
}

// technician ------------------------------------------------------------------------------------

export interface Technician {
  readonly id: string;
  readonly contractorId: string;
  /** Customer & Identity id, by reference only; null while invited (decision D-3). */
  readonly userId: string | null;
  readonly status: TechnicianStatus;
  readonly statusChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewTechnician {
  readonly id?: string;
  readonly contractorId: string;
  readonly userId?: string | null;
}

export interface TechnicianState {
  readonly id: string;
  readonly userId: string | null;
  readonly status: TechnicianStatus;
  readonly version: number;
}

export interface ServiceProfile {
  readonly id: string;
  readonly technicianId: string;
  /** When the person started the profile: the row is written by `startProfile`. */
  readonly createdAt: Date;
  readonly approvedAt: Date | null;
  readonly approvedByUserId: string | null;
}

/** A dated window of supply intent (invariant 5); never an assignment. */
export interface AvailabilityWindow {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface TrainingRecord {
  readonly id: string;
  readonly technicianId: string;
  readonly trainingCode: string;
  readonly completedAt: Date;
  readonly recordedByUserId: string;
}

export interface NewTrainingRecord {
  readonly technicianId: string;
  readonly trainingCode: string;
  readonly completedAt: Date;
  readonly recordedByUserId: string;
}

export interface BackgroundCheck {
  readonly id: string;
  readonly technicianId: string;
  readonly providerKey: string;
  readonly providerReference: string | null;
  readonly outcomeCode: string;
  readonly occurredAt: Date;
}

export interface NewBackgroundCheck {
  readonly technicianId: string;
  readonly providerKey: string;
  readonly providerReference?: string | null;
  readonly outcomeCode: string;
  readonly occurredAt: Date;
}

/** The technician with everything a command of the aggregate needs to read. */
export interface TechnicianAggregate {
  readonly technician: Technician;
  readonly serviceProfile: ServiceProfile | null;
  readonly skillIds: readonly string[];
  readonly equipmentCodes: readonly string[];
  readonly preferenceCodes: readonly string[];
  /** The trades the technician has a minimum ticket for; `null` is "every trade". No figure (D-10). */
  readonly minimumTicketTradeIds: readonly (string | null)[];
  readonly availability: readonly AvailabilityWindow[];
  readonly trainingRecords: readonly TrainingRecord[];
  readonly backgroundChecks: readonly BackgroundCheck[];
}

/**
 * The technician a child set belongs to, at the version the caller read. A replace compares it and
 * bumps it, as a save does (decision D-15), so two commands cannot silently overwrite each other's
 * set. It returns the new version, for the next write of the same transaction.
 */
export interface TechnicianVersion {
  readonly technicianId: string;
  readonly version: number;
}

/** One technician as `listActiveTechniciansWithZones` reads them: no user, no contact, no credential. */
export interface TechnicianWithZones {
  readonly technicianId: string;
  readonly companyName: string;
  readonly zones: readonly {
    readonly tradeId: string | null;
    readonly serviceRegionId: string | null;
    readonly postalCode: string | null;
  }[];
}

export interface TechnicianRepository {
  createTechnician(tx: Transaction, input: NewTechnician): Promise<Technician>;
  loadTechnician(tx: Transaction, id: string): Promise<TechnicianAggregate | undefined>;
  listTechniciansForContractor(
    tx: Transaction,
    contractorId: string,
    limit: number,
    afterId?: string,
  ): Promise<readonly Technician[]>;
  saveTechnician(tx: Transaction, next: TechnicianState): Promise<Technician>;
  /**
   * The ids of `ACTIVE` technicians holding any of the skills, oldest first, at most `limit`
   * (FIX-FUL-002: the candidate list of a trade; a superset source, never the eligibility decision).
   */
  listActiveTechnicianIdsWithSkills(
    tx: Transaction,
    skillIds: readonly string[],
    limit: number,
  ): Promise<readonly string[]>;
  /**
   * The same technicians in the same order, each with the legal name of the company and the zones that
   * can apply to them: their own and those of the whole company.
   */
  listActiveTechniciansWithZones(
    tx: Transaction,
    skillIds: readonly string[],
    limit: number,
  ): Promise<readonly TechnicianWithZones[]>;
  /**
   * FIX-CON-009 (plan D-2): the ids of EVERY technician row of the contractor, in any status (a row
   * that ended or was rejected may still hold past jobs), in id order. Ids only, no page: the job
   * report counts over all of them.
   */
  listTechnicianIdsOfContractor(tx: Transaction, contractorId: string): Promise<readonly string[]>;
  /** G-FUL-002-1: which of these technician rows are exactly `ACTIVE`, in id order. */
  listActiveTechnicianIdsAmong(
    tx: Transaction,
    technicianIds: readonly string[],
  ): Promise<readonly string[]>;
  /** True when the user is a technician of the contractor, in any status (FIX-SUP-003 G-3). */
  isTechnicianOf(tx: Transaction, contractorId: string, userId: string): Promise<boolean>;
  /**
   * Every technician row of a user that may hold a live job (`ACTIVE` or `SUSPENDED`; `INACTIVE`,
   * `REJECTED` and onboarding rows are not working), in id order (FIX-FUL-002: identity resolves per
   * resource, so a user in two companies has both rows).
   */
  findWorkingTechniciansOfUser(
    tx: Transaction,
    userId: string,
  ): Promise<
    readonly { readonly id: string; readonly contractorId: string; readonly status: string }[]
  >;
  ensureServiceProfile(tx: Transaction, technicianId: string): Promise<ServiceProfile>;
  replaceSkills(
    tx: Transaction,
    at: TechnicianVersion,
    skillIds: readonly string[],
  ): Promise<number>;
  replaceEquipment(
    tx: Transaction,
    at: TechnicianVersion,
    codes: readonly string[],
  ): Promise<number>;
  replacePreferences(
    tx: Transaction,
    at: TechnicianVersion,
    codes: readonly string[],
  ): Promise<number>;
  replaceMinimumTickets(
    tx: Transaction,
    at: TechnicianVersion,
    tradeIds: readonly (string | null)[],
  ): Promise<number>;
  replaceAvailability(
    tx: Transaction,
    at: TechnicianVersion,
    windows: readonly AvailabilityWindow[],
  ): Promise<number>;
  recordTraining(tx: Transaction, input: NewTrainingRecord): Promise<TrainingRecord>;
  recordBackgroundCheck(tx: Transaction, input: NewBackgroundCheck): Promise<BackgroundCheck>;
}

// credential ------------------------------------------------------------------------------------

export interface Credential {
  readonly id: string;
  readonly contractorId: string;
  /** Null when the contractor itself holds the credential (decision D-6). */
  readonly technicianId: string | null;
  readonly kind: CredentialKind;
  readonly credentialCode: string;
  readonly status: CredentialStatus;
  readonly statusChangedAt: Date;
  readonly submittedAt: Date;
  readonly issuedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly decidedAt: Date | null;
  readonly decidedByUserId: string | null;
  readonly decisionReasonCode: string | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface LicenseDetail {
  readonly licenseNumber: string;
  readonly issuingAuthority: string;
  readonly jurisdiction: string;
  readonly tradeId: string | null;
}

export interface InsuranceDetail {
  readonly carrierName: string;
  readonly policyNumber: string;
  readonly effectiveAt: Date;
}

interface NewCredentialBase {
  readonly id?: string;
  readonly contractorId: string;
  readonly technicianId?: string | null;
  readonly credentialCode: string;
  readonly submittedAt: Date;
  readonly issuedAt?: Date | null;
  readonly expiresAt?: Date | null;
}

export type NewCredential =
  | (NewCredentialBase & { readonly kind: 'LICENSE'; readonly license: LicenseDetail })
  | (NewCredentialBase & { readonly kind: 'INSURANCE'; readonly insurance: InsuranceDetail })
  | (NewCredentialBase & { readonly kind: 'OTHER' });

export interface CredentialState {
  readonly id: string;
  readonly status: CredentialStatus;
  readonly decidedAt: Date | null;
  readonly decidedByUserId: string | null;
  readonly decisionReasonCode: string | null;
  readonly version: number;
}

export interface EvidenceObject {
  readonly id: string;
  readonly ownerDomain: string;
  readonly ownerEntityType: string;
  readonly ownerEntityId: string;
  readonly bucket: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum: string | null;
  readonly classification: 'RESTRICTED';
  readonly retentionPolicy: EvidenceRetentionPolicy;
  readonly deletionStatus: EvidenceDeletionStatus;
  readonly uploadedBy: string;
  readonly uploadedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly processingStatus: EvidenceProcessingStatus;
}

export interface NewEvidenceObject {
  readonly id?: string;
  readonly credentialId: string;
  readonly bucket: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum?: string | null;
  readonly uploadedBy: string;
}

export interface EvidenceUpload {
  readonly id: string;
  readonly uploadedAt: Date;
  readonly verifiedAt: Date;
}

export interface CredentialAggregate {
  readonly credential: Credential;
  readonly license: LicenseDetail | null;
  readonly insurance: InsuranceDetail | null;
  readonly evidence: readonly EvidenceObject[];
}

export interface CredentialRepository {
  createCredential(tx: Transaction, input: NewCredential): Promise<CredentialAggregate>;
  loadCredential(tx: Transaction, id: string): Promise<CredentialAggregate | undefined>;
  listCredentialsForTechnician(
    tx: Transaction,
    technicianId: string,
  ): Promise<readonly Credential[]>;
  listCredentialsForContractor(
    tx: Transaction,
    contractorId: string,
  ): Promise<readonly Credential[]>;
  saveCredential(tx: Transaction, next: CredentialState): Promise<Credential>;
  addEvidence(tx: Transaction, input: NewEvidenceObject): Promise<EvidenceObject>;
  /** Confirms an upload after `verifyUpload`: an issued link is not an upload (Constitution 23). */
  confirmEvidenceUpload(tx: Transaction, input: EvidenceUpload): Promise<EvidenceObject>;
}

// service zones ---------------------------------------------------------------------------------

export interface ServiceZone {
  readonly id: string;
  readonly contractorId: string;
  readonly technicianId: string | null;
  readonly tradeId: string | null;
  /** Home Intelligence id, by reference only. */
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
}

export type NewServiceZone = Pick<ServiceZone, 'tradeId' | 'serviceRegionId' | 'postalCode'>;

export interface ServiceZoneScope {
  readonly contractorId: string;
  readonly technicianId: string | null;
}

export interface ServiceZoneRepository {
  listZones(tx: Transaction, scope: ServiceZoneScope): Promise<readonly ServiceZone[]>;
  /** `contractorVersion` is compared and bumped, as a save does (decision D-15). */
  replaceZones(
    tx: Transaction,
    scope: ServiceZoneScope & { readonly contractorVersion: number },
    zones: readonly NewServiceZone[],
  ): Promise<{ readonly zones: readonly ServiceZone[]; readonly contractorVersion: number }>;
}

// operations ------------------------------------------------------------------------------------

export interface OperationRepository {
  /** `recorded: false` is a replay of a committed operation id (decision D-17). */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command an operation id was recorded for, to tell a replay from a mismatch. */
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
}
