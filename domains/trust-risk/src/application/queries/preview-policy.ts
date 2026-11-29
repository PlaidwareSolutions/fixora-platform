import type { Transaction } from '@fixora/platform-database';
import { evaluatePolicy } from '@fixora/platform-policy';

import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  declaredOf,
} from '../commands/command-support.js';
import { POLICY_PREVIEW } from '../commands/permissions.js';
import { type EvaluationRequest, checkEvaluationRequest } from './evaluation-request.js';
import { type PolicySourceReads, createTrustRiskPolicySource } from './policy-source.js';

/**
 * `previewPolicy` (FIX-RISK-002 decision D10; ADR-0010 PE-22; the requirement's "Preview
 * evaluation" flow): the evaluation of `EvaluatePolicy` without persistence, for a caller that gates
 * nothing. The same refusals, path check and resolution apply (`checkEvaluationRequest`, the
 * transaction-bound `PolicySource` adapter, the clock read once), and the outcome is returned with
 * no decision row, audit row or operation id. Any later mutation evaluates again through
 * `EvaluatePolicy`. FIX-FUL-007 put it on the facade (its callers are domains whose own routes
 * authorised their action); FIX-RISK-014 (D-8, D-9) puts it behind the staff route
 * `previewPolicy`, which authorises `policy.preview` before it runs (hand-off H-12). The descriptor
 * names that permission and no resource (R17). It logs the policy name and outcome only, never the
 * subject, scope or context.
 */

export interface PreviewPolicyDeps extends CommandDeps {
  readonly declared: DeclaredPolicies;
  /** Test-only: read doubles or fault wrappers for the adapter. */
  readonly read?: PolicySourceReads;
}

export interface PolicyPreview {
  readonly policyName: string;
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export interface PreviewPolicy extends TrustRiskOperation<EvaluationRequest, PolicyPreview> {
  readonly name: 'PreviewPolicy';
}

const NAME = 'PreviewPolicy';

export function createPreviewPolicy(deps: PreviewPolicyDeps): PreviewPolicy {
  const runtime = commandRuntime(deps, NAME);
  const declared = declaredOf(deps, NAME);
  const source = createTrustRiskPolicySource({
    logger: runtime.logger,
    telemetry: deps.telemetry,
    declared,
    ...(deps.read === undefined ? {} : { read: deps.read }),
  });

  return Object.freeze({
    name: NAME,
    permission: POLICY_PREVIEW,
    resource: () => undefined,
    handle(tx: Transaction, input: EvaluationRequest): Promise<PolicyPreview> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const request = checkEvaluationRequest(declared, input, NAME);
        context.policy_name = request.declared.definition.name;
        const at = runtime.now();
        const record = await evaluatePolicy(
          {
            policy: request.declared.definition,
            scope: request.scope,
            subject: request.subject,
            context: request.context,
          },
          { source: source.forTransaction(tx), clock: () => at },
        );
        context.outcome = record.outcome;
        return Object.freeze({
          policyName: record.policyName,
          policyVersion: record.policyVersion,
          outcome: record.outcome,
          reasonCodes: record.reasonCodes,
        });
      });
    },
  });
}
