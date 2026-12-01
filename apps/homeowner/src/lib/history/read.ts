import { isUuid } from '@fixora/api-client';

import { serverHeldText } from '../text-bound';
import { HISTORY_WORDS } from './words';

/**
 * What the history screen reads of `listServiceHistory` (FIX-HO-015 plan D-9, D-11, D-12): a field
 * allowlist over `ServiceHistoryListResponse`. Every value is the server's: the order, the statuses
 * and the text are shown as returned, nothing is derived beyond reading the stated `status`, and no
 * other field is read (the response holds no price, payment, actor or evidence field, and none would
 * be read if it did). An entry that cannot be read whole makes the page unreadable: an entry is
 * never dropped silently.
 */

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const optionalId = (value: unknown): string | null | undefined =>
  value === null ? null : isUuid(value) ? value : undefined;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const STATUSES: ReadonlySet<string> = new Set(['CURRENT', 'SUPERSEDED']);

/** Service Execution's bound of a finding, part or outcome text (1 to 4000 code points). */
export const RECORD_TEXT_MAX = 4000;

/** The server's text, `null` when it holds none for the caller, `undefined` when unreadable. */
function optionalText(value: unknown): string | null | undefined {
  if (value === null) return null;
  return serverHeldText(value, RECORD_TEXT_MAX);
}

export type RecordStatus = 'CURRENT' | 'SUPERSEDED';

interface TechnicianRecord {
  readonly id: string;
  /** The server's `source_type`, kept as a string so an unknown one fails closed in the label. */
  readonly sourceType: string;
  readonly status: RecordStatus;
  readonly text: string | null;
}

export interface HistoryFinding extends TechnicianRecord {
  readonly observedAt: string;
}

export interface HistoryPart extends TechnicianRecord {
  readonly quantity: number;
  readonly installedAt: string;
}

export interface HistoryOutcome {
  readonly id: string;
  readonly status: RecordStatus;
  readonly recordedAt: string;
  readonly summary: string | null;
}

export interface HistoryEntry {
  readonly workOrderId: string;
  readonly requestId: string;
  readonly completedAt: string;
  readonly sourceType: string;
  readonly tradeCode: string | null;
  readonly findings: readonly HistoryFinding[];
  readonly parts: readonly HistoryPart[];
  readonly outcomes: readonly HistoryOutcome[];
}

export interface HistoryPage {
  readonly entries: readonly HistoryEntry[];
  readonly nextAfter: string | null;
}

export type ParsedHistory =
  { readonly kind: 'page'; readonly page: HistoryPage } | { readonly kind: 'unreadable' };

const UNREADABLE: ParsedHistory = Object.freeze({ kind: 'unreadable' });

function readStatus(value: unknown): RecordStatus | undefined {
  return typeof value === 'string' && STATUSES.has(value) ? (value as RecordStatus) : undefined;
}

function list<T>(value: unknown, read: (raw: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: T[] = [];
  for (const raw of value) {
    const item = read(raw);
    if (item === undefined) return undefined;
    out.push(item);
  }
  return out;
}

function readFinding(raw: unknown): HistoryFinding | undefined {
  if (!isRecord(raw)) return undefined;
  const id = own(raw, 'finding_id');
  const observedAt = own(raw, 'observed_at');
  const sourceType = own(raw, 'source_type');
  const status = readStatus(own(raw, 'status'));
  const text = optionalText(own(raw, 'description'));
  if (!isUuid(id) || !isInstant(observedAt) || typeof sourceType !== 'string') return undefined;
  if (status === undefined || text === undefined) return undefined;
  if (optionalId(own(raw, 'superseded_by_finding_id')) === undefined) return undefined;
  return Object.freeze({ id, observedAt, sourceType, status, text });
}

function readPart(raw: unknown): HistoryPart | undefined {
  if (!isRecord(raw)) return undefined;
  const id = own(raw, 'installed_part_id');
  const quantity = own(raw, 'quantity');
  const installedAt = own(raw, 'installed_at');
  const sourceType = own(raw, 'source_type');
  const status = readStatus(own(raw, 'status'));
  const text = optionalText(own(raw, 'description'));
  if (!isUuid(id) || !isInstant(installedAt) || typeof sourceType !== 'string') return undefined;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) return undefined;
  if (status === undefined || text === undefined) return undefined;
  if (optionalId(own(raw, 'superseded_by_installed_part_id')) === undefined) return undefined;
  return Object.freeze({ id, quantity, installedAt, sourceType, status, text });
}

function readOutcome(raw: unknown): HistoryOutcome | undefined {
  if (!isRecord(raw)) return undefined;
  const id = own(raw, 'service_outcome_id');
  const recordedAt = own(raw, 'recorded_at');
  const status = readStatus(own(raw, 'status'));
  const summary = optionalText(own(raw, 'summary'));
  if (!isUuid(id) || !isInstant(recordedAt) || status === undefined) return undefined;
  if (summary === undefined) return undefined;
  if (optionalId(own(raw, 'superseded_by_outcome_id')) === undefined) return undefined;
  return Object.freeze({ id, recordedAt, status, summary });
}

/** One entry, or undefined when it cannot be read whole. */
export function readHistoryEntry(raw: unknown): HistoryEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const workOrderId = own(raw, 'work_order_id');
  const requestId = own(raw, 'service_request_id');
  const completedAt = own(raw, 'completed_at');
  const sourceType = own(raw, 'source_type');
  const trade = own(raw, 'trade_code');
  if (!isUuid(workOrderId) || !isUuid(requestId) || !isInstant(completedAt)) return undefined;
  if (typeof sourceType !== 'string') return undefined;
  if (trade !== null && !(typeof trade === 'string' && CODE.test(trade))) return undefined;
  const findings = list(own(raw, 'findings'), readFinding);
  const parts = list(own(raw, 'installed_parts'), readPart);
  const outcomes = list(own(raw, 'outcomes'), readOutcome);
  if (findings === undefined || parts === undefined || outcomes === undefined) return undefined;
  return Object.freeze({
    workOrderId,
    requestId,
    completedAt,
    sourceType,
    tradeCode: trade,
    findings: Object.freeze(findings),
    parts: Object.freeze(parts),
    outcomes: Object.freeze(outcomes),
  });
}

/** A page of the property the screen asked for, or `unreadable` (D-11). */
export function parseHistoryPage(raw: unknown, propertyId: string): ParsedHistory {
  if (!isRecord(raw) || own(raw, 'property_id') !== propertyId) return UNREADABLE;
  const nextAfter = optionalId(own(raw, 'next_after'));
  const entries = list(own(raw, 'entries'), readHistoryEntry);
  if (nextAfter === undefined || entries === undefined) return UNREADABLE;
  return Object.freeze({
    kind: 'page',
    page: Object.freeze({ entries: Object.freeze(entries), nextAfter }),
  });
}

/**
 * The provenance label of a technician record (D-12): only `TECHNICIAN_CONFIRMED` reads as
 * confirmed; any other source, known later or not, reads "Other source" (fail closed, the FIX-HO-003
 * rule), so a reported, template or AI-inferred fact can never be shown as the technician's.
 */
export function provenanceLabel(sourceType: string): string {
  return sourceType === 'TECHNICIAN_CONFIRMED'
    ? HISTORY_WORDS.confirmedByTechnician
    : HISTORY_WORDS.otherSource;
}

/** The trade as a reader sees it: the server's closed code in sentence case (D-12). */
export function tradeLabel(code: string | null): string {
  if (code === null) return HISTORY_WORDS.tradeUnknown;
  const words = code.toLowerCase().replace(/_/g, ' ');
  return `${HISTORY_WORDS.trade}: ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** The records the server states are current (its `status`; nothing is derived from links). */
export function currentOf<T extends { readonly status: RecordStatus }>(
  records: readonly T[],
): readonly T[] {
  return records.filter((record) => record.status === 'CURRENT');
}

/** How many records of the entry the server states were corrected (D-12: none silently dropped). */
export function correctedCount(entry: HistoryEntry): number {
  return [...entry.findings, ...entry.parts, ...entry.outcomes].filter(
    (record) => record.status === 'SUPERSEDED',
  ).length;
}

/** The sentence about corrected records, or `null` when none was corrected. */
export function correctedSentence(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? HISTORY_WORDS.correctedOne : HISTORY_WORDS.correctedMany(count);
}

/** The list says it is empty only when the server says no page follows (D-14). */
export function statesEmpty(shown: number, more: boolean): boolean {
  return shown === 0 && !more;
}
