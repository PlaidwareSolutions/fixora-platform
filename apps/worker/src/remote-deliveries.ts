import { AI_WORKER_DELIVERIES } from '@fixora/domain-diagnosis-ai/application';

import type { RemoteDelivery } from './redispatch.js';

/**
 * The deliveries another deployable makes, for the redispatch sweep (G-OPS-004-7): the AI worker's
 * two, from `ai-media`. `remote-deliveries.test.ts` holds this list equal to the queue routes, so a
 * new route without its finished marker, or the reverse, fails there.
 */
export const REMOTE_DELIVERIES: readonly RemoteDelivery[] = Object.freeze(
  AI_WORKER_DELIVERIES.map((delivery) =>
    Object.freeze({
      name: delivery.name,
      eventType: delivery.eventType,
      queue: 'ai-media' as const,
      failureJobTypes: delivery.failureJobTypes,
    }),
  ),
);
