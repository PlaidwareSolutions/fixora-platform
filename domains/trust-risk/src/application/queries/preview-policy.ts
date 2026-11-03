import type { Transaction } from '@fixora/platform-database';
import { evaluatePolicy } from '@fixora/platform-policy';

import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import {
  type CommandDeps,
  type CommandLogContext,
  commandRuntime,
  declaredOf,
} from '../commands/command-support.js';
import { type EvaluationRequest, checkEvaluationRequest } from './evaluation-request.js';
import { type PolicySourceReads, createTrustRiskPolicySource } from './policy-source.js';

/**
 * `previewPolicy` (FIX-RISK-002 decision D10; ADR-0010 PE-22; the requirement's "Preview
 * evaluation" flow): the evaluation of `EvaluatePolicy` without persistence, for a caller that gates
 * nothing. The same refusals, path check and resolution apply (`checkEvaluationRequest`, the
 * transaction-bound `PolicySource` adapter, the clock read once), and the outcome is returned with
 * no decision row, audit row or operation id. Any later mutation evaluates again through
 * `EvaluatePolicy`. It has no caller in Wave 1, so it is neither on the facade nor behind a route
 * and declares no permission; the requirement that first exposes it adds its specification row
 * and, for a route, its permission (hand-off H-12).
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

export interface PreviewPolicy {
  readonly name: 'PreviewPolicy';
  handle(tx: Transaction, input: EvaluationRequest): Promise<PolicyPreview>;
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
