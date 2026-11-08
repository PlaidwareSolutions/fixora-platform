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
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

import type { SupplyRoutesOptions } from '../routes/supply.js';

export interface SupplyPortControl {
  /** The contractors the staff decider acts for, or `'reject'`. */
  scope: readonly string[] | 'reject';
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
}): SupplyRoutesOptions & {
  readonly application: SupplyApplication;
  readonly control: SupplyPortControl;
  readonly store: ReturnType<typeof createMemoryObjectStore>;
} {
  const control: SupplyPortControl = {
    scope: [],
    gate: 'allow',
    requirements: 'none',
    block: 'CLEAR',
    area: 'COVERED',
    regions: new Set(),
    regionLookupFails: false,
    calls: { scope: 0, gate: 0, regions: 0 },
  };
  const store = createMemoryObjectStore();
  const application = createSupplyApplication({
    database: input.database,
    logger: input.logger,
    telemetry: input.telemetry,
    objectStore: store,
    evidenceLimits: { allowedContentTypes: ['application/pdf'], maxSizeBytes: 1_000_000 },
    deciderScope: {
      contractorIdsOf() {
        control.calls.scope += 1;
        return control.scope === 'reject'
          ? Promise.reject(new Error('identity unavailable'))
          : Promise.resolve(control.scope);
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
