import type { ClientState } from '@fixora/api-client';

import { readAtText } from './job-report';

/**
 * The company's payout report (FIX-CON-010 plan D-6 to D-12; OD-W6-20 option A). Pure: it reads the
 * server's answer to `listContractorPayoutsV2`, maps each payout state to words, decides what is
 * current and builds the CSV file. It computes no payout truth: no total, sum, fee or share, and no
 * figure the server did not send (Contractor App Specification section 7, journey 5: Commerce
 * remains financial truth). Nothing is ever written to the device: the last good answer lives in the
 * screen's memory only (D-11).
 */
export const PAYOUTS_OPERATIONS = Object.freeze(['listContractorPayoutsV2'] as const);

/** The words for each payout state Commerce records (D-10); no time is promised (OD-W6-07 A). */
export const PAYOUT_STATUS_WORDS = Object.freeze({
  NOT_ELIGIBLE: 'Not ready for payout yet',
  ELIGIBLE: 'Waiting for Fixora to release it',
  HOLD: 'Waiting for Fixora to release it',
  RELEASE_PENDING: 'Being sent to your company',
  RELEASED: 'Sent to your company',
  PAID: 'Paid to your company',
  FAILED: 'The payout did not go through. Contact Fixora support',
} as const);

/**
 * The words of a state newer than this app: the row and its amount stay in the report, the words say
 * the state is not known, and the server's code stands beside them. Never a guess (plan D-10).
 */
export const UNKNOWN_STATUS_WORDS = 'Status not known';
/** A state code as Commerce writes one; anything else in its place is out of contract. */
const STATUS_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const wordsOf = (status: string): string =>
  Object.hasOwn(PAYOUT_STATUS_WORDS, status)
    ? PAYOUT_STATUS_WORDS[status as keyof typeof PAYOUT_STATUS_WORDS]
    : UNKNOWN_STATUS_WORDS;

/**
 * The fraction digits of each currency this app shows (ISO 4217). Only what Commerce can record
 * (USD, `payouts_currency_supported`); an answer in any other currency is out of contract and is
 * not shown, never guessed.
 */
const CURRENCY_DIGITS: Readonly<Record<string, number>> = Object.freeze({ USD: 2 });

/**
 * The exact decimal text of a wire amount (`125.50`), or undefined when it is not a positive whole
 * number of minor units in a supported currency. Text only, never float arithmetic (ADR-0018 M-15).
 */
export function amountText(wire: unknown): string | undefined {
  if (typeof wire !== 'object' || wire === null || Array.isArray(wire)) return undefined;
  const { amount_minor: minor, currency } = wire as Readonly<Record<string, unknown>>;
  if (typeof currency !== 'string' || !Object.hasOwn(CURRENCY_DIGITS, currency)) return undefined;
  if (typeof minor !== 'number' || !Number.isSafeInteger(minor) || minor < 1) return undefined;
  const places = CURRENCY_DIGITS[currency] ?? 0;
  const digits = String(minor).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  return places === 0 ? whole : `${whole}.${digits.slice(digits.length - places)}`;
}

/** An amount as this app shows it: "$1,250.00", and with its code in any other currency. The file keeps the bare text. */
export const moneyInWords = (amount: string, currency: string): string => {
  const grouped = amount.replace(/\B(?=(?:\d{3})+(?:\.|$))/g, ',');
  return currency === 'USD' ? `$${grouped}` : `${grouped} ${currency}`;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export interface PayoutRow {
  readonly payoutId: string;
  readonly workOrderId: string;
  /** The server's code. */
  readonly status: string;
  readonly words: string;
  /** The exact decimal text of the amount paid out. */
  readonly amount: string;
  readonly currency: string;
  readonly statusChangedAt: string;
  readonly statusChangedText: string;
  readonly recordedAt: string;
  readonly recordedText: string;
}

/**
 * FIX-COM-005 box 4: what Fixora decided about a job of the company that ended unfinished. Never a payout, and
 * never what the homeowner was charged or got back (OD-W6-20 option A).
 */
export const UNFINISHED_JOB_WORDS = Object.freeze({
  NOTHING_CHARGED: 'Nothing was charged to the homeowner',
  BEING_CHARGED: 'The homeowner is being charged',
  BEING_CHECKED: 'A person at Fixora is checking the charge',
  CHARGED: 'The homeowner was charged',
} as const);
type UnfinishedOutcome = keyof typeof UNFINISHED_JOB_WORDS;

export interface UnfinishedJobRow {
  readonly workOrderId: string;
  readonly outcome: UnfinishedOutcome;
  readonly decidedAt: string;
  readonly decidedText: string;
}

/** The rows, or undefined when any of them is out of contract. Absent: an API older than this app. */
function readUnfinishedJobs(list: unknown): readonly UnfinishedJobRow[] | undefined {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return undefined;
  const rows: UnfinishedJobRow[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item)) return undefined;
    const { work_order_id: workOrderId, outcome } = item;
    if (typeof workOrderId !== 'string' || !UUID.test(workOrderId)) return undefined;
    if (typeof outcome !== 'string' || !Object.hasOwn(UNFINISHED_JOB_WORDS, outcome)) {
      return undefined;
    }
    const decidedText = readAtText(item.decided_at);
    if (decidedText === undefined) return undefined;
    rows.push(
      Object.freeze({
        workOrderId,
        outcome: outcome as UnfinishedOutcome,
        decidedAt: item.decided_at as string,
        decidedText,
      }),
    );
  }
  return Object.freeze(rows);
}

/** G-COM-005-16: the company's pay for a job waits for a person at Fixora. No amount and no reason is sent. */
export interface PayWaitingRow {
  readonly workOrderId: string;
  readonly since: string;
  readonly sinceText: string;
}

/** The rows, or undefined when any of them is out of contract. Absent: an API older than this app. */
function readPayWaiting(list: unknown): readonly PayWaitingRow[] | undefined {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return undefined;
  const rows: PayWaitingRow[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item)) return undefined;
    const { work_order_id: workOrderId, since } = item;
    const sinceText = readAtText(since);
    if (typeof workOrderId !== 'string' || !UUID.test(workOrderId)) return undefined;
    if (sinceText === undefined) return undefined;
    rows.push(Object.freeze({ workOrderId, since: since as string, sinceText }));
  }
  return Object.freeze(rows);
}

export interface PayoutReport {
  readonly contractorId: string;
  readonly asOf: string;
  readonly asOfText: string;
  readonly hasMore: boolean;
  readonly rows: readonly PayoutRow[];
  readonly unfinishedJobs: readonly UnfinishedJobRow[];
  readonly payWaiting: readonly PayWaitingRow[];
}

/**
 * The report from the server's `data`, or undefined when it is out of contract: another company's
 * id, an unreadable time, a state that is no code, an amount that is not a positive whole number of a
 * supported currency's minor units. Nothing of a refused answer is shown. Fields are copied one by
 * one: whatever else an answer carried is never kept or exported.
 */
export function readPayouts(data: unknown, contractorId: string): PayoutReport | undefined {
  if (!isRecord(data) || data.contractor_id !== contractorId) return undefined;
  const asOfText = readAtText(data.as_of);
  if (asOfText === undefined || typeof data.has_more !== 'boolean') return undefined;
  if (!Array.isArray(data.payouts)) return undefined;
  const unfinishedJobs = readUnfinishedJobs(data.unfinished_jobs);
  const payWaiting = readPayWaiting(data.pay_waiting);
  if (unfinishedJobs === undefined || payWaiting === undefined) return undefined;
  const rows: PayoutRow[] = [];
  for (const item of data.payouts as unknown[]) {
    if (!isRecord(item)) return undefined;
    const { payout_id: payoutId, work_order_id: workOrderId, status } = item;
    if (typeof payoutId !== 'string' || !UUID.test(payoutId)) return undefined;
    if (typeof workOrderId !== 'string' || !UUID.test(workOrderId)) return undefined;
    if (typeof status !== 'string' || !STATUS_CODE.test(status)) return undefined;
    const statusChangedText = readAtText(item.status_changed_at);
    const recordedText = readAtText(item.recorded_at);
    const amount = amountText(item.amount);
    if (statusChangedText === undefined || recordedText === undefined || amount === undefined) {
      return undefined;
    }
    rows.push(
      Object.freeze({
        payoutId,
        workOrderId,
        status,
        words: wordsOf(status),
        amount,
        currency: (item.amount as { currency: string }).currency,
        statusChangedAt: item.status_changed_at as string,
        statusChangedText,
        recordedAt: item.recorded_at as string,
        recordedText,
      }),
    );
  }
  return Object.freeze({
    contractorId,
    asOf: data.as_of as string,
    asOfText,
    hasMore: data.has_more,
    rows: Object.freeze(rows),
    unfinishedJobs,
    payWaiting,
  });
}

/** The latest read of the report, as the screen holds it. */
export type PayoutsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly data: unknown }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference?: string };

/** Why a report on screen is not current. */
export type StaleReason = 'offline' | 'read_failed' | 'checking';

export type PayoutsDisplay =
  | { readonly kind: 'loading' }
  /** The answer is current: the only display that offers the export (D-7). */
  | { readonly kind: 'current'; readonly report: PayoutReport }
  | { readonly kind: 'stale'; readonly report: PayoutReport; readonly reason: StaleReason }
  /** The server refused this person: nothing is shown, no earlier report either. */
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference?: string }
  /** The answer arrived but is out of contract: nothing of it is shown. */
  | { readonly kind: 'unreadable' };

/** A failed read that is a refusal: the server no longer says the person may see the report. */
export function isPayoutsRefusal(state: ClientState): boolean {
  return (
    state === 'forbidden' ||
    state === 'not_found' ||
    state === 'session_expired' ||
    state === 'account_restricted'
  );
}

/**
 * What the screen shows (D-9): the latest answer when it is readable and the device says it is
 * online; otherwise the last good report, if there is one, marked stale with the reason, never as
 * current; with none, the latest read's own state. A refusal never shows an earlier report.
 */
export function payoutsDisplay(input: {
  readonly latest: PayoutsRead;
  readonly lastGood: PayoutReport | undefined;
  readonly online: boolean;
  readonly contractorId: string;
}): PayoutsDisplay {
  const { latest, online, contractorId } = input;
  // review m3: a report kept for another company is never shown
  const lastGood = input.lastGood?.contractorId === contractorId ? input.lastGood : undefined;
  if (latest.phase === 'error') {
    if (isPayoutsRefusal(latest.state)) return { kind: 'refused' };
    if (lastGood !== undefined) {
      return { kind: 'stale', report: lastGood, reason: online ? 'read_failed' : 'offline' };
    }
    return latest.reference === undefined
      ? { kind: 'failed', state: latest.state }
      : { kind: 'failed', state: latest.state, reference: latest.reference };
  }
  if (latest.phase === 'loading') {
    if (lastGood === undefined) return { kind: 'loading' };
    return { kind: 'stale', report: lastGood, reason: online ? 'checking' : 'offline' };
  }
  const report = readPayouts(latest.data, contractorId);
  if (report === undefined) return { kind: 'unreadable' };
  if (!online) return { kind: 'stale', report, reason: 'offline' };
  return { kind: 'current', report };
}

/**
 * The report kept after a read (review m3, m4): a readable answer replaces it; an unreadable answer
 * or a refusal clears it (nothing out of contract or no longer permitted stays on screen, even as
 * stale); any other failure, or a read in flight, keeps it. A report of another company is dropped.
 */
export function nextLastGood(
  previous: PayoutReport | undefined,
  latest: PayoutsRead,
  contractorId: string,
): PayoutReport | undefined {
  const kept = previous?.contractorId === contractorId ? previous : undefined;
  if (latest.phase === 'success') return readPayouts(latest.data, contractorId);
  if (latest.phase === 'error' && isPayoutsRefusal(latest.state)) return undefined;
  return kept;
}

// CSV (D-7) ---------------------------------------------------------------------------------------

/**
 * A cell a spreadsheet could read as a formula starts with one of these, possibly after leading
 * whitespace or quote characters some spreadsheets skip (CSV injection; review option 6).
 */
const FORMULA_START = /^[\s"']*[=+\-@\t\r]/;

/**
 * One CSV cell: a value a spreadsheet would run as a formula is prefixed with `'` so it stays text,
 * then the cell is quoted with its inner quotes doubled (RFC 4180).
 */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** What a row of the file is, in the words of the page's own headings. Only a payout has an amount. */
export const CSV_KIND = Object.freeze({
  payout: 'Payout',
  payWaiting: 'Pay on hold',
  unfinishedJob: 'Job that ended unfinished',
} as const);
/** The status words of a job whose pay waits: the server sends no state and no reason for it. */
export const PAY_WAITING_WORDS = 'Waiting for Fixora';

export const CSV_HEADER = Object.freeze([
  'Kind',
  'Payout reference',
  'Work order reference',
  'Status',
  'Status code',
  'Amount',
  'Currency',
  'Status changed (UTC)',
  'Recorded (UTC)',
] as const);

/**
 * The file of a report: a first line naming when Fixora answered, the header, then exactly the
 * rows of the page in its order: the payouts, the jobs whose pay waits, the jobs that ended unfinished. The
 * last two are no payouts, so their payout reference, amount, currency and recorded time stay empty; "Status
 * changed" is the time the page shows for them ("Since", "Decided"). Lines end CRLF. Built only from a current report (the screen
 * offers the export for nothing else).
 */
export function payoutsCsv(report: PayoutReport): string {
  const lines = [
    [csvCell('Report as of (UTC)'), csvCell(report.asOf)],
    CSV_HEADER.map(csvCell),
    ...report.rows.map((row) =>
      [
        CSV_KIND.payout,
        row.payoutId,
        row.workOrderId,
        row.words,
        row.status,
        row.amount,
        row.currency,
        row.statusChangedAt,
        row.recordedAt,
      ].map(csvCell),
    ),
    ...report.payWaiting.map((job) =>
      [CSV_KIND.payWaiting, '', job.workOrderId, PAY_WAITING_WORDS, '', '', '', job.since, ''].map(
        csvCell,
      ),
    ),
    ...report.unfinishedJobs.map((job) =>
      [
        CSV_KIND.unfinishedJob,
        '',
        job.workOrderId,
        UNFINISHED_JOB_WORDS[job.outcome],
        job.outcome,
        '',
        '',
        job.decidedAt,
        '',
      ].map(csvCell),
    ),
  ];
  return `${lines.map((cells) => cells.join(',')).join('\r\n')}\r\n`;
}

/** The file name: the day Fixora answered, so two exports of different days do not collide. */
export function payoutsFileName(report: PayoutReport): string {
  return `fixora-payouts-${report.asOf.slice(0, 10)}.csv`;
}

// connectivity (D-9) ------------------------------------------------------------------------------

/**
 * Re-read on reconnect (Client Experience Standard section 20; Contractor App Specification section
 * 12). The browser's `online` event calls `onOnline`, its `offline` event `onOffline`. **A read
 * only**: the payouts screen sends nothing. Returns the stop function.
 */
export function watchConnectivity(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined,
  handlers: { readonly onOnline: () => void; readonly onOffline: () => void },
): () => void {
  const online = (): void => {
    handlers.onOnline();
  };
  const offline = (): void => {
    handlers.onOffline();
  };
  target?.addEventListener('online', online);
  target?.addEventListener('offline', offline);
  return () => {
    target?.removeEventListener('online', online);
    target?.removeEventListener('offline', offline);
  };
}

/** The funnel reports of the screen, exactly these fields (names only, section 15). */
export const PAYOUT_REPORT_VIEWED = Object.freeze({
  kind: 'funnel',
  name: 'payout_report_viewed',
  route: '/payouts',
} as const);
export const PAYOUT_REPORT_EXPORTED = Object.freeze({
  kind: 'funnel',
  name: 'payout_report_exported',
  route: '/payouts',
} as const);
