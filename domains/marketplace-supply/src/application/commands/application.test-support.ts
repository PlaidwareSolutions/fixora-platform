import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  type LogSink,
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  type SupplyApplication,
  type SupplyApplicationOptions,
  createFakeBackgroundCheckPort,
  createSupplyApplication,
} from '../../contracts/application.js';
import { newId, testOutbox } from '../../infrastructure/repositories/supply.test-support.js';

/**
 * Shared support of the FIX-SUP-002 application suites (test-only: excluded from the build). A
 * `Rig` is an application over a real database with programmable ports: each port records its
 * calls and can be told to answer, or to reject, so a suite shows what happens when Identity,
 * Trust & Risk or Home Intelligence cannot answer.
 */

export const NOW = new Date('2026-11-08T12:00:00.000Z');
export const FUTURE = '2027-11-08T12:00:00.000Z';

/** The part of the in-memory store a suite uses (its `/testing` entry is imported by test files only). */
export interface TestStore extends ObjectStore {
  put(key: string, object: { readonly contentType: string; readonly sizeBytes: number }): void;
  readonly issued: () => readonly { readonly method: 'PUT' | 'GET'; readonly key: string }[];
}

export interface PortControl {
  scope: readonly string[] | 'reject';
  gate: 'allow' | 'deny' | 'review' | 'reject' | 'wrong-policy' | 'bad-version';
  requirements: 'none' | 'reject' | { codes: readonly string[]; skillIds?: readonly string[] };
  block: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | 'reject';
  area: 'COVERED' | 'NOT_COVERED' | 'UNKNOWN' | 'reject';
  calls: { scope: number; gate: number; requirements: number; block: number; area: number };
}

/** An audit row as the commands wrote it, kept only if its transaction committed. */
export interface CommittedAudit {
  readonly action: string;
  readonly actorId: string;
  readonly resourceId: string | undefined;
  readonly reason: string | undefined;
  /** FIX-SUP-006: the summary before the change, where a command records one. */
  readonly before?: unknown;
  readonly after: unknown;
}

export interface Rig {
  /** The audit rows of every committed `run`, in order (a refused run adds none). */
  readonly audits: CommittedAudit[];
  readonly app: SupplyApplication;
  readonly control: PortControl;
  readonly store: TestStore;
  readonly sink: ReturnType<typeof createMemorySink>;
  run<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}

export function buildRig(
  database: Database,
  store: TestStore,
  overrides: {
    [K in keyof SupplyApplicationOptions]?: SupplyApplicationOptions[K] | undefined;
  } = {},
  sink: LogSink & ReturnType<typeof createMemorySink> = createMemorySink(),
): Rig {
  const audits: CommittedAudit[] = [];
  let staged: CommittedAudit[] = [];
  const control: PortControl = {
    scope: [],
    gate: 'allow',
    requirements: 'none',
    block: 'CLEAR',
    area: 'COVERED',
    calls: { scope: 0, gate: 0, requirements: 0, block: 0, area: 0 },
  };
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  const app = createSupplyApplication({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    clock: () => NOW,
    outbox: testOutbox(),
    audit: async (tx, input) => {
      staged.push({
        action: input.action,
        actorId: input.actor.id,
        resourceId: input.resource?.id,
        reason: input.reason,
        ...(input.before === undefined ? {} : { before: input.before }),
        after: input.after,
      });
      return recordAuditEvent(tx, input);
    },
    objectStore: store,
    evidenceLimits: { allowedContentTypes: ['application/pdf'], maxSizeBytes: 1_000_000 },
    deciderScope: {
      contractorIdsOf(): Promise<readonly string[]> {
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
          policyName:
            control.gate === 'wrong-policy' ? 'supply.onboarding.other' : request.policyName,
          policyVersion: control.gate === 'bad-version' ? 0 : 3,
          outcome:
            control.gate === 'deny' ? 'deny' : control.gate === 'review' ? 'review' : 'allow',
          reasonCodes: control.gate === 'deny' ? ['FIXTURE_DENIED'] : [],
        });
      },
    },
    requirements: {
      requirementsFor() {
        control.calls.requirements += 1;
        const wanted = control.requirements;
        if (wanted === 'reject') return Promise.reject(new Error('requirements unavailable'));
        if (wanted === 'none') return Promise.resolve(null);
        return Promise.resolve({
          policyName: 'supply.eligibility.fixture',
          policyVersion: 2,
          requiredCredentialCodes: [...wanted.codes],
          requiredSkillIds: [...(wanted.skillIds ?? [])],
        });
      },
    },
    blocks: {
      blockStateOf() {
        control.calls.block += 1;
        return control.block === 'reject'
          ? Promise.reject(new Error('blocks unavailable'))
          : Promise.resolve(control.block);
      },
    },
    serviceArea: {
      coverageOf() {
        control.calls.area += 1;
        return control.area === 'reject'
          ? Promise.reject(new Error('geography unavailable'))
          : Promise.resolve(control.area);
      },
    },
    backgroundCheck: createFakeBackgroundCheckPort({
      'fixture-provider/ref-1': { outcomeCode: 'FIXTURE_CLEAR', occurredAt: NOW },
    }),
    ...overrides,
  } as SupplyApplicationOptions);
  return {
    audits,
    app,
    control,
    store,
    sink,
    run: async (work) => {
      staged = [];
      const result = await runWithContext(
        { correlation_id: randomUUID(), request_id: randomUUID() },
        () => database.transaction(work),
      );
      audits.push(...staged);
      return result;
    },
  };
}

export const newOperation = (): string => randomUUID();
export { newId };
