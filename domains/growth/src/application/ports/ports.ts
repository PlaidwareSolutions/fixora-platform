import type { Transaction } from '@fixora/platform-database';

/**
 * The ports of Growth & Demand Orchestration (FIX-GROW-002 plan D-10; ADR-0011 S2, S4, S6, P1). Each
 * is declared here in Growth's own vocabulary and under `ports` in `manifest.yaml`; a
 * composition-root adapter in `apps/api` implements it over the provider's facade or application on
 * the decision pool. Nothing is cached: every read is current data at decision time (specification
 * invariant 2; Constitution section 24). A rejection of ANY kind means "unknown", and an unknown
 * fact suppresses the recipient (specification section 17; S6). The port graph stays acyclic (S4):
 * Growth calls Customer & Identity, Home Intelligence, Trust & Risk and Marketplace Fulfillment, and
 * none of them declares a port into Growth.
 */

// Customer & Identity: the marketing consent and the communication preference --------------------

/** What Customer & Identity answers for one person, channel and the `marketing` topic (FD-14 s. 1). */
export interface MarketingContactFacts {
  readonly consent: 'GRANTED' | 'NOT_GRANTED';
  /** The stored choice for that channel and topic; `NOT_SET` is off (OD-W7-12 placeholder). */
  readonly preference: 'ENABLED' | 'DISABLED' | 'NOT_SET';
}

/**
 * `MarketingContact` (manifest: customer-identity `GetContactFacts`, the FIX-ENG-002 read). The
 * channel is a Customer & Identity channel key (`in_app`), from the audience's communication
 * preference segment (D-11).
 */
export interface MarketingContactPort {
  readMarketingContact(userId: string, channel: string): Promise<MarketingContactFacts>;
}

// Home Intelligence: the property's service region ------------------------------------------------

export interface PropertyRegionFacts {
  /** The property's service region, `null` when it has none. */
  readonly serviceRegionId: string | null;
  /** Whether that region is open (`ListServiceRegions`); false when the property has none. */
  readonly regionOpen: boolean;
  /** An archived property is never a campaign's subject. */
  readonly archived: boolean;
}

/**
 * `PropertyServiceRegion` and `ServiceRegionStatus` (manifest: home-intelligence `GetProperty` and
 * `ListServiceRegions`). `undefined` for an unknown property; any other failure rejects.
 */
export interface PropertyRegionPort {
  readPropertyRegion(propertyId: string): Promise<PropertyRegionFacts | undefined>;
}

// Home Intelligence and Service Execution: equipment type and past service (gated) ---------------

/**
 * Equipment type and past service (OD-W9-07, founder round 27: on the allowlist, gated fail-closed
 * until counsel answers the purpose-limitation question, OD-W9-22). Declared so the shape is
 * reviewed now; NO adapter is composed and no manifest port is declared until counsel answers (no
 * provider call exists). The schema refuses a segment using either attribute
 * (`segments_attribute_gated_check`), and the audience read treats one as unknown (suppressed).
 */
export interface EquipmentAndServicePort {
  hasEquipmentType(propertyId: string, equipmentType: string): Promise<boolean>;
  hasPastService(propertyId: string, tradeId: string): Promise<boolean>;
}

// Trust & Risk: the promotional frequency policy (OD-W9-05) --------------------------------------

/** The policy name the frequency port asks Trust & Risk to evaluate (OD-W9-05; outline A-7). */
export const FREQUENCY_POLICY_NAME = 'growth.promotional-frequency';

export interface FrequencyPolicyRequest {
  readonly subject: { readonly type: 'campaign_recipient'; readonly id: string };
  /** A fresh uuid per run of the handler (ADR-0011 S3). */
  readonly operationId: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

/**
 * The frequency decision, classified by the adapter: `UNDECIDED` when Trust & Risk has no active
 * version or no declared definition (the OD-W9-05 placeholder: every recipient is suppressed with
 * "frequency policy undecided"); `DECIDED` with the version that decided. Any other failure rejects.
 */
export type FrequencyPolicyAnswer =
  | { readonly kind: 'UNDECIDED' }
  | {
      readonly kind: 'DECIDED';
      readonly decision: 'PERMIT' | 'DENY';
      readonly policyName: string;
      readonly policyVersion: number;
      readonly decisionId: string;
    };

/** `FrequencyPolicy` (manifest: trust-risk `EvaluatePolicy`, the ADR-0011 S3 allowlisted command). */
export interface FrequencyPolicyPort {
  evaluateFrequency(request: FrequencyPolicyRequest): Promise<FrequencyPolicyAnswer>;
}

// Customer & Identity: the staff grants re-checked at approval (D-8) -----------------------------

/**
 * `CampaignStaffGrants` (manifest: customer-identity `GetPermissions`; the FIX-PLAT-010 D-16
 * pattern): in the approval's own transaction, the approver's `campaign.approve` grant is
 * share-locked and re-read, and the proposer (the validator) must still hold `campaign.draft`
 * through an active staff role on an active account. Answered through Customer & Identity's
 * composition-root entry, never by reading identity tables here.
 */
export interface CampaignStaffGrants {
  lockApproverGrant(tx: Transaction, userId: string): Promise<boolean>;
  proposerStillEligible(tx: Transaction, userId: string): Promise<boolean>;
}

/** The ports a composition passes. */
export interface GrowthPorts {
  readonly contact: MarketingContactPort;
  readonly region: PropertyRegionPort;
  readonly frequency: FrequencyPolicyPort;
  readonly staffGrants: CampaignStaffGrants;
}

// Marketplace Fulfillment: the home of a service request, and who asked (FIX-VS-011 plan F-3, F-8) --

export interface ServiceRequestPropertyFacts {
  readonly propertyId: string;
  /** The person who asked for the service: their consent is checked too, and the id is never kept. */
  readonly requesterUserId: string;
}

/**
 * `ServiceRequestProperty` (manifest: marketplace-fulfillment `GetServiceRequest`), read only by the
 * worker's `growth.work-completed` consumer, because `WORK_COMPLETED` names the request and not the
 * home. `undefined` for an unknown request (nothing is recorded); any other failure rejects and the
 * delivery is retried. Kept apart from `GrowthPorts`: no command and no `fixora-api` path reads it.
 */
export interface ServiceRequestPropertyPort {
  readRequestFacts(serviceRequestId: string): Promise<ServiceRequestPropertyFacts | undefined>;
}

/** One person a run may consider: a user and the property the reminder would be about. */
export interface AudienceCandidate {
  readonly userId: string;
  readonly propertyId: string | null;
}

/**
 * `AudienceCandidates` (FIX-GROW-004 plan D-9): the people with a property in a service region, a
 * page at a time after a cursor (`null` for the first page; the answer's `next` is `null` on the
 * last). Declared in TypeScript ONLY: no provider operation exists (Home Intelligence lists no
 * properties by region; hand-off H-3), so it is not in the manifest and no composition on `main`
 * passes one. Without it the audience job selects nobody and pauses the run
 * (`AUDIENCE_SOURCE_UNAVAILABLE`).
 */
export interface AudienceCandidatesPort {
  listCandidates(request: {
    readonly serviceRegionId: string;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ readonly candidates: readonly AudienceCandidate[]; readonly next: string | null }>;
}
