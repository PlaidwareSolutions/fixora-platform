/**
 * Test support of the Marketplace Supply routes (FIX-SUP-002): the route options `apiRoutes` takes,
 * composed over programmable fakes of the six ports, an in-memory object store and fixed evidence
 * limits. A suite tells each port what to answer, or to reject, and reads how often it was asked.
 * Test-only: excluded from the build and never composed by a bootstrap.
 */
import {
  type EligibilityBlockPort,
  type EligibilityRequirementsPort,
  type BackgroundCheckReading,
  type ServiceAreaPort,
  type StepGatePort,
  type SupplyApplication,
  createFakeBackgroundCheckPort,
  createSupplyApplication,
} from '@fixora/domain-marketplace-supply/application';
import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

import type { Outbox } from '@fixora/platform-outbox';
import { createDeciderScopeAdapter } from '../composition/supply.js';
import type { ServiceRegionOption, SupplyRoutesOptions } from '../routes/supply.js';

export interface SupplyPortControl {
  /**
   * The contractors the decider acts for: `'real'` reads the Customer & Identity facade (the
   * production adapter) on the decision pool; a list or `'reject'` replaces it.
   */
  scope: readonly string[] | 'reject' | 'real';
  /** `'real'` (FIX-SUP-005): the production adapter over the real Trust & Risk policy machinery. */
  gate: 'allow' | 'deny' | 'review' | 'reject' | 'real';
  /** `'real'`: the production adapter over the versioned technician compliance policy. */
  requirements: 'none' | 'real' | { codes: readonly string[] };
  /** `'real'`: the production adapter over Trust & Risk's block feed. */
  block: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | 'reject' | 'real';
  area: 'COVERED' | 'NOT_COVERED' | 'UNKNOWN' | 'reject';
  /** Service regions `regionExists` knows. */
  regions: Set<string>;
  regionLookupFails: boolean;
  /** G-TECH-020-3: the read of the markets' time zones fails. */
  timeZonesFail: boolean;
  /** FIX-CON-007: the regions with their ZIP coverage that `listServiceRegions` answers. */
  regionOptions: ServiceRegionOption[];
  /** FIX-SUP-005: what the background-check provider fake answers, by `providerKey/providerReference`. */
  readonly backgroundChecks: Record<string, BackgroundCheckReading>;
  /** FIX-SUP-005: the object store fails when asked to sign an upload, or to inspect an object. */
  store: 'ok' | 'sign' | 'inspect';
  /** FIX-CON-002: the active agreement version label a suite pretends counsel adopted; `null` is none. */
  agreement: string | null;
  readonly calls: { scope: number; gate: number; regions: number };
}

/**
 * FIX-SUP-005: the production adapters of the ports Trust & Risk answers, built over the real
 * readers, so a suite can switch a port to `'real'` and exercise the real policy machinery. The
 * background-check provider and the evidence store stay the programmable fakes.
 */
export interface RealSupplyPorts {
  readonly stepGate: StepGatePort;
  readonly requirements: EligibilityRequirementsPort;
  readonly blocks: EligibilityBlockPort;
  readonly serviceArea?: ServiceAreaPort;
}

export function supplyRoutesForTests(input: {
  readonly real?: RealSupplyPorts;
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The Customer & Identity facade on the decision pool, for the real scope adapter. */
  readonly identity: Pick<CustomerIdentityFacade, 'getOrganizationMemberships'>;
  /** The process outbox the Supply commands append their events through (FIX-SUP-004 D-13). */
  readonly outbox: Outbox;
  /** G-TECH-020-3: the production reader over the real Home Intelligence. */
  readonly serviceAreaTimeZones: SupplyRoutesOptions['serviceAreaTimeZones'];
  /** FIX-PROD-004: another file store behind the same controls; the in-memory one when absent. */
  readonly files?: ObjectStore;
}): SupplyRoutesOptions & {
  readonly application: SupplyApplication;
  readonly control: SupplyPortControl;
  readonly store: ReturnType<typeof createMemoryObjectStore>;
} {
  const control: SupplyPortControl = {
    scope: 'real',
    gate: 'allow',
    requirements: 'none',
    block: 'CLEAR',
    area: 'COVERED',
    regions: new Set(),
    regionOptions: [],
    regionLookupFails: false,
    timeZonesFail: false,
    backgroundChecks: {},
    store: 'ok',
    agreement: null,
    calls: { scope: 0, gate: 0, regions: 0 },
  };
  const store = createMemoryObjectStore();
  const files: ObjectStore = input.files ?? store;
  const realPorts = (): RealSupplyPorts => {
    if (input.real === undefined) throw new Error('this suite composed no real Supply ports');
    return input.real;
  };
  const real = createDeciderScopeAdapter(input.identity);
  const application = createSupplyApplication({
    database: input.database,
    logger: input.logger,
    telemetry: input.telemetry,
    outbox: input.outbox,
    objectStore: {
      bucket: files.bucket,
      signUpload(request) {
        if (control.store === 'sign') throw new Error('storage unavailable');
        return files.signUpload(request);
      },
      signRead: (request) => files.signRead(request),
      inspect(key, context) {
        if (control.store === 'inspect') return Promise.reject(new Error('storage unavailable'));
        return files.inspect(key, context);
      },
      delete: (key, context) => files.delete(key, context),
    },
    agreementVersion: () => control.agreement,
    evidenceLimits: { allowedContentTypes: ['application/pdf'], maxSizeBytes: 1_000_000 },
    deciderScope: {
      contractorIdsOf(userId) {
        control.calls.scope += 1;
        if (control.scope === 'reject') return Promise.reject(new Error('identity unavailable'));
        if (control.scope === 'real') return real.contractorIdsOf(userId);
        return Promise.resolve(control.scope);
      },
    },
    stepGate: {
      evaluate(request) {
        control.calls.gate += 1;
        if (control.gate === 'real') return realPorts().stepGate.evaluate(request);
        if (control.gate === 'reject') return Promise.reject(new Error('policy unavailable'));
        return Promise.resolve({
          policyName: request.policyName,
          policyVersion: 1,
          outcome: control.gate,
          reasonCodes: control.gate === 'deny' ? ['FIXTURE_DENIED'] : [],
        });
      },
    },
    requirements: {
      requirementsFor(subject) {
        if (control.requirements === 'real')
          return realPorts().requirements.requirementsFor(subject);
        return Promise.resolve(
          control.requirements === 'none'
            ? null
            : {
                policyName: 'supply.eligibility.fixture',
                policyVersion: 1,
                requiredCredentialCodes: [...control.requirements.codes],
                requiredSkillIds: [],
              },
        );
      },
    },
    blocks: {
      blockStateOf(subject) {
        if (control.block === 'real') return realPorts().blocks.blockStateOf(subject);
        return control.block === 'reject'
          ? Promise.reject(new Error('blocks unavailable'))
          : Promise.resolve(control.block);
      },
    },
    serviceArea: {
      coverageOf() {
        return control.area === 'reject'
          ? Promise.reject(new Error('geography unavailable'))
          : Promise.resolve(control.area);
      },
    },
    backgroundCheck: {
      readOutcome: (request) =>
        createFakeBackgroundCheckPort(control.backgroundChecks).readOutcome(request),
    },
  });
  return {
    application,
    control,
    store,
    listServiceRegions() {
      return control.regionLookupFails
        ? Promise.reject(new Error('geography unavailable'))
        : Promise.resolve(control.regionOptions);
    },
    serviceAreaTimeZones: (area) =>
      control.timeZonesFail
        ? Promise.reject(new Error('geography unavailable'))
        : input.serviceAreaTimeZones(area),
    regionExists(id) {
      control.calls.regions += 1;
      return control.regionLookupFails
        ? Promise.reject(new Error('geography unavailable'))
        : Promise.resolve(control.regions.has(id));
    },
  };
}
