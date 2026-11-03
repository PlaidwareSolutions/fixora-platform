import {
  type Logger,
  type Telemetry,
  defineCounter,
  defineGauge,
  defineHistogram,
  describeError,
} from '@fixora/platform-observability';
import type { OutboxHealth, TickResult } from '@fixora/platform-outbox';
import type { QueueDepth } from '@fixora/platform-queues';

/**
 * The worker's dispatch instruments (FIX-OBS-002, decision D7; Initial Deployment Specification
 * section 47: processing, retry and failure counts). No label: the outbox dispatcher is one loop.
 */
export const OUTBOX_DISPATCH_PUBLISHED = defineCounter({
  name: 'outbox.dispatch.published',
  unit: '1',
  description: 'Outbox events published to the queue',
  labels: [],
});
export const OUTBOX_DISPATCH_FAILED = defineCounter({
  name: 'outbox.dispatch.failed',
  unit: '1',
  description: 'Outbox publish attempts that failed and will be retried',
  labels: [],
});
export const OUTBOX_DISPATCH_PARKED = defineCounter({
  name: 'outbox.dispatch.parked',
  unit: '1',
  description: 'Outbox events parked into platform.job_failures after their last attempt',
  labels: [],
});
export const OUTBOX_DISPATCH_LATENCY = defineHistogram({
  name: 'outbox.dispatch.latency',
  unit: 'ms',
  description: 'Time from an outbox event being recorded to its publication (FIX-OBS-003 D3)',
  labels: [],
});

/**
 * The workflow health gauges (FIX-OBS-003, decision D5; canonical event catalog section 29;
 * Initial Deployment Specification section 47). Labels are bounded by construction: the four
 * approved queue names and BullMQ's four job states.
 */
export const OUTBOX_BACKLOG_PENDING = defineGauge({
  name: 'outbox.backlog.pending',
  unit: '1',
  description: 'Outbox events not yet published and not parked: due now or waiting for a retry',
  labels: [],
});
export const OUTBOX_BACKLOG_PARKED = defineGauge({
  name: 'outbox.backlog.parked',
  unit: '1',
  description: 'Outbox events parked after their last attempt, waiting for an operator',
  labels: [],
});
export const OUTBOX_BACKLOG_OLDEST_AGE = defineGauge({
  name: 'outbox.backlog.oldest_age',
  unit: 'ms',
  description: 'Age of the oldest pending outbox event; 0 when none is pending',
  labels: [],
});
export const JOB_FAILURES_OPEN = defineGauge({
  name: 'jobs.failures.open',
  unit: '1',
  description: 'Open rows of platform.job_failures: work that needs a human',
  labels: [],
});
export const QUEUE_JOBS = defineGauge({
  name: 'queue.jobs',
  unit: '1',
  description: 'Jobs in an approved queue by BullMQ state',
  labels: ['queue', 'state'],
});

/**
 * The recorder of dispatch ticks: counters built once; an idle tick records nothing; a telemetry
 * fault never reaches the dispatcher.
 */
export function tickRecorder(telemetry: Telemetry): (result: TickResult) => void {
  const published = telemetry.counter(OUTBOX_DISPATCH_PUBLISHED);
  const failed = telemetry.counter(OUTBOX_DISPATCH_FAILED);
  const parked = telemetry.counter(OUTBOX_DISPATCH_PARKED);
  const latency = telemetry.histogram(OUTBOX_DISPATCH_LATENCY);
  return (result) => {
    try {
      if (result.published > 0) published.add(result.published);
      if (result.failed > 0) failed.add(result.failed);
      if (result.parked > 0) parked.add(result.parked);
      for (const ms of result.latenciesMs) latency.record(ms);
    } catch {
      // telemetry never fails the work it observes
    }
  };
}

export interface WorkflowHealthSamplerOptions {
  readonly telemetry: Telemetry;
  /** The outbox health read, in its own transaction (`readOutboxHealth`). */
  readonly readOutbox: () => Promise<OutboxHealth>;
  /** The depth of the approved queues (`QueueDepthReader.read`). */
  readonly readQueues: () => Promise<readonly QueueDepth[]>;
  /** How long one read may take before it counts as failed; the bootstrap passes the publish timeout. */
  readonly readTimeoutMs: number;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface WorkflowHealthSampler {
  /** Starts each read that is not still running; never throws, never waits. */
  sample(): void;
  /** Resolves once the running reads, if any, have settled; at most `readTimeoutMs` after they started. */
  drain(): Promise<void>;
}

const TIMED_OUT = Symbol('timed out');

/**
 * The workflow health sampler of `fixora-worker` (FIX-OBS-003, decision D5): after a dispatch tick
 * it reads the outbox health and the queue depth and records them as gauges. The two reads are
 * independent: each runs at most once at a time and is bounded by `readTimeoutMs`, so a hung or
 * failing read never holds back the other, the dispatch loop or shutdown. A failure is logged once
 * when it starts and once when the read recovers, so an outage does not log on every tick. A
 * telemetry fault is not a read failure: it is swallowed, as everywhere telemetry observes work.
 */
export function workflowHealthSampler(
  options: WorkflowHealthSamplerOptions,
): WorkflowHealthSampler {
  const { telemetry, logger, readTimeoutMs } = options;
  if (!Number.isSafeInteger(readTimeoutMs) || readTimeoutMs <= 0) {
    throw new TypeError('workflowHealthSampler: readTimeoutMs must be a positive integer');
  }
  const now = options.now ?? (() => new Date());
  const pending = telemetry.gauge(OUTBOX_BACKLOG_PENDING);
  const parked = telemetry.gauge(OUTBOX_BACKLOG_PARKED);
  const oldestAge = telemetry.gauge(OUTBOX_BACKLOG_OLDEST_AGE);
  const openFailures = telemetry.gauge(JOB_FAILURES_OPEN);
  const jobs = telemetry.gauge(QUEUE_JOBS);
  const recordOutbox = (health: OutboxHealth): void => {
    pending.set(health.pending);
    parked.set(health.parked);
    oldestAge.set(
      health.oldestPendingRecordedAt === null
        ? 0
        : Math.max(0, now().getTime() - health.oldestPendingRecordedAt.getTime()),
    );
    openFailures.set(health.openFailures);
  };
  const recordQueues = (depths: readonly QueueDepth[]): void => {
    for (const depth of depths) {
      for (const [state, count] of Object.entries(depth.counts)) {
        jobs.set(count, { queue: depth.queue, state });
      }
    }
  };
  const slot = <T>(
    read: 'outbox' | 'queues',
    fetch: () => Promise<T>,
    record: (value: T) => void,
  ) => {
    let running: Promise<void> | undefined;
    let failing = false;
    const run = async (): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => {
          resolve(TIMED_OUT);
        }, readTimeoutMs);
      });
      const attempt = Promise.resolve().then(fetch);
      attempt.catch(() => undefined); // a read that loses the race may still reject later
      try {
        const value = await Promise.race([attempt, bound]);
        if (value === TIMED_OUT)
          throw new TypeError(`the ${read} read exceeded ${String(readTimeoutMs)} ms`);
        if (failing) {
          failing = false;
          logger.info('workflow health sample recovered', { read });
        }
        try {
          record(value);
        } catch {
          // telemetry never fails the work it observes
        }
      } catch (error) {
        if (!failing)
          logger.warn('workflow health sample failed', { read, ...describeError(error) });
        failing = true;
      } finally {
        clearTimeout(timer);
      }
    };
    return {
      start(): void {
        if (running !== undefined) return;
        running = run()
          .catch(() => undefined) // a logger fault never escapes
          .finally(() => {
            running = undefined;
          });
      },
      settled: (): Promise<void> => running ?? Promise.resolve(),
    };
  };
  const slots = [
    slot('outbox', options.readOutbox, recordOutbox),
    slot('queues', options.readQueues, recordQueues),
  ];
  return Object.freeze({
    sample() {
      for (const s of slots) s.start();
    },
    drain: async () => {
      await Promise.all(slots.map((s) => s.settled()));
    },
  });
}

export interface SingleFlightSamplerOptions {
  /** Names the sample in the failure log line. */
  readonly name: string;
  /** One sample; expected to log its own read failures and resolve (`samplePolicyHealth`). */
  readonly run: () => Promise<void>;
  readonly logger: Logger;
}

/**
 * Runs a self-contained sample at most once at a time (FIX-RISK-002 D19: the Trust & Risk
 * placeholder gauge beside the workflow health): `sample()` starts a run unless one is still in
 * flight and never throws or waits; an unexpected rejection is logged by its code, never a value;
 * `drain()` resolves once the run in flight has settled, so no handle closes under it.
 */
export function singleFlightSampler(options: SingleFlightSamplerOptions): WorkflowHealthSampler {
  const { name, run, logger } = options;
  let running: Promise<void> | undefined;
  return Object.freeze({
    sample() {
      if (running !== undefined) return;
      // an async wrapper, so a synchronous throw of `run` becomes a rejection; `run` starts at once
      const started = (async () => {
        await run();
      })();
      running = started
        .catch((error: unknown) => {
          logger.error('fixora-worker sample failed', { sample: name, ...describeError(error) });
        })
        .finally(() => {
          running = undefined;
        });
    },
    drain: () => running ?? Promise.resolve(),
  });
}
