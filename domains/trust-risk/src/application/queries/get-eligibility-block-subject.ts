import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { ELIGIBILITY_BLOCK_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { eligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { MANUAL_OVERRIDE_CREATE } from '../commands/permissions.js';

/**
 * `GetEligibilityBlockSubject` (FIX-RISK-012 decision D-10): who a block is about, for the override
 * route to build the independence scope (D-7) before it runs the command. A block's subject is fixed
 * once recorded, so reading it ahead of the transaction cannot go stale, and the command re-checks it
 * against the locked block. An unknown id is `ELIGIBILITY_BLOCK_NOT_FOUND`. It returns the subject
 * reference only (no reason, cause or actor) and is not audited. Its permission is the override's (the one route that calls it authorised that): the route that calls it is itself an
 * audited staff action and the answer is not shown to the caller.
 */

export interface GetEligibilityBlockSubjectInput {
  readonly blockId: string;
}

export interface EligibilityBlockSubjectResult {
  readonly subject: { readonly type: 'technician' | 'contractor'; readonly id: string };
}

export interface GetEligibilityBlockSubjectDeps extends CommandDeps {
  /** Test-only: a wrapper over the block repository. */
  readonly blocks?: Pick<EligibilityBlockRepository, 'load'>;
}

const NAME = 'GetEligibilityBlockSubject';

export function createGetEligibilityBlockSubject(
  deps: GetEligibilityBlockSubjectDeps,
): TrustRiskOperation<GetEligibilityBlockSubjectInput, EligibilityBlockSubjectResult> {
  const runtime = commandRuntime(deps, NAME);
  const blocks = deps.blocks ?? eligibilityBlockRepository;

  return Object.freeze({
    name: NAME,
    permission: MANUAL_OVERRIDE_CREATE,
    resource: () => undefined,
    handle(
      tx: Transaction,
      input: GetEligibilityBlockSubjectInput,
    ): Promise<EligibilityBlockSubjectResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const blockId = inputId(inputRecord(input, NAME).blockId, 'blockId', NAME);
        context.block_id = blockId;
        const block = await blocks.load(tx, blockId);
        if (block === undefined) throw new AppError(ELIGIBILITY_BLOCK_NOT_FOUND);
        return Object.freeze({
          subject: Object.freeze({ type: block.subject.type, id: block.subject.id }),
        });
      });
    },
  });
}
