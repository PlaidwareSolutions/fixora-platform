import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { HomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import {
  type DeciderScopePort,
  type EligibilityBlockPort,
  type EligibilityRequirementsPort,
  type ServiceAreaPort,
  type StepGatePort,
  type SupplyApplication,
  type SupplyApplicationOptions,
  createSupplyApplication,
  refusingBackgroundCheckPort,
} from '@fixora/domain-marketplace-supply/application';
import type { TrustRiskFacade } from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

/**
 * The Marketplace Supply composition of `fixora-api` (FIX-SUP-002 decisions D1, D2, D5, D7). The
 * application runs over the request transaction; its ports are implemented over the Customer &
 * Identity, Trust & Risk and Home Intelligence facades on the decision pool (ADR-0011 S2, P1). One
 * module per domain, so no composition module other than the bootstrap reaches two domains'
 * application entries (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */

/** Over `getOrganizationMemberships`: every active membership, whatever its role (H-1). */
export function createDeciderScopeAdapter(
  facade: Pick<CustomerIdentityFacade, 'getOrganizationMemberships'>,
): DeciderScopePort {
  return Object.freeze({
    async contractorIdsOf(userId: string): Promise<readonly string[]> {
      return (await facade.getOrganizationMemberships(userId)).organizationIds;
    },
  });
}

/** `v3` or `3` to 3; anything else to 0, which the command reads as undetermined. */
function versionNumber(policyVersion: string): number {
  const match = /^v?([1-9][0-9]{0,8})$/.exec(policyVersion);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

/**
 * Over `evaluatePolicy` (a `kind: command` port on the ADR-0011 S3 allowlist). The context holds
 * identifiers only. Supply declares no policy, so until an owner declares one Trust & Risk refuses
 * the call (`POLICY_NOT_DECLARED`) and the command reads the gate as undetermined.
 */
export function createStepGateAdapter(
  facade: Pick<TrustRiskFacade, 'evaluatePolicy'>,
): StepGatePort {
  return Object.freeze({
    async evaluate(request: Parameters<StepGatePort['evaluate']>[0]) {
      const decision = await facade.evaluatePolicy({
        policyName: request.policyName,
        subject: { type: 'technician', id: request.technicianId },
        scope: { geography: {} },
        context: {
          technician_id: request.technicianId,
          contractor_id: request.contractorId,
          step: request.step,
        },
        operationId: request.operationId,
        actor: { type: 'user', id: request.actorUserId },
      });
      return {
        policyName: decision.policyName,
        policyVersion: versionNumber(decision.policyVersion),
        outcome: decision.outcome,
        reasonCodes: decision.reasonCodes,
      };
    },
  });
}

/**
 * OD-W3-02, FIX-RISK-013: no requirement set is read until Trust & Risk defines how one is
 * published, so the answer is `null`: nobody is eligible and nobody activates.
 */
export const NO_REQUIREMENTS: EligibilityRequirementsPort = Object.freeze({
  requirementsFor: () => Promise.resolve(null),
});

/** FIX-RISK-010: Trust & Risk has no eligibility block feed yet, so the state is unknown (a problem). */
export const UNKNOWN_BLOCK_STATE: EligibilityBlockPort = Object.freeze({
  blockStateOf: () => Promise.resolve('UNKNOWN' as const),
});

/**
 * Over `getGeographyPath` (FIX-HOME-006). A region Home Intelligence knows as a service region
 * counts; a rejection propagates and the caller reads it as unknown.
 */
export function createServiceAreaAdapter(
  facade: Pick<HomeIntelligenceFacade, 'getGeographyPath'>,
): ServiceAreaPort {
  return Object.freeze({
    async coverageOf(regionIds: readonly string[]) {
      let known = false;
      for (const id of regionIds) {
        const node = await facade.getGeographyPath(id);
        if (node.found && node.level === 'service_region') known = true;
      }
      return known ? ('COVERED' as const) : ('NOT_COVERED' as const);
    },
  });
}

/** Whether a service region exists, for the route's zone confirmation (geography by route). */
export function createRegionExists(
  facade: Pick<HomeIntelligenceFacade, 'getGeographyPath'>,
): (serviceRegionId: string) => Promise<boolean> {
  return async (id) => {
    const node = await facade.getGeographyPath(id);
    return node.found && node.level === 'service_region';
  };
}

export interface SupplyCompositionDependencies {
  /** The request pool: the queries read here, each in its own transaction. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly deciderScope: DeciderScopePort;
  readonly stepGate: StepGatePort;
  readonly serviceArea: ServiceAreaPort;
  /** Composed only where a deployment wires the storage section (FIX-DIAG-002 D-17 pattern). */
  readonly objectStore?: ObjectStore;
}

/**
 * The options the production composition passes: no test-only clock or audit writer. The
 * requirement set, the block feed, the background-check provider and the evidence limits are the
 * placeholders of OD-W3-02, FIX-RISK-010, OD-W3-04 and OD-SUP-002-01: each fails closed.
 */
export function supplyApplicationOptions(
  deps: SupplyCompositionDependencies,
): SupplyApplicationOptions {
  return Object.freeze({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    deciderScope: deps.deciderScope,
    stepGate: deps.stepGate,
    requirements: NO_REQUIREMENTS,
    blocks: UNKNOWN_BLOCK_STATE,
    serviceArea: deps.serviceArea,
    backgroundCheck: refusingBackgroundCheckPort,
    evidenceLimits: null,
    ...(deps.objectStore === undefined ? {} : { objectStore: deps.objectStore }),
  });
}

export function composeSupply(deps: SupplyCompositionDependencies): SupplyApplication {
  if (!isRecord(deps)) throw new TypeError('composeSupply: deps must be an object');
  return createSupplyApplication(supplyApplicationOptions(deps));
}
