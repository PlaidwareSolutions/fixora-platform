import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  type HomeIntelligenceApplication,
  type HomeIntelligenceApplicationOptions,
  type WaitlistConsentPort,
  createHomeIntelligenceApplication,
} from '@fixora/domain-home-intelligence/application';

export interface HomeIntelligenceCompositionDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /**
   * The waitlist-consent port (FIX-HOME-006 D8): the adapter over Customer & Identity's facade on
   * the decision pool, which the bootstrap builds (`waitlist-consent.ts`).
   */
  readonly waitlistConsent: WaitlistConsentPort;
}

/**
 * The options the production composition passes to `createHomeIntelligenceApplication`: the
 * database, the logger, the telemetry and the waitlist-consent port, and nothing else (never the
 * test-only fixed clock or system-actor override).
 */
export function homeIntelligenceApplicationOptions(
  deps: HomeIntelligenceCompositionDependencies,
): HomeIntelligenceApplicationOptions {
  return Object.freeze({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    waitlistConsent: deps.waitlistConsent,
  });
}

/**
 * The Home Intelligence composition of `fixora-api` (FIX-HOME-002 decisions D1 and D11; FIX-HOME-006
 * D8): the application over the request transaction, with the waitlist-consent port. One module per
 * domain, so no composition module other than the bootstrap reaches two domains' application
 * entries (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */
export function composeHomeIntelligence(
  deps: HomeIntelligenceCompositionDependencies,
): HomeIntelligenceApplication {
  if (!isRecord(deps)) throw new TypeError('composeHomeIntelligence: deps must be an object');
  return createHomeIntelligenceApplication(homeIntelligenceApplicationOptions(deps));
}
