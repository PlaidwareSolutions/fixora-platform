import { type Telemetry, defineCounter } from '@fixora/platform-observability';
import type { TickResult } from '@fixora/platform-outbox';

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

/** Records one dispatch tick's outcome. */
export function recordTick(telemetry: Telemetry, result: TickResult): void {
  telemetry.counter(OUTBOX_DISPATCH_PUBLISHED).add(result.published);
  telemetry.counter(OUTBOX_DISPATCH_FAILED).add(result.failed);
  telemetry.counter(OUTBOX_DISPATCH_PARKED).add(result.parked);
}
