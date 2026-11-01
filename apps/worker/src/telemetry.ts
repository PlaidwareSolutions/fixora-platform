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

/**
 * The recorder of dispatch ticks: counters built once; an idle tick records nothing; a telemetry
 * fault never reaches the dispatcher.
 */
export function tickRecorder(telemetry: Telemetry): (result: TickResult) => void {
  const published = telemetry.counter(OUTBOX_DISPATCH_PUBLISHED);
  const failed = telemetry.counter(OUTBOX_DISPATCH_FAILED);
  const parked = telemetry.counter(OUTBOX_DISPATCH_PARKED);
  return (result) => {
    try {
      if (result.published > 0) published.add(result.published);
      if (result.failed > 0) failed.add(result.failed);
      if (result.parked > 0) parked.add(result.parked);
    } catch {
      // telemetry never fails the work it observes
    }
  };
}
