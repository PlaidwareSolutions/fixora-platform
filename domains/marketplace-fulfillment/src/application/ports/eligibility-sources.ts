/**
 * The eligibility sources port (FIX-FUL-009 decision D-1; ADR-0011 S2, S6, P1, P2). The ONE assembly of
 * cross-domain eligibility for Fulfillment (`createCandidatePool`, `application/commands/
 * candidate-assembly.ts`) reads the other domains only through these sources, each a single read at
 * depth 1 that a composition root forwards to the provider's own facade, reader or pure rule:
 *
 * - `tradeCandidates` and `technicianFacts`: Marketplace Supply's plain facts (a superset list and one
 *   technician's own rows);
 * - `requirementSet` and `blockState`: Trust & Risk's own readers, already mapped (a requirement set
 *   that is not one is `null`; anything but `CLEAR` or `BLOCKED` is `UNKNOWN`);
 * - `regionKnown`: Home Intelligence's geography check of a service region;
 * - `evaluate`: Marketplace Supply's pure eligibility rule over the inputs the assembly built.
 *
 * Fulfillment owns the vocabulary below; the composition roots of `fixora-api` and `fixora-worker`
 * hold only the forwarding (`apps/api/src/composition/fulfillment.ts` and its identical twin
 * `apps/worker/src/fulfillment-composition.ts`, guard `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`). A source
 * that rejects or answers outside this vocabulary is read as "not eligible", never as a pass.
 */
import type { TimeSpan } from './candidate-pool.js';

/**
 * The reasons the eligibility rule answers (Marketplace Supply's `ELIGIBILITY_REASONS`, held equal by
 * the composition's type check and by `apps/api/src/composition/fulfillment.test.ts`).
 */
export const ELIGIBILITY_RULE_REASONS = Object.freeze([
  'NO_ACTIVE_REQUIREMENTS',
  'TECHNICIAN_NOT_ACTIVE',
  'CREDENTIAL_NOT_CURRENT',
  'SKILL_MISSING',
  'ELIGIBILITY_BLOCKED',
  'BLOCK_STATE_UNKNOWN',
  'OUTSIDE_SERVICE_AREA',
  'SERVICE_AREA_UNKNOWN',
] as const);
export type EligibilityRuleReason = (typeof ELIGIBILITY_RULE_REASONS)[number];

export interface TradeCandidateList {
  readonly tradeId: string;
  readonly skillIds: readonly string[];
  readonly technicianIds: readonly string[];
}

export interface TechnicianFacts {
  readonly technicianId: string;
  readonly contractorId: string;
  readonly status: string;
  readonly skillIds: readonly string[];
  readonly credentials: readonly {
    readonly credentialCode: string;
    readonly status: string;
    readonly expiresAt: Date | null;
  }[];
  readonly zones: readonly {
    readonly tradeId: string | null;
    readonly serviceRegionId: string | null;
    readonly postalCode: string | null;
  }[];
  readonly availability: readonly TimeSpan[];
}

export interface RequirementSet {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly requiredCredentialCodes: readonly string[];
  readonly requiredSkillIds: readonly string[];
}

export type BlockState = 'CLEAR' | 'BLOCKED' | 'UNKNOWN';
export type ServiceAreaAnswer = 'COVERED' | 'NOT_COVERED' | 'UNKNOWN';

export interface EligibilityRuleInput {
  readonly credentials: TechnicianFacts['credentials'];
  readonly skillIds: readonly string[];
  readonly requirements: RequirementSet | null;
  readonly blockState: BlockState;
  readonly serviceArea: ServiceAreaAnswer;
  readonly now: Date;
}

export interface EligibilitySourcesPort {
  /** The superset candidate list of a trade code; `null` for a trade the source does not hold. */
  tradeCandidates(tradeCode: string, limit: number): Promise<TradeCandidateList | null>;
  /** One technician's facts; `null` for an unknown technician. */
  technicianFacts(technicianId: string): Promise<TechnicianFacts | null>;
  /** The requirement set that applies to the technician; `null` when none is usable. */
  requirementSet(technicianId: string): Promise<RequirementSet | null>;
  /** The block state of the technician and their contractor together. */
  blockState(
    subjects: readonly { readonly type: string; readonly id: string }[],
  ): Promise<BlockState>;
  /** Whether the id is a known service region. */
  regionKnown(serviceRegionId: string): Promise<boolean>;
  /** The pure eligibility rule over the technician's status and the inputs built here. */
  evaluate(
    status: string,
    input: EligibilityRuleInput,
  ): { readonly reasons: readonly EligibilityRuleReason[] };
}
