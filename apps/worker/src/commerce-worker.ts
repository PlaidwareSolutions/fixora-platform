import {
  RECONCILE_PAYMENTS_SETTINGS,
  composeCommerceApplication,
} from '@fixora/domain-commerce/application';
import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { type EventConsumer, consumeOnce, defineEventConsumer } from '@fixora/platform-idempotency';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

/**
 * The Commerce part of `fixora-worker` (FIX-COM-004 Part 1, plan D-7, D-8, D-13). Commerce is
 * composed over the worker's request pool and its one outbox, with **no payment provider** and no
 * port (OD-W6-17, OD-W6-09): the consumers read nothing of another domain and the sweep calls no
 * provider. Kept in a module of its own because a module imports at most one domain's application
 * entry (`ARCH_ROUTE_SINGLE_APPLICATION`).
 *
 * - The seven consumers of specification section 10, each wrapped by `defineEventConsumer`, so the
 *   runner validates the envelope (ADR-0011 E1) and runs it under `consumeOnce`.
 * - G-COM-DEL-1 (reporting half): `commerce.erasure-held-report`, the held report of the ADR-0017
 *   account-deletion run, bound here to the retention registry and to `consumeOnce` for its intent
 *   claim (Commerce takes neither package, FIX-COM-004 D-2); it erases nothing.
 * - `commerce-reconcile-payments`, the record-only sweep of unresolved provider-call intents
 *   (`ReconcilePayments` part 1): it stops between intents at the signal or the bound, an intent
 *   that fails is counted and left for the next run, and every unclear outcome is a reconciliation
 *   item a person resolves. Its summary holds counts only.
 */
export const RECONCILE_PAYMENTS_JOB_NAME = 'commerce-reconcile-payments';

export interface CommerceWorker {
  readonly consumers: readonly EventConsumer[];
  readonly reconcilePaymentsJob: ScheduledJob;
}

export function createCommerceWorker(deps: {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly outbox: Outbox;
  readonly clock?: () => Date;
}): CommerceWorker {
  const commerce = composeCommerceApplication({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    outbox: deps.outbox,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
  });
  const heldReport = commerce.erasureHeldReportConsumer({
    retention: RETENTION_CLASSES,
    claimOnce: async (tx, claim, work) =>
      (
        await consumeOnce(
          tx,
          { consumer: claim.consumer, event: { event_id: claim.eventId } },
          work,
        )
      ).outcome === 'applied'
        ? 'applied'
        : 'duplicate',
  });
  const consumers = [...commerce.consumers, heldReport].map((consumer) =>
    defineEventConsumer({
      name: consumer.name,
      eventType: consumer.eventType,
      versions: consumer.versions,
      handle: (tx, event) => consumer.handle(tx, event),
    }),
  );
  const reconcilePaymentsJob: ScheduledJob = Object.freeze({
    name: RECONCILE_PAYMENTS_JOB_NAME,
    intervalMs: RECONCILE_PAYMENTS_SETTINGS.intervalMs,
    runBoundMs: RECONCILE_PAYMENTS_SETTINGS.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      try {
        const summary = await commerce.jobs.reconcilePayments({
          shouldStop: () => context.signal.aborted || context.boundReached(),
        });
        const failed = summary.outcomes.failed ?? 0;
        return Object.freeze({
          outcome: summary.interrupted ? 'interrupted' : failed > 0 ? 'partial' : 'succeeded',
          summary: { examined: summary.examined, ...summary.outcomes },
        });
      } catch (error) {
        return Object.freeze({
          outcome: 'failed',
          summary: { examined: 0, error_code: isAppError(error) ? error.code : 'INTERNAL' },
        });
      }
    },
  });
  return Object.freeze({ consumers: Object.freeze(consumers), reconcilePaymentsJob });
}
