import type { Money } from '@fixora/money';
import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';

import { isProviderReference } from './answers.js';
import { assertDatabase, assertTransaction } from './calls.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import type { StatusAnswer, StatusReadScope } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { readBoundStatus } from './reads.js';
import { type CallRow, amountsOf, sameMoney } from './record.js';
import {
  CLOSED_CALL_LAST_SHOWN_SQL,
  INSERT_CLOSED_CALL_READ_SQL,
  LATEST_CLOSED_CALL_READ_SQL,
  READ_CALL_SQL,
  READ_STARTED_SQL,
} from './sql.js';

/**
 * ADR-0019 PC-5, second amendment of 2026-12-24 (G-COM-005-13): a person asks what the provider's own
 * record shows about a refund whose request Fixora already closed without a result, for example one
 * that was declined and later reported as paid. What the provider shows is kept in a record of its own
 * (`platform.payment_closed_call_reads`), never on the call's row, which keeps the first answer.
 *
 * Whether the request may be asked about, and who asks, is the owning domain's to decide before it
 * calls this. A hold, a raise and a charge are never read here.
 */

/** What a read established: the refund paid, the refund not paid, or nothing that counts. */
export const CLOSED_CALL_FINDINGS = Object.freeze(['SUCCEEDED', 'DECLINED', 'NOTHING'] as const);
export type ClosedCallFinding = (typeof CLOSED_CALL_FINDINGS)[number];

export type ClosedCallReadOutcome =
  /** No refund call is recorded under this id: nothing was read. */
  { readonly kind: 'NOT_RECORDED' } | KeptClosedCallRead;

export interface KeptClosedCallRead {
  readonly kind: 'READ';
  /** The kept read's own id. */
  readonly readId: string;
  readonly finding: ClosedCallFinding;
  /** The stable code of a read the provider did not answer; `null` when it answered. */
  readonly failureCode: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

const NOT_RECORDED: ClosedCallReadOutcome = Object.freeze({ kind: 'NOT_RECORDED' });

interface Shown {
  readonly finding: 'SUCCEEDED' | 'DECLINED';
  readonly reference: string;
  readonly occurredAt: Date;
}

/**
 * An answer that counts: that refund, paid or not paid, under the reference the call's row holds (when
 * it holds one). Paid counts only with exactly the asked amount and currency; "not paid" may carry no
 * amount, and never another one.
 */
function shownResult(answer: StatusAnswer, recorded: string | null, asked: Money): Shown | null {
  if (!answer.found || answer.subject !== 'REFUND' || answer.status === 'PENDING') return null;
  if (!isProviderReference(answer.providerReference)) return null;
  if (recorded !== null && answer.providerReference !== recorded) return null;
  const exact = sameMoney(answer.amount, asked);
  if (!exact && (answer.status === 'SUCCEEDED' || answer.amount !== null)) return null;
  return {
    finding: answer.status,
    reference: answer.providerReference,
    occurredAt: answer.occurredAt,
  };
}

/**
 * Reads the provider's record of a refund Fixora asked for and keeps the answer. Bound to the reference
 * the call's row holds, which names the account; else to the operation id on the account and payment of
 * `scope`, both recorded by the owning domain, from the time the call was made. Sends nothing that
 * moves money. Outside any transaction (PC-4). A failed or unclear read, and every answer that does not
 * count, is kept as `NOTHING`, so it replaces an earlier finding.
 *
 * `whenKept` is the owning domain's step in the transaction that keeps the read, for example the alert
 * that tells a person about it: both are saved, or neither.
 */
export async function readClosedCall(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
  scope: StatusReadScope = {},
  whenKept: (tx: Transaction, read: KeptClosedCallRead) => Promise<void> = () => Promise.resolve(),
): Promise<ClosedCallReadOutcome> {
  const where = 'readClosedCall';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (row?.operation !== 'refund') return undefined;
    const asked = (await amountsOf(tx, operationId)).asked;
    if (asked === null) throw new Error(`${where}: a refund call has no recorded ask`);
    const started = (await tx.query<{ started_at: string }>(READ_STARTED_SQL)).rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    return { row, asked, startedAt: started.started_at };
  });
  if (begun === undefined) return NOT_RECORDED;
  const { row, asked, startedAt } = begun;
  if (row.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  let answer: StatusAnswer = Object.freeze({ found: false });
  let failureCode: string | null = null;
  try {
    answer = await readBoundStatus(
      providers,
      'REFUND',
      row.provider_reference === null
        ? { operationId, ...scope, notBefore: row.claimed_at }
        : { providerReference: row.provider_reference },
      context,
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    failureCode = error.code;
  }
  const shown = shownResult(answer, row.provider_reference, asked);
  const finding = shown?.finding ?? 'NOTHING';
  return database.transaction(async (tx) => {
    const kept = await tx.query<{ read_id: string }>(INSERT_CLOSED_CALL_READ_SQL, [
      operationId,
      finding,
      shown?.reference ?? null,
      shown?.occurredAt ?? null,
      startedAt,
    ]);
    const readId = kept.rows[0]?.read_id;
    if (readId === undefined) throw new Error(`${where}: the read was not kept`);
    const read = Object.freeze({ kind: 'READ' as const, readId, finding, failureCode });
    await whenKept(tx, read);
    return read;
  });
}

export interface ClosedCallRead {
  /** The read's own id: what a person confirms names it. */
  readonly id: string;
  readonly finding: ClosedCallFinding;
  /** When the read was made (Fixora's time). */
  readonly readAt: Date;
  /**
   * What it established, for a person to confirm (PC-5a option B: a read is never applied without
   * one); `null` when it established nothing.
   */
  readonly fact: PaymentProviderFact | null;
}

interface ReadRow {
  readonly read_id: string;
  readonly finding: ClosedCallFinding;
  readonly provider_reference: string | null;
  readonly provider_occurred_at: Date | null;
  readonly started_at: Date;
  readonly [column: string]: unknown;
}

/**
 * The latest kept read of a refund call, on the caller's transaction; `undefined` when nobody asked.
 * The fact is rebuilt from Fixora's own rows (as PC-8 replays an answer): the amount is the asked one,
 * which a finding only ever equals.
 */
export async function latestClosedCallRead(
  tx: Transaction,
  operationId: string,
): Promise<ClosedCallRead | undefined> {
  const where = 'latestClosedCallRead';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const read = (await tx.query<ReadRow>(LATEST_CLOSED_CALL_READ_SQL, [operationId])).rows[0];
  if (read === undefined) return undefined;
  const asked = (await amountsOf(tx, operationId)).asked;
  if (asked === null) throw new Error(`${where}: the call of a kept read has no recorded ask`);
  return Object.freeze({
    id: read.read_id,
    finding: read.finding,
    readAt: read.started_at,
    fact:
      read.finding === 'NOTHING'
        ? null
        : mintPaymentFact({
            subject: 'REFUND',
            outcome: read.finding === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED',
            providerReference: read.provider_reference,
            amount: asked,
            ask: { kind: 'RECORDED', operationId, amount: asked },
            occurredAt: read.provider_occurred_at,
            origin: { kind: 'PROVIDER_READ', operationId },
            needsConfirmation: true,
          }),
  });
}

/**
 * What the provider's record last showed about this call, over all its kept reads: a read that failed or
 * found nothing says nothing against an earlier one. `null` when none ever showed anything. A plain
 * `SELECT`, so the claim of another call may ask it too. It is no fact: only `latestClosedCallRead`
 * answers something a person can confirm.
 */
export async function closedCallLastShown(
  tx: Transaction,
  operationId: string,
): Promise<'SUCCEEDED' | 'DECLINED' | null> {
  const where = 'closedCallLastShown';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly finding: 'SUCCEEDED' | 'DECLINED' }>(
    CLOSED_CALL_LAST_SHOWN_SQL,
    [operationId],
  );
  return rows[0]?.finding ?? null;
}
