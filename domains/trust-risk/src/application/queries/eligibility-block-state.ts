import type { Database } from '@fixora/platform-database';
import type { Logger } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import { eligibilityBlockSubject } from '../../domain/aggregates/eligibility-block.js';
import { eligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { MAX_STATE_SUBJECTS } from '../../infrastructure/repositories/eligibility-block-repository.js';
import { errorCodeOf } from '../commands/command-support.js';

/**
 * `GetEligibilityBlockState` (FIX-RISK-010 decisions D-9 and D-14; Trust & Risk specification section
 * 8; Constitution section 12), the one read of eligibility blocks other domains use. Given one to
 * four subject references (a technician and its contractor), it answers a gate input, not a score:
 *
 * - `BLOCKED`: at least one `ACTIVE` block names a subject; `reasonCodes` lists the distinct closed
 *   codes.
 * - `CLEAR`: the read succeeded and found no `ACTIVE` block. It is not eligibility: the caller still
 *   evaluates everything else.
 * - `UNKNOWN`: **every other case**: an empty, oversized or malformed subject list, a closed or
 *   failing database, a timeout. The reader never throws and never answers `CLEAR` on doubt, and the
 *   failure is logged by code only (never a subject).
 *
 * A caller passes only the literal `CLEAR` (`isBlockClear`); `BLOCKED` and `UNKNOWN` both refuse, so
 * a block outranks any ranking and an unreadable state fails closed. The answer has no weight, rank
 * or number a ranking could add to, and it must be asked before any ranking input is read and again
 * on every evaluation: a stale projection never outranks a block. The read runs in a transaction of
 * its own on the `Database` it is built with and never joins the caller's (ADR-0011 T2), so it is a
 * snapshot with no check-then-act guarantee, which is why a consumer asks at the moment it decides.
 */

export type EligibilityBlockState = 'CLEAR' | 'BLOCKED' | 'UNKNOWN';

export interface EligibilityBlockStateResult {
  readonly state: EligibilityBlockState;
  /** The distinct reason codes of the ACTIVE blocks; empty unless `BLOCKED`. */
  readonly reasonCodes: readonly string[];
}

export interface EligibilityBlockStateRequest {
  readonly subjects: readonly { readonly type: string; readonly id: string }[];
}

/** True only for `CLEAR`: the one answer a gate lets through. `BLOCKED` and `UNKNOWN` both refuse. */
export function isBlockClear(state: unknown): state is 'CLEAR' {
  return state === 'CLEAR';
}

export interface EligibilityBlockStateReader {
  stateOf(request: EligibilityBlockStateRequest): Promise<EligibilityBlockStateResult>;
}

export interface EligibilityBlockStateReaderDeps {
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  /** Test-only: a wrapper over the block repository. */
  readonly blocks?: Pick<EligibilityBlockRepository, 'activeReasonCodes'>;
}

const UNKNOWN: EligibilityBlockStateResult = Object.freeze({
  state: 'UNKNOWN' as const,
  reasonCodes: Object.freeze([] as string[]),
});

const LOG_MESSAGE = 'trust_risk.eligibility_block_state';

export function createEligibilityBlockStateReader(
  deps: EligibilityBlockStateReaderDeps,
): EligibilityBlockStateReader {
  const owner = 'createEligibilityBlockStateReader';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { database } = deps;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const logger = deps.logger.child({ domain: 'trust-risk' });
  const blocks = deps.blocks ?? eligibilityBlockRepository;

  function refused(code: string): EligibilityBlockStateResult {
    try {
      logger.warn(LOG_MESSAGE, {
        operation: 'GetEligibilityBlockState',
        result: 'unknown',
        error_code: code,
      });
    } catch {
      // the log never changes an outcome
    }
    return UNKNOWN;
  }

  return Object.freeze({
    async stateOf(request: EligibilityBlockStateRequest): Promise<EligibilityBlockStateResult> {
      try {
        const subjects: unknown = isRecord(request) ? request.subjects : undefined;
        if (
          !Array.isArray(subjects) ||
          subjects.length < 1 ||
          subjects.length > MAX_STATE_SUBJECTS
        ) {
          return refused('SUBJECTS_INVALID');
        }
        // a malformed reference is a TypeError here, before any statement: the answer is UNKNOWN
        const checked = subjects.map((subject) =>
          eligibilityBlockSubject(subject, 'GetEligibilityBlockState: subject'),
        );
        const reasonCodes = await database.transaction((tx) =>
          blocks.activeReasonCodes(tx, checked),
        );
        return reasonCodes.length === 0
          ? Object.freeze({ state: 'CLEAR' as const, reasonCodes: Object.freeze([] as string[]) })
          : Object.freeze({
              state: 'BLOCKED' as const,
              reasonCodes: Object.freeze([...reasonCodes]),
            });
      } catch (error) {
        // a malformed subject (TypeError), a closed or failing database, a timeout: all unknown
        return refused(errorCodeOf(error));
      }
    },
  });
}
