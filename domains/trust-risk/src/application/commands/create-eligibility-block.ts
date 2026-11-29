import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';

import {
  type EligibilityBlockAggregate,
  MANUAL_BLOCK_REASON_CODE,
  isCredentialBlockReasonCode,
  newEligibilityBlock,
} from '../../domain/aggregates/eligibility-block.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { RISK_ACTOR_NOT_PERMITTED } from '../../domain/errors/risk-errors.js';
import { transitionReason } from '../../domain/state-machines/transition-reason.js';
import { actorReference } from '../../domain/value-objects/actor-reference.js';
import { createEligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import {
  CREDENTIAL_EXPIRED_ACTOR_KEY,
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
  outboxOf,
  repositoryOptions,
} from './command-support.js';
import { eligibilityBlockCreatedEvent } from './eligibility-block-events.js';
import { ELIGIBILITY_BLOCK_CREATE } from './permissions.js';

/**
 * `CreateEligibilityBlock` (FIX-RISK-010 decisions D-3 and D-4; Trust & Risk specification sections
 * 3, 5, 7 and 15): stores one `ACTIVE` block on a technician or a contractor, writes the audit row
 * `risk.eligibility-block.create` and appends `ELIGIBILITY_BLOCK_CREATED`, in the caller's
 * transaction (a command's, or the consumer's under `consumeOnce`). Idempotent by operation id and,
 * while a block is `ACTIVE`, by subject, reason code and cause: a repeat returns the stored block
 * with `replayed: true`, writes no audit row and appends no event.
 *
 * Who may use which reason code is checked first, before any read or write: a `user` (an authorised
 * person: permission `risk.eligibility-block.create`, authorised by the caller) may use only
 * `MANUAL_STAFF_BLOCK`; the one registered system actor `trust-risk.credential-expired` may use only
 * the credential reason codes; any other system actor, or a crossed pair, is
 * `RISK_ACTOR_NOT_PERMITTED`. The block holds no duration (none is decided, D-5). A block never
 * acts by itself: it is read, at the moment of every decision, through the block query (D-9).
 *
 * **A person's reason (FIX-RISK-014 D-3; OD-W8-04 B).** A `user` must give a reason: non-blank text
 * of at most 1,000 code points with no control character (`transitionReason`,
 * `RISK_TRANSITION_REASON_REQUIRED`), checked right after the actor and before any read or write.
 * The system actor gives none (one given is checked the same way). The text is written to the audit
 * row's `reason` only: never to the block, the event, the answer, a log line or an error. A replay
 * by operation id writes no audit row, so a second reason is not recorded.
 */

export interface CreateEligibilityBlockInput {
  readonly subject: { readonly type: string; readonly id: string };
  readonly reasonCode: string;
  readonly sourceEvent?: { readonly id: string; readonly type: string } | null;
  readonly causeId?: string | null;
  readonly operationId: string;
  readonly actor: unknown;
  /** A person's reason, required for a `user` (D-3); RESTRICTED, written to the audit row only. */
  readonly reason?: unknown;
}

/** What the commands and the staff read return of a block: no cause, operation id or actor. */
export interface EligibilityBlockDto {
  readonly id: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly reasonCode: string;
  readonly status: string;
  readonly clearReasonCode: string | null;
  readonly clearedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
}

export function eligibilityBlockDto(block: EligibilityBlockAggregate): EligibilityBlockDto {
  return Object.freeze({
    id: block.id,
    subject: Object.freeze({ type: block.subject.type, id: block.subject.id }),
    reasonCode: block.reasonCode,
    status: block.status,
    clearReasonCode: block.clear?.reasonCode ?? null,
    clearedAt: block.clear?.at.toISOString() ?? null,
    version: block.version,
    createdAt: block.createdAt.toISOString(),
  });
}

export interface CreateEligibilityBlockResult {
  readonly block: EligibilityBlockDto;
  readonly replayed: boolean;
}

export interface CreateEligibilityBlockDeps extends CommandDeps {
  /** The transactional outbox; required, so an event can never be silently dropped. */
  readonly outbox: Outbox;
  /** Test-only: a wrapper over the block repository. */
  readonly blocks?: EligibilityBlockRepository;
}

const NAME = 'CreateEligibilityBlock';

export function createCreateEligibilityBlock(
  deps: CreateEligibilityBlockDeps,
): TrustRiskOperation<CreateEligibilityBlockInput, CreateEligibilityBlockResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const blocks = deps.blocks ?? createEligibilityBlockRepository(repositoryOptions(runtime));
  const consumerActorId = systemActorId(CREDENTIAL_EXPIRED_ACTOR_KEY, runtime.registry);

  return Object.freeze({
    name: NAME,
    permission: ELIGIBILITY_BLOCK_CREATE,
    resource: () => undefined,
    handle(
      tx: Transaction,
      input: CreateEligibilityBlockInput,
    ): Promise<CreateEligibilityBlockResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        // the actor and its reason code first: a refused pair reads and writes nothing
        const actor = actorReference(fields.actor, `${NAME}: actor`, runtime.registry);
        const credentialCode = isCredentialBlockReasonCode(fields.reasonCode);
        const permitted =
          actor.type === 'system'
            ? actor.id === consumerActorId && credentialCode
            : fields.reasonCode === MANUAL_BLOCK_REASON_CODE;
        if (!permitted) {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'create-block', actorType: actor.type },
          });
        }
        // FIX-RISK-014 D-3: a person's reason, before any read or write
        const reason =
          actor.type === 'user' || fields.reason !== undefined
            ? transitionReason(fields.reason)
            : undefined;
        const checked = newEligibilityBlock(
          {
            subject: fields.subject,
            reasonCode: fields.reasonCode,
            sourceEvent: fields.sourceEvent,
            causeId: fields.causeId,
            operationId: fields.operationId,
            createdBy: actor,
          },
          runtime.registry,
        );
        const { block, replayed } = await blocks.create(tx, checked);
        context.block_id = block.id;
        context.block_reason_code = block.reasonCode;
        context.replayed = replayed;
        if (!replayed) {
          await runtime.audit(tx, {
            actor: { type: actor.type, id: actor.id },
            action: ELIGIBILITY_BLOCK_CREATE.key,
            resource: { type: 'eligibility_block', id: block.id },
            ...(reason === undefined ? {} : { reason }),
            after: {
              status: block.status,
              reasonCode: block.reasonCode,
              subjectType: block.subject.type,
            },
          });
          await outbox.append(tx, eligibilityBlockCreatedEvent(block));
        }
        return Object.freeze({ block: eligibilityBlockDto(block), replayed });
      });
    },
  });
}
