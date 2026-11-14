import { FULFILLMENT_AGGREGATE_OPERATION_RETENTION } from '@fixora/domain-marketplace-fulfillment/application';
import { SUPPLY_AGGREGATE_OPERATION_RETENTION } from '@fixora/domain-marketplace-supply/application';
import {
  CONSUMER_MARKER_RETENTION,
  HTTP_IDEMPOTENCY_RETENTION,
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
 * The retention classes this deployable expires, bound to their owner's operation by class id
 * (FIX-DATA-007, decisions D2 and D4): exactly one per active class of `RETENTION_CLASSES`, none
 * for a deferred class. Each binding is the export the registry names in its owner package
 * (`bindings.test.ts`). A Wave 2 class adds one registry entry and one line here; the job and the
 * scheduler do not change. The worker runs these through `activeRetentionBindings`, so marking a
 * class deferred in the registry (the requirement's Ops Fallback) stops its expiry without an edit
 * here.
 */
export const RETENTION_BINDINGS: RetentionBindings = Object.freeze({
  'http-idempotency-key': HTTP_IDEMPOTENCY_RETENTION,
  'delivered-outbox-event': DELIVERED_OUTBOX_RETENTION,
  'resolved-job-failure': RESOLVED_JOB_FAILURE_RETENTION,
  // FIX-ID-004 D13: the consumer markers, activated with the first consumer runner
  'consumer-dedupe-marker': CONSUMER_MARKER_RETENTION,
  // FIX-SUP-004 D-12: the Supply operation keys (FD-14 statement 8, 30 days)
  'supply-aggregate-operation': SUPPLY_AGGREGATE_OPERATION_RETENTION,
  // FIX-FUL-004 D-16: the Fulfillment operation keys (FD-14 statement 8, 30 days)
  'fulfillment-aggregate-operation': FULFILLMENT_AGGREGATE_OPERATION_RETENTION,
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

export const DEFAULT_WORKER_RETENTION: WorkerRetention = Object.freeze({
  registry: RETENTION_CLASSES,
  bindings: activeRetentionBindings(RETENTION_CLASSES, RETENTION_BINDINGS),
});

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
