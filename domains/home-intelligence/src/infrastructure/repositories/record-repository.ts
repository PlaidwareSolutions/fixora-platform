import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { RecordSubject } from '../../domain/value-objects/records.js';
import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The storage of the homeowner's warranty entries and maintenance records (FIX-HOME-009 plan D-1,
 * D-5, D-9, D-13, D-15): `home.warranties` and `home.maintenance_records`, both insert-only. The
 * repository names only `home.*` tables, binds every value and logs nothing. Dates are written and
 * read as `YYYY-MM-DD` text (`to_char`), so a date is returned exactly as entered, never shifted by a
 * time zone. A record's status is derived on read from the supersession references (D-4).
 */

/** The two record kinds; each names its table and its supersession column (fixed, never input). */
export type RecordKind = 'warranty' | 'maintenance_record';

const TABLES: Readonly<
  Record<RecordKind, { readonly table: string; readonly supersedes: string }>
> = Object.freeze({
  warranty: { table: 'home.warranties', supersedes: 'supersedes_warranty_id' },
  maintenance_record: {
    table: 'home.maintenance_records',
    supersedes: 'supersedes_maintenance_record_id',
  },
});

/**
 * D-9: the property's status under a `FOR SHARE` lock, the command's first lock, or `undefined` for
 * an unknown property. No ZIP advisory lock is taken: the command records no market (the #443 order
 * applies to commands that do), and no second property row is locked.
 */
export async function lockPropertyForRecord(
  tx: Transaction,
  propertyId: string,
): Promise<string | undefined> {
  assertTransaction(tx, 'lockPropertyForRecord');
  assertUuid(propertyId, 'lockPropertyForRecord', 'propertyId');
  const found = await tx.query<{ status: string }>(
    'SELECT status FROM home.properties WHERE id = $1 FOR SHARE',
    [propertyId],
  );
  return found.rows[0]?.status;
}

/** The property's status without a lock (the reads), or `undefined` for an unknown property. */
export async function propertyStatus(
  tx: Transaction,
  propertyId: string,
): Promise<string | undefined> {
  assertTransaction(tx, 'propertyStatus');
  const found = await tx.query<{ status: string }>(
    'SELECT status FROM home.properties WHERE id = $1',
    [propertyId],
  );
  return found.rows[0]?.status;
}

/** True when the subject is the property itself, or a system or equipment item of this property. */
export async function subjectBelongsTo(
  tx: Transaction,
  propertyId: string,
  subject: RecordSubject,
): Promise<boolean> {
  assertTransaction(tx, 'subjectBelongsTo');
  if (subject.type === 'property') return true;
  const sql =
    subject.type === 'system'
      ? 'SELECT 1 FROM home.property_systems WHERE id = $1 AND property_id = $2'
      : 'SELECT 1 FROM home.equipment WHERE id = $1 AND property_id = $2';
  const found = await tx.query(sql, [subject.id, propertyId]);
  return found.rows.length === 1;
}

/** The record a correction names: absent (unknown or of another property), current or superseded. */
export type PredecessorState = 'absent' | 'current' | 'superseded';

export async function predecessorState(
  tx: Transaction,
  kind: RecordKind,
  propertyId: string,
  recordId: string,
): Promise<PredecessorState> {
  assertTransaction(tx, 'predecessorState');
  const { table, supersedes } = TABLES[kind];
  const found = await tx.query<{ superseded: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM ${table} s WHERE s.${supersedes} = r.id) AS superseded FROM ${table} r WHERE r.id = $1 AND r.property_id = $2`,
    [recordId, propertyId],
  );
  const [row] = found.rows;
  if (row === undefined) return 'absent';
  return row.superseded ? 'superseded' : 'current';
}

interface NewRecordBase {
  readonly id: string;
  readonly propertyId: string;
  readonly subject: RecordSubject;
  readonly supersedesId: string | null;
  readonly actorId: string;
}

export interface NewWarranty extends NewRecordBase {
  readonly providerName: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

export interface NewMaintenanceRecord extends NewRecordBase {
  readonly performedOn: string;
  readonly description: string;
}

function subjectColumns(subject: RecordSubject): [string, string | null, string | null] {
  if (subject.type === 'system') return ['system', subject.id, null];
  if (subject.type === 'equipment') return ['equipment', null, subject.id];
  return ['property', null, null];
}

/**
 * Inserts the entry and returns its `recorded_at`, or `undefined` when the predecessor already has a
 * successor (the unique successor decides two concurrent corrections, D-5): nothing is written then.
 * Any other refusal is `HOME_WRITE_REJECTED`.
 */
export async function insertWarranty(
  tx: Transaction,
  record: NewWarranty,
): Promise<Date | undefined> {
  assertTransaction(tx, 'insertWarranty');
  const [subjectType, systemId, equipmentId] = subjectColumns(record.subject);
  const inserted = await write<{ recorded_at: Date }>(
    tx,
    "INSERT INTO home.warranties (id, property_id, subject_type, system_id, equipment_id, provider_name, start_date, end_date, supersedes_warranty_id, source_type, actor_type, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, 'USER_PROVIDED', 'user', $10) ON CONFLICT ON CONSTRAINT warranties_supersedes_key DO NOTHING RETURNING recorded_at",
    [
      record.id,
      record.propertyId,
      subjectType,
      systemId,
      equipmentId,
      record.providerName,
      record.startDate,
      record.endDate,
      record.supersedesId,
      record.actorId,
    ],
  );
  return inserted.rows[0]?.recorded_at;
}

export async function insertMaintenanceRecord(
  tx: Transaction,
  record: NewMaintenanceRecord,
): Promise<Date | undefined> {
  assertTransaction(tx, 'insertMaintenanceRecord');
  const [subjectType, systemId, equipmentId] = subjectColumns(record.subject);
  const inserted = await write<{ recorded_at: Date }>(
    tx,
    "INSERT INTO home.maintenance_records (id, property_id, subject_type, system_id, equipment_id, performed_on, description, supersedes_maintenance_record_id, source_type, actor_type, actor_id) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, 'USER_PROVIDED', 'user', $9) ON CONFLICT ON CONSTRAINT maintenance_records_supersedes_key DO NOTHING RETURNING recorded_at",
    [
      record.id,
      record.propertyId,
      subjectType,
      systemId,
      equipmentId,
      record.performedOn,
      record.description,
      record.supersedesId,
      record.actorId,
    ],
  );
  return inserted.rows[0]?.recorded_at;
}

interface StoredRecordBase extends QueryRow {
  readonly id: string;
  readonly subject_type: 'property' | 'system' | 'equipment';
  readonly system_id: string | null;
  readonly equipment_id: string | null;
  readonly supersedes_id: string | null;
  readonly source_type: string;
  readonly recorded_at: Date;
}

export interface StoredWarranty extends StoredRecordBase {
  readonly provider_name: string;
  readonly start_date: string | null;
  readonly end_date: string | null;
}

export interface StoredMaintenanceRecord extends StoredRecordBase {
  readonly performed_on: string;
  readonly description: string;
}

const SELECT: Readonly<Record<RecordKind, string>> = Object.freeze({
  warranty:
    "SELECT r.id, r.subject_type, r.system_id, r.equipment_id, r.provider_name, to_char(r.start_date, 'YYYY-MM-DD') AS start_date, to_char(r.end_date, 'YYYY-MM-DD') AS end_date, r.supersedes_warranty_id AS supersedes_id, r.source_type, r.recorded_at FROM home.warranties r",
  maintenance_record:
    "SELECT r.id, r.subject_type, r.system_id, r.equipment_id, to_char(r.performed_on, 'YYYY-MM-DD') AS performed_on, r.description, r.supersedes_maintenance_record_id AS supersedes_id, r.source_type, r.recorded_at FROM home.maintenance_records r",
});

/** True when `recordId` is a record of this kind of this property (a page cursor's check). */
export async function recordExists(
  tx: Transaction,
  kind: RecordKind,
  propertyId: string,
  recordId: string,
): Promise<boolean> {
  assertTransaction(tx, 'recordExists');
  const found = await tx.query(
    `SELECT 1 FROM ${TABLES[kind].table} WHERE id = $1 AND property_id = $2`,
    [recordId, propertyId],
  );
  return found.rows.length === 1;
}

/**
 * One page of a property's records, newest first (`recorded_at DESC, id DESC`), after the record
 * `after` when given (compared in SQL, at the database's precision), at most `limit` rows.
 */
export async function listRecords<R extends StoredRecordBase>(
  tx: Transaction,
  kind: RecordKind,
  propertyId: string,
  after: string | undefined,
  limit: number,
): Promise<readonly R[]> {
  assertTransaction(tx, 'listRecords');
  const { table } = TABLES[kind];
  const found =
    after === undefined
      ? await tx.query<R>(
          `${SELECT[kind]} WHERE r.property_id = $1 ORDER BY r.recorded_at DESC, r.id DESC LIMIT $2`,
          [propertyId, limit],
        )
      : await tx.query<R>(
          `${SELECT[kind]} WHERE r.property_id = $1 AND (r.recorded_at, r.id) < (SELECT c.recorded_at, c.id FROM ${table} c WHERE c.id = $2 AND c.property_id = $1) ORDER BY r.recorded_at DESC, r.id DESC LIMIT $3`,
          [propertyId, after, limit],
        );
  return found.rows;
}

/** `successor of id` for the given records: the record whose supersession column names each. */
export async function successorsOf(
  tx: Transaction,
  kind: RecordKind,
  recordIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  assertTransaction(tx, 'successorsOf');
  if (recordIds.length === 0) return new Map();
  const { table, supersedes } = TABLES[kind];
  const found = await tx.query<{ id: string; supersedes_id: string }>(
    `SELECT id, ${supersedes} AS supersedes_id FROM ${table} WHERE ${supersedes} = ANY($1::uuid[])`,
    [[...recordIds]],
  );
  return new Map(found.rows.map((row) => [row.supersedes_id, row.id]));
}
