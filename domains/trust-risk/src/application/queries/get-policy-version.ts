import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  PolicyConditions,
  PolicyVersionState,
} from '../../domain/aggregates/policy-version.js';
import { POLICY_VERSION_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import type { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { POLICY_VERSION_READ } from '../commands/permissions.js';

/**
 * `GetPolicyVersion` (FIX-RISK-005 decision D2; Trust & Risk specification section 8, amended by
 * PR #187 under OD-RISK-005-01): one version by identifier, the read behind the authoring route
 * `GET /api/v1/manage/policy-versions/{versionId}`. It returns the state, the optimistic-concurrency
 * version, the stored scope path, the window and the version's own values, a governed placeholder
 * as `{ kind: 'unresolved', decision }`, and the lifecycle instants; never an actor identifier (who
 * created or approved a version is in the audit rows). An unknown id is `POLICY_VERSION_NOT_FOUND`.
 * Permission `policy-version.read` (no resource type, FIX-RISK-002 D3).
 */

export interface GetPolicyVersionInput {
  readonly versionId: string;
}

export interface PolicyVersionDetailDto {
  readonly id: string;
  readonly policyName: string;
  /** `v<n>`. */
  readonly policyVersion: string;
  readonly state: PolicyVersionState;
  readonly version: number;
  readonly scope: PolicyScope;
  readonly values: PolicyConditions;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly createdAt: string;
  readonly approvedAt: string | null;
  readonly stateChangedAt: string;
  readonly activatedAt: string | null;
  readonly retiredAt: string | null;
}

const NAME = 'GetPolicyVersion';

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function createGetPolicyVersion(
  deps: CommandDeps,
): TrustRiskOperation<GetPolicyVersionInput, PolicyVersionDetailDto> {
  const runtime = commandRuntime(deps, NAME);

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetPolicyVersionInput): Promise<PolicyVersionDetailDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const id = inputId(inputRecord(input, NAME).versionId, 'versionId', NAME);
        context.policy_version_id = id;
        const version = await policyVersionReadRepository.load(tx, id);
        if (version === undefined) throw new AppError(POLICY_VERSION_NOT_FOUND);
        context.policy_name = version.policyName;
        return Object.freeze({
          id: version.id,
          policyName: version.policyName,
          policyVersion: version.label,
          state: version.state,
          version: version.version,
          scope: version.scope,
          values: version.conditions,
          effectiveFrom: iso(version.effectiveFrom),
          effectiveTo: iso(version.effectiveTo),
          createdAt: version.createdAt.toISOString(),
          approvedAt: iso(version.approvedAt),
          stateChangedAt: version.stateChangedAt.toISOString(),
          activatedAt: iso(version.activatedAt),
          retiredAt: iso(version.retiredAt),
        });
      });
    },
  });
}
