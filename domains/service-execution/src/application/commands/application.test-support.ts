import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  type AssignmentContext,
  type CompletionConditionsPort,
  type RequestParties,
  type ServiceApplication,
  type ServiceOutcomeCodes,
  type TechnicianRow,
  type TransitionContext,
  type TransitionSink,
  composeServiceApplication,
} from '../../contracts/application.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Test support of the FIX-SVC-002 command suites (test-only). In-memory stand-ins for the ports the
 * composition root implements (Fulfillment, Supply, governed configuration, object store) and a
 * recording sink; the repositories, the audit table and the database are real.
 */

/**
 * The part of `@fixora/platform-storage/testing`'s memory store the suites use. The suite creates it
 * and passes it in, because the lint rule lets only test files import a `/testing` entry.
 */
export interface TestStore extends ObjectStore {
  put(key: string, object: { readonly contentType: string; readonly sizeBytes: number }): void;
  remove(key: string): void;
  readonly issued: () => readonly { readonly method: 'PUT' | 'GET'; readonly key: string }[];
}

export interface World {
  readonly assignments: Map<string, AssignmentContext>;
  readonly requests: Map<string, RequestParties>;
  readonly technicians: Map<string, TechnicianRow[]>;
  readonly store: TestStore;
  readonly recorded: { records: readonly TransitionRecord[]; context: TransitionContext }[];
  conditions: unknown;
  outcomeCodes: ServiceOutcomeCodes | null;
  failFulfillment: boolean;
  failTechnicians: boolean;
  /** A hook run before every Fulfillment read: the race suites hold racers here (a barrier). */
  beforeFulfillmentRead: (() => Promise<void>) | undefined;
}

export const CONDITIONS = Object.freeze({
  policyName: 'service.completion-evidence',
  policyVersion: 1,
  requiredEvidence: Object.freeze([Object.freeze({ kind: 'AFTER', minimum: 1 })]),
});

export const OUTCOME_CODES: ServiceOutcomeCodes = Object.freeze({
  listName: 'service.outcome-codes',
  listVersion: 1,
  codes: Object.freeze(['TEST_RESOLVED']),
});

export const LIMITS = Object.freeze({
  allowedContentTypes: Object.freeze(['image/jpeg', 'image/png', 'image/heic']),
  maxSizeBytes: 20_971_520,
});

export function newWorld(store: TestStore): World {
  return {
    assignments: new Map(),
    requests: new Map(),
    technicians: new Map(),
    store,
    recorded: [],
    conditions: null,
    outcomeCodes: null,
    failFulfillment: false,
    failTechnicians: false,
    beforeFulfillmentRead: undefined,
  };
}

export function composeFor(
  database: Database,
  world: World,
  options: { readonly store?: boolean; readonly limits?: boolean } = {},
): ServiceApplication {
  const sink: TransitionSink = Object.freeze({
    kind: 'PENDING' as const,
    record: (
      _tx: Transaction,
      records: readonly TransitionRecord[],
      context: TransitionContext,
    ) => {
      world.recorded.push({ records, context });
      return Promise.resolve();
    },
  });
  const conditions: CompletionConditionsPort = { current: () => Promise.resolve(world.conditions) };
  return composeServiceApplication({
    database,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    fulfillment: {
      assignment: async (id) => {
        await world.beforeFulfillmentRead?.();
        if (world.failFulfillment) throw new Error('fulfillment down');
        return world.assignments.get(id) ?? null;
      },
      request: async (id) => {
        await world.beforeFulfillmentRead?.();
        if (world.failFulfillment) throw new Error('fulfillment down');
        return world.requests.get(id) ?? null;
      },
    },
    technicians: {
      techniciansOfUser: (userId) =>
        world.failTechnicians
          ? Promise.reject(new Error('supply down'))
          : Promise.resolve(world.technicians.get(userId) ?? []),
    },
    completionConditions: conditions,
    outcomeCodes: { current: () => Promise.resolve(world.outcomeCodes) },
    ...(options.store === false ? {} : { objectStore: world.store }),
    evidenceLimits: options.limits === false ? null : LIMITS,
    transitions: sink,
  });
}

/** One Fulfillment assignment with its request, homeowner and ACTIVE technician user. */
export interface Party {
  readonly requestId: string;
  readonly assignmentId: string;
  readonly technicianId: string;
  readonly technicianUserId: string;
  readonly homeownerUserId: string;
  readonly propertyId: string;
}

export function seedAssignment(
  world: World,
  fields: Partial<Party> & { readonly appointmentState?: string | null } = {},
): Party {
  const party: Party = {
    requestId: fields.requestId ?? randomUUID(),
    assignmentId: fields.assignmentId ?? randomUUID(),
    technicianId: fields.technicianId ?? randomUUID(),
    technicianUserId: fields.technicianUserId ?? randomUUID(),
    homeownerUserId: fields.homeownerUserId ?? randomUUID(),
    propertyId: fields.propertyId ?? randomUUID(),
  };
  const state = fields.appointmentState === undefined ? 'SCHEDULED' : fields.appointmentState;
  world.assignments.set(party.assignmentId, {
    assignmentId: party.assignmentId,
    serviceRequestId: party.requestId,
    technicianId: party.technicianId,
    endedAt: null,
    liveAppointment: state === null ? null : { appointmentId: randomUUID(), state },
  });
  world.requests.set(party.requestId, {
    serviceRequestId: party.requestId,
    propertyId: party.propertyId,
    requesterUserId: party.homeownerUserId,
  });
  const rows = world.technicians.get(party.technicianUserId) ?? [];
  rows.push({ technicianId: party.technicianId, status: 'ACTIVE' });
  world.technicians.set(party.technicianUserId, rows);
  return party;
}

export const user = (userId: string) => ({ type: 'user' as const, userId });
export const op = (): string => randomUUID();
