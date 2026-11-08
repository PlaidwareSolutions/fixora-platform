import { createHash } from 'node:crypto';

import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import type { Counter, Logger } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

import type { CredentialRepository, TechnicianRepository } from '../../domain/aggregates/model.js';
import type { JobRepository } from '../../infrastructure/repositories/job-repository.js';
import type { TransitionService } from './transition-service.js';
import type {
  EligibilityBlockPort,
  EligibilityRequirementsPort,
  ServiceAreaPort,
} from '../ports/eligibility.js';
import type { ServiceZoneRepository } from '../../domain/aggregates/model.js';

/**
 * What the scheduled jobs of `fixora-worker` share (FIX-SUP-004 D-7, D-9): the repositories, the
 * transition service, the outbox and audit writer of the caller's transaction, and the clock the
 * transition service reads too (guard G-7 compares `expires_at` with it).
 */
export interface SupplyJobRuntime {
  readonly transitions: TransitionService;
  readonly credentials: CredentialRepository;
  readonly technicians: TechnicianRepository;
  readonly zones: ServiceZoneRepository;
  readonly jobs: JobRepository;
  readonly requirements: EligibilityRequirementsPort;
  readonly blocks: EligibilityBlockPort;
  readonly serviceArea: ServiceAreaPort;
  readonly outbox: Outbox;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly logger: Logger;
  readonly counters: {
    readonly moves: Counter;
    readonly newlyIneligible: Counter;
  };
  readonly clock: () => Date;
}

/**
 * A stable operation id for a system move: the same `(operation, aggregate)` always gives the same
 * uuid, so a retry of a move that already committed replays (the transition service answers
 * `replayed` and the job appends nothing) instead of moving twice. Not a secret, not random.
 */
export function derivedOperationId(operation: string, aggregateId: string): string {
  const hex = createHash('sha256').update(`supply:${operation}:${aggregateId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
