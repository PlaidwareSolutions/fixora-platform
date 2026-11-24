/**
 * The Fulfillment composition shared by `fixora-api` and `fixora-worker` (FIX-FUL-009 decision D-1).
 *
 * `apps/api/src/composition/fulfillment.ts` and `apps/worker/src/fulfillment-composition.ts` are the SAME
 * text, held byte-identical by the guard `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`
 * (`apps/api/src/composition/fulfillment-eligibility-assembly.test.ts`), because one deployable may not
 * import another's source. Nothing here decides eligibility: the one assembly is Marketplace
 * Fulfillment's `createCandidatePool`, and this module only forwards each of its sources to the
 * provider's own facade, reader or pure rule, one read at depth 1 on the caller's decision pool
 * (ADR-0011 S2, P1, P2). It also builds the policy port over Trust & Risk's facade and the technician
 * identity port over Supply's facade, the same in both deployables.
 */
import {
  ELIGIBILITY_FRESHNESS_POLICY_NAME,
  MATCHING_POLICY_NAME,
  SCHEDULING_POLICY_NAME,
  composeFulfillmentApplication,
  createCandidatePool,
} from '@fixora/domain-marketplace-fulfillment/application';
import type {
  CandidatePoolPort,
  EligibilitySourcesPort,
  FulfillmentPolicyPort,
  TechnicianIdentityPort,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  type MarketplaceSupplyFacade,
  evaluateEligibility,
} from '@fixora/domain-marketplace-supply';
import {
  type ComplianceRequirementsReader,
  type EligibilityBlockStateReader,
  type TrustRiskFacade,
  isRequirementSet,
} from '@fixora/domain-trust-risk';
import type { HomeIntelligenceFacade } from '@fixora/domain-home-intelligence';

/**
 * Upper bound on the candidate list one assessment reads (input hygiene, not a business value); the
 * same in both deployables.
 */
export const FULFILLMENT_CANDIDATE_LIST_LIMIT = 200;

export interface CandidatePoolDeps {
  readonly supply: Pick<
    MarketplaceSupplyFacade,
    'techniciansForTrade' | 'technicianEligibilityFacts'
  >;
  readonly requirements: Pick<ComplianceRequirementsReader, 'requirementsFor'>;
  readonly blocks: Pick<EligibilityBlockStateReader, 'stateOf'>;
  /** Whether Home Intelligence knows the id as a service region (geography by route). */
  readonly regionKnown: (serviceRegionId: string) => Promise<boolean>;
  readonly clock?: () => Date;
  /** Upper bound on the candidate list (input hygiene, not a business value). */
  readonly listLimit: number;
}

/** The forwarding of each eligibility source to its provider: no branching beyond the mapping. */
export function createEligibilitySources(
  deps: Omit<CandidatePoolDeps, 'clock' | 'listLimit'>,
): EligibilitySourcesPort {
  return Object.freeze({
    tradeCandidates: (tradeCode: string, limit: number) =>
      deps.supply.techniciansForTrade(tradeCode, limit),
    technicianFacts: (technicianId: string) => deps.supply.technicianEligibilityFacts(technicianId),
    // only a published requirement set is one; any other answer is none (Trust & Risk's own test)
    requirementSet: async (technicianId: string) => {
      const answer: unknown = await deps.requirements.requirementsFor({ technicianId });
      return isRequirementSet(answer)
        ? {
            policyName: answer.policyName,
            policyVersion: answer.policyVersion,
            requiredCredentialCodes: answer.requiredCredentialCodes,
            requiredSkillIds: answer.requiredSkillIds,
          }
        : null;
    },
    blockState: async (subjects: readonly { readonly type: string; readonly id: string }[]) => {
      const { state } = await deps.blocks.stateOf({
        subjects: subjects.map((subject) => ({ type: subject.type, id: subject.id })),
      });
      return state === 'CLEAR' || state === 'BLOCKED' ? state : 'UNKNOWN';
    },
    regionKnown: (serviceRegionId: string) => deps.regionKnown(serviceRegionId),
    evaluate: (status: string, input: Parameters<EligibilitySourcesPort['evaluate']>[1]) =>
      evaluateEligibility(
        status as Parameters<typeof evaluateEligibility>[0],
        input as Parameters<typeof evaluateEligibility>[1],
      ),
  });
}

/** The candidate pool both deployables compose: Fulfillment's one assembly over the sources above. */
export function createCandidatePoolAdapter(deps: CandidatePoolDeps): CandidatePoolPort {
  return createCandidatePool(createEligibilitySources(deps), {
    listLimit: deps.listLimit,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
  });
}

/** Whether Home Intelligence knows the id as a service region (its geography query, ids only). */
export function createServiceRegionCheck(
  facade: Pick<HomeIntelligenceFacade, 'getGeographyPath'>,
): (serviceRegionId: string) => Promise<boolean> {
  return async (id) => {
    const node = await facade.getGeographyPath(id);
    return node.found && node.level === 'service_region';
  };
}

/**
 * Over Trust & Risk's facade (ADR-0011 S2, S3): `evaluatePolicy` is the one synchronous command,
 * `readDecidedPolicyValues` reads the values of the version a decision named, and `previewPolicy` is
 * the non-persisting evaluation a read uses (FIX-FUL-007 D-2; ADR-0010 PE-22).
 */
export function createFulfillmentPolicyAdapter(
  facade: Pick<TrustRiskFacade, 'evaluatePolicy' | 'readDecidedPolicyValues' | 'previewPolicy'>,
): FulfillmentPolicyPort {
  return Object.freeze({
    // FIX-FUL-007 D-2: the visit allowance previews the scheduling policy; nothing is recorded
    preview: (request: Parameters<NonNullable<FulfillmentPolicyPort['preview']>>[0]) =>
      facade.previewPolicy({
        policyName: request.policyName,
        subject: request.subject,
        scope: request.scope,
        context: request.context,
      }),
    evaluate: (request: Parameters<FulfillmentPolicyPort['evaluate']>[0]) =>
      facade.evaluatePolicy({
        policyName: request.policyName,
        subject: request.subject,
        scope: request.scope,
        context: request.context,
        operationId: request.operationId,
        actor: request.actor,
      }),
    valuesOf: async (decision: Parameters<FulfillmentPolicyPort['valuesOf']>[0]) =>
      (
        await facade.readDecidedPolicyValues({
          policyName: decision.policyName,
          policyVersion: decision.policyVersion,
        })
      ).values,
  });
}

/**
 * Who a signed-in user is as a technician (FIX-FUL-002 Part B; ADR-0011 S2, S6; lead ruling of the fix
 * round): identity resolves PER RESOURCE, so the port returns EVERY working row of the user and the
 * user a technician row belongs to. Two Supply facade reads on the decision pool, ids only. A
 * rejection propagates and the command reads it as unavailable; no row is "no technician".
 */
export function createTechnicianIdentityAdapter(
  supply: Pick<MarketplaceSupplyFacade, 'techniciansOfUser' | 'technicianAffiliation'>,
): TechnicianIdentityPort {
  return Object.freeze({
    techniciansOfUser: async (userId: string) =>
      (await supply.techniciansOfUser(userId)).map((row) => row.technicianId),
    userOfTechnician: async (technicianId: string) =>
      (await supply.technicianAffiliation(technicianId))?.userId ?? null,
  });
}

/** The policies whose decided values Fulfillment may read through Trust & Risk (the allowlist). */
export const FULFILLMENT_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  MATCHING_POLICY_NAME,
  SCHEDULING_POLICY_NAME,
  ELIGIBILITY_FRESHNESS_POLICY_NAME,
]);

export { composeFulfillmentApplication };
