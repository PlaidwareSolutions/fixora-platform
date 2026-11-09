import { randomUUID } from 'node:crypto';

import type { AuditEventInput } from '@fixora/platform-audit';
import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import {
  type SupplyWorker,
  type SupplyWorkerOptions,
  createSupplyWorker,
} from '../../contracts/application.js';
import type { Credential } from '../../domain/aggregates/model.js';
import { credentialRepository } from '../../infrastructure/repositories/credential-repository.js';
import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import { newId, testOutbox } from '../../infrastructure/repositories/supply.test-support.js';

/**
 * Shared support of the FIX-SUP-004 job suites (test-only). A `JobRig` is the Supply worker over a
 * real database and a real outbox, with a clock the test moves and an audit writer that remembers
 * what committed; `runJob` runs a scheduled job once, under an ambient correlation, the way the
 * scheduler does.
 */

export const T0 = new Date('2026-11-08T12:00:00.000Z');
export const DAY = 86_400_000;
export const day = (n: number): Date => new Date(T0.getTime() + n * DAY);

export interface JobRig {
  readonly worker: SupplyWorker;
  readonly clock: { now: Date };
  readonly audits: { action: string; actorId: string; resourceId: string | undefined }[];
  readonly database: Database;
  readonly sink: ReturnType<typeof createMemorySink>;
  run(job: ScheduledJob, options?: { aborted?: boolean }): Promise<JobRunResult>;
}

export function buildJobRig(
  database: Database,
  overrides: Partial<SupplyWorkerOptions> = {},
  warningWindowMs: number | null = null,
): JobRig {
  const clock = { now: T0 };
  const audits: JobRig['audits'] = [];
  const sink = createMemorySink();
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  const worker = createSupplyWorker({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox: testOutbox(),
    requirements: { requirementsFor: () => Promise.resolve(null) },
    blocks: { blockStateOf: () => Promise.resolve('CLEAR') },
    serviceArea: { coverageOf: () => Promise.resolve('COVERED') },
    expiration: { intervalMs: 3_600_000, runBoundMs: 600_000, warningWindowMs },
    recalculation: { intervalMs: 300_000, runBoundMs: 240_000 },
    clock: () => clock.now,
    audit: (tx: Transaction, input: AuditEventInput) => {
      audits.push({
        action: input.action,
        actorId: input.actor.id,
        resourceId: input.resource?.id,
      });
      return recordAuditEvent(tx, input);
    },
    ...overrides,
  });
  return {
    worker,
    clock,
    audits,
    database,
    sink,
    run: (job, options = {}) => {
      const controller = new AbortController();
      if (options.aborted === true) controller.abort();
      const context: JobRunContext = {
        signal: controller.signal,
        correlationId: randomUUID(),
        runBoundMs: job.runBoundMs,
        boundReached: () => false,
      };
      return runWithContext(
        { correlation_id: context.correlationId, request_id: randomUUID() },
        () => job.run(context),
      );
    },
  };
}

/** An outbox that refuses the events of the named aggregates, and appends the rest for real. */
export function outboxRefusing(aggregateIds: readonly string[]): Outbox {
  const real = testOutbox();
  return {
    append: (tx, event) =>
      aggregateIds.includes(event.aggregate_id)
        ? Promise.reject(new Error('the outbox refused the event'))
        : real.append(tx, event),
  };
}

/**
 * A credential held by a contractor, set to `VERIFIED` (or another decided status) by SQL: the scan
 * is under test, not the verification command. The expiry is fixed once the row exists (the guard of
 * migration 0029), so the test chooses it here and moves the clock instead.
 */
export async function seedCredential(
  database: Database,
  input: {
    readonly kind: 'LICENSE' | 'INSURANCE' | 'OTHER';
    readonly expiresAt: Date;
    readonly status?: 'VERIFIED' | 'EXPIRING';
    readonly contractorId?: string;
  },
): Promise<Credential> {
  return database.transaction(async (tx) => {
    const contractorId =
      input.contractorId ??
      (await contractorRepository.createContractor(tx, { legalName: 'Fixture Scan LLC' })).id;
    const base = {
      contractorId,
      credentialCode: 'FIXTURE_CODE',
      submittedAt: T0,
      issuedAt: new Date(T0.getTime() - DAY),
      expiresAt: input.expiresAt,
    };
    const created =
      input.kind === 'LICENSE'
        ? await credentialRepository.createCredential(tx, {
            ...base,
            kind: 'LICENSE',
            license: {
              licenseNumber: 'needle-license-number-SUP4',
              issuingAuthority: 'Fixture Board',
              jurisdiction: 'US-TX',
              tradeId: null,
            },
          })
        : input.kind === 'INSURANCE'
          ? await credentialRepository.createCredential(tx, {
              ...base,
              kind: 'INSURANCE',
              insurance: {
                carrierName: 'Needle Carrier SUP4',
                policyNumber: 'needle-policy-number-SUP4',
                effectiveAt: new Date(T0.getTime() - DAY),
              },
            })
          : await credentialRepository.createCredential(tx, { ...base, kind: 'OTHER' });
    await tx.query(
      `UPDATE supply.credentials SET status = $2, decided_at = $3, decided_by_user_id = $4,
         status_changed_at = $3, version = version + 1 WHERE id = $1`,
      [created.credential.id, input.status ?? 'VERIFIED', T0, newId()],
    );
    const loaded = await credentialRepository.loadCredential(tx, created.credential.id);
    if (loaded === undefined) throw new Error('the seeded credential is missing');
    return loaded.credential;
  });
}

export { technicianRepository };
