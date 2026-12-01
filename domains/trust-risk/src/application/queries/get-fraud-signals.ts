import type { Transaction } from '@fixora/platform-database';

import type { FraudSignalKind } from '../../domain/aggregates/fraud-signal.js';
import type { FraudSignalRepository } from '../../domain/aggregates/fraud-signal-repository.js';
import { fraudSignalRepository } from '../../infrastructure/repositories/fraud-signal-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { FRAUD_SIGNAL_READ } from '../commands/permissions.js';

/**
 * `GetFraudSignals` (FIX-RISK-011 decision D-9; Trust & Risk specification section 8 by the
 * amendment of 2026-12-01; section 18: fraud information is least-privilege and audited): the fraud
 * signals of one work order, newest first, at most `FRAUD_SIGNALS_LIMIT`, with a `truncated` flag.
 * The work order is a plain reference: an id no signal names answers an empty list. Each signal
 * carries its id, closed kind, work order, payment, source event and detection instant; never the
 * recording actor. Permission `risk.fraud-signal.read`, enforced by the caller; the application entry
 * wraps the read in its own transaction with the audit row `risk.fraud-signal.read` and the count.
 */

/** The most signals one read returns: an implementation bound, not a business rule. */
export const FRAUD_SIGNALS_LIMIT = 50;

export interface GetFraudSignalsInput {
  readonly workOrderId: string;
}

export interface FraudSignalDto {
  readonly id: string;
  readonly kind: FraudSignalKind;
  readonly workOrderId: string;
  readonly paymentId: string;
  readonly sourceEventId: string;
  readonly detectedAt: Date;
}

export interface FraudSignalListResult {
  readonly signals: readonly FraudSignalDto[];
  readonly truncated: boolean;
}

export interface GetFraudSignalsDeps extends CommandDeps {
  /** Test-only: a wrapper over the repository. */
  readonly signals?: Pick<FraudSignalRepository, 'listByWorkOrder'>;
}

const NAME = 'GetFraudSignals';

export function createGetFraudSignals(
  deps: GetFraudSignalsDeps,
): TrustRiskOperation<GetFraudSignalsInput, FraudSignalListResult> {
  const runtime = commandRuntime(deps, NAME);
  const signals = deps.signals ?? fraudSignalRepository;

  return Object.freeze({
    name: NAME,
    permission: FRAUD_SIGNAL_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetFraudSignalsInput): Promise<FraudSignalListResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const workOrderId = inputId(inputRecord(input, NAME).workOrderId, 'workOrderId', NAME);
        // one more than the bound, to say whether the answer was cut
        const found = await signals.listByWorkOrder(tx, workOrderId, FRAUD_SIGNALS_LIMIT + 1);
        return Object.freeze({
          signals: Object.freeze(
            found.slice(0, FRAUD_SIGNALS_LIMIT).map((signal) =>
              Object.freeze({
                id: signal.id,
                kind: signal.kind,
                workOrderId: signal.workOrderId,
                paymentId: signal.paymentId,
                sourceEventId: signal.sourceEventId,
                detectedAt: signal.detectedAt,
              }),
            ),
          ),
          truncated: found.length > FRAUD_SIGNALS_LIMIT,
        });
      });
    },
  });
}
