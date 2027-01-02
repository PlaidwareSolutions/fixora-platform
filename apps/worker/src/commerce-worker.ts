import { randomUUID } from 'node:crypto';

import {
  type AlertedCheck,
  COMMERCE_DECIDED_VALUE_POLICIES,
  type CheckAlertPort,
  type CheckRun,
  type CheckRunEnd,
  RECONCILE_PAYMENTS_SETTINGS,
  RECONCILE_PROVIDER_FACTS_SETTINGS,
  RELEASE_HOLDS_SETTINGS,
  composeCommerceApplication,
} from '@fixora/domain-commerce/application';
import {
  type DeclaredPolicies,
  createEligibilityBlockStateReader,
  createOpenClaimStateReader,
  createTrustRiskFacade,
} from '@fixora/domain-trust-risk';
import type { Database } from '@fixora/platform-database';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import { isAppError } from '@fixora/platform-errors';
import { type EventConsumer, consumeOnce, defineEventConsumer } from '@fixora/platform-idempotency';
import { type Logger, type Telemetry, getContext } from '@fixora/platform-observability';
import { type Outbox, recordJobFailure, resolveOtherJobFailures } from '@fixora/platform-outbox';
import type { EventJob, EventJobWorkerSettings } from '@fixora/platform-queues';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import type { JobEndPorts } from './composition/job-ends.js';

/**
 * The Commerce part of `fixora-worker` (FIX-COM-004 Part 1, plan D-7, D-8, D-13). Commerce is
 * composed over the worker's request pool and its one outbox: the consumers read nothing of another
 * domain and the record-only sweep calls no provider. Kept in a module of its own because a module imports at most one domain's application
 * entry (`ARCH_ROUTE_SINGLE_APPLICATION`).
 *
 * - The eight consumers of specification section 10, each wrapped by `defineEventConsumer`, so the
 *   runner validates the envelope (ADR-0011 E1) and runs it under `consumeOnce`.
 * - G-COM-DEL-1 (reporting half): `commerce.erasure-held-report`, the held report of the ADR-0017
 *   account-deletion run, bound here to the retention registry and to `consumeOnce` for its intent
 *   claim (Commerce takes neither package, FIX-COM-004 D-2); it erases nothing.
 * - `commerce-reconcile-payments`, the record-only sweep of unresolved provider-call intents
 *   (`ReconcilePayments` part 1): it stops between intents at the signal or the bound, an intent
 *   that fails is counted and left for the next run, and every unclear outcome is a reconciliation
 *   item a person resolves. Its summary holds counts only.
 * - FIX-COM-004 Part 3 (plan P3-D11; ADR-0019 PC-11): `ReconcileProviderFacts`, the provider-calling
 *   half, runs on the `payments` queue. The scheduled trigger `commerce-reconcile-provider-facts`
 *   adds one job `commerce.reconcile-provider-facts` per interval slot (its id from the slot, so a
 *   repeated trigger adds nothing); the payments runner (concurrency 1, one attempt) runs the sweep
 *   within its bound. With no provider composed, the sweep's pass over unknown calls is skipped and
 *   reported; an exhausted job is logged and the next slot runs again.
 * - G-COM-002-6 (FIX-COM-002 Part 4): the same job then runs `CreateCapturePayouts`, which reads the
 *   provider's fee of each confirmed capture and creates its payout `NOT_ELIGIBLE`. With no provider
 *   composed it reads nothing and reports so.
 * - G-COM-004-1 step 3 (ADR-0023): the same job first runs the regular check of the card holds, within a
 *   bound of its own. It frees the hold of a job that ended before a charge: the one call the worker
 *   sends. It needs a provider and `jobEnds`; when it fails, the rest of the job still runs.
 * - FIX-COM-002 Part 9 (`EvaluatePayouts`): the scheduled `commerce-reconcile-payments` job then
 *   evaluates the payouts still `NOT_ELIGIBLE` and holds the eligible ones for a person's release.
 *   It reads Trust & Risk's release rule and the payee's block state on the DECISION pool
 *   (ADR-0011 P1), through the provider's public entry, as `fixora-api` composes them. Without the
 *   decision pool and the declared policies (the tests' plain composition) nothing is eligible. It
 *   never releases and calls no provider.
 * - FIX-COM-005 box 4: the same job then compares the provider's whole list of payouts of each company with
 *   what Fixora knows (`ComparePayouts`), once a day per company. It moves nothing; a payout that nobody
 *   reported is told to staff.
 * - G-COM-006-1: before that comparison it looks at each card hold that is not charged yet (`WatchCardHolds`), and
 *   staff are told once that one ends soon and once that it ended. It moves nothing and holds nothing again.
 * - G-COM-002-31: a check that keeps failing opens one record on the list of failed jobs
 *   (`platform.job_failures`, which staff read in the Operations app) and closes it when it works again.
 */
export const RECONCILE_PAYMENTS_JOB_NAME = 'commerce-reconcile-payments';

/** The scheduled trigger of the provider sweep (P3-D11). */
export const RECONCILE_PROVIDER_FACTS_TRIGGER_NAME = 'commerce-reconcile-provider-facts';

/** The job the trigger adds to the `payments` queue, and the one name its runner accepts. */
export const RECONCILE_PROVIDER_FACTS_JOB = 'commerce.reconcile-provider-facts';

/** The queue the provider sweep runs on (ADR-0019 PC-11). */
export const PAYMENTS_QUEUE = 'payments';

/** The trigger's own bound: it only adds one job. */
const TRIGGER_RUN_BOUND_MS = 30_000;

/**
 * The payments runner (P3-D11; engineering constants): one job at a time, one attempt (the next slot
 * is the retry), the bounds of the hold check and the sweep plus one minute as the job timeout, a day of retained jobs (the
 * slot ids a repeated trigger finds).
 */
export const PAYMENTS_RUNNER_SETTINGS: EventJobWorkerSettings = Object.freeze({
  concurrency: 1,
  maxAttempts: 1,
  backoffBaseMs: 1_000,
  backoffMaxMs: 1_000,
  jobTimeoutMs:
    RELEASE_HOLDS_SETTINGS.runBoundMs + RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs + 60_000,
  jobRetentionMs: 24 * 60 * 60 * 1000,
});

/** The id of the slot's job: the slot's start in epoch milliseconds (no `:`, never an integer). */
export function reconcileProviderFactsJobId(at: Date): string {
  const interval = RECONCILE_PROVIDER_FACTS_SETTINGS.intervalMs;
  return `${RECONCILE_PROVIDER_FACTS_JOB}.${String(Math.floor(at.getTime() / interval) * interval)}`;
}

/** What staff read as the job type of a check that keeps failing (G-COM-002-31). */
export const CHECK_ALERT_JOB_TYPES: Readonly<Record<AlertedCheck, string>> = Object.freeze({
  PAYMENT_REQUESTS: 'commerce-check-payment-requests',
  PROVIDER_REPORTS: 'commerce-check-provider-reports',
  PROVIDER_ANSWERS: 'commerce-check-provider-answers',
  PAYOUT_LISTS: 'commerce-check-payout-lists',
  CARD_HOLDS: 'commerce-check-card-holds',
});

/**
 * One record per check, for good: the staff read shows only a uuid as a record's id, and the job type
 * tells the checks apart. Only the payouts that are not compared have one for each company, whose id is the
 * domain's and names nobody (G-COM-005-55); this one then says that there are more, or that the check broke off.
 */
export const CHECK_ALERT_JOB_ID = '00000000-0000-4000-8000-000000000031';

const checkAlerts: CheckAlertPort = Object.freeze<CheckAlertPort>({
  async open(tx, alert) {
    const jobType = CHECK_ALERT_JOB_TYPES[alert.check];
    const { recordIds, moreCode } = alert;
    const failing: [string, string][] =
      recordIds === undefined
        ? [[CHECK_ALERT_JOB_ID, alert.errorCode]]
        : recordIds.map((id) => [id, alert.errorCode]);
    if (recordIds !== undefined) {
      if (moreCode !== undefined) failing.push([CHECK_ALERT_JOB_ID, moreCode]);
      // what no longer fails is closed: a company whose list was read, and the one record of the check
      await resolveOtherJobFailures(
        tx,
        jobType,
        failing.map(([id]) => id),
      );
    }
    for (const [jobId, code] of failing) {
      await recordJobFailure(tx, {
        jobType,
        jobId,
        entityType: null,
        entityId: null,
        code,
        attemptCount: alert.failures,
        failedAt: alert.failedAt,
        correlationId: getContext()?.correlation_id ?? randomUUID(),
      });
    }
  },
  async close(tx, check) {
    await resolveOtherJobFailures(tx, CHECK_ALERT_JOB_TYPES[check], []);
  },
});

/** Adds one job to the `payments` queue; a job id already present adds nothing. */
export type PaymentsEnqueue = (name: string, jobId: string) => Promise<void>;

export interface CommerceWorker {
  readonly consumers: readonly EventConsumer[];
  readonly reconcilePaymentsJob: ScheduledJob;
  /** The scheduled trigger of the provider sweep, over the bootstrap's `payments` queue. */
  reconcileProviderFactsTrigger(enqueue: PaymentsEnqueue): ScheduledJob;
  /** What the `payments` queue runner does with a job and with an exhausted one. */
  readonly paymentsRunner: {
    process(job: EventJob): Promise<void>;
    onExhausted(job: EventJob, error: unknown): Promise<void>;
  };
}

export function createCommerceWorker(deps: {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly outbox: Outbox;
  readonly clock?: () => Date;
  /**
   * The worker's stop signal (review m-5): the payments runner's sweep stops between facts and
   * between intents once it aborts, as the scheduler's jobs do.
   */
  readonly signal?: AbortSignal;
  /**
   * FIX-COM-006 Part 2: the registered payment providers, only with `PAYMENT_PROVIDER=stripe`;
   * absent, every provider call refuses with COMMERCE_PROVIDER_NOT_CONFIGURED.
   */
  readonly providers?: RegisteredPaymentProviders;
  /** G-COM-004-1 step 3: how Commerce learns that a job ended. Absent: no hold is freed. */
  readonly jobEnds?: JobEndPorts;
  /**
   * FIX-COM-002 Part 9: what the payout evaluation reads of Trust & Risk, on the decision pool.
   * Absent: no release rule and no risk hold can be read, so no payout becomes eligible.
   */
  readonly payoutEvaluation?: {
    readonly decisionDatabase: Database;
    readonly declared: DeclaredPolicies;
    readonly serviceVersion: string;
  };
}): CommerceWorker {
  const evaluation = deps.payoutEvaluation;
  const trustRisk =
    evaluation === undefined
      ? undefined
      : createTrustRiskFacade({
          database: evaluation.decisionDatabase,
          declared: evaluation.declared,
          logger: deps.logger,
          telemetry: deps.telemetry,
          serviceVersion: evaluation.serviceVersion,
          decidedValuesPolicies: COMMERCE_DECIDED_VALUE_POLICIES,
        });
  const blocks =
    evaluation === undefined
      ? undefined
      : createEligibilityBlockStateReader({
          database: evaluation.decisionDatabase,
          logger: deps.logger,
        });
  const openClaims =
    evaluation === undefined
      ? undefined
      : createOpenClaimStateReader({
          database: evaluation.decisionDatabase,
          logger: deps.logger,
        });
  const commerce = composeCommerceApplication({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    outbox: deps.outbox,
    checkAlerts,
    ...(trustRisk === undefined
      ? {}
      : {
          // the adapter shape `fixora-api` composes (apps/api/src/composition/commerce.ts)
          policy: Object.freeze({
            evaluate: (request: {
              readonly policyName: string;
              readonly subject: { readonly type: string; readonly id: string };
              readonly scope: unknown;
              readonly context: unknown;
              readonly operationId: string;
              readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
            }) =>
              trustRisk.evaluatePolicy({
                policyName: request.policyName,
                subject: request.subject,
                scope: request.scope,
                context: request.context,
                operationId: request.operationId,
                actor: request.actor,
              }),
            preview: (request: {
              readonly policyName: string;
              readonly subject: { readonly type: string; readonly id: string };
              readonly scope: unknown;
              readonly context: unknown;
            }) =>
              trustRisk.previewPolicy({
                policyName: request.policyName,
                subject: request.subject,
                scope: request.scope,
                context: request.context,
              }),
            valuesOf: async (decision: {
              readonly policyName: string;
              readonly policyVersion: string;
            }) =>
              (
                await trustRisk.readDecidedPolicyValues({
                  policyName: decision.policyName,
                  policyVersion: decision.policyVersion,
                })
              ).values,
          }),
        }),
    ...(blocks === undefined
      ? {}
      : {
          // the payee organization IS the contractor (FD-11); only the literal CLEAR lets one through
          riskHolds: Object.freeze({
            payeeBlockState: async (payeeOrganizationId: string) =>
              (
                await blocks.stateOf({
                  subjects: [{ type: 'contractor', id: payeeOrganizationId }],
                })
              ).state,
          }),
        }),
    // G-COM-004-3: the work order's open claims as Trust & Risk itself knows them
    ...(openClaims === undefined
      ? {}
      : {
          workOrderClaims: Object.freeze({
            openClaimState: (workOrderId: string) => openClaims.stateOf(workOrderId),
          }),
        }),
    ...(deps.providers === undefined ? {} : { providers: deps.providers }),
    ...(deps.jobEnds ?? {}),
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
  /** Never fails the run it is about: one that cannot be noted is logged, and the next run notes. */
  const note = async (check: AlertedCheck, run: CheckRun): Promise<void> => {
    try {
      const noted = await commerce.jobs.noteCheck(check, run);
      if (noted === 'TOLD') {
        deps.logger.error('commerce check keeps failing; staff see it under Job failures', {
          check,
        });
      }
    } catch (error) {
      deps.logger.warn('commerce check: how it ended could not be noted', {
        check,
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    }
  };
  /** A run cut short by its own time bound counts as a failure; one cut short by a stop does not. */
  const endOf = (interrupted: boolean, stopped: boolean): CheckRunEnd =>
    !interrupted ? 'COMPLETE' : stopped ? 'INCONCLUSIVE' : 'OUT_OF_TIME';
  const reconcilePaymentsJob: ScheduledJob = Object.freeze({
    name: RECONCILE_PAYMENTS_JOB_NAME,
    intervalMs: RECONCILE_PAYMENTS_SETTINGS.intervalMs,
    runBoundMs: RECONCILE_PAYMENTS_SETTINGS.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      try {
        const shouldStop = (): boolean => context.signal.aborted || context.boundReached();
        const summary = await commerce.jobs.reconcilePayments({ shouldStop });
        // FIX-COM-002 Part 9: then the payouts still NOT_ELIGIBLE are evaluated, within the same
        // bound; the eligible ones are held for a person's release and nothing is released. A run
        // told to stop reads and evaluates nothing there, and its summary says so
        const evaluated = await commerce.jobs.evaluatePayouts({ shouldStop });
        // FIX-COM-005 box 4: and staff are told of the pay that only an owner's rule can move
        const undecided = await commerce.jobs.tellOfUndecidedPay({ shouldStop });
        // every step of the run that failed, and every item for a person that could not be written
        const failed = [
          summary.outcomes.failed,
          summary.outcomes.handoff_failed,
          // G-COM-002-13: an answer nobody could compare is not a succeeded run
          summary.outcomes.answer_failed,
          summary.outcomes.payout_failed,
          summary.outcomes.payout_handoff_failed,
          evaluated.outcomes.evaluation_failed,
          evaluated.outcomes.evaluation_handoff_failed,
          undecided.outcomes.undecided_pay_failed,
        ].reduce<number>((sum, counted) => sum + (counted ?? 0), 0);
        const interrupted = summary.interrupted || evaluated.interrupted || undecided.interrupted;
        await note('PAYMENT_REQUESTS', {
          outcomes: { ...summary.outcomes, ...evaluated.outcomes, ...undecided.outcomes },
          // one page of payouts without a fault does not show that the others can be told of
          ended:
            interrupted || evaluated.walkedClean
              ? endOf(interrupted, context.signal.aborted)
              : 'INCONCLUSIVE',
        });
        return Object.freeze({
          outcome: interrupted ? 'interrupted' : failed > 0 ? 'partial' : 'succeeded',
          summary: {
            examined: summary.examined,
            ...summary.outcomes,
            evaluation_examined: evaluated.examined,
            ...evaluated.outcomes,
            undecided_pay_examined: undecided.examined,
            ...undecided.outcomes,
          },
        });
      } catch (error) {
        await note('PAYMENT_REQUESTS', { error });
        return Object.freeze({
          outcome: 'failed',
          summary: { examined: 0, error_code: isAppError(error) ? error.code : 'INTERNAL' },
        });
      }
    },
  });
  const clock = deps.clock ?? (() => new Date());
  const reconcileProviderFactsTrigger = (enqueue: PaymentsEnqueue): ScheduledJob =>
    Object.freeze({
      name: RECONCILE_PROVIDER_FACTS_TRIGGER_NAME,
      intervalMs: RECONCILE_PROVIDER_FACTS_SETTINGS.intervalMs,
      runBoundMs: TRIGGER_RUN_BOUND_MS,
      async run(): Promise<JobRunResult> {
        try {
          await enqueue(RECONCILE_PROVIDER_FACTS_JOB, reconcileProviderFactsJobId(clock()));
          return Object.freeze({ outcome: 'succeeded', summary: { enqueued: 1 } });
        } catch (error) {
          // the job never gets to run, so nothing else would say so
          await note('PROVIDER_REPORTS', { error });
          return Object.freeze({
            outcome: 'failed',
            summary: { enqueued: 0, error_code: isAppError(error) ? error.code : 'INTERNAL' },
          });
        }
      },
    });
  /** Never rejects: a failed check must not keep the sweeps after it from running. */
  const releaseHolds = async (): Promise<void> => {
    const started = Date.now();
    try {
      const summary = await commerce.jobs.releaseHolds({
        shouldStop: () =>
          deps.signal?.aborted === true ||
          Date.now() - started >= RELEASE_HOLDS_SETTINGS.runBoundMs,
      });
      // counts only, never an id
      deps.logger.info('commerce release-holds run', {
        examined: summary.examined,
        provider_composed: summary.providerComposed,
        interrupted: summary.interrupted,
        ...summary.outcomes,
      });
    } catch (error) {
      deps.logger.error('commerce release-holds failed; the next slot runs again', {
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    }
  };
  const paymentsRunner = Object.freeze({
    async process(job: EventJob): Promise<void> {
      if (job.name !== RECONCILE_PROVIDER_FACTS_JOB) {
        throw new TypeError('payments runner: not a job this worker runs');
      }
      await releaseHolds();
      const started = Date.now();
      const summary = await commerce.jobs.reconcileProviderFacts({
        shouldStop: () =>
          deps.signal?.aborted === true ||
          Date.now() - started >= RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs,
      });
      // P3-D12: counts only, never an id
      deps.logger.info('commerce reconcile-provider-facts run', {
        facts: summary.facts,
        intents: summary.intents,
        provider_composed: summary.providerComposed,
        interrupted: summary.interrupted,
        ...summary.outcomes,
      });
      // G-COM-002-6 (FIX-COM-002 Part 4): in the same slot and within the same bound, the fee of
      // each confirmed capture is recorded and its payout created NOT_ELIGIBLE; nothing is released
      const payouts = await commerce.jobs.createCapturePayouts({
        shouldStop: () =>
          deps.signal?.aborted === true ||
          Date.now() - started >= RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs,
      });
      deps.logger.info('commerce create-capture-payouts run', {
        captures: payouts.captures,
        provider_composed: payouts.providerComposed,
        interrupted: payouts.interrupted,
        ...payouts.outcomes,
      });
      // G-COM-002-7: then, within the same bound, the provider is asked about the companies whose waiting
      // payouts lack only that answer; a payout that lacked only that is then held for a person
      try {
        const statuses = await commerce.jobs.readPayeeStatuses({
          shouldStop: () =>
            deps.signal?.aborted === true ||
            Date.now() - started >= RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs,
        });
        deps.logger.info('commerce read-payee-statuses run', {
          examined: statuses.examined,
          interrupted: statuses.interrupted,
          ...statuses.outcomes,
        });
      } catch (error) {
        // the evaluation then finds no answer, counts it and tells a person
        deps.logger.warn('commerce read-payee-statuses failed; the next slot runs again', {
          error_code: isAppError(error) ? error.code : 'INTERNAL',
        });
      }
      // noted before what follows: one slow answer may use up the time of the job
      const run = {
        outcomes: { ...summary.outcomes, ...payouts.outcomes },
        ended: endOf(summary.interrupted || payouts.interrupted, deps.signal?.aborted === true),
      };
      await note('PROVIDER_REPORTS', run);
      await note('PROVIDER_ANSWERS', run);
      // G-COM-006-1: then, within the same bound, the card holds that are not charged yet; staff are told of an end
      try {
        const watched = await commerce.jobs.watchCardHolds({
          shouldStop: () =>
            deps.signal?.aborted === true ||
            Date.now() - started >= RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs,
        });
        deps.logger.info('commerce watch-card-holds run', {
          examined: watched.examined,
          interrupted: watched.interrupted,
          ...watched.outcomes,
        });
        await note('CARD_HOLDS', {
          outcomes: watched.outcomes,
          ended: watched.interrupted ? 'INCONCLUSIVE' : 'COMPLETE',
        });
      } catch (error) {
        await note('CARD_HOLDS', { error });
      }
      // FIX-COM-005 box 4: last, and within the same bound, the provider's lists of payouts are compared with
      // what Fixora knows; a payout that nobody reported is told to staff
      try {
        const compared = await commerce.jobs.comparePayouts({
          shouldStop: () =>
            deps.signal?.aborted === true ||
            Date.now() - started >= RECONCILE_PROVIDER_FACTS_SETTINGS.runBoundMs,
        });
        deps.logger.info('commerce compare-payouts run', {
          examined: compared.examined,
          interrupted: compared.interrupted,
          ...compared.outcomes,
        });
        await note('PAYOUT_LISTS', {
          outcomes: compared.outcomes,
          recordIds: compared.recordIds,
          more: compared.more,
          ended: compared.interrupted ? 'INCONCLUSIVE' : 'COMPLETE',
        });
      } catch (error) {
        await note('PAYOUT_LISTS', { error });
      }
    },
    async onExhausted(job: EventJob, error: unknown): Promise<void> {
      deps.logger.error('commerce payments job failed; the next slot runs again', {
        job_name: job.name,
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
      if (job.name === RECONCILE_PROVIDER_FACTS_JOB) await note('PROVIDER_REPORTS', { error });
    },
  });
  return Object.freeze({
    consumers: Object.freeze(consumers),
    reconcilePaymentsJob,
    reconcileProviderFactsTrigger,
    paymentsRunner,
  });
}
