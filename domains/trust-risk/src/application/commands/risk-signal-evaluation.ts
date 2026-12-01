import type { Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';

import {
  type FraudSignal,
  type NewPaymentFact,
  type PaymentFactKind,
  newPaymentFact,
  signalsFor,
} from '../../domain/aggregates/fraud-signal.js';
import type { FraudSignalRepository } from '../../domain/aggregates/fraud-signal-repository.js';
import { fraudSignalRepository } from '../../infrastructure/repositories/fraud-signal-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  FRAUD_SIGNALS_ACTOR_KEY,
  commandRuntime,
} from './command-support.js';

/**
 * `RiskSignalEvaluation` (FIX-RISK-011 decisions D-3 and D-4; Trust & Risk specification section 16
 * by the amendment of 2026-12-01; OD-W6-22 option A). The derivation step, run by each of the three
 * Commerce payment consumers inside its `consumeOnce` transaction, as the registered system actor
 * `trust-risk.fraud-signals`:
 *
 * 1. take the per-work-order transaction advisory lock (D-4), so two deliveries for one work order
 *    (a failure and a capture) serialise and the second sees the first's committed fact;
 * 2. record the fact (unique by source event id); a fact already recorded ends the step with nothing
 *    written (its own run derived its signals in the transaction that recorded it);
 * 3. read every recorded fact of the work order and record each signal `signalsFor` makes due, each
 *    unique by kind and source event, so a signal is never recorded twice;
 * 4. write one audit row `risk.fraud-signal.record` per signal this run recorded (the signal id and
 *    its kind only).
 *
 * It is not a scheduled job (D-3): a sweep over facts would re-derive what each delivery already
 * derived, and the lock makes the in-transaction step complete. It publishes no event and calls no
 * other command, consumer, job or domain: nothing follows a signal (invariant 6; the architecture
 * test holds it).
 */

const NAME = 'RiskSignalEvaluation';

/** The audit action of a recorded signal. */
export const FRAUD_SIGNAL_RECORD_AUDIT_ACTION = 'risk.fraud-signal.record';

/** The fact to evaluate, as a consumer read it from its event. */
export interface PaymentFactInput {
  readonly kind: PaymentFactKind;
  readonly workOrderId: string;
  readonly paymentId: string;
  readonly sourceEventId: string;
  readonly occurredAt: Date;
}

export interface RiskSignalEvaluationResult {
  /** False when the source event was recorded before: nothing was written. */
  readonly recorded: boolean;
  /** The signals this run recorded (not those recorded before). */
  readonly signals: readonly FraudSignal[];
}

export interface RiskSignalEvaluation {
  evaluate(tx: Transaction, input: PaymentFactInput): Promise<RiskSignalEvaluationResult>;
}

export interface RiskSignalEvaluationDeps extends CommandDeps {
  /** Test-only: a wrapper over the repository (the break-by-hand and failure cases). */
  readonly signals?: FraudSignalRepository;
}

export function createRiskSignalEvaluation(deps: RiskSignalEvaluationDeps): RiskSignalEvaluation {
  const runtime = commandRuntime(deps, NAME);
  const repository = deps.signals ?? fraudSignalRepository;
  const actorId = systemActorId(FRAUD_SIGNALS_ACTOR_KEY, runtime.registry);
  const actor = Object.freeze({ type: 'system' as const, id: actorId });

  return Object.freeze({
    evaluate(tx: Transaction, input: PaymentFactInput): Promise<RiskSignalEvaluationResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        // fail closed: a malformed fact is a TypeError before the lock or any write
        const fact: NewPaymentFact = newPaymentFact({ ...input, recordedBy: actor });
        context.fact_kind = fact.kind;
        await repository.lockWorkOrder(tx, fact.workOrderId);
        const { fact: stored, recorded } = await repository.recordFact(tx, fact);
        if (!recorded) {
          context.replayed = true;
          return Object.freeze({ recorded: false, signals: Object.freeze([]) });
        }
        const facts = await repository.factsOfWorkOrder(tx, stored.workOrderId);
        const detectedAt = runtime.now();
        const signals: FraudSignal[] = [];
        for (const candidate of signalsFor(stored, facts)) {
          const result = await repository.recordSignal(tx, {
            kind: candidate.kind,
            source: candidate.source,
            detectedAt,
            createdBy: actor,
          });
          if (!result.recorded) continue;
          signals.push(result.signal);
          await runtime.audit(tx, {
            actor,
            action: FRAUD_SIGNAL_RECORD_AUDIT_ACTION,
            resource: { type: 'fraud_signal', id: result.signal.id },
            after: { kind: result.signal.kind },
          });
        }
        context.replayed = false;
        return Object.freeze({ recorded: true, signals: Object.freeze(signals) });
      });
    },
  });
}
