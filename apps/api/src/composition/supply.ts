import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { HomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import {
  type DeciderScopePort,
  type EligibilityBlockPort,
  type EligibilityRequirementsPort,
  type EvidenceLimits,
  type ServiceAreaPort,
  type StepGatePort,
  type SupplyApplication,
  type SupplyApplicationOptions,
  type TechnicianServiceArea,
  createSupplyApplication,
  refusingBackgroundCheckPort,
} from '@fixora/domain-marketplace-supply/application';
import {
  type ComplianceRequirementsReader,
  type EligibilityBlockStateReader,
  type TrustRiskFacade,
  isRequirementSet,
} from '@fixora/domain-trust-risk';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import type { ServiceAreaTimeZoneReader } from '../routes/supply.js';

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
 * identifiers only. Supply declares the five step policies as structure (`supply-policy-definitions.ts`,
 * OD-W3-10); with no active version of a step's policy the command reads the gate as undetermined.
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
 * Over Trust & Risk's requirement-set reader (FIX-RISK-013 D-5, D-6, D-10): the requirement set
 * arrives as data from the versioned technician compliance policy, with the policy name and version
 * of the decision Trust & Risk recorded. Only a published `REQUIREMENT_SET` becomes
 * `EligibilityRequirements`; every other answer, a rejection and a malformed answer included, is
 * `null`, which Supply's pure check turns into `NO_ACTIVE_REQUIREMENTS` (not eligible). With no active
 * policy there is no set, so the answer is `null`: nothing ever passes without one. Supply reads no
 * `risk` table. `fixora-worker` composes the same mapping (`apps/worker/src/supply-requirements.ts`).
 */
export function createRequirementsAdapter(
  reader: Pick<ComplianceRequirementsReader, 'requirementsFor'>,
): EligibilityRequirementsPort {
  return Object.freeze({
    async requirementsFor(subject: Parameters<EligibilityRequirementsPort['requirementsFor']>[0]) {
      try {
        const answer: unknown = await reader.requirementsFor({
          technicianId: subject.technicianId,
        });
        if (!isRequirementSet(answer)) return null;
        return Object.freeze({
          policyName: answer.policyName,
          policyVersion: answer.policyVersion,
          requiredCredentialCodes: Object.freeze([...answer.requiredCredentialCodes]),
          requiredSkillIds: Object.freeze([...answer.requiredSkillIds]),
        });
      } catch {
        return null;
      }
    },
  });
}

/**
 * Over Trust & Risk's eligibility block reader (FIX-RISK-010 D-9, D-14): a technician is blocked
 * when an `ACTIVE` block names the technician or its contractor, so both subjects are asked in one
 * read. The answer maps one to one onto the port: only `CLEAR` is clear, `BLOCKED` and `UNKNOWN`
 * stay what they are, and a rejection (the reader never throws, but a test double might) is
 * `UNKNOWN`, never `CLEAR`. Supply reads no `risk` table: the reader is Trust & Risk's own
 * operation. `fixora-worker` composes the same mapping (`apps/worker/src/supply-blocks.ts`).
 */
export function createEligibilityBlockAdapter(
  reader: Pick<EligibilityBlockStateReader, 'stateOf'>,
): EligibilityBlockPort {
  return Object.freeze({
    async blockStateOf(subject: Parameters<EligibilityBlockPort['blockStateOf']>[0]) {
      try {
        const { state } = await reader.stateOf({
          subjects: [
            { type: 'technician', id: subject.technicianId },
            { type: 'contractor', id: subject.contractorId },
          ],
        });
        return state === 'CLEAR' || state === 'BLOCKED' ? state : ('UNKNOWN' as const);
      } catch {
        return 'UNKNOWN' as const;
      }
    },
  });
}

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

/**
 * Over Home Intelligence's own `ListMarkets` (each market's IANA `time_zone`, its regions and their ZIP
 * codes), one read per call and none for a technician with no place. Composed for the route, so Supply
 * declares no port and reads no other domain (ADR-0011 R1). A region has its market's zone; a ZIP code
 * has the zone of the region that covers it. A region and a ZIP code of one zone row count separately,
 * because Supply's coverage rule matches on either. A place Home Intelligence does not know leaves
 * `timeZone` null: nothing is guessed from the others. A failed read rejects.
 */
export function createServiceAreaTimeZoneReader(home: {
  readonly listMarkets: () => Promise<{
    readonly markets: readonly {
      readonly time_zone: string;
      readonly service_regions: readonly {
        readonly service_region_id: string;
        readonly postal_codes: readonly string[];
      }[];
    }[];
  }>;
}): ServiceAreaTimeZoneReader {
  return async (area) => {
    if (area.serviceRegionIds.length === 0 && area.postalCodes.length === 0) {
      return Object.freeze({ timeZone: null, timeZones: Object.freeze([]) });
    }
    const byRegion = new Map<string, string>();
    const byPostalCode = new Map<string, string>();
    for (const market of (await home.listMarkets()).markets) {
      for (const region of market.service_regions) {
        byRegion.set(region.service_region_id, market.time_zone);
        for (const code of region.postal_codes) byPostalCode.set(code, market.time_zone);
      }
    }
    const found = [
      ...area.serviceRegionIds.map((id) => byRegion.get(id)),
      ...area.postalCodes.map((code) => byPostalCode.get(code)),
    ];
    const timeZones = [...new Set(found.filter((zone) => zone !== undefined))].sort();
    const [only] = timeZones;
    const settled = timeZones.length === 1 && !found.includes(undefined);
    return Object.freeze({
      timeZone: settled && only !== undefined ? only : null,
      timeZones: Object.freeze(timeZones),
    });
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
  /** The requirement set over Trust & Risk's reader (FIX-RISK-013 D-10); no placeholder is composed. */
  readonly requirements: EligibilityRequirementsPort;
  /** The eligibility block feed over Trust & Risk's reader (FIX-RISK-010 D-9). */
  readonly blocks: EligibilityBlockPort;
  /** The process outbox the Supply commands append their canonical events through (FIX-SUP-004 D-13). */
  readonly outbox: Outbox;
  /** Composed only where a deployment wires the storage section (FIX-DIAG-002 D-17 pattern). */
  readonly objectStore?: ObjectStore;
  /** The credential document limits (OD-SUP-002-01); absent or `null` refuses every upload request. */
  readonly evidenceLimits?: EvidenceLimits | null;
  /**
   * The active contractor-agreement version source (OD-W3-01). Absent, no version is active and
   * every acceptance is refused (FIX-CON-002 D-5). The bootstrap passes
   * `interimAgreementVersion(APP_ENV)`, so production always reads as not available.
   */
  readonly agreementVersion?: () => string | null;
}

/**
 * The interim contractor-agreement version (founder round 16; the owner reviewed the wording in
 * `docs/01-business/founder-decisions/contractor-agreement-interim-2026-11.md` and merged it as
 * pull request #328). Active in Development, Staging and tests only; production reads null, so the
 * agreement stays not available there and no real contractor can be offered interim wording.
 * Counsel's wording supersedes this label as the next governed version.
 */
export const INTERIM_AGREEMENT_VERSION = 'INTERIM-2026-11';

/** The version the environment serves: the interim label everywhere except production. */
export function interimAgreementVersion(appEnv: AppEnvironment): string | null {
  return appEnv === 'production' ? null : INTERIM_AGREEMENT_VERSION;
}

/**
 * The options the production composition passes: no test-only clock or audit writer. The
 * background-check provider and the evidence limits are the placeholders of OD-W3-04 and
 * OD-SUP-002-01: each fails closed. The requirement set and the block feed are Trust & Risk's readers.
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
    requirements: deps.requirements,
    blocks: deps.blocks,
    serviceArea: deps.serviceArea,
    outbox: deps.outbox,
    backgroundCheck: refusingBackgroundCheckPort,
    evidenceLimits: deps.evidenceLimits ?? null,
    // OD-W3-01: counsel's wording is still pending; outside production the round-16 interim
    // version is served when the bootstrap passes it, and with no source every acceptance is
    // refused and the agreement reads as not available (FIX-CON-002 D-5)
    agreementVersion: deps.agreementVersion ?? (() => null),
    ...(deps.objectStore === undefined ? {} : { objectStore: deps.objectStore }),
  });
}

export function composeSupply(deps: SupplyCompositionDependencies): SupplyApplication {
  if (!isRecord(deps)) throw new TypeError('composeSupply: deps must be an object');
  return createSupplyApplication(supplyApplicationOptions(deps));
}
