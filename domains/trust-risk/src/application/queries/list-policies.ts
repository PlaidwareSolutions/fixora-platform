import type { Transaction } from '@fixora/platform-database';
import type { ParameterKind, PolicyDefinition } from '@fixora/platform-policy';

import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  declaredOf,
} from '../commands/command-support.js';
import { POLICY_VERSION_READ } from '../commands/permissions.js';

/**
 * `ListPolicies` (FIX-RISK-002 decision D11): every policy declared in code or registered in
 * `risk.policy_definitions`, by name in byte order (the `COLLATE "C"` order of
 * `PolicyDefinitionRepository.list`), each with its owner, whether it is declared and registered,
 * and the `v<n>` of its `ACTIVE` versions. No value. Permission `policy-version.read` (D3).
 * FIX-MGMT-004 D-2: a declared policy also carries its parameters' names and kinds from its code
 * definition (structure, never a value), so an authoring screen can build a form from them (OD-W8-21
 * A); a registered policy this deployable does not declare has none (`null`) and cannot be authored.
 */

export interface PolicySummaryDto {
  readonly name: string;
  readonly owner: string;
  /** Declared in code and handed to this deployable (D7). */
  readonly declared: boolean;
  /** A definition row exists (created by the first `CreatePolicyVersion`). */
  readonly registered: boolean;
  /** The `v<n>` of its `ACTIVE` versions, by number. */
  readonly activeVersions: readonly string[];
  /** Each declared parameter's kind, by name; `null` when the policy is not declared here. */
  readonly parameters: Readonly<Record<string, ParameterKind>> | null;
  /** A version of it may be for one trade only (C-10; ADR-0010 PE-2 as amended). */
  readonly tradeScopes: boolean;
}

export interface ListPoliciesResult {
  readonly policies: readonly PolicySummaryDto[];
}

export interface ListPoliciesDeps extends CommandDeps {
  readonly declared: DeclaredPolicies;
}

const NAME = 'ListPolicies';

function parametersOf(
  definition: PolicyDefinition | undefined,
): Readonly<Record<string, ParameterKind>> | null {
  if (definition === undefined) return null;
  const entries = Object.entries(definition.parameters);
  entries.sort(([left], [right]) => byteOrder(left, right));
  return Object.freeze(Object.fromEntries(entries));
}

function byteOrder(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

export function createListPolicies(
  deps: ListPoliciesDeps,
): TrustRiskOperation<Record<string, never>, ListPoliciesResult> {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_READ,
    resource: () => undefined,
    handle(tx: Transaction): Promise<ListPoliciesResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const registered = await policyDefinitionRepository.list(tx);
        const summaries = new Map<string, PolicySummaryDto>();
        for (const definition of registered) {
          const active = await policyVersionReadRepository.listByPolicyAndState(tx, definition.id, [
            'ACTIVE',
          ]);
          summaries.set(
            definition.name,
            Object.freeze({
              name: definition.name,
              owner: definition.owner,
              declared: declared.has(definition.name),
              registered: true,
              activeVersions: Object.freeze(active.map((version) => version.label)),
              parameters: parametersOf(declared.get(definition.name)?.definition),
              tradeScopes: declared.get(definition.name)?.tradeScopes === true,
            }),
          );
        }
        for (const definition of declared.definitions) {
          if (summaries.has(definition.name)) continue;
          summaries.set(
            definition.name,
            Object.freeze({
              name: definition.name,
              owner: definition.owner,
              declared: true,
              registered: false,
              activeVersions: Object.freeze([]),
              parameters: parametersOf(definition),
              tradeScopes: declared.get(definition.name)?.tradeScopes === true,
            }),
          );
        }
        const policies = [...summaries.values()].sort((left, right) =>
          byteOrder(left.name, right.name),
        );
        return Object.freeze({ policies: Object.freeze(policies) });
      });
    },
  });
}
