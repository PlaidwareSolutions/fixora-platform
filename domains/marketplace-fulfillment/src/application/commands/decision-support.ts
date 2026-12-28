import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { ServiceRequest } from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_ELIGIBILITY_STALE,
  FULFILLMENT_POLICY_UNAVAILABLE,
} from '../../domain/errors/fulfillment-application-errors.js';
import { FULFILLMENT_ELIGIBILITY_UNDETERMINED } from '../../domain/errors/fulfillment-rule-errors.js';
import type { EligibilityFinding } from '../../domain/state-machines/eligibility.js';
import { type TimeWindow, windowStats } from '../../domain/state-machines/windows.js';
import { ELIGIBILITY_FRESHNESS_POLICY_NAME } from '../../policies/eligibility-freshness.js';
import { SCHEDULING_POLICY_NAME } from '../../policies/scheduling.js';
import type { PolicyDecision } from '../ports/policy.js';
import {
  type Actor,
  type FulfillmentRuntime,
  evaluatePolicy,
  recordPolicyDecision,
  recordUnpolicied,
  valuesOfDecision,
} from './runtime.js';
import { arrivalMinutesOf } from './scheduling-context.js';

/**
 * Decision rows the command will write, held until every policy evaluation has finished (ADR-0011
 * S3: an evaluation commits in its own transaction BEFORE the caller writes a domain row). The
 * operation-id claim is the idempotency claim S3 exempts; everything else waits here and is flushed
 * just before the command's first real write (an escalation, an admission, an offer).
 */
export class DecisionLedger {
  private readonly writes: (() => Promise<void>)[] = [];
  constructor(
    private readonly runtime: FulfillmentRuntime,
    private readonly tx: Transaction,
    private readonly requestId: string,
  ) {}
  policy(decision: PolicyDecision, at: Date): void {
    this.writes.push(() =>
      recordPolicyDecision(this.runtime, this.tx, this.requestId, decision, at),
    );
  }
  unpolicied(decisionCode: string, reasonCodes: readonly string[], at: Date): void {
    this.writes.push(() =>
      recordUnpolicied(this.runtime, this.tx, this.requestId, decisionCode, reasonCodes, at),
    );
  }
  technician(
    technicianId: string,
    decisionCode: string,
    reasonCodes: readonly string[],
    at: Date,
  ): void {
    this.writes.push(async () => {
      await this.runtime.decisions.appendDecision(this.tx, {
        serviceRequestId: this.requestId,
        technicianId,
        decisionCode,
        reasonCodes,
        evaluatedAt: at,
      });
    });
  }
  async flush(): Promise<void> {
    for (const write of this.writes.splice(0)) await write();
  }
}

/** The decided values of the scheduling policy, or why they cannot be used. */
export type SchedulingAnswer =
  | { readonly arrivalMinutes: number; readonly bookable: unknown }
  /** `unavailable`: only "could not be read now"; anything else is a definite answer. */
  | { readonly reason: string; readonly unavailable: boolean };

/**
 * The scheduling policy's answer on the times of a booking (the arrival length above all), judged at the
 * time of the booking as in every command that reads it.
 */
export async function bookedScheduling(
  runtime: FulfillmentRuntime,
  ledger: DecisionLedger,
  request: ServiceRequest,
  windows: readonly TimeWindow[],
  actor: Actor,
): Promise<SchedulingAnswer> {
  const no = (reason: string, unavailable = false): SchedulingAnswer => ({ reason, unavailable });
  const answer = await evaluatePolicy(runtime, {
    policyName: SCHEDULING_POLICY_NAME,
    request,
    scope: request.geographyScope,
    context: { urgency: 'STANDARD', ...windowStats(request.requestedAt, windows) },
    actor,
  });
  if (answer.kind === 'NO_ACTIVE_POLICY') return no('NO_ACTIVE_POLICY');
  if (answer.kind === 'UNAVAILABLE') return no('POLICY_UNAVAILABLE', true);
  if (answer.kind !== 'DECIDED') return no('POLICY_UNAVAILABLE');
  ledger.policy(answer.decision, runtime.clock());
  if (answer.decision.outcome !== 'allow') {
    return no(answer.decision.reasonCodes[0] ?? 'VALUES_INVALID');
  }
  let values;
  try {
    values = await valuesOfDecision(runtime, answer.decision);
  } catch {
    return no('POLICY_UNAVAILABLE', true);
  }
  const arrivalMinutes = arrivalMinutesOf(values);
  if (arrivalMinutes === undefined) return no('POLICY_UNAVAILABLE');
  return { arrivalMinutes, bookable: values.bookableTradeCodes };
}

/**
 * Evaluates the freshness policy for the oldest of the findings. `null` means fresh enough; any
 * other answer is a closed reason that routes the request to a person.
 */
export async function freshnessRefusal(
  runtime: FulfillmentRuntime,
  ledger: DecisionLedger,
  request: ServiceRequest,
  scope: unknown,
  actor: Actor,
  findings: readonly EligibilityFinding[],
  now: Date,
): Promise<string | null> {
  const oldest = Math.min(...findings.map((f) => f.evaluatedAt.getTime()));
  // a finding from the future is refused by the rule layer (UNDETERMINED); age is never negative.
  // Rounded UP: a finding a fraction of a second past the limit is stale (toward refusal)
  const age = Math.max(0, Math.ceil((now.getTime() - oldest) / 1000));
  const answer = await evaluatePolicy(runtime, {
    policyName: ELIGIBILITY_FRESHNESS_POLICY_NAME,
    request,
    scope,
    context: { findingAgeSeconds: age },
    actor,
  });
  if (answer.kind === 'NO_ACTIVE_POLICY') return 'NO_ACTIVE_POLICY';
  if (answer.kind !== 'DECIDED') return 'POLICY_UNAVAILABLE';
  ledger.policy(answer.decision, now);
  return answer.decision.outcome === 'allow' ? null : 'ELIGIBILITY_STALE';
}

/**
 * The error a refused freshness check is for a command that cannot route to a person (accept, assign):
 * nothing is written, ever (OD-W4-14: a stale or undecidable answer never proceeds). A source that is
 * down is the retryable code; no active policy and a stale answer are the Operations-review refusals.
 */
export function freshnessError(reason: string): AppError {
  if (reason === 'POLICY_UNAVAILABLE') return new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  if (reason === 'ELIGIBILITY_STALE') {
    return new AppError(FULFILLMENT_ELIGIBILITY_STALE, { details: { ops_review: true } });
  }
  return new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
}
