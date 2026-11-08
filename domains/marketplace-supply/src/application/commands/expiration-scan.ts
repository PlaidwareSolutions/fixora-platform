import type { Database, Transaction } from '@fixora/platform-database';
import { systemActorId, SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { describeError } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import type { Credential } from '../../domain/aggregates/model.js';
import type { CredentialOperation } from '../../domain/state-machines/transitions.js';
import type { CredentialKind } from '../../domain/value-objects/vocabulary.js';
import type { DueCredential } from '../../infrastructure/repositories/job-repository.js';
import { credentialExpiredEvent, credentialExpiringEvent } from './supply-events.js';
import { type SupplyJobRuntime, derivedOperationId } from './job-runtime.js';

/**
 * `CredentialExpirationScan` and `InsuranceExpirationScan` (FIX-SUP-004 D-6, D-7; specification
 * section 16): scheduled jobs of `fixora-worker`, each running as its own registered system actor,
 * that take a credential through `EXPIRING` to `EXPIRED` (section 5 draws no direct edge).
 *
 * - **Expired first.** A `VERIFIED` or `EXPIRING` credential whose `expires_at` has passed moves to
 *   `EXPIRED`; a `VERIFIED` one goes through `EXPIRING` in the same transaction (two transitions, two
 *   audit rows, two events). Expiry never waits for a warning window, and eligibility does not wait
 *   for this job either (invariant 3 reads the expiry time).
 * - **Then the warning.** With a warning window set (OD-SUP-004-01, decided 2026-11-08: 30 days; set per environment, never in code), a
 *   `VERIFIED` credential expiring within it moves to `EXPIRING`. With no window set, nothing is
 *   marked early: the scan never invents a value.
 *
 * Each credential moves in a transaction of its own through the Supply transition service, with its
 * audit row and its event appended beside it, so a move and its event commit together or not at all.
 * The operation ids are derived from `(operation, credential)`: a crash-and-retry replays, and a
 * repeat run finds nothing to select (the status filter). A failing credential is logged with its
 * stable code and counted; the run goes on and ends `partial`. The job reads and moves no other
 * domain's data.
 */

export const CREDENTIAL_EXPIRATION_SCAN_JOB_NAME = 'supply-credential-expiration-scan';
export const INSURANCE_EXPIRATION_SCAN_JOB_NAME = 'supply-insurance-expiration-scan';
export const CREDENTIAL_EXPIRATION_SCAN_ACTOR_KEY = 'supply.credential-expiration-scan';
export const INSURANCE_EXPIRATION_SCAN_ACTOR_KEY = 'supply.insurance-expiration-scan';

/** The credentials one page of a scan loads: an engineering bound, not a business value. */
export const EXPIRATION_SCAN_PAGE = 100;

export interface ExpirationScanSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /**
   * How long before `expires_at` a verified credential moves to `EXPIRING`; `null` while the variable
   * is unset (OD-SUP-004-01 is decided, 30 days, 2026-11-08; the value is set per environment, never
   * in code): no credential is marked early.
   */
  readonly warningWindowMs: number | null;
}

interface ScanSpec {
  readonly name: string;
  readonly actorKey: string;
  readonly kinds: readonly CredentialKind[];
}

interface Phase {
  readonly statuses: readonly ('VERIFIED' | 'EXPIRING')[];
  readonly dueBy: Date;
  /** Also move the credential on to `EXPIRED`. */
  readonly expire: boolean;
}

function createScan(
  spec: ScanSpec,
  deps: {
    readonly runtime: SupplyJobRuntime;
    readonly database: Pick<Database, 'transaction'>;
    readonly settings: ExpirationScanSettings;
    readonly registry?: SystemActorRegistry;
  },
): ScheduledJob {
  const owner = `create ${spec.name}`;
  if (
    !isRecord(deps) ||
    !isRecord(deps.database) ||
    typeof deps.database.transaction !== 'function'
  ) {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const { runtime, database, settings } = deps;
  const window = settings.warningWindowMs;
  if (window !== null && (!Number.isSafeInteger(window) || window < 1)) {
    throw new TypeError(`${owner}: warningWindowMs must be null or a positive integer`);
  }
  const actor = {
    type: 'system' as const,
    id: systemActorId(spec.actorKey, deps.registry ?? SYSTEM_ACTORS),
  };
  const logger = runtime.logger.child({ job: spec.name });

  /** One transition of a credential, with its audit row and event, in the caller's transaction. */
  async function step(
    tx: Transaction,
    credential: { readonly id: string; readonly version: number },
    operation: Extract<CredentialOperation, 'markCredentialExpiring' | 'expireCredential'>,
  ): Promise<Credential> {
    const outcome = await runtime.transitions.runCredential(tx, {
      credentialId: credential.id,
      operationId: derivedOperationId(operation, credential.id),
      expectedVersion: credential.version,
      command: { operation },
    });
    if (outcome.replayed || outcome.transition === undefined) return outcome.credential;
    const moved = outcome.credential;
    const expiring = operation === 'markCredentialExpiring';
    await runtime.audit(tx, {
      actor,
      action: expiring ? 'credential.mark-expiring' : 'credential.expire',
      resource: { type: 'credential', id: moved.id },
      after: {
        operation,
        from: outcome.transition.from,
        to: outcome.transition.to,
        version: moved.version,
      },
    });
    const context = { actor, occurredAt: moved.statusChangedAt };
    await runtime.outbox.append(
      tx,
      expiring ? credentialExpiringEvent(context, moved) : credentialExpiredEvent(context, moved),
    );
    runtime.counters.moves.add(1, { job: spec.name, to: moved.status });
    return moved;
  }

  async function move(due: DueCredential, phase: Phase): Promise<void> {
    await database.transaction(async (tx) => {
      let current: { readonly id: string; readonly version: number; readonly status: string } = due;
      if (due.status === 'VERIFIED') current = await step(tx, due, 'markCredentialExpiring');
      if (phase.expire && current.status === 'EXPIRING')
        await step(tx, current, 'expireCredential');
    });
  }

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const asOf = runtime.clock();
    const phases: Phase[] = [
      { statuses: ['VERIFIED', 'EXPIRING'], dueBy: asOf, expire: true },
      ...(window === null
        ? []
        : [
            {
              statuses: ['VERIFIED'] as const,
              dueBy: new Date(asOf.getTime() + window),
              expire: false,
            },
          ]),
    ];
    let scanned = 0;
    let failed = 0;
    for (const phase of phases) {
      let after: { expiresAt: Date; id: string } | undefined;
      for (;;) {
        const page = await database.transaction((tx) =>
          runtime.jobs.listDueCredentials(tx, {
            kinds: spec.kinds,
            statuses: phase.statuses,
            dueBy: phase.dueBy,
            after,
            limit: EXPIRATION_SCAN_PAGE,
          }),
        );
        for (const due of page) {
          if (context.signal.aborted || context.boundReached()) {
            logger.info('expiration scan interrupted', { scanned, failed });
            return { outcome: 'interrupted', summary: { scanned, failed } };
          }
          scanned += 1;
          try {
            await move(due, phase);
          } catch (error) {
            failed += 1;
            logger.error('expiration scan move failed', {
              credential_id: due.id,
              ...describeError(error),
            });
          }
        }
        const last = page.at(-1);
        if (last === undefined || page.length < EXPIRATION_SCAN_PAGE) break;
        after = { expiresAt: last.expiresAt, id: last.id };
      }
    }
    logger.info('expiration scan run', { scanned, failed });
    return { outcome: failed > 0 ? 'partial' : 'succeeded', summary: { scanned, failed } };
  }

  return Object.freeze({
    name: spec.name,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}

type ScanDeps = Parameters<typeof createScan>[1];

/** `CredentialExpirationScan`: licences and other credentials (held by a technician or a contractor). */
export const createCredentialExpirationScan = (deps: ScanDeps): ScheduledJob =>
  createScan(
    {
      name: CREDENTIAL_EXPIRATION_SCAN_JOB_NAME,
      actorKey: CREDENTIAL_EXPIRATION_SCAN_ACTOR_KEY,
      kinds: ['LICENSE', 'OTHER'],
    },
    deps,
  );

/** `InsuranceExpirationScan`: insurance credentials, held by contractors only. */
export const createInsuranceExpirationScan = (deps: ScanDeps): ScheduledJob =>
  createScan(
    {
      name: INSURANCE_EXPIRATION_SCAN_JOB_NAME,
      actorKey: INSURANCE_EXPIRATION_SCAN_ACTOR_KEY,
      kinds: ['INSURANCE'],
    },
    deps,
  );
