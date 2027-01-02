import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, deliverEvent } from '@fixora/platform-idempotency';
import {
  type MemorySink,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';

import {
  type ContactFactsAnswer,
  type EngagementApplication,
  type EngagementApplicationDeps,
  type EngagementWorker,
  type NoticeRecipientsPort,
  type PromotionalContactPolicyPort,
  type PromotionalDeliveryMode,
  composeEngagementApplication,
  createEngagementWorker,
  validateDeliverySettings,
} from '../../contracts/application.js';
import { NOTIFICATION_CATALOGUE } from '../../domain/value-objects/catalogue.js';

/**
 * Shared support of the FIX-ENG-004 integration suites (test-only): the application and the worker
 * composed as `fixora-worker` composes them, with the REAL outbox over the repository's event
 * contracts and the real system-actor registry, and scripted Customer & Identity and recipient
 * ports (the real adapters are proven by the worker suite).
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
export const contracts = loadEventContracts({ repositoryRoot: root });

export const newId = (): string => randomUUID();
export const actorOf = (key: string) =>
  Object.freeze({ type: 'system' as const, id: systemActorId(key, SYSTEM_ACTORS) });
export const STAFF = Object.freeze({ type: 'user' as const, userId: newId() });

export const SETTINGS = validateDeliverySettings(
  { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
  {
    maxAttempts: 3,
    settingsVersion: 1,
    backoffBaseMs: 60_000,
    backoffMaxMs: 900_000,
    staleSentAfterMs: 900_000,
  },
);

/** Runs as a request or a job does: with a correlation context (the audit writer needs it). */
export const inContext = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: newId(), request_id: `job-${newId()}` }, fn);

/** As the `owners` entry of a request: known, but nobody can answer its question (G-ID-009-4). */
export const NOBODY_CAN_ANSWER = 'nobody';

export interface World {
  readonly app: EngagementApplication;
  readonly worker: EngagementWorker;
  /** The scripted Customer & Identity answer per user; absent: the in-app basis, enabled. */
  readonly answers: Map<string, ContactFactsAnswer | Error>;
  /** The scripted owners: case -> user, request -> user, work order -> request. */
  readonly owners: Map<string, string | Error>;
  /** Who administers each company (FIX-CON-013 Part 3); absent: nobody. */
  readonly administrators: Map<string, readonly string[]>;
  /** The worker's clock, which a test moves. */
  now: Date;
  readonly outbox: Outbox;
  /** FIX-ENG-005: every log line of the application and the worker (the forbidden-content scan). */
  readonly logs: MemorySink;
}

export function newWorld(
  database: () => Database,
  options: {
    readonly outbox?: Outbox;
    readonly pageSize?: number;
    /** FIX-ENG-007 D-12: absent, `OFF`. */
    readonly promotionalDelivery?: PromotionalDeliveryMode;
    /** FIX-ENG-007 D-4 step 5: absent, the policy is undecided (`null`). */
    readonly promotionalPolicy?: PromotionalContactPolicyPort;
    /** FIX-ENG-007 Part B: the unsubscribe links, the opt-out port, the email channel, address and switch-on. */
    readonly extra?: Pick<
      EngagementApplicationDeps,
      | 'unsubscribeLinks'
      | 'marketingOptOut'
      | 'emailChannel'
      | 'deliveryAddress'
      | 'emailSwitchOn'
      | 'deliveryDrill'
    >;
  } = {},
): World {
  const answers = new Map<string, ContactFactsAnswer | Error>();
  const owners = new Map<string, string | Error>();
  const administrators = new Map<string, readonly string[]>();
  const outbox = options.outbox ?? createOutbox({ contracts });
  const logs = createMemorySink();
  const lookup = (id: string): Promise<string | null> => {
    const owner = owners.get(id);
    if (owner instanceof Error) return Promise.reject(owner);
    return Promise.resolve(owner ?? null);
  };
  const recipients: NoticeRecipientsPort = {
    diagnosticCaseOwner: lookup,
    serviceRequestRequester: lookup,
    homeownerQuestionAnswerer: async (id) => {
      const owner = await lookup(id);
      return owner === null ? null : { userId: owner === NOBODY_CAN_ANSWER ? null : owner };
    },
    companyAdministrators: (id) => Promise.resolve(administrators.get(id) ?? []),
    workOrderServiceRequest: lookup,
  };
  // a minute ahead of the database clock, so every instant the commands stamp is after created_at
  const now = new Date(Date.now() + 60_000);
  const world = { answers, owners, administrators, now, outbox, logs } as World;
  const deps = {
    logger: createLogger({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      sink: logs,
      level: 'debug',
    }),
    outbox,
    clock: () => world.now,
    contactFacts: {
      contactFacts(request: { readonly userId: string }) {
        const answer = answers.get(request.userId);
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve(answer ?? { consent: 'NOT_REQUIRED', preference: 'ENABLED' });
      },
    },
    recipients,
    ...(options.promotionalDelivery === undefined
      ? {}
      : { promotionalDelivery: options.promotionalDelivery }),
    ...(options.promotionalPolicy === undefined
      ? {}
      : { promotionalPolicy: options.promotionalPolicy }),
    ...(options.extra ?? {}),
  };
  Object.assign(world, {
    app: composeEngagementApplication({ ...deps, database: database() }),
    worker: createEngagementWorker({
      ...deps,
      database: database(),
      jobs:
        options.pageSize === undefined
          ? SETTINGS.jobs
          : { ...SETTINGS.jobs, pageSize: options.pageSize },
      retry: SETTINGS.retry,
    }),
  });
  return world;
}

/** The catalogue templates on in-app, created once per database (each with one version). */
export async function ensureCatalogueTemplates(
  app: EngagementApplication,
  inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
): Promise<void> {
  for (const entry of NOTIFICATION_CATALOGUE) {
    try {
      await inContext(() =>
        inTx((tx) =>
          app.commands.createTemplateVersion(tx, {
            actor: STAFF,
            operationId: newId(),
            templateKey: entry.templateKey,
            channel: 'IN_APP',
            subject: 'You have an update in Fixora',
            body: 'You have an update in Fixora.',
          }),
        ),
      );
    } catch {
      // already created by an earlier suite run on this database: one version is enough
    }
  }
}

export function envelope(
  eventType: string,
  payload: Record<string, unknown>,
  fields: Partial<EventEnvelope> = {},
): EventEnvelope {
  return {
    event_id: newId(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Fixture',
    aggregate_id: newId(),
    occurred_at: '2026-11-25T12:00:00.000Z',
    recorded_at: '2026-11-25T12:00:00.100Z',
    actor_type: 'user',
    actor_id: newId(),
    market_id: null,
    correlation_id: newId(),
    causation_id: null,
    payload,
    metadata: { producer: 'fixture', schema: `${eventType}.v1` },
    ...fields,
  };
}

/** One delivery through the platform marker, in one transaction, as the runner does. */
export function deliver(
  database: () => Database,
  consumer: EventConsumer,
  event: EventEnvelope,
): ReturnType<typeof deliverEvent> {
  return inContext(() =>
    // the worker's own path: the consumer's transaction, and the step around it when it has one
    deliverEvent((work) => database().transaction(work), consumer, event),
  );
}

export const consumerNamed = (list: readonly EventConsumer[], name: string): EventConsumer => {
  const found = list.find((c) => c.name === name);
  if (found === undefined) throw new Error(`no consumer ${name}`);
  return found;
};

/** A job run as the scheduler would start it. */
export const runJob = (job: { run: EngagementWorker['sendNotificationJob']['run'] }) =>
  inContext(() =>
    job.run({
      signal: new AbortController().signal,
      correlationId: newId(),
      runBoundMs: 45_000,
      boundReached: () => false,
    }),
  );
