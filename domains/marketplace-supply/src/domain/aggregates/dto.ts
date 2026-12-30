import type { Contractor, Credential, Technician } from './model.js';
import type {
  CredentialKind,
  CredentialStatus,
  TechnicianStatus,
} from '../value-objects/vocabulary.js';

/**
 * The DTOs of `contracts/public.ts` (FIX-SUP-001; specification section 8: purpose-built, never
 * persistence entities). Credential data is restricted (section 18), so the credential DTO carries
 * status and dates and no licence number, policy number, decider or evidence key.
 */

export interface ContractorDto {
  readonly id: string;
  readonly legal_name: string;
  readonly version: number;
}

export interface TechnicianDto {
  readonly id: string;
  readonly contractor_id: string;
  readonly status: TechnicianStatus;
  readonly status_changed_at: string;
  /** When the company made the place by an invitation. Not a person's day: who starts first gets the oldest. */
  readonly created_at: string;
  readonly version: number;
}

export interface CredentialDto {
  readonly id: string;
  readonly contractor_id: string;
  readonly technician_id: string | null;
  readonly kind: CredentialKind;
  readonly credential_code: string;
  readonly status: CredentialStatus;
  readonly expires_at: string | null;
  readonly decision_reason_code: string | null;
  readonly version: number;
}

export const toContractorDto = (value: Contractor): ContractorDto =>
  Object.freeze({ id: value.id, legal_name: value.legalName, version: value.version });

export const toTechnicianDto = (value: Technician): TechnicianDto =>
  Object.freeze({
    id: value.id,
    contractor_id: value.contractorId,
    status: value.status,
    status_changed_at: value.statusChangedAt.toISOString(),
    created_at: value.createdAt.toISOString(),
    version: value.version,
  });

export const toCredentialDto = (value: Credential): CredentialDto =>
  Object.freeze({
    id: value.id,
    contractor_id: value.contractorId,
    technician_id: value.technicianId,
    kind: value.kind,
    credential_code: value.credentialCode,
    status: value.status,
    expires_at: value.expiresAt?.toISOString() ?? null,
    decision_reason_code: value.decisionReasonCode,
    version: value.version,
  });
