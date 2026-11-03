import type { Transaction } from '@fixora/platform-database';

import type { PolicyVersionState } from '../../domain/aggregates/policy-version.js';
import type { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
} from '../commands/command-support.js';
import { POLICY_VERSION_READ } from '../commands/permissions.js';

/**
 * `ListPolicyVersions` (FIX-RISK-002 decision D11): every version of one policy, whatever its
 * state, by version number, without values (an administrator reads one version's values through
 * `GetEffectivePolicy` or, later, a FIX-RISK-005 version read). A name with no definition row has no
 * version: `{ versions: [] }`. Permission `policy-version.read` (D3).
 */

export interface ListPolicyVersionsInput {
  readonly policyName: string;
}

export interface PolicyVersionSummaryDto {
  readonly id: string;
  readonly policyVersion: string;
  readonly state: PolicyVersionState;
  readonly version: number;
  readonly scope: PolicyScope;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly stateChangedAt: string;
  readonly activatedAt: string | null;
  readonly retiredAt: string | null;
}

export interface ListPolicyVersionsResult {
  readonly policyName: string;
  readonly versions: readonly PolicyVersionSummaryDto[];
}

const NAME = 'ListPolicyVersions';

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function createListPolicyVersions(
  deps: CommandDeps,
): TrustRiskOperation<ListPolicyVersionsInput, ListPolicyVersionsResult> {
  const runtime = commandRuntime(deps, NAME);

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: ListPolicyVersionsInput): Promise<ListPolicyVersionsResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        if (typeof fields.policyName !== 'string') {
          throw new TypeError(`${NAME}: policyName must be a string`);
        }
        const policyName = fields.policyName;
        const definition = await policyDefinitionRepository.findByName(tx, policyName);
        if (definition === undefined) {
          return Object.freeze({ policyName, versions: Object.freeze([]) });
        }
        context.policy_name = definition.name;
        const versions = await policyVersionReadRepository.listByPolicy(tx, definition.id);
        return Object.freeze({
          policyName: definition.name,
          versions: Object.freeze(
            versions.map((version) =>
              Object.freeze({
                id: version.id,
                policyVersion: version.label,
                state: version.state,
                version: version.version,
                scope: version.scope,
                effectiveFrom: iso(version.effectiveFrom),
                effectiveTo: iso(version.effectiveTo),
                stateChangedAt: version.stateChangedAt.toISOString(),
                activatedAt: iso(version.activatedAt),
                retiredAt: iso(version.retiredAt),
              }),
            ),
          ),
        });
      });
    },
  });
}
