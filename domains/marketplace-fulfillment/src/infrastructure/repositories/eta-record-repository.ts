import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  EtaRecord,
  EtaRecordRepository,
  NewEtaRecord,
} from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The ETARecord repository (FIX-FUL-001 decision D-9): where an ETA comes from is OD-W4-06, so the
 * source is an opaque code and nothing in this requirement writes a row. A recalculation appends a
 * row; the database refuses to edit one; the latest `computed_at` is current.
 */

const COLUMNS =
  'id, service_request_id, appointment_id, expected_arrival_at, source_code, computed_at, created_at';

interface EtaRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly appointment_id: string;
  readonly expected_arrival_at: Date;
  readonly source_code: string;
  readonly computed_at: Date;
  readonly created_at: Date;
}

const toEta = (row: EtaRow): EtaRecord =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    appointmentId: row.appointment_id,
    expectedArrivalAt: row.expected_arrival_at,
    sourceCode: row.source_code,
    computedAt: row.computed_at,
    createdAt: row.created_at,
  });

export function createEtaRecordRepository(): EtaRecordRepository {
  return Object.freeze<EtaRecordRepository>({
    async appendEta(tx: Transaction, input: NewEtaRecord) {
      const operation = 'appendEta';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(isUuid(input.appointmentId), operation, 'appointmentId', 'a lowercase uuid');
      assertThat(isDate(input.expectedArrivalAt), operation, 'expectedArrivalAt', 'a valid Date');
      assertThat(isCode(input.sourceCode), operation, 'sourceCode', 'an upper-case code');
      assertThat(isDate(input.computedAt), operation, 'computedAt', 'a valid Date');
      const { rows } = await write<EtaRow>(
        tx,
        `INSERT INTO fulfillment.eta_records
           (service_request_id, appointment_id, expected_arrival_at, source_code, computed_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
        [
          input.serviceRequestId,
          input.appointmentId,
          input.expectedArrivalAt,
          input.sourceCode,
          input.computedAt,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toEta(row);
    },

    async latestEta(tx: Transaction, appointmentId) {
      assertTransaction(tx, 'latestEta');
      assertThat(isUuid(appointmentId), 'latestEta', 'appointmentId', 'a lowercase uuid');
      const row = (
        await tx.query<EtaRow>(
          `SELECT ${COLUMNS} FROM fulfillment.eta_records WHERE appointment_id = $1
           ORDER BY computed_at DESC, created_at DESC, id LIMIT 1`,
          [appointmentId],
        )
      ).rows[0];
      return row === undefined ? undefined : toEta(row);
    },
  });
}

export const etaRecordRepository: EtaRecordRepository = createEtaRecordRepository();
