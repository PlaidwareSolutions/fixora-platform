/**
 * The engineering settings of the Fulfillment jobs (FIX-FUL-004 decisions D-10 to D-12; specification
 * section 16 asks the plan for idempotency, retry, timeout, backoff and terminal failure). They are
 * constants of this deployable, like the redispatch sweep's and the Supply jobs': no worker variable and
 * no deployment change, and **none is a founder, legal or commercial value**. The values a founder owns
 * (the offer expiry, the number of candidates tried, the lead time, the unfulfilled threshold) live in
 * the versioned policies and in the governed placeholders of the domain, never here (guard G-6).
 *
 * - The time-driven jobs run every minute with a 45-second bound: an offer lasts hours, so a minute is
 *   fine-grained enough and short enough that a missed run is caught at once.
 * - A request whose step keeps failing is skipped for a delay that starts at one minute and doubles
 *   after each further failure, capped at fifteen minutes; after three consecutive failures it is routed
 *   to a person (`MANUAL_DISPATCH`, reason `JOB_FAILED`).
 */
const MINUTE_MS = 60_000;

export const FULFILLMENT_JOB_SETTINGS = Object.freeze({
  intervalMs: MINUTE_MS,
  runBoundMs: 45_000,
  /** Requests or offers one page loads; a bound on one run, not a business value. */
  pageSize: 100,
});

export const FULFILLMENT_RETRY_SETTINGS = Object.freeze({
  maxConsecutiveFailures: 3,
  backoffBaseMs: MINUTE_MS,
  backoffMaxMs: 15 * MINUTE_MS,
});

/**
 * Whether `fixora-worker` holds the real adapters of cross-domain eligibility (decision D-11). It does
 * not: the single-assembly guard `fulfillment-eligibility-assembly.test.ts` keeps that assembly in
 * `apps/api/src/composition/fulfillment.ts` alone, so the worker composes the fail-closed placeholders
 * and the two matching jobs (`MatchServiceRequest`, `DispatchRetry`) log `deferred` and move nothing.
 * The consumers and `ExpireJobOffers` need no outside port and run for real. Wiring the real
 * adapters needs the lead to widen that guard (hand-off H-2); until then no request is silently
 * escalated or assigned by a worker that cannot decide.
 */
export const FULFILLMENT_MATCHING_WIRED = false;
