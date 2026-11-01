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
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface WorkflowHealthSampler {
  /** Starts one sample unless one is still running; never throws, never waits. */
  sample(): void;
  /** Resolves once the running sample, if any, has settled; the bootstrap awaits it before closing. */
  drain(): Promise<void>;
}

/**
 * The workflow health sampler of `fixora-worker` (FIX-OBS-003, decision D5): after a dispatch tick
 * it reads the outbox health and the queue depth and records them as gauges. The two reads are
 * independent, so one failing still records the other. A failure is logged once when it starts and
 * once when the read recovers, so an outage does not log on every tick; it never stops dispatch.
 */
export function workflowHealthSampler(
  options: WorkflowHealthSamplerOptions,
): WorkflowHealthSampler {
  const { telemetry, logger } = options;
  const now = options.now ?? (() => new Date());
  const pending = telemetry.gauge(OUTBOX_BACKLOG_PENDING);
  const parked = telemetry.gauge(OUTBOX_BACKLOG_PARKED);
  const oldestAge = telemetry.gauge(OUTBOX_BACKLOG_OLDEST_AGE);
  const openFailures = telemetry.gauge(JOB_FAILURES_OPEN);
  const jobs = telemetry.gauge(QUEUE_JOBS);
  const failing = { outbox: false, queues: false };
  const settle = (read: 'outbox' | 'queues', outcome: PromiseSettledResult<unknown>): void => {
    if (outcome.status === 'rejected') {
      if (!failing[read]) {
        logger.warn('workflow health sample failed', { read, ...describeError(outcome.reason) });
      }
      failing[read] = true;
    } else if (failing[read]) {
      failing[read] = false;
      logger.info('workflow health sample recovered', { read });
    }
  };
  const run = async (): Promise<void> => {
    const [outbox, queues] = await Promise.allSettled([
      options.readOutbox().then((health) => {
        pending.set(health.pending);
        parked.set(health.parked);
        oldestAge.set(
          health.oldestPendingRecordedAt === null
            ? 0
            : Math.max(0, now().getTime() - health.oldestPendingRecordedAt.getTime()),
        );
        openFailures.set(health.openFailures);
      }),
      options.readQueues().then((depths) => {
        for (const depth of depths) {
          for (const [state, count] of Object.entries(depth.counts)) {
            jobs.set(count, { queue: depth.queue, state });
          }
        }
      }),
    ]);
    settle('outbox', outbox);
    settle('queues', queues);
  };
  let running: Promise<void> | undefined;
  return Object.freeze({
    sample() {
      if (running !== undefined) return;
      running = run()
        .catch(() => undefined) // a logger fault never escapes
        .finally(() => {
          running = undefined;
        });
    },
    drain: () => running ?? Promise.resolve(),
  });
}
