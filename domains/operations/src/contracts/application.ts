/**
 * @fixora/domain-operations/application - the composition-root entry (the FIX-ID-002 D5
 * `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). Since G-OPS-001-1 (reporting half, founder round 31) it holds
 * the Operations held report of the ADR-0017 account-deletion run: one consumer of
 * `ACCOUNT_ERASURE_REQUESTED` that writes one audit row naming every Operations table as held under
 * its retention class, and nothing else. The audit writer, the system-actor registry and the
 * retention registry default to the platform's; a suite injects its own.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';

import { createOperationsConsumers } from '../application/commands/erasure-held-report.js';

export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  OPERATIONS_HELD_REPORT_CONSUMER,
  OPERATIONS_HELD_REPORT_INTENT_CLAIM,
} from '../application/commands/erasure-held-report.js';
export type { HeldReport, HeldTable } from '../application/commands/erasure-held-report.js';

export interface OperationsWorkerDeps {
  /** A test registry; it also reaches the audit writer, so the actor is a registered one. */
  readonly systemActors?: SystemActorRegistry;
  /** A test retention registry; the platform's otherwise. */
  readonly retention?: RetentionRegistry;
}

export interface OperationsWorker {
  readonly consumers: readonly EventConsumer[];
}

/** The Operations part of `fixora-worker`: its event consumers. Nothing is scheduled. */
export function createOperationsWorker(deps: OperationsWorkerDeps = {}): OperationsWorker {
  const audit = (tx: Transaction, input: AuditEventInput) =>
    recordAuditEvent(
      tx,
      input,
      deps.systemActors === undefined ? {} : { registry: deps.systemActors },
    );
  return Object.freeze({
    consumers: createOperationsConsumers({
      audit,
      systemActors: deps.systemActors ?? SYSTEM_ACTORS,
      retention: deps.retention ?? RETENTION_CLASSES,
    }),
  });
}
