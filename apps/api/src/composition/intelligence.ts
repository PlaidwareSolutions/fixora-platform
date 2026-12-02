import {
  type IntelligenceApplicationDeps,
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  composeIntelligenceApplication,
} from '@fixora/domain-intelligence/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';

import type { IntelligenceRoutesOptions } from '../routes/intelligence.js';

/**
 * FIX-INT-002 (plan D-6, D-13): what `fixora-api` composes for the Intelligence staff routes, on the
 * request pool (no cross-domain call, ADR-0011 P1). The minimum group size is the domain's
 * `MINIMUM_GROUP_SIZE`, the owner's 10 (OD-W9-15, decided 2026-12-02), which the evaluation agreement
 * read applies to groups of homeowners, and the same 10 for event counts (G-INT-002-1, decided by the
 * owner), which the metric reads apply; no evaluation
 * consent reader is bound (the API records no evaluation: `RecordModelEvaluation` is FIX-INT-004's
 * worker consumer). `intelligence.test.ts` pins both.
 */
export function intelligenceDeps(base: {
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
}): IntelligenceApplicationDeps {
  return Object.freeze({
    database: base.database,
    logger: base.logger,
    ...(base.telemetry === undefined ? {} : { telemetry: base.telemetry }),
    minimumGroupSize: MINIMUM_GROUP_SIZE,
    eventCountMinimumGroupSize: EVENT_COUNT_MINIMUM_GROUP_SIZE,
  });
}

export function composeIntelligenceRoutes(
  base: Parameters<typeof intelligenceDeps>[0],
): IntelligenceRoutesOptions {
  return Object.freeze({ application: composeIntelligenceApplication(intelligenceDeps(base)) });
}
