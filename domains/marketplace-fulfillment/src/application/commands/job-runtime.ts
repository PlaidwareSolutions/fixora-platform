import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';

import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import type { JobRepository } from '../../infrastructure/repositories/job-repository.js';
import type { FulfillmentRuntime, SystemActor } from './runtime.js';

/**
 * What the time-driven jobs and the consumers of `fixora-worker` share (FIX-FUL-004 D-7, D-10, D-12):
 * the command runtime (repositories, ports, sink, clock), the job repository, and the database whose
 * transactions the jobs open one unit of work at a time.
 */
export interface FulfillmentJobRuntime {
  readonly runtime: FulfillmentRuntime;
  readonly jobs: JobRepository;
  readonly database: Pick<Database, 'transaction'>;
}

/** The registered system actor of a Fulfillment job or consumer, by registry key. */
export function systemActorOf(runtime: FulfillmentRuntime, key: string): SystemActor {
  return Object.freeze({
    type: 'system' as const,
    id: systemActorId(key, runtime.systemActors ?? SYSTEM_ACTORS),
  });
}

export { derivedOperationId };

/** An engineering bound on a loop that re-reads a list until it is empty. */
export const MAX_SWEEP_PAGES = 100;
