import type { Database } from '@fixora/platform-database';
import type { Logger } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import { claimRepository } from '../../infrastructure/repositories/claim-repository.js';
import { errorCodeOf } from '../commands/command-support.js';

/**
 * `GetOpenClaimState` (G-COM-004-3), the read Commerce asks before a payout: does this work order have
 * a claim that is not closed?
 *
 * - `OPEN`: at least one claim is in any state but `CLOSED`.
 * - `NONE`: the read succeeded and found none. A withdrawn claim is `CLOSED`.
 * - `UNKNOWN`: every other case: a malformed id, a closed or failing database, no free connection in
 *   time. The query has no time limit of its own (G-COM-004-3). The reader never throws and never
 *   answers `NONE` on doubt; the failure is logged by code only.
 *
 * It names no claim, person or outcome. As `GetEligibilityBlockState`, it runs in a transaction of its
 * own and never joins the caller's (ADR-0011 T2), so a caller asks at the moment it decides.
 */
export type OpenClaimState = 'NONE' | 'OPEN' | 'UNKNOWN';

export interface OpenClaimStateReader {
  stateOf(workOrderId: string): Promise<OpenClaimState>;
}

export interface OpenClaimStateReaderDeps {
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  /** Test-only: a wrapper over the claim repository. */
  readonly claims?: Pick<ClaimRepository, 'hasOpenClaim'>;
}

const LOG_MESSAGE = 'trust_risk.open_claim_state';

export function createOpenClaimStateReader(deps: OpenClaimStateReaderDeps): OpenClaimStateReader {
  const owner = 'createOpenClaimStateReader';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const logger = deps.logger.child({ domain: 'trust-risk' });
  const claims = deps.claims ?? claimRepository;
  return Object.freeze({
    async stateOf(workOrderId: string): Promise<OpenClaimState> {
      try {
        const found: unknown = await database.transaction((tx) =>
          claims.hasOpenClaim(tx, workOrderId),
        );
        if (typeof found !== 'boolean') throw new TypeError(`${owner}: not an answer`);
        return found ? 'OPEN' : 'NONE';
      } catch (error) {
        try {
          logger.warn(LOG_MESSAGE, {
            operation: 'GetOpenClaimState',
            result: 'unknown',
            error_code: errorCodeOf(error),
          });
        } catch {
          // the log never changes an outcome
        }
        return 'UNKNOWN';
      }
    },
  });
}
