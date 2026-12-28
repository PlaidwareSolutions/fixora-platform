import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { type UnresolvedValue, isUnresolved } from '@fixora/platform-policy';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import { FULFILLMENT_OPEN_OFFER_EXISTS } from '../../domain/errors/fulfillment-rule-errors.js';
import { SERVICE_REQUEST_MACHINE, targetOf } from '../../domain/state-machines/transitions.js';
import type { JobOfferState, ServiceRequestState } from '../../domain/value-objects/vocabulary.js';
import { type FulfillmentJobRuntime, derivedOperationId, systemActorOf } from './job-runtime.js';
import { generateMatchCandidates, offerJob } from './matching-commands.js';
import { expireJobOffer } from './offer-commands.js';
import { MATCHING_JOB_KEY, OFFER_EXPIRY_JOB_KEY, claimOperation } from './runtime.js';
import { escalateManualDispatch, startMatching } from './request-commands.js';

/**
 * The four time-driven Fulfillment jobs of `fixora-worker` (FIX-FUL-004 D-10 to D-13; specification
 * section 16). Each is a `ScheduledJob`: bounded by the run bound and the stop signal, one request or
 * offer per transaction, a failure for one logged with its code while the run goes on (`partial`).
 *
 * - `ExpireJobOffers`, as `fulfillment.offer-expiry-job`: each sent offer past `expires_at` through
 *   `ExpireJobOffer`.
 * - `MatchServiceRequest`, as `fulfillment.matching-job`: `CREATED` -> `StartMatching`, `MATCHING` ->
 *   `GenerateMatchCandidates`.
 * - `DispatchRetry`, as the matching job: an `OFFERING` request with no live offer -> `OfferJob`. The
 *   matching policy decides to offer the next candidate or to route to manual dispatch (OD-W4-02).
 * - `UnfulfilledRequestEscalation`: the threshold is `UNFULFILLED_AFTER`, `unresolved('OD-W4-10')`;
 *   unresolved it logs `deferred` and moves nothing.
 *
 * **Idempotency.** Every command runs under an operation id derived from `(job step, request, the
 * request's attempt count)`: a crash and retry replays, a state that has moved selects nothing.
 * **Retry, backoff, terminal failure.** A failed step rolled back, so a small transaction of its own
 * records one `JOB_ERROR_<STEP>` dispatch attempt (the code only). The next run skips the request until
 * `base x 2^(failures - 1)` (capped) has passed since the last failure; after the configured number of
 * consecutive failures the request is routed to manual dispatch with the reason `JOB_FAILED`, which
 * publishes `MANUAL_DISPATCH_REQUIRED` and is listed by `ListOpenDispatchExceptions`. An offer a
 * technician holds by then is left alone: the request goes on once it is answered or lapses. A request
 * that move fails for gets the write-once `JOB_FAILED` marker, so staff see it at once. Only a `CREATED`
 * one leaves the jobs with it (it has no edge to manual dispatch, FIX-FUL-003; hand-off H-8): any other
 * keeps its place, and the step and then the move are tried again after each backoff, up to the cap. So
 * no request is ever out of the jobs and out of the staff list. The numbers are engineering settings
 * passed in by the worker (guard G-6), never founder values.
 */

export const EXPIRE_JOB_OFFERS_JOB_NAME = 'fulfillment-expire-job-offers';
export const MATCH_SERVICE_REQUEST_JOB_NAME = 'fulfillment-match-service-request';
export const DISPATCH_RETRY_JOB_NAME = 'fulfillment-dispatch-retry';
export const UNFULFILLED_REQUEST_ESCALATION_JOB_NAME = 'fulfillment-unfulfilled-request-escalation';

/** The reason the worker records when it cannot place a request after the configured failures. */
export const JOB_FAILED_REASON = 'JOB_FAILED';
/** The reason of a request that outlived the (fixture) unfulfilled threshold. */
export const UNFULFILLED_THRESHOLD_REASON = 'UNFULFILLED_THRESHOLD';
const JOB_ERROR_PREFIX = 'JOB_ERROR_';
/**
 * The reason a matching job that is not wired logs (FIX-FUL-009 second review): the worker's switch is
 * off. The FIX-FUL-004 reason `ELIGIBILITY_ASSEMBLY_NOT_WIRED` is retired: the assembly is wired, so no
 * caller can emit it, by omission or otherwise.
 */
export const MATCHING_SWITCHED_OFF = 'MATCHING_SWITCHED_OFF';

export interface FulfillmentJobSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Requests or offers one page loads. */
  readonly pageSize: number;
}

export interface RetrySettings {
  /** Consecutive failures of one request after which it goes to manual dispatch. */
  readonly maxConsecutiveFailures: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
}

/**
 * Whether the worker runs automatic matching (FIX-FUL-004 D-11; FIX-FUL-009 D-2). Not `wired`: the two
 * matching jobs log `deferred` with `deferredReason` (by default `MATCHING_SWITCHED_OFF`, the only
 * reason a worker has since the assembly is wired; `fixora-worker` passes it explicitly) and move nothing.
 */
export interface MatchingMode {
  readonly wired: boolean;
  readonly deferredReason?: string;
}

const LIVE_OFFER: readonly JobOfferState[] = ['CREATED', 'OFFERED'];

interface Counts {
  scanned: number;
  done: number;
  failed: number;
  backoff: number;
  escalated: number;
  /** Steps another actor overtook (a staff member, the other job, a second worker): no failure. */
  superseded: number;
}

const newCounts = (): Counts => ({
  scanned: 0,
  done: 0,
  failed: 0,
  backoff: 0,
  escalated: 0,
  superseded: 0,
});

const summaryOf = (counts: Counts): JobRunResult['summary'] => ({ ...counts });

type Step = 'EXPIRE' | 'START' | 'GENERATE' | 'OFFER' | 'ESCALATE';

/** The consecutive trailing `JOB_ERROR_*` attempts of a request, and when the last one was made. */
async function failureTail(
  deps: FulfillmentJobRuntime,
  requestId: string,
): Promise<{ readonly failures: number; readonly lastAt: Date | null; readonly attempts: number }> {
  const attempts = await deps.database.transaction((tx) =>
    deps.runtime.attempts.listAttempts(tx, requestId),
  );
  let failures = 0;
  let lastAt: Date | null = null;
  for (let i = attempts.length - 1; i >= 0; i -= 1) {
    const attempt = attempts[i];
    if (!attempt?.outcomeCode.startsWith(JOB_ERROR_PREFIX)) break;
    failures += 1;
    lastAt ??= attempt.attemptedAt;
  }
  return { failures, lastAt, attempts: attempts.length };
}

/** What the list queries leave out in SQL: requests waiting out their backoff. */
const backoffOf = (now: Date, retry: RetrySettings) => ({
  now,
  baseMs: retry.backoffBaseMs,
  maxMs: retry.backoffMaxMs,
});

/** base, doubled after every further failure, never past the cap. */
function backoffMs(retry: RetrySettings, failures: number): number {
  let delay = retry.backoffBaseMs;
  for (let i = 1; i < failures && delay < retry.backoffMaxMs; i += 1) delay += delay;
  return Math.min(retry.backoffMaxMs, delay);
}

/** The write-once `JOB_FAILED` decision: a request a job could not send to a person is still listed. `false`: marked before. */
async function markTerminal(
  deps: FulfillmentJobRuntime,
  job: string,
  requestId: string,
): Promise<boolean> {
  const { runtime, database } = deps;
  return database.transaction(async (tx) => {
    const first = await claimOperation(
      runtime,
      tx,
      { type: 'ServiceRequest', id: requestId },
      derivedOperationId(job, 'terminal-marker', requestId),
      'RecordTerminalJobFailure',
    );
    if (!first) return false;
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      decisionCode: JOB_FAILED_REASON,
      reasonCodes: [JOB_FAILED_REASON],
      evaluatedAt: runtime.clock(),
    });
    return true;
  });
}

/**
 * One guarded step on a request: honours the backoff, runs the step in its own transaction, and on a
 * failure records the attempt and, after the configured failures, routes the request to a person. A
 * failed step whose request another actor moved meanwhile (`movedOn`) is counted `superseded`, not
 * recorded. Resolves `true` when the step committed.
 */
async function guarded(
  deps: FulfillmentJobRuntime,
  retry: RetrySettings,
  counts: Counts,
  job: string,
  requestId: string,
  step: Step,
  work: (tx: Transaction, attempts: number) => Promise<unknown>,
  movedOn?: () => Promise<boolean>,
): Promise<boolean> {
  const { runtime, database } = deps;
  const logger = runtime.logger.child({ job });
  counts.scanned += 1;
  let tail;
  try {
    tail = await failureTail(deps, requestId);
  } catch (error) {
    counts.failed += 1;
    logger.error('fulfillment job could not read a request', {
      service_request_id: requestId,
      ...describeError(error),
    });
    return false;
  }
  if (
    tail.failures > 0 &&
    tail.lastAt !== null &&
    runtime.clock().getTime() < tail.lastAt.getTime() + backoffMs(retry, tail.failures)
  ) {
    counts.backoff += 1;
    return false;
  }
  try {
    await database.transaction((tx) => work(tx, tail.attempts));
    counts.done += 1;
    return true;
  } catch (error) {
    const code = isAppError(error) ? error.code : 'UNKNOWN';
    // FIX-FUL-009 D-6: another actor moved the request first (a staff member's command, the other
    // matching job, a second worker): the step rolled back and is no failure of this job; the domain
    // made sure only one of them changed anything. Review m1: the re-read is tried twice; if it still
    // cannot say, the step counts as failed but writes no JOB_ERROR row (it would blame a request
    // another actor may have moved), and the next run tries again
    const moved = movedOn === undefined ? false : await readTwice(movedOn);
    if (moved === true) {
      counts.superseded += 1;
      logger.info('fulfillment job step superseded', {
        service_request_id: requestId,
        step,
        error_code: code,
      });
      return false;
    }
    if (moved === undefined) {
      counts.failed += 1;
      logger.error(
        'fulfillment job step failed; whether another actor moved the request is unknown',
        {
          service_request_id: requestId,
          step,
          error_code: code,
        },
      );
      return false;
    }
    counts.failed += 1;
    logger.error('fulfillment job step failed', {
      service_request_id: requestId,
      step,
      error_code: code,
    });
  }
  // the step rolled back: record the failure in a transaction of its own, then maybe route to a person
  const failures = tail.failures + 1;
  try {
    await database.transaction((tx) =>
      runtime.attempts.appendAttempt(tx, {
        serviceRequestId: requestId,
        mode: 'AUTOMATED',
        outcomeCode: `${JOB_ERROR_PREFIX}${step}`,
        attemptedAt: runtime.clock(),
      }),
    );
  } catch (error) {
    logger.error('fulfillment job could not record its failure', {
      service_request_id: requestId,
      ...describeError(error),
    });
    return false;
  }
  if (failures < retry.maxConsecutiveFailures) return false;
  try {
    const marked = await database.transaction(async (tx) => {
      const decisions = await runtime.decisions.listDecisions(tx, requestId);
      await escalateManualDispatch(runtime, tx, {
        actor: systemActorOf(runtime, MATCHING_JOB_KEY),
        operationId: derivedOperationId(job, 'terminal', requestId, String(failures)),
        requestId,
        reasonCode: JOB_FAILED_REASON,
        keepLiveOffer: true,
      });
      return decisions.some((decision) => decision.decisionCode === JOB_FAILED_REASON);
    });
    // once per request: one that was marked is counted already
    if (!marked) counts.escalated += 1;
    logger.error('fulfillment job failed terminally; the request needs a person', {
      service_request_id: requestId,
      step,
      failures,
    });
  } catch (error) {
    // another actor reached the request first (an offer is live, or its claim won): nobody has to be
    // asked now, so it is not marked for staff either. The failure stays recorded, so the next failed
    // step after that offer escalates
    if (await overtaken(error, movedOn)) {
      logger.info('fulfillment job left a request another actor moved', {
        service_request_id: requestId,
        step,
        failures,
        ...describeError(error),
      });
      return false;
    }
    // the write-once marker makes the request a dispatch exception. In CREATED, which has no edge to
    // manual dispatch (FIX-FUL-003), it also ends the automatic tries (review item 3); anywhere else the
    // move itself failed (a lost connection), so it is tried again after the backoff
    const marked = await markTerminal(deps, job, requestId).catch((markError: unknown) => {
      logger.error('fulfillment job could not record its terminal marker', {
        service_request_id: requestId,
        ...describeError(markError),
      });
      return false;
    });
    if (marked) counts.escalated += 1;
    logger.error('fulfillment job failed terminally and could not route the request', {
      service_request_id: requestId,
      step,
      failures,
      ...describeError(error),
    });
  }
  return false;
}

const OVERTAKEN: ReadonlySet<string> = new Set([
  FULFILLMENT_OPEN_OFFER_EXISTS.code,
  VERSION_CONFLICT.code,
]);

/** Whether the terminal escalation failed because another actor wrote the request, not on its own. */
async function overtaken(
  error: unknown,
  movedOn: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (isAppError(error) && OVERTAKEN.has(error.code)) return true;
  return movedOn !== undefined && (await readTwice(movedOn)) === true;
}

/** A re-read asked twice: its answer, or `undefined` when both reads failed. */
async function readTwice(read: () => Promise<boolean>): Promise<boolean | undefined> {
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    try {
      return await read();
    } catch {
      // asked again once; then the answer is unknown
    }
  }
  return undefined;
}

/**
 * Whether a request left the state a job step selected it in, or (for an offer) gained a live offer,
 * since the step's selection: the step was overtaken, not failed (FIX-FUL-009 D-6).
 */
function movedFrom(
  deps: FulfillmentJobRuntime,
  requestId: string,
  selected: ServiceRequestState,
): () => Promise<boolean> {
  return () =>
    deps.database.transaction(async (tx) => {
      const request = await deps.runtime.requests.loadServiceRequest(tx, requestId);
      if (request === undefined) return false;
      if (request.state !== selected) return true;
      if (selected !== 'OFFERING') return false;
      const offers = await deps.runtime.offers.listOffersForRequest(tx, requestId);
      return offers.some((offer) => LIVE_OFFER.includes(offer.state));
    });
}

/** Whether the transition table can send a request in this state to manual dispatch. */
const canReachAPerson = (state: ServiceRequestState): boolean =>
  targetOf(SERVICE_REQUEST_MACHINE, state, 'escalateToManualDispatch') !== undefined;

function stopped(context: JobRunContext): boolean {
  return context.signal.aborted || context.boundReached();
}

function resultOf(
  context: JobRunContext,
  counts: Counts,
  job: string,
  deps: FulfillmentJobRuntime,
): JobRunResult {
  const interrupted = stopped(context);
  deps.runtime.logger.child({ job }).info('fulfillment job run', { ...counts, interrupted });
  if (interrupted) return { outcome: 'interrupted', summary: summaryOf(counts) };
  return { outcome: counts.failed > 0 ? 'partial' : 'succeeded', summary: summaryOf(counts) };
}

function deferredResult(deps: FulfillmentJobRuntime, job: string, reason: string): JobRunResult {
  deps.runtime.logger.child({ job }).info('fulfillment job deferred', { reason });
  return { outcome: 'succeeded', summary: { deferred: reason } };
}

function schedule(
  name: string,
  settings: FulfillmentJobSettings,
  run: (context: JobRunContext) => Promise<JobRunResult>,
): ScheduledJob {
  return Object.freeze({
    name,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}

/** `ExpireJobOffers`: each unanswered offer past its expiry, as the offer-expiry actor. */
export function createExpireJobOffers(options: {
  readonly deps: FulfillmentJobRuntime;
  readonly settings: FulfillmentJobSettings;
  readonly retry: RetrySettings;
}): ScheduledJob {
  const { deps, settings, retry } = options;
  const { runtime, database, jobs } = deps;
  return schedule(EXPIRE_JOB_OFFERS_JOB_NAME, settings, async (context) => {
    const counts = newCounts();
    const seen = new Set<string>();
    for (;;) {
      const due = (
        await database.transaction((tx) =>
          jobs.listDueOffers(tx, {
            offered: 'OFFERED',
            asOf: runtime.clock(),
            limit: settings.pageSize,
            backoff: backoffOf(runtime.clock(), retry),
          }),
        )
      ).filter((offer) => !seen.has(offer.id));
      if (due.length === 0) break;
      for (const offer of due) {
        if (stopped(context)) return resultOf(context, counts, EXPIRE_JOB_OFFERS_JOB_NAME, deps);
        seen.add(offer.id);
        await guarded(
          deps,
          retry,
          counts,
          EXPIRE_JOB_OFFERS_JOB_NAME,
          offer.serviceRequestId,
          'EXPIRE',
          (tx) =>
            expireJobOffer(runtime, tx, {
              actor: systemActorOf(runtime, OFFER_EXPIRY_JOB_KEY),
              operationId: derivedOperationId(EXPIRE_JOB_OFFERS_JOB_NAME, offer.id),
              offerId: offer.id,
            }),
        );
      }
    }
    return resultOf(context, counts, EXPIRE_JOB_OFFERS_JOB_NAME, deps);
  });
}

/**
 * `MatchServiceRequest`: starts matching, generates candidates and makes the first serial offer, as the
 * matching actor. The first offer (FIX-FUL-009 D-5) is the same `OfferJob` `DispatchRetry` runs, made in
 * the same run for each request this run moved to `OFFERING`, so a booking reaches the first technician's
 * offer list within one run of the job; whichever of the two jobs (or a staff member) offers first, the
 * domain's request claim and the one-open-offer rule let exactly one offer through, and the other step is
 * `superseded`.
 */
export function createMatchServiceRequest(options: {
  readonly deps: FulfillmentJobRuntime;
  readonly settings: FulfillmentJobSettings;
  readonly retry: RetrySettings;
  readonly mode: MatchingMode;
}): ScheduledJob {
  const { deps, settings, retry, mode } = options;
  const { runtime, database, jobs } = deps;
  const name = MATCH_SERVICE_REQUEST_JOB_NAME;
  return schedule(name, settings, async (context) => {
    if (!mode.wired)
      return deferredResult(deps, name, mode.deferredReason ?? MATCHING_SWITCHED_OFF);
    const counts = newCounts();
    const actor = systemActorOf(runtime, MATCHING_JOB_KEY);
    const phases: readonly { readonly from: ServiceRequestState; readonly step: Step }[] = [
      { from: 'CREATED', step: 'START' },
      { from: 'MATCHING', step: 'GENERATE' },
    ];
    const generated: string[] = [];
    for (const phase of phases) {
      const requests = await database.transaction((tx) =>
        jobs.listRequestsInState(tx, {
          state: phase.from,
          // the marker ends the tries only where no edge leads to a person
          ...(canReachAPerson(phase.from) ? {} : { without: JOB_FAILED_REASON }),
          limit: settings.pageSize,
          backoff: backoffOf(runtime.clock(), retry),
        }),
      );
      for (const request of requests) {
        if (stopped(context)) return resultOf(context, counts, name, deps);
        const committed = await guarded(
          deps,
          retry,
          counts,
          name,
          request.id,
          phase.step,
          (tx) =>
            phase.step === 'START'
              ? startMatching(runtime, tx, {
                  actor,
                  operationId: derivedOperationId(name, 'start', request.id),
                  requestId: request.id,
                })
              : generateMatchCandidates(runtime, tx, {
                  actor,
                  operationId: derivedOperationId(name, 'generate', request.id),
                  requestId: request.id,
                  retryUnavailable: true, // review m7
                }),
          movedFrom(deps, request.id, phase.from),
        );
        if (committed && phase.step === 'GENERATE') generated.push(request.id);
      }
    }
    // the first offer of each request this run admitted candidates for (a request routed to a person
    // instead is not OFFERING, and the offer command refuses it before writing)
    for (const requestId of generated) {
      if (stopped(context)) return resultOf(context, counts, name, deps);
      const offering = await database.transaction(
        async (tx) => (await runtime.requests.loadServiceRequest(tx, requestId))?.state,
      );
      if (offering !== 'OFFERING') continue;
      await guarded(
        deps,
        retry,
        counts,
        name,
        requestId,
        'OFFER',
        (tx, attempts) =>
          offerJob(runtime, tx, {
            actor,
            operationId: derivedOperationId(name, 'offer', requestId, String(attempts)),
            requestId,
            retryUnavailable: true, // review m7
          }),
        movedFrom(deps, requestId, 'OFFERING'),
      );
    }
    return resultOf(context, counts, name, deps);
  });
}

/** `DispatchRetry`: the next serial offer of an `OFFERING` request with no live offer. */
export function createDispatchRetry(options: {
  readonly deps: FulfillmentJobRuntime;
  readonly settings: FulfillmentJobSettings;
  readonly retry: RetrySettings;
  readonly mode: MatchingMode;
}): ScheduledJob {
  const { deps, settings, retry, mode } = options;
  const { runtime, database, jobs } = deps;
  const name = DISPATCH_RETRY_JOB_NAME;
  return schedule(name, settings, async (context) => {
    if (!mode.wired)
      return deferredResult(deps, name, mode.deferredReason ?? MATCHING_SWITCHED_OFF);
    const counts = newCounts();
    const actor = systemActorOf(runtime, MATCHING_JOB_KEY);
    const requests = await database.transaction((tx) =>
      jobs.listOfferingWithoutLiveOffer(tx, {
        offering: 'OFFERING',
        live: LIVE_OFFER,
        limit: settings.pageSize,
        backoff: backoffOf(runtime.clock(), retry),
      }),
    );
    for (const request of requests) {
      if (stopped(context)) return resultOf(context, counts, name, deps);
      await guarded(
        deps,
        retry,
        counts,
        name,
        request.id,
        'OFFER',
        (tx, attempts) =>
          offerJob(runtime, tx, {
            actor,
            // the attempt count moves with every committed offer, expiry or escalation: a new step is a
            // new operation, a crash and retry of the same step replays
            operationId: derivedOperationId(name, 'offer', request.id, String(attempts)),
            requestId: request.id,
            retryUnavailable: true, // review m7
          }),
        movedFrom(deps, request.id, 'OFFERING'),
      );
    }
    return resultOf(context, counts, name, deps);
  });
}

/**
 * The threshold of `UnfulfilledRequestEscalation`: the governed placeholder in every deployment
 * (`UNFULFILLED_AFTER`), or a fixture value a test passes to prove the mechanics (not a reading of
 * OD-W4-10).
 */
export type UnfulfilledThreshold = UnresolvedValue | { readonly afterMs: number };

const STALLED_STATES: readonly ServiceRequestState[] = ['MATCHING', 'OFFERING'];

/** `UnfulfilledRequestEscalation`: deferred until OD-W4-10 gives a threshold (decision D-13). */
export function createUnfulfilledRequestEscalation(options: {
  readonly deps: FulfillmentJobRuntime;
  readonly settings: FulfillmentJobSettings;
  readonly retry: RetrySettings;
  readonly threshold: UnfulfilledThreshold;
}): ScheduledJob {
  const { deps, settings, retry, threshold } = options;
  const { runtime, database, jobs } = deps;
  const name = UNFULFILLED_REQUEST_ESCALATION_JOB_NAME;
  return schedule(name, settings, async (context) => {
    if (isUnresolved(threshold)) return deferredResult(deps, name, threshold.decision);
    const counts = newCounts();
    const actor = systemActorOf(runtime, MATCHING_JOB_KEY);
    const cutoff = new Date(runtime.clock().getTime() - threshold.afterMs);
    const requests = await database.transaction((tx) =>
      jobs.listRequestsStalledSince(tx, {
        states: STALLED_STATES,
        cutoff,
        limit: settings.pageSize,
        backoff: backoffOf(runtime.clock(), retry),
      }),
    );
    for (const request of requests) {
      if (stopped(context)) return resultOf(context, counts, name, deps);
      await guarded(deps, retry, counts, name, request.id, 'ESCALATE', (tx) =>
        escalateManualDispatch(runtime, tx, {
          actor,
          operationId: derivedOperationId(name, request.id),
          requestId: request.id,
          reasonCode: UNFULFILLED_THRESHOLD_REASON,
        }),
      );
    }
    return resultOf(context, counts, name, deps);
  });
}
