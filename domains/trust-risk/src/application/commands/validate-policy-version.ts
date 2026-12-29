import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  POLICY_NOT_DECLARED,
  POLICY_VERSION_NOT_FOUND,
  POLICY_VERSION_VALUES_INVALID,
} from '../../domain/errors/risk-errors.js';
import { permittedActor } from '../../domain/state-machines/actor-permissions.js';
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
import { POLICY_VERSION_VALIDATE } from './permissions.js';

/**
 * `ValidatePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-15): checks a `DRAFT`
 * version's values against its policy's code definition, which comes from the declared policies
 * (D7; a stored policy no longer declared is `POLICY_NOT_DECLARED`). The actor is checked before
 * any read; the version is read once to find its policy, then the FIX-RISK-003 `validate` loads it
 * again, checks the expected version and writes. The audit row's `after` summary lists the
 * placeholders' decision references, never a value.
 */

export interface ValidatePolicyVersionInput {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly actor: unknown;
}

const NAME = 'ValidatePolicyVersion';

export function createValidatePolicyVersion(
  deps: PolicyCommandDeps,
): TrustRiskOperation<ValidatePolicyVersionInput, PolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);
  const lifecycle = policyLifecycle(
    deps,
    runtime,
    createPolicyVersionRepository(repositoryOptions(runtime)),
  );

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_VALIDATE,
    resource: (input: ValidatePolicyVersionInput) => ({
      type: 'policy_version' as const,
      id: inputId(input.versionId, 'versionId', NAME),
    }),
    handle(tx: Transaction, input: ValidatePolicyVersionInput): Promise<PolicyVersionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const id = inputId(fields.versionId, 'versionId', NAME);
        const expected = { id, version: inputVersion(fields.expectedVersion, NAME) };
        context.policy_version_id = id;
        permittedActor('validate', fields.actor, runtime.actorOptions);
        const at = runtime.now();
        const stored = await policyVersionReadRepository.load(tx, id);
        if (stored === undefined) throw new AppError(POLICY_VERSION_NOT_FOUND);
        context.policy_name = stored.policyName;
        const policy = declared.get(stored.policyName);
        if (policy === undefined) throw new AppError(POLICY_NOT_DECLARED);
        const { definition } = policy;

        const { version, record } = await lifecycle.validate(tx, {
          expected,
          actor: fields.actor,
          at,
          definition,
        });
        // the kinds are right; a refusal here undoes the step with the caller's transaction
        const wrong = policy.wrongValues?.(version.conditions) ?? [];
        if (wrong.length > 0) {
          throw new AppError(POLICY_VERSION_VALUES_INVALID, {
            details: { reason: 'value-not-allowed', parameters: Object.freeze([...wrong]) },
          });
        }
        await runtime.audit(
          tx,
          versionAudit(POLICY_VERSION_VALIDATE.key, record, {
            placeholders: (record.placeholders ?? []).map((entry) => ({
              parameter: entry.parameter,
              decision: entry.decision,
            })),
          }),
        );
        return policyVersionDto(version);
      });
    },
  });
}
