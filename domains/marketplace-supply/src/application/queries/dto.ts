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
import type { TechnicianStatus } from '../../domain/value-objects/vocabulary.js';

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

/** The open slot a technician-role member could claim: its id and version, nothing else. */
export interface ClaimableTechnicianView {
  readonly id: string;
  readonly version: number;
}

/** At most one slot, the oldest: the one the screen claims; how many are open is not answered. */
export interface ClaimableTechniciansResponse {
  readonly contractor_id: string;
  readonly technicians: readonly ClaimableTechnicianView[];
}

export const toClaimableTechniciansResponse = (
  contractorId: string,
  slot: { readonly id: string; readonly version: number } | undefined,
): ClaimableTechniciansResponse =>
  Object.freeze({
    contractor_id: contractorId,
    technicians: Object.freeze(
      slot === undefined ? [] : [Object.freeze({ id: slot.id, version: slot.version })],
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

/** The distinct service regions and ZIP codes of a technician's zones (server side; never a response). */
export interface TechnicianServiceArea {
  readonly serviceRegionIds: readonly string[];
  readonly postalCodes: readonly string[];
}

const distinct = (values: readonly (string | null)[]): readonly string[] =>
  Object.freeze([...new Set(values.filter((value) => value !== null))].sort());

export const toTechnicianServiceArea = (zones: readonly ServiceZone[]): TechnicianServiceArea =>
  Object.freeze({
    serviceRegionIds: distinct(zones.map((zone) => zone.serviceRegionId)),
    postalCodes: distinct(zones.map((zone) => zone.postalCode)),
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

/**
 * A skill as staff read it (FIX-SUP-006): its id, its code and the trade it belongs to. FIX-SUP-007:
 * `retired_at` is the skill's own flag (null while active); a skill of a retired trade is not offered
 * either, which the trade's own `retired_at` states.
 */
export interface SkillView {
  readonly id: string;
  readonly trade_id: string;
  readonly trade_code: string;
  readonly skill_code: string;
  readonly retired_at: string | null;
}

const instant = (value: Date | null): string | null => value?.toISOString() ?? null;

export const toSkillView = (
  skill: { readonly id: string; readonly skillCode: string; readonly retiredAt: Date | null },
  trade: { readonly id: string; readonly tradeCode: string },
): SkillView =>
  Object.freeze({
    id: skill.id,
    trade_id: trade.id,
    trade_code: trade.tradeCode,
    skill_code: skill.skillCode,
    retired_at: instant(skill.retiredAt),
  });

/**
 * A trade with its skills in code order (FIX-SUP-006): ids and opaque codes only. FIX-SUP-007: staff
 * see retired trades and skills with the instant they were retired (null while active), as history.
 */
export interface TradeView {
  readonly id: string;
  readonly trade_code: string;
  readonly retired_at: string | null;
  readonly skills: readonly {
    readonly id: string;
    readonly skill_code: string;
    readonly retired_at: string | null;
  }[];
}

export const toTradeView = (
  trade: { readonly id: string; readonly tradeCode: string; readonly retiredAt: Date | null },
  skills: readonly {
    readonly id: string;
    readonly skillCode: string;
    readonly retiredAt: Date | null;
  }[],
): TradeView =>
  Object.freeze({
    id: trade.id,
    trade_code: trade.tradeCode,
    retired_at: instant(trade.retiredAt),
    skills: Object.freeze(
      skills.map((skill) =>
        Object.freeze({
          id: skill.id,
          skill_code: skill.skillCode,
          retired_at: instant(skill.retiredAt),
        }),
      ),
    ),
  });

/** `ListTradesWithSkills`: every trade in code order, each with its skills; empty until staff create them. */
export interface TradesWithSkillsResponse {
  readonly trades: readonly TradeView[];
}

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

/**
 * The technician's own credential status (FIX-TECH-014 D-2): the account status, the credentials the
 * technician holds (not the company's) and the eligibility answer, read in one READ COMMITTED transaction (each statement sees what was committed when it ran, not one snapshot) so the three
 * agree. It states server-held states only; no window or lead time is computed for the client.
 */
export interface MyCredentialStatusResponse {
  readonly technician_id: string;
  readonly technician_status: TechnicianStatus;
  readonly credentials: readonly CredentialDto[];
  readonly eligibility: EligibilityResponse;
}

export const toMyCredentialStatusResponse = (
  technicianId: string,
  status: TechnicianStatus,
  credentials: readonly Credential[],
  result: EligibilityResult,
): MyCredentialStatusResponse =>
  Object.freeze({
    technician_id: technicianId,
    technician_status: status,
    credentials: Object.freeze(credentials.map(toCredentialDto)),
    eligibility: toEligibilityResponse(technicianId, result),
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

// the reviewer's reads (FIX-SUP-007) -------------------------------------------------------------

/**
 * One confirmed evidence document of a credential, as a reviewer is given it (FIX-SUP-007 plan D-2):
 * metadata and a short-lived signed read link. Never the object key, the bucket or the checksum.
 */
export interface CredentialEvidenceItem {
  readonly evidence_id: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly uploaded_at: string | null;
  /** A bearer link: revealed only into this response, never logged, cached or stored. */
  readonly read_url: string;
  readonly expires_at: string;
}

/**
 * The licence or policy detail the company typed, shown to the reviewer beside the document
 * (OD-SUP-007-01, founder round 31, option A). RESTRICTED: in the reviewer's evidence read only,
 * never in an audit row, a log line, an event or any other read. A field the credential's kind does
 * not carry is `null` (an `OTHER` credential: every field).
 */
export interface CredentialTypedDetail {
  readonly license_number: string | null;
  readonly issuing_authority: string | null;
  readonly jurisdiction: string | null;
  readonly carrier_name: string | null;
  readonly policy_number: string | null;
}

/** `GetCredentialEvidence`: the restricted credential view, the typed detail and the documents' links. */
export interface CredentialEvidenceResponse {
  readonly credential: CredentialDto;
  readonly typed_detail: CredentialTypedDetail;
  readonly evidence: readonly CredentialEvidenceItem[];
}

/** A technician-held credential in the review queue: the restricted view and its evidence count. */
export interface ReviewQueueCredentialView extends CredentialDto {
  readonly evidence_count: number;
}

/**
 * One row of `TechnicianActivationReviewProjection` (FIX-SUP-007 plan D-4): identifiers, closed
 * statuses, server timestamps and counts. It decides nothing: no eligibility, no priority, no age band.
 */
export interface TechnicianActivationReviewItem {
  readonly technician_id: string;
  readonly contractor_id: string;
  readonly status: TechnicianStatus;
  readonly status_changed_at: string;
  readonly version: number;
  readonly service_profile_approved: boolean;
  readonly background_check_recorded: boolean;
  readonly credentials: readonly ReviewQueueCredentialView[];
  readonly contractor_credentials_under_review: number;
}

export interface TechnicianActivationReviewResponse {
  readonly items: readonly TechnicianActivationReviewItem[];
  /** The last technician id of this page when another page exists, else null. */
  readonly next_after: string | null;
}
