import { MATCHING_SWITCHED_OFF } from '@fixora/domain-marketplace-fulfillment/application';
import {
  type AppEnvironment,
  ConfigError,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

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

const OWNER = 'FIX-FUL-009';
const SECTION = 'fulfillment_matching';

/**
 * The `fulfillment_matching` configuration category (FIX-FUL-009 decision D-2): whether this worker
 * runs automatic matching (`MatchServiceRequest` and `DispatchRetry`) or leaves it to staff (the
 * OD-W4-01 commands, which stay the fallback either way). Off unless set to `true` (absent or `false`:
 * the two jobs log `deferred` with `MATCHING_SWITCHED_OFF` and move nothing, as before); the offer
 * expiry and the consumers run either way. It is a switch of this deployment, not a business value:
 * what matching does is decided by the active policy versions (OD-W4-02, OD-W4-03, OD-W4-14), and with
 * none active the domain routes a request to a person, never to an offer. **Production refuses `true`**
 * at start-up: switching matching on there is a later decision of the lead and the owner, never a copied
 * variable (the requirement's scope excludes production).
 */
export const fulfillmentMatchingSection = defineSection('fulfillment_matching', {
  FULFILLMENT_MATCHING_ENABLED: field
    .boolean({
      description:
        'Whether the worker matches booked requests and offers them by itself (true) or leaves matching to staff (false, the default); refused as true in production',
      owner: OWNER,
    })
    .withDefault(false),
});

export type FulfillmentMatchingConfig = SectionValues<typeof fulfillmentMatchingSection.fields>;

/** The reason the matching jobs log while the switch is off (the domain's own constant). */
export { MATCHING_SWITCHED_OFF };

/** The matching mode of the worker; `true` in production is a configuration error, before anything opens. */
export function fulfillmentMatchingModeFrom(
  config: FulfillmentMatchingConfig,
  environment: AppEnvironment,
): { readonly wired: boolean; readonly deferredReason: string } {
  const enabled = config.FULFILLMENT_MATCHING_ENABLED;
  if (enabled && environment === 'production') {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'FULFILLMENT_MATCHING_ENABLED',
        message:
          'automatic matching is not switched on in production by a variable (FIX-FUL-009 D-2); leave it unset or false',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({ wired: enabled, deferredReason: MATCHING_SWITCHED_OFF });
}
