/**
 * The Fulfillment composition shared by `fixora-api` and `fixora-worker` (FIX-FUL-009 decision D-1 and
 * review M1).
 *
 * `apps/api/src/composition/fulfillment.ts` and `apps/worker/src/fulfillment-composition.ts` are the SAME
 * text, held byte-identical by the architecture rule `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`
 * (`tests/architecture`), because one deployable may not import another's source. It holds the whole
 * WIRING of Fulfillment's three outside ports: which pool each provider reads (the decision pool the
 * caller passes, ADR-0011 P1), how each provider is built, and the forwarding of each eligibility
 * source to its provider's own facade or reader, one read at depth 1 (ADR-0011 S2, P2). It decides
 * nothing: the one assembly is Marketplace Fulfillment's `createCandidatePool`, and every rule stays
 * with its owner (Supply's coverage and eligibility, Trust & Risk's requirement set and block state,
 * Home Intelligence's geography, Customer & Identity's property access).
 */
import {
  BOOKING_BLOCKS_POLICY_NAME,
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
  RegionTimeZonePort,
  TechnicianIdentityPort,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  type CustomerIdentityFacade,
  createCustomerIdentityFacade,
} from '@fixora/domain-customer-identity';
import {
  type HomeIntelligenceFacade,
  createHomeIntelligenceFacade,
} from '@fixora/domain-home-intelligence';
import {
  type MarketplaceSupplyFacade,
  createMarketplaceSupplyFacade,
} from '@fixora/domain-marketplace-supply';
import {
  type ComplianceRequirementsReader,
  type DeclaredPolicies,
  type EligibilityBlockStateReader,
  type TrustRiskFacade,
  createComplianceRequirementsReader,
  createEligibilityBlockStateReader,
  createTrustRiskFacade,
  isRequirementSet,
} from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';
import type { Logger, Telemetry } from '@fixora/platform-observability';

/**
 * Upper bound on the candidate list one assessment reads (input hygiene, not a business value); the
 * same in both deployables.
 */
export const FULFILLMENT_CANDIDATE_LIST_LIMIT = 200;

export interface CandidatePoolDeps {
  readonly supply: Pick<
    MarketplaceSupplyFacade,
    | 'techniciansForTrade'
    | 'technicianMatchingFacts'
    | 'evaluateTechnicianEligibility'
    | 'technicianAffiliation'
  >;
  readonly identity: Pick<CustomerIdentityFacade, 'getPropertyAccess'>;
  readonly requirements: Pick<ComplianceRequirementsReader, 'requirementsFor'>;
  readonly blocks: Pick<EligibilityBlockStateReader, 'stateOf'>;
  /** Whether Home Intelligence knows the id as a service region (geography by route). */
  readonly regionKnown: (serviceRegionId: string) => Promise<boolean>;
  readonly clock?: () => Date;
  /** Upper bound on the candidate list (input hygiene, not a business value). */
  readonly listLimit: number;
}

/** The forwarding of each eligibility source to its provider: one call each, no rule of its own. */
export function createEligibilitySources(
  deps: Omit<CandidatePoolDeps, 'clock' | 'listLimit'>,
): EligibilitySourcesPort {
  return Object.freeze({
    tradeCandidates: (tradeCode: string, limit: number) =>
      deps.supply.techniciansForTrade(tradeCode, limit),
    technicianFacts: (
      technicianId: string,
      area: Parameters<EligibilitySourcesPort['technicianFacts']>[1],
    ) => deps.supply.technicianMatchingFacts(technicianId, area),
    // only a published requirement set is one; any other answer is none (Trust & Risk's own test), and
    // the reader's "could not read" answer is a rejection, so the job's mode can retry it (second
    // review item 2); the assembly reads a rejection as "none" for every other caller
    requirementSet: async (technicianId: string) => {
      const answer: unknown = await deps.requirements.requirementsFor({ technicianId });
      if (isRecord(answer) && answer.reason === 'POLICY_UNAVAILABLE') {
        throw new Error('the requirement set could not be read');
      }
      return isRequirementSet(answer)
        ? {
            policyName: answer.policyName,
            policyVersion: answer.policyVersion,
            requiredCredentialCodes: answer.requiredCredentialCodes,
            requiredSkillIds: answer.requiredSkillIds,
          }
        : null;
    },
    blockState: async (technicianId: string, contractorId: string) =>
      (
        await deps.blocks.stateOf({
          subjects: [
            { type: 'technician', id: technicianId },
            { type: 'contractor', id: contractorId },
          ],
        })
      ).state,
    regionKnown: (serviceRegionId: string) => deps.regionKnown(serviceRegionId),
    userOfTechnician: async (technicianId: string) =>
      (await deps.supply.technicianAffiliation(technicianId))?.userId ?? null,
    propertyIdsOfUser: async (userId: string) =>
      (await deps.identity.getPropertyAccess(userId)).propertyIds,
    evaluate: (technicianId: string, outside: Parameters<EligibilitySourcesPort['evaluate']>[1]) =>
      deps.supply.evaluateTechnicianEligibility(technicianId, outside),
  });
}

/** The candidate pool: Fulfillment's one assembly over the sources above. */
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

export interface FulfillmentPortsDeps {
  /**
   * The DECISION pool (ADR-0011 P1): a command or a job holds a transaction of the main pool while it
   * asks these ports, so every provider is built here over this handle and no other.
   */
  readonly decisionDatabase: Database;
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly serviceVersion: string;
  /** The assembly's clock; the system clock by default (a test passes its own). */
  readonly clock?: () => Date;
  /** Trust & Risk's evaluation clock; the system clock by default (a test passes its own). */
  readonly riskClock?: () => Date;
}

export interface FulfillmentPorts {
  readonly pool: CandidatePoolPort;
  readonly policy: FulfillmentPolicyPort;
  readonly technicians: TechnicianIdentityPort;
}

/**
 * The three outside ports of Fulfillment, wired the same way in both deployables: Supply's facade,
 * Trust & Risk's requirement reader, block reader and facade (with the decided-values allowlist), Home
 * Intelligence's facade and Customer & Identity's, every one over `decisionDatabase`.
 */
export function composeFulfillmentPorts(deps: FulfillmentPortsDeps): FulfillmentPorts {
  const database = deps.decisionDatabase;
  const riskClock = deps.riskClock === undefined ? {} : { clock: deps.riskClock };
  const supply = createMarketplaceSupplyFacade({ database });
  return Object.freeze({
    pool: createCandidatePoolAdapter({
      supply,
      identity: createCustomerIdentityFacade({ database }),
      requirements: createComplianceRequirementsReader({
        database,
        declared: deps.declared,
        logger: deps.logger,
        telemetry: deps.telemetry,
        serviceVersion: deps.serviceVersion,
        ...riskClock,
      }),
      blocks: createEligibilityBlockStateReader({ database, logger: deps.logger }),
      regionKnown: createServiceRegionCheck(createHomeIntelligenceFacade({ database })),
      listLimit: FULFILLMENT_CANDIDATE_LIST_LIMIT,
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    }),
    policy: createFulfillmentPolicyAdapter(
      createTrustRiskFacade({
        database,
        declared: deps.declared,
        logger: deps.logger,
        telemetry: deps.telemetry,
        serviceVersion: deps.serviceVersion,
        decidedValuesPolicies: FULFILLMENT_DECIDED_VALUE_POLICIES,
        ...riskClock,
      }),
    ),
    technicians: createTechnicianIdentityAdapter(supply),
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
 * booking `FULFILLMENT_PORT_UNAVAILABLE`; never a default zone. Wired by `fixora-api` only (no job reads
 * it), over Home Intelligence composed on the decision pool, because the create command reads it inside
 * its request transaction (ADR-0011 P1); kept here so the composition stays one module.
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
