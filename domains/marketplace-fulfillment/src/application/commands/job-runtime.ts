import { createHash } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';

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

/**
 * A stable operation id: the same `(scope, parts)` always gives the same uuid, so a retry of a unit of
 * work that already committed replays (the command answers `unchanged`, a consumer's claim finds its
 * key) instead of acting twice. Not a secret, not random.
 */
export function derivedOperationId(scope: string, ...parts: readonly string[]): string {
  const hex = createHash('sha256')
    .update(`fulfillment:${scope}:${parts.join(':')}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The registered system actor of a Fulfillment job or consumer, by registry key. */
export function systemActorOf(runtime: FulfillmentRuntime, key: string): SystemActor {
  return Object.freeze({
    type: 'system' as const,
    id: systemActorId(key, runtime.systemActors ?? SYSTEM_ACTORS),
  });
}

/** An engineering bound on a loop that re-reads a list until it is empty. */
export const MAX_SWEEP_PAGES = 100;
