import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { policyConditions } from '../../domain/aggregates/policy-version.js';
import { POLICY_SCOPE_INVALID, RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { guardCreate } from '../../domain/state-machines/policy-version-transitions.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
import {
  type CommandLogContext,
  type PolicyCommandDeps,
  type PolicyVersionDto,
  type TrustRiskOperation,
  commandRuntime,
  declaredOf,
  inputRecord,
  policyLifecycle,
  policyVersionDto,
  repositoryOptions,
  versionAudit,
} from './command-support.js';
import { POLICY_VERSION_CREATE } from './permissions.js';

/**
 * `CreatePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-2, PE-12, PE-17,
 * PE-21): a `DRAFT` version of a declared policy, authored by a `user`. In order, before any
 * write: the actor and the declared name (`guardCreate`: `RISK_ACTOR_NOT_PERMITTED`, then
 * `POLICY_NOT_DECLARED`), the scope (`POLICY_SCOPE_INVALID`; a trade only where the policy is declared with `tradeScopes`, PE-2) and the
 * values' form (`TypeError`). Then, in the caller's transaction, the declared definition is
 * registered on its first use (`register`, `ON CONFLICT DO NOTHING`; a stored owner differing from
 * the declared one is `RISK_WRITE_REJECTED`, never re-owned), the FIX-RISK-003 `createDraft` runs
 * and one audit row is written. No version is ever created by a migration, seed or startup write
 * (PE-21).
 */

export interface CreatePolicyVersionInput {
  readonly policyName: string;
  /** The scope's full geography path (PE-2); a Market or Service Region was confirmed by the route. */
  readonly scope: unknown;
  /** The parameter values; a governed placeholder is `{ kind: 'unresolved', decision }`. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly effectiveFrom?: Date | null;
  readonly effectiveTo?: Date | null;
  /** The internal `user` actor of the request. */
  readonly actor: unknown;
}

const NAME = 'CreatePolicyVersion';

export function createCreatePolicyVersion(
  deps: PolicyCommandDeps,
): TrustRiskOperation<CreatePolicyVersionInput, PolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);
  const lifecycle = policyLifecycle(
    deps,
    runtime,
    createPolicyVersionRepository(repositoryOptions(runtime)),
  );
  const definitions = policyDefinitionRepository;

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_CREATE,
    resource: () => undefined,
    handle(tx: Transaction, input: CreatePolicyVersionInput): Promise<PolicyVersionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        if (typeof fields.policyName !== 'string') {
          throw new TypeError(`${NAME}: policyName must be a string`);
        }
        const { definition } = guardCreate(
          {
            declared: declared.definitions,
            policyName: fields.policyName,
            createdBy: fields.actor,
          },
          runtime.actorOptions,
        );
        context.policy_name = definition.name;
        const record = declared.get(definition.name);
        const scope = PolicyScope.create(fields.scope);
        if (scope.trade !== undefined && record?.tradeScopes !== true) {
          throw new AppError(POLICY_SCOPE_INVALID, { details: { reason: 'trade-not-supported' } });
        }
        policyConditions(fields.values);
        const at = runtime.now();

        const owner = record?.definition.owner ?? '';
        const stored =
          (await definitions.findByName(tx, definition.name)) ??
          (await definitions.register(tx, { name: definition.name, owner })).definition;
        if (stored.owner !== owner) {
          throw new AppError(RISK_WRITE_REJECTED, {
            cause: new Error(
              `policy "${definition.name}" is registered to another owner than its declaration`,
            ),
          });
        }

        const { version, record: transition } = await lifecycle.createDraft(tx, {
          declared: declared.definitions,
          policyName: definition.name,
          scope: fields.scope,
          conditions: fields.values as Readonly<Record<string, unknown>>,
          effectiveFrom: (fields.effectiveFrom as Date | null | undefined) ?? null,
          effectiveTo: (fields.effectiveTo as Date | null | undefined) ?? null,
          createdBy: fields.actor,
          at,
        });
        context.policy_version_id = version.id;
        await runtime.audit(tx, versionAudit(POLICY_VERSION_CREATE.key, transition));
        return policyVersionDto(version);
      });
    },
  });
}
