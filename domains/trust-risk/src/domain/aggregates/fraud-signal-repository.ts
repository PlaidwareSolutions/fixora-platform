import type { Transaction } from '@fixora/platform-database';

import type { FraudSignal, FraudSignalKind, NewPaymentFact, PaymentFact } from './fraud-signal.js';

/** What `recordFact` answers: the stored fact and whether this call recorded it. */
export interface RecordedPaymentFact {
  readonly fact: PaymentFact;
  /** False when the same source event was recorded before (a redelivery under a new consumer run). */
  readonly recorded: boolean;
}

/** What `recordSignal` answers: the stored signal and whether this call recorded it. */
export interface RecordedFraudSignal {
  readonly signal: FraudSignal;
  readonly recorded: boolean;
}

/** A signal to store: the kind, the fact it is derived from, the detection instant and the actor. */
export interface NewFraudSignal {
  readonly kind: FraudSignalKind;
  readonly source: PaymentFact;
  readonly detectedAt: Date;
  readonly createdBy: { readonly type: 'system'; readonly id: string };
}

/**
 * The FraudSignal repository (FIX-RISK-011 decisions D-1, D-3, D-4) over `risk.payment_facts` and
 * `risk.fraud_signals`. Every write is an `INSERT ... ON CONFLICT DO NOTHING` on the table's unique
 * key; no method changes or deletes a row (the tables refuse both).
 */
export interface FraudSignalRepository {
  /**
   * Takes the per-work-order transaction advisory lock of RiskSignalEvaluation (D-4): concurrent
   * deliveries for one work order serialise, so a failure and a capture cannot both miss each other.
   */
  lockWorkOrder(tx: Transaction, workOrderId: string): Promise<void>;
  /**
   * Inserts the fact, or answers the stored one when its source event was recorded before. A source
   * event id already recorded with another kind, work order or payment is `RISK_WRITE_REJECTED`.
   */
  recordFact(tx: Transaction, input: NewPaymentFact): Promise<RecordedPaymentFact>;
  /** Every recorded fact of one work order (the evaluation's input). */
  factsOfWorkOrder(tx: Transaction, workOrderId: string): Promise<readonly PaymentFact[]>;
  /** Inserts the signal, or answers the stored one for the same kind and source event. */
  recordSignal(tx: Transaction, input: NewFraudSignal): Promise<RecordedFraudSignal>;
  /** The signals of one work order, newest first, at most `limit`. */
  listByWorkOrder(
    tx: Transaction,
    workOrderId: string,
    limit: number,
  ): Promise<readonly FraudSignal[]>;
}
