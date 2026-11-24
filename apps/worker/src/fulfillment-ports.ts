import type {
  CandidatePoolPort,
  FulfillmentPolicyPort,
  TechnicianIdentityPort,
} from '@fixora/domain-marketplace-fulfillment/application';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  type DeclaredPolicies,
  createComplianceRequirementsReader,
  createEligibilityBlockStateReader,
  createTrustRiskFacade,
} from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';

import {
  FULFILLMENT_CANDIDATE_LIST_LIMIT,
  FULFILLMENT_DECIDED_VALUE_POLICIES,
  createCandidatePoolAdapter,
  createFulfillmentPolicyAdapter,
  createServiceRegionCheck,
  createTechnicianIdentityAdapter,
} from './fulfillment-composition.js';

export interface FulfillmentPortsDeps {
  /**
   * The decision pool (ADR-0011 P1): a job holds a transaction of the worker's main pool while it asks
   * these ports, so every read runs on a pool of its own and never waits on the caller's.
   */
  readonly decisionDatabase: Database;
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly serviceVersion: string;
}

export interface FulfillmentPorts {
  readonly pool: CandidatePoolPort;
  readonly policy: FulfillmentPolicyPort;
  readonly technicians: TechnicianIdentityPort;
}

/**
 * The three outside ports of the Fulfillment worker (FIX-FUL-009 decision D-1): the same composition
 * `fixora-api` builds in its bootstrap, through the shared module `fulfillment-composition.ts`, over the
 * providers' own facades and readers on the decision pool: Supply's facts and technician identity,
 * Trust & Risk's requirement set, block state and policy facade (with the decided-values allowlist),
 * and Home Intelligence's region check. The port contract suite `fulfillment-ports.integration.test.ts`
 * runs against it with a decision pool of one connection.
 */
export function composeFulfillmentPorts(deps: FulfillmentPortsDeps): FulfillmentPorts {
  const supply = createMarketplaceSupplyFacade({ database: deps.decisionDatabase });
  return Object.freeze({
    pool: createCandidatePoolAdapter({
      supply,
      requirements: createComplianceRequirementsReader({
        database: deps.decisionDatabase,
        declared: deps.declared,
        logger: deps.logger,
        telemetry: deps.telemetry,
        serviceVersion: deps.serviceVersion,
      }),
      blocks: createEligibilityBlockStateReader({
        database: deps.decisionDatabase,
        logger: deps.logger,
      }),
      regionKnown: createServiceRegionCheck(
        createHomeIntelligenceFacade({ database: deps.decisionDatabase }),
      ),
      listLimit: FULFILLMENT_CANDIDATE_LIST_LIMIT,
    }),
    policy: createFulfillmentPolicyAdapter(
      createTrustRiskFacade({
        database: deps.decisionDatabase,
        declared: deps.declared,
        logger: deps.logger,
        telemetry: deps.telemetry,
        serviceVersion: deps.serviceVersion,
        decidedValuesPolicies: FULFILLMENT_DECIDED_VALUE_POLICIES,
      }),
    ),
    technicians: createTechnicianIdentityAdapter(supply),
  });
}
