/**
 * Test support of the Marketplace Supply routes (FIX-SUP-002): the route options `apiRoutes` takes,
 * composed over programmable fakes of the six ports, an in-memory object store and fixed evidence
 * limits. A suite tells each port what to answer, or to reject, and reads how often it was asked.
 * Test-only: excluded from the build and never composed by a bootstrap.
 */
import {
  type SupplyApplication,
  createFakeBackgroundCheckPort,
  createSupplyApplication,
} from '@fixora/domain-marketplace-supply/application';
import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

import type { Outbox } from '@fixora/platform-outbox';
import { createDeciderScopeAdapter } from '../composition/supply.js';
import type { SupplyRoutesOptions } from '../routes/supply.js';

export interface SupplyPortControl {
  /**
   * The contractors the decider acts for: `'real'` reads the Customer & Identity facade (the
   * production adapter) on the decision pool; a list or `'reject'` replaces it.
   */
  scope: readonly string[] | 'reject' | 'real';
  gate: 'allow' | 'deny' | 'review' | 'reject';
  requirements: 'none' | { codes: readonly string[] };
  block: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | 'reject';
  area: 'COVERED' | 'NOT_COVERED' | 'UNKNOWN' | 'reject';
  /** Service regions `regionExists` knows. */
  regions: Set<string>;
  regionLookupFails: boolean;
  readonly calls: { scope: number; gate: number; regions: number };
}

export function supplyRoutesForTests(input: {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The Customer & Identity facade on the decision pool, for the real scope adapter. */
  readonly identity: Pick<CustomerIdentityFacade, 'getOrganizationMemberships'>;
  /** The process outbox the Supply commands append their events through (FIX-SUP-004 D-13). */
  readonly outbox: Outbox;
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
    regionLookupFails: false,
    calls: { scope: 0, gate: 0, regions: 0 },
  };
  const store = createMemoryObjectStore();
  const real = createDeciderScopeAdapter(input.identity);
  const application = createSupplyApplication({
    database: input.database,
    logger: input.logger,
    telemetry: input.telemetry,
    outbox: input.outbox,
    objectStore: store,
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
      requirementsFor() {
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
      blockStateOf() {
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
    backgroundCheck: createFakeBackgroundCheckPort({}),
  });
  return {
    application,
    control,
    store,
    regionExists(id) {
      control.calls.regions += 1;
      return control.regionLookupFails
        ? Promise.reject(new Error('geography unavailable'))
        : Promise.resolve(control.regions.has(id));
    },
  };
}
