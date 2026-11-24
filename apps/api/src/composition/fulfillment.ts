import {
  BOOKING_BLOCKS_POLICY_NAME,
  ELIGIBILITY_FRESHNESS_POLICY_NAME,
  MATCHING_POLICY_NAME,
  SCHEDULING_POLICY_NAME,
  composeFulfillmentApplication,
} from '@fixora/domain-marketplace-fulfillment/application';
import type {
  CandidateAssessment,
  CandidatePoolPort,
  FulfillmentPolicyPort,
  PoolRequest,
  RegionTimeZonePort,
  TechnicianIdentityPort,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  type EligibilityInput,
  type EligibilityReason,
  type MarketplaceSupplyFacade,
  evaluateEligibility,
} from '@fixora/domain-marketplace-supply';
import {
  type ComplianceRequirementsReader,
  type EligibilityBlockStateReader,
  type TrustRiskFacade,
  isRequirementSet,
} from '@fixora/domain-trust-risk';

/**
 * The Fulfillment composition of `fixora-api` (FIX-FUL-002 Part A; lead ruling 2026-11-10 on
 * assumption 1, ADR-0011 S2, S4, P2). This module is the ONLY place that assembles cross-domain
 * eligibility for Fulfillment: it reads Supply's plain facts (one facade call), Trust & Risk's
 * requirement set and block state (their own readers), and the request's own area, evaluates
 * Supply's pure rule over inputs it built itself, and stamps `evaluatedAt` at compute time. No
 * domain facade makes a cross-domain call for it (guard: the Supply facade scan,
 * `facade-no-cross-domain.test.ts`; and `fulfillment-eligibility-assembly.test.ts`). Every unknown is
 * a refusal: an unreadable block state, an absent requirement set, a zone that does not match.
 */

type Blocks = CandidateAssessment['finding']['blocks'][number];

/** Supply's reasons onto the six blocks of invariant 4; no reason maps to nothing. */
const BLOCK_OF: Readonly<Record<EligibilityReason, Blocks>> = {
  NO_ACTIVE_REQUIREMENTS: 'POLICY',
  TECHNICIAN_NOT_ACTIVE: 'POLICY',
  CREDENTIAL_NOT_CURRENT: 'CREDENTIAL',
  SKILL_MISSING: 'TRADE',
  ELIGIBILITY_BLOCKED: 'POLICY',
  BLOCK_STATE_UNKNOWN: 'POLICY',
  OUTSIDE_SERVICE_AREA: 'ZONE',
  SERVICE_AREA_UNKNOWN: 'ZONE',
};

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

export function createCandidatePoolAdapter(deps: CandidatePoolDeps): CandidatePoolPort {
  const clock = deps.clock ?? (() => new Date());

  async function assessWith(
    request: PoolRequest,
    technicianId: string,
    trade: { readonly tradeId: string; readonly skillIds: readonly string[] },
  ): Promise<CandidateAssessment | null> {
    const facts = await deps.supply.technicianEligibilityFacts(technicianId);
    if (facts === null) return null;

    // the requirement set and the block state are Trust & Risk's own readers; unknown is a refusal
    const answer: unknown = await deps.requirements
      .requirementsFor({ technicianId })
      .catch(() => null);
    const requirements = isRequirementSet(answer)
      ? {
          policyName: answer.policyName,
          policyVersion: answer.policyVersion,
          requiredCredentialCodes: answer.requiredCredentialCodes,
          requiredSkillIds: answer.requiredSkillIds,
        }
      : null;
    const blockState = await deps.blocks
      .stateOf({
        subjects: [
          { type: 'technician', id: technicianId },
          { type: 'contractor', id: facts.contractorId },
        ],
      })
      .then(({ state }) =>
        state === 'CLEAR' || state === 'BLOCKED' ? state : ('UNKNOWN' as const),
      )
      .catch(() => 'UNKNOWN' as const);

    // the zone must cover THIS request's area (a region the zone names, or the exact ZIP), for this
    // trade or every trade; a matched region is confirmed with Home Intelligence
    const covering = facts.zones.filter(
      (zone) =>
        (zone.tradeId === null || zone.tradeId === trade.tradeId) &&
        ((request.serviceRegionId !== null && zone.serviceRegionId === request.serviceRegionId) ||
          (request.postalCode !== null && zone.postalCode === request.postalCode)),
    );
    let serviceArea: EligibilityInput['serviceArea'] = 'NOT_COVERED';
    if (covering.length > 0) {
      const regionMatched = covering.some(
        (zone) => zone.serviceRegionId !== null && zone.serviceRegionId === request.serviceRegionId,
      );
      const zipMatched = covering.some(
        (zone) => zone.postalCode !== null && zone.postalCode === request.postalCode,
      );
      if (zipMatched) serviceArea = 'COVERED';
      else if (regionMatched) {
        serviceArea = await deps
          .regionKnown(request.serviceRegionId ?? '')
          .then((known) => (known ? ('COVERED' as const) : ('UNKNOWN' as const)))
          .catch(() => 'UNKNOWN' as const);
      }
    }

    const now = clock();
    const result = evaluateEligibility(facts.status as Parameters<typeof evaluateEligibility>[0], {
      credentials: facts.credentials.map((c) => ({
        credentialCode: c.credentialCode,
        status: c.status as never,
        expiresAt: c.expiresAt,
      })),
      skillIds: facts.skillIds,
      requirements,
      blockState,
      serviceArea,
      now,
    });
    const blocks = new Set<Blocks>(result.reasons.map((reason) => BLOCK_OF[reason]));
    if (!facts.skillIds.some((id) => trade.skillIds.includes(id))) blocks.add('TRADE');
    if (facts.availability.length === 0) blocks.add('AVAILABILITY');
    const eligible = blocks.size === 0;
    return Object.freeze({
      finding: Object.freeze({
        technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: eligible ? ('ELIGIBLE' as const) : ('INELIGIBLE' as const),
        blocks: Object.freeze([...blocks]),
        // stamped at compute time, after every read above (the freshness policy measures from here)
        evaluatedAt: clock(),
      }),
      availability: facts.availability,
    });
  }

  return Object.freeze({
    async assess(request: PoolRequest) {
      const candidates = await deps.supply.techniciansForTrade(request.tradeCode, deps.listLimit);
      if (candidates === null) return Object.freeze([]);
      const trade = { tradeId: candidates.tradeId, skillIds: candidates.skillIds };
      const assessed: CandidateAssessment[] = [];
      for (const technicianId of candidates.technicianIds) {
        const one = await assessWith(request, technicianId, trade);
        if (one !== null) assessed.push(one);
      }
      return Object.freeze(assessed);
    },
    async assessOne(request: PoolRequest, technicianId: string) {
      const candidates = await deps.supply.techniciansForTrade(request.tradeCode, 1);
      if (candidates === null) return null;
      return assessWith(request, technicianId, {
        tradeId: candidates.tradeId,
        skillIds: candidates.skillIds,
      });
    },
  });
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
 * The user's technician rows whose Supply status is exactly `ACTIVE` (FIX-TECH-006 M1, the brief's
 * proof). FIX-FUL-008 (founder round 17, GAP-1): the same proof refuses a suspended assignee on the
 * five progress commands, so the brief route and the identity port share this one function.
 */
export function activeTechnicianIdsOf(
  supply: Pick<MarketplaceSupplyFacade, 'techniciansOfUser'>,
): (userId: string) => Promise<readonly string[]> {
  return async (userId: string) =>
    (await supply.techniciansOfUser(userId))
      .filter((row) => row.status === 'ACTIVE')
      .map((row) => row.technicianId);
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
    // FIX-FUL-008 GAP-1: the brief's proof, composed once (the brief route reads the same function)
    activeTechniciansOfUser: activeTechnicianIdsOf(supply),
    userOfTechnician: async (technicianId: string) =>
      (await supply.technicianAffiliation(technicianId))?.userId ?? null,
  });
}

/**
 * FIX-TECH-020 (lead ruling; gap G-TECH-020-1; ADR-0011 S4): the zone of a service region, read from
 * Home Intelligence's own query (`ListMarkets`: each market's IANA `time_zone` and its regions), ONE
 * read per call whatever the number of regions asked. Fulfillment never reads Home Intelligence's
 * tables. A region the answer does not list is absent; a failure propagates: the technician's query
 * reads it as "unknown" (UTC is shown), and the booking rule (FIX-FUL-006) offers nothing and refuses a
 * booking `FULFILLMENT_PORT_UNAVAILABLE`; never a default zone. The compositions build it over Home
 * Intelligence composed on the decision pool, because the create command reads it inside its request
 * transaction (ADR-0011 P1).
 */
export function createRegionTimeZoneAdapter(home: {
  readonly listMarkets: () => Promise<{
    readonly markets: readonly {
      readonly time_zone: string;
      readonly service_regions: readonly { readonly service_region_id: string }[];
    }[];
  }>;
}): RegionTimeZonePort {
  return Object.freeze({
    timeZonesOf: async (serviceRegionIds: readonly string[]) => {
      const wanted = new Set(serviceRegionIds);
      const zones = new Map<string, string>();
      for (const market of (await home.listMarkets()).markets) {
        for (const region of market.service_regions) {
          if (wanted.has(region.service_region_id)) {
            zones.set(region.service_region_id, market.time_zone);
          }
        }
      }
      return zones;
    },
  });
}

/** The policies whose decided values Fulfillment may read through Trust & Risk (the allowlist). */
export const FULFILLMENT_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  MATCHING_POLICY_NAME,
  SCHEDULING_POLICY_NAME,
  ELIGIBILITY_FRESHNESS_POLICY_NAME,
  // FIX-FUL-006: the booking offer reads the blocks of the version its preview named
  BOOKING_BLOCKS_POLICY_NAME,
]);

export { composeFulfillmentApplication };
