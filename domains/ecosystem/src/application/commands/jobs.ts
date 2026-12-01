import type { Database, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { OUTBOUND_DELIVERY_SETTINGS } from '@fixora/platform-integrations';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import type { Integration, NewAttentionItem } from '../../domain/aggregates/model.js';
import { isOperatingIntegration } from '../../domain/state-machines/invariant-rules.js';
import { type DeliveryAttemptSettings, attemptDelivery } from './delivery-runner.js';
import { recordCatalogPage } from './integration-commands.js';
import { ATTENTION_RAISED_ACTION } from './outbox-sink.js';
import { fetchCatalogPage, probeConnection } from './partner-calls.js';
import { type EcosystemRuntime, type SystemActor, isResolvable } from './runtime.js';

/**
 * The six Ecosystem jobs of specification section 16 (FIX-ECO-004 plan section 6, D-10 to D-16), each
 * a `ScheduledJob` of the integration lane (D-13; OD-W10-16 A): a scheduler of its own inside
 * `fixora-worker`, so a slow or failing partner never delays a core job or an event consumer. Inside a
 * run, work is grouped by integration and taken round robin (`runPerIntegration`): every
 * integration's first unit before any integration's second, at most `integrationsInParallel`
 * integrations at once and one unit at a time for each (`perIntegrationConcurrency` 1), every partner
 * call under the FIX-ECO-006 deadline. A delivery the partner did not take (a timeout, an ambiguous
 * or a retryable answer) ends its integration's turn for the rest of the run, so hanging partners
 * cannot hold every lane until the bound before a healthy integration starts. The run stops between
 * units at its bound or the stop signal.
 *
 * - `DeliverWebhook`: the first attempt of every `PENDING` delivery (`delivery-runner.ts`).
 * - `WebhookDeliveryRetry`: every `RETRYING` delivery whose retry is due.
 * - `PartnerHealthCheck`: a connection probe of every operating integration whose adapter is
 *   composed; anything but `PASSED` raises an attention item and never moves the integration
 *   (OD-W10-11 A: no automatic degrade).
 * - `IntegrationSync`: this deployable's readiness for every operating integration (D-16): a
 *   credential reference that does not resolve, or an unretired endpoint with no current signing
 *   reference, raises an item.
 * - `CatalogSync`: one page of every catalogue feed staff have synced before (each checkpoint),
 *   through the port, written as `SyncExternalCatalog` writes it; an unusable page raises an item.
 * - `ExternalIdentifierReconciliation`: a Fixora subject mapped by more than one external id of one
 *   source raises `SUBJECT_MAPPED_TWICE` (D-16).
 *
 * An integration whose adapter is not composed (none is on `main`, OD-W10-03 A) is counted
 * `deferred` and nothing is written for it; the delivery jobs do not read its deliveries at all, and
 * read the others fairly per integration (`perIntegration` rows each), so neither a deferred
 * integration's rows nor a down partner's backlog can fill a run's page and starve another
 * integration (OD-W10-16 A). Every item holds closed codes and ids only (D-14).
 */

export const ECOSYSTEM_JOBS = Object.freeze({
  DELIVER_WEBHOOK: { actor: 'ecosystem.deliver-webhook', name: 'ecosystem-deliver-webhook' },
  WEBHOOK_DELIVERY_RETRY: {
    actor: 'ecosystem.webhook-delivery-retry',
    name: 'ecosystem-webhook-delivery-retry',
  },
  PARTNER_HEALTH_CHECK: {
    actor: 'ecosystem.partner-health-check',
    name: 'ecosystem-partner-health-check',
  },
  INTEGRATION_SYNC: { actor: 'ecosystem.integration-sync', name: 'ecosystem-integration-sync' },
  CATALOG_SYNC: { actor: 'ecosystem.catalog-sync', name: 'ecosystem-catalog-sync' },
  EXTERNAL_IDENTIFIER_RECONCILIATION: {
    actor: 'ecosystem.external-identifier-reconciliation',
    name: 'ecosystem-external-identifier-reconciliation',
  },
} as const);

export type EcosystemJobKey = keyof typeof ECOSYSTEM_JOBS;

export interface EcosystemJobSetting {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Rows one run reads; a bound on a run, not a business value. */
  readonly pageSize: number;
  /** The delivery jobs only: rows one run reads of one integration (OD-W10-16 A fairness). */
  readonly perIntegration?: number;
}

/**
 * The engineering settings of the integration lane (D-13): bounds of system-to-system work, not a
 * governed policy and not a founder value. The delivery retry count and backoff are FIX-ECO-006's
 * `OUTBOUND_DELIVERY_SETTINGS`, never restated here.
 */
export const ECOSYSTEM_JOB_SETTINGS = Object.freeze({
  integrationsInParallel: 4,
  perIntegrationConcurrency: 1,
  jobs: Object.freeze({
    DELIVER_WEBHOOK: { intervalMs: 15_000, runBoundMs: 120_000, pageSize: 100, perIntegration: 10 },
    WEBHOOK_DELIVERY_RETRY: {
      intervalMs: 30_000,
      runBoundMs: 120_000,
      pageSize: 100,
      perIntegration: 10,
    },
    PARTNER_HEALTH_CHECK: { intervalMs: 900_000, runBoundMs: 120_000, pageSize: 100 },
    INTEGRATION_SYNC: { intervalMs: 900_000, runBoundMs: 60_000, pageSize: 100 },
    CATALOG_SYNC: { intervalMs: 3_600_000, runBoundMs: 300_000, pageSize: 100 },
    EXTERNAL_IDENTIFIER_RECONCILIATION: {
      intervalMs: 3_600_000,
      runBoundMs: 60_000,
      pageSize: 100,
    },
  } satisfies Record<EcosystemJobKey, EcosystemJobSetting>),
});

export interface EcosystemJobDeps {
  readonly runtime: EcosystemRuntime;
  readonly database: Pick<Database, 'transaction'>;
  readonly systemActors: SystemActorRegistry;
  /** Test-only overrides; `ECOSYSTEM_JOB_SETTINGS` otherwise. */
  readonly settings?: Partial<Record<EcosystemJobKey, EcosystemJobSetting>>;
  readonly integrationsInParallel?: number;
  /** Test-only: FIX-ECO-006's `OUTBOUND_DELIVERY_SETTINGS` otherwise. */
  readonly delivery?: DeliveryAttemptSettings;
}

type Counts = Record<string, number>;

function actorOf(registry: SystemActorRegistry, key: string): SystemActor {
  const entry = registry.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) throw new TypeError(`${key}: no registered system actor`);
  return Object.freeze({ type: 'system', id: entry.actor_id });
}

const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

const bump = (counts: Counts, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

function warn(runtime: EcosystemRuntime, job: string, subjectId: string, error: unknown): void {
  try {
    runtime.logger.warn('ecosystem job unit failed', {
      job,
      subject_id: subjectId,
      error_code: isAppError(error) ? error.code : 'UNKNOWN',
    });
  } catch {
    // telemetry never fails the work
  }
}

/** What a unit of work tells the lane: go on with its integration, or leave it for this run. */
export type UnitVerdict = 'continue' | 'stop-integration';

/**
 * Runs `work` for every item, grouped by integration, fairly (OD-W10-16 A): round robin, one unit of
 * a group, then the group goes to the back of the queue, so every integration's first unit runs
 * before any integration's second; at most `parallel` groups at once and never two units of one
 * group at once (one call in flight per integration). A unit answering `stop-integration` (a partner
 * that did not take the delivery: a timeout, an ambiguous or a failed answer) ends its group for the
 * rest of the run, so several hanging partners cannot hold every lane until the bound before a
 * healthy integration starts. Returns whether the run stopped early at its bound or signal.
 */
export async function runPerIntegration<T>(
  items: readonly T[],
  integrationOf: (item: T) => string,
  parallel: number,
  context: JobRunContext,
  // any other answer (none, or 'continue') keeps the integration's turn
  work: (item: T) => Promise<unknown>,
): Promise<boolean> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = integrationOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  const queue = [...groups.values()];
  let interrupted = false;
  const lane = async (): Promise<void> => {
    for (let group = queue.shift(); group !== undefined; group = queue.shift()) {
      if (stopped(context)) {
        interrupted = true;
        return;
      }
      const item = group.shift();
      if (item === undefined) continue;
      const verdict = await work(item);
      if (verdict !== 'stop-integration' && group.length > 0) queue.push(group);
    }
  };
  const lanes = Math.max(1, Math.min(parallel, queue.length));
  await Promise.all(Array.from({ length: lanes }, () => lane()));
  return interrupted;
}

const result = (counts: Counts, interrupted: boolean): JobRunResult =>
  Object.freeze({
    outcome: interrupted ? 'interrupted' : (counts.failed ?? 0) > 0 ? 'partial' : 'succeeded',
    summary: { ...counts },
  });

/** Raises an item once per kind, subject and reason, with its audit row, in its own transaction. */
async function raise(
  deps: EcosystemJobDeps,
  actor: SystemActor,
  item: NewAttentionItem,
  resourceType: string,
): Promise<boolean> {
  return deps.database.transaction(async (tx: Transaction) => {
    const raised = await deps.runtime.attention.raiseAttentionItem(tx, item);
    if (raised.raised) {
      await deps.runtime.audit(tx, {
        actor,
        action: ATTENTION_RAISED_ACTION,
        resource: { type: resourceType, id: item.subjectId },
        after: {
          attention_item_id: raised.item.id,
          kind: raised.item.kind,
          reason_code: raised.item.reasonCode,
        },
      });
    }
    return raised.raised;
  });
}

function settingOf(deps: EcosystemJobDeps, key: EcosystemJobKey): EcosystemJobSetting {
  return deps.settings?.[key] ?? ECOSYSTEM_JOB_SETTINGS.jobs[key];
}

const parallelOf = (deps: EcosystemJobDeps): number =>
  deps.integrationsInParallel ?? ECOSYSTEM_JOB_SETTINGS.integrationsInParallel;

function deliveryJob(deps: EcosystemJobDeps, key: 'DELIVER_WEBHOOK' | 'WEBHOOK_DELIVERY_RETRY') {
  const { runtime } = deps;
  const job = ECOSYSTEM_JOBS[key];
  const setting = settingOf(deps, key);
  const actor = actorOf(deps.systemActors, job.actor);
  const state = key === 'DELIVER_WEBHOOK' ? 'PENDING' : 'RETRYING';
  const delivery = deps.delivery ?? {
    maxAttempts: OUTBOUND_DELIVERY_SETTINGS.maxAttempts,
    backoffMs: OUTBOUND_DELIVERY_SETTINGS.backoffMs,
  };
  return Object.freeze<ScheduledJob>({
    name: job.name,
    intervalMs: setting.intervalMs,
    runBoundMs: setting.runBoundMs,
    async run(context) {
      const counts: Counts = { scanned: 0, failed: 0 };
      const due = await deps.database.transaction((tx) =>
        runtime.deliveries.listDueDeliveries(tx, {
          state,
          now: runtime.clock(),
          limit: setting.pageSize,
          perIntegration: setting.perIntegration ?? setting.pageSize,
          adapterKeys: runtime.adapterKeys,
        }),
      );
      const interrupted = await runPerIntegration(
        due,
        (d) => d.integrationId,
        parallelOf(deps),
        context,
        async (d): Promise<UnitVerdict> => {
          bump(counts, 'scanned');
          try {
            const outcome = await attemptDelivery(runtime, deps.database, d.id, {
              actor,
              operation: job.name,
              settings: delivery,
            });
            bump(counts, outcome.toLowerCase());
            // the partner did not take it (a timeout, an ambiguous or a retryable answer): leave
            // this integration for the rest of the run, its other rows wait for the next one
            return outcome === 'RETRYING' ? 'stop-integration' : 'continue';
          } catch (error) {
            bump(counts, 'failed');
            warn(runtime, job.name, d.id, error);
            return 'stop-integration';
          }
        },
      );
      return result(counts, interrupted);
    },
  });
}

export const createDeliverWebhookJob = (deps: EcosystemJobDeps): ScheduledJob =>
  deliveryJob(deps, 'DELIVER_WEBHOOK');

export const createWebhookDeliveryRetryJob = (deps: EcosystemJobDeps): ScheduledJob =>
  deliveryJob(deps, 'WEBHOOK_DELIVERY_RETRY');

/** A job over every operating integration, one unit per integration. */
function integrationJob(
  deps: EcosystemJobDeps,
  key: 'PARTNER_HEALTH_CHECK' | 'INTEGRATION_SYNC' | 'CATALOG_SYNC',
  unit: (integration: Integration, actor: SystemActor, counts: Counts) => Promise<void>,
): ScheduledJob {
  const job = ECOSYSTEM_JOBS[key];
  const setting = settingOf(deps, key);
  const actor = actorOf(deps.systemActors, job.actor);
  return Object.freeze<ScheduledJob>({
    name: job.name,
    intervalMs: setting.intervalMs,
    runBoundMs: setting.runBoundMs,
    async run(context) {
      const counts: Counts = { scanned: 0, failed: 0 };
      const integrations = await deps.database.transaction((tx) =>
        deps.runtime.integrations.listOperatingIntegrations(tx, { limit: setting.pageSize }),
      );
      const interrupted = await runPerIntegration(
        integrations,
        (i) => i.id,
        parallelOf(deps),
        context,
        async (integration) => {
          bump(counts, 'scanned');
          try {
            await unit(integration, actor, counts);
          } catch (error) {
            bump(counts, 'failed');
            warn(deps.runtime, job.name, integration.id, error);
          }
        },
      );
      return result(counts, interrupted);
    },
  });
}

export function createPartnerHealthCheckJob(deps: EcosystemJobDeps): ScheduledJob {
  const { runtime } = deps;
  return integrationJob(deps, 'PARTNER_HEALTH_CHECK', async (integration, actor, counts) => {
    const adapter = runtime.adapter(integration.adapterKey);
    if (adapter?.adapterKey !== integration.adapterKey) {
      bump(counts, 'deferred');
      return;
    }
    const outcome = await probeConnection(runtime, adapter);
    if (outcome === 'PASSED') {
      bump(counts, 'passed');
      return;
    }
    // OD-W10-11 A: a person decides; the integration is never moved here
    const raised = await raise(
      deps,
      actor,
      {
        kind: 'PARTNER_HEALTH_CHECK_FAILED',
        partnerId: integration.partnerId,
        integrationId: integration.id,
        subjectId: integration.id,
        reasonCode: `TEST_${outcome}`,
        raisedAt: runtime.clock(),
      },
      'integration',
    );
    bump(counts, raised ? 'raised' : 'already_raised');
  });
}

export function createIntegrationSyncJob(deps: EcosystemJobDeps): ScheduledJob {
  const { runtime } = deps;
  return integrationJob(deps, 'INTEGRATION_SYNC', async (integration, actor, counts) => {
    const adapter = runtime.adapter(integration.adapterKey);
    if (adapter?.adapterKey !== integration.adapterKey) {
      bump(counts, 'deferred');
      return;
    }
    const reason = await deps.database.transaction(async (tx) => {
      const references = await runtime.integrations.listCredentialReferences(tx, integration.id);
      const current = references.filter((reference) => reference.retiredAt === null);
      if (current.some((reference) => !isResolvable(runtime, reference))) {
        return 'CREDENTIAL_UNRESOLVED';
      }
      const endpoints = await runtime.integrations.listWebhookEndpoints(tx, integration.id);
      const unsigned = endpoints.some(
        (endpoint) =>
          endpoint.retiredAt === null &&
          !current.some(
            (reference) =>
              reference.purpose === 'OUTBOUND_SIGNING' &&
              reference.webhookEndpointId === endpoint.id,
          ),
      );
      return unsigned ? 'SIGNING_REFERENCE_MISSING' : undefined;
    });
    if (reason === undefined) {
      bump(counts, 'ready');
      return;
    }
    const raised = await raise(
      deps,
      actor,
      {
        kind: 'INTEGRATION_SYNC_FAILED',
        partnerId: integration.partnerId,
        integrationId: integration.id,
        subjectId: integration.id,
        reasonCode: reason,
        raisedAt: runtime.clock(),
      },
      'integration',
    );
    bump(counts, raised ? 'raised' : 'already_raised');
  });
}

export function createCatalogSyncJob(deps: EcosystemJobDeps): ScheduledJob {
  const { runtime } = deps;
  const name = ECOSYSTEM_JOBS.CATALOG_SYNC.name;
  return integrationJob(deps, 'CATALOG_SYNC', async (integration, actor, counts) => {
    const adapter = runtime.adapter(integration.adapterKey);
    if (adapter?.adapterKey !== integration.adapterKey) {
      bump(counts, 'deferred');
      return;
    }
    const checkpoints = await deps.database.transaction((tx) =>
      runtime.checkpoints.listCheckpoints(tx, integration.id),
    );
    for (const checkpoint of checkpoints) {
      let page;
      try {
        // the call is made outside any transaction, under the FIX-ECO-006 deadline
        page = await fetchCatalogPage(runtime, adapter, checkpoint.cursorPosition);
      } catch {
        const raised = await raise(
          deps,
          actor,
          {
            kind: 'CATALOG_SYNC_FAILED',
            partnerId: integration.partnerId,
            integrationId: integration.id,
            subjectId: integration.id,
            reasonCode: 'PARTNER_UNAVAILABLE',
            raisedAt: runtime.clock(),
          },
          'integration',
        );
        bump(counts, raised ? 'raised' : 'already_raised');
        continue;
      }
      const fetched = page;
      const written = await deps.database.transaction(async (tx) => {
        // only an operating integration accepts partner data (FIX-ECO-003 D-7)
        const current = await runtime.integrations.loadIntegration(tx, integration.id);
        if (current === undefined || !isOperatingIntegration(current.state)) return undefined;
        return recordCatalogPage(runtime, tx, {
          integration: current,
          source: checkpoint.syncKey,
          page: fetched,
          actor,
          operation: name,
        });
      });
      if (written === undefined) bump(counts, 'not_operating');
      else counts.recorded = (counts.recorded ?? 0) + written.recorded;
    }
  });
}

export function createExternalIdentifierReconciliationJob(deps: EcosystemJobDeps): ScheduledJob {
  const { runtime } = deps;
  const key = 'EXTERNAL_IDENTIFIER_RECONCILIATION';
  const job = ECOSYSTEM_JOBS[key];
  const setting = settingOf(deps, key);
  const actor = actorOf(deps.systemActors, job.actor);
  return Object.freeze<ScheduledJob>({
    name: job.name,
    intervalMs: setting.intervalMs,
    runBoundMs: setting.runBoundMs,
    async run(context) {
      const counts: Counts = { scanned: 0, failed: 0 };
      const duplicates = await deps.database.transaction((tx) =>
        runtime.identifiers.listDuplicateMappings(tx, { limit: setting.pageSize }),
      );
      for (const duplicate of duplicates) {
        if (stopped(context)) return result(counts, true);
        bump(counts, 'scanned');
        try {
          const raised = await raise(
            deps,
            actor,
            {
              kind: 'IDENTIFIER_RECONCILIATION_DIFFERENCE',
              partnerId: duplicate.partnerId,
              integrationId: null,
              subjectId: duplicate.identifierId,
              reasonCode: 'SUBJECT_MAPPED_TWICE',
              raisedAt: runtime.clock(),
            },
            'external_identifier',
          );
          bump(counts, raised ? 'raised' : 'already_raised');
        } catch (error) {
          bump(counts, 'failed');
          warn(runtime, job.name, duplicate.identifierId, error);
        }
      }
      return result(counts, false);
    },
  });
}

/** The integration lane's six jobs, in the specification's order. */
export function createEcosystemJobs(deps: EcosystemJobDeps): readonly ScheduledJob[] {
  return Object.freeze([
    createPartnerHealthCheckJob(deps),
    createIntegrationSyncJob(deps),
    createCatalogSyncJob(deps),
    createDeliverWebhookJob(deps),
    createWebhookDeliveryRetryJob(deps),
    createExternalIdentifierReconciliationJob(deps),
  ]);
}
