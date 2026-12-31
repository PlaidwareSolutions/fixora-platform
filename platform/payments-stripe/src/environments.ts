import type { AppEnvironment } from '@fixora/platform-config';

import type { StripePayeeOnboarding } from './adapter.js';
import { UNPROVEN_PAYMENT_CASES, type UnprovenCase } from './unproven-cases.js';

/**
 * What each environment may do with the payment provider (ADR-0021 SC-10, amendment of 2026-12-29;
 * OD-W6-09). It is code, never configuration: `PAYMENT_PROVIDER=stripe` in an environment switches on
 * no more than its row says. Changing a row is a reviewed change with its decision record.
 *
 * - `provider`: whether a provider may be selected at all. Production may not, whatever its keys are.
 * - `keys`: the one kind of key the environment takes. Production never takes a test key; a live key
 *   needs `LIVE_KEY_ENVIRONMENTS` as well (`config.ts`).
 * - `payeeOnboarding`: the settings a company's account is created with, which decide who bears a
 *   negative balance and who is the merchant of record (SC-2; P2-O4). `null` refuses every onboarding
 *   and every new setup address before any send. On in Staging only, for test money. Commerce reads the
 *   account's status and takes only `ACTIVE`. Stripe takes the values once, when an account is made: do
 *   not change them while an onboarding call is unclear.
 * - `payouts`: `withheld` refuses every payout, and every read of one, before any send.
 * - `holdRaises`: `withheld` until Stripe has switched incremental authorization on for the accounts that
 *   charge (G-HO-013-H5-2), and R0 to R6 of that entry are shown and the way out is built. Until then no hold asks for it, because Stripe would refuse the hold, and every
 *   raise is refused before any send. Switch it only while no hold is being asked for: the same request
 *   must never be sent twice with other parameters.
 */
export interface PaymentEnvironment {
  readonly provider: 'allowed' | 'refused';
  readonly keys: 'test' | 'live';
  readonly payeeOnboarding: StripePayeeOnboarding | null;
  readonly payouts: 'withheld' | 'enabled';
  readonly holdRaises: 'withheld' | 'enabled';
}

/** The reviewed record that lets Production select a provider. */
export interface ProductionPaymentApproval {
  /** The decision record, a file of `docs/01-business/founder-decisions/`. */
  readonly record: string;
}

/** Production's own switches, one line each, so that the release gate check finds every one of them. */
export const PRODUCTION_PAYMENT_APPROVAL: ProductionPaymentApproval | null = null;
export const PRODUCTION_PAYEE_ONBOARDING: StripePayeeOnboarding | null = null;
export const PRODUCTION_PAYOUTS: PaymentEnvironment['payouts'] = 'withheld';
export const PRODUCTION_HOLD_RAISES: PaymentEnvironment['holdRaises'] = 'withheld';

const APPROVAL_RECORD = /^docs\/01-business\/founder-decisions\/[a-z0-9][a-z0-9-]*\.md$/;

/**
 * Whether an approval lets Production select a provider: it must name a decision record, and no case of
 * the port suite may still be unproven, whatever the record says.
 */
export function productionProvider(
  approval: ProductionPaymentApproval | null,
  unproven: readonly UnprovenCase[] = UNPROVEN_PAYMENT_CASES,
): PaymentEnvironment['provider'] {
  if (unproven.length > 0) return 'refused';
  return approval !== null && APPROVAL_RECORD.test(approval.record) ? 'allowed' : 'refused';
}

/**
 * How a company's account is made on Staging, in Stripe's test mode. Decision record:
 * `docs/01-business/founder-decisions/owner-decision-2026-12-31-staging-company-account-settings.md`.
 * For real money the question is asked again, so Production never takes this value.
 */
const STAGING_PAYEE_ONBOARDING: StripePayeeOnboarding = Object.freeze({
  dashboard: 'express',
  feesCollector: 'stripe',
  lossesCollector: 'stripe',
  country: 'US',
  refreshUrl: 'https://fixora-staging-contractor.nawazcoded.me/payouts?setup=expired',
  returnUrl: 'https://fixora-staging-contractor.nawazcoded.me/payouts?setup=back',
});

export const PAYMENT_ENVIRONMENTS: Readonly<Record<AppEnvironment, PaymentEnvironment>> =
  Object.freeze({
    development: Object.freeze({
      provider: 'allowed',
      keys: 'test',
      payeeOnboarding: null,
      payouts: 'withheld',
      holdRaises: 'withheld',
    }),
    staging: Object.freeze({
      provider: 'allowed',
      keys: 'test',
      payeeOnboarding: STAGING_PAYEE_ONBOARDING,
      payouts: 'withheld',
      holdRaises: 'withheld',
    }),
    production: Object.freeze({
      provider: productionProvider(PRODUCTION_PAYMENT_APPROVAL),
      keys: 'live',
      payeeOnboarding: PRODUCTION_PAYEE_ONBOARDING,
      payouts: PRODUCTION_PAYOUTS,
      holdRaises: PRODUCTION_HOLD_RAISES,
    }),
  });
