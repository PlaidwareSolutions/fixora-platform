import type { Money } from '@fixora/money';
import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import {
  AFTER_OUTSIDE,
  type Database,
  type Transaction,
  isInsideTransaction,
} from '@fixora/platform-database';

import { isProviderReference } from './answers.js';
import { assertDatabase, assertTransaction, readPaymentCallStanding } from './calls.js';
import type { EventOrder } from './event-order.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import type { PayoutListAnswer, StatusAnswer } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { readAccountPayouts, readBoundStatus } from './reads.js';
import { type CallRow, amountsOf, sameMoney } from './record.js';
import {
  INSERT_PAYOUT_READ_SQL,
  INSERT_STUCK_PAYOUT_READ_SQL,
  LATEST_PAYOUT_FAILURE_READ_SQL,
  LATEST_PAYOUT_READ_SQL,
  STANDING_PAYOUT_FINDINGS_SQL,
  NEWEST_PAYOUT_READ_SQL,
  READ_CALL_SQL,
  READ_STARTED_SQL,
  WITHIN_SECONDS_SQL,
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
      /** A stuck payout's read: the provider showed one of its payouts pending or paid. */
      readonly shownNotFailed: boolean;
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
    const started = (await tx.query<{ started_at: string; started_no: number }>(READ_STARTED_SQL))
      .rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    return { row, asked, startedAt: started.started_at, startedNo: started.started_no };
  });
  if (begun === undefined) return NOT_ACCEPTED;
  const { row, asked, startedAt, startedNo } = begun;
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
  const kept = await database.transaction(
    (tx) =>
      tx.query(INSERT_PAYOUT_READ_SQL, [
        operationId,
        finding,
        shown?.occurredAt ?? null,
        startedAt,
        startedNo,
      ]),
    AFTER_OUTSIDE,
  );
  if (kept.rowCount !== 1) return NOT_ACCEPTED;
  return Object.freeze({
    kind: 'READ',
    finding,
    failureCode,
    shownNotFailed: finding === 'PAID',
  });
}

/** What a read of a stuck payout asked about, and what was known then (G-COM-005-9). */
export interface PayoutReadBasis {
  /** Every provider reference Fixora holds for the request: the call's own and those of reports. */
  readonly references: readonly string[];
  /** How many provider reports about the request were recorded. */
  readonly reports: number;
  /** How many of those did not say that the payout failed. */
  readonly undeclined: number;
  /**
   * How often the request had been sent when the read asked for the account's whole payout list
   * (`readPayoutByList`). `null`: the read asked only about the references above.
   */
  readonly listedAttempts: number | null;
}

/**
 * Reads the provider's record of every payout Fixora holds a reference of for one stuck request
 * (G-COM-005-9) and keeps one finding for a person. Sends nothing that moves money. Outside any
 * transaction (PC-4). `PAID`: exactly one is paid, with the asked amount, and every other one failed.
 * `FAILED`: every one failed. Anything else is `NOTHING`: one that is pending, not found or paid with
 * another amount, two that are paid, or a read the provider did not answer.
 *
 * `keepWith` runs in the transaction that keeps the read, so what the caller records about it is kept
 * exactly when the read is.
 */
export async function readStuckPayout(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  basis: Omit<PayoutReadBasis, 'listedAttempts'>,
  context: ProviderCallContext,
  keepWith?: (tx: Transaction, read: KeptPayoutRead) => Promise<void>,
): Promise<SilentPayoutReadOutcome> {
  const where = 'readStuckPayout';
  const references = [...new Set(basis.references)];
  if (references.length === 0 || !references.every(isProviderReference)) {
    throw new TypeError(`${where}: a read needs the provider references of the request`);
  }
  const begun = await beginRead(database, providers, operationId, where);
  if (begun === undefined) return NOT_ACCEPTED;
  const paid: Shown[] = [];
  const failed: Shown[] = [];
  let failureCode: string | null = null;
  let shownNotFailed = false;
  for (const reference of references) {
    let answer: StatusAnswer;
    try {
      answer = await readBoundStatus(
        providers,
        'PAYOUT_RELEASE',
        { providerReference: reference },
        context,
      );
    } catch (error) {
      if (!isProviderFailure(error)) throw error;
      failureCode = error.code;
      break;
    }
    if (!answer.found || answer.providerReference !== reference) break;
    const shown = { reference, occurredAt: answer.occurredAt };
    if (answer.status !== 'DECLINED') shownNotFailed = true;
    if (answer.status === 'DECLINED') failed.push(shown);
    else if (answer.status === 'SUCCEEDED' && sameMoney(answer.amount, begun.asked)) {
      paid.push(shown);
    } else break;
  }
  const complete = paid.length + failed.length === references.length && paid.length <= 1;
  const shown = complete ? (paid[0] ?? failed[0]) : undefined;
  const finding = shown === undefined ? 'NOTHING' : paid.length === 1 ? 'PAID' : 'FAILED';
  await keepRead(
    database,
    operationId,
    {
      finding,
      shown,
      shownNotFailed,
      startedAt: begun.startedAt,
      startedNo: begun.startedNo,
      basis: { ...basis, references, listedAttempts: null },
      unnamedPayouts: null,
    },
    where,
    keepWith,
  );
  return Object.freeze({ kind: 'READ', finding, failureCode, shownNotFailed });
}

/** The start of a read of one payout call, outside any transaction; `undefined`: no such call. */
async function beginRead(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  where: string,
): Promise<
  { readonly asked: Money; readonly startedAt: string; readonly startedNo: number } | undefined
> {
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (row?.operation !== 'createPayout') return undefined;
    const asked = (await amountsOf(tx, operationId)).asked;
    if (asked === null) throw new Error(`${where}: a payout call has no recorded ask`);
    const started = (await tx.query<{ started_at: string; started_no: number }>(READ_STARTED_SQL))
      .rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    return {
      provider: row.provider,
      asked,
      startedAt: started.started_at,
      startedNo: started.started_no,
    };
  });
  if (begun !== undefined && begun.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  return begun;
}

/** Keeps one read, and in the same transaction what the caller records about it. */
async function keepRead(
  database: Database,
  operationId: string,
  read: {
    readonly finding: SilentPayoutFinding;
    readonly shown: Shown | undefined;
    readonly shownNotFailed: boolean;
    readonly startedAt: string;
    readonly startedNo: number;
    readonly basis: PayoutReadBasis;
    readonly unnamedPayouts: number | null;
  },
  where: string,
  keepWith: ((tx: Transaction, read: KeptPayoutRead) => Promise<void>) | undefined,
): Promise<void> {
  const { finding, shown, shownNotFailed, startedAt, startedNo, basis, unnamedPayouts } = read;
  await database.transaction(async (tx) => {
    const kept = await tx.query<{ readonly read_id: string }>(INSERT_STUCK_PAYOUT_READ_SQL, [
      operationId,
      finding,
      shown?.occurredAt ?? null,
      startedAt,
      basis.references,
      basis.reports,
      basis.undeclined,
      shown?.reference ?? null,
      shownNotFailed,
      basis.listedAttempts,
      unnamedPayouts,
      startedNo,
    ]);
    const id = kept.rows[0]?.read_id;
    if (id === undefined) throw new Error(`${where}: the read was not kept`);
    await keepWith?.(
      tx,
      Object.freeze({
        id,
        finding,
        paidReference: finding === 'PAID' ? (shown?.reference ?? null) : null,
        readAt: new Date(startedAt),
        readOrder: startedNo,
      }),
    );
  }, AFTER_OUTSIDE);
}

/**
 * How long after the last attempt of a request could still answer its account's list settles anything
 * (G-COM-005-19). An attempt whose answer was lost may make its payout a little later. In Stripe's test mode a
 * new payout was listed at the first look (measured 2026-12-30, 6 payouts); a lost answer was not measured, so
 * the margin is engineering's choice.
 */
export const PAYOUT_LIST_SETTLES_AFTER_SECONDS = 5 * 60;

/**
 * Reads every payout of the payee's account since the request was first asked for, and keeps one finding
 * for a person (G-COM-005-19): for a request that was sent more often than payouts are named for it, or for
 * which nobody named one. Reading only the named ones could then miss a payout. Sends nothing that moves
 * money. Outside any transaction (PC-4).
 *
 * The request's payouts are the ones named for it and the ones that carry its id. `PAID`: exactly one is
 * paid, with the asked amount, and every other one failed. `FAILED`: there is one, and every one failed.
 * Anything else is `NOTHING`, and so is
 *
 * - a list that is not whole, or in which a named payout is missing;
 * - a list asked for within `PAYOUT_LIST_SETTLES_AFTER_SECONDS` of the request's last attempt;
 * - no payout of the request: that the provider shows none is no proof that it made none;
 * - a payout of the same amount that did not fail and that names no request: it may be this one;
 * - a payout named for the request whose own data names another request: a report named it wrongly, or it was
 *   made for both, and the other request may hold it.
 *
 * Payouts of another amount that name no request and did not fail are counted (`unnamedPayouts`): they settle
 * nothing by themselves, and the person who confirms is told of them. The references kept with the read are the payouts of the request that it saw.
 */
export async function readPayoutByList(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  basis: PayoutReadBasis & { readonly listedAttempts: number },
  account: { readonly payeeReference: string; readonly notBefore: Date },
  context: ProviderCallContext,
  keepWith?: (tx: Transaction, read: KeptPayoutRead) => Promise<void>,
): Promise<SilentPayoutReadOutcome> {
  const where = 'readPayoutByList';
  if (!basis.references.every(isProviderReference)) {
    throw new TypeError(`${where}: every named payout is a provider reference`);
  }
  if (!Number.isInteger(basis.listedAttempts) || basis.listedAttempts < 1) {
    throw new TypeError(`${where}: only a request that was sent is read`);
  }
  const begun = await beginRead(database, providers, operationId, where);
  if (begun === undefined) return NOT_ACCEPTED;
  const tooEarly = await database.transaction(async (tx) => {
    const call = await readPaymentCallStanding(tx, operationId);
    const { rows } = await tx.query<{ readonly within: boolean | null }>(WITHIN_SECONDS_SQL, [
      call?.answerPossibleUntil ?? null,
      PAYOUT_LIST_SETTLES_AFTER_SECONDS,
    ]);
    return rows[0]?.within !== false;
  });
  let answer: PayoutListAnswer = Object.freeze({ complete: false });
  let failureCode: string | null = null;
  try {
    answer = await readAccountPayouts(providers, account, context);
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    failureCode = error.code;
  }
  const seen = judgeList(answer, operationId, basis.references, begun.asked, tooEarly);
  await keepRead(
    database,
    operationId,
    {
      ...seen,
      startedAt: begun.startedAt,
      startedNo: begun.startedNo,
      basis: { ...basis, references: seen.references },
    },
    where,
    keepWith,
  );
  const { finding, shownNotFailed } = seen;
  return Object.freeze({ kind: 'READ', finding, failureCode, shownNotFailed });
}

/** What a whole payout list says about one request (`readPayoutByList`). */
function judgeList(
  answer: PayoutListAnswer,
  operationId: string,
  named: readonly string[],
  asked: Money,
  tooEarly: boolean,
): {
  readonly finding: SilentPayoutFinding;
  readonly shown: Shown | undefined;
  readonly shownNotFailed: boolean;
  readonly references: readonly string[];
  readonly unnamedPayouts: number | null;
} {
  const payouts = answer.complete ? answer.payouts : [];
  const own = payouts.filter(
    (one) => one.operationId === operationId || named.includes(one.providerReference),
  );
  const references = [...new Set([...named, ...own.map((one) => one.providerReference)])].sort();
  const alive = own.filter((one) => one.status !== 'DECLINED');
  const unnamed = payouts.filter(
    (one) =>
      one.operationId === null &&
      one.status !== 'DECLINED' &&
      !named.includes(one.providerReference),
  );
  const unnamedPayouts = answer.complete ? unnamed.length : null;
  const nothing = {
    finding: 'NOTHING' as const,
    shown: undefined,
    shownNotFailed: alive.length > 0,
    references,
    unnamedPayouts,
  };
  // a named payout that the list lacks, or no payout of the request at all
  if (tooEarly || own.length === 0 || own.length !== references.length) return nothing;
  // named for this request by a report, and for another one by its own data: nobody can say whose it is
  if (own.some((one) => one.operationId !== null && one.operationId !== operationId))
    return nothing;
  const mayBeOurs = unnamed.some((one) => sameMoney(one.amount, asked));
  if (mayBeOurs || alive.length > 1) return nothing;
  const [paid] = alive;
  if (paid !== undefined && (paid.status !== 'SUCCEEDED' || !sameMoney(paid.amount, asked))) {
    return nothing;
  }
  const about = paid ?? own[0];
  return {
    finding: paid === undefined ? 'FAILED' : 'PAID',
    shown: about && { reference: about.providerReference, occurredAt: about.occurredAt },
    shownNotFailed: paid !== undefined,
    references,
    unnamedPayouts,
  };
}

/** A read as it was kept. */
export interface KeptPayoutRead {
  readonly id: string;
  readonly finding: SilentPayoutFinding;
  /** The one provider payout found paid; `null` for every other finding. */
  readonly paidReference: string | null;
  readonly readAt: Date;
  /** The order of `readAt` (G-COM-005-39). */
  readonly readOrder: EventOrder;
}

interface Shown {
  readonly reference: string;
  readonly occurredAt: Date;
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
  /** What a read of a stuck payout rested on; `null` for a read of the call's one reference. */
  readonly basis: PayoutReadBasis | null;
  /**
   * How many payouts of the account's whole list name no request and did not fail, so somebody may have made
   * them by hand (G-COM-005-19); `null` when that list was not read, or not to its end.
   */
  readonly unnamedPayouts: number | null;
  /**
   * The whole list was read too soon after the last attempt, so it settled nothing; from this moment on it can
   * (`PAYOUT_LIST_SETTLES_AFTER_SECONDS`). `null` for every other read, and once the request was sent again.
   */
  readonly tooEarlyUntil: Date | null;
}

/** The latest finding that every payout of a stuck request had failed (G-COM-005-9). */
export interface PayoutFailureRead {
  readonly id: string;
  readonly basis: PayoutReadBasis;
  /** A read that started later showed one of the payouts pending or paid. */
  readonly contradicted: boolean;
}

/**
 * That finding, also when a later read found nothing: a read the provider did not answer takes no
 * finding away. `undefined` when no read found that they had failed. `without`: reads that do not count,
 * because the person who must confirm them has not.
 */
export async function latestPayoutFailureRead(
  tx: Transaction,
  operationId: string,
  without: readonly string[] = [],
): Promise<PayoutFailureRead | undefined> {
  const where = 'latestPayoutFailureRead';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const row = (
    await tx.query<{
      readonly read_id: string;
      readonly asked_references: readonly string[];
      readonly reports_seen: number;
      readonly undeclined_reports_seen: number;
      readonly attempts_listed: number | null;
      readonly contradicted: boolean;
      readonly [column: string]: unknown;
    }>(LATEST_PAYOUT_FAILURE_READ_SQL, [operationId, without])
  ).rows[0];
  if (row === undefined) return undefined;
  return Object.freeze({
    id: row.read_id,
    basis: Object.freeze({
      references: Object.freeze([...row.asked_references]),
      reports: row.reports_seen,
      undeclined: row.undeclined_reports_seen,
      listedAttempts: row.attempts_listed,
    }),
    contradicted: row.contradicted,
  });
}

interface ReadRow {
  readonly read_id: string;
  readonly finding: SilentPayoutFinding;
  readonly provider_occurred_at: Date | null;
  readonly started_at: Date;
  readonly asked_references: readonly string[] | null;
  readonly reports_seen: number | null;
  readonly undeclined_reports_seen: number | null;
  readonly provider_reference: string | null;
  readonly attempts_listed: number | null;
  readonly unnamed_payouts: number | null;
  readonly [column: string]: unknown;
}

/**
 * The latest kept read of an accepted payout call, on the caller's transaction; `undefined` when nobody
 * asked. The fact is rebuilt from Fixora's own rows (as PC-8 replays an answer): the reference and
 * the asked amount are the call's, which a finding only ever equals; the reference of a stuck payout's
 * read is the one kept with it.
 */
export async function latestSilentPayoutRead(
  tx: Transaction,
  operationId: string,
): Promise<SilentPayoutRead | undefined> {
  return keptPayoutRead(tx, operationId, null, 'latestSilentPayoutRead');
}

/**
 * What the kept reads of this call found, as far as a report may contradict it: the newest one, whatever is known of
 * its start. A read that the version before the counter keeps during a deploy proves nothing by itself, but it
 * contradicts (G-COM-005-39), and it takes away nothing that an earlier one found.
 */
export async function standingPayoutFindings(
  tx: Transaction,
  operationId: string,
): Promise<readonly Exclude<SilentPayoutFinding, 'NOTHING'>[]> {
  const where = 'standingPayoutFindings';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly finding: Exclude<SilentPayoutFinding, 'NOTHING'> }>(
    STANDING_PAYOUT_FINDINGS_SQL,
    [operationId],
  );
  return Object.freeze(rows.map((row) => row.finding));
}

/** One kept read of this payout call by its id; `undefined` when there is none. */
export async function payoutReadOfId(
  tx: Transaction,
  operationId: string,
  readId: string,
): Promise<SilentPayoutRead | undefined> {
  const where = 'payoutReadOfId';
  assertOperationId(readId, where);
  return keptPayoutRead(tx, operationId, readId, where);
}

/**
 * The id of the newest read of any of these payout calls. One payout can have several requests, and
 * what an older read of one of them showed may be over once another one was read (G-COM-005-19).
 */
export async function newestPayoutReadOf(
  tx: Transaction,
  operationIds: readonly string[],
): Promise<string | undefined> {
  const where = 'newestPayoutReadOf';
  assertTransaction(tx, where);
  for (const operationId of operationIds) assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly read_id: string }>(NEWEST_PAYOUT_READ_SQL, [
    operationIds,
  ]);
  return rows[0]?.read_id;
}

async function keptPayoutRead(
  tx: Transaction,
  operationId: string,
  readId: string | null,
  where: string,
): Promise<SilentPayoutRead | undefined> {
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const read = (await tx.query<ReadRow>(LATEST_PAYOUT_READ_SQL, [operationId, readId])).rows[0];
  if (read === undefined) return undefined;
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  const asked = (await amountsOf(tx, operationId)).asked;
  const basis =
    read.asked_references === null ||
    read.reports_seen === null ||
    read.undeclined_reports_seen === null
      ? null
      : Object.freeze({
          references: Object.freeze([...read.asked_references]),
          reports: read.reports_seen,
          undeclined: read.undeclined_reports_seen,
          listedAttempts: read.attempts_listed,
        });
  if (asked === null || (basis === null && !isAcceptedPayout(row))) {
    throw new Error(`${where}: the call of a kept read is not an accepted payout`);
  }
  let tooEarlyUntil: Date | null = null;
  if (read.finding === 'NOTHING' && read.attempts_listed !== null) {
    const call = await readPaymentCallStanding(tx, operationId);
    if (call?.attempts === read.attempts_listed) {
      const from = new Date(
        call.answerPossibleUntil.getTime() + PAYOUT_LIST_SETTLES_AFTER_SECONDS * 1000,
      );
      if (read.started_at < from) tooEarlyUntil = from;
    }
  }
  return Object.freeze({
    id: read.read_id,
    finding: read.finding,
    readAt: read.started_at,
    basis,
    unnamedPayouts: read.unnamed_payouts,
    tooEarlyUntil,
    fact:
      read.finding === 'NOTHING'
        ? null
        : mintPaymentFact({
            subject: 'PAYOUT_PAID',
            outcome: read.finding === 'PAID' ? 'CONFIRMED' : 'DECLINED',
            providerReference:
              basis === null ? (row?.provider_reference ?? null) : read.provider_reference,
            // a failed payout may have been made with another amount; that it failed is what counts
            amount: basis !== null && read.finding === 'FAILED' ? null : asked,
            ask: { kind: 'RECORDED', operationId, amount: asked },
            occurredAt: read.provider_occurred_at,
            origin: { kind: 'PROVIDER_READ', operationId },
            needsConfirmation: true,
          }),
  });
}
