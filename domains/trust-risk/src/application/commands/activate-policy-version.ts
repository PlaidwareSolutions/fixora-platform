import type { AppEnvironment } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';

import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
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
  refuseWrongValues,
  repositoryOptions,
  versionAudit,
} from './command-support.js';
import { POLICY_VERSION_ACTIVATE } from './permissions.js';
import { policyVersionActivatedEvent } from './policy-version-events.js';

/**
 * `ActivatePolicyVersion` (FIX-RISK-002 decisions D2, D4 and D5; ADR-0010 PE-7 and PE-16): an
 * `APPROVED` version becomes `ACTIVE` for its window, with a reason; the FIX-RISK-003 `activate`
 * serialises the policy's lifecycle, refuses a back-dated or empty window and a PE-7 conflict,
 * and closes the predecessor at the same exact scope. The audit row's `after` summary carries the
 * window and the closed predecessor's `v<n>`. Since FIX-RISK-004 (D4) it then appends
 * `POLICY_VERSION_ACTIVATED` to the outbox in the same transaction, so the state change, the audit
 * row and the event commit together or not at all (ADR-0010 PE-20); a failed append throws and the
 * caller's transaction rolls everything back.
 */

export interface ActivatePolicyVersionInput {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  /** Defaults to the stored start, else now. */
  readonly effectiveFrom?: Date;
  /** `undefined` keeps the stored end; `null` makes the window open-ended. */
  readonly effectiveTo?: Date | null;
  /**
   * The deployment environment from configuration (`APP_ENV`), passed by the route, never by a
   * client: a version with TEST_ values activates in Development and Staging only (founder round 25).
   */
  readonly environment: AppEnvironment;
  readonly actor: unknown;
}

const NAME = 'ActivatePolicyVersion';

export function createActivatePolicyVersion(
  deps: EventCommandDeps,
): TrustRiskOperation<ActivatePolicyVersionInput, PolicyVersionDto> {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);
  const outbox = outboxOf(deps, NAME);
  const lifecycle = policyLifecycle(
    deps,
    runtime,
    createPolicyVersionRepository(repositoryOptions(runtime)),
  );

  return Object.freeze({
    name: NAME,
    permission: POLICY_VERSION_ACTIVATE,
    resource: (input: ActivatePolicyVersionInput) => ({
      type: 'policy_version' as const,
      id: inputId(input.versionId, 'versionId', NAME),
    }),
    handle(tx: Transaction, input: ActivatePolicyVersionInput): Promise<PolicyVersionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const id = inputId(fields.versionId, 'versionId', NAME);
        const expected = { id, version: inputVersion(fields.expectedVersion, NAME) };
        context.policy_version_id = id;
        const { version, record } = await lifecycle.activate(tx, {
          expected,
          actor: fields.actor,
          at: runtime.now(),
          reason: fields.reason,
          effectiveFrom: fields.effectiveFrom as Date | undefined,
          effectiveTo: fields.effectiveTo as Date | null | undefined,
          environment: fields.environment as AppEnvironment,
        });
        context.policy_name = record.policyName;
        refuseWrongValues(declared, version);
        const closed = record.closedPredecessor;
        await runtime.audit(
          tx,
          versionAudit(POLICY_VERSION_ACTIVATE.key, record, {
            effectiveFrom: version.effectiveFrom?.toISOString() ?? null,
            effectiveTo: version.effectiveTo?.toISOString() ?? null,
            ...(closed === undefined
              ? {}
              : {
                  closedPredecessor: {
                    policyVersion: closed.policyVersion,
                    effectiveTo: closed.effectiveTo.toISOString(),
                  },
                }),
          }),
        );
        await outbox.append(tx, policyVersionActivatedEvent(version, record));
        return policyVersionDto(version);
      });
    },
  });
}
