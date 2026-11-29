import { isUuid } from '@fixora/api-client';

import { serverHeldText } from '../text-bound';
import { DESCRIPTION_MAX, PROVIDER_NAME_MAX, type SubjectChoice } from './form';
import { RECORD_WORDS } from './words';

/**
 * What the record screens read of Home Intelligence (FIX-HO-016 plan D-4 to D-7): field allowlists
 * over `WarrantyListResponse` and `MaintenanceRecordListResponse`. Every value is the server's and
 * is shown as returned: no date is parsed or compared, no state is derived (FD-13 statement 2), no
 * actor is read (the read names none, FIX-HOME-009 D-4). An entry that cannot be read whole makes
 * the whole list unreadable: an entry is never dropped silently.
 */

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (value: unknown): value is string => typeof value === 'string' && DATE.test(value);
const optionalDate = (value: unknown): string | null | undefined =>
  value === null ? null : isDate(value) ? value : undefined;
const optionalId = (value: unknown): string | null | undefined =>
  value === null ? null : isUuid(value) ? value : undefined;

export type RecordKind = 'warranty' | 'maintenance';

interface Common {
  readonly id: string;
  readonly subject: SubjectChoice;
  /** The server's `source_type`, kept as a string so an unknown one fails closed in the label. */
  readonly sourceType: string;
  readonly status: string;
  readonly supersedesId: string | null;
  readonly supersededById: string | null;
  readonly recordedAt: string;
}

export interface WarrantyEntry extends Common {
  readonly kind: 'warranty';
  readonly providerName: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

export interface MaintenanceEntry extends Common {
  readonly kind: 'maintenance';
  readonly performedOn: string;
  readonly description: string;
}

export type RecordEntry = WarrantyEntry | MaintenanceEntry;

export interface RecordPage {
  readonly entries: readonly RecordEntry[];
  readonly nextAfter: string | null;
}

export type ParsedPage =
  { readonly kind: 'page'; readonly page: RecordPage } | { readonly kind: 'unreadable' };

const UNREADABLE: ParsedPage = Object.freeze({ kind: 'unreadable' });

function readSubject(value: unknown): SubjectChoice | undefined {
  if (!isRecord(value)) return undefined;
  const type = own(value, 'type');
  const id = own(value, 'id');
  if (type === 'property') return id === null ? Object.freeze({ type, id: null }) : undefined;
  if ((type === 'system' || type === 'equipment') && isUuid(id)) {
    return Object.freeze({ type, id });
  }
  return undefined;
}

const KEYS: Readonly<Record<RecordKind, { id: string; supersedes: string; supersededBy: string }>> =
  Object.freeze({
    warranty: {
      id: 'warranty_id',
      supersedes: 'supersedes_warranty_id',
      supersededBy: 'superseded_by_warranty_id',
    },
    maintenance: {
      id: 'maintenance_record_id',
      supersedes: 'supersedes_maintenance_record_id',
      supersededBy: 'superseded_by_maintenance_record_id',
    },
  });

function readCommon(raw: Raw, kind: RecordKind, propertyId: string): Common | undefined {
  const keys = KEYS[kind];
  const id = own(raw, keys.id);
  const subject = readSubject(own(raw, 'subject'));
  const sourceType = own(raw, 'source_type');
  const status = own(raw, 'status');
  const supersedesId = optionalId(own(raw, keys.supersedes));
  const supersededById = optionalId(own(raw, keys.supersededBy));
  const recordedAt = own(raw, 'recorded_at');
  if (!isUuid(id) || own(raw, 'property_id') !== propertyId || subject === undefined) {
    return undefined;
  }
  if (typeof sourceType !== 'string' || typeof status !== 'string') return undefined;
  if (supersedesId === undefined || supersededById === undefined) return undefined;
  if (typeof recordedAt !== 'string' || Number.isNaN(Date.parse(recordedAt))) return undefined;
  return { id, subject, sourceType, status, supersedesId, supersededById, recordedAt };
}

/** One entry of the list, or undefined when it cannot be read whole. */
export function readEntry(
  raw: unknown,
  kind: RecordKind,
  propertyId: string,
): RecordEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const common = readCommon(raw, kind, propertyId);
  if (common === undefined) return undefined;
  if (kind === 'warranty') {
    const providerName = serverHeldText(own(raw, 'provider_name'), PROVIDER_NAME_MAX);
    const startDate = optionalDate(own(raw, 'start_date'));
    const endDate = optionalDate(own(raw, 'end_date'));
    if (providerName === undefined || startDate === undefined || endDate === undefined) {
      return undefined;
    }
    return Object.freeze({ kind, ...common, providerName, startDate, endDate });
  }
  const performedOn = own(raw, 'performed_on');
  const description = serverHeldText(own(raw, 'description'), DESCRIPTION_MAX);
  if (!isDate(performedOn) || description === undefined) return undefined;
  return Object.freeze({ kind, ...common, performedOn, description });
}

/** One page of a list read, or unreadable. */
export function parsePage(data: unknown, kind: RecordKind, propertyId: string): ParsedPage {
  if (!isRecord(data) || own(data, 'property_id') !== propertyId) return UNREADABLE;
  const list = own(data, kind === 'warranty' ? 'warranties' : 'maintenance_records');
  const nextAfter = optionalId(own(data, 'next_after'));
  if (!Array.isArray(list) || nextAfter === undefined) return UNREADABLE;
  const entries: RecordEntry[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const entry = readEntry(raw, kind, propertyId);
    if (entry === undefined || seen.has(entry.id)) return UNREADABLE;
    seen.add(entry.id);
    entries.push(entry);
  }
  return { kind: 'page', page: Object.freeze({ entries: Object.freeze(entries), nextAfter }) };
}

/** The labels of an entry (D-4): from the server's source and status, never "you". */
export function sourceLabel(entry: Pick<RecordEntry, 'sourceType'>): string {
  return entry.sourceType === 'USER_PROVIDED'
    ? RECORD_WORDS.sourceHousehold
    : RECORD_WORDS.sourceOther;
}

export function statusLabel(entry: Pick<RecordEntry, 'status'>): string {
  if (entry.status === 'REPORTED') return RECORD_WORDS.statusReported;
  if (entry.status === 'SUPERSEDED') return RECORD_WORDS.statusSuperseded;
  return RECORD_WORDS.statusOther;
}

/** A current entry with its loaded earlier versions, newest first (D-7). */
export interface RecordChain {
  readonly head: RecordEntry;
  readonly earlier: readonly RecordEntry[];
}

/**
 * The chains of the loaded entries: a head is an entry no loaded entry supersedes (normally
 * `REPORTED`); its earlier versions follow `supersedes` back through the loaded entries. The order
 * of heads is the server's (newest first). Each entry appears once.
 */
export function chains(entries: readonly RecordEntry[]): readonly RecordChain[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const superseded = new Set(
    entries.flatMap((entry) => (entry.supersedesId === null ? [] : [entry.supersedesId])),
  );
  const result: RecordChain[] = [];
  for (const entry of entries) {
    // a loaded entry supersedes it: it is shown under that successor's chain
    if (superseded.has(entry.id)) continue;
    const earlier: RecordEntry[] = [];
    const visited = new Set([entry.id]);
    let back = entry.supersedesId === null ? undefined : byId.get(entry.supersedesId);
    while (back !== undefined && !visited.has(back.id)) {
      visited.add(back.id);
      earlier.push(back);
      back = back.supersedesId === null ? undefined : byId.get(back.supersedesId);
    }
    result.push(Object.freeze({ head: entry, earlier: Object.freeze(earlier) }));
  }
  return Object.freeze(result);
}

/** Whether `id` is a current entry of the loaded list: a head whose status is `REPORTED`. */
export function isCurrent(entries: readonly RecordEntry[] | undefined, id: string): boolean {
  if (entries === undefined) return false;
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry?.status !== 'REPORTED' || entry.supersededById !== null) {
    return false;
  }
  return !entries.some((other) => other.supersedesId === id);
}

/** The subject of an entry matches the item a section is about. */
export const aboutSubject = (entry: RecordEntry, subject: SubjectChoice): boolean =>
  entry.subject.type === subject.type && entry.subject.id === subject.id;

/**
 * Whether a list may say it is empty (review m-3, the lead's no-text ruling): only when nothing is
 * shown AND the server says there is no next page. A filtered list (the equipment page) with no
 * match on the pages read so far but more pages to read says nothing; it offers "Show older entries".
 */
export const statesEmpty = (shownCount: number, more: boolean): boolean =>
  shownCount === 0 && !more;
