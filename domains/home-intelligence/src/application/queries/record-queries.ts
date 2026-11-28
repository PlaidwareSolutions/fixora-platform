import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { HOME_PROPERTY_NOT_FOUND } from '../../domain/errors/home-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import type { RecordStatus, RecordSubject } from '../../domain/value-objects/records.js';
import {
  type RecordKind,
  type StoredMaintenanceRecord,
  type StoredWarranty,
  listRecords,
  propertyStatus,
  recordExists,
} from '../../infrastructure/repositories/record-repository.js';
import { readId, requestInvalid } from '../commands/command-support.js';

/**
 * `ListWarranties` and `ListMaintenanceRecords` (FIX-HOME-009 plan D-13; specification section 8 by
 * the amendment of 2026-11-27): one page of a property's warranty entries or maintenance records,
 * newest first, superseded records included with their successor (invariant 3). Each record is the
 * household's own entry, returned exactly as entered, with its source (`USER_PROVIDED`: the
 * "entered by your household" label of FD-13 statement 1; review m-1: members share the records and
 * the read names no actor (D-4), so the label never says which member entered it) and its status
 * (`REPORTED`, or `SUPERSEDED` once a correction names it). **No read returns a coverage, active, expiring, expired or due state, or
 * anything computed from a date** (FD-13 statement 2; OD-W7-05, OD-W7-10), and no actor id.
 * Property access is the route's (`property.read`, ADR-0011 S5). An unknown property answers
 * `HOME_PROPERTY_NOT_FOUND`; an archived property's records are still read, as its twin is.
 */

/** The page bound (input hygiene, not a business value; the FIX-HOME-008 bound). */
export const HOME_RECORD_PAGE_LIMIT = 50;

export interface WarrantyResponse {
  readonly warranty_id: string;
  readonly property_id: string;
  readonly subject: RecordSubject;
  /** The homeowner's own words, as entered. */
  readonly provider_name: string;
  /** As entered (`YYYY-MM-DD`), or `null` when not entered; nothing is derived from it. */
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly source_type: string;
  readonly status: RecordStatus;
  readonly supersedes_warranty_id: string | null;
  readonly superseded_by_warranty_id: string | null;
  readonly recorded_at: string;
}

export interface MaintenanceRecordResponse {
  readonly maintenance_record_id: string;
  readonly property_id: string;
  readonly subject: RecordSubject;
  /** As entered (`YYYY-MM-DD`). */
  readonly performed_on: string;
  /** The homeowner's own words, as entered. */
  readonly description: string;
  readonly source_type: string;
  readonly status: RecordStatus;
  readonly supersedes_maintenance_record_id: string | null;
  readonly superseded_by_maintenance_record_id: string | null;
  readonly recorded_at: string;
}

export interface WarrantyListResponse {
  readonly property_id: string;
  readonly warranties: readonly WarrantyResponse[];
  /** The record to pass as `after` for the next page, or `null` on the last page. */
  readonly next_after: string | null;
}

export interface MaintenanceRecordListResponse {
  readonly property_id: string;
  readonly maintenance_records: readonly MaintenanceRecordResponse[];
  readonly next_after: string | null;
}

export interface RecordQueryRuntime {
  readonly database: Database;
}

function subjectOf(row: {
  readonly subject_type: string;
  readonly system_id: string | null;
  readonly equipment_id: string | null;
}): RecordSubject {
  if (row.subject_type === 'system' && row.system_id !== null) {
    return Object.freeze({ type: 'system', id: row.system_id });
  }
  if (row.subject_type === 'equipment' && row.equipment_id !== null) {
    return Object.freeze({ type: 'equipment', id: row.equipment_id });
  }
  return Object.freeze({ type: 'property', id: null });
}

export function toWarrantyResponse(
  propertyId: string,
  row: StoredWarranty,
  successor: string | undefined,
): WarrantyResponse {
  return Object.freeze({
    warranty_id: row.id,
    property_id: propertyId,
    subject: subjectOf(row),
    provider_name: row.provider_name,
    start_date: row.start_date,
    end_date: row.end_date,
    source_type: row.source_type,
    status: successor === undefined ? 'REPORTED' : 'SUPERSEDED',
    supersedes_warranty_id: row.supersedes_id,
    superseded_by_warranty_id: successor ?? null,
    recorded_at: row.recorded_at.toISOString(),
  });
}

export function toMaintenanceRecordResponse(
  propertyId: string,
  row: StoredMaintenanceRecord,
  successor: string | undefined,
): MaintenanceRecordResponse {
  return Object.freeze({
    maintenance_record_id: row.id,
    property_id: propertyId,
    subject: subjectOf(row),
    performed_on: row.performed_on,
    description: row.description,
    source_type: row.source_type,
    status: successor === undefined ? 'REPORTED' : 'SUPERSEDED',
    supersedes_maintenance_record_id: row.supersedes_id,
    superseded_by_maintenance_record_id: successor ?? null,
    recorded_at: row.recorded_at.toISOString(),
  });
}

async function page<R extends StoredWarranty | StoredMaintenanceRecord, D>(
  runtime: RecordQueryRuntime,
  kind: RecordKind,
  propertyId: string,
  after: string | undefined,
  read: (tx: Transaction, id: string, limit: number) => Promise<readonly R[]>,
  map: (id: string, row: R, successor: string | undefined) => D,
): Promise<{ readonly id: string; readonly items: readonly D[]; readonly next: string | null }> {
  const id = readId(propertyId, 'property_id');
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  return runtime.database.transaction(async (tx) => {
    if ((await propertyStatus(tx, id)) === undefined) throw new AppError(HOME_PROPERTY_NOT_FOUND);
    if (after !== undefined && !(await recordExists(tx, kind, id, after))) {
      throw requestInvalid(['after']);
    }
    // one row more than the page tells whether another page follows
    const rows = await read(tx, id, HOME_RECORD_PAGE_LIMIT + 1);
    const pageRows = rows.slice(0, HOME_RECORD_PAGE_LIMIT);
    const last = pageRows.at(-1);
    return {
      id,
      // review n-1: the successor came with the row, in the same statement
      items: Object.freeze(pageRows.map((row) => map(id, row, row.successor_id ?? undefined))),
      next: rows.length > HOME_RECORD_PAGE_LIMIT && last !== undefined ? last.id : null,
    };
  });
}

/** `ListWarranties`: one page of the property's warranty entries; `after` is the previous `next_after`. */
export async function listWarranties(
  runtime: RecordQueryRuntime,
  propertyId: string,
  after?: string,
): Promise<WarrantyListResponse> {
  const result = await page(
    runtime,
    'warranty',
    propertyId,
    after,
    (tx, id, limit) => listRecords<StoredWarranty>(tx, 'warranty', id, after, limit),
    toWarrantyResponse,
  );
  return Object.freeze({
    property_id: result.id,
    warranties: result.items,
    next_after: result.next,
  });
}

/** `ListMaintenanceRecords`: one page of the property's maintenance records. */
export async function listMaintenanceRecords(
  runtime: RecordQueryRuntime,
  propertyId: string,
  after?: string,
): Promise<MaintenanceRecordListResponse> {
  const result = await page(
    runtime,
    'maintenance_record',
    propertyId,
    after,
    (tx, id, limit) =>
      listRecords<StoredMaintenanceRecord>(tx, 'maintenance_record', id, after, limit),
    toMaintenanceRecordResponse,
  );
  return Object.freeze({
    property_id: result.id,
    maintenance_records: result.items,
    next_after: result.next,
  });
}
