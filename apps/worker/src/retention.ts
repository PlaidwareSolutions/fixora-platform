import {
  CONSUMER_MARKER_RETENTION,
  HTTP_IDEMPOTENCY_RETENTION,
  WEBHOOK_RECEIPT_RETENTION,
} from '@fixora/platform-idempotency';
import {
  DELIVERED_OUTBOX_RETENTION,
  RESOLVED_JOB_FAILURE_RETENTION,
} from '@fixora/platform-outbox';
import {
  RETENTION_CLASSES,
  type RetentionBindings,
  type RetentionRegistry,
  RetentionRegistryError,
  validateRetentionBindings,
  validateRetentionBudget,
  validateRetentionRegistry,
} from '@fixora/platform-retention';

/**
 * The retention classes of the platform packages this deployable expires, bound to their owner's
 * operation by class id (FIX-DATA-007, decisions D2 and D4). The classes owned by a DOMAIN (Supply's and
 * Fulfillment's operation keys) are bound in `bootstrap.ts`, the composition module: this module holds
 * no domain's application entry, so the architecture rule that no module reaches two domains'
 * application entries (`ARCH_ROUTE_SINGLE_APPLICATION`, ADR-0011 T1) stays whole. The merged
 * `RETENTION_BINDINGS` and `DEFAULT_WORKER_RETENTION` are exported from there. Each binding is the
 * export the registry names in its owner package (`bindings.test.ts`); the worker runs them through
 * `activeRetentionBindings`, so marking a class deferred in the registry (the requirement's Ops
 * Fallback) stops its expiry without an edit here.
 */
export const PLATFORM_RETENTION_BINDINGS: RetentionBindings = Object.freeze({
  'http-idempotency-key': HTTP_IDEMPOTENCY_RETENTION,
  'delivered-outbox-event': DELIVERED_OUTBOX_RETENTION,
  'resolved-job-failure': RESOLVED_JOB_FAILURE_RETENTION,
  // FIX-ID-004 D13: the consumer markers, activated with the first consumer runner
  'consumer-dedupe-marker': CONSUMER_MARKER_RETENTION,
  // G-COM-006-2 (ADR-0021 SC-9): the receipts of payment webhooks
  'webhook-receipt-marker': WEBHOOK_RECEIPT_RETENTION,
});

/**
 * The bindings of a registry's classes that are not deferred: a binding for a class the registry
 * marks deferred is left out, so stopping a class's expiry is the registry change alone (the
 * requirement's Ops Fallback) and the class is never run. A binding for an id the registry does not
 * hold is kept, so `validateRetentionBindings` still reports it (`RETENTION_BINDING_UNKNOWN`).
 */
export function activeRetentionBindings(
  registry: RetentionRegistry,
  bindings: RetentionBindings,
): RetentionBindings {
  const deferred = new Set(
    registry.filter((entry) => entry.status === 'deferred').map((entry) => entry.id),
  );
  return Object.freeze(
    Object.fromEntries(Object.entries(bindings).filter(([id]) => !deferred.has(id))),
  );
}

/** The registry and bindings the worker runs; the real ones unless a test passes its own. */
export interface WorkerRetention {
  readonly registry: RetentionRegistry;
  readonly bindings: RetentionBindings;
}

/** The real registry with the active classes of `bindings`: the worker's default, merged in `bootstrap.ts`. */
export function workerRetentionOf(bindings: RetentionBindings): WorkerRetention {
  return Object.freeze({
    registry: RETENTION_CLASSES,
    bindings: activeRetentionBindings(RETENTION_CLASSES, bindings),
  });
}

/**
 * The start-up check of decision D2: every finding of the registry, then of the bindings and the
 * per-run batch budget, thrown together as a `RetentionRegistryError` (codes and class ids only,
 * never a value) before the worker opens anything.
 */
export function assertWorkerRetention(retention: WorkerRetention, maxBatchesPerRun: number): void {
  const registryFindings = validateRetentionRegistry(retention.registry);
  const findings =
    registryFindings.length > 0
      ? registryFindings
      : [
          ...validateRetentionBindings(retention.registry, retention.bindings),
          ...validateRetentionBudget(retention.registry, maxBatchesPerRun),
        ];
  if (findings.length > 0) throw new RetentionRegistryError(findings);
}
