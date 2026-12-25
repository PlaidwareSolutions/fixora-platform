import { type Money, equals, money } from '@fixora/money';
import type { ProviderFailureCode } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';

import { type PaymentFactOrigin, type PaymentProviderFact, mintPaymentFact } from './facts.js';
import {
  MONEY_OPERATION_SUBJECT,
  type MoneyOperation,
  type MutatingAnswers,
  type MutatingOperation,
  isMoneyOperation,
} from './ports.js';
import { INSERT_AMOUNT_SQL, READ_AMOUNTS_SQL } from './sql.js';

/**
 * The provider-call record's rows and what they say (ADR-0019 PC-2, PC-8), shared by the call
 * protocol (`calls.ts`) and the webhook join (`webhook-facts.ts`). Internal.
 */
export type PaymentCallState =
  'IN_FLIGHT' | 'SUCCEEDED' | 'DECLINED' | 'PENDING' | 'NOT_APPLIED' | 'UNKNOWN';

export interface CallRow {
  readonly operation_id: string;
  readonly operation: string;
  readonly provider: string;
  readonly request_fingerprint: string;
  readonly state: PaymentCallState;
  readonly attempt: number;
  readonly failure_code: ProviderFailureCode | null;
  readonly provider_reference: string | null;
  readonly provider_occurred_at: Date | null;
  readonly settled_by: 'ANSWER' | 'READ' | 'EVENT' | 'EARLY_EVENT' | null;
  readonly settled_event_source: string | null;
  readonly settled_event_id: string | null;
  readonly lease_lapsed: boolean;
  /** When the operation id was first claimed (FIX-COM-006 P2-D3: bounds a read by operation id). */
  readonly claimed_at: Date;
  /** ADR-0023 RH-9, on a succeeded release only: see `PaymentCallResult.holdAlreadyEnded`. */
  readonly hold_already_ended: boolean | null;
  readonly [column: string]: unknown;
}

/** How a call was settled, and until when its caller may answer (G-COM-002-14). */
export type CallStandingRow = Pick<CallRow, 'state' | 'settled_by' | 'attempt'> & {
  readonly answer_until: Date;
  readonly answer_expected: boolean;
  readonly [column: string]: unknown;
};

interface AmountRow {
  readonly role: 'ASKED' | 'ANSWERED';
  readonly currency: string;
  readonly amount_minor: string;
  readonly [column: string]: unknown;
}

export interface CallAmounts {
  readonly asked: Money | null;
  readonly answered: Money | null;
}

/** What a recorded call says (PC-4, PC-8). Built from the record, so a replay returns the same. */
export type PaymentCallResult =
  | {
      readonly status: 'SUCCEEDED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly providerReference: string;
      /** The confirmed fact of a money call; `null` for a call that moves no money. */
      readonly fact: PaymentProviderFact | null;
      /**
       * The validated answer, on the completion only. A replay returns `null`: the record keeps no
       * address or token (PC-8), so a caller needing them starts a new operation.
       */
      readonly answer: MutatingAnswers[MutatingOperation] | null;
      /**
       * ADR-0023 RH-9, on a release only and kept by the record, so a replay returns it. `false`: this
       * call ended the hold (its answer or its own webhook said so). `true`: the hold had ended before
       * it, or a read shows it expired by itself. `null`: a read shows it ended and not how.
       */
      readonly holdAlreadyEnded?: boolean | null;
    }
  | {
      readonly status: 'DECLINED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly fact: PaymentProviderFact;
    }
  | {
      readonly status: 'PENDING';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly providerReference: string;
    }
  | {
      readonly status: 'NOT_APPLIED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly code: 'PROVIDER_UNAVAILABLE' | 'PROVIDER_REJECTED';
      /** True for `PROVIDER_UNAVAILABLE`: the same operation id may be claimed again. */
      readonly retryable: boolean;
    }
  | {
      readonly status: 'UNKNOWN';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      /** Why it is unknown; `null` for a row in flight past its lease (the caller never completed). */
      readonly code: 'PROVIDER_OUTCOME_UNKNOWN' | 'PROVIDER_INVALID_RESPONSE' | null;
      /** The unknown fact of a money call, for the owning domain's reconciliation; `null` otherwise. */
      readonly fact: PaymentProviderFact | null;
    };

export async function amountsOf(tx: Transaction, operationId: string): Promise<CallAmounts> {
  const rows = (await tx.query<AmountRow>(READ_AMOUNTS_SQL, [operationId])).rows;
  const find = (role: AmountRow['role']): Money | null => {
    const row = rows.find((r) => r.role === role);
    return row === undefined ? null : money(BigInt(row.amount_minor), row.currency);
  };
  return { asked: find('ASKED'), answered: find('ANSWERED') };
}

/** True when `a` is an amount of `b`'s currency equal to it. */
export function sameMoney(a: Money | null, b: Money): boolean {
  return a?.currency === b.currency && equals(a, b);
}

/**
 * Writes an amount once. A second write of the same role with another amount is a defect of the
 * protocol and fails loudly (review minor), never silently keeps the first.
 */
export async function recordAmount(
  tx: Transaction,
  operationId: string,
  role: 'ASKED' | 'ANSWERED',
  amount: Money,
): Promise<void> {
  const inserted = await tx.query(INSERT_AMOUNT_SQL, [
    operationId,
    role,
    amount.currency,
    amount.amountMinor.toString(),
  ]);
  if (inserted.rowCount === 1) return;
  const existing =
    role === 'ASKED'
      ? (await amountsOf(tx, operationId)).asked
      : (await amountsOf(tx, operationId)).answered;
  if (!sameMoney(existing, amount)) {
    throw new Error(`recordAmount: the ${role} amount of this call is recorded with another value`);
  }
}

/** Where a row's settled outcome came from, as a fact origin. */
function originOf(row: CallRow): PaymentFactOrigin {
  if (row.settled_by === 'READ') return { kind: 'PROVIDER_READ', operationId: row.operation_id };
  if (
    row.settled_by === 'EVENT' &&
    row.settled_event_source !== null &&
    row.settled_event_id !== null
  ) {
    return {
      kind: 'PROVIDER_EVENT',
      source: row.settled_event_source,
      eventId: row.settled_event_id,
    };
  }
  return { kind: 'PROVIDER_RESPONSE', operationId: row.operation_id };
}

export function factOfRow(
  row: CallRow,
  operation: MoneyOperation,
  outcome: 'CONFIRMED' | 'DECLINED' | 'UNKNOWN',
  amounts: CallAmounts,
): PaymentProviderFact {
  if (amounts.asked === null) throw new Error('factOfRow: a money call has no recorded ask');
  return mintPaymentFact({
    subject: MONEY_OPERATION_SUBJECT[operation],
    outcome,
    providerReference: outcome === 'UNKNOWN' ? null : row.provider_reference,
    amount: outcome === 'UNKNOWN' ? null : amounts.answered,
    ask: { kind: 'RECORDED', operationId: row.operation_id, amount: amounts.asked },
    occurredAt: outcome === 'UNKNOWN' ? null : row.provider_occurred_at,
    origin: originOf(row),
    // PC-8 with PC-5a: a row settled after its answer was lost replays a fact a person confirms
    needsConfirmation: row.settled_by === 'READ' || row.settled_by === 'EVENT',
  });
}

/** The result a row records; `answer` is the validated answer on a completion, `null` on a replay. */
export async function resultOf(
  tx: Transaction,
  row: CallRow,
  answer: MutatingAnswers[MutatingOperation] | null,
): Promise<PaymentCallResult> {
  const operation = row.operation as MutatingOperation;
  const base = { operationId: row.operation_id, operation };
  const moves = isMoneyOperation(operation);
  const amounts = moves ? await amountsOf(tx, row.operation_id) : { asked: null, answered: null };
  const frozen = (value: PaymentCallResult): PaymentCallResult => Object.freeze(value);
  switch (row.state) {
    case 'SUCCEEDED':
      return frozen({
        status: 'SUCCEEDED',
        ...base,
        providerReference: row.provider_reference ?? '',
        fact: moves ? factOfRow(row, operation, 'CONFIRMED', amounts) : null,
        answer,
        ...(operation === 'releaseAuthorization'
          ? { holdAlreadyEnded: row.hold_already_ended }
          : {}),
      });
    case 'DECLINED':
      if (!moves) throw new Error('resultOf: only a money call can be declined');
      return frozen({
        status: 'DECLINED',
        ...base,
        fact: factOfRow(row, operation, 'DECLINED', amounts),
      });
    case 'PENDING':
      return frozen({
        status: 'PENDING',
        ...base,
        providerReference: row.provider_reference ?? '',
      });
    case 'NOT_APPLIED': {
      const code =
        row.failure_code === 'PROVIDER_REJECTED' ? 'PROVIDER_REJECTED' : 'PROVIDER_UNAVAILABLE';
      return frozen({
        status: 'NOT_APPLIED',
        ...base,
        code,
        retryable: code === 'PROVIDER_UNAVAILABLE',
      });
    }
    case 'UNKNOWN':
    case 'IN_FLIGHT': {
      const code =
        row.failure_code === 'PROVIDER_OUTCOME_UNKNOWN' ||
        row.failure_code === 'PROVIDER_INVALID_RESPONSE'
          ? row.failure_code
          : null;
      return frozen({
        status: 'UNKNOWN',
        ...base,
        code,
        fact: moves ? factOfRow(row, operation, 'UNKNOWN', amounts) : null,
      });
    }
  }
}

/**
 * Whether a fact joined to `row` needs a person's confirmation (ADR-0019 PC-5a, option B; third
 * review Maj1, final check). Recomputed from the row each time, never copied from an earlier fact:
 *
 * - the call's answer was lost (`UNKNOWN`): yes;
 * - the call is in flight and the fact names its operation id: no, the provider's news simply beat
 *   its own answer (the ordinary flow); the call record is settled from it (`EARLY_EVENT`);
 * - the call is in flight past its lease and the fact was matched by reference only: yes, as lost;
 * - the call was settled by a read or by a webhook after its answer was lost (`READ`, `EVENT`): yes;
 * - the call was settled by its own answer or by an early webhook (`ANSWER`, `EARLY_EVENT`): no.
 */
export function needsConfirmationFor(row: CallRow | null, joinedByOperationId = false): boolean {
  if (row === null) return false;
  if (row.state === 'UNKNOWN') return true;
  if (row.state === 'IN_FLIGHT') return !joinedByOperationId && row.lease_lapsed;
  return row.settled_by === 'READ' || row.settled_by === 'EVENT';
}

/** True for a row an unknown outcome leaves open to settlement by a bound read or a joined webhook. */
export const isOpen = (row: CallRow): boolean =>
  row.state === 'UNKNOWN' || (row.state === 'IN_FLIGHT' && row.lease_lapsed);
