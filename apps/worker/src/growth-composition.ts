import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  DEFAULT_GROWTH_JOB_SETTINGS,
  type GrowthPorts,
  type GrowthWorker,
  type ServiceRequestSource,
  createFrequencyPolicyAdapter,
  createGrowthWorker,
  createMarketingContactAdapter,
  createServiceRequestPropertyAdapter,
  validateGrowthJobSettings,
} from '@fixora/domain-growth/application';
import { type DeclaredPolicies, createTrustRiskFacade } from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

import type { GrowthFixtures } from './growth-fixtures.js';

/**
 * The Growth side of `fixora-worker` (FIX-GROW-004 Part A plan D-5, D-7, D-9, D-10, D-13; Part B
 * plan section 13): the six Part A consumers, the two send-outcome consumers of Part B, the two fact
 * consumers of FIX-VS-011 (OD-W9-10 A) and the two recipient jobs over the worker's outbox. The ports read on the DECISION
 * pool (ADR-0011 P1) through the providers' public facades: Customer & Identity's contact facts and
 * Trust & Risk's `evaluatePolicy` (the frequency policy, OD-W9-05: undeclared, so `UNDECIDED`).
 *
 * Two ports are refusing stubs here, and say so: the property-region read (Home Intelligence's
 * property read is its application entry, which this module may not reach beside Growth's,
 * ARCH_ROUTE_SINGLE_APPLICATION) and the staff grants (no staff command runs in the worker). A
 * refusal is read by Growth as unknown and SUPPRESSES (section 17), so a stub can only withhold a
 * message, never send one. Neither is reached on `main`: no audience-candidate source is composed
 * (D-9; no provider operation lists properties by region, hand-off H-3), so the audience job pauses
 * each running campaign with `AUDIENCE_SOURCE_UNAVAILABLE` and no recipient is created here. The
 * requirement that builds the source composes the real region adapter with it.
 *
 * The job settings are engineering constants of this deployable (no worker variable), never a
 * founder, legal or commercial value.
 */
export const GROWTH_JOB_SETTINGS = validateGrowthJobSettings(DEFAULT_GROWTH_JOB_SETTINGS);

const refusingRegion: GrowthPorts['region'] = Object.freeze({
  readPropertyRegion: () =>
    Promise.reject(new Error('the property-region read is not composed in fixora-worker (D-9)')),
});

const refusingStaffGrants: GrowthPorts['staffGrants'] = Object.freeze({
  lockApproverGrant: () => Promise.resolve(false),
  proposerStillEligible: () => Promise.resolve(false),
});

export function composeGrowthWorker(options: {
  readonly database: Database;
  readonly decisionDatabase: Database;
  readonly declared: DeclaredPolicies;
  readonly serviceVersion: string;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly outbox: Outbox;
  /** FIX-VS-011 F-3: Marketplace Fulfillment's request lookup, on the decision pool. */
  readonly serviceRequests: ServiceRequestSource;
  /**
   * FIX-PLAT-011: the non-production fixture inputs (`vs011.fixture-*`); absent (the default
   * everywhere, and always in production), the composition is the deployed one, unchanged.
   */
  readonly fixtures?: GrowthFixtures;
}): GrowthWorker {
  const identity = createCustomerIdentityFacade({ database: options.decisionDatabase });
  const trustRisk = createTrustRiskFacade({
    database: options.decisionDatabase,
    declared: options.declared,
    logger: options.logger,
    telemetry: options.telemetry,
    serviceVersion: options.serviceVersion,
  });
  return createGrowthWorker({
    database: options.database,
    logger: options.logger,
    telemetry: options.telemetry,
    outbox: options.outbox,
    ports: Object.freeze({
      contact: createMarketingContactAdapter(identity),
      region: options.fixtures?.region ?? refusingRegion,
      frequency: options.fixtures?.frequency ?? createFrequencyPolicyAdapter(trustRisk),
      staffGrants: refusingStaffGrants,
    }),
    jobs: GROWTH_JOB_SETTINGS,
    serviceRequests: createServiceRequestPropertyAdapter(options.serviceRequests),
    ...(options.fixtures === undefined
      ? {}
      : {
          audienceCandidates: options.fixtures.audienceCandidates,
          consentFreshness: options.fixtures.consentFreshness,
        }),
  });
}
