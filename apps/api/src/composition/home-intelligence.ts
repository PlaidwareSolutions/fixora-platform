import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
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
  /**
   * The transactional outbox the property commands append their canonical events through
   * (FIX-HOME-004 D5, D6): the process's one `createOutbox` over the event contracts loaded at
   * start-up, which the bootstrap builds before anything opens.
   */
  readonly outbox: Outbox;
}

/**
 * The options the production composition passes to `createHomeIntelligenceApplication`: the
 * database, the logger, the telemetry, the waitlist-consent port and the outbox, and nothing else
 * (never the test-only fixed clock or system-actor override).
 */
export function homeIntelligenceApplicationOptions(
  deps: HomeIntelligenceCompositionDependencies,
): HomeIntelligenceApplicationOptions {
  return Object.freeze({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    waitlistConsent: deps.waitlistConsent,
    outbox: deps.outbox,
  });
}

/**
 * The Home Intelligence composition of `fixora-api` (FIX-HOME-002 decisions D1 and D11; FIX-HOME-006
 * D8; FIX-HOME-004 D6): the application over the request transaction, with the waitlist-consent
 * port and the outbox. One module per domain, so no composition module other than the bootstrap
 * reaches two domains' application entries (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */
export function composeHomeIntelligence(
  deps: HomeIntelligenceCompositionDependencies,
): HomeIntelligenceApplication {
  if (!isRecord(deps)) throw new TypeError('composeHomeIntelligence: deps must be an object');
  return createHomeIntelligenceApplication(homeIntelligenceApplicationOptions(deps));
}
