import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The ledger of the technician-confirmed equipment facts (FIX-SVC-008 plan D-9, D-12): one
 * insert-only row per installed part the consumer `home-intelligence.part-installed-equipment-facts`
 * handled, in `home.part_equipment_fact_records`. It names only that table, binds every value and
 * logs nothing; it stores ids, the outcome and its closed reason, never a value or a person.
 */

export const EQUIPMENT_FACT_OUTCOMES = Object.freeze([
  'APPLIED',
  'NO_FACT',
  'NEEDS_PERSON',
] as const);
export type EquipmentFactOutcome = (typeof EQUIPMENT_FACT_OUTCOMES)[number];

/** `NO_FACT` reasons: nothing to write, acknowledged (D-10). */
export const NO_FACT_REASONS = Object.freeze([
  'VERSION_1',
  'NO_EQUIPMENT',
  'NO_IDENTIFIERS',
  'ALREADY_CONFIRMED',
] as const);
/** `NEEDS_PERSON` reasons: a person must act (D-10; OD-W7-19). */
export const NEEDS_PERSON_REASONS = Object.freeze([
  'EQUIPMENT_NOT_OF_PROPERTY',
  'PROPERTY_ARCHIVED',
  'CONFIRMED_FACT_DIFFERS',
  'VALUE_NOT_STORABLE',
  'CORRECTION_EQUIPMENT_CHANGED',
  'CORRECTION_IDENTIFIER_CLEARED',
] as const);
export type NoFactReason = (typeof NO_FACT_REASONS)[number];
export type NeedsPersonReason = (typeof NEEDS_PERSON_REASONS)[number];
export type EquipmentFactReason = NoFactReason | NeedsPersonReason;

/** What identifies the delivered part: compared with a stored row on a redelivery (D-9). */
export interface EquipmentFactPart {
  readonly installedPartId: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string | null;
  readonly equipmentId: string | null;
  readonly supersedesInstalledPartId: string | null;
  readonly eventVersion: 1 | 2;
}

export interface EquipmentFactRecord extends EquipmentFactPart {
  readonly outcome: EquipmentFactOutcome;
  readonly reasonCode: EquipmentFactReason | null;
  readonly manufacturerFactId: string | null;
  readonly modelFactId: string | null;
  readonly serialFactId: string | null;
}

export interface NewEquipmentFactRecord extends EquipmentFactRecord {
  readonly sourceEventId: string;
  /** The consumer's registered system actor id (OD-W7-22 A: the recording mechanism). */
  readonly recordedBy: string;
}

interface RecordRow extends QueryRow {
  readonly installed_part_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string | null;
  readonly equipment_id: string | null;
  readonly supersedes_installed_part_id: string | null;
  readonly event_version: number;
  readonly outcome: EquipmentFactOutcome;
  readonly reason_code: EquipmentFactReason | null;
  readonly manufacturer_fact_id: string | null;
  readonly model_fact_id: string | null;
  readonly serial_fact_id: string | null;
}

const COLUMNS = `installed_part_id, work_order_id, service_request_id, equipment_id,
  supersedes_installed_part_id, event_version, outcome, reason_code, manufacturer_fact_id,
  model_fact_id, serial_fact_id`;

const toRecord = (row: RecordRow): EquipmentFactRecord =>
  Object.freeze({
    installedPartId: row.installed_part_id,
    workOrderId: row.work_order_id,
    serviceRequestId: row.service_request_id,
    equipmentId: row.equipment_id,
    supersedesInstalledPartId: row.supersedes_installed_part_id,
    eventVersion: row.event_version === 1 ? 1 : 2,
    outcome: row.outcome,
    reasonCode: row.reason_code,
    manufacturerFactId: row.manufacturer_fact_id,
    modelFactId: row.model_fact_id,
    serialFactId: row.serial_fact_id,
  });

/** True when a stored row records the same part as the delivered one (D-9). */
export function samePart(stored: EquipmentFactPart, delivered: EquipmentFactPart): boolean {
  return (
    stored.installedPartId === delivered.installedPartId &&
    stored.workOrderId === delivered.workOrderId &&
    stored.serviceRequestId === delivered.serviceRequestId &&
    stored.equipmentId === delivered.equipmentId &&
    stored.supersedesInstalledPartId === delivered.supersedesInstalledPartId &&
    stored.eventVersion === delivered.eventVersion
  );
}

export const equipmentFactRecords = Object.freeze({
  /** The stored row of a part, or `undefined`. */
  async load(tx: Transaction, installedPartId: string): Promise<EquipmentFactRecord | undefined> {
    assertTransaction(tx, 'equipmentFactRecords.load');
    assertUuid(installedPartId, 'equipmentFactRecords.load', 'installedPartId');
    const { rows } = await tx.query<RecordRow>(
      `SELECT ${COLUMNS} FROM home.part_equipment_fact_records WHERE installed_part_id = $1`,
      [installedPartId],
    );
    const [row] = rows;
    return row === undefined ? undefined : toRecord(row);
  },

  /**
   * Inserts the row; a second row for the part (a concurrent delivery) fails on the key and the
   * transaction rolls back, so the delivery retries and then finds this row.
   */
  async insert(tx: Transaction, record: NewEquipmentFactRecord): Promise<void> {
    assertTransaction(tx, 'equipmentFactRecords.insert');
    await write(
      tx,
      `INSERT INTO home.part_equipment_fact_records (${COLUMNS}, source_event_id, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        record.installedPartId,
        record.workOrderId,
        record.serviceRequestId,
        record.equipmentId,
        record.supersedesInstalledPartId,
        record.eventVersion,
        record.outcome,
        record.reasonCode,
        record.manufacturerFactId,
        record.modelFactId,
        record.serialFactId,
        record.sourceEventId,
        record.recordedBy,
      ],
    );
  },
});
