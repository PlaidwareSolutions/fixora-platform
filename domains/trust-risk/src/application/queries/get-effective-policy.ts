import type { Transaction } from '@fixora/platform-database';

import type { PolicyConditions } from '../../domain/aggregates/policy-version.js';
import {
  resolutionCandidate,
  resolveEffectiveVersion,
} from '../../domain/state-machines/policy-resolution.js';
import type { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { assertSubjectPath } from '../../domain/value-objects/subject-path.js';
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
import type { PolicySourceReads } from './policy-source.js';

/**
 * `GetEffectivePolicy` (FIX-RISK-002 decisions D8 and D11; ADR-0010 PE-3 to PE-6): the version of a
 * policy that applies to a subject path at an instant, for an administrator. The path is checked
 * before any read (an incomplete one is a `TypeError`, PE-3); then the policy's `ACTIVE` versions
 * are read and the pure resolver picks the winner. No applicable version is `{ effective: null }`;
 * a moved ancestor or an ambiguity is `POLICY_UNRESOLVED`, logged at `error` with the `v<n>`
 * labels. The values are returned whole, a governed placeholder as `{ kind: 'unresolved',
 * decision }`. Permission `policy-version.read` (no resource type, D3).
 */

export interface GetEffectivePolicyInput {
  readonly policyName: string;
  /** The subject path (PE-3). */
  readonly scope: unknown;
  /** The instant; now by default. */
  readonly at?: Date;
}

export interface EffectivePolicyDto {
  readonly id: string;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly version: number;
  readonly scope: PolicyScope;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly values: PolicyConditions;
}

export interface EffectivePolicyResult {
  readonly effective: EffectivePolicyDto | null;
}

export interface GetEffectivePolicyDeps extends CommandDeps {
  /** Test-only: read doubles. */
  readonly read?: PolicySourceReads;
}

const NAME = 'GetEffectivePolicy';

export function createGetEffectivePolicy(
  deps: GetEffectivePolicyDeps,
): TrustRiskOperation<GetEffectivePolicyInput, EffectivePolicyResult> {
  const runtime = commandRuntime(deps, NAME);
  const read: PolicySourceReads = deps.read ?? {
    definitions: policyDefinitionRepository,
    versions: policyVersionReadRepository,
  };

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetEffectivePolicyInput): Promise<EffectivePolicyResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        if (typeof fields.policyName !== 'string') {
          throw new TypeError(`${NAME}: policyName must be a string`);
        }
        const policyName = fields.policyName;
        const subject = assertSubjectPath(fields.scope, NAME);
        const at = fields.at === undefined ? runtime.now() : fields.at;
        if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
          throw new TypeError(`${NAME}: at must be a valid Date`);
        }
        const definition = await read.definitions.findByName(tx, policyName);
        if (definition === undefined) return Object.freeze({ effective: null });
        context.policy_name = definition.name;
        const versions = await read.versions.listByPolicyAndState(tx, definition.id, ['ACTIVE']);
        const winner = resolveEffectiveVersion(versions.map(resolutionCandidate), subject, at, {
          policyName: definition.name,
          logger: runtime.logger,
        });
        const version =
          winner === undefined ? undefined : versions.find((item) => item.id === winner.versionId);
        if (version === undefined) return Object.freeze({ effective: null });
        return Object.freeze({
          effective: Object.freeze({
            id: version.id,
            policyName: version.policyName,
            policyVersion: version.label,
            version: version.version,
            scope: version.scope,
            effectiveFrom: version.effectiveFrom?.toISOString() ?? null,
            effectiveTo: version.effectiveTo?.toISOString() ?? null,
            values: version.conditions,
          }),
        });
      });
    },
  });
}
