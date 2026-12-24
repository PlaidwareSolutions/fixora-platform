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
 * accepted and never reported paid or failed. The call's row holds the provider's reference: `PENDING`,
 * or `SUCCEEDED` once its answer or the created report was recorded. What the provider shows is kept
 * in a record of its own (`platform.payment_payout_reads`), never on the call's row, so a later webhook
 * is handled as it would have been without this read.
 *
 * Whether the payout may be asked about (handed to a person or released, the latest attempt, who
 * asks) is the owning domain's to decide before it calls this. Holds, charges and refunds are never
 * read here.
 */

/** What a read established: the payout paid, the payout failed or canceled, or nothing that counts. */
export const SILENT_PAYOUT_FINDINGS = Object.freeze(['PAID', 'FAILED', 'NOTHING'] as const);
export type SilentPayoutFinding = (typeof SILENT_PAYOUT_FINDINGS)[number];

export type SilentPayoutReadOutcome =
  /** No accepted payout call that holds the provider's reference is recorded: nothing was read. */
  | { readonly kind: 'NOT_ACCEPTED' }
  | {
      readonly kind: 'READ';
      readonly finding: SilentPayoutFinding;
      /** The stable code of a read the provider did not answer; `null` when it answered. */
      readonly failureCode: string | null;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

const isAcceptedPayout = (
  row: CallRow | undefined,
): row is CallRow & { readonly provider_reference: string } =>
  row?.operation === 'createPayout' &&
  (row.state === 'PENDING' || row.state === 'SUCCEEDED') &&
  row.provider_reference !== null;

const NOT_ACCEPTED: SilentPayoutReadOutcome = Object.freeze({ kind: 'NOT_ACCEPTED' });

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
 * Reads the provider's record of an accepted payout, bound to the reference its call row holds, and
 * keeps the answer. Sends nothing that moves money. Outside any transaction (PC-4). The answer counts
 * only when it is that payout, paid or failed, with exactly the asked amount; a failed or unclear
 * read, and every other answer, is kept as `NOTHING`, so it replaces an earlier finding.
 */
export async function readSilentPayout(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
): Promise<SilentPayoutReadOutcome> {
  const where = 'readSilentPayout';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (!isAcceptedPayout(row)) return undefined;
    const asked = (await amountsOf(tx, operationId)).asked;
    if (asked === null) throw new Error(`${where}: a payout call has no recorded ask`);
    const started = (await tx.query<{ started_at: string }>(READ_STARTED_SQL)).rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    return { row, asked, startedAt: started.started_at };
  });
  if (begun === undefined) return NOT_ACCEPTED;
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
  if (kept.rowCount !== 1) return NOT_ACCEPTED;
  return Object.freeze({ kind: 'READ', finding, failureCode });
}

export interface SilentPayoutRead {
  /** The read's own id: what a person confirms names it (review M3). */
  readonly id: string;
  readonly finding: SilentPayoutFinding;
  /** When the read was made (Fixora's time). */
  readonly readAt: Date;
  /**
   * What it established about the payout itself (`PAYOUT_PAID`), for a person to confirm (PC-5a
   * option B: a read is never applied without one); `null` when it established nothing.
   */
  readonly fact: PaymentProviderFact | null;
}

interface ReadRow {
  readonly read_id: string;
  readonly finding: SilentPayoutFinding;
  readonly provider_occurred_at: Date | null;
  readonly started_at: Date;
  readonly [column: string]: unknown;
}

/**
 * The latest kept read of an accepted payout call, on the caller's transaction; `undefined` when nobody
 * asked. The fact is rebuilt from Fixora's own rows (as PC-8 replays an answer): the reference and
 * the asked amount are the call's, which a finding only ever equals.
 */
export async function latestSilentPayoutRead(
  tx: Transaction,
  operationId: string,
): Promise<SilentPayoutRead | undefined> {
  const where = 'latestSilentPayoutRead';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const read = (await tx.query<ReadRow>(LATEST_PAYOUT_READ_SQL, [operationId])).rows[0];
  if (read === undefined) return undefined;
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  const asked = (await amountsOf(tx, operationId)).asked;
  if (!isAcceptedPayout(row) || asked === null) {
    throw new Error(`${where}: the call of a kept read is not an accepted payout`);
  }
  return Object.freeze({
    id: read.read_id,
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
