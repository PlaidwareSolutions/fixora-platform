import { POLICY_EFFECTIVE_DATE_JOB } from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  type LogSink,
  createLogger,
  createMemorySink,
  getContext,
  runWithContext,
} from '@fixora/platform-observability';
import { randomUUID } from 'node:crypto';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { createQueueConnection } from '@fixora/platform-queues';
import { createTestQueueHarness } from '@fixora/platform-queues/testing';
import { NOOP_TELEMETRY } from '@fixora/platform-observability';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import {
  type ActiveRetentionClass,
  RETENTION_CLASSES,
  RETENTION_EXPIRY_JOB_NAME,
  type RetentionOperation,
} from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { RETENTION_BINDINGS, startWorker } from './bootstrap.js';
import { FINISHED_JOB_CLEANUP_JOB_NAME } from './finished-jobs.js';

/**
 * The worker smoke test (FIX-EVT-003, decision D7): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with the bundled
 * migration set applied through the package runner since FIX-DEP-007 D4, so the ledger is current) and
 * the Redis named by `REDIS_URL`; the dispatcher ticks over an empty outbox, the abort signal stops it,
 * and everything closes. Without the ledger the migration gate holds the start until the stop signal,
 * which ends it with DATABASE_MIGRATION_PENDING. Since FIX-DATA-007 (AC-15) the scheduler runs the
 * retention expiry job beside the dispatcher: one run completes over the real classes, both loops
 * stop on the signal, and a stop that arrives during a batch (a test class whose operation waits on
 * a gate, bound through the `retention` option) lets that batch finish, records `interrupted` and
 * clears the lease before anything closes. Fails closed without either variable.
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-worker smoke test fails closed without it`);
  }
  if (name === 'DATABASE_URL') {
    const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
    if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  }
  return raw;
}

/** Hides the migration ledger for `body`, so the gate sees no ledger at all, and restores it. */
async function withoutLedger(admin: DatabaseTestAdmin, body: () => Promise<void>): Promise<void> {
  await admin.rows('ALTER TABLE platform.schema_versions RENAME TO schema_versions_gate_probe');
  try {
    await body();
  } finally {
    await admin.rows('ALTER TABLE platform.schema_versions_gate_probe RENAME TO schema_versions');
  }
}

const SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: required('DATABASE_URL'),
  REDIS_URL: required('REDIS_URL'),
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
  OUTBOX_DISPATCH_BATCH_SIZE: '10',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
  EVENT_CONSUMER_CONCURRENCY: '2',
  EVENT_CONSUMER_MAX_ATTEMPTS: '3',
  EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
  EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
  // above 5 s, so the redelivery job's derived bound (twice this) differs from its 10 s floor
  EVENT_CONSUMER_JOB_TIMEOUT_MS: '6000',
  EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
  ACCOUNT_DELETION_INTERVAL_MS: '86400000',
  ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
});

interface RunStateRow {
  readonly last_outcome: string | null;
  readonly lease_token: string | null;
  readonly lease_expires_at: Date | null;
  readonly last_started_at: Date | null;
  readonly last_finished_at: Date | null;
  readonly last_succeeded_at: Date | null;
  readonly last_summary: unknown;
  readonly last_correlation_id: string | null;
  readonly [column: string]: unknown;
}

const RUN_STATE_SQL = `SELECT last_outcome, lease_token, lease_expires_at, last_started_at,
  last_finished_at, last_succeeded_at, last_summary, last_correlation_id
  FROM platform.scheduled_jobs WHERE job_name = $1`;

/** A test-only class run first, whose operation holds its batch until the gate opens. */
const GATED_CLASS: ActiveRetentionClass = Object.freeze({
  id: 'gated-probe',
  owner: 'apps/worker tests',
  table: 'none (the operation deletes nothing)',
  classification: 'INTERNAL',
  description: 'A test-only class whose batch waits on a gate, so the stop arrives during it.',
  status: 'active',
  window: Object.freeze({ days: 30 }),
  source: 'test',
  sourceText: 'test only',
  operation: 'GATED_PROBE_RETENTION',
});

function gatedOperation(): {
  readonly operation: RetentionOperation;
  readonly entered: Promise<void>;
  open(): void;
  calls(): number;
} {
  let calls = 0;
  let enter: () => void = () => undefined;
  let open: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    entered,
    open: () => {
      open();
    },
    calls: () => calls,
    operation: {
      async expire() {
        calls += 1;
        enter();
        await gate;
        return { deleted: 0 };
      },
      oldestOverdue: () => Promise.resolve(null),
    },
  };
}

describe('fixora-worker bootstrap against real services', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      // FIX-DEP-007 D4: the bundled set through the package runner, so the migration gate passes
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-15: starts, ticks over the empty outbox while one retention run completes, stops both on the signal and closes everything', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    await admin.rows('DELETE FROM platform.scheduled_jobs');
    const controller = new AbortController();
    const ticks: unknown[] = [];
    const exporter = createMemoryExporter();
    const jobsRan = new Set<unknown>();
    const stopWhenBothRan = (): void => {
      // FIX-RISK-004 D8: the retention job and the policy effective-date job each ran once
      if (
        ticks.length >= 2 &&
        jobsRan.has(RETENTION_EXPIRY_JOB_NAME) &&
        jobsRan.has(POLICY_EFFECTIVE_DATE_JOB)
      ) {
        controller.abort(); // FIX-EVT-003B: named, not counted, now that a fourth job finishes quickly
      }
    };
    const observed: LogSink = {
      write(record) {
        sink.write(record);
        if (record.message === 'scheduled job finished') {
          jobsRan.add(record.job);
          stopWhenBothRan();
        }
      },
    };
    const run = startWorker({
      source: SOURCE(),
      signal: controller.signal,
      sink: observed,
      telemetryExporter: exporter,
      onTick: (result) => {
        ticks.push(result);
        stopWhenBothRan();
      },
    });
    await run;
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks[0]).toEqual({ claimed: 0, published: 0, failed: 0, parked: 0, latenciesMs: [] });
    const messages = sink.records.map((r) => r.message);
    // FIX-OBS-003: the sampler read the real outbox and the real queues and drained before close
    expect(messages).not.toContain('workflow health sample failed');
    const gauges = new Set(
      exporter.records.flatMap((r) =>
        r.kind === 'metric' && r.instrument === 'gauge' ? [r.name] : [],
      ),
    );
    expect([...gauges].sort()).toEqual([
      // G-ENG-005-3: Engagement's notices waiting for a person, over the real engagement schema
      'engagement.notification.failed_final',
      'engagement.notification.failed_final.oldest_age',
      'engagement.notification.needs_person',
      'engagement.notification.needs_person.oldest_age',
      'jobs.failures.open',
      'outbox.backlog.oldest_age',
      'outbox.backlog.parked',
      'outbox.backlog.pending',
      'queue.jobs',
      'retention.overdue.oldest_age',
      'scheduler.last_success.age',
      'trust_risk.policy.placeholder_active', // FIX-RISK-002 D19, over the real risk schema
      'trust_risk.policy_version.window_closed_active', // FIX-RISK-004 D11, after the job's run
      'trust_risk.risk_findings.open', // FIX-RISK-006 D-11, per severity of the scale
    ]);
    expect(messages).not.toContain('trust-risk policy health sample failed');
    expect(messages).not.toContain('engagement workflow health sample failed');
    // G-ENG-005-3 D-2: both channels, zero included, on the empty schema
    expect(
      exporter.records.flatMap((r) =>
        r.kind === 'metric' && r.name === 'engagement.notification.failed_final'
          ? [`${String(r.labels.channel)}=${String(r.value)}`]
          : [],
      ),
    ).toEqual(expect.arrayContaining(['IN_APP=0', 'EMAIL=0']));
    expect(messages).not.toContain('fixora-worker sample failed');
    expect(messages).toContain('database migrations current');
    expect(messages).toContain('fixora-worker started: outbox dispatcher running');
    expect(
      sink.records.find((r) => r.message === 'fixora-worker started: outbox dispatcher running'),
    ).toMatchObject({ declared_policies: 21 }); // G-FUL-002-1 (Q7a) the unreached homeowner; G-SVC-006-1 the minimum job price; FIX-COM-002 Part 3 the payout release rule; FIX-RISK-009 D-3 the claim outcome list; FIX-RISK-008 D-3 the complaint category list; FIX-COM-002 the fee and refund policies; FIX-RISK-007 D-2 the incident reason list; FIX-FUL-006 the booking blocks; FIX-SVC-002 review M4 the completion evidence policy; FIX-DIAG-002 D-8 safety check; FIX-RISK-013 D-2 technician compliance; FIX-FUL-002 matching, scheduling, eligibility freshness; FIX-DIAG-008 deletion veto window; FIX-VS-003 Part 2b the five onboarding step policies
    expect(messages).toContain('fixora-worker scheduler running');
    // FIX-SUP-004: the Supply consumers and the three Supply jobs are composed
    expect(
      sink.records.find((r) => r.message === 'fixora-worker consumer runner running'),
    ).toMatchObject({
      consumers: expect.arrayContaining([
        'supply.policy-version-activated',
        'supply.eligibility-block-created',
        'supply.eligibility-block-cleared',
        // FIX-RISK-009 D-13 (W6-C6): Supply's CLAIM_OPENED consumer, which records nothing
        'supply.claim-opened',
        // FIX-FUL-004: the five Fulfillment consumers
        'fulfillment.technician-suspended',
        'fulfillment.eligibility-block-created',
        'fulfillment.technician-availability-changed',
        'fulfillment.diagnostic-result-ready',
        // FIX-SVC-004 D-10: the assignment ends at completion
        'fulfillment.work-completed',
        // G-FUL-DEL-1 (reporting half): the Marketplace Fulfillment held report of the ADR-0017 run
        'marketplace-fulfillment.erasure-held-report',
        // FIX-SVC-004 D-7, D-8: the two Service Execution consumers
        'service-execution.technician-assigned',
        'service-execution.technician-arrived',
        // G-SVC-DEL-1: the Service Execution held report in the account-deletion run
        'service-execution.erasure-held-report',
        // G-FUL-002-1 step 3: started work whose assignment has ended
        'service-execution.work-started',
        'service-execution.visit-cancelled',
        // FIX-ENG-004 section 4: the six notice consumers, the projection and the erasure participant
        'engagement.diagnostic-result-ready',
        'engagement.technician-assigned',
        'engagement.appointment-scheduled',
        'engagement.scope-change-requested',
        'engagement.work-completed',
        'engagement.privacy-export-ready',
        'engagement.preference-changed',
        // FIX-HO-014 Part 4 (P4-1): RequestReview on the sign-off
        'engagement.customer-signed-off',
        // FIX-ENG-008 Part B (D-7): the attribution of a sign-up to a referral
        'engagement.user-registered',
        'engagement.deletion-due',
        'engagement.erasure-requested',
        'engagement.deletion-cleared',
        'engagement.deletion-vetoed',
        // FIX-GROW-004 Part B: the two consumers of Engagement's settling events
        'growth.notification-delivered',
        'growth.notification-failed',
        // FIX-VS-011 (OD-W9-10 A): what followed a reminder, recorded as facts
        'growth.service-requested',
        'growth.work-completed',
        // G-OPS-001-1 (reporting half): the Operations held report of the ADR-0017 run
        'operations.erasure-held-report',
        // FIX-OPS-004 Part A2 (plan D-20): the timeline consumers, one per source event type
        'ops-timeline.service_execution.work_order_created',
        // G-COM-004-1 step 1: the cancelled work order is on the timeline
        'ops-timeline.service_execution.work_order_cancelled',
        // G-COM-004-1 step 3: so is a card hold that was freed
        'ops-timeline.commerce.payment_authorization_voided',
        // G-SUP-DEL-1 (reporting half): the Marketplace Supply held report of the ADR-0017 run
        'marketplace-supply.erasure-held-report',
        // G-ECO-DEL-1 (reporting half): the Ecosystem held report of the ADR-0017 run
        'ecosystem.erasure-held-report',
        // FIX-ECO-004 section 5: the three delivery consumers of the integration-health events
        'ecosystem.deliver-integration-activated',
        'ecosystem.deliver-integration-degraded',
        'ecosystem.deliver-integration-disabled',
        // FIX-HOME-008 D-15: the five completed-work learning consumers
        'home-intelligence.service-requested',
        'home-intelligence.work-completed',
        'home-intelligence.technician-finding-recorded',
        'home-intelligence.part-installed',
        'home-intelligence.service-outcome-recorded',
        // FIX-SVC-008 D-16: the technician-confirmed equipment facts
        'home-intelligence.part-installed-equipment-facts',
        // FIX-COM-004 D-8: the seven Commerce consumers of specification section 10
        'commerce.scope-confirmed',
        'commerce.scope-change-approved',
        'commerce.work-completed',
        'commerce.customer-signed-off',
        'commerce.claim-opened',
        'commerce.claim-closed',
        'commerce.eligibility-block-created',
        // G-COM-004-1 step 3: the hold of a cancelled job
        'commerce.work-order-cancelled',
        // G-COM-DEL-1 (reporting half): the Commerce held report of the ADR-0017 run
        'commerce.erasure-held-report',
        // FIX-RISK-011 D-6: the three Trust & Risk payment consumers (record only, OD-W6-22)
        'trust-risk.payment-authorization-failed',
        'trust-risk.payment-capture-failed',
        'trust-risk.payment-captured',
        // FIX-INT-004 D-2: the eight projection consumers of ProjectCanonicalEvents
        'intelligence.project-safety-escalated',
        'intelligence.project-human-review-requested',
        'intelligence.project-ai-analysis-completed',
        'intelligence.project-diagnostic-result-ready',
        'intelligence.project-manual-dispatch-required',
        'intelligence.project-job-accepted',
        'intelligence.project-job-offered',
        'intelligence.project-service-requested',
        // FIX-INT-004 D-7 to D-12: EvaluateModels and the consent withdrawal
        'intelligence.evaluation-case-created',
        'intelligence.evaluation-prediction',
        'intelligence.evaluation-human-review',
        'intelligence.evaluation-service-requested',
        'intelligence.evaluation-work-order-created',
        'intelligence.evaluation-technician-finding',
        'intelligence.evaluation-service-outcome',
        'intelligence.consent-withdrawn',
        // FIX-INT-004 D-13: the ADR-0017 erasure participant
        'intelligence.deletion-due',
        'intelligence.erasure-requested',
        'intelligence.deletion-cleared',
        'intelligence.deletion-vetoed',
      ]) as string[],
    });
    // FIX-ENG-004 review M-4: the Engagement erasure pass is never scheduled by the build (the
    // runbook gate: only after OD-ENG-004-02, and together with Identity's pass)
    expect(
      (
        sink.records.find((r) => r.message === 'fixora-worker scheduler running')?.jobs as string[]
      ).filter((name) => /erasure|hard-delete/.test(name)),
    ).toEqual([]);
    // FIX-PROD-005: with the switch unset neither half of the erasure decisions is composed
    expect(
      sink.records.find((r) => r.message === 'fixora-worker started: outbox dispatcher running'),
    ).toMatchObject({ account_erasure_decisions: false });
    expect(
      sink.records.find((r) => r.message === 'fixora-worker scheduler running')?.jobs,
    ).not.toContain('trust-risk-deletion-sweep');
    expect(
      sink.records.find((r) => r.message === 'fixora-worker consumer runner running')?.consumers,
    ).not.toContain('trust-risk.identity-deletion-requested');
    // FIX-HOME-009 AC-3 (D-7): no MaintenanceDueScan or WarrantyExpirationScan while OD-W7-05 and
    // OD-W7-10 are open
    expect(
      (
        sink.records.find((r) => r.message === 'fixora-worker scheduler running')?.jobs as string[]
      ).filter((name) => /maintenance|warrant/i.test(name)),
    ).toEqual([]);
    // FIX-ECO-004 D-13 (OD-W10-16 A): the six Ecosystem jobs run on the integration lane only, never
    // on the core scheduler
    expect(
      (
        sink.records.find((r) => r.message === 'fixora-worker scheduler running')?.jobs as string[]
      ).filter((name) => name.startsWith('ecosystem')),
    ).toEqual([]);
    expect(
      sink.records.find((r) => r.message === 'fixora-worker integration lane running'),
    ).toMatchObject({
      jobs: [
        'ecosystem-partner-health-check',
        'ecosystem-integration-sync',
        'ecosystem-catalog-sync',
        'ecosystem-deliver-webhook',
        'ecosystem-webhook-delivery-retry',
        'ecosystem-external-identifier-reconciliation',
      ],
      integrations_in_parallel: 4,
      per_integration_concurrency: 1,
    });
    // FIX-SVC-004 D-11: no Service Execution job is scheduled in Wave 5
    expect(
      (
        sink.records.find((r) => r.message === 'fixora-worker scheduler running')?.jobs as string[]
      ).filter((name) => name.startsWith('service')),
    ).toEqual([]);
    expect(sink.records.find((r) => r.message === 'fixora-worker scheduler running')).toMatchObject(
      {
        jobs: expect.arrayContaining([
          // FIX-RISK-009 D-12: the report-only claim monitor
          'trust-risk-claim-sla-monitor',
          'supply-credential-expiration-scan',
          'supply-insurance-expiration-scan',
          'supply-eligibility-recalculation',
          // FIX-FUL-004: the four Fulfillment jobs (FIX-FUL-009: the two matching jobs behind the switch)
          'fulfillment-expire-job-offers',
          'fulfillment-match-service-request',
          'fulfillment-dispatch-retry',
          'fulfillment-unfulfilled-request-escalation',
          // FIX-ENG-004 D-9, D-10: the two Engagement delivery jobs
          'engagement-send-notification',
          'engagement-retry-delivery',
          // FIX-GROW-004 D-9, D-10: the two Growth campaign jobs
          'growth-evaluate-campaign-audience',
          'growth-process-campaign-recipients',
          // FIX-COM-004 D-7: ReconcilePayments part 1 (record-only)
          'commerce-reconcile-payments',
          // FIX-COM-004 Part 3 (P3-D11): the trigger of the provider sweep on the payments queue
          'commerce-reconcile-provider-facts',
          // FIX-EVT-003B: the redispatch sweep; G-PLAT-EVT-REDELIVER-1 D-4: the operator's redelivery
          'event-redispatch',
          'event-redelivery',
          // G-PROD-005-1: finished jobs leave every queue within 30 days
          'finished-job-cleanup',
          // FIX-INT-004 section 6: the two Intelligence jobs (the erasure pass is not scheduled)
          'intelligence-compute-metrics',
          'intelligence-rebuild-analytics-projection',
        ]) as string[],
      },
    );
    // G-PLAT-EVT-REDELIVER-1 re-review m-d: the redelivery job's bound and interval are derived
    // from the configured consumer job timeout (6 s): bound 12 s, interval 17 s
    expect(sink.records.find((r) => r.message === 'fixora-worker scheduler running')).toMatchObject(
      { redelivery_run_bound_ms: 12_000, redelivery_interval_ms: 17_000 },
    );
    // FIX-ID-006 Part C activation: with no export key set, no export consumer or job is composed
    const defaultConsumers = sink.records.find(
      (r) => r.message === 'fixora-worker consumer runner running',
    )?.consumers as string[];
    const defaultJobs = sink.records.find((r) => r.message === 'fixora-worker scheduler running')
      ?.jobs as string[];
    // the section writers end in `.privacy-export` (`engagement.privacy-export-ready` is a notice)
    expect(defaultConsumers.filter((name) => name.endsWith('.privacy-export'))).toEqual([]);
    expect(defaultJobs.filter((name) => name.includes('privacy-export'))).toEqual([]);
    // D11: start-up lists the active and the deferred classes, ids only
    expect(sink.records.find((r) => r.message === 'retention expiry job ready')).toMatchObject({
      active_classes: [
        'http-idempotency-key',
        'delivered-outbox-event',
        'resolved-job-failure',
        'consumer-dedupe-marker', // FIX-ID-004 D13
        'supply-aggregate-operation', // FIX-SUP-004 D-12
        'fulfillment-aggregate-operation', // FIX-FUL-004 D-16
        'webhook-receipt-marker', // G-COM-006-2
        'identity-privacy-export', // FIX-ID-006 Part C, founder round 15
        'service-aggregate-operation', // FIX-SVC-004 D-12
        'commerce-aggregate-operation', // FIX-COM-004 Part 4
        'engagement-aggregate-operation', // FIX-ENG-004 D-13
        'ecosystem-aggregate-operation', // FIX-ECO-002 D-16
        'growth-aggregate-operation', // FIX-GROW-004 D-14
      ],
      deferred_classes: [
        'other-webhook-receipt-marker',
        'diagnosis-raw-media',
        // FIX-SVC-001 D-14: every service table, deferred (OD-W5-11; the key class active since FIX-SVC-004)
        'service-work-order',
        'service-technician-finding',
        'service-scope-version',
        'service-scope-confirmation',
        'service-scope-change',
        'service-work-task',
        'service-installed-part',
        'service-completion-evidence',
        'service-technician-completion',
        'service-customer-signoff',
        'service-outcome',
        // FIX-SVC-002 review M3 (migration `_service-rejection-path-and-completion-decision.sql`)
        'service-rejection-path-choice',
        // FIX-SVC-006 D-13 (migration `_service-scope-price.sql`)
        'service-scope-version-price',
        'service-scope-version-price-line',
        // FIX-HO-014 Part 3: the homeowner's statements of a problem (OD-W5-11)
        'service-customer-concern',
        // FIX-SVC-007 D-10 (migration `_service-exception-records.sql`): deferred (OD-W8-12)
        'service-needs-person-record',
        'service-refused-completion',
        // FIX-COM-001 D-14: every commerce table, deferred (OD-W6-14; the key class until FIX-COM-004)
        'commerce-payment',
        'commerce-payment-authorization',
        'commerce-payment-capture',
        'commerce-platform-fee',
        'commerce-payee-amount',
        'commerce-processing-fee',
        'commerce-refund',
        'commerce-dispute',
        'commerce-payout',
        'commerce-payout-adjustment',
        'commerce-reconciliation-item',
        'commerce-provider-event',
        'commerce-customer-payment-profile-reference',
        // FIX-COM-002 (migration 0071)
        'commerce-provider-call-intent',
        // FIX-COM-004 Part 1 (migration 0082)
        'commerce-payout-claim-hold',
        'commerce-work-order-service-fact',
        // FIX-COM-004 Part 2 (migration 0092)
        'commerce-provider-event-fact',
        'commerce-provider-event-fact-amount',
        'commerce-reconciliation-item-operation',
        // FIX-COM-004 Part 3 (migration 0113)
        'commerce-provider-event-fact-sweep',
        'commerce-provider-call-read-attempt',
        // G-COM-005-2 (migration 0149)
        'commerce-provider-event-fact-sweep-failure',
        // G-COM-005-5: the staff checks of a payment's disputes
        'commerce-dispute-check',
        // G-COM-005-16: what the bank gave back, as such a check showed it
        'commerce-dispute-check-return',
        // FIX-COM-002 Part 3 (P3-D15): the payee references and the release intents
        'commerce-payee-provider-reference',
        'commerce-payout-release-intent',
        // G-COM-005-9 (migration 0153)
        'commerce-payout-release-repeat',
        // G-COM-002-1 (migration 0127)
        'commerce-customer-reference-intent',
        // FIX-COM-002 Part 11 (migration 0146)
        'commerce-payee-onboarding-intent',
        // OD-COM-002-06: who had a hand in setting up a company's account
        'commerce-payee-setup-person',
        // G-COM-002-31 (migration 0162)
        'commerce-check-failure',
        'commerce-kept-hold-charge',
        'commerce-kept-hold-decision',
        'commerce-false-charge-review',
        // FIX-COM-005 box 4
        'commerce-item-settlement',
        'commerce-payout-list-check',
        'commerce-found-payout',
        'commerce-hold-look',
        'commerce-request-confirmer',
        // G-COM-005-13: the staff checks of an earlier refund
        'commerce-refund-check',
        // G-COM-002-16: a request that never arrived
        'commerce-not-taken-read',
        'commerce-not-taken-read-hold',
        'commerce-not-taken-confirmation',
        'commerce-payout-outcome-review',
        // G-COM-002-7: what the provider said about a company's account
        'commerce-payee-status-reading',
        'commerce-payee-status-item',
        // G-COM-006-3: the provider's events nobody could read
        'commerce-unreadable-provider-event',
        // G-COM-005-17: what two people settled about a refund
        'commerce-refund-confirmation',
        // G-COM-005-37: a refund that failed after it was recorded as paid
        'commerce-refund-take-back',
        'commerce-found-refund',
        'commerce-found-refund-record',
        'commerce-found-refund-look',
        'commerce-found-refund-take-back',
        // G-COM-005-40: money of a refund given back another way, and who confirmed it
        'commerce-refund-outside-record',
        'commerce-refund-outside-decision',
        // G-COM-005-41: Fixora's fee as the provider showed it
        'commerce-refund-fee-reading',
        // FIX-ENG-001 D-13: every engagement table, deferred (OD-W7-14)
        'engagement-message-template',
        'engagement-template-version',
        'engagement-notification',
        'engagement-delivery-attempt',
        'engagement-preference-projection',
        'engagement-suppression',
        'engagement-review',
        // FIX-ENG-004 D-12 (the key class active since FIX-ENG-004 D-13)
        'engagement-erasure-intent',
        // FIX-ENG-006 D-9: the email spend guard's claims, deferred (OD-W7-14)
        'engagement-email-send-claim',
        'engagement-promotional-send', // FIX-ENG-007 D-14
        'engagement-marketing-opt-out-request', // FIX-ENG-007 D-11
        // FIX-ENG-008 D-10: the referral and its attributions, deferred (OD-W9-21 A)
        'engagement-referral',
        'engagement-referral-attribution',
        // FIX-RISK-007 D-12: the incident record, deferred (OD-RISK-007-01)
        'risk-incident',
        // FIX-RISK-008 D-15: the complaint records, deferred (OD-RISK-008-03)
        'risk-complaint',
        'risk-complaint-transition',
        // FIX-RISK-009 D-14: the claim records, deferred (OD-W6-14)
        'risk-claim',
        'risk-claim-evidence',
        'risk-claim-transition',
        // FIX-RISK-011 D-10: the payment facts and fraud signals, deferred (OD-W6-14)
        'risk-payment-fact',
        'risk-fraud-signal',
        // FIX-COM-006 D-12: the provider-call record of ADR-0019, deferred (OD-W6-14)
        'payment-provider-call',
        'payment-provider-call-amount',
        'payment-payout-read', // G-COM-002-10
        'payment-call-answer', // G-COM-002-13
        'payment-call-answer-amount', // G-COM-005-13
        'payment-closed-call-charge',
        'payment-closed-call-fee',
        'payment-closed-call-read',
        // G-PLAT-EVT-REDELIVER-1 (plan D-2): the operator's redelivery requests, deferred (no period)
        'event-redelivery-request',
        // FIX-HOME-008 D-12: the service-history projections, deferred (OD-W7-14 period)
        'home-service-request-link',
        'home-service-history-entry',
        'home-service-history-finding',
        'home-installed-part-projection',
        'home-service-history-outcome',
        // FIX-SVC-008 D-15: the equipment-fact consumer's ledger, deferred (OD-W7-14 period)
        'home-part-equipment-fact-record',
        // FIX-HOME-009 D-16: the homeowner's records, deferred (OD-W7-14 period)
        'home-warranty',
        'home-maintenance-record',
        // FIX-ID-008 D-10: the contact address, deferred (OD-W7-14)
        'identity-contact-address',
        // FIX-ID-009: the staff role-change proposals, deferred (G-ID-RET-1)
        'identity-role-change-request',
        // FIX-DIAG-011: the AI rollout record, deferred (G-DIAG-RET-1)
        'diagnosis-ai-rollout',
        // FIX-DIAG-012: the AI provider cost record, deferred (G-DIAG-RET-1)
        'diagnosis-ai-provider-call',
        'diagnosis-label-read-call',
        // FIX-ECO-001 D-17: every ecosystem table, deferred (OD-W10-07; the key class until FIX-ECO-002)
        'ecosystem-partner',
        'ecosystem-partner-organization',
        'ecosystem-integration',
        'ecosystem-integration-credential-ref',
        'ecosystem-webhook-endpoint',
        'ecosystem-webhook-delivery',
        'ecosystem-partner-entitlement',
        'ecosystem-external-identifier',
        'ecosystem-external-catalog-ref',
        'ecosystem-sync-checkpoint',
        'ecosystem-attention-item', // FIX-ECO-004 D-14
        // FIX-OPS-001 D-13: every operations table, deferred (OD-W8-12)
        'operations-queue',
        'operations-case',
        'operations-assignment',
        'operations-escalation',
        'operations-internal-note',
        'operations-manual-action',
        'operations-sla',
        'operations-runbook-reference',
        'operations-case-signal',
        'operations-timeline-entry',
        // FIX-GROW-001 D-17: every growth record, deferred (OD-W9-21; the key class active since FIX-GROW-004 D-14)
        'growth-audience-definition',
        'growth-segment',
        'growth-campaign',
        'growth-campaign-version',
        'growth-campaign-trigger',
        'growth-eligibility-rule',
        'growth-suppression-rule',
        'growth-campaign-run',
        'growth-campaign-recipient',
        'growth-attribution',
        'growth-lifecycle-state',
        'growth-erasure-intent',
        // FIX-INT-001 D-15: every intelligence table, deferred (OD-W9-21; the key class until FIX-INT-002)
        'intelligence-event-projection',
        'intelligence-analytics-fact',
        'intelligence-metric-definition',
        'intelligence-metric-value',
        'intelligence-metric-value-source',
        'intelligence-experiment',
        'intelligence-experiment-assignment',
        'intelligence-model-evaluation',
        'intelligence-aggregate-operation',
        // FIX-INT-004 D-14: the evaluation links and the erasure tombstones, deferred
        'intelligence-evaluation-link',
        'intelligence-erasure-intent',
        // G-SUP-DEL-1 (found 2026-11-29): every other supply table, deferred (OD-W3-09, OD-SUP-RET-01)
        'supply-trade',
        'supply-skill',
        'supply-contractor',
        'supply-technician',
        'supply-service-profile',
        'supply-technician-skill',
        'supply-equipment-expertise',
        'supply-job-preference',
        'supply-minimum-ticket',
        'supply-availability',
        'supply-background-check',
        'supply-training-record',
        'supply-service-zone',
        'supply-credential',
        'supply-license',
        'supply-insurance-policy',
        'supply-evidence-object',
        'supply-manual-confirmation',
        'supply-eligibility-recalculation-request',
        'supply-eligibility-decision',
        'supply-contractor-agreement-acceptance',
        // G-FUL-DEL-1 (registered 2026-11-29): every other fulfillment table, deferred (OD-FUL-RET-01)
        'fulfillment-service-request',
        'fulfillment-request-availability-window',
        'fulfillment-match-candidate',
        'fulfillment-job-offer',
        'fulfillment-decision',
        'fulfillment-assignment',
        'fulfillment-dispatch-attempt',
        'fulfillment-appointment',
        'fulfillment-appointment-reschedule',
        'fulfillment-eta-record',
        'fulfillment-technician-operational-location',
      ],
    });
    const finished = sink.records.find(
      (r) => r.message === 'scheduled job finished' && r.job === RETENTION_EXPIRY_JOB_NAME,
    );
    expect(finished).toMatchObject({ job: RETENTION_EXPIRY_JOB_NAME, outcome: 'succeeded' });
    // FIX-RISK-004 D8: the policy effective-date job ran on the same scheduler, nothing due
    expect(
      sink.records.find(
        (r) => r.message === 'scheduled job finished' && r.job === POLICY_EFFECTIVE_DATE_JOB,
      ),
    ).toMatchObject({ outcome: 'succeeded' });
    const [policyState] = await admin.rows<RunStateRow>(RUN_STATE_SQL, [POLICY_EFFECTIVE_DATE_JOB]);
    expect(policyState).toMatchObject({ last_outcome: 'succeeded', lease_token: null });
    expect(policyState?.last_summary).toEqual({
      selected: 0,
      retired: 0,
      skipped: 0,
      failed: 0,
      limited: false,
    });
    expect(messages.at(-1)).toBe('fixora-worker stopped');
    expect(messages.indexOf('scheduled job finished')).toBeLessThan(
      messages.indexOf('fixora-worker stopped'),
    );
    const [state] = await admin.rows<RunStateRow>(RUN_STATE_SQL, [RETENTION_EXPIRY_JOB_NAME]);
    expect(state).toMatchObject({
      last_outcome: 'succeeded',
      lease_token: null,
      lease_expires_at: null,
    });
    expect(state?.last_succeeded_at).toBeInstanceOf(Date);
    expect(state?.last_finished_at).toBeInstanceOf(Date);
    expect(state?.last_summary).toEqual({
      batches: 13, // FIX-SVC-004 D-12: + service-aggregate-operation; FIX-COM-004 Part 4: + commerce; G-COM-006-2: + webhook-receipt-marker; FIX-ENG-004 D-13: + engagement; FIX-ECO-002 D-16: + ecosystem; FIX-GROW-004 D-14: + growth
      deleted: 0,
      classes: [
        'http-idempotency-key',
        'delivered-outbox-event',
        'resolved-job-failure',
        'consumer-dedupe-marker',
        'supply-aggregate-operation',
        'fulfillment-aggregate-operation',
        'webhook-receipt-marker', // G-COM-006-2
        'identity-privacy-export',
        'service-aggregate-operation',
        'commerce-aggregate-operation',
        'engagement-aggregate-operation',
        'ecosystem-aggregate-operation',
        'growth-aggregate-operation',
      ].map((data_class) => ({
        data_class,
        outcome: 'completed',
        batches: 1,
        deleted: 0,
        limited: false,
      })),
    });
    expect(JSON.stringify(sink.records)).not.toContain(required('REDIS_URL'));
  });

  test('FIX-ID-006 Part C activation: with storage, the export values and the job cadence set, both section consumers and both export jobs are composed and run', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    await admin.rows('DELETE FROM platform.scheduled_jobs');
    const controller = new AbortController();
    const memory = createMemorySink();
    const finished = new Map<unknown, unknown>();
    const exportJobs = ['privacy-export-preparation', 'privacy-export-cleanup'];
    const observed: LogSink = {
      write(record) {
        memory.write(record);
        if (record.message === 'scheduled job finished') {
          finished.set(record.job, record.outcome);
          if (exportJobs.every((name) => finished.has(name))) controller.abort();
        }
      },
    };
    const storeCalls: string[] = [];
    const never = (name: string) => () => {
      storeCalls.push(name);
      return Promise.reject(new Error('the stand-in store is never called: no export exists'));
    };
    await startWorker({
      source: {
        ...SOURCE(),
        R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        R2_BUCKET: 'fixora-development-private',
        R2_ACCESS_KEY: 'fixture-access-key-value',
        R2_SECRET_KEY: 'fixture-secret-key-value',
        STORAGE_SIGNED_URL_TTL_SECONDS: '900',
        PRIVACY_EXPORT_FAIL_AFTER_MS: '2592000000',
        PRIVACY_EXPORT_READY_WINDOW_MS: '604800000',
        PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: '300',
        PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: '10000',
        PRIVACY_EXPORT_JOB_INTERVAL_MS: '60000',
        PRIVACY_EXPORT_JOB_RUN_BOUND_MS: '30000',
      },
      signal: controller.signal,
      sink: observed,
      createObjectStore: (options) =>
        ({
          bucket: options.settings.bucket,
          signUpload: never('signUpload'),
          signRead: never('signRead'),
          inspect: never('inspect'),
          delete: never('delete'),
          list: never('list'),
        }) as unknown as ReturnType<
          NonNullable<Parameters<typeof startWorker>[0]['createObjectStore']>
        >,
    });
    expect(
      memory.records.find((r) => r.message === 'fixora-worker consumer runner running'),
    ).toMatchObject({
      consumers: expect.arrayContaining([
        'home-intelligence.privacy-export',
        'diagnosis-ai.privacy-export',
        // FIX-ENG-004 D-11: Identity now expects the engagement section
        'engagement.privacy-export',
        // FIX-PROD-005 plan section 17: and what the person booked
        'marketplace-fulfillment.privacy-export',
        'service-execution.privacy-export',
      ]) as string[],
    });
    expect(
      memory.records.find((r) => r.message === 'fixora-worker scheduler running'),
    ).toMatchObject({ jobs: expect.arrayContaining(exportJobs) as string[] });
    // nothing was requested: both jobs ran once over an empty table and touched no object
    expect(exportJobs.map((name) => finished.get(name))).toEqual(['succeeded', 'succeeded']);
    expect(storeCalls).toEqual([]);
    expect(JSON.stringify(memory.records)).not.toContain('fixture-secret-key-value');
  });

  test.each([
    ['unset', {}, false],
    [
      'on',
      {
        APP_ENV: 'staging',
        ENGAGEMENT_PROMOTIONAL_DELIVERY: 'test',
        WORKER_FIXTURE_COMPOSITION: 'true',
        WORKER_FIXTURE_AUDIENCE: JSON.stringify({
          '5c6d7e8f-1a2b-4c3d-8e4f-000000000001': [
            {
              userId: '5c6d7e8f-1a2b-4c3d-8e4f-0000000000a1',
              propertyId: '5c6d7e8f-1a2b-4c3d-8e4f-0000000000b1',
            },
          ],
        }),
        WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00.000Z',
      },
      true,
    ],
  ] as const)(
    'FIX-PLAT-011: with the fixture switch %s the real bootstrap composes the deployed worker or the fixture one, and the start log says which',
    async (_name, extra, on) => {
      if (admin === undefined) throw new Error('the suite did not start');
      await admin.rows('DELETE FROM platform.scheduled_jobs');
      const controller = new AbortController();
      const memory = createMemorySink();
      const finished = new Map<unknown, unknown>();
      const growthJob = 'growth-evaluate-campaign-audience';
      const observed: LogSink = {
        write(record) {
          memory.write(record);
          if (record.message === 'scheduled job finished') {
            finished.set(record.job, record.outcome);
            if (finished.has(growthJob)) controller.abort();
          }
        },
      };
      await startWorker({
        source: { ...SOURCE(), ...extra },
        signal: controller.signal,
        sink: observed,
      });
      expect(
        memory.records.find(
          (r) => r.message === 'fixora-worker started: outbox dispatcher running',
        ),
      ).toMatchObject({ fixture_composition: on });
      const banner = memory.records.filter((r) => r.message.includes('FIXTURE composition'));
      if (on) {
        expect(banner).toHaveLength(1);
        expect(banner[0]).toMatchObject({
          level: 'warn',
          fixtures: [
            'vs011.fixture-audience-candidates',
            'vs011.fixture-property-region',
            'vs011.fixture-frequency',
            'vs011.fixture-consent-freshness',
            'vs011.fixture-promotional-delivery-test-mode',
            'vs011.fixture-redispatch-watermark',
          ],
          fixture_watermark: '2026-12-03T09:00:00.000Z',
          fixture_regions: 1,
        });
        // names, an instant and a count: never a homeowner or a property
        expect(JSON.stringify(memory.records)).not.toContain(
          '5c6d7e8f-1a2b-4c3d-8e4f-0000000000a1',
        );
      } else {
        expect(banner).toEqual([]);
      }
      // the audience job ran either way, with no campaign to carry
      expect(finished.get(growthJob)).toBe('succeeded');
    },
  );

  test.each([
    ['unset', {}, false],
    ['true', { FULFILLMENT_MATCHING_ENABLED: 'true' }, true],
  ] as const)(
    'FIX-FUL-009 D-2: with the switch %s the real bootstrap composes the matching jobs over the real ports and runs them (or defers them)',
    async (_name, extra, wired) => {
      if (admin === undefined) throw new Error('the suite did not start');
      await admin.rows('DELETE FROM platform.scheduled_jobs');
      const controller = new AbortController();
      const memory = createMemorySink();
      const finished = new Map<unknown, unknown>();
      const matchingJobs = ['fulfillment-match-service-request', 'fulfillment-dispatch-retry'];
      const observed: LogSink = {
        write(record) {
          memory.write(record);
          if (record.message === 'scheduled job finished') {
            finished.set(record.job, record.outcome);
            if (matchingJobs.every((name) => finished.has(name))) controller.abort();
          }
        },
      };
      await startWorker({
        source: { ...SOURCE(), ...extra },
        signal: controller.signal,
        sink: observed,
      });
      expect(
        memory.records.find(
          (r) => r.message === 'fixora-worker started: outbox dispatcher running',
        ),
      ).toMatchObject({ fulfillment_matching: wired });
      expect(matchingJobs.map((name) => finished.get(name))).toEqual(['succeeded', 'succeeded']);
      const deferred = memory.records.filter((r) => r.message === 'fulfillment job deferred');
      const ran = memory.records.filter(
        (r) => r.message === 'fulfillment job run' && matchingJobs.includes(r.job as string),
      );
      if (wired) {
        // the empty store: both jobs ran for real over the composed ports, scanned nothing, failed nothing
        expect(deferred.filter((r) => matchingJobs.includes(r.job as string))).toEqual([]);
        expect(ran.map((r) => [r.job, r.scanned, r.failed]).sort()).toEqual(
          matchingJobs.map((job) => [job, 0, 0]).sort(),
        );
      } else {
        // off: both log deferred with the switch's reason and move nothing, as before the switch existed
        expect(
          deferred
            .filter((r) => matchingJobs.includes(r.job as string))
            .map((r) => [r.job, r.reason])
            .sort(),
        ).toEqual(matchingJobs.map((job) => [job, 'MATCHING_SWITCHED_OFF']).sort());
        expect(ran).toEqual([]);
      }
    },
  );

  test('FIX-FUL-009 review M1: every read the matching job makes of Supply, Trust & Risk and Home Intelligence runs on the DECISION pool, none on the main pool', async () => {
    if (admin === undefined || database === undefined) throw new Error('the suite did not start');
    const main = database;
    await admin.rows('DELETE FROM platform.scheduled_jobs');
    // the three Fulfillment versions, so the job reaches every port (an unknown trade: no candidate)
    const declared = createDeclaredPolicies([
      { definition: technicianCompliancePolicy, contextSchema: technicianComplianceContextSchema },
      ...FULFILLMENT_POLICY_DEFINITIONS,
    ]);
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const risk = createTrustRiskApplication({
      database: main,
      declared,
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    }).commands;
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        main.transaction(work),
      );
    const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
    const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
    for (const [policyName, values] of [
      // second review item 3: an active compliance version, so the requirement set is really evaluated
      [
        technicianCompliancePolicy.name,
        { requiredCredentialCodes: ['FIXTURE_POOL_CODE'], requiredSkillIds: [] },
      ],
      [
        'fulfillment.scheduling',
        {
          bookableTradeCodes: ['POOL_PROBE'],
          arrivalWindowMinutes: 120,
          leadDays: 1,
          horizonDays: 14,
          maxReschedulesPerSide: 2,
        },
      ],
      [
        'fulfillment.matching',
        {
          offerExpiryMinutes: 120,
          maxSimultaneousOffers: 1,
          maxCandidatesTried: 3,
          orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
        },
      ],
      ['fulfillment.eligibility-freshness', { eligibilityFindingMaxAgeSeconds: 300 }],
    ] as const) {
      const created = await inTx((tx) =>
        risk.createPolicyVersion(tx, {
          policyName,
          scope: {},
          values,
          effectiveFrom: null,
          effectiveTo: null,
          actor: creator,
        }),
      );
      const validated = await inTx((tx) =>
        risk.validatePolicyVersion(tx, {
          versionId: created.policy_version_id,
          expectedVersion: created.version,
          actor: creator,
        }),
      );
      const approved = await inTx((tx) =>
        risk.approvePolicyVersion(tx, {
          versionId: created.policy_version_id,
          expectedVersion: validated.version,
          reason: 'fixture for the FIX-FUL-009 pool test',
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: approver,
        }),
      );
      await inTx((tx) =>
        risk.activatePolicyVersion(tx, {
          environment: 'development' as const,
          versionId: approved.policy_version_id,
          expectedVersion: approved.version,
          reason: 'fixture for the FIX-FUL-009 pool test',
          actor: approver,
        }),
      );
    }
    // second review item 3: an ACTIVE technician holding the trade, with a current credential, availability
    // and a zone naming a service REGION, so every technician-level read and Home Intelligence's region
    // check run (the region is not a known Home region, so the answer is ZONE: nobody eligible)
    const region = randomUUID();
    const [trade] = await admin.rows<{ id: string }>(
      "INSERT INTO supply.trades (trade_code) VALUES ('POOL_PROBE') RETURNING id",
    );
    const [skill] = await admin.rows<{ id: string }>(
      "INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'POOL_PROBE_SERVICE') RETURNING id",
      [String(trade?.id)],
    );
    const [contractor] = await admin.rows<{ id: string }>(
      "INSERT INTO supply.contractors (legal_name) VALUES ('Pool Probe Co') RETURNING id",
    );
    const [technician] = await admin.rows<{ id: string }>(
      "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, gen_random_uuid(), 'ACTIVE') RETURNING id",
      [String(contractor?.id)],
    );
    const technicianId = String(technician?.id);
    await admin.rows(
      'INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)',
      [technicianId, String(skill?.id)],
    );
    await admin.rows(
      `INSERT INTO supply.credentials (contractor_id, technician_id, kind, credential_code, status,
         submitted_at, expires_at, decided_at, decided_by_user_id)
       VALUES ($1, $2, 'OTHER', 'FIXTURE_POOL_CODE', 'VERIFIED', now() - interval '2 days',
         now() + interval '300 days', now() - interval '1 day', gen_random_uuid())`,
      [String(contractor?.id), technicianId],
    );
    await admin.rows(
      'INSERT INTO supply.service_zones (contractor_id, technician_id, service_region_id) VALUES ($1, NULL, $2)',
      [String(contractor?.id), region],
    );
    await admin.rows(
      "INSERT INTO supply.availability (technician_id, starts_at, ends_at) VALUES ($1, now() - interval '1 day', now() + interval '30 days')",
      [technicianId],
    );
    // one booked request in that region, as the booking route stores it
    const [request] = await admin.rows<{ id: string }>(
      `INSERT INTO fulfillment.service_requests (requested_at, requester_user_id, property_id,
         diagnostic_case_id, trade_code, service_region_id, geography_scope)
       VALUES (now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'POOL_PROBE', $1,
         '{"geography": {"country": "US", "state": "US-TX"}}'::jsonb) RETURNING id`,
      [region],
    );
    const requestId = String(request?.id);
    await admin.rows(
      `INSERT INTO fulfillment.request_availability_windows (service_request_id, starts_at, ends_at)
       VALUES ($1, now() + interval '3 days', now() + interval '3 days 4 hours')`,
      [requestId],
    );
    // every pool the bootstrap opens, tagged by its settings, with each statement and the job it ran for
    const statements: { pool: 'main' | 'decision'; job: unknown; sql: string }[] = [];
    const recording = ((options: Parameters<typeof createDatabase>[0]) => {
      const real = createDatabase(options);
      const pool = options.pool === undefined ? ('main' as const) : ('decision' as const);
      // the handle is a frozen object of own methods: a copy with a recording transaction
      return {
        ...real,
        transaction: <T>(work: (tx: Transaction) => Promise<T>) =>
          real.transaction((tx) =>
            work({
              query: (sql, params) => {
                statements.push({ pool, job: getContext()?.job, sql });
                return tx.query(sql, params);
              },
            }),
          ),
      };
    }) as typeof createDatabase;
    const controller = new AbortController();
    const memory = createMemorySink();
    const run = startWorker({
      source: { ...SOURCE(), FULFILLMENT_MATCHING_ENABLED: 'true' },
      signal: controller.signal,
      sink: memory,
      createDatabase: recording,
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      const [row] = await admin.rows<{ state: string }>(
        'SELECT state FROM fulfillment.service_requests WHERE id = $1',
        [requestId],
      );
      if (row?.state === 'MANUAL_DISPATCH') break;
      if (Date.now() > deadline) throw new Error(`the request stayed ${String(row?.state)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    controller.abort();
    await run;
    const ofJob = statements.filter((s) => s.job === 'fulfillment-match-service-request');
    const foreign = (s: { sql: string }) => /\b(risk|supply|home)\./.test(s.sql);
    // the ports were reached: Trust & Risk (the policies, the requirement set, the block state), Supply
    // (the trade, the technician's facts and Supply's rule) and Home Intelligence (the region check)
    for (const schema of ['risk', 'supply', 'home']) {
      expect(
        ofJob.filter((s) => s.pool === 'decision' && new RegExp(`\\b${schema}\\.`).test(s.sql))
          .length,
        schema,
      ).toBeGreaterThan(0);
    }
    expect(
      ofJob.filter(
        (s) =>
          s.pool === 'decision' &&
          /\bsupply\.(technicians|credentials|service_zones)\b/.test(s.sql),
      ).length,
    ).toBeGreaterThan(0);
    // and never on the main pool, where the job holds its own transaction
    expect(ofJob.filter((s) => s.pool === 'main' && foreign(s))).toEqual([]);
    // the request went to a person with the definite answer: the one technician's region is not known
    const [reason] = await admin.rows<{ reason_codes: string[] }>(
      "SELECT reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'MANUAL_DISPATCH'",
      [requestId],
    );
    expect(reason?.reason_codes).toEqual(['NO_ELIGIBLE_CANDIDATE']);
    await admin.rows("UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE id = $1", [
      requestId,
    ]);
    await admin.rows("UPDATE supply.technicians SET status = 'INACTIVE' WHERE id = $1", [
      technicianId,
    ]);
  });

  test('AC-15: a stop during a gated retention batch lets the batch finish, records interrupted and clears the lease before the worker closes', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    await admin.rows('DELETE FROM platform.scheduled_jobs');
    const controller = new AbortController();
    const memory = createMemorySink();
    const gated = gatedOperation();
    let ticks = 0;
    const run = startWorker({
      source: SOURCE(),
      signal: controller.signal,
      sink: memory,
      onTick: () => {
        ticks += 1;
      },
      retention: {
        registry: [GATED_CLASS, ...RETENTION_CLASSES],
        bindings: { [GATED_CLASS.id]: gated.operation, ...RETENTION_BINDINGS },
      },
    });
    await gated.entered;
    // the batch is in progress: its lease is held and the run is recorded as running
    const [during] = await admin.rows<RunStateRow>(RUN_STATE_SQL, [RETENTION_EXPIRY_JOB_NAME]);
    expect(during?.last_outcome).toBe('running');
    expect(during?.lease_token).not.toBeNull();
    controller.abort();
    // the dispatcher has stopped; the worker must still wait for the batch before closing
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(memory.records.map((r) => r.message)).not.toContain('fixora-worker stopped');
    gated.open();
    await run;
    expect(gated.calls()).toBe(1);
    expect(ticks).toBeGreaterThanOrEqual(1);
    const [state] = await admin.rows<RunStateRow>(RUN_STATE_SQL, [RETENTION_EXPIRY_JOB_NAME]);
    expect(state).toMatchObject({
      last_outcome: 'interrupted',
      lease_token: null,
      lease_expires_at: null,
      last_correlation_id: during?.last_correlation_id,
    });
    expect(state?.last_summary).toEqual({
      batches: 1,
      deleted: 0,
      classes: [
        {
          data_class: GATED_CLASS.id,
          outcome: 'completed',
          batches: 1,
          deleted: 0,
          limited: false,
        },
        ...[
          'http-idempotency-key',
          'delivered-outbox-event',
          'resolved-job-failure',
          'consumer-dedupe-marker',
          'supply-aggregate-operation',
          'fulfillment-aggregate-operation',
          'webhook-receipt-marker', // G-COM-006-2
          'identity-privacy-export',
          'service-aggregate-operation',
          'commerce-aggregate-operation',
          'engagement-aggregate-operation',
          'ecosystem-aggregate-operation',
          'growth-aggregate-operation',
        ].map((data_class) => ({
          data_class,
          outcome: 'not_run',
          batches: 0,
          deleted: 0,
          limited: false,
        })),
      ],
    });
    const messages = memory.records.map((r) => r.message);
    expect(
      memory.records.find(
        (r) => r.message === 'scheduled job finished' && r.job === RETENTION_EXPIRY_JOB_NAME,
      ),
    ).toMatchObject({
      job: RETENTION_EXPIRY_JOB_NAME,
      outcome: 'interrupted',
    });
    expect(messages.lastIndexOf('scheduled job finished')).toBeLessThan(
      messages.indexOf('fixora-worker stopped'),
    );
    expect(messages.at(-1)).toBe('fixora-worker stopped');
  });

  test('G-PROD-006-2: a started worker does not publish a restarted event past the 30 days: it parks it again', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const id = randomUUID();
    await admin.rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id)
       VALUES ($1, 'fixora.trust_risk.claim_closed', 2, 'Claim', $2, '{}', '{}', now() - interval '31 days', now() - interval '31 days', $2, NULL, NULL, 'user', $2) RETURNING id`,
      [id, randomUUID()],
    );
    // the trace of having been parked and restarted
    await admin.rows(
      `INSERT INTO platform.job_failures (job_type, job_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status, resolved_at)
       VALUES ('outbox-dispatch', $1, 'OUTBOX_PUBLISH_TIMEOUT', 10, now(), now(), 'c', 'resolved', now()) RETURNING id`,
      [id],
    );
    try {
      const controller = new AbortController();
      await startWorker({
        source: SOURCE(),
        signal: controller.signal,
        sink: createMemorySink(),
        consumerQueuePrefix: `gprod0062-${randomUUID().slice(0, 8)}`,
        onTick: (result) => {
          // an earlier test may have left another due row, and the queue may not be up at the first tick
          if (result.claimed > 0) controller.abort();
        },
      });
      expect(
        await admin.rows(
          'SELECT published_at, last_error FROM platform.outbox_events WHERE id = $1 AND parked_at IS NOT NULL',
          [id],
        ),
      ).toEqual([{ published_at: null, last_error: 'EVENT_RESTART_EXPIRED' }]);
    } finally {
      await admin.rows('DELETE FROM platform.outbox_events WHERE id = $1', [id]);
      await admin.rows('DELETE FROM platform.job_failures WHERE job_id = $1', [id]);
    }
  });

  test('G-PROD-005-1: a started worker removes an old finished job from a queue nobody works on, and keeps a recent one', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    await admin.rows('DELETE FROM platform.scheduled_jobs');
    const memory = createMemorySink();
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: memory,
    });
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(required('REDIS_URL')) },
      logger,
    });
    const harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `gprod0051-${randomUUID().slice(0, 8)}`,
    });
    try {
      // `notifications` has no worker in this deployable: no job ever finishes on it
      const queue = harness.createQueue('notifications', {
        connection: connection.client,
        prefix: harness.prefix,
      });
      const finishedDaysAgo = async (id: string, days: number): Promise<void> => {
        await queue.add('event.dispatch', { actor_id: 'a-person' }, { jobId: id });
        await (await harness.takeNext('notifications'))?.complete();
        const at = Date.now() - days * 86_400_000;
        await connection.client.hset(`${harness.prefix}:notifications:${id}`, 'finishedOn', at);
        await connection.client.zadd(`${harness.prefix}:notifications:completed`, at, id);
      };
      await finishedDaysAgo('old', 30);
      await finishedDaysAgo('recent', 28);
      await queue.close();
      const controller = new AbortController();
      await startWorker({
        source: SOURCE(),
        signal: controller.signal,
        sink: {
          write(record) {
            memory.write(record);
            if (
              record.message === 'scheduled job finished' &&
              record.job === FINISHED_JOB_CLEANUP_JOB_NAME
            ) {
              controller.abort();
            }
          },
        },
        consumerQueuePrefix: harness.prefix,
      });
      const [state] = await admin.rows<RunStateRow>(RUN_STATE_SQL, [FINISHED_JOB_CLEANUP_JOB_NAME]);
      expect(state).toMatchObject({ last_outcome: 'succeeded', last_summary: { removed: 1 } });
      const keys = await harness.remainingKeys();
      expect(keys).not.toContain(`${harness.prefix}:notifications:old`);
      expect(keys).toContain(`${harness.prefix}:notifications:recent`);
    } finally {
      await harness.close();
      await connection.close();
    }
  });

  test('violation (FIX-DEP-007 D4): with no ledger the gate holds the start, and the stop signal ends it with DATABASE_MIGRATION_PENDING', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const controller = new AbortController();
    const memory = createMemorySink();
    // stops the worker as soon as the gate reports that it waits
    const sink: LogSink = {
      write(record) {
        memory.write(record);
        if (record.message === 'database migrations pending; waiting for the release step') {
          controller.abort();
        }
      },
    };
    let ticks = 0;
    await withoutLedger(admin, async () => {
      const error = await startWorker({
        source: SOURCE(),
        signal: controller.signal,
        sink,
        onTick: () => {
          ticks += 1;
        },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'DATABASE_MIGRATION_PENDING' });
    });
    expect(ticks).toBe(0);
    const messages = memory.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-worker started: outbox dispatcher running');
    expect(memory.records.find((r) => r.message === 'fixora-worker failed to start')).toMatchObject(
      {
        error_code: 'DATABASE_MIGRATION_PENDING',
        service_name: 'fixora-worker',
      },
    );
  });
});
