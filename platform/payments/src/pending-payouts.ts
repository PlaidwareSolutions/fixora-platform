import type { Money } from '@fixora/money';
import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';

import { assertDatabase, assertTransaction } from './calls.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import type { StatusAnswer } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { readBoundStatus } from './reads.js';
import { type CallRow, amountsOf, sameMoney } from './record.js';
import {
  INSERT_PAYOUT_READ_SQL,
  LATEST_PAYOUT_READ_SQL,
  READ_CALL_SQL,
  READ_STARTED_SQL,
} from './sql.js';

/**
 * ADR-0019 PC-5, amendment of 2026-12-24 (G-COM-002-10): a person asks about a payout the provider
 * accepted (`PENDING`) and never reported on. What the provider shows is kept in a record of its own
 * (`platform.payment_payout_reads`), never on the call's row: that row stays `PENDING`, so a later
 * webhook is still the ordinary flow and needs no person because of this read.
 *
 * Whether the payout may be asked about (handed to a person or released, the latest attempt, who
 * asks) is the owning domain's to decide before it calls this. Holds, charges and refunds are never
 * read here.
 */

/** What a read established: the payout paid, the payout failed or canceled, or nothing that counts. */
export const PENDING_PAYOUT_FINDINGS = Object.freeze(['PAID', 'FAILED', 'NOTHING'] as const);
export type PendingPayoutFinding = (typeof PENDING_PAYOUT_FINDINGS)[number];

export type PendingPayoutReadOutcome =
  /** No pending payout call that holds the provider's reference is recorded: nothing was read. */
  | { readonly kind: 'NOT_PENDING' }
  | {
      readonly kind: 'READ';
      readonly finding: PendingPayoutFinding;
      /** The stable code of a read the provider did not answer; `null` when it answered. */
      readonly failureCode: string | null;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

const isPendingPayout = (
  row: CallRow | undefined,
): row is CallRow & { readonly provider_reference: string } =>
  row?.operation === 'createPayout' && row.state === 'PENDING' && row.provider_reference !== null;

const NOT_PENDING: PendingPayoutReadOutcome = Object.freeze({ kind: 'NOT_PENDING' });

/** A result that counts: that payout, paid or failed, with exactly the asked amount. */
function shownResult(
  answer: StatusAnswer,
  reference: string,
  asked: Money,
): { readonly finding: 'PAID' | 'FAILED'; readonly occurredAt: Date } | null {
  if (!answer.found || answer.status === 'PENDING') return null;
  if (answer.providerReference !== reference || !sameMoney(answer.amount, asked)) return null;
  return {
    finding: answer.status === 'SUCCEEDED' ? 'PAID' : 'FAILED',
    occurredAt: answer.occurredAt,
  };
}

/**
 * Reads the provider's record of a pending payout, bound to the reference its call row holds, and
 * keeps the answer. Sends nothing that moves money. Outside any transaction (PC-4). The answer counts
 * only when it is that payout, paid or failed, with exactly the asked amount; a failed or unclear
 * read, and every other answer, is kept as `NOTHING`, so it replaces an earlier finding.
 */
export async function readPendingPayout(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
): Promise<PendingPayoutReadOutcome> {
  const where = 'readPendingPayout';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (!isPendingPayout(row)) return undefined;
    const asked = (await amountsOf(tx, operationId)).asked;
    if (asked === null) throw new Error(`${where}: a payout call has no recorded ask`);
    const started = (await tx.query<{ started_at: string }>(READ_STARTED_SQL)).rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    return { row, asked, startedAt: started.started_at };
  });
  if (begun === undefined) return NOT_PENDING;
  const { row, asked, startedAt } = begun;
  if (row.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  let answer: StatusAnswer = Object.freeze({ found: false });
  let failureCode: string | null = null;
  try {
    answer = await readBoundStatus(
      providers,
      'PAYOUT_RELEASE',
      { providerReference: row.provider_reference },
      context,
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    failureCode = error.code;
  }
  const shown = shownResult(answer, row.provider_reference, asked);
  const finding = shown?.finding ?? 'NOTHING';
  const kept = await database.transaction((tx) =>
    tx.query(INSERT_PAYOUT_READ_SQL, [operationId, finding, shown?.occurredAt ?? null, startedAt]),
  );
  if (kept.rowCount !== 1) return NOT_PENDING;
  return Object.freeze({ kind: 'READ', finding, failureCode });
}

export interface PendingPayoutRead {
  readonly finding: PendingPayoutFinding;
  /** When the read was made (Fixora's time). */
  readonly readAt: Date;
  /**
   * What it established about the payout itself (`PAYOUT_PAID`), for a person to confirm (PC-5a
   * option B: a read is never applied without one); `null` when it established nothing.
   */
  readonly fact: PaymentProviderFact | null;
}

interface ReadRow {
  readonly finding: PendingPayoutFinding;
  readonly provider_occurred_at: Date | null;
  readonly started_at: Date;
  readonly [column: string]: unknown;
}

/**
 * The latest kept read of a pending payout call, on the caller's transaction; `undefined` when nobody
 * asked. The fact is rebuilt from Fixora's own rows (as PC-8 replays an answer): the reference and
 * the asked amount are the call's, which a finding only ever equals.
 */
export async function latestPendingPayoutRead(
  tx: Transaction,
  operationId: string,
): Promise<PendingPayoutRead | undefined> {
  const where = 'latestPendingPayoutRead';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const read = (await tx.query<ReadRow>(LATEST_PAYOUT_READ_SQL, [operationId])).rows[0];
  if (read === undefined) return undefined;
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  const asked = (await amountsOf(tx, operationId)).asked;
  if (!isPendingPayout(row) || asked === null) {
    throw new Error(`${where}: the call of a kept read is not a pending payout`);
  }
  return Object.freeze({
    finding: read.finding,
    readAt: read.started_at,
    fact:
      read.finding === 'NOTHING'
        ? null
        : mintPaymentFact({
            subject: 'PAYOUT_PAID',
            outcome: read.finding === 'PAID' ? 'CONFIRMED' : 'DECLINED',
            providerReference: row.provider_reference,
            amount: asked,
            ask: { kind: 'RECORDED', operationId, amount: asked },
            occurredAt: read.provider_occurred_at,
            origin: { kind: 'PROVIDER_READ', operationId },
            needsConfirmation: true,
          }),
  });
}
