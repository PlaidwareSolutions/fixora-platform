import type { DeclaredPolicies } from '@fixora/domain-trust-risk';
import {
  type TrustRiskApplication,
  type TrustRiskApplicationOptions,
  createTrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

/**
 * Whether a user is the sole `ACTIVE` holder of a platform-scope permission (ADR-0011 "Sole-approver
 * check for policy approval"; ADR-0010 PE-19, OD-0010-1): the Customer & Identity facade query
 * `isSoleActivePlatformHolder(userId, permissionKey)` that FIX-ID-005 provides, read by the approve
 * route on the decision pool (P1) and passed to `ApprovePolicyVersion` as command input (S4).
 */
export type SoleHolderQuery = (userId: string, permissionKey: string) => Promise<boolean>;

/**
 * The sole-holder query the bootstrap composes until FIX-ID-005 merges (FIX-RISK-005 decision D4;
 * founder decision 2026-11-03): it answers `false` for every user, so a Development self-approval
 * is refused `POLICY_APPROVAL_SEPARATION_REQUIRED` (`self-approval-not-sole-holder`) in every
 * deployed environment, and Staging and Production keep two-person approval as always. It never
 * answers `true`. At the final rebase after FIX-ID-005 the Trust & Risk composition lines of the
 * bootstrap replace it with the Customer & Identity facade's query on the decision pool.
 */
export const REFUSING_SOLE_HOLDER_QUERY: SoleHolderQuery = Object.freeze((): Promise<boolean> =>
  Promise.resolve(false),
);

export interface TrustRiskCompositionDependencies {
  /** The request pool: the queries read here, each in its own transaction. */
  readonly database: Database;
  /** The declared code policies the bootstrap built at start-up (FIX-RISK-002 D7, H-8). */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The process's one outbox (FIX-HOME-004 D6; FIX-RISK-004 hand-off H-2). */
  readonly outbox: Outbox;
}

/**
 * The options the production composition passes to `createTrustRiskApplication`: the database,
 * the declared policies, the logger, the telemetry and the outbox, and nothing else (never the
 * test-only clock, audit writer or system-actor override).
 */
export function trustRiskApplicationOptions(
  deps: TrustRiskCompositionDependencies,
): TrustRiskApplicationOptions {
  return Object.freeze({
    database: deps.database,
    declared: deps.declared,
    logger: deps.logger,
    telemetry: deps.telemetry,
    outbox: deps.outbox,
  });
}

/**
 * The Trust & Risk composition of `fixora-api` (FIX-RISK-005 decisions D1, D4 and D8): the
 * application over the request transaction with the process outbox. One module per domain, so no
 * composition module other than the bootstrap reaches two domains' application entries
 * (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */
export function composeTrustRisk(deps: TrustRiskCompositionDependencies): TrustRiskApplication {
  if (!isRecord(deps)) throw new TypeError('composeTrustRisk: deps must be an object');
  return createTrustRiskApplication(trustRiskApplicationOptions(deps));
}
