/**
 * The eligibility sources (FIX-FUL-009 decision D-1 and review M2/M3; ADR-0011 S2, S6, P1, P2 and its
 * Wave 4 amendment). The ONE assembly of cross-domain eligibility for Fulfillment (`createCandidatePool`,
 * `application/commands/candidate-assembly.ts`) reads the other domains only through these sources,
 * each one read at depth 1 that a composition root forwards to the provider's own facade or reader.
 * Every rule stays with its owner: Supply answers its own coverage rule and its own eligibility rule
 * (reasons in Supply's vocabulary, opaque codes here), Trust & Risk its requirement set and block state,
 * Home Intelligence whether a region exists, Customer & Identity which homes a person may access. The
 * manifest declares each source as a port (`domains/marketplace-fulfillment/manifest.yaml`, `ports`).
 *
 * A source that rejects or answers outside these shapes is read as "not eligible", never as a pass; one
 * of the independence reads makes the assessment reject, so the caller answers "unavailable".
 */
import type { TimeSpan } from './candidate-pool.js';

/** Port `TradeCandidates` (Supply `ListEligibleTechnicians`): a superset list for a trade code. */
export interface TradeCandidateList {
  readonly tradeId: string;
  readonly skillIds: readonly string[];
  readonly technicianIds: readonly string[];
}

/** The area the coverage answer is asked for: the request's, for the request's trade. */
export interface MatchingArea {
  readonly tradeId: string;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
}

/**
 * Port `TechnicianMatchingFacts` (Supply `GetTechnicianEligibility`): ids, skills, declared availability
 * and Supply's own coverage answer for the area: `POSTAL_CODE` (covered), `SERVICE_REGION` (covered if
 * Home Intelligence knows the region), `NONE`; anything else is unknown.
 */
export interface TechnicianMatchingFacts {
  readonly technicianId: string;
  readonly contractorId: string;
  readonly skillIds: readonly string[];
  readonly availability: readonly TimeSpan[];
  readonly coverage: string;
}

export interface RequirementSet {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly requiredCredentialCodes: readonly string[];
  readonly requiredSkillIds: readonly string[];
}

export type BlockState = 'CLEAR' | 'BLOCKED' | 'UNKNOWN';
export type ServiceAreaAnswer = 'COVERED' | 'NOT_COVERED' | 'UNKNOWN';

/** What Supply's rule is told from outside Supply (read by the assembly, never by Supply). */
export interface OutsideEligibilityInputs {
  readonly requirements: RequirementSet | null;
  readonly blockState: BlockState;
  readonly serviceArea: ServiceAreaAnswer;
  readonly now: Date;
}

export interface EligibilitySourcesPort {
  /** Port `TradeCandidates`; `null` for a trade the source does not hold. */
  tradeCandidates(tradeCode: string, limit: number): Promise<TradeCandidateList | null>;
  /** Port `TechnicianMatchingFacts`; `null` for an unknown technician. */
  technicianFacts(
    technicianId: string,
    area: MatchingArea,
  ): Promise<TechnicianMatchingFacts | null>;
  /** Port `ComplianceRequirements` (Trust & Risk `GetComplianceRequirements`); `null` when none is usable. */
  requirementSet(technicianId: string): Promise<RequirementSet | null>;
  /** Port `EligibilityBlockState` (Trust & Risk `GetEligibilityBlockState`): technician and contractor together. */
  blockState(technicianId: string, contractorId: string): Promise<string>;
  /** Port `ServiceRegion` (Home Intelligence `GetGeographyPath`): whether the id is a known service region. */
  regionKnown(serviceRegionId: string): Promise<boolean>;
  /** Port `TechnicianAffiliation` (Supply `GetTechnician`): the row's user, `null` while it has none. */
  userOfTechnician(technicianId: string): Promise<string | null>;
  /**
   * Port `PropertyAccess` (Customer & Identity `GetPropertyAccess`): the properties the user may access
   * now, as an owner or member of the household holding them; the fact Service Execution reads for the
   * same rule (OD-SVC-003-04 option D). A rejection is "unavailable", never "no property".
   */
  propertyIdsOfUser(userId: string): Promise<readonly string[]>;
  /**
   * Port `TechnicianEligibility` (Supply `GetTechnicianEligibility`): Supply's own rule over its own rows
   * and the outside inputs; the reasons are Supply's codes, opaque here. `null` for an unknown technician.
   */
  evaluate(
    technicianId: string,
    outside: OutsideEligibilityInputs,
  ): Promise<{ readonly reasons: readonly string[] } | null>;
}
