import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import type { Database, Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import {
  type Logger,
  type MemorySink,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import type { JobRunContext } from '@fixora/platform-scheduler';

import {
  type CanonicalEvent,
  type CanonicalEventSource,
  type EvaluationConsentReader,
  type FactPosition,
  type IntelligenceJobSettings,
  type IntelligenceWorker,
  createIntelligenceWorker,
} from '../../contracts/application.js';

/**
 * Support of the FIX-INT-004 application suites: the real outbox over the registered contracts, a
 * scripted consent reader and canonical event source, envelopes as the dispatcher hands them to a
 * consumer, and one delivery through the platform marker. Test-only: it imports neither the test
 * runner nor a `/testing` entry. No value here is a founder value: the settle margin and the page
 * size are test settings.
 */

const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
export const contracts = loadEventContracts({ repositoryRoot: root });

export function testOutbox(): Outbox {
  return createOutbox({ contracts });
}

/** A registered system actor of the evaluation consumers, for a direct command call. */
export const PREDICTION_ACTOR = Object.freeze({
  type: 'system' as const,
  actorId: systemActorId('intelligence.evaluation-prediction'),
});

export function withContext<T>(work: () => Promise<T>): Promise<T> {
  return runWithContext(
    { correlation_id: randomUUID(), request_id: `request-${randomUUID()}` },
    work,
  );
}

/** The consent of each person, set per test; an unset person is `NOT_GRANTED`. */
export class ScriptedConsent {
  readonly answers = new Map<string, 'GRANTED' | 'NOT_GRANTED' | 'THROW' | 'OTHER'>();
  readonly asked: string[] = [];
  grant(userId: string): void {
    this.answers.set(userId, 'GRANTED');
  }
  readonly reader: EvaluationConsentReader = (userId) => {
    this.asked.push(userId);
    const answer = this.answers.get(userId) ?? 'NOT_GRANTED';
    if (answer === 'THROW') return Promise.reject(new Error('identity down'));
    return Promise.resolve(answer === 'OTHER' ? ('MAYBE' as 'GRANTED') : answer);
  };
}

const order = (a: CanonicalEvent, b: CanonicalEvent): number =>
  a.occurredAt.getTime() - b.occurredAt.getTime() ||
  (a.eventId === b.eventId ? 0 : a.eventId < b.eventId ? -1 : 1);

/** An in-memory canonical event source in source order; `refuse` makes every read throw. */
export class ScriptedSource implements CanonicalEventSource {
  events: CanonicalEvent[] = [];
  refuse = false;
  reads = 0;
  add(envelope: EventEnvelope): void {
    this.events.push({
      eventId: envelope.event_id,
      eventType: envelope.event_type,
      occurredAt: new Date(envelope.occurred_at),
      marketId: envelope.market_id,
    });
  }
  private sorted(types: readonly string[]): CanonicalEvent[] {
    return this.events.filter((e) => types.includes(e.eventType)).sort(order);
  }
  readAfter(
    _tx: Transaction,
    input: {
      readonly eventTypes: readonly string[];
      readonly after: FactPosition | null;
      readonly limit: number;
    },
  ): Promise<readonly CanonicalEvent[]> {
    this.reads += 1;
    if (this.refuse) return Promise.reject(new Error('the source refuses'));
    const after = input.after;
    return Promise.resolve(
      this.sorted(input.eventTypes)
        .filter(
          (e) =>
            after === null ||
            order(e, {
              eventId: after.sourceEventId,
              eventType: e.eventType,
              occurredAt: after.occurredAt,
              marketId: null,
            }) > 0,
        )
        .slice(0, input.limit),
    );
  }
  readNewest(
    _tx: Transaction,
    input: { readonly eventTypes: readonly string[] },
  ): Promise<FactPosition | null> {
    if (this.refuse) return Promise.reject(new Error('the source refuses'));
    const newest = this.sorted(input.eventTypes).at(-1);
    return Promise.resolve(
      newest === undefined
        ? null
        : { sourceEventId: newest.eventId, occurredAt: newest.occurredAt },
    );
  }
}

export const TEST_JOB_SETTINGS: IntelligenceJobSettings = Object.freeze({
  intervalMs: 1_000,
  runBoundMs: 30_000,
  pageSize: 3,
  settleMs: 3_600_000,
});

export interface WorkerHarness {
  readonly worker: IntelligenceWorker;
  readonly consent: ScriptedConsent;
  readonly source: ScriptedSource;
  readonly sink: MemorySink;
  readonly logger: Logger;
  /** The clock of the runtime; a test moves it. */
  now: Date;
}

export function composeWorkerFor(
  database: Database,
  options: { readonly now?: Date; readonly jobs?: IntelligenceJobSettings } = {},
): WorkerHarness {
  const sink = createMemorySink();
  const consent = new ScriptedConsent();
  const source = new ScriptedSource();
  const harness: { now: Date } = { now: options.now ?? new Date('2026-12-10T12:00:00.000Z') };
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  const worker = createIntelligenceWorker({
    database,
    logger,
    minimumGroupSize: null,
    outbox: testOutbox(),
    evaluationConsent: consent.reader,
    eventSource: source,
    jobs: options.jobs ?? TEST_JOB_SETTINGS,
    clock: () => harness.now,
  });
  return Object.assign(harness, { worker, consent, source, sink, logger });
}

/** An envelope as the dispatcher hands it to a consumer. */
export function envelopeOf(input: {
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly occurredAt?: Date;
  readonly marketId?: string | null;
  readonly eventId?: string;
}): EventEnvelope {
  const occurredAt = (input.occurredAt ?? new Date('2026-12-08T09:00:00.000Z')).toISOString();
  return {
    event_id: input.eventId ?? randomUUID(),
    event_type: input.eventType,
    event_version: 1,
    aggregate_type: 'Test',
    aggregate_id: randomUUID(),
    occurred_at: occurredAt,
    recorded_at: occurredAt,
    actor_type: 'user',
    actor_id: randomUUID(),
    market_id: input.marketId ?? null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload: input.payload,
    metadata: { producer: 'test', schema: `${input.eventType}.v1` },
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
