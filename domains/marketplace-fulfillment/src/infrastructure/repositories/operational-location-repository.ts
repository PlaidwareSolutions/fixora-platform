import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  NewOperationalLocation,
  OperationalLocationRepository,
  TechnicianOperationalLocation,
} from '../../domain/aggregates/model.js';
import { AppError } from '@fixora/platform-errors';

import { LOCATION_CAPTURE_DECIDED } from '../../domain/value-objects/decisions.js';
import { FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED } from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isDate,
  isLatitude,
  isLongitude,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import type { LocationRetentionClass } from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, write } from './sql.js';

/**
 * The TechnicianOperationalLocation repository (FIX-FUL-001 decision D-9; invariant 5): ephemeral
 * projection data, one current position per technician, never identity truth. Whether any position
 * is ever written is OD-W4-05: `upsertLocation` itself refuses (`LOCATION_CAPTURE_DECIDED`, a code
 * constant only the deciding requirement flips), and nothing calls it. A position is never
 * logged, and the retention class is a named placeholder with no duration.
 */

const COLUMNS = `id, technician_id, latitude, longitude, observed_at, expires_at, retention_class,
  created_at, updated_at`;

interface LocationRow extends QueryRow {
  readonly id: string;
  readonly technician_id: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly observed_at: Date;
  readonly expires_at: Date;
  readonly retention_class: LocationRetentionClass;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toLocation = (row: LocationRow): TechnicianOperationalLocation =>
  Object.freeze({
    id: row.id,
    technicianId: row.technician_id,
    latitude: row.latitude,
    longitude: row.longitude,
    observedAt: row.observed_at,
    expiresAt: row.expires_at,
    retentionClass: row.retention_class,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

/**
 * `captureDecided` exists so the suite can exercise the write path before OD-W4-05 is decided; no
 * non-test source may pass it (a boundary test scans for that).
 */
export function createOperationalLocationRepository(
  options: { readonly captureDecided?: boolean } = {},
): OperationalLocationRepository {
  const captureDecided = options.captureDecided ?? LOCATION_CAPTURE_DECIDED;
  return Object.freeze<OperationalLocationRepository>({
    async upsertLocation(tx: Transaction, input: NewOperationalLocation) {
      const operation = 'upsertLocation';
      assertTransaction(tx, operation);
      // fail closed until OD-W4-05 is decided: nothing writes a technician position (decision D-9)
      if (!captureDecided) throw new AppError(FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertThat(isLatitude(input.latitude), operation, 'latitude', 'a latitude');
      assertThat(isLongitude(input.longitude), operation, 'longitude', 'a longitude');
      assertThat(isDate(input.observedAt), operation, 'observedAt', 'a valid Date');
      assertThat(isDate(input.expiresAt), operation, 'expiresAt', 'a valid Date');
      const { rows } = await write<LocationRow>(
        tx,
        `INSERT INTO fulfillment.technician_operational_locations
           (technician_id, latitude, longitude, observed_at, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (technician_id) DO UPDATE SET latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude, observed_at = EXCLUDED.observed_at,
           expires_at = EXCLUDED.expires_at, updated_at = now()
         RETURNING ${COLUMNS}`,
        [input.technicianId, input.latitude, input.longitude, input.observedAt, input.expiresAt],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the written row cannot be read`);
      return toLocation(row);
    },

    async loadLocation(tx: Transaction, technicianId) {
      assertTransaction(tx, 'loadLocation');
      assertThat(isUuid(technicianId), 'loadLocation', 'technicianId', 'a lowercase uuid');
      const row = (
        await tx.query<LocationRow>(
          `SELECT ${COLUMNS} FROM fulfillment.technician_operational_locations
           WHERE technician_id = $1`,
          [technicianId],
        )
      ).rows[0];
      return row === undefined ? undefined : toLocation(row);
    },

    async deleteExpiredLocations(tx: Transaction, asOf, limit) {
      const operation = 'deleteExpiredLocations';
      assertTransaction(tx, operation);
      assertThat(isDate(asOf), operation, 'asOf', 'a valid Date');
      const bounded = assertLimit(limit, operation);
      const result = await write(
        tx,
        `DELETE FROM fulfillment.technician_operational_locations WHERE id IN (
           SELECT id FROM fulfillment.technician_operational_locations
           WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2)`,
        [asOf, bounded],
      );
      return result.rowCount;
    },
  });
}

export const operationalLocationRepository: OperationalLocationRepository =
  createOperationalLocationRepository();
