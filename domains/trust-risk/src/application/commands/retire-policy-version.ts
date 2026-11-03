import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { POLICY_VERSION_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { permittedActor } from '../../domain/state-machines/actor-permissions.js';
import { fixedTransitionReason } from '../../domain/state-machines/transition-reason.js';
import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandLogContext,
  type PolicyCommandDeps,
  type PolicyVersionDto,
  type TrustRiskOperation,
  commandRuntime,
  declaredOf,
  inputId,
  inputRecord,
  inputVersion,
  policyLifecycle,
  policyVersionDto,
  repositoryOptions,
  versionAudit,
} from './command-support.js';
import { POLICY_VERSION_RETIRE } from './permissions.js';

/**
 * `RetirePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-7(b), PE-12, PE-16):
 * retires an `ACTIVE` version (the FIX-RISK-003 `retire`) or abandons one that was never `ACTIVE`
 * (`DRAFT`, `VALIDATED` or `APPROVED`: `abandon`), with a reason; both re-check the state and the
 * expected version, so a race ends in `VERSION_CONFLICT` or `POLICY_VERSION_TRANSITION_INVALID`. A
 * `RETIRED` version goes to `retire`, which refuses it. The audit row's action is
 * `policy-version.retire` in both cases; its `after.operation` tells `retire` from `abandon`.
 *
 * A `system` actor is accepted only when it is listed (`RETIRE_SYSTEM_ACTOR_KEYS`, empty until
 * FIX-RISK-004 registers the PE-16 effective-date job) and only with the reason exactly
 * `EFFECTIVE_WINDOW_CLOSED`, otherwise `RISK_TRANSITION_REASON_REQUIRED` with `details.reason`
 * `fixed-reason-required` (FIX-RISK-003 hand-off H-5). An unlisted system actor is
 * `RISK_ACTOR_NOT_PERMITTED`. A system actor never abandons a version.
 */

/** The only reason a listed system actor may give (ADR-0010 PE-16). */
export const EFFECTIVE_WINDOW_CLOSED = 'EFFECTIVE_WINDOW_CLOSED';

export interface RetirePolicyVersionInput {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  readonly actor: unknown;
}

const NAME = 'RetirePolicyVersion';

const ABANDONABLE: readonly string[] = ['DRAFT', 'VALIDATED', 'APPROVED'];

export function createRetirePolicyVersion(
  deps: PolicyCommandDeps,
): TrustRiskOperation<RetirePolicyVersionInput, PolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  declaredOf(deps, NAME);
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
    handle(tx: Transaction, input: RetirePolicyVersionInput): Promise<PolicyVersionDto> {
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

        const transition = { expected, actor: fields.actor, at, reason: fields.reason };
        const { version, record } = ABANDONABLE.includes(stored.state)
          ? await lifecycle.abandon(tx, transition)
          : await lifecycle.retire(tx, transition);
        await runtime.audit(tx, versionAudit(POLICY_VERSION_RETIRE.key, record));
        return policyVersionDto(version);
      });
    },
  });
}
