import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import { type Logger, createLogger, createMemorySink } from '@fixora/platform-observability';
import { noActiveVersionError } from '@fixora/platform-policy';
import type { WireInteger } from '@fixora/money';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';

import {
  type AssignmentContext,
  type RequestParties,
  type ServiceApplication,
  type ServiceFulfillmentPort,
  type ServiceCloseReasons,
  type ServiceOutcomeCodes,
  type ServicePolicyPort,
  type ServiceWorker,
  type TechnicianRow,
  type TransitionContext,
  type TransitionSink,
  completionEvidencePolicy,
  composeServiceApplication,
  minimumJobPricePolicy,
  createServiceWorker,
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
  /**
   * The ACTIVE version of `service.completion-evidence` in this stand-in for Trust & Risk, or `null`
   * for none (POLICY_UNRESOLVED, basis NO_ACTIVE_VERSION). Evaluated by the REAL definition.
   */
  policyValues: CompletionValues | null;
  /** The decisions the stand-in recorded, newest last. */
  readonly decisions: { decisionId: string; outcome: string; reasonCodes: readonly string[] }[];
  /**
   * G-SVC-006-1: the ACTIVE version of `service.minimum-job-price` in this stand-in, or `null` for
   * none. Test data, never an amount anyone decided. Evaluated by the REAL definition; its
   * decisions are kept apart, so a suite that counts completion decisions counts only those.
   */
  minimumPrice: MinimumPriceValues | null;
  readonly priceDecisions: {
    outcome: string;
    reasonCodes: readonly string[];
    context: unknown;
    scope: unknown;
  }[];
  /** What staff were told about the minimum price, in order. */
  readonly priceAlerts: string[];
  /** The version number `minimumPrice` is in force as. */
  minimumPolicyVersion: number;
  /** FIX-TECH-012 D-3: how many previews the stand-in answered (a preview records no decision). */
  previews: number;
  outcomeCodes: ServiceOutcomeCodes | null;
  /** OD-SVC-003-02: the close reasons the world's governed configuration answers (`null`: none). */
  closeReasons: ServiceCloseReasons | null;
  /**
   * OD-SVC-003-04 option D: the property ids each user may access in this stand-in for Customer &
   * Identity (a household's owners and members); `seedAssignment` gives the creator the property.
   */
  readonly propertyAccess: Map<string, string[]>;
  failPropertyAccess: boolean;
  /** The companies each user is an active member of, in the same stand-in. */
  readonly memberships: Map<string, string[]>;
  failMemberships: boolean;
  failFulfillment: boolean;
  failTechnicians: boolean;
  /** FIX-SVC-005 review M1: technician rows Supply knows that no user has claimed. */
  readonly unclaimedTechnicians: Set<string>;
  /** A hook run before every Fulfillment read: the race suites hold racers here (a barrier). */
  beforeFulfillmentRead: (() => Promise<void>) | undefined;
}

/**
 * The race suites' barrier for `beforeFulfillmentRead`: holds the first `parties` calls until all of
 * them have arrived, then lets every later call through at once. It is one-shot on purpose: a racer
 * may read Fulfillment more than once (CreateWorkOrder reads the assignment of every open work order
 * of the request it finds), and a re-arming barrier held such a second read for a partner that had
 * already committed, leaving the racer's transaction idle in transaction for ever (the 2026-11-27 CI
 * hang of the creation race, and the suite's `afterAll` blocked behind its locks).
 *
 * With `holdRestUntil`, only the first arrival goes on at once; the others go on when the promise
 * it returns settles (the first racer's transaction finished), so they read after its commit: the
 * interleaving in which a loser finds the winner's work order.
 */
export function barrier(
  parties: number,
  options: { readonly holdRestUntil?: () => Promise<unknown> } = {},
): () => Promise<void> {
  let waiting: (() => void)[] = [];
  let released = false;
  return () => {
    if (released) return Promise.resolve();
    return new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length < parties) return;
      released = true;
      const [first, ...rest] = waiting;
      waiting = [];
      first?.();
      const releaseRest = () => {
        for (const release of rest) release();
      };
      if (options.holdRestUntil === undefined) releaseRest();
      else void options.holdRestUntil().then(releaseRest, releaseRest);
    });
  };
}

export interface MinimumPriceValues {
  readonly minimumAmountMinor: WireInteger;
  readonly currency: string;
  readonly placeholder: boolean;
}

/** One minor unit, marked as the sample it is: every price of the older suites passes. */
export const TEST_MINIMUM_PRICE: MinimumPriceValues = Object.freeze({
  minimumAmountMinor: 1,
  currency: 'USD',
  placeholder: true,
});

export interface CompletionValues {
  readonly minimumBeforeCount: number;
  readonly minimumAfterCount: number;
  readonly minimumScopeChangeCount: number;
  readonly minimumCompletionCount: number;
}

/** A test version: one verified AFTER photo (no founder value: OD-W5-08's list is not supplied). */
export const CONDITIONS: CompletionValues = Object.freeze({
  minimumBeforeCount: 0,
  minimumAfterCount: 1,
  minimumScopeChangeCount: 0,
  minimumCompletionCount: 0,
});

export const OUTCOME_CODES: ServiceOutcomeCodes = Object.freeze({
  listName: 'service.outcome-codes',
  listVersion: 1,
  codes: Object.freeze(['TEST_RESOLVED']),
});

/**
 * FIX-TECH-021 D-1 (OD-SVC-006-02 B): every scope version carries a price, so every test that
 * confirms a scope or requests a change sends one. TEST DATA, not a price of any job: one labor and
 * one materials line in the one currency of the ADR-0018 table, as the request body's wire objects.
 */
export const TEST_PRICE = Object.freeze({
  lines: Object.freeze([
    Object.freeze({
      kind: 'LABOR',
      amount: Object.freeze({ amount_minor: 10000, currency: 'USD' }),
    }),
    Object.freeze({
      kind: 'MATERIALS',
      amount: Object.freeze({ amount_minor: 2550, currency: 'USD' }),
    }),
  ]),
  total: Object.freeze({ amount_minor: 12550, currency: 'USD' }),
});

/** The statuses Supply's `techniciansOfUser` returns (`findWorkingTechniciansOfUser`). */
export const WORKING_STATUSES = Object.freeze(['ACTIVE', 'SUSPENDED'] as const);

/** The contractor of every unclaimed technician row in the world (a fixed test id). */
export const UNCLAIMED_CONTRACTOR = '00000000-0000-4000-8000-00000000c0de';

/** OD-SVC-003-02: a test list of close reasons (opaque codes; no founder value, OD-SVC-003-03). */
export const CLOSE_REASONS: ServiceCloseReasons = Object.freeze({
  listName: 'service.ended-assignment-close-reasons',
  listVersion: 'test-1',
  codes: Object.freeze(['TEST_REASON_A', 'TEST_REASON_B']),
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
    policyValues: null,
    decisions: [],
    minimumPrice: TEST_MINIMUM_PRICE,
    priceDecisions: [],
    priceAlerts: [],
    minimumPolicyVersion: 1,
    previews: 0,
    outcomeCodes: null,
    closeReasons: null,
    propertyAccess: new Map(),
    failPropertyAccess: false,
    memberships: new Map(),
    failMemberships: false,
    failFulfillment: false,
    failTechnicians: false,
    unclaimedTechnicians: new Set(),
    beforeFulfillmentRead: undefined,
  };
}

/** The Fulfillment port of the world (FIX-SVC-004: shared by the application and the worker). */
export function fulfillmentOf(world: World): ServiceFulfillmentPort {
  return {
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
  };
}

const TEST_LOGGER = () =>
  createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });

/** FIX-SVC-004: the worker side over the world's Fulfillment port and a real outbox. */
export function workerFor(world: World, outbox: Outbox): ServiceWorker {
  return createServiceWorker({ logger: TEST_LOGGER(), outbox, fulfillment: fulfillmentOf(world) });
}

/** FIX-HO-014 Part 2: the sign-off statement label the suites serve by default (not production's). */
export const SIGNOFF_STATEMENT_TEST_VERSION = 'INTERIM_TEST';

export function composeFor(
  database: Database,
  world: World,
  options: {
    readonly store?: boolean;
    readonly limits?: boolean;
    /** FIX-SVC-004: the real outbox sink instead of the recording one (`world.recorded` stays empty). */
    readonly outbox?: Outbox;
    /** FIX-SVC-005: a policy port of the suite's own (the policy-version shapes) instead of the world's. */
    readonly policy?: ServicePolicyPort;
    /** FIX-SVC-007 D-5: where refused completions are recorded (absent: not recorded, logged). */
    readonly refusalDatabase?: Pick<Database, 'transaction'>;
    /** A logger of the suite's own, to read what was logged. */
    readonly logger?: Logger;
    /**
     * FIX-HO-014 Part 2 (OD-W7-13): the sign-off statement served; the interim test label unless a
     * suite passes `null` (the production composition, which serves none).
     */
    readonly signoffStatementVersion?: string | null;
    /** G-SVC-006-1: false or `'absent'` stands for the production composition. */
    readonly acceptPlaceholderValues?: boolean | 'absent';
  } = {},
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
  return composeServiceApplication({
    database,
    ...(options.refusalDatabase === undefined ? {} : { refusalDatabase: options.refusalDatabase }),
    logger: options.logger ?? TEST_LOGGER(),
    fulfillment: fulfillmentOf(world),
    technicians: {
      // as Supply's `techniciansOfUser`: the WORKING rows only (ACTIVE and SUSPENDED)
      techniciansOfUser: (userId) =>
        world.failTechnicians
          ? Promise.reject(new Error('supply down'))
          : Promise.resolve(
              (world.technicians.get(userId) ?? []).filter((r) =>
                (WORKING_STATUSES as readonly string[]).includes(r.status),
              ),
            ),
      // as Supply's `isTechnicianOfContractor`: any row of the user at the contractor, any status
      isTechnicianOfContractor: (contractorId, userId) =>
        world.failTechnicians
          ? Promise.reject(new Error('supply down'))
          : Promise.resolve(
              (world.technicians.get(userId) ?? []).some((r) => r.contractorId === contractorId),
            ),
      // FIX-SVC-005 review M1: the owner of a row whatever its status, as Supply's affiliation
      ownerOfTechnician: (technicianId) => {
        if (world.failTechnicians) return Promise.reject(new Error('supply down'));
        for (const [userId, rows] of world.technicians) {
          const row = rows.find((r) => r.technicianId === technicianId);
          // OD-SVC-003-02 D-5: Supply's affiliation also names the row's contractor
          if (row !== undefined) return Promise.resolve({ userId, contractorId: row.contractorId });
        }
        return Promise.resolve(
          world.unclaimedTechnicians.has(technicianId)
            ? { userId: null, contractorId: UNCLAIMED_CONTRACTOR }
            : null,
        );
      },
    },
    minimumPriceAlert: {
      openVersions: () =>
        Promise.resolve(world.priceAlerts.at(-1)?.startsWith('open') === true ? [1] : []),
      open: (_tx, alert) => {
        world.priceAlerts.push(`open v${String(alert.version)} ${alert.workOrderId}`);
        return Promise.resolve();
      },
      close: (_tx, version) => {
        world.priceAlerts.push(`close v${String(version)}`);
        return Promise.resolve();
      },
    },
    ...(options.acceptPlaceholderValues === 'absent'
      ? {}
      : { acceptPlaceholderValues: options.acceptPlaceholderValues ?? true }),
    policy: withMinimumPrice(
      world,
      options.policy ?? {
        evaluate: (request) => {
          if (request.policyName !== completionEvidencePolicy.name) {
            return Promise.reject(new Error('unknown policy'));
          }
          if (world.policyValues === null) return Promise.reject(noActiveVersionError());
          const evaluation = completionEvidencePolicy.evaluate(
            request.context as never,
            world.policyValues,
          );
          const decision = {
            decisionId: randomUUID(),
            policyName: completionEvidencePolicy.name,
            policyVersion: 'v1',
            outcome: evaluation.outcome,
            reasonCodes: evaluation.reasons,
          };
          world.decisions.push(decision);
          return Promise.resolve(decision);
        },
        // FIX-TECH-012 D-3: the same evaluation, recorded nowhere (no entry in `world.decisions`)
        preview: (request) => {
          world.previews += 1;
          if (request.policyName !== completionEvidencePolicy.name) {
            return Promise.reject(new Error('unknown policy'));
          }
          if (world.policyValues === null) return Promise.reject(noActiveVersionError());
          const evaluation = completionEvidencePolicy.evaluate(
            request.context as never,
            world.policyValues,
          );
          return Promise.resolve({
            policyName: completionEvidencePolicy.name,
            policyVersion: 'v1',
            outcome: evaluation.outcome,
            reasonCodes: evaluation.reasons,
          });
        },
        valuesOf: () =>
          world.policyValues === null
            ? Promise.reject(new Error('no version'))
            : Promise.resolve(world.policyValues as never),
      },
    ),
    outcomeCodes: { current: () => Promise.resolve(world.outcomeCodes) },
    closeReasons: { current: () => Promise.resolve(world.closeReasons) },
    signoffStatementVersion:
      options.signoffStatementVersion === undefined
        ? SIGNOFF_STATEMENT_TEST_VERSION
        : options.signoffStatementVersion,
    propertyAccess: {
      propertyIdsOfUser: (userId: string) =>
        world.failPropertyAccess
          ? Promise.reject(new Error('Customer & Identity unreachable'))
          : Promise.resolve([...(world.propertyAccess.get(userId) ?? [])]),
      organizationIdsOfUser: (userId: string) =>
        world.failMemberships
          ? Promise.reject(new Error('Customer & Identity unreachable'))
          : Promise.resolve([...(world.memberships.get(userId) ?? [])]),
    },
    ...(options.store === false ? {} : { objectStore: world.store }),
    evidenceLimits: options.limits === false ? null : LIMITS,
    ...(options.outbox === undefined ? { transitions: sink } : { outbox: options.outbox }),
  });
}

/**
 * Answers `service.minimum-job-price` from the world and hands every other policy to `inner`, so a
 * suite that replaces the completion policy still confirms its scopes.
 */
function withMinimumPrice(world: World, inner: ServicePolicyPort): ServicePolicyPort {
  return {
    ...inner,
    evaluate: (request) => {
      if (request.policyName !== minimumJobPricePolicy.name) return inner.evaluate(request);
      if (world.minimumPrice === null) return Promise.reject(noActiveVersionError());
      const evaluation = minimumJobPricePolicy.evaluate(
        request.context as never,
        world.minimumPrice,
      );
      world.priceDecisions.push({
        outcome: evaluation.outcome,
        reasonCodes: evaluation.reasons,
        context: request.context,
        scope: request.scope,
      });
      return Promise.resolve({
        decisionId: randomUUID(),
        policyName: minimumJobPricePolicy.name,
        policyVersion: `v${String(world.minimumPolicyVersion)}`,
        outcome: evaluation.outcome,
        reasonCodes: evaluation.reasons,
      });
    },
    activeValues: () =>
      Promise.resolve(
        world.minimumPrice === null
          ? []
          : [
              {
                policyVersion: `v${String(world.minimumPolicyVersion)}`,
                values: { ...world.minimumPrice },
                scope: { levels: 0, trade: false },
              },
            ],
      ),
    valuesOf: (decision) => {
      if (decision.policyName !== minimumJobPricePolicy.name) return inner.valuesOf(decision);
      return world.minimumPrice === null
        ? Promise.reject(new Error('no version'))
        : Promise.resolve({ ...world.minimumPrice });
    },
  };
}

/** One Fulfillment assignment with its request, homeowner and ACTIVE technician user. */
export interface Party {
  readonly requestId: string;
  readonly assignmentId: string;
  readonly technicianId: string;
  readonly technicianUserId: string;
  readonly homeownerUserId: string;
  readonly propertyId: string;
  readonly contractorId: string;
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
    contractorId: fields.contractorId ?? randomUUID(),
  };
  const state = fields.appointmentState === undefined ? 'SCHEDULED' : fields.appointmentState;
  world.assignments.set(party.assignmentId, {
    assignmentId: party.assignmentId,
    serviceRequestId: party.requestId,
    technicianId: party.technicianId,
    assignedAt: new Date(),
    endedAt: null,
    endReason: null,
    serviceRequestState: 'ASSIGNED',
    liveAppointment: state === null ? null : { appointmentId: randomUUID(), state },
  });
  world.requests.set(party.requestId, {
    serviceRequestId: party.requestId,
    propertyId: party.propertyId,
    requesterUserId: party.homeownerUserId,
    geography: { country: 'US', state: 'US-TX' },
    tradeCode: 'PLUMBING',
  });
  const access = world.propertyAccess.get(party.homeownerUserId) ?? [];
  world.propertyAccess.set(party.homeownerUserId, [...access, party.propertyId]);
  const rows = world.technicians.get(party.technicianUserId) ?? [];
  rows.push({
    technicianId: party.technicianId,
    contractorId: party.contractorId,
    status: 'ACTIVE',
  });
  world.technicians.set(party.technicianUserId, rows);
  return party;
}

export const user = (userId: string) => ({ type: 'user' as const, userId });
export const op = (): string => randomUUID();

/**
 * Fulfillment ends an assignment, with the reason it records (FIX-FUL-008): `STAFF_TAKEOVER` for the
 * GAP-2 takeover, `REQUEST_CANCELLED` for a cancellation, `UNRECORDED` for an end before the reason
 * was stored.
 */
export function endAssignment(
  world: World,
  assignmentId: string,
  at: Date = new Date(),
  reason: 'STAFF_TAKEOVER' | 'REQUEST_CANCELLED' | 'UNRECORDED' = 'STAFF_TAKEOVER',
): void {
  const fact = world.assignments.get(assignmentId);
  if (fact === undefined) throw new Error('no such assignment');
  world.assignments.set(assignmentId, { ...fact, endedAt: at, endReason: reason });
}
