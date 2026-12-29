import { APP_ENVIRONMENTS, type AppEnvironment } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';

import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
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
  refuseWrongValues,
  repositoryOptions,
  versionAudit,
} from './command-support.js';
import { POLICY_VERSION_APPROVE } from './permissions.js';

/**
 * `ApprovePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-12 and PE-19): a
 * `VALIDATED` version is approved by someone other than its creator, with a reason. The environment
 * and whether the approver is the sole `ACTIVE` holder of `policy-version.approve` are route input
 * (ADR-0011 "Sole-approver check"); the FIX-RISK-003 `approve` applies the OD-0010-1 Development
 * self-approval rule. The audit row carries the reason and, for an accepted self-approval only,
 * `selfApproval: true` in its `after` summary.
 */

export interface ApprovePolicyVersionInput {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  readonly environment: AppEnvironment;
  /** True only when the approver is the sole `ACTIVE` holder of the approve permission. */
  readonly approverIsSoleHolder: boolean;
  readonly actor: unknown;
}

const NAME = 'ApprovePolicyVersion';

export function createApprovePolicyVersion(
  deps: PolicyCommandDeps,
): TrustRiskOperation<ApprovePolicyVersionInput, PolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);
  const lifecycle = policyLifecycle(
    deps,
    runtime,
    createPolicyVersionRepository(repositoryOptions(runtime)),
  );

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_APPROVE,
    resource: (input: ApprovePolicyVersionInput) => ({
      type: 'policy_version' as const,
      id: inputId(input.versionId, 'versionId', NAME),
    }),
    handle(tx: Transaction, input: ApprovePolicyVersionInput): Promise<PolicyVersionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const id = inputId(fields.versionId, 'versionId', NAME);
        const expected = { id, version: inputVersion(fields.expectedVersion, NAME) };
        context.policy_version_id = id;
        const environment: unknown = fields.environment;
        if (!(APP_ENVIRONMENTS as readonly unknown[]).includes(environment)) {
          throw new TypeError(`${NAME}: environment must be one of ${APP_ENVIRONMENTS.join(', ')}`);
        }
        if (typeof fields.approverIsSoleHolder !== 'boolean') {
          throw new TypeError(`${NAME}: approverIsSoleHolder must be a boolean`);
        }
        const { version, record } = await lifecycle.approve(tx, {
          expected,
          approver: fields.actor,
          at: runtime.now(),
          reason: fields.reason,
          environment: environment as AppEnvironment,
          approverIsSoleHolder: fields.approverIsSoleHolder,
        });
        context.policy_name = record.policyName;
        refuseWrongValues(declared, version);
        await runtime.audit(
          tx,
          versionAudit(
            POLICY_VERSION_APPROVE.key,
            record,
            record.selfApproval === true ? { selfApproval: true } : {},
          ),
        );
        return policyVersionDto(version);
      });
    },
  });
}
