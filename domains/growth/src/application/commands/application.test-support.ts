import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database, Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  findRepositoryRoot,
  loadEventContracts,
} from '@fixora/platform-events';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';

import type { EventEnvelope } from '@fixora/event-types';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import type { JobRunContext } from '@fixora/platform-scheduler';

import {
  type GrowthApplication,
  type GrowthApplicationDeps,
  type GrowthWorker,
  type GrowthWorkerOptions,
  composeGrowthApplication,
  createGrowthWorker,
} from '../../contracts/application.js';
import type {
  FrequencyPolicyAnswer,
  FrequencyPolicyRequest,
  GrowthPorts,
  MarketingContactFacts,
  PropertyRegionFacts,
  ServiceRequestPropertyFacts,
  ServiceRequestPropertyPort,
} from '../ports/ports.js';
import { REGION_ID } from '../../infrastructure/repositories/growth.test-support.js';

/**
 * Support of the FIX-GROW-002 application suites: scripted ports (each answer set per test, each
 * call recorded), the composition over a real database, the staff users of OD-W9-06 and a walk of a
 * campaign through the staff commands. Test-only: it imports neither the test runner nor a
 * `/testing` entry. No value here is a founder value: the frequency decision, the freshness bound
 * and the attribution rule are test policies (OD-W9-05, G-GROW-003-1 stay undecided; OD-W9-10 A names no rule).
 */

/** A test system actor (a FIX-GROW-004 job will register its own). */
export const TEST_JOB_ACTOR_ID = '6b7d1e0a-3c2f-4d8e-9a11-00000000a0b1';
export const TEST_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version + 1,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'growth-test-job',
      actor_id: TEST_JOB_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-GROW-002',
      since: SYSTEM_ACTORS.version + 1,
      description: 'A test-only job actor of the FIX-GROW-002 suites.',
    }),
  ]),
});

/** The registered event contracts, read from the repository (FIX-GROW-004 suites). */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
export const contracts = loadEventContracts({ repositoryRoot: root });

/** The real outbox over the registered contracts and the test registry (FIX-GROW-004 D-3). */
export function testOutbox(): Outbox {
  return createOutbox({ contracts, registry: TEST_REGISTRY });
}

/** A test freshness bound: a test policy, never the G-GROW-003-1 value. */
export const TEST_FRESHNESS = Object.freeze({
  policyName: 'test.consent-freshness',
  policyVersion: 1,
  maxReadAgeMs: 60_000,
});

export const PERMIT: FrequencyPolicyAnswer = Object.freeze({
  kind: 'DECIDED',
  decision: 'PERMIT',
  policyName: 'growth.promotional-frequency',
  policyVersion: 1,
  decisionId: '0d7e2c55-1a4b-4c3d-8e9f-00000000d001',
});
export const DENY: FrequencyPolicyAnswer = Object.freeze({ ...PERMIT, decision: 'DENY' });
export const UNDECIDED: FrequencyPolicyAnswer = Object.freeze({ kind: 'UNDECIDED' });

/** A scripted answer: a value, a failure, or a value that arrives later (a slow port). */
type Answer<T> = T | Error | Promise<T>;
const settle = <T>(answer: Answer<T>): Promise<T> =>
  answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);

/** Ports whose answers each test sets; every call is recorded. */
export class ScriptedPorts {
  contact = new Map<string, Answer<MarketingContactFacts>>();
  region = new Map<string, Answer<PropertyRegionFacts | undefined>>();
  frequency: Answer<FrequencyPolicyAnswer> = UNDECIDED;
  approvers = new Set<string>();
  proposers = new Set<string>();
  /** The home and the requester of each service request (FIX-VS-011 F-3); an unknown request answers `undefined`. */
  requestFacts = new Map<string, Answer<ServiceRequestPropertyFacts | undefined>>();
  readonly calls: string[] = [];
  readonly frequencyRequests: FrequencyPolicyRequest[] = [];
  /** Run before the contact port answers: a test changes the facts between two reads. */
  onContactRead: (() => void) | undefined;

  readonly ports: GrowthPorts = {
    contact: {
      readMarketingContact: (userId, channel) => {
        this.calls.push(`contact:${channel}`);
        this.onContactRead?.();
        return settle(this.contact.get(`${userId}/${channel}`) ?? new Error('no contact scripted'));
      },
    },
    region: {
      readPropertyRegion: (propertyId) => {
        this.calls.push('region');
        return settle(this.region.has(propertyId) ? this.region.get(propertyId) : undefined);
      },
    },
    frequency: {
      evaluateFrequency: (request) => {
        this.calls.push('frequency');
        this.frequencyRequests.push(request);
        return settle(this.frequency);
      },
    },
    staffGrants: {
      lockApproverGrant: (_tx: Transaction, userId: string) => {
        this.calls.push('approver-grant');
        return Promise.resolve(this.approvers.has(userId));
      },
      proposerStillEligible: (_tx: Transaction, userId: string) => {
        this.calls.push('proposer-grant');
        return Promise.resolve(this.proposers.has(userId));
      },
    },
  };

  readonly serviceRequests: ServiceRequestPropertyPort = {
    readRequestFacts: (serviceRequestId) => {
      this.calls.push('request-facts');
      return settle(this.requestFacts.get(serviceRequestId));
    },
  };

  /** A person who consents and allows in-app, at a property in the open test region. */
  reachable(userId: string, propertyId: string): void {
    this.contact.set(`${userId}/in_app`, { consent: 'GRANTED', preference: 'ENABLED' });
    this.region.set(propertyId, { serviceRegionId: REGION_ID, regionOpen: true, archived: false });
  }
}

export interface Harness {
  readonly app: GrowthApplication;
  readonly scripted: ScriptedPorts;
  readonly sink: MemorySink;
  readonly outbox: Outbox;
}

export function composeFor(
  database: Database,
  options: Partial<
    Pick<GrowthApplicationDeps, 'consentFreshness' | 'attributionPolicy' | 'clock' | 'outbox'>
  > = {},
): Harness {
  const scripted = new ScriptedPorts();
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  const outbox = options.outbox ?? testOutbox();
  const app = composeGrowthApplication({
    database,
    logger,
    ports: scripted.ports,
    systemActors: TEST_REGISTRY,
    ...options,
    outbox,
  });
  return { app, scripted, sink, outbox };
}

/** A unit of work with the correlation an audit row needs (a request's, in production). */
export function withContext<T>(work: () => Promise<T>): Promise<T> {
  return runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
}

export const staff = (userId: string) => ({ type: 'user' as const, userId });
export const job = { type: 'system' as const, actorId: TEST_JOB_ACTOR_ID };

/** Three staff users: the drafter (who also validates, and so proposes), the approver, a third. */
export interface Staff {
  readonly drafter: string;
  readonly approver: string;
  readonly other: string;
}

export function newStaff(scripted: ScriptedPorts): Staff {
  const people = { drafter: randomUUID(), approver: randomUUID(), other: randomUUID() };
  scripted.proposers.add(people.drafter);
  scripted.approvers.add(people.approver);
  return people;
}

export const REASON = 'Autumn reminder agreed in the weekly planning call';
/** A run date a week ahead of now: a past date is refused (review nit). */
export const SCHEDULED_FOR = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

export interface Drafted {
  readonly campaignId: string;
  readonly versionId: string;
  readonly audienceId: string;
  /** The campaign's version after the draft. */
  readonly version: number;
}

type InTx = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;

/** A draft campaign with one version, its audience the in-app preference and the test region. */
export async function draft(app: GrowthApplication, inTx: InTx, drafter: string): Promise<Drafted> {
  const audienceId = randomUUID();
  await inTx((tx) =>
    app.commands.createSegment(tx, {
      actor: staff(drafter),
      segmentId: randomUUID(),
      newAudienceDefinitionId: audienceId,
      audienceDefinitionId: undefined,
      audienceDisplayName: 'In-app homeowners in the test region',
      attribute: 'COMMUNICATION_PREFERENCE',
      attributeValue: 'IN_APP',
      reason: REASON,
    }),
  );
  await inTx((tx) =>
    app.commands.createSegment(tx, {
      actor: staff(drafter),
      segmentId: randomUUID(),
      newAudienceDefinitionId: undefined,
      audienceDefinitionId: audienceId,
      audienceDisplayName: undefined,
      attribute: 'OPEN_SERVICE_REGION',
      attributeValue: REGION_ID,
      reason: REASON,
    }),
  );
  const campaignId = randomUUID();
  const created = await inTx((tx) =>
    app.commands.createCampaign(tx, {
      actor: staff(drafter),
      campaignId,
      campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
      displayName: 'Autumn furnace check',
      reason: REASON,
    }),
  );
  const versionId = randomUUID();
  const versioned = await inTx((tx) =>
    app.commands.createCampaignVersion(tx, {
      actor: staff(drafter),
      campaignId,
      expectedVersion: created.data.version,
      reason: REASON,
      campaignVersionId: versionId,
      triggerId: randomUUID(),
      audienceDefinitionId: audienceId,
    }),
  );
  return { campaignId, versionId, audienceId, version: versioned.data.version };
}

/** Validated by the drafter (who thereby proposes it); the campaign's version after. */
export async function validated(
  app: GrowthApplication,
  inTx: InTx,
  people: Staff,
): Promise<Drafted> {
  const d = await draft(app, inTx, people.drafter);
  const v = await inTx((tx) =>
    app.commands.validateCampaign(tx, {
      actor: staff(people.drafter),
      campaignId: d.campaignId,
      expectedVersion: d.version,
      reason: REASON,
      campaignVersionId: d.versionId,
    }),
  );
  return { ...d, version: v.data.version };
}

export interface Scheduled extends Drafted {
  readonly runId: string;
}

export async function scheduled(
  app: GrowthApplication,
  inTx: InTx,
  people: Staff,
): Promise<Scheduled> {
  const d = await validated(app, inTx, people);
  const runId = randomUUID();
  const s = await inTx((tx) =>
    app.commands.scheduleCampaign(tx, {
      actor: staff(people.approver),
      campaignId: d.campaignId,
      expectedVersion: d.version,
      reason: REASON,
      campaignVersionId: d.versionId,
      scheduledFor: SCHEDULED_FOR,
      campaignRunId: runId,
    }),
  );
  return { ...d, version: s.data.version, runId };
}

export async function running(
  app: GrowthApplication,
  inTx: InTx,
  people: Staff,
): Promise<Scheduled> {
  const s = await scheduled(app, inTx, people);
  const r = await inTx((tx) =>
    app.commands.startCampaignRun(tx, {
      actor: staff(people.approver),
      campaignId: s.campaignId,
      expectedVersion: s.version,
      reason: REASON,
    }),
  );
  return { ...s, version: r.data.version };
}

// FIX-GROW-004 Part A: the worker side over the same scripted ports ------------------------------

export interface WorkerHarness extends Harness {
  readonly worker: GrowthWorker;
}

/** The application and the worker over one database, scripted ports and the test registry. */
export function composeWorkerFor(
  database: Database,
  options: Partial<
    Pick<
      GrowthWorkerOptions,
      'consentFreshness' | 'clock' | 'audienceCandidates' | 'jobs' | 'outbox'
    >
  > = {},
): WorkerHarness {
  const harness = composeFor(database, {
    ...(options.outbox === undefined ? {} : { outbox: options.outbox }),
    ...(options.consentFreshness === undefined
      ? {}
      : { consentFreshness: options.consentFreshness }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const worker = createGrowthWorker({
    database,
    logger: createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: harness.sink,
      level: 'debug',
    }),
    ports: harness.scripted.ports,
    serviceRequests: harness.scripted.serviceRequests,
    outbox: harness.outbox,
    systemActors: TEST_REGISTRY,
    jobs: options.jobs ?? { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
    ...options,
  });
  return { ...harness, worker };
}

/** A canonical envelope of a consumed event (the producer's fields are a fixture's). */
export function envelope(
  eventType: string,
  payload: Record<string, unknown>,
  fields: Partial<EventEnvelope> = {},
): EventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Fixture',
    aggregate_id: randomUUID(),
    occurred_at: '2026-12-01T12:00:00.000Z',
    recorded_at: '2026-12-01T12:00:00.100Z',
    actor_type: 'user',
    actor_id: randomUUID(),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload,
    metadata: { producer: 'fixture', schema: `${eventType}.v1` },
    ...fields,
  };
}

/** One delivery through the platform marker, in one transaction, as the runner does. */
export function deliver(
  database: Database,
  consumer: EventConsumer,
  event: EventEnvelope,
): ReturnType<typeof consumeOnce> {
  return withContext(() =>
    database.transaction((tx) =>
      consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
        consumer.handle(handlerTx, event),
      ),
    ),
  );
}

export const consumerNamed = (list: readonly EventConsumer[], name: string): EventConsumer => {
  const found = list.find((c) => c.name === name);
  if (found === undefined) throw new Error(`no consumer ${name}`);
  return found;
};

/** A job run context with no stop; `bound` says whether the run bound is reached. */
export function jobContext(bound = false): JobRunContext {
  return {
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 45_000,
    boundReached: () => bound,
  };
}
