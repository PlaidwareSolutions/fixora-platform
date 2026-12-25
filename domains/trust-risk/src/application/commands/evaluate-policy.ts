import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import { getContext } from '@fixora/platform-observability';
import { evaluatePolicy } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import {
  MAX_SERVICE_VERSION_LENGTH,
  type PolicyDecisionAggregate,
} from '../../domain/aggregates/policy-decision.js';
import type { PolicyDecisionRepository } from '../../domain/aggregates/policy-decision-repository.js';
import {
  POLICY_DECISION_OPERATION_MISMATCH,
  RISK_ACTOR_NOT_PERMITTED,
} from '../../domain/errors/risk-errors.js';
import {
  POLICY_DECISION_RECORDED,
  POLICY_EVALUATION_FAILED,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { type ActorReference, actorReference } from '../../domain/value-objects/actor-reference.js';
import { sameCanonicalJson } from '../../domain/value-objects/canonical-json.js';
import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { isBoundedText, uuid } from '../../domain/value-objects/identifiers.js';
import { createPolicyDecisionRepository } from '../../infrastructure/repositories/policy-decision-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CheckedEvaluationRequest,
  type EvaluationRequest,
  checkEvaluationRequest,
} from '../queries/evaluation-request.js';
import { type PolicySourceReads, createTrustRiskPolicySource } from '../queries/policy-source.js';
import { TECHNICIAN_COMPLIANCE_POLICY_NAME } from '../../policies/technician-compliance.js';
import {
  COMPLIANCE_REQUIREMENTS_ACTOR_KEY,
  type CommandDeps,
  type CommandLogContext,
  commandRuntime,
  declaredOf,
  repositoryOptions,
} from './command-support.js';

/**
 * `EvaluatePolicy` (FIX-RISK-002 decision D10; ADR-0010 PE-3, PE-22, PE-23, PE-25; ADR-0011 S3, T2,
 * P1): the one persisted path for a policy decision that gates a state change in any domain. It
 * runs on Trust & Risk's own connection, never inside the caller's transaction, and commits its
 * decision before it returns.
 *
 * 1. Before any statement: the request checks of `checkEvaluationRequest` (`POLICY_NOT_DECLARED`,
 *    `TypeError`s for the subject, path and snapshots, `POLICY_CONTEXT_INVALID`), the operation id
 *    (a uuid) and the actor (an internal `user` or registered `system` actor) as `TypeError`s, a
 *    registered `system` actor not listed in `EVALUATE_SYSTEM_ACTOR_KEYS` (none in Wave 1;
 *    ADR-0012) as `RISK_ACTOR_NOT_PERMITTED`, and the unit of work whose request, correlation and causation ids the decision row stores.
 * 2. One transaction: the decision recorded for the operation id, if any, is returned as it is
 *    when it holds the same policy, subject, scope and context (compared through `canonicalJson`,
 *    since `jsonb` reorders keys), and `POLICY_DECISION_OPERATION_MISMATCH` otherwise; nothing is
 *    re-evaluated or written. Else `evaluatePolicy` runs with the transaction-bound `PolicySource`
 *    adapter and the clock read once; the version's id is read by its `v<n>`; the decision is
 *    appended (an `already-recorded` race is compared as above); a `deny` or `review` writes the
 *    audit row `policy-decision.record`; then the transaction commits.
 * 3. Any failure, persistence included, throws and no outcome is returned (PE-22): a version-read
 *    failure is `POLICY_SOURCE_UNAVAILABLE` (the adapter's mapping), a failure at `BEGIN` or in the
 *    repeat lookup its own `DATABASE_*` code; both are retryable and fail closed.
 *
 * The operation id is the caller's, fresh for each run of its handler and reused only to retry the
 * same call after a transport failure, never derived from the HTTP idempotency key (S3). Reason
 * codes go to the calling domain only, which translates them (PE-10). Recorded decisions are
 * counted by outcome and failures by error code; neither carries the policy name.
 */

export interface EvaluatePolicyRequest extends EvaluationRequest {
  /** A fresh uuid per run of the caller's handler (ADR-0011 S3). */
  readonly operationId: string;
  /** The caller's internal `user`, or a `system` actor listed in `EVALUATE_SYSTEM_ACTOR_KEYS`. */
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface PolicyDecisionResult {
  /** The decision row's id, which the caller stores (PE-22). */
  readonly decisionId: string;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export interface EvaluatePolicyDeps extends CommandDeps {
  readonly declared: DeclaredPolicies;
  /** The deployable's `service_version`, stored on every decision row. */
  readonly serviceVersion: string;
  /** Test-only: read doubles or fault wrappers for the `PolicySource` adapter. */
  readonly read?: PolicySourceReads;
  /** Test-only: a fault-injecting wrapper over the decision repository. */
  readonly decisions?: PolicyDecisionRepository;
}

export interface EvaluatePolicy {
  readonly name: 'EvaluatePolicy';
  /** Evaluates on `database` in a transaction of its own and returns after the commit. */
  evaluate(
    database: Pick<Database, 'transaction'>,
    input: EvaluatePolicyRequest,
  ): Promise<PolicyDecisionResult>;
}

const NAME = 'EvaluatePolicy';
const DECISION_ACTION = 'policy-decision.record';

/** The unit of work's identifiers, stored on the decision row. */
interface Trace {
  readonly requestId: string | null;
  readonly correlationId: string;
  readonly causationId: string | null;
}

function resultOf(decision: PolicyDecisionAggregate): PolicyDecisionResult {
  return Object.freeze({
    decisionId: decision.id,
    policyName: decision.policyName,
    policyVersion: decision.policyVersion,
    outcome: decision.outcome,
    reasonCodes: Object.freeze([...decision.reasonCodes]),
  });
}

/** The stored decision, if it answers the same request; `POLICY_DECISION_OPERATION_MISMATCH` otherwise. */
function repeated(
  stored: PolicyDecisionAggregate,
  request: CheckedEvaluationRequest,
): PolicyDecisionResult {
  const same =
    stored.policyName === request.declared.definition.name &&
    stored.subject.type === request.subject.type &&
    stored.subject.id === request.subject.id &&
    sameCanonicalJson(stored.inputs.scope, request.scope) &&
    sameCanonicalJson(stored.inputs.context, request.context);
  if (!same) throw new AppError(POLICY_DECISION_OPERATION_MISMATCH);
  return resultOf(stored);
}

function isComplianceActor(id: string, registry: Parameters<typeof systemActorId>[1]): boolean {
  try {
    return systemActorId(COMPLIANCE_REQUIREMENTS_ACTOR_KEY, registry) === id;
  } catch {
    return false; // a test registry without the production actor
  }
}

/** FIX-FUL-002: the matching job's actor may evaluate Fulfillment's three policies only. */
const FULFILLMENT_MATCHING_JOB_KEY = 'fulfillment.matching-job';
export const FULFILLMENT_MATCHING_JOB_POLICIES: readonly string[] = Object.freeze([
  'fulfillment.matching',
  'fulfillment.scheduling',
  'fulfillment.eligibility-freshness',
]);

function isMatchingJob(id: string, registry: Parameters<typeof systemActorId>[1]): boolean {
  try {
    return systemActorId(FULFILLMENT_MATCHING_JOB_KEY, registry) === id;
  } catch {
    return false; // a test registry without the production actor
  }
}

/** G-COM-004-11: Commerce's payout evaluation may evaluate the payout release policy only. */
const COMMERCE_RECONCILE_PAYMENTS_KEY = 'commerce.reconcile-payments';
export const COMMERCE_RECONCILE_PAYMENTS_POLICIES: readonly string[] = Object.freeze([
  'commerce.payout-release',
]);

function isReconcilePayments(id: string, registry: Parameters<typeof systemActorId>[1]): boolean {
  try {
    return systemActorId(COMMERCE_RECONCILE_PAYMENTS_KEY, registry) === id;
  } catch {
    return false; // a test registry without the production actor
  }
}

export function createEvaluatePolicy(deps: EvaluatePolicyDeps): EvaluatePolicy {
  const runtime = commandRuntime(deps, NAME, POLICY_EVALUATION_FAILED);
  const declared = declaredOf(deps, NAME);
  if (!isBoundedText(deps.serviceVersion, MAX_SERVICE_VERSION_LENGTH)) {
    throw new TypeError(
      `${NAME}: deps.serviceVersion must be non-blank text of at most ${String(MAX_SERVICE_VERSION_LENGTH)} characters`,
    );
  }
  const { serviceVersion } = deps;
  const decisions = deps.decisions ?? createPolicyDecisionRepository(repositoryOptions(runtime));
  const source = createTrustRiskPolicySource({
    logger: runtime.logger,
    telemetry: deps.telemetry,
    declared,
    ...(deps.read === undefined ? {} : { read: deps.read }),
  });
  const recorded = deps.telemetry.counter(POLICY_DECISION_RECORDED);

  function count(outcome: string): void {
    try {
      recorded.add(1, { outcome });
    } catch {
      // telemetry never changes a decision
    }
  }

  interface Decided {
    readonly result: PolicyDecisionResult;
    /** True when this call recorded the decision; false for a repeat of the operation id. */
    readonly fresh: boolean;
  }

  /** Step 2 of the class comment, inside the evaluation's own transaction. */
  async function decide(
    tx: Transaction,
    request: CheckedEvaluationRequest,
    operationId: string,
    actor: ActorReference,
    trace: Trace,
  ): Promise<Decided> {
    const earlier = await decisions.findByOperationId(tx, operationId);
    if (earlier !== undefined) return { result: repeated(earlier, request), fresh: false };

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
    const version = await policyVersionReadRepository.findByLabel(
      tx,
      record.policyName,
      record.policyVersion,
    );
    if (version === undefined) {
      throw new Error(`${NAME}: the evaluated version ${record.policyVersion} is not readable`);
    }
    const appended = await decisions.append(tx, {
      operationId,
      policyDefinitionId: version.policyDefinitionId,
      policyVersionId: version.id,
      subject: record.subject,
      inputs: record.inputs,
      outcome: record.outcome,
      reasonCodes: record.reasonCodes,
      evaluatedAt: record.evaluatedAt,
      serviceVersion,
      requestId: trace.requestId,
      correlationId: trace.correlationId,
      causationId: trace.causationId,
      actor,
    });
    if (appended.outcome === 'already-recorded') {
      return { result: repeated(appended.decision, request), fresh: false };
    }
    const { decision } = appended;
    if (decision.outcome !== 'allow') {
      await runtime.audit(tx, {
        actor: { type: actor.type, id: actor.id },
        action: DECISION_ACTION,
        resource: { type: 'policy_decision', id: decision.id },
        after: {
          outcome: decision.outcome,
          policyName: decision.policyName,
          policyVersion: decision.policyVersion,
          reasonCodes: [...decision.reasonCodes],
        },
      });
    }
    return { result: resultOf(decision), fresh: true };
  }

  return Object.freeze({
    name: NAME,
    evaluate(
      database: Pick<Database, 'transaction'>,
      input: EvaluatePolicyRequest,
    ): Promise<PolicyDecisionResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        if (!isRecord(database) || typeof database.transaction !== 'function') {
          throw new TypeError(`${NAME}: database must be a Database`);
        }
        const request = checkEvaluationRequest(declared, input, NAME);
        context.policy_name = request.declared.definition.name;
        const operationId = uuid(input.operationId, `${NAME}: operationId`);
        const actor = actorReference(input.actor, `${NAME}: actor`, runtime.registry);
        if (actor.type === 'system' && !runtime.evaluateSystemActors.includes(actor.id)) {
          // ADR-0012: only a system actor this operation lists (EVALUATE_SYSTEM_ACTOR_KEYS)
          throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
            details: { operation: 'evaluate', actorType: 'system' },
          });
        }
        if (actor.type === 'system' && isComplianceActor(actor.id, runtime.registry)) {
          // FIX-RISK-013 m-3: the requirement-set read's actor may evaluate its own policy only
          if (request.declared.definition.name !== TECHNICIAN_COMPLIANCE_POLICY_NAME) {
            throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
              details: { operation: 'evaluate', actorType: 'system' },
            });
          }
        }
        if (actor.type === 'system' && isMatchingJob(actor.id, runtime.registry)) {
          // FIX-FUL-002 F6 (the FIX-RISK-013 m-3 precedent): Fulfillment's matching job may evaluate
          // Fulfillment's own policies only, never another domain's
          if (!FULFILLMENT_MATCHING_JOB_POLICIES.includes(request.declared.definition.name)) {
            throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
              details: { operation: 'evaluate', actorType: 'system' },
            });
          }
        }
        if (actor.type === 'system' && isReconcilePayments(actor.id, runtime.registry)) {
          // G-COM-004-11 (the same precedent): the payout evaluation reads the release rule and no
          // other policy, so this actor can never decide a fee, a hold, a capture or a refund
          if (!COMMERCE_RECONCILE_PAYMENTS_POLICIES.includes(request.declared.definition.name)) {
            throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
              details: { operation: 'evaluate', actorType: 'system' },
            });
          }
        }
        const unit = getContext();
        if (unit === undefined) {
          throw new TypeError(
            `${NAME}: no unit-of-work context; a decision needs the correlation of the request or job that caused it`,
          );
        }
        const trace: Trace = {
          requestId: unit.request_id ?? null,
          correlationId: unit.correlation_id,
          causationId: unit.causation_id ?? null,
        };
        const { result, fresh } = await database.transaction((tx) =>
          decide(tx, request, operationId, actor, trace),
        );
        context.outcome = result.outcome;
        if (fresh) count(result.outcome);
        return result;
      });
    },
  });
}
