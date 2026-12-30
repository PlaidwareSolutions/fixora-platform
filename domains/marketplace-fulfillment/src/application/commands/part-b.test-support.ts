import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import type { Outbox } from '@fixora/platform-outbox';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { type SystemActorRegistry, systemActorId } from '@fixora/platform-events';

import {
  type RetrySettings,
  type UnfulfilledThreshold,
  composeFulfillmentApplication,
  createFulfillmentWorker,
} from '../../contracts/application.js';
import type { JobOffer, ServiceRequest } from '../../domain/aggregates/model.js';
import type { EligibilityFinding } from '../../domain/state-machines/eligibility.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import { requestAvailabilityRepository } from '../../infrastructure/repositories/request-availability-repository.js';
import { jobOfferRepository } from '../../infrastructure/repositories/job-offer-repository.js';
import { makeOffer, toOffering } from '../../infrastructure/repositories/rules.test-support.js';
import { serviceRequestRepository } from '../../infrastructure/repositories/service-request-repository.js';
import type { CandidateAssessment, CandidatePoolPort, TimeSpan } from '../ports/candidate-pool.js';
import type { AreaTechniciansPort } from '../ports/area-technicians.js';
import type { JobPartiesPort } from '../ports/job-parties.js';
import type { RegionTimeZonePort } from '../ports/region-time-zone.js';
import type { TransitionSink } from '../ports/transition-sink.js';
import {
  ALL,
  HOMEOWNER_WINDOW,
  NOW,
  SCOPE,
  type Active,
  type PolicyPortOptions,
  at,
  policyPort,
  FIXTURE_REGION_ZONES,
} from './application.test-support.js';

/**
 * Test-only world for the FIX-FUL-002 Part B suites: a real PostgreSQL, the real policy definitions
 * over fixture values, a scripted candidate pool and technician identity port, and a recording
 * transition sink. Offers are seeded through the FUL-003 rules glue, so several open offers can exist
 * on one request (the serial rule is the policy's, not the schema's). Not part of the build.
 */
export const SYSTEM_EXPIRY = (): { type: 'system'; id: string } => ({
  type: 'system',
  id: systemActorId('fulfillment.offer-expiry-job'),
});
export const SYSTEM_MATCHING = (): { type: 'system'; id: string } => ({
  type: 'system',
  id: systemActorId('fulfillment.matching-job'),
});

export const WIDE = [{ startsAt: at('2026-11-12T08:00:00Z'), endsAt: at('2026-11-12T18:00:00Z') }];

/** The columns of a stored outbox row the suites assert on (what `readOutboxEvents` returns). */
export interface StoredEvent {
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly payload_json: unknown;
  readonly recorded_at: Date;
}

export interface WorkerOptions extends WorldOptions {
  readonly wired?: boolean;
  /** FIX-FUL-009: the reason a switched-off worker logs; the domain's default otherwise. */
  readonly deferredReason?: string;
  /** A database wrapper (a test makes a unit of work fail late); the world's by default. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly retry?: RetrySettings;
  readonly unfulfilled?: UnfulfilledThreshold;
  /** An injected system-actor registry (the commands' actor lookup and the audit writer); the platform's by default. */
  readonly systemActors?: SystemActorRegistry;
}

export interface WorldOptions {
  readonly active?: Active;
  readonly policyOptions?: PolicyPortOptions;
  readonly noPool?: boolean;
  /** FIX-FUL-005: a pool of this app's own (a failing or lying source); the world's scripted pool by default. */
  readonly pool?: CandidatePoolPort;
  /** A clock of this app's own (a command that must see a different time than the rest). */
  readonly clock?: () => Date;
  /** FIX-FUL-007 review M3: a database wrapper (a test counts the statements of a read). */
  readonly database?: Pick<Database, 'transaction'>;
  /** G-FUL-002-1: an app that nobody told who has a tie to a job. */
  readonly noParties?: boolean;
  /** G-FUL-002-1, Q7a: whether a placeholder rule acts, as everywhere but in Production (the default). */
  readonly acceptPlaceholderValues?: boolean;
  /** Where a refused new visit is told to staff; the world's database by default, `null` for none. */
  readonly refusalDatabase?: Pick<Database, 'transaction'> | null;
  /** FIX-TECH-020: the zone port of this app (absent: every zone is unknown). */
  readonly regionTimeZones?: RegionTimeZonePort;
  /** Who works in the trade and area of a request (absent: the staff list is unavailable). */
  readonly areaTechnicians?: AreaTechniciansPort;
}

export function createWorld(env: {
  readonly db: () => Database;
  readonly bare: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;
  /** FIX-FUL-004: a real outbox; the app then writes its events instead of recording transitions. */
  readonly outbox?: Outbox;
  /** `readOutboxEvents` of `@fixora/platform-outbox/testing`, injected by the test file (the /testing entry is test-only). */
  readonly readOutbox?: (
    database: Pick<Database, 'transaction'>,
    filter: { readonly aggregateId: string },
  ) => Promise<readonly StoredEvent[]>;
}) {
  const logSink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: logSink,
    level: 'debug',
  });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ request_id: `req-${randomUUID()}`, correlation_id: randomUUID() }, () =>
      env.bare(work),
    );

  let clockNow = NOW;
  const records: TransitionRecord[][] = [];
  const sink: TransitionSink = {
    kind: 'PENDING',
    record: (_tx, list) => {
      records.push([...list]);
      return Promise.resolve();
    },
  };
  // technician identity: both directions, scripted by the test
  const userOfTech = new Map<string, string>();
  const techOfUser = new Map<string, string[]>();
  /** FIX-FUL-008 GAP-1: technician rows whose Supply status is not ACTIVE (still working rows). */
  const suspended = new Set<string>();
  const activeOf = (userId: string): string[] =>
    (techOfUser.get(userId) ?? []).filter((id) => !suspended.has(id));
  const availability = new Map<string, readonly TimeSpan[]>();
  /** G-FUL-002-1: who has a tie to a job. `down` names the facts that cannot be read. */
  const parties = {
    companyOf: new Map<string, string>(),
    companiesOf: new Map<string, string[]>(),
    homesOf: new Map<string, string[]>(),
    down: new Set<keyof JobPartiesPort>(),
    /** Every fact that was asked for, in order. */
    asked: [] as (keyof JobPartiesPort)[],
  };
  const companyOf = (technicianId: string): string => {
    const known = parties.companyOf.get(technicianId) ?? randomUUID();
    parties.companyOf.set(technicianId, known);
    return known;
  };
  const partyFact = <T>(name: keyof JobPartiesPort, value: () => T): Promise<T> => {
    parties.asked.push(name);
    return parties.down.has(name)
      ? Promise.reject(new Error(`${name} is down`))
      : Promise.resolve(value());
  };
  const jobParties: JobPartiesPort = {
    technician: (id) =>
      partyFact('technician', () =>
        userOfTech.has(id)
          ? { contractorId: companyOf(id), userId: userOfTech.get(id) ?? null }
          : null,
      ),
    isTechnicianOfContractor: (contractorId, userId) =>
      partyFact('isTechnicianOfContractor', () =>
        (techOfUser.get(userId) ?? []).some((id) => companyOf(id) === contractorId),
      ),
    organizationIdsOfUser: (userId) =>
      partyFact('organizationIdsOfUser', () => parties.companiesOf.get(userId) ?? []),
    propertyIdsOfUser: (userId) =>
      partyFact('propertyIdsOfUser', () => parties.homesOf.get(userId) ?? []),
    activeTechniciansAmong: (ids) =>
      partyFact('activeTechniciansAmong', () => ids.filter((id) => !suspended.has(id))),
  };
  const findingOverride = new Map<
    string,
    (request: { serviceRequestId: string }) => EligibilityFinding | Error | null
  >();
  const calls = { assessOne: 0, standing: 0 };
  /** Awaited at the start of every technician identity lookup: a test holds a command before its first read. */
  const hooks: {
    identity: ((userId: string) => Promise<void>) | undefined;
    owner: ((technicianId: string) => Promise<void>) | undefined;
    /** FIX-FUL-008 review m5c: called at every standing read (a test records what is open then). */
    standing: (() => void) | undefined;
  } = { identity: undefined, owner: undefined, standing: undefined };

  function technician(technicianId: string = randomUUID()): {
    technicianId: string;
    userId: string;
  } {
    const userId = randomUUID();
    userOfTech.set(technicianId, userId);
    techOfUser.set(userId, [technicianId]);
    availability.set(technicianId, WIDE);
    return { technicianId, userId };
  }

  /** The technicians `assess` finds eligible for any request (FIX-FUL-004 flows through GenerateMatchCandidates). */
  const poolCandidates: string[] = [];
  const pool: CandidatePoolPort = {
    assess: (request) =>
      Promise.resolve(
        poolCandidates.map((technicianId) => ({
          finding: {
            technicianId,
            serviceRequestId: request.serviceRequestId,
            outcome: 'ELIGIBLE' as const,
            blocks: [] as const,
            evaluatedAt: clockNow,
          },
          availability: availability.get(technicianId) ?? [],
        })),
      ),
    assessOne: (request, technicianId) => {
      calls.assessOne += 1;
      const override = findingOverride.get(technicianId)?.(request);
      if (override instanceof Error) return Promise.reject(override);
      if (override === null) return Promise.resolve(null);
      const finding: EligibilityFinding = override ?? {
        technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'ELIGIBLE',
        blocks: [],
        evaluatedAt: clockNow,
      };
      const assessment: CandidateAssessment = {
        finding,
        availability: availability.get(technicianId) ?? [],
      };
      return Promise.resolve(assessment);
    },
  };

  function build(options: WorldOptions = {}) {
    const port = policyPort(options.active ?? ALL, options.policyOptions);
    const app = composeFulfillmentApplication({
      logger,
      database: options.database ?? env.db(),
      ...(options.refusalDatabase === null
        ? {}
        : { refusalDatabase: options.refusalDatabase ?? env.db() }),
      policy: port,
      ...(options.noPool === true ? {} : { pool: options.pool ?? pool }),
      technicians: {
        techniciansOfUser: async (userId) => {
          await hooks.identity?.(userId);
          return techOfUser.get(userId) ?? [];
        },
        activeTechniciansOfUser: async (userId) => {
          calls.standing += 1;
          hooks.standing?.();
          return Promise.resolve(activeOf(userId));
        },
        userOfTechnician: async (technicianId) => {
          await hooks.owner?.(technicianId);
          return userOfTech.get(technicianId) ?? null;
        },
      },
      ...(env.outbox === undefined ? { transitions: sink } : { outbox: env.outbox }),
      // FIX-FUL-006: the fixture zone port by default (only the two fixture regions are known)
      regionTimeZones: options.regionTimeZones ?? FIXTURE_REGION_ZONES,
      ...(options.noParties === true ? {} : { jobParties }),
      ...(options.areaTechnicians === undefined
        ? {}
        : { areaTechnicians: options.areaTechnicians }),
      acceptPlaceholderValues: options.acceptPlaceholderValues ?? true,
      clock: options.clock ?? (() => clockNow),
    });
    return { app, policy: port };
  }

  /** The worker side (consumers and jobs) over the same ports, with a real outbox (FIX-FUL-004). */
  function buildWorker(options: WorkerOptions = {}) {
    if (env.outbox === undefined) throw new Error('buildWorker needs a real outbox');
    const port = policyPort(options.active ?? ALL, options.policyOptions);
    return createFulfillmentWorker({
      logger,
      database: options.database ?? env.db(),
      outbox: env.outbox,
      policy: port,
      ...(options.noPool === true ? {} : { pool: options.pool ?? pool }),
      technicians: {
        techniciansOfUser: (userId) => Promise.resolve(techOfUser.get(userId) ?? []),
        activeTechniciansOfUser: (userId) => Promise.resolve(activeOf(userId)),
        userOfTechnician: (technicianId) => Promise.resolve(userOfTech.get(technicianId) ?? null),
      },
      matching: {
        wired: options.wired ?? true,
        ...(options.deferredReason === undefined ? {} : { deferredReason: options.deferredReason }),
      },
      jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
      retry: options.retry ?? {
        maxConsecutiveFailures: 3,
        backoffBaseMs: 60_000,
        backoffMaxMs: 600_000,
      },
      ...(options.unfulfilled === undefined ? {} : { unfulfilled: options.unfulfilled }),
      ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
      clock: options.clock ?? (() => clockNow),
    });
  }

  /** A second technician row for an existing user (a technician at two companies). */
  function addRow(userId: string, technicianId: string = randomUUID()): string {
    userOfTech.set(technicianId, userId);
    techOfUser.set(userId, [...(techOfUser.get(userId) ?? []), technicianId]);
    availability.set(technicianId, WIDE);
    return technicianId;
  }

  const user = (userId: string) => ({ type: 'user' as const, userId });

  /**
   * A request in OFFERING with each technician admitted and one OPEN offer each (several open offers:
   * the serial rule is the policy's). The request carries its stored geography scope and one
   * homeowner window.
   */
  async function seedOffering(
    technicians: readonly string[],
    options: {
      readonly requester?: string;
      readonly windows?: readonly TimeSpan[];
      /** `false`: admit the technicians but make no offer (a request ready for OfferJob). */
      readonly offers?: boolean;
      /** FIX-TECH-020: the service region stored with the request; none by default. */
      readonly serviceRegionId?: string;
      /** FIX-TECH-020: the stored geography scope; `SCOPE` by default, `null` for none. */
      readonly scope?: Readonly<Record<string, unknown>> | null;
    } = {},
  ): Promise<{
    readonly requestId: string;
    readonly requester: string;
    readonly offers: readonly JobOffer[];
  }> {
    const requester = options.requester ?? randomUUID();
    const created = await inTx(async (tx) => {
      const request = await serviceRequestRepository.createServiceRequest(tx, {
        requestedAt: NOW,
        requesterUserId: requester,
        propertyId: randomUUID(),
        diagnosticCaseId: randomUUID(),
        tradeCode: 'PLUMBING',
        postalCode: '77406',
        geographyScope: options.scope === undefined ? SCOPE : options.scope,
        ...(options.serviceRegionId === undefined
          ? {}
          : { serviceRegionId: options.serviceRegionId }),
      });
      await requestAvailabilityRepository.addWindows(
        tx,
        request.id,
        options.windows ?? [HOMEOWNER_WINDOW],
      );
      await matchCandidateRepository.addCandidates(
        tx,
        request.id,
        request.version,
        technicians.map((technicianId, index) => ({
          technicianId,
          eligibilityResult: 'ELIGIBLE' as const,
          eligibilityEvaluatedAt: new Date(NOW.getTime() - 60_000),
          rank: index + 1,
        })),
      );
      await toOffering(tx, request.id);
      return request;
    });
    const offers: JobOffer[] = [];
    for (const technicianId of options.offers === false ? [] : technicians) {
      offers.push(
        await inTx(async (tx) => {
          const candidate = (await matchCandidateRepository.listCandidates(tx, created.id)).find(
            (c) => c.technicianId === technicianId && c.withdrawnAt === null,
          );
          if (candidate === undefined) throw new Error('no admission');
          return makeOffer(tx, created.id, candidate.id, new Date(NOW.getTime() + 7_200_000));
        }),
      );
    }
    return { requestId: created.id, requester, offers };
  }

  /** An ASSIGNED request: one technician, accepted through the command. */
  async function seedAssigned(
    technicianId: string,
    options: {
      readonly requester?: string;
      readonly windows?: readonly TimeSpan[];
      readonly serviceRegionId?: string;
      readonly scope?: Readonly<Record<string, unknown>> | null;
    } = {},
  ) {
    const t = userOfTech.get(technicianId) === undefined ? technician(technicianId) : undefined;
    const userId = t?.userId ?? userOfTech.get(technicianId) ?? '';
    const { app } = build();
    const seeded = await seedOffering([technicianId], options);
    const offer = seeded.offers[0];
    if (offer === undefined) throw new Error('no offer');
    await inTx((tx) =>
      app.commands.acceptJobOffer(tx, {
        actor: user(userId),
        operationId: randomUUID(),
        offerId: offer.id,
      }),
    );
    return { ...seeded, offer, userId, technicianId };
  }

  const loadRequest = (id: string): Promise<ServiceRequest> =>
    inTx(async (tx) => {
      const found = await serviceRequestRepository.loadServiceRequest(tx, id);
      if (found === undefined) throw new Error('no request');
      return found;
    });
  /**
   * The Fulfillment events of one request, as stored, read through the platform's test reader (a domain
   * names no platform table): the request's own aggregate, and its offers, assignments and appointments.
   * Rows of one transaction are not ordered among themselves.
   */
  const eventsOfRequest = async (requestId: string): Promise<readonly StoredEvent[]> => {
    const aggregateIds = await inTx(async (tx) => {
      const ids = [requestId];
      for (const table of ['job_offers', 'assignments', 'appointments']) {
        const { rows } = await tx.query<{ id: string }>(
          `SELECT id FROM fulfillment.${table} WHERE service_request_id = $1`,
          [requestId],
        );
        ids.push(...rows.map((row) => row.id));
      }
      return ids;
    });
    const read = env.readOutbox;
    if (read === undefined) throw new Error('eventsOfRequest needs readOutbox');
    const rows = (
      await Promise.all(aggregateIds.map((id) => read(env.db(), { aggregateId: id })))
    ).flat();
    return rows
      .filter((row) => row.event_type.startsWith('fixora.marketplace_fulfillment.'))
      .sort((a, b) => a.recorded_at.getTime() - b.recorded_at.getTime());
  };
  const offersOf = (id: string) => inTx((tx) => jobOfferRepository.listOffersForRequest(tx, id));

  /**
   * G-FUL-007-1: the technician sets out on the visit's own day. The visit moves four whole weeks back in
   * the store, so the clock of the fixture (offers, windows, ages) stays where it is.
   */
  async function visitDayHasCome(appointmentId: string): Promise<void> {
    await env.db().transaction((tx) =>
      tx.query(
        `UPDATE fulfillment.appointments
            SET window_starts_at = window_starts_at - interval '28 days',
                window_ends_at = window_ends_at - interval '28 days'
          WHERE id = $1`,
        [appointmentId],
      ),
    );
  }

  return {
    inTx,
    build,
    buildWorker,
    pool,
    poolCandidates,
    user,
    technician,
    addRow,
    seedOffering,
    seedAssigned,
    loadRequest,
    eventsOfRequest,
    offersOf,
    records,
    logs: logSink.records,
    calls,
    hooks,
    availability,
    findingOverride,
    userOfTech,
    techOfUser,
    suspended,
    parties,
    companyOf,
    visitDayHasCome,
    setNow: (date: Date) => {
      clockNow = date;
    },
    resetClock: () => {
      clockNow = NOW;
    },
    get now() {
      return clockNow;
    },
  };
}

export type World = ReturnType<typeof createWorld>;
