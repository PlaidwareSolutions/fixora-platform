import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { JsonObject, JsonValue } from '@fixora/shared-types';

import type { PolicyDecisionRepository } from '../../domain/aggregates/policy-decision-repository.js';
import { POLICY_DECISION_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { policyDecisionRepository } from '../../infrastructure/repositories/policy-decision-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { POLICY_DECISION_READ } from '../commands/permissions.js';

/**
 * `GetPolicyDecision` (FIX-RISK-002 decision D11; ADR-0010 PE-18 and PE-22): one recorded decision,
 * everything needed to reproduce it, for an administrator holding `policy-decision.read` on that
 * decision. An unknown id is `POLICY_DECISION_NOT_FOUND`. Whether the read itself is audited is
 * FIX-RISK-005's.
 */

export interface GetPolicyDecisionInput {
  readonly decisionId: string;
}

export interface PolicyDecisionDto {
  readonly id: string;
  readonly operationId: string;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly inputs: { readonly scope: JsonObject; readonly context: JsonValue };
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: string;
  readonly serviceVersion: string;
  readonly requestId: string | null;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
  readonly recordedAt: string;
}

export interface GetPolicyDecisionDeps extends CommandDeps {
  /** Test-only: a wrapper over the decision repository. */
  readonly decisions?: PolicyDecisionRepository;
}

const NAME = 'GetPolicyDecision';

export function createGetPolicyDecision(
  deps: GetPolicyDecisionDeps,
): TrustRiskOperation<GetPolicyDecisionInput, PolicyDecisionDto> {
  const runtime = commandRuntime(deps, NAME);
  const decisions = deps.decisions ?? policyDecisionRepository;

  return Object.freeze({
    name: NAME,
    permission: POLICY_DECISION_READ,
    resource: (input: GetPolicyDecisionInput) => ({
      type: 'policy_decision' as const,
      id: inputId(input.decisionId, 'decisionId', NAME),
    }),
    handle(tx: Transaction, input: GetPolicyDecisionInput): Promise<PolicyDecisionDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const id = inputId(inputRecord(input, NAME).decisionId, 'decisionId', NAME);
        const decision = await decisions.load(tx, id);
        if (decision === undefined) throw new AppError(POLICY_DECISION_NOT_FOUND);
        context.policy_name = decision.policyName;
        return Object.freeze({
          id: decision.id,
          operationId: decision.operationId,
          policyName: decision.policyName,
          policyVersion: decision.policyVersion,
          subject: decision.subject,
          inputs: decision.inputs,
          outcome: decision.outcome,
          reasonCodes: decision.reasonCodes,
          evaluatedAt: decision.evaluatedAt.toISOString(),
          serviceVersion: decision.serviceVersion,
          requestId: decision.requestId,
          correlationId: decision.correlationId,
          causationId: decision.causationId,
          actor: decision.actor,
          recordedAt: decision.recordedAt.toISOString(),
        });
      });
    },
  });
}
