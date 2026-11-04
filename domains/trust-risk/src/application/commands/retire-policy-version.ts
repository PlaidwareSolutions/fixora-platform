import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  POLICY_VERSION_NOT_FOUND,
  RISK_ACTOR_NOT_PERMITTED,
} from '../../domain/errors/risk-errors.js';
import { permittedActor } from '../../domain/state-machines/actor-permissions.js';
import { fixedTransitionReason } from '../../domain/state-machines/transition-reason.js';
import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandLogContext,
  type EventCommandDeps,
  type PolicyVersionDto,
  type TrustRiskOperation,
  commandRuntime,
  declaredOf,
  inputId,
  inputRecord,
  inputVersion,
  outboxOf,
  policyLifecycle,
  policyVersionDto,
  repositoryOptions,
  versionAudit,
} from './command-support.js';
import { POLICY_VERSION_RETIRE } from './permissions.js';
import { policyVersionRetiredEvent } from './policy-version-events.js';

/**
 * `RetirePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-7(b), PE-12, PE-16):
 * retires an `ACTIVE` version (the FIX-RISK-003 `retire`) or abandons one that was never `ACTIVE`
 * (`DRAFT`, `VALIDATED` or `APPROVED`: `abandon`), with a reason; both re-check the state and the
 * expected version, so a race ends in `VERSION_CONFLICT` or `POLICY_VERSION_TRANSITION_INVALID`. A
 * `RETIRED` version goes to `retire`, which refuses it. The audit row's action is
 * `policy-version.retire` in both cases; its `after.operation` tells `retire` from `abandon`.
 *
 * A `system` actor is accepted only when it is listed (`RETIRE_SYSTEM_ACTOR_KEYS`: the PE-16
 * effective-date job's actor, FIX-RISK-004 D6) and only with the reason exactly
 * `EFFECTIVE_WINDOW_CLOSED`, otherwise `RISK_TRANSITION_REASON_REQUIRED` with `details.reason`
 * `fixed-reason-required` (FIX-RISK-003 hand-off H-5). An unlisted system actor is
 * `RISK_ACTOR_NOT_PERMITTED`, and so is a listed one on an `ACTIVE` version whose `effective_to` is
 * open or still ahead of the command clock (least privilege, FIX-RISK-004 D7). A system actor
 * never abandons a version.
 *
 * Since FIX-RISK-004 (D3, D4) retiring an `ACTIVE` version appends `POLICY_VERSION_RETIRED` to the
 * outbox in the same transaction as the state change and the audit row (`retired_by` `command` for
 * a person, `effective_window_closed` for the job); abandoning a never-`ACTIVE` version writes no
 * event, because no consumer ever saw it.
 */

/** The only reason a listed system actor may give (ADR-0010 PE-16). */
export const EFFECTIVE_WINDOW_CLOSED = 'EFFECTIVE_WINDOW_CLOSED';

export interface RetirePolicyVersionInput {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  readonly actor: unknown;
}

/**
 * What `RetirePolicyVersion` returns (FIX-RISK-005 decision D9): the version and which of the two
 * operations ran, so the route counts `trust_risk.policy_version.retired{path=command}` for a
 * retirement only, never for an abandonment (FIX-RISK-004 hand-off H-3).
 */
export interface RetiredPolicyVersionDto extends PolicyVersionDto {
  readonly operation: 'retire' | 'abandon';
}

const NAME = 'RetirePolicyVersion';

const ABANDONABLE: readonly string[] = ['DRAFT', 'VALIDATED', 'APPROVED'];

export function createRetirePolicyVersion(
  deps: EventCommandDeps,
): TrustRiskOperation<RetirePolicyVersionInput, RetiredPolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  declaredOf(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const lifecycle = policyLifecycle(
    deps,
    runtime,
    createPolicyVersionRepository(repositoryOptions(runtime)),
  );

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_RETIRE,
    resource: (input: RetirePolicyVersionInput) => ({
      type: 'policy_version' as const,
      id: inputId(input.versionId, 'versionId', NAME),
    }),
    handle(tx: Transaction, input: RetirePolicyVersionInput): Promise<RetiredPolicyVersionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const id = inputId(fields.versionId, 'versionId', NAME);
        const expected = { id, version: inputVersion(fields.expectedVersion, NAME) };
        context.policy_version_id = id;
        const actor = permittedActor('retire', fields.actor, runtime.actorOptions);
        if (actor.type === 'system') fixedTransitionReason(fields.reason, EFFECTIVE_WINDOW_CLOSED);
        const at = runtime.now();
        const stored = await policyVersionReadRepository.load(tx, id);
        if (stored === undefined) throw new AppError(POLICY_VERSION_NOT_FOUND);
        context.policy_name = stored.policyName;
        if (
          actor.type === 'system' &&
          stored.state === 'ACTIVE' &&
          (stored.effectiveTo === null || stored.effectiveTo.getTime() > at.getTime())
        ) {
          // D7: the job's actor retires only a version whose window has closed
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'retire', actorType: 'system' },
          });
        }

        const transition = { expected, actor: fields.actor, at, reason: fields.reason };
        if (ABANDONABLE.includes(stored.state)) {
          const { version, record } = await lifecycle.abandon(tx, transition);
          await runtime.audit(tx, versionAudit(POLICY_VERSION_RETIRE.key, record));
          return Object.freeze({ ...policyVersionDto(version), operation: 'abandon' as const });
        }
        const { version, record } = await lifecycle.retire(tx, transition);
        await runtime.audit(tx, versionAudit(POLICY_VERSION_RETIRE.key, record));
        const path = actor.type === 'system' ? 'window' : 'command';
        await outbox.append(
          tx,
          policyVersionRetiredEvent(
            version,
            record,
            path === 'window' ? 'effective_window_closed' : 'command',
          ),
        );
        // No `trust_risk.policy_version.retired` count here (review finding R3): inside the caller's
        // open transaction a count would survive a later rollback. The job counts `path=window` after
        // its own commit; the `path=command` count belongs to the FIX-RISK-005 route after its commit
        // (hand-off H-3).
        return Object.freeze({ ...policyVersionDto(version), operation: 'retire' as const });
      });
    },
  });
}
