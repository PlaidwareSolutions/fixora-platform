import type {
  AvailabilityWindow,
  Credential,
  ServiceZone,
  Technician,
  TechnicianAggregate,
} from '../../domain/aggregates/model.js';
import {
  type CredentialDto,
  type TechnicianDto,
  toCredentialDto,
  toTechnicianDto,
} from '../../domain/aggregates/dto.js';
import type { EligibilityResult } from '../../domain/state-machines/eligibility.js';

/**
 * The response DTOs of the command and query layer (FIX-SUP-002 decision D10; specification section
 * 8: purpose-built, never persistence entities). A technician's `user_id` is never returned (a replay
 * of a command used to return the raw `Technician`). A credential carries status and dates only: no
 * licence number, policy number, decider, reason beyond its code or object key (specification
 * section 18). Property names are snake_case, as every response of the API.
 */

export interface TechnicianView extends TechnicianDto {
  readonly service_profile_approved: boolean;
}

export const toTechnicianView = (
  technician: Technician,
  profileApproved: boolean,
): TechnicianView =>
  Object.freeze({ ...toTechnicianDto(technician), service_profile_approved: profileApproved });

export const toTechnicianViewOf = (aggregate: TechnicianAggregate): TechnicianView =>
  toTechnicianView(
    aggregate.technician,
    aggregate.serviceProfile !== null && aggregate.serviceProfile.approvedAt !== null,
  );

export interface TechniciansResponse {
  readonly contractor_id: string;
  readonly technicians: readonly TechnicianView[];
  /** The id to pass as `after` for the next page; null when this was the last page. */
  readonly next_after: string | null;
}

/** One page of a contractor's technicians; `service_profile_approved` is read per row by the caller. */
export const toTechniciansResponse = (
  contractorId: string,
  technicians: readonly TechnicianView[],
  nextAfter: string | null,
): TechniciansResponse =>
  Object.freeze({
    contractor_id: contractorId,
    technicians: Object.freeze([...technicians]),
    next_after: nextAfter,
  });

/** One open slot a technician-role member could claim: no status, no person, nothing else. */
export interface ClaimableTechnicianView {
  readonly id: string;
  readonly version: number;
  readonly created_at: string;
}

export interface ClaimableTechniciansResponse {
  readonly contractor_id: string;
  readonly technicians: readonly ClaimableTechnicianView[];
}

/** The claimable slots of a contractor, as the repository read them (oldest first, bounded). */
export const toClaimableTechniciansResponse = (
  contractorId: string,
  slots: readonly { readonly id: string; readonly version: number; readonly createdAt: Date }[],
): ClaimableTechniciansResponse =>
  Object.freeze({
    contractor_id: contractorId,
    technicians: Object.freeze(
      slots.map((slot) =>
        Object.freeze({
          id: slot.id,
          version: slot.version,
          created_at: slot.createdAt.toISOString(),
        }),
      ),
    ),
  });

export interface SkillsResponse {
  readonly technician_id: string;
  readonly version: number;
  readonly skill_ids: readonly string[];
}

export const toSkillsResponse = (aggregate: TechnicianAggregate): SkillsResponse =>
  Object.freeze({
    technician_id: aggregate.technician.id,
    version: aggregate.technician.version,
    skill_ids: Object.freeze([...aggregate.skillIds].sort()),
  });

export interface AvailabilityResponse {
  readonly technician_id: string;
  readonly version: number;
  readonly windows: readonly { readonly starts_at: string; readonly ends_at: string }[];
}

export const toWindow = (window: AvailabilityWindow) =>
  Object.freeze({ starts_at: window.startsAt.toISOString(), ends_at: window.endsAt.toISOString() });

export const toAvailabilityResponse = (aggregate: TechnicianAggregate): AvailabilityResponse =>
  Object.freeze({
    technician_id: aggregate.technician.id,
    version: aggregate.technician.version,
    windows: Object.freeze(aggregate.availability.map(toWindow)),
  });

export interface ServiceZonesResponse {
  readonly contractor_id: string;
  readonly technician_id: string | null;
  /** The contractor's version: a zone write compares and bumps it (FIX-SUP-001 D-15). */
  readonly version: number;
  readonly zones: readonly {
    readonly trade_id: string | null;
    readonly service_region_id: string | null;
    readonly postal_code: string | null;
  }[];
}

export const toServiceZonesResponse = (
  contractorId: string,
  technicianId: string | null,
  version: number,
  zones: readonly ServiceZone[],
): ServiceZonesResponse =>
  Object.freeze({
    contractor_id: contractorId,
    technician_id: technicianId,
    version,
    zones: Object.freeze(
      zones.map((zone) =>
        Object.freeze({
          trade_id: zone.tradeId,
          service_region_id: zone.serviceRegionId,
          postal_code: zone.postalCode,
        }),
      ),
    ),
  });

export interface TradesResponse {
  readonly trades: readonly { readonly id: string; readonly trade_code: string }[];
}

/**
 * The trades Supply holds as data (FIX-CON-007). The table has no seed: the list is the founder's
 * (OD-W2-03), so an empty answer is the honest one and the caller invents nothing.
 */
export const toTradesResponse = (
  trades: readonly { readonly id: string; readonly tradeCode: string }[],
): TradesResponse =>
  Object.freeze({
    trades: Object.freeze(
      trades.map((trade) => Object.freeze({ id: trade.id, trade_code: trade.tradeCode })),
    ),
  });

export interface CredentialsResponse {
  readonly technician_id: string;
  readonly credentials: readonly CredentialDto[];
}

export const toCredentialsResponse = (
  technicianId: string,
  credentials: readonly Credential[],
): CredentialsResponse =>
  Object.freeze({
    technician_id: technicianId,
    credentials: Object.freeze(credentials.map(toCredentialDto)),
  });

export interface ContractorCredentialsResponse {
  readonly contractor_id: string;
  readonly credentials: readonly CredentialDto[];
}

/** The credentials the company itself holds (a licence, insurance, another credential): FIX-CON-005. */
export const toContractorCredentialsResponse = (
  contractorId: string,
  credentials: readonly Credential[],
): ContractorCredentialsResponse =>
  Object.freeze({
    contractor_id: contractorId,
    credentials: Object.freeze(credentials.map(toCredentialDto)),
  });

export interface EligibilityResponse {
  readonly technician_id: string;
  readonly eligible: boolean;
  readonly reason_codes: readonly string[];
  readonly policy_name: string | null;
  readonly policy_version: number | null;
}

export const toEligibilityResponse = (
  technicianId: string,
  result: EligibilityResult,
): EligibilityResponse =>
  Object.freeze({
    technician_id: technicianId,
    eligible: result.eligible,
    reason_codes: Object.freeze([...result.reasons]),
    policy_name: result.policyName,
    policy_version: result.policyVersion,
  });

export interface EvidenceUploadResponse {
  readonly evidence_id: string;
  readonly credential_id: string;
  readonly upload_url: string;
  readonly method: 'PUT';
  readonly expires_at: string;
  readonly required_headers: Readonly<Record<string, string>>;
}

export interface EvidenceStatusResponse {
  readonly evidence_id: string;
  readonly credential_id: string;
  readonly processing_status: string;
  readonly verified: boolean;
}

export interface BackgroundCheckResponse {
  readonly technician_id: string;
  readonly outcome_code: string;
  readonly occurred_at: string;
}

// contractor agreement (FIX-CON-002) ---------------------------------------------------------------

/**
 * `NOT_AVAILABLE`: no agreement version is active (OD-W3-01); nothing can be accepted. `PENDING`: a
 * version is active and this company has not accepted it. `ACCEPTED`: this company accepted the
 * active version. The wording is never part of the answer.
 */
export type AgreementStatus = 'NOT_AVAILABLE' | 'PENDING' | 'ACCEPTED';

export interface ContractorAgreementResponse {
  readonly contractor_id: string;
  readonly status: AgreementStatus;
  readonly active_version_label: string | null;
  /** The company's most recent acceptance of any version (kept as history), or `null`. */
  readonly acceptance: {
    readonly version_label: string;
    readonly accepted_at: string;
  } | null;
}

export const toAgreementResponse = (
  contractorId: string,
  activeVersionLabel: string | null,
  latest: { readonly versionLabel: string; readonly acceptedAt: Date } | undefined,
  acceptedActive: boolean,
): ContractorAgreementResponse =>
  Object.freeze({
    contractor_id: contractorId,
    status: activeVersionLabel === null ? 'NOT_AVAILABLE' : acceptedActive ? 'ACCEPTED' : 'PENDING',
    active_version_label: activeVersionLabel,
    acceptance:
      latest === undefined
        ? null
        : Object.freeze({
            version_label: latest.versionLabel,
            accepted_at: latest.acceptedAt.toISOString(),
          }),
  });
