import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox } from '@fixora/platform-outbox';

import type { EligibilityBlockClearInput } from '../../domain/aggregates/eligibility-block.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { RISK_ACTOR_NOT_PERMITTED } from '../../domain/errors/risk-errors.js';
import { actorReference } from '../../domain/value-objects/actor-reference.js';
import { createEligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
  outboxOf,
  repositoryOptions,
} from './command-support.js';
import { eligibilityBlockClearedEvent } from './eligibility-block-events.js';
import { type EligibilityBlockDto, eligibilityBlockDto } from './create-eligibility-block.js';
import { ELIGIBILITY_BLOCK_CLEAR } from './permissions.js';

/**
 * `ClearEligibilityBlock` (FIX-RISK-010 decisions D-3 and D-4; Trust & Risk specification sections
 * 5, 7 and 15): an authorised person moves an `ACTIVE` block to `CLEARED` with a closed reason code
 * under a row lock, writes the audit row `risk.eligibility-block.clear` (before and after summaries
 * and the reason code) and appends `ELIGIBILITY_BLOCK_CLEARED`, in the caller's transaction. The same
 * clear operation id again returns the stored block with `replayed: true` and writes and appends
 * nothing; clearing a block that is not `ACTIVE` under another operation id is
 * `ELIGIBILITY_BLOCK_TRANSITION_INVALID`, an unknown id `ELIGIBILITY_BLOCK_NOT_FOUND`. **A `user`
 * only**: no system actor clears a block, so nothing automatic ever lifts a hard block (D-4). The
 * governed override of a credential block (recent sign-in, separation of duties) is FIX-RISK-012.
 */

export interface ClearEligibilityBlockInput {
  readonly blockId: string;
  readonly reasonCode: string;
  readonly operationId: string;
  readonly actor: unknown;
}

export interface ClearEligibilityBlockResult {
  readonly block: EligibilityBlockDto;
  readonly replayed: boolean;
}

export interface ClearEligibilityBlockDeps extends CommandDeps {
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the block repository. */
  readonly blocks?: EligibilityBlockRepository;
}

const NAME = 'ClearEligibilityBlock';

export function createClearEligibilityBlock(
  deps: ClearEligibilityBlockDeps,
): TrustRiskOperation<ClearEligibilityBlockInput, ClearEligibilityBlockResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const blocks = deps.blocks ?? createEligibilityBlockRepository(repositoryOptions(runtime));

  return Object.freeze({
    name: NAME,
    permission: ELIGIBILITY_BLOCK_CLEAR,
    resource: (input: ClearEligibilityBlockInput) => ({
      type: 'eligibility_block' as const,
      id: inputId(input.blockId, 'blockId', NAME),
    }),
    handle(
      tx: Transaction,
      input: ClearEligibilityBlockInput,
    ): Promise<ClearEligibilityBlockResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const actor = actorReference(fields.actor, `${NAME}: actor`, runtime.registry);
        if (actor.type !== 'user') {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'clear-block', actorType: actor.type },
          });
        }
        const blockId = inputId(fields.blockId, 'blockId', NAME);
        context.block_id = blockId;
        const { block, replayed } = await blocks.clear(tx, {
          blockId,
          // checked by the repository's `eligibilityBlockClear` before any statement
          reasonCode: fields.reasonCode as EligibilityBlockClearInput['reasonCode'],
          operationId: fields.operationId as string,
          clearedBy: actor,
          at: runtime.now(),
        });
        context.block_reason_code = block.reasonCode;
        context.replayed = replayed;
        if (!replayed) {
          await runtime.audit(tx, {
            actor: { type: actor.type, id: actor.id },
            action: ELIGIBILITY_BLOCK_CLEAR.key,
            resource: { type: 'eligibility_block', id: block.id },
            reason: block.clear?.reasonCode ?? 'UNKNOWN',
            before: { status: 'ACTIVE', reasonCode: block.reasonCode },
            after: {
              status: block.status,
              reasonCode: block.reasonCode,
              clearReasonCode: block.clear?.reasonCode ?? null,
            },
          });
          await outbox.append(tx, eligibilityBlockClearedEvent(block));
        }
        return Object.freeze({ block: eligibilityBlockDto(block), replayed });
      });
    },
  });
}
