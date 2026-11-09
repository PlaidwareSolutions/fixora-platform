import { requireRecentAuthenticationAt } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import type { JsonObject } from '@fixora/shared-types';

import type { EligibilityBlockSubject } from '../../domain/aggregates/eligibility-block.js';
import { eligibilityBlockSubject } from '../../domain/aggregates/eligibility-block.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import {
  type ManualOverrideAggregate,
  type ManualOverrideKind,
  OVERRIDE_RELATED_POLICY,
  isManualOverrideKind,
  newManualOverride,
} from '../../domain/aggregates/manual-override.js';
import type { ManualOverrideRepository } from '../../domain/aggregates/manual-override-repository.js';
import {
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
} from '../../domain/errors/risk-errors.js';
import {
  requireIndependentOverrider,
  requireReinstatable,
} from '../../domain/state-machines/override-rules.js';
import { transitionReason } from '../../domain/state-machines/transition-reason.js';
import { actorReference } from '../../domain/value-objects/actor-reference.js';
import { createEligibilityBlockRepository } from '../../infrastructure/repositories/eligibility-block-repository.js';
import { createManualOverrideRepository } from '../../infrastructure/repositories/manual-override-repository.js';
import { createGetEffectivePolicy } from '../queries/get-effective-policy.js';
import { createClearEligibilityBlock } from './clear-eligibility-block.js';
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
import type { EligibilityBlockDto } from './create-eligibility-block.js';
import { MANUAL_OVERRIDE_CREATE } from './permissions.js';

/**
 * `CreateManualOverride` (FIX-RISK-012 decisions D-4 and D-6 to D-9; Trust & Risk specification
 * sections 3, 6 invariant 4 and 7): an authorised person overrides an eligibility outcome with a full
 * record, in the caller's transaction. The kinds:
 *
 * - `ELIGIBILITY_BLOCK_CLEAR` clears an `ACTIVE` block through `ClearEligibilityBlock` in the same
 *   transaction (the clear's operation id is this override's, so the block names it), with a clear
 *   reason that fits the block (`CLEAR_REASON_PAIRING`, D-3);
 * - `TECHNICIAN_REINSTATEMENT` records the authority for a suspended technician to return
 *   (OD-SUP-003-02): the technician must be `SUSPENDED` and have passed the eligibility check, the
 *   facts the server-side caller read from Supply. It changes no Supply state (D-8, hand-off H-1).
 *
 * Every refusal comes before any write, in this order: the actor must be a `user`; the sign-in must
 * be within 15 minutes (the route's pipeline checked it, and this re-checks the time it passed:
 * acceptance criterion 2); the reason must be non-blank text; the scope must show the person is
 * independent of the contractor concerned (criterion 3: a member of the contractor, or the technician
 * themselves, is refused; an unknown scope fails closed); then the kind's own rules. One audit row
 * `risk.manual-override.create` carries the reason, before and after, the authority, the kind and
 * the related policy (criterion 1). A replay by operation id writes nothing. The reason text is
 * RESTRICTED: it appears in the table and the audit row only, never in a log, an event or an answer.
 */

export interface CreateManualOverrideInput {
  readonly kind: unknown;
  /** The block to clear (a clear override); the subject is read from the block. */
  readonly blockId?: string;
  readonly clearReasonCode?: string;
  /** The technician (a reinstatement). */
  readonly subject?: { readonly type: string; readonly id: string };
  /** A reinstatement's facts, read by the server-side caller from Supply (D-8). */
  readonly reinstatement?: unknown;
  readonly reason: unknown;
  readonly operationId: string;
  /** What the caller established about who acts for whom (D-7). */
  readonly scope: unknown;
  /** The principal's sign-in time (ISO 8601), checked again here (D-6). */
  readonly signedInAt: unknown;
  readonly actor: unknown;
}

/** What the answer says of an override: no reason, no actor, no operation id. */
export interface ManualOverrideDto {
  readonly id: string;
  readonly kind: ManualOverrideKind;
  readonly subject: { readonly type: string; readonly id: string };
  readonly blockId: string | null;
  readonly clearReasonCode: string | null;
  readonly policyName: string;
  readonly policyVersionLabel: string | null;
  readonly createdAt: string;
}

export function manualOverrideDto(override: ManualOverrideAggregate): ManualOverrideDto {
  return Object.freeze({
    id: override.id,
    kind: override.kind,
    subject: Object.freeze({ type: override.subject.type, id: override.subject.id }),
    blockId: override.blockId,
    clearReasonCode: override.clearReasonCode,
    policyName: override.policyName,
    policyVersionLabel: override.policyVersionLabel,
    createdAt: override.createdAt.toISOString(),
  });
}

export interface CreateManualOverrideResult {
  readonly override: ManualOverrideDto;
  /** The cleared block, for a clear override; `null` for a reinstatement. */
  readonly block: EligibilityBlockDto | null;
  readonly replayed: boolean;
}

export interface CreateManualOverrideDeps extends CommandDeps {
  readonly outbox: Outbox;
  /** Test-only: wrappers over the repositories. */
  readonly blocks?: EligibilityBlockRepository;
  readonly overrides?: ManualOverrideRepository;
}

const NAME = 'CreateManualOverride';

/** The scope used to read the version of the related policy: global (FIX-RISK-013 D-4). */
const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });

export function createCreateManualOverride(
  deps: CreateManualOverrideDeps,
): TrustRiskOperation<CreateManualOverrideInput, CreateManualOverrideResult> {
  const runtime = commandRuntime(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const options = repositoryOptions(runtime);
  const blocks = deps.blocks ?? createEligibilityBlockRepository(options);
  const overrides = deps.overrides ?? createManualOverrideRepository(options);
  const clearBlock = createClearEligibilityBlock({ ...deps, outbox, blocks });
  const effective = createGetEffectivePolicy({
    logger: deps.logger,
    telemetry: deps.telemetry,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.systemActors === undefined ? {} : { systemActors: deps.systemActors }),
  });

  /** D-9: the label of the version of the related policy in force now, or `null`. Never blocks. */
  async function relatedPolicyLabel(tx: Transaction): Promise<string | null> {
    try {
      const found = await effective.handle(tx, {
        policyName: OVERRIDE_RELATED_POLICY,
        scope: GLOBAL_SCOPE,
        at: runtime.now(),
      });
      return found.effective?.policyVersion ?? null;
    } catch (error) {
      // an unresolved or unreadable policy is "no version recorded", not a reason to refuse; a
      // database failure aborts the transaction, so the next statement fails the override closed
      if (error instanceof AppError) return null;
      throw error;
    }
  }

  return Object.freeze({
    name: NAME,
    permission: MANUAL_OVERRIDE_CREATE,
    resource: () => undefined,
    handle(tx: Transaction, input: CreateManualOverrideInput): Promise<CreateManualOverrideResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const actor = actorReference(fields.actor, `${NAME}: actor`, runtime.registry);
        if (actor.type !== 'user') {
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'create-override', actorType: actor.type },
          });
        }
        if (!isManualOverrideKind(fields.kind)) {
          throw new TypeError(`${NAME}: kind must be a known override kind`);
        }
        const kind = fields.kind;
        context.override_kind = kind;
        const now = runtime.now();
        // acceptance criterion 2: a stale, missing or unreadable sign-in writes nothing
        requireRecentAuthenticationAt(
          typeof fields.signedInAt === 'string' ? fields.signedInAt : undefined,
          { now },
        );
        const signedInAt = new Date(fields.signedInAt as string);
        const reason = transitionReason(fields.reason);
        const operationId = inputId(fields.operationId, 'operationId', NAME);

        /** Stores the override and its audit row; the one place a record is made. */
        const finish = async (parts: {
          readonly subject: EligibilityBlockSubject;
          readonly contractorId: string;
          readonly blockId: string | null;
          readonly clearReasonCode: string | null;
          readonly before: JsonObject;
          readonly after: JsonObject;
          readonly block: EligibilityBlockDto | null;
          readonly blockReplayed: boolean;
        }): Promise<CreateManualOverrideResult> => {
          const policyVersionLabel = await relatedPolicyLabel(tx);
          const checked = newManualOverride(
            {
              kind,
              subject: parts.subject,
              contractorId: parts.contractorId,
              blockId: parts.blockId,
              clearReasonCode: parts.clearReasonCode,
              reason,
              before: parts.before,
              after: parts.after,
              policyName: OVERRIDE_RELATED_POLICY,
              policyVersionLabel,
              actor,
              permissionKey: MANUAL_OVERRIDE_CREATE.key,
              signedInAt,
              operationId,
            },
            runtime.registry,
          );
          const stored = await overrides.create(tx, checked);
          // N-1: a record must not claim a clear this call did not perform (the block was cleared
          // earlier under this operation id, yet no override carries it): refuse, nothing is kept
          if (parts.blockReplayed && !stored.replayed) {
            throw new AppError(ELIGIBILITY_BLOCK_TRANSITION_INVALID, {
              details: { from: 'CLEARED', operation: 'clear' },
            });
          }
          context.override_id = stored.override.id;
          context.replayed = stored.replayed || parts.blockReplayed;
          if (!stored.replayed) {
            await runtime.audit(tx, {
              actor: { type: actor.type, id: actor.id },
              action: MANUAL_OVERRIDE_CREATE.key,
              resource: { type: 'manual_override', id: stored.override.id },
              reason,
              before: parts.before,
              after: {
                ...parts.after,
                kind,
                authority: {
                  permissionKey: MANUAL_OVERRIDE_CREATE.key,
                  signedInAt: signedInAt.toISOString(),
                },
                policy: { name: OVERRIDE_RELATED_POLICY, version: policyVersionLabel },
              },
            });
          }
          return Object.freeze({
            override: manualOverrideDto(stored.override),
            block: parts.block,
            replayed: stored.replayed,
          });
        };

        if (kind === 'ELIGIBILITY_BLOCK_CLEAR') {
          const blockId = inputId(fields.blockId, 'blockId', NAME);
          context.block_id = blockId;
          const stored = await blocks.load(tx, blockId);
          if (stored === undefined) throw new AppError(ELIGIBILITY_BLOCK_NOT_FOUND);
          // acceptance criterion 3, for the subject of the block itself
          const scope = requireIndependentOverrider(actor.id, fields.scope, stored.subject);
          const cleared = await clearBlock.handle(tx, {
            blockId,
            reasonCode: fields.clearReasonCode as string,
            operationId,
            actor,
          });
          return finish({
            subject: stored.subject,
            contractorId: scope.contractorId,
            blockId,
            clearReasonCode: cleared.block.clearReasonCode,
            before: {
              status: 'ACTIVE',
              reasonCode: stored.reasonCode,
              subjectType: stored.subject.type,
            },
            after: { status: cleared.block.status, clearReasonCode: cleared.block.clearReasonCode },
            block: cleared.block,
            blockReplayed: cleared.replayed,
          });
        }

        // TECHNICIAN_REINSTATEMENT (OD-SUP-003-02): a record of authority; Supply changes the state
        const subject = eligibilityBlockSubject(fields.subject, `${NAME}: subject`);
        const scope = requireIndependentOverrider(actor.id, fields.scope, subject);
        const facts = requireReinstatable(fields.reinstatement);
        return finish({
          subject,
          contractorId: scope.contractorId,
          blockId: null,
          clearReasonCode: null,
          before: {
            technicianStatus: facts.technicianStatus,
            eligibilityCheck: facts.eligibilityCheck,
          },
          after: { decision: 'REINSTATEMENT_AUTHORISED', toStatus: 'ACTIVE' },
          block: null,
          blockReplayed: false,
        });
      });
    },
  });
}
