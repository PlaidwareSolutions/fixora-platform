import { randomUUID } from 'node:crypto';

import {
  AI_WORKER_KEY,
  type AnalysisFailureReason,
  type DiagnosisApplication,
  type OrchestrationPlan,
  stepOperationId,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  defineHistogram,
} from '@fixora/platform-observability';
import type { Lock } from '@fixora/platform-queues';
import type { ObjectStore } from '@fixora/platform-storage';

import type { PortCall } from '../media/ports.js';
import {
  AI_CONSENT_UNAVAILABLE,
  AI_ORCHESTRATOR_NO_PROVIDER,
  AI_ORCHESTRATOR_WAITING,
  AI_PROVIDER_BUSY,
  AI_PROVIDER_TIMEOUT,
  providerCallFailureCode,
} from './errors.js';
import { readCost, readUsage, validateProviderAnswer } from './output.js';
import type {
  AnalysisRequest,
  AnalysisVersionSource,
  AnalysisVersions,
  MultimodalReasoningProvider,
  ProviderAnswer,
  SendConsentPort,
} from './ports.js';

export const ORCHESTRATOR_STEPS_COUNTER = defineCounter({
  name: 'diagnosis.orchestrator_steps',
  unit: '1',
  description: 'Orchestrator steps by outcome (FIX-DIAG-007 D-8)',
  labels: ['step', 'outcome'],
});
export const ORCHESTRATOR_EXHAUSTED_COUNTER = defineCounter({
  name: 'diagnosis.orchestrator_exhausted',
  unit: '1',
  description: 'Orchestrator jobs that ran out of attempts or time (a terminal failure)',
  labels: ['step'],
});
export const AI_CALL_DURATION = defineHistogram({
  name: 'diagnosis.ai_call_duration',
  unit: 'ms',
  description: 'Duration of one AI provider call (FIX-DIAG-007 D-8)',
  labels: ['outcome'],
});
export const AI_USAGE_UNITS_COUNTER = defineCounter({
  name: 'diagnosis.ai_usage_units',
  unit: '1',
  description: 'Units the AI provider reported using',
  labels: ['kind'],
});
/**
 * The money spent on provider calls, in whole micro-US-dollars (Part 2, plan P2-3). The sum of this
 * counter over a month is what the $50 monthly ceiling (OD-W2-12) is monitored against.
 */
export const AI_COST_MICRO_USD_COUNTER = defineCounter({
  name: 'diagnosis.ai_cost_micro_usd',
  unit: '1',
  description:
    'Cost of AI provider calls in micro-US-dollars (one unit is one millionth of a US dollar), from the committed price list',
  labels: [],
});
export const AI_UNPRICED_CALLS_COUNTER = defineCounter({
  name: 'diagnosis.ai_unpriced_calls',
  unit: '1',
  description: 'Billed provider calls that reported usage but no cost (a gap in the price list)',
  labels: [],
});
/**
 * FIX-DIAG-012: billed provider answers whose stored cost record could not be written, or was not
 * written in time. The analysis goes on; the id, the units and the cost of the call are in the
 * warning logged with it.
 */
export const AI_COST_RECORD_FAILURES_COUNTER = defineCounter({
  name: 'diagnosis.ai_cost_record_failures',
  unit: '1',
  description: 'Billed provider answers whose stored cost record could not be written',
  labels: [],
});
/** How long the cost record's write may take before the analysis goes on without it. */
export const AI_COST_RECORD_TIMEOUT_MS = 2_000;

class CostRecordStalled extends Error {
  override readonly name = 'CostRecordStalled';
}

export const AI_SENDS_BLOCKED_COUNTER = defineCounter({
  name: 'diagnosis.ai_sends_blocked',
  unit: '1',
  description: 'Provider sends stopped before any data left the process, by reason',
  labels: ['reason'],
});

/** The steps of the orchestrator, in the order they can run; the closed labels of its telemetry. */
export const ORCHESTRATOR_STEPS = Object.freeze([
  'StartMediaProcessing',
  'RouteHeldCaseToReview',
  'StartAnalysis',
  'RunMultimodalAnalysis',
  'RecordAIAnalysis',
] as const);
export type OrchestratorStep = (typeof ORCHESTRATOR_STEPS)[number];

/**
 * The engineering settings of the orchestrator; no default, the composition states each (FIX-DIAG-007
 * D-7, the rule of FIX-DIAG-006 D-10). They are not business values.
 */
export interface OrchestratorSettings {
  /** The longest one provider call may take before it is aborted, in milliseconds. */
  readonly callTimeoutMs: number;
  /** How many times the provider is called for one analysis, at least 1 (`AIProviderRetry`). */
  readonly providerAttempts: number;
  /** The wait before the second call; it doubles for each further one, in milliseconds. */
  readonly backoffMs: number;
  /** The lifetime of a signed read link handed to the provider, in seconds (the store may shorten it). */
  readonly readLinkSeconds: number;
}

/**
 * The longest one analysis may hold the job: every provider call at its bound plus every back-off
 * wait (the commits are short and inside the job bound of the queue worker). The job bound must
 * cover it, or a healthy retry would be abandoned by the worker (the lesson of FIX-DIAG-006 m2).
 */
export function orchestratorMinimumJobMs(settings: OrchestratorSettings): number {
  return (
    settings.providerAttempts * settings.callTimeoutMs +
    settings.backoffMs * (2 ** (settings.providerAttempts - 1) - 1)
  );
}

/** Refuses a job bound shorter than an analysis can take; no default for any of the values. */
export function assertJobTimeoutCoversAnalysis(
  settings: OrchestratorSettings,
  jobTimeoutMs: unknown,
): void {
  if (typeof jobTimeoutMs !== 'number' || !Number.isSafeInteger(jobTimeoutMs) || jobTimeoutMs < 1) {
    throw new TypeError(
      'orchestrator: jobTimeoutMs must be a positive integer; there is no default',
    );
  }
  if (jobTimeoutMs < orchestratorMinimumJobMs(settings)) {
    throw new TypeError(
      'orchestrator: jobTimeoutMs must cover every provider call and back-off of one analysis',
    );
  }
}

export interface OrchestratorOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly diagnosis: DiagnosisApplication;
  readonly store: Pick<ObjectStore, 'signRead'>;
  readonly provider: MultimodalReasoningProvider;
  readonly settings: OrchestratorSettings;
  /**
   * The household's consents, re-read just before every send to the provider (AC-P2-05). Absent, no
   * consent is read: only a provider that sends nothing real (the scripted fake) may be composed so.
   */
  readonly consent?: SendConsentPort;
  /**
   * The per-case lease taken before the provider call and held until its attempts end (AC-P2-04):
   * at most one call per case is in flight. Coordination, not correctness (Constitution section 10
   * item 6): held through the call attempts and the record; its lifetime must cover `orchestratorMinimumJobMs`, and a lost lease costs a call,
   * never a second result (the domain records one analysis).
   */
  readonly lease?: Lock;
  /**
   * FIX-DIAG-011 (plan D-17): the versions a send runs as, read just before each analysis from the
   * active AI rollout. Composed for the real provider; when it answers nothing or fails, nothing is
   * sent and the case goes to a person (fail closed). Absent, no version is read (the scripted fake,
   * which states its own; the real adapter refuses a request without versions anyway).
   */
  readonly versions?: AnalysisVersionSource;
  /** FIX-DIAG-012: the bound on the cost record's write; `AI_COST_RECORD_TIMEOUT_MS` when absent. */
  readonly costRecordTimeoutMs?: number;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** Test seam for the back-off wait. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * `routed`: the case is held and now waits for a person. `analysed`: the provider's answer was
 * recorded (a result, a review or a return to capture, by the existing rules). `skipped`: nothing to
 * drive in the stored state.
 */
export type OrchestratorOutcome = 'routed' | 'analysed' | 'skipped';

export interface Orchestrator {
  /**
   * Drives the case one delivery of `DIAGNOSTIC_CASE_SUBMITTED` named: reads the stored state and
   * runs the step it calls for, repeatedly, until the case waits for a person, holds a recorded
   * analysis, or has nothing to drive. Every command carries an operation id that is a function of
   * the delivery's event id and the step, so a repeat, a retry and a redelivery after a crash
   * produce the one result.
   */
  run(input: {
    readonly eventId: string;
    readonly caseId: string;
    /** Called as each step begins, so a caller that abandons the run knows where it was. */
    readonly onStep?: (step: OrchestratorStep) => void;
  }): Promise<OrchestratorOutcome>;
  /**
   * The terminal failure of a delivery: a case still `ANALYZING` is sent to review with a recorded
   * failure instead of being left in `ANALYZING`. Any other state is left as it is.
   */
  failAnalysis(input: { readonly eventId: string; readonly caseId: string }): Promise<boolean>;
}

const sleepFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = (): void => {
      reject(new AppError(AI_PROVIDER_TIMEOUT));
    };
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

export function createOrchestrator(options: OrchestratorOptions): Orchestrator {
  const { database, diagnosis, store, provider, settings } = options;
  for (const name of [
    'callTimeoutMs',
    'providerAttempts',
    'backoffMs',
    'readLinkSeconds',
  ] as const) {
    const value: unknown = settings[name];
    const floor = name === 'backoffMs' ? 0 : 1;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < floor) {
      throw new TypeError(
        `createOrchestrator: settings.${name} must be an integer of at least ${String(floor)}; there is no default`,
      );
    }
  }
  // the links are signed once for the run and every attempt re-sends them: a link must outlive the
  // longest the analysis can take, or a healthy retry would hand the provider an expired link
  if (settings.readLinkSeconds * 1000 < orchestratorMinimumJobMs(settings)) {
    throw new TypeError(
      'createOrchestrator: settings.readLinkSeconds must cover every provider call and back-off of one analysis',
    );
  }
  const logger = options.logger.child({ component: 'orchestrator' });
  const steps = options.telemetry.counter(ORCHESTRATOR_STEPS_COUNTER);
  const callDuration = options.telemetry.histogram(AI_CALL_DURATION);
  const usageUnits = options.telemetry.counter(AI_USAGE_UNITS_COUNTER);
  const costCounter = options.telemetry.counter(AI_COST_MICRO_USD_COUNTER);
  const unpricedCounter = options.telemetry.counter(AI_UNPRICED_CALLS_COUNTER);
  const blockedCounter = options.telemetry.counter(AI_SENDS_BLOCKED_COUNTER);
  const costRecordFailures = options.telemetry.counter(AI_COST_RECORD_FAILURES_COUNTER);
  const costRecordTimeoutMs = options.costRecordTimeoutMs ?? AI_COST_RECORD_TIMEOUT_MS;
  const sleep = options.sleep ?? sleepFor;
  const actor = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;

  /** `failure` is for the log line only (G-PROD-004-4); the labels of the counter stay as they are. */
  const noted = (step: OrchestratorStep, outcome: string, failure?: string): void => {
    try {
      steps.add(1, { step, outcome });
      logger.info('orchestrator step', {
        step,
        outcome,
        ...(failure === undefined ? {} : { failure }),
      });
    } catch {
      // telemetry never fails the work it observes
    }
  };
  const commit: Commit = (work) => database.transaction(work);
  const readPlan = (caseId: string): Promise<OrchestrationPlan> =>
    diagnosis.queries.getOrchestrationPlan({ actor, caseId });

  /**
   * Re-reads the household's consents just before a send (AC-P2-05). `false` stops the send: media
   * capture is always needed; the narration consent also when a transcript would be sent. Anything
   * but a clear grant stops it. A consent that cannot be read stops it too, as a retryable failure
   * (unknown is not consent, and a withdrawal is not guessed).
   */
  async function mayBeSent(plan: OrchestrationPlan, request: AnalysisRequest): Promise<boolean> {
    if (options.consent === undefined) return true;
    let view;
    try {
      view = await options.consent.readMediaConsent(plan.owner_user_id);
    } catch (error) {
      throw new AppError(AI_CONSENT_UNAVAILABLE, { cause: error });
    }
    if (view.mediaCapture !== 'GRANTED') return false;
    return request.transcripts.length === 0 || view.audioNarration === 'GRANTED';
  }

  /**
   * `AIProviderRetry`: bounded calls with back-off. A bad answer is not retried; a failure is, unless
   * the provider says the request itself will never be accepted. Consent is read before every attempt.
   */
  async function callProvider(
    plan: OrchestrationPlan,
    request: AnalysisRequest,
  ): Promise<
    | { readonly kind: 'answer'; readonly answer: ProviderAnswer }
    | { readonly kind: 'failure'; readonly reason: AnalysisFailureReason }
    | { readonly kind: 'blocked' }
  > {
    let reason: AnalysisFailureReason = 'PROVIDER_ERROR';
    for (let attempt = 1; attempt <= settings.providerAttempts; attempt += 1) {
      if (attempt > 1) await sleep(settings.backoffMs * 2 ** (attempt - 2));
      if (!(await mayBeSent(plan, request))) return { kind: 'blocked' };
      const started = Date.now();
      const signal = AbortSignal.timeout(settings.callTimeoutMs);
      const call: PortCall = { signal };
      try {
        const answer = await Promise.race([provider.analyze(request, call), aborted(signal)]);
        try {
          callDuration.record(Date.now() - started, { outcome: 'answered' });
        } catch {
          // telemetry never fails the work it observes
        }
        return { kind: 'answer', answer };
      } catch (error) {
        const timedOut = isAppError(error) && error.code === AI_PROVIDER_TIMEOUT.code;
        reason = timedOut ? 'TIMEOUT' : 'PROVIDER_ERROR';
        try {
          callDuration.record(Date.now() - started, { outcome: timedOut ? 'timeout' : 'error' });
        } catch {
          // telemetry never fails the work it observes
        }
        noted(
          'RunMultimodalAnalysis',
          timedOut ? 'timeout' : 'error',
          providerCallFailureCode(error),
        );
        // a request the provider will never accept is not sent again (it would only spend)
        if (isAppError(error) && !error.retryable) break;
      }
    }
    return { kind: 'failure', reason };
  }

  /** The per-case lease around the provider calls of one analysis (AC-P2-04). */
  async function withLease<T>(caseId: string, work: () => Promise<T>): Promise<T> {
    if (options.lease === undefined) return work();
    const attempt = await options.lease.acquire(caseId);
    if (!attempt.acquired) {
      noted('RunMultimodalAnalysis', 'busy');
      throw new AppError(AI_PROVIDER_BUSY);
    }
    try {
      return await work();
    } finally {
      try {
        await attempt.release();
      } catch {
        // the lease expires on its own; a failed release never fails the work it guarded
      }
    }
  }

  const requestOf = (plan: OrchestrationPlan): AnalysisRequest => ({
    caseId: plan.diagnostic_case_id,
    propertyContextVersion: plan.property_context_version,
    evidence: plan.evidence.media.map((m) => ({
      assetId: m.asset_id,
      contentType: m.content_type,
      readUrl: store.signRead({ key: m.object_key, expiresInSeconds: settings.readLinkSeconds })
        .url,
      derived: m.derived,
    })),
    transcripts: plan.evidence.transcripts.map((t) => ({ assetId: t.asset_id, text: t.text })),
    intakeAnswers: plan.evidence.intake_answers.map((a) => ({
      questionKey: a.question_key,
      answer: a.answer,
    })),
  });

  const record = (
    eventId: string,
    plan: OrchestrationPlan,
    analysis:
      | { readonly kind: 'output'; readonly output: unknown }
      | { readonly kind: 'failure'; readonly reason: AnalysisFailureReason },
  ) =>
    commit((tx) =>
      diagnosis.commands.recordAIAnalysis(tx, {
        actor,
        operationId: stepOperationId(eventId, 'record-analysis'),
        caseId: plan.diagnostic_case_id,
        expectedVersion: plan.version,
        analysis,
      }),
    );

  async function analyse(
    eventId: string,
    plan: OrchestrationPlan,
    onStep: (step: OrchestratorStep) => void,
  ): Promise<OrchestratorOutcome> {
    // the lease is held through the record (review m-3): a second delivery must not pay for a second
    // call while the first is between its answer and its commit. The record is a short transaction
    // inside the job bound that already covers every attempt
    return withLease(plan.diagnostic_case_id, async () => {
      // G-OPS-004-7: the plan was read before the lease was held. Another delivery may have recorded
      // its answer in between; without this second reading its paid call would be made again
      if (options.lease !== undefined) {
        const now = await readPlan(plan.diagnostic_case_id);
        if (now.status !== plan.status || now.version !== plan.version) {
          noted('RunMultimodalAnalysis', 'stale');
          return 'skipped';
        }
      }
      await analyseLeased(eventId, plan, onStep);
      return 'analysed';
    });
  }

  async function analyseLeased(
    eventId: string,
    plan: OrchestrationPlan,
    onStep: (step: OrchestratorStep) => void,
  ): Promise<void> {
    onStep('RunMultimodalAnalysis');
    // FIX-DIAG-011 D-17: what this send runs as is the active rollout, read now; none, a set the
    // adapter does not run, or an unreadable record sends nothing and a person reviews the case. The
    // held and refused cases never got here: the rollout changes no routing (Constitution section 11)
    let versions: AnalysisVersions | undefined;
    if (options.versions !== undefined) {
      try {
        versions = await options.versions.read();
      } catch {
        versions = undefined;
      }
      if (versions === undefined) {
        try {
          blockedCounter.add(1, { reason: 'rollout' });
        } catch {
          // telemetry never fails the work it observes
        }
        onStep('RecordAIAnalysis');
        await record(eventId, plan, { kind: 'failure', reason: 'PROVIDER_ERROR' });
        noted('RecordAIAnalysis', 'no_active_rollout');
        return;
      }
    }
    const request: AnalysisRequest =
      versions === undefined ? requestOf(plan) : { ...requestOf(plan), versions };
    const called = await callProvider(plan, request);
    onStep('RecordAIAnalysis');
    if (called.kind === 'blocked') {
      // a consent was withdrawn (or never given): nothing was sent, and a person takes the case.
      // The closed vocabulary of failure reasons has no word for it; `PROVIDER_ERROR` is the nearest
      // and the telemetry names the truth (plan P2-4).
      try {
        blockedCounter.add(1, { reason: 'consent' });
      } catch {
        // telemetry never fails the work it observes
      }
      await record(eventId, plan, { kind: 'failure', reason: 'PROVIDER_ERROR' });
      noted('RecordAIAnalysis', 'consent_withdrawn');
      return;
    }
    if (called.kind === 'failure') {
      await record(eventId, plan, { kind: 'failure', reason: called.reason });
      noted('RecordAIAnalysis', 'failure_recorded');
      return;
    }
    // the provider bills for an answer whether or not it is usable: read the usage first, so a
    // malformed answer's units are recorded too (review minor)
    const billed = readUsage(called.answer);
    try {
      if (billed !== undefined) {
        usageUnits.add(billed.inputUnits, { kind: 'input' });
        usageUnits.add(billed.outputUnits, { kind: 'output' });
        const cost = readCost(called.answer);
        if (cost === undefined) unpricedCounter.add(1);
        else costCounter.add(cost);
      }
    } catch {
      // telemetry never fails the work it observes
    }
    // FIX-DIAG-012: the stored record of the billed answer, in its own transaction and before the
    // answer is judged, so a malformed answer's cost is kept too. It never fails the analysis: a
    // record that cannot be written is counted and logged with its figures
    if (billed !== undefined) {
      const cost = readCost(called.answer) ?? null;
      // this write's id, in the warning too: a write whose commit is unknown can be looked up
      const callId = randomUUID();
      let waited: ReturnType<typeof setTimeout> | undefined;
      try {
        const written = commit((tx) =>
          diagnosis.commands.recordAiProviderCall(tx, {
            actor,
            callId,
            ...(versions === undefined ? {} : { versions }),
            inputUnits: billed.inputUnits,
            outputUnits: billed.outputUnits,
            costMicroUsd: cost,
          }),
        );
        // the lease of the case is held: a write that stalls is given up on, never waited for
        const stalled = new Promise<never>((_resolve, reject) => {
          waited = setTimeout(() => {
            reject(new CostRecordStalled());
          }, costRecordTimeoutMs);
        });
        written.catch(() => undefined);
        await Promise.race([written, stalled]);
      } catch (error) {
        try {
          costRecordFailures.add(1);
          // the kind of failure only (an error code or class name), never its message
          logger.warn('ai provider call may not be recorded', {
            call_id: callId,
            input_units: billed.inputUnits,
            output_units: billed.outputUnits,
            cost_micro_usd: cost,
            failure: isAppError(error)
              ? error.code
              : error instanceof Error
                ? error.name
                : 'unknown',
          });
        } catch {
          // telemetry never fails the work it observes
        }
      } finally {
        if (waited !== undefined) clearTimeout(waited);
      }
    }
    // ValidateStructuredAIOutput: an invalid answer is never a result, and is not retried
    const checked = validateProviderAnswer(called.answer);
    if (!checked.ok) {
      await record(eventId, plan, { kind: 'failure', reason: 'MALFORMED_OUTPUT' });
      noted('RecordAIAnalysis', 'malformed');
      return;
    }
    const recorded = await record(eventId, plan, { kind: 'output', output: checked.output });
    noted('RecordAIAnalysis', recorded.data.accepted ? 'recorded' : 'rejected');
  }

  return driveCases({
    diagnosis,
    actor,
    commit,
    readPlan,
    noted,
    analyse,
  });
}

type Commit = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;

/** What the drive loop shares between the two modes (FIX-DIAG-009 plan D-2). */
interface DriverParts {
  readonly diagnosis: DiagnosisApplication;
  readonly actor: { readonly type: 'system'; readonly id: string };
  readonly commit: Commit;
  readonly readPlan: (caseId: string) => Promise<OrchestrationPlan>;
  readonly noted: (step: OrchestratorStep, outcome: string) => void;
  /**
   * What a case in `ANALYZING` gets: the provider's analysis. Absent (route-only, FIX-DIAG-009
   * review m9): no analysis is ever started, and a case that would need one is reported, unchanged.
   */
  readonly analyse?: (
    eventId: string,
    plan: OrchestrationPlan,
    onStep: (step: OrchestratorStep) => void,
  ) => Promise<OrchestratorOutcome>;
  /** Called when a case would need the provider a route-only worker does not have. */
  readonly noProvider?: () => void;
}

/**
 * The one drive loop of both modes: the stored state decides the step, each command carries an
 * operation id that is a function of the delivery's event id and the step, a replayed step that
 * changed nothing ends the delivery as stale, and a held case waits for its media unless refused.
 */
function driveCases(parts: DriverParts): Orchestrator {
  const { diagnosis, actor, commit, readPlan, noted, analyse } = parts;
  const refuseWithoutProvider = (step: OrchestratorStep): never => {
    parts.noProvider?.();
    noted(step, 'no_provider');
    throw new AppError(AI_ORCHESTRATOR_NO_PROVIDER);
  };
  const orchestrator: Orchestrator = {
    async run({ eventId, caseId, onStep }): Promise<OrchestratorOutcome> {
      const begin = (step: OrchestratorStep): void => {
        onStep?.(step);
      };
      // a case moves at most through four stored states in one delivery
      let seen = '';
      for (let guard = 0; guard < 6; guard += 1) {
        const plan = await readPlan(caseId);
        // a step that replayed changed nothing: this delivery is stale (an old event of a case that
        // went back for more evidence and was resubmitted). It ends as skipped, with no false
        // failure; the newer delivery drives the case (review N6)
        const here = `${plan.status}:${String(plan.version)}`;
        if (here === seen) {
          noted('StartMediaProcessing', 'stale');
          return 'skipped';
        }
        seen = here;
        if (plan.status === 'SUBMITTED') {
          begin('StartMediaProcessing');
          await commit((tx) =>
            diagnosis.commands.startMediaProcessing(tx, {
              actor,
              operationId: stepOperationId(eventId, 'start-media'),
              caseId,
              expectedVersion: plan.version,
            }),
          );
          noted('StartMediaProcessing', 'done');
          continue;
        }
        if (plan.status === 'MEDIA_PROCESSING') {
          // only a case the check REFUSED needs no media: it goes to a person at once. A case held
          // for a person (no active policy) waits for unfinished media like any other, so the
          // reviewer meets its final evidence (FIX-DIAG-007 review M2)
          const refused = plan.safety_hold === 'REFUSED';
          if (!refused && plan.pending_media_count > 0) {
            noted('StartAnalysis', 'waiting');
            throw new AppError(AI_ORCHESTRATOR_WAITING);
          }
          if (plan.safety_hold !== 'NONE' || plan.media_failed) {
            begin('RouteHeldCaseToReview');
            await commit((tx) =>
              diagnosis.commands.routeHeldCaseToReview(tx, {
                actor,
                operationId: stepOperationId(eventId, 'route'),
                caseId,
                body: { expected_version: plan.version },
              }),
            );
            noted('RouteHeldCaseToReview', 'routed');
            return 'routed';
          }
          // route-only: no analysis is started, so the history never claims a provider failed
          if (analyse === undefined) refuseWithoutProvider('StartAnalysis');
          begin('StartAnalysis');
          await commit((tx) =>
            diagnosis.commands.startAnalysis(tx, {
              actor,
              operationId: stepOperationId(eventId, 'start-analysis'),
              caseId,
              expectedVersion: plan.version,
            }),
          );
          noted('StartAnalysis', 'done');
          continue;
        }
        if (plan.status === 'ANALYZING') {
          if (analyse === undefined) return refuseWithoutProvider('RecordAIAnalysis');
          return await analyse(eventId, plan, begin);
        }
        noted('StartMediaProcessing', 'skipped');
        return 'skipped';
      }
      throw new Error('the orchestrator did not settle the case');
    },

    async failAnalysis({ eventId, caseId }): Promise<boolean> {
      // route-only records no analysis failure: no provider was ever called by it
      if (analyse === undefined) return false;
      const plan = await readPlan(caseId);
      if (plan.status !== 'ANALYZING') return false;
      await commit((tx) =>
        diagnosis.commands.recordAIAnalysis(tx, {
          actor,
          operationId: stepOperationId(eventId, 'exhausted'),
          caseId,
          expectedVersion: plan.version,
          analysis: { kind: 'failure', reason: 'PROVIDER_ERROR' },
        }),
      );
      noted('RecordAIAnalysis', 'exhausted');
      return true;
    },
  };
  return Object.freeze(orchestrator);
}

/** The parts of a route-only orchestrator: no provider, no settings, no store, no consent port. */
export interface RouteOnlyOrchestratorOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly diagnosis: DiagnosisApplication;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
}

/**
 * The route-only orchestrator (FIX-DIAG-009 plan D-2, D-3), composed while `DIAGNOSIS_AI_PROVIDER` is
 * `none`: it drives a submitted case to a person and never to an AI provider, for it holds none.
 * `SUBMITTED -> MEDIA_PROCESSING`; a refused case is routed to review at once; a case held for a
 * person (or whose media failed) is routed once no upload is pending. A case whose check allows
 * (impossible while no safety policy is active) is **not** analysed and nothing false is written
 * about it (security review m9): no `StartAnalysis`, no failure reason; it stays in
 * `MEDIA_PROCESSING`, the delivery ends with `AI_ORCHESTRATOR_NO_PROVIDER` recorded at once in
 * `platform.job_failures` (`ai-media:RunOrchestrator`), and `diagnosis.ai_sends_blocked{reason=
 * no_provider}` counts it. No transition takes such a case to a person today (`routeHeldCaseToReview`
 * refuses a case that is not held); the runbook says how an engineer finds and handles it.
 */
export function createRouteOnlyOrchestrator(options: RouteOnlyOrchestratorOptions): Orchestrator {
  const { database, diagnosis } = options;
  const logger = options.logger.child({ component: 'orchestrator', mode: 'route-only' });
  const steps = options.telemetry.counter(ORCHESTRATOR_STEPS_COUNTER);
  const blockedCounter = options.telemetry.counter(AI_SENDS_BLOCKED_COUNTER);
  const actor = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
  const noted = (step: OrchestratorStep, outcome: string): void => {
    try {
      steps.add(1, { step, outcome });
      logger.info('orchestrator step', { step, outcome });
    } catch {
      // telemetry never fails the work it observes
    }
  };
  const commit: Commit = (work) => database.transaction(work);
  const readPlan = (caseId: string): Promise<OrchestrationPlan> =>
    diagnosis.queries.getOrchestrationPlan({ actor, caseId });
  return driveCases({
    diagnosis,
    actor,
    commit,
    readPlan,
    noted,
    noProvider: () => {
      try {
        blockedCounter.add(1, { reason: 'no_provider' });
      } catch {
        // telemetry never fails the work it observes
      }
    },
  });
}
