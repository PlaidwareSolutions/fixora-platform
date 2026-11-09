import type { Transaction } from '@fixora/platform-database';

import { eligibilityBlockSubject } from '../../domain/aggregates/eligibility-block.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { eligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
} from '../commands/command-support.js';
import {
  type EligibilityBlockDto,
  eligibilityBlockDto,
} from '../commands/create-eligibility-block.js';
import { ELIGIBILITY_BLOCK_READ } from '../commands/permissions.js';

/**
 * `GetEligibilityBlocks` (FIX-RISK-010 decision D-11; Trust & Risk specification section 8): the
 * blocks of one technician or contractor, `ACTIVE` and `CLEARED`, newest first, at most
 * `ELIGIBILITY_BLOCKS_LIMIT`. The DTO carries the closed reason codes, status, version and instants:
 * never a cause, an operation id, an actor or a source event. Permission `risk.eligibility-block.read`
 * (no resource type), enforced by the caller before this runs; platform staff only. The application
 * entry wraps the read in its own audited transaction. This is the staff read; Supply reads the state
 * through `createEligibilityBlockStateReader` (D-9), which is not this query.
 */

/** The most blocks one read returns: an implementation bound, not a business rule. */
export const ELIGIBILITY_BLOCKS_LIMIT = 50;

export interface GetEligibilityBlocksInput {
  readonly subject: { readonly type: string; readonly id: string };
}

export interface EligibilityBlocksResult {
  readonly blocks: readonly EligibilityBlockDto[];
}

export interface GetEligibilityBlocksDeps extends CommandDeps {
  /** Test-only: a wrapper over the block repository. */
  readonly blocks?: Pick<EligibilityBlockRepository, 'listForSubject'>;
}

const NAME = 'GetEligibilityBlocks';

export function createGetEligibilityBlocks(
  deps: GetEligibilityBlocksDeps,
): TrustRiskOperation<GetEligibilityBlocksInput, EligibilityBlocksResult> {
  const runtime = commandRuntime(deps, NAME);
  const blocks = deps.blocks ?? eligibilityBlockRepository;

  return Object.freeze({
    name: NAME,
    permission: ELIGIBILITY_BLOCK_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetEligibilityBlocksInput): Promise<EligibilityBlocksResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const subject = eligibilityBlockSubject(
          inputRecord(input, NAME).subject,
          `${NAME}: subject`,
        );
        const found = await blocks.listForSubject(tx, subject, ELIGIBILITY_BLOCKS_LIMIT);
        return Object.freeze({ blocks: Object.freeze(found.map(eligibilityBlockDto)) });
      });
    },
  });
}
